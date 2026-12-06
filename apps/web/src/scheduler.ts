import { ulid } from "ulid";

import type {
  ActionProposal,
  CommitResult,
  CommittedEvent,
  DecisionContext,
  ErrorResponse,
  PendingDecision,
} from "@cog/contracts";

import { HttpError, type SchedulerBackend } from "./api.js";
import {
  BudgetGuard,
  type BudgetDimension,
  type BudgetLimits,
  type BudgetUsage,
} from "./budget-guard.js";
import type {
  ProposalProvider,
  ProviderErrorCategory,
  ProviderResult,
  RepairInstruction,
} from "./provider.js";
import { whitelistModelOutput } from "./provider.js";

export type SimulationSpeed = 0.5 | 1 | 2 | 4;

export interface SchedulerCallbacks {
  readonly onCommit?: (result: CommitResult) => void | Promise<void>;
  readonly onAdvance?: (events: readonly CommittedEvent[], stateHash: string) => void | Promise<void>;
  readonly onError?: (message: string) => void;
  readonly onRunLocked?: () => void;
  readonly onPauseChange?: (paused: boolean) => void;
  readonly onStopChange?: (stop: SchedulerStopState | null) => void;
  readonly onBudgetChange?: (usage: BudgetUsage) => void;
  readonly beforeProviderRequest?: () => boolean | Promise<boolean>;
}

export interface SchedulerOptions {
  readonly intervalMs?: number;
  readonly delay?: (milliseconds: number) => Promise<void>;
  readonly now?: () => number;
  readonly budgetGuard?: BudgetGuard;
  readonly canStart?: () => boolean;
}

export type SchedulerStopReason =
  | ProviderErrorCategory
  | "timeout"
  | "refusal"
  | "circuit_breaker"
  | "usage_sync"
  | `budget_${BudgetDimension}`;

export interface SchedulerStopState {
  readonly kind: "stopped" | "paused";
  readonly reason: SchedulerStopReason;
  readonly message: string;
}

interface QueuedDecision {
  readonly pending: PendingDecision;
  readonly order: number;
}

interface ProviderDispatchResult {
  readonly result: ProviderResult;
  readonly provider: ActionProposal["client_meta"]["provider"];
  readonly model: string;
}

function proposalId(): string {
  return "prp_" + ulid().toLowerCase();
}

function errorBody(error: unknown): ErrorResponse["error"] | null {
  return error instanceof HttpError ? error.response?.error ?? null : null;
}

function codeOf(error: unknown): ErrorResponse["error"]["code"] | "NETWORK" {
  if (error instanceof HttpError) return error.code;
  return "NETWORK";
}

function proposalProviderId(id: string): ActionProposal["client_meta"]["provider"] {
  return id === "anthropic" || id === "openrouter" || id === "openai" || id === "gemini"
    ? id
    : "mock";
}

function proposalModel(id: string): string {
  return id === "anthropic" ? "claude-haiku-5-5" : "mock-deterministic-1";
}

const REPAIR_CODES = new Set<ErrorResponse["error"]["code"]>([
  "SCHEMA_INVALID",
  "UNKNOWN_FIELD",
  "ILLEGAL_ACTION",
  "NO_PATH",
  "TARGET_BUSY",
  "CONTENT_REJECTED",
]);

const REFETCH_CODES = new Set<ErrorResponse["error"]["code"]>([
  "STALE_CONTEXT",
  "CONTEXT_DIGEST_MISMATCH",
  "DECISION_EXPIRED",
]);

export class SimulationScheduler {
  speed: SimulationSpeed = 1;
  paused = true;
  errorResponseCount = 0;
  readonly activeActors = new Set<string>();
  budgetGuard: BudgetGuard;
  stopState: SchedulerStopState | null = null;

  private timer: ReturnType<typeof setInterval> | null = null;
  private tickRemainder = 0;
  private stepping = false;
  private advanceBusy = false;
  private readonly pendingQueue: QueuedDecision[] = [];
  private readonly running = new Set<Promise<void>>();
  private resumeWaiters: Array<() => void> = [];
  private readonly intervalMs: number;
  private readonly delay: (milliseconds: number) => Promise<void>;
  private readonly now: () => number;
  private readonly canStart: () => boolean;
  private mutationTail: Promise<void> = Promise.resolve();
  private providerReservationTail: Promise<void> = Promise.resolve();
  private enqueueOrder = 0;
  private flushCutoff: number | null = null;
  private providerCallsInFlight = 0;
  private proposalSubmissionsInFlight = 0;
  private callTokens: number | null = null;
  private callTokensAt = 0;
  private lastProviderCallAt: number | null = null;
  private consecutiveNetworkDecisions = 0;
  private consecutiveTimeoutDecisions = 0;
  private readonly refusalTimes: number[] = [];
  private consecutiveRateLimits = 0;
  private consecutiveRateLimitWaitMs = 0;
  private readonly fallbackHistory: boolean[] = [];

