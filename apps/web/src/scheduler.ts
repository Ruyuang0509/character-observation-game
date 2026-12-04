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
import type { ProposalProvider, RepairInstruction } from "./provider.js";
import { whitelistModelOutput } from "./provider.js";

export type SimulationSpeed = 0.5 | 1 | 2 | 4;

export interface SchedulerCallbacks {
  readonly onCommit?: (result: CommitResult) => void | Promise<void>;
  readonly onAdvance?: (events: readonly CommittedEvent[], stateHash: string) => void | Promise<void>;
  readonly onError?: (message: string) => void;
  readonly onRunLocked?: () => void;
  readonly onPauseChange?: (paused: boolean) => void;
}

export interface SchedulerOptions {
  readonly intervalMs?: number;
  readonly delay?: (milliseconds: number) => Promise<void>;
}

interface QueuedDecision {
  readonly pending: PendingDecision;
  readonly order: number;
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

  private timer: ReturnType<typeof setInterval> | null = null;
  private tickRemainder = 0;
  private stepping = false;
  private advanceBusy = false;
  private readonly pendingQueue: QueuedDecision[] = [];
  private readonly running = new Set<Promise<void>>();
  private resumeWaiters: Array<() => void> = [];
  private readonly intervalMs: number;
  private readonly delay: (milliseconds: number) => Promise<void>;
  private mutationTail: Promise<void> = Promise.resolve();
  private enqueueOrder = 0;
  private flushCutoff: number | null = null;
  private providerCallsInFlight = 0;
  private proposalSubmissionsInFlight = 0;

  constructor(
    readonly backend: SchedulerBackend,
    readonly provider: ProposalProvider,
    readonly callbacks: SchedulerCallbacks = {},
    options: SchedulerOptions = {},
  ) {
    this.intervalMs = options.intervalMs ?? 500;
    this.delay = options.delay ?? ((milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)));
  }

  get idle(): boolean {
    return !this.advanceBusy &&
      this.providerCallsInFlight === 0 &&
      this.proposalSubmissionsInFlight === 0;
  }

  start(): void {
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
    while (!this.paused && this.running.size < 2 && this.pendingQueue.length > 0) {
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
    let context = await this.withMutation(() =>
      this.callBackend(() => this.backend.openDecision(pending)));
    let repair: RepairInstruction | undefined;
    let lastProposalId: string | undefined;
    let modelCalls = 0;

    while (modelCalls < context.max_model_calls) {
      await this.waitForRunning();
      modelCalls += 1;
      const providerResult = await this.requestProvider(context, repair);
      if (providerResult.kind === "refusal") {
        await this.abandonFresh(pending, "refused", modelCalls);
        return;
      }
      if (providerResult.kind === "timeout" || providerResult.kind === "bad_output") {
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
          provider: "mock",
          model: "mock-deterministic-1",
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
          context = await this.withMutation(() =>
            this.callBackend(() => this.backend.openDecision(pending)));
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
    await this.callbacks.onCommit?.(result);
    this.enqueuePending(result.pending_decisions);
    if (this.stepping && result.events.length > 0) this.pause();
  }

  private async abandonFresh(
    pending: PendingDecision,
    reason: "aborted" | "timeout" | "refused" | "parse_failed" | "budget",
    attemptsUsed: number,
  ): Promise<CommitResult> {
    this.proposalSubmissionsInFlight += 1;
    try {
      return await this.withMutation(async () => {
        const fresh = await this.callBackend(() => this.backend.openDecision(pending));
        const committed = await this.callBackend(() => this.backend.abandon(fresh, reason, attemptsUsed));
        await this.didCommit(committed);
        return committed;
      });
    } finally {
      this.proposalSubmissionsInFlight -= 1;
    }
  }

  private async requestProvider(
    context: DecisionContext,
    repair: RepairInstruction | undefined,
  ): Promise<Awaited<ReturnType<ProposalProvider["request"]>>> {
    this.providerCallsInFlight += 1;
    try {
      return await this.provider.request(context, repair);
    } finally {
      this.providerCallsInFlight -= 1;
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

  private async waitForRunning(): Promise<void> {
    if (!this.paused) return;
    await new Promise<void>((resolve) => { this.resumeWaiters.push(resolve); });
  }

  private releaseResumeWaiters(): void {
    const waiters = this.resumeWaiters;
    this.resumeWaiters = [];
    for (const resolve of waiters) resolve();
  }
}