  constructor(
    readonly backend: SchedulerBackend,
    readonly provider: ProposalProvider,
    readonly callbacks: SchedulerCallbacks = {},
    options: SchedulerOptions = {},
  ) {
    this.intervalMs = options.intervalMs ?? 500;
    this.delay = options.delay ?? ((milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.now = options.now ?? (() => Date.now());
    this.canStart = options.canStart ?? (() => true);
    this.budgetGuard = options.budgetGuard ?? new BudgetGuard();
  }

  get idle(): boolean {
    return !this.advanceBusy &&
      this.providerCallsInFlight === 0 &&
      this.proposalSubmissionsInFlight === 0;
  }

  start(): void {
    if (this.stopState !== null || !this.canStart()) return;
    this.paused = false;
    this.stepping = false;
    this.callbacks.onPauseChange?.(false);
    this.releaseResumeWaiters();
    if (this.timer === null) {
      this.timer = setInterval(() => { void this.clockPulse(); }, this.intervalMs);
    }
    this.pump();
  }

  pause(): void {
    this.paused = true;
    this.stepping = false;
    this.callbacks.onPauseChange?.(true);
  }

  step(): void {
    if (this.stopState !== null) return;
    this.paused = false;
    this.stepping = true;
    this.callbacks.onPauseChange?.(false);
    this.releaseResumeWaiters();
    if (this.timer === null) {
      this.timer = setInterval(() => { void this.clockPulse(); }, this.intervalMs);
    }
    this.pump();
    void this.tickNow(1);
  }

  stop(): void {
    this.pause();
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  setSpeed(speed: SimulationSpeed): void {
    this.speed = speed;
  }

  updateBudgetLimits(limits: Partial<BudgetLimits>): void {
    this.budgetGuard.updateLimits(limits);
    this.syncBudgetStop();
    this.callbacks.onBudgetChange?.(this.budgetGuard.usage);
  }

  /**
   * Switches to another provider's budget (the mock provider has its own,
   * unlimited by default, so mock runs never spend the real-model budget).
   * A stop caused by the old budget is lifted; the new budget is checked at once.
   */
  setBudgetGuard(guard: BudgetGuard): void {
    if (guard === this.budgetGuard) return;
    this.budgetGuard = guard;
    if (this.stopState?.reason.startsWith("budget_") === true) this.stopState = null;
    this.syncBudgetStop();
    this.callbacks.onStopChange?.(this.stopState);
    this.callbacks.onBudgetChange?.(this.budgetGuard.usage);
  }

  resetBudgetUsage(usage: Partial<BudgetUsage> = {}): void {
    this.budgetGuard.resetUsage(usage);
    this.syncBudgetStop();
    this.callbacks.onBudgetChange?.(this.budgetGuard.usage);
  }

  stopForUsageSyncFailure(): void {
    this.setProviderStop(
      "stopped",
      "usage_sync",
      "用量無法同步，已停止供應商請求。請確認連線後手動解除。",
    );
  }

  clearStop(): void {
    this.budgetGuard.clearStop();
    if (this.budgetGuard.stopReason !== null) {
      this.stopState = null;
      this.syncBudgetStop();
      return;
    }
    this.stopState = null;
    this.consecutiveNetworkDecisions = 0;
    this.consecutiveTimeoutDecisions = 0;
    this.refusalTimes.splice(0);
    this.consecutiveRateLimits = 0;
    this.consecutiveRateLimitWaitMs = 0;
    this.fallbackHistory.splice(0);
    this.callbacks.onStopChange?.(null);
  }

  enqueuePending(pending: readonly PendingDecision[]): void {
    for (const decision of pending) {
      if (
        this.activeActors.has(decision.actor_id) ||
        this.pendingQueue.some((entry) => entry.pending.actor_id === decision.actor_id)
      ) continue;
      this.enqueueOrder += 1;
      this.pendingQueue.push({ pending: decision, order: this.enqueueOrder });
    }
    this.pump();
  }

  async tickNow(maxTicks: number): Promise<void> {
    if (this.paused || this.advanceBusy) return;
    this.advanceBusy = true;
    try {
      const response = await this.withMutation(async () => {
        const advanced = await this.callBackend(() => this.backend.advance(maxTicks));
        await this.callbacks.onAdvance?.(advanced.events, advanced.state_hash);
        return advanced;
      });
      this.enqueuePending(response.pending_decisions);
      if (this.stepping && response.events.length > 0) this.pause();
    } catch (error) {
      this.handleTerminalError(error);
    } finally {
      this.advanceBusy = false;
    }
  }

  async flush(): Promise<void> {
    const cutoff = this.enqueueOrder;
    this.flushCutoff = cutoff;
    try {
      this.pump();
      while (
        this.running.size > 0 ||
        this.pendingQueue.some((entry) => entry.order <= cutoff)
      ) {
        if (this.running.size === 0) {
          this.pump();
          if (this.running.size === 0) break;
        }
        await Promise.all([...this.running]);
      }
    } finally {
      this.flushCutoff = null;
    }
  }

  private async clockPulse(): Promise<void> {
    if (this.paused) return;
    this.tickRemainder += this.speed * (this.intervalMs / 1000);
    const ticks = Math.floor(this.tickRemainder);
    if (ticks < 1) return;
    this.tickRemainder -= ticks;
    await this.tickNow(ticks);
  }

  private pump(): void {
    const maxConcurrent = this.provider.rateLimits?.maxConcurrent ?? Number.POSITIVE_INFINITY;
    while (!this.paused && this.running.size < maxConcurrent && this.pendingQueue.length > 0) {
      const index = this.flushCutoff === null
        ? 0
        : this.pendingQueue.findIndex((entry) => entry.order <= this.flushCutoff!);
      if (index < 0) return;
      const queued = this.pendingQueue.splice(index, 1)[0];
      const pending = queued?.pending;
      if (pending === undefined || this.activeActors.has(pending.actor_id)) continue;
      this.activeActors.add(pending.actor_id);
      const task = this.resolveDecision(pending)
        .catch((error: unknown) => { this.handleTerminalError(error); })
        .finally(() => {
          this.activeActors.delete(pending.actor_id);
          this.running.delete(task);
          this.pump();
        });
      this.running.add(task);
    }
  }

  private async resolveDecision(pending: PendingDecision): Promise<void> {
    const opened = await this.withMutation(() =>
      this.callBackend(() => this.backend.openDecision(pending)));
    if (opened === null) return;
    let context = opened;
    let repair: RepairInstruction | undefined;
    let lastProposalId: string | undefined;
    let modelCalls = 0;

    while (modelCalls < context.max_model_calls) {
      if (!await this.waitForRunning()) {
        if (this.stopState?.reason.startsWith("budget_") === true) {
          await this.abandonFresh(pending, "budget", modelCalls);
        }
        return;
      }
      const dispatch = await this.requestProviderWithRecovery(context, repair);
      if (dispatch === null) {
        if (this.stopState?.reason.startsWith("budget_") === true) {
          await this.abandonFresh(pending, "budget", modelCalls);
        }
        return;
      }
      const providerResult = dispatch.result;
      if (providerResult.kind === "provider_error") {
        if (providerResult.category === "auth" || providerResult.category === "quota") {
          this.setProviderStop(
            "stopped",
            providerResult.category,
            providerResult.category === "auth"
              ? "供應商認證失敗，請檢查金鑰後手動解除停止。"
              : "供應商額度已用盡，請調整額度後手動解除停止。",
          );
          return;
        }
        if (
          providerResult.category === "network" ||
          providerResult.category === "overloaded"
        ) {
          this.noteNetworkDecision(providerResult.category);
          await this.abandonFresh(pending, "parse_failed", modelCalls);
          return;
        }
        return;
      }

      modelCalls += 1;
      this.consecutiveNetworkDecisions = 0;
      this.syncBudgetStop();
      if (providerResult.kind === "refusal") {
        this.consecutiveTimeoutDecisions = 0;
        this.noteRefusal();
        await this.abandonFresh(pending, "refused", modelCalls);
        return;
      }
      if (providerResult.kind === "timeout") {
        this.noteTimeout();
        await this.abandonFresh(pending, "timeout", modelCalls);
        return;
      }
      this.consecutiveTimeoutDecisions = 0;
      if (providerResult.kind === "bad_output") {
        repair = { kind: "format", details: ["上次輸出未能完整解析，請只回傳符合格式的內容。"] };
        continue;
      }
      const output = whitelistModelOutput(providerResult.output);
      if (output === null) {
        repair = { kind: "format", details: ["上次輸出缺少必要欄位或欄位型別錯誤。"] };
        continue;
      }

      const currentProposalId = proposalId();
      const proposal: ActionProposal = {
        schema_version: "cog.v1",
        run_id: context.run_id,
        decision_id: context.decision_id,
        proposal_id: currentProposalId,
        base_state_version: context.base_state_version,
        context_digest: context.context_digest,
        attempt: Math.min(3, modelCalls),
        ...(lastProposalId === undefined ? {} : { repair_of: lastProposalId }),
        output,
        client_meta: {
          provider: dispatch.provider,
          model: dispatch.model,
          latency_ms: Math.round(providerResult.latencyMs),
          usage: { input_tokens: 0, output_tokens: 0 },
        },
      };
      lastProposalId = currentProposalId;
      try {
        await this.submitWithNetworkResend(context, proposal);
        return;
      } catch (error) {
        const code = codeOf(error);
        if (code === "RUN_LOCKED") throw error;
        if (code === "ATTEMPTS_EXHAUSTED") {
          await this.abandonFresh(pending, "parse_failed", modelCalls);
          return;
        }
        if (REFETCH_CODES.has(code as ErrorResponse["error"]["code"])) {
          if (modelCalls >= context.max_model_calls) break;
          const refreshed = await this.withMutation(() =>
            this.callBackend(() => this.backend.openDecision(pending)));
          if (refreshed === null) return;
          context = refreshed;
          repair = { kind: "stale", details: [errorBody(error)?.message ?? "情境已改變，請依新情境重新決定。"] };
          continue;
        }
        if (REPAIR_CODES.has(code as ErrorResponse["error"]["code"])) {
          repair = {
            kind: "rules",
            details: errorBody(error)?.violations.map((violation) => violation.detail) ??
              [errorBody(error)?.message ?? "行動不符合規則。"],
          };
          continue;
        }
        throw error;
      }
    }

    await this.abandonFresh(pending, "parse_failed", modelCalls);
  }

  private async submitWithNetworkResend(
    context: DecisionContext,
    proposal: ActionProposal,
  ): Promise<CommitResult> {
    this.proposalSubmissionsInFlight += 1;
    try {
      return await this.performSubmitWithNetworkResend(context, proposal);
    } finally {
      this.proposalSubmissionsInFlight -= 1;
    }
  }

  private async performSubmitWithNetworkResend(
    context: DecisionContext,
    proposal: ActionProposal,
  ): Promise<CommitResult> {
    let networkFailures = 0;
    let internalFailures = 0;
    let rateLimitWaited = 0;
    while (true) {
      try {
        return await this.withMutation(async () => {
          const committed = await this.callBackend(() => this.backend.submitProposal(context, proposal));
          await this.didCommit(committed);
          return committed;
        });
      } catch (error) {
        const code = codeOf(error);
        if (code === "NETWORK" && networkFailures < 2) {
          await this.delay(1000 * (2 ** networkFailures));
          networkFailures += 1;
          continue;
        }
        if (code === "INTERNAL" && internalFailures < 1) {
          internalFailures += 1;
          continue;
        }
        if (code === "RATE_LIMITED") {
          const requested = errorBody(error)?.retry_hint.retry_after_ms ?? 5000;
          const wait = Math.min(60_000 - rateLimitWaited, requested);
          if (wait > 0) {
            rateLimitWaited += wait;
            await this.delay(wait);
            continue;
          }
        }
        throw error;
      }
    }
  }

  private async didCommit(result: CommitResult): Promise<void> {
    this.noteDecisionResult(result.proposal_id === null);
    await this.callbacks.onCommit?.(result);
    this.enqueuePending(result.pending_decisions);
    if (this.stepping && result.events.length > 0) this.pause();
  }

  private async abandonFresh(
    pending: PendingDecision,
    reason: "aborted" | "timeout" | "refused" | "parse_failed" | "budget",
    attemptsUsed: number,
  ): Promise<CommitResult | null> {
    this.proposalSubmissionsInFlight += 1;
    try {
      return await this.withMutation(async () => {
        const fresh = await this.callBackend(() => this.backend.openDecision(pending));
        if (fresh === null) return null;
        const committed = await this.callBackend(() => this.backend.abandon(fresh, reason, attemptsUsed));
        if (committed === null) return null;
        await this.didCommit(committed);
        return committed;
      });
    } finally {
      this.proposalSubmissionsInFlight -= 1;
    }
  }

  private async requestProviderWithRecovery(
    context: DecisionContext,
    repair: RepairInstruction | undefined,
  ): Promise<ProviderDispatchResult | null> {
    let networkFailures = 0;
    let rateLimitFallbackMs = 5000;
    while (true) {
      const dispatch = await this.requestProvider(context, repair);
      if (dispatch === null) return null;
      const result = dispatch.result;
      if (result.kind !== "provider_error") {
        this.resetRateLimitStreak();
        return dispatch;
      }
      if (result.category === "rate_limited") {
        const waitMs = result.retryAfterMs ?? rateLimitFallbackMs;
        if (result.retryAfterMs === null) rateLimitFallbackMs *= 2;
        this.consecutiveRateLimits += 1;
        this.consecutiveRateLimitWaitMs += waitMs;
        if (
          waitMs > 60_000 ||
          (this.consecutiveRateLimits >= 3 && this.consecutiveRateLimitWaitMs > 60_000)
        ) {
          this.setProviderStop(
            "paused",
            "rate_limited",
            "供應商持續限流，已暫停。請稍後手動解除。",
          );
          return null;
        }
        await this.delay(waitMs);
        continue;
      }
      this.resetRateLimitStreak();
      if (result.category === "network" || result.category === "overloaded") {
        if (networkFailures < 2) {
          await this.delay(1000 * (2 ** networkFailures));
          networkFailures += 1;
          continue;
        }
      }
      return dispatch;
    }
  }

  private async requestProvider(
    context: DecisionContext,
    repair: RepairInstruction | undefined,
  ): Promise<ProviderDispatchResult | null> {
    if (!await this.reserveProviderCall()) return null;
    let initialPermitAvailable = true;
    this.providerCallsInFlight += 1;
    try {
      const providerId = this.provider.id;
      const result = await this.provider.request(context, repair, {
        acquireCallPermit: async () => {
          if (initialPermitAvailable) {
            initialPermitAvailable = false;
            return true;
          }
          return await this.reserveProviderCall();
        },
        onUsage: (usage) => {
          this.budgetGuard.recordUsage(usage);
          this.syncBudgetStop();
          this.callbacks.onBudgetChange?.(this.budgetGuard.usage);
        },
      });
      return {
        result,
        provider: proposalProviderId(providerId),
        model: proposalModel(providerId),
      };
    } finally {
      this.providerCallsInFlight -= 1;
    }
  }

  private async reserveProviderCall(): Promise<boolean> {
    const previous = this.providerReservationTail;
    let release = (): void => undefined;
    this.providerReservationTail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      while (true) {
        if (this.stopState !== null) return false;
        if (this.paused && !await this.waitForRunning()) return false;
        const limits = this.provider.rateLimits;
        const current = this.now();
        if (limits !== undefined) {
          // Spec 10.3: a smoothly refilled token bucket, so calls spread out
          // instead of bursting a whole minute's worth and then stalling.
          const burst = Math.max(1, limits.burst ?? 2);
          const perMs = limits.maxCallsPerMinute / 60_000;
          const tokens = this.callTokens === null
            ? burst
            : Math.min(burst, this.callTokens + (current - this.callTokensAt) * perMs);
          this.callTokens = tokens;
          this.callTokensAt = current;
          const intervalWait = this.lastProviderCallAt === null
            ? 0
            : Math.max(0, this.lastProviderCallAt + limits.minIntervalMs - current);
          const bucketWait = tokens >= 1 ? 0 : Math.ceil((1 - tokens) / perMs);
          const waitMs = Math.max(intervalWait, bucketWait);
          if (waitMs > 0) {
            await this.delay(waitMs);
            continue;
          }
        }
        let usageSynchronized = false;
        try {
          usageSynchronized = await (this.callbacks.beforeProviderRequest?.() ?? true);
        } catch {
          usageSynchronized = false;
        }
        if (!usageSynchronized) {
          this.stopForUsageSyncFailure();
          return false;
        }
        if (!this.budgetGuard.tryStartCall()) {
          this.syncBudgetStop();
          return false;
        }
        this.callbacks.onBudgetChange?.(this.budgetGuard.usage);
        if (limits !== undefined) {
          const reservedAt = this.now();
          this.callTokens = (this.callTokens ?? 1) - 1;
          this.callTokensAt = reservedAt;
          this.lastProviderCallAt = reservedAt;
        }
        return true;
      }
    } finally {
      release();
    }
  }

  private async callBackend<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof HttpError && error.response !== null) this.errorResponseCount += 1;
      throw error;
    }
  }

  private async withMutation<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.mutationTail;
    let release = (): void => undefined;
    this.mutationTail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  private handleTerminalError(error: unknown): void {
    if (codeOf(error) === "RUN_LOCKED") {
      this.pause();
      this.callbacks.onRunLocked?.();
      return;
    }
    this.callbacks.onError?.(error instanceof Error ? error.message : "發生未知錯誤。");
  }

  private async waitForRunning(): Promise<boolean> {
    if (this.stopState !== null) return false;
    if (!this.paused) return true;
    await new Promise<void>((resolve) => { this.resumeWaiters.push(resolve); });
    return this.stopState === null && !this.paused;
  }

  private releaseResumeWaiters(): void {
    const waiters = this.resumeWaiters;
    this.resumeWaiters = [];
    for (const resolve of waiters) resolve();
  }

  private noteNetworkDecision(category: "network" | "overloaded"): void {
    this.consecutiveTimeoutDecisions = 0;
    this.consecutiveNetworkDecisions += 1;
    if (this.consecutiveNetworkDecisions < 3) return;
    this.setProviderStop(
      "paused",
      category,
      category === "overloaded"
        ? "供應商連續無法服務，已暫停。請稍後手動解除。"
        : "連續三個決策都無法連線，已暫停。請檢查網路後手動解除。",
    );
  }

  private noteTimeout(): void {
    this.consecutiveNetworkDecisions = 0;
    this.consecutiveTimeoutDecisions += 1;
    if (this.consecutiveTimeoutDecisions >= 3) {
      this.setProviderStop(
        "paused",
        "timeout",
        "連續三個決策逾時，已暫停。請稍後手動解除。",
      );
    }
  }

  private noteRefusal(): void {
    const cutoff = this.now() - 10 * 60_000;
    while ((this.refusalTimes[0] ?? Number.POSITIVE_INFINITY) < cutoff) {
      this.refusalTimes.shift();
    }
    this.refusalTimes.push(this.now());
    if (this.refusalTimes.length >= 3) {
      this.setProviderStop(
        "paused",
        "refusal",
        "模型在十分鐘內拒答三次，已暫停。角色設定或劇情可能觸發安全規則。",
      );
    }
  }

  private noteDecisionResult(fallback: boolean): void {
    this.fallbackHistory.push(fallback);
    if (this.fallbackHistory.length > 20) this.fallbackHistory.shift();
    if (
      this.fallbackHistory.length === 20 &&
      this.fallbackHistory.filter(Boolean).length / this.fallbackHistory.length > 0.3
    ) {
      this.setProviderStop(
        "paused",
        "circuit_breaker",
        "最近二十個決策中規則備援超過三成，已暫停。",
      );
    }
  }

  private resetRateLimitStreak(): void {
    this.consecutiveRateLimits = 0;
    this.consecutiveRateLimitWaitMs = 0;
  }

  private syncBudgetStop(): void {
    const dimension = this.budgetGuard.stopReason;
    if (dimension === null) return;
    const labels: Record<BudgetDimension, string> = {
      calls: "呼叫次數",
      tokens: "token 數",
      usd: "美元金額",
    };
    this.setProviderStop(
      "stopped",
      `budget_${dimension}`,
      `本局的${labels[dimension]}預算已用完，請調整預算後手動解除停止。`,
    );
  }

  private setProviderStop(
    kind: SchedulerStopState["kind"],
    reason: SchedulerStopReason,
    message: string,
  ): void {
    if (this.stopState !== null) return;
    this.stopState = { kind, reason, message };
    this.paused = true;
    this.stepping = false;
    this.callbacks.onPauseChange?.(true);
    this.callbacks.onStopChange?.(this.stopState);
    this.releaseResumeWaiters();
  }
}
