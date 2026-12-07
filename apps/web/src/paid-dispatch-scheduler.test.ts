import { describe, expect, it } from "vitest";

import {
  validatorFor,
  type ActionProposal,
  type AdvanceResponse,
  type BudgetDimension,
  type BudgetEntry,
  type BudgetLimitsResponse,
  type BudgetPermitResponse,
  type BudgetReport,
  type BudgetSettlementResponse,
  type BudgetState,
  type CommitResult,
  type CommittedEvent,
  type DecisionContext,
  type ErrorResponse,
  type ModelOutput,
  type PendingDecision,
  type Sha256,
} from "@cog/contracts";
import {
  createBuiltInSample,
  issueDecision,
  nextEventChainHash,
  withStateHash,
  type CanonicalJsonValue,
  type EngineState,
} from "@cog/engine";
import type {
  AnthropicPermitRequest,
  AnthropicSettlementReport,
  PermitAttempt,
  PermitRequestIdentity,
} from "@cog/provider-anthropic";

import { HttpError, type SchedulerBackend } from "./api.js";
import { BudgetGuard, type BudgetView } from "./budget-guard.js";
import type { BudgetPermitEnvelope } from "./paid-dispatch-envelope.js";
import { PaidDispatchStore } from "./paid-dispatch-store.js";
import type {
  ProposalProvider,
  ProviderRequestOptions,
  ProviderResult,
  RepairInstruction,
} from "./provider.js";
import { SimulationScheduler } from "./scheduler.js";

const RUN_ID = "run_01paiddispatch";
const DEFAULT_LIMITS: BudgetState["limits"] = {
  calls: 600,
  usd: 0.5,
  tokens: 2_000_000,
};

function frozenBudgetState(
  flag: "hard_stopped" | "awaiting_resume" | "waiting_for_settlement",
): BudgetState {
  const hardStopped = flag === "hard_stopped";
  const waitingForSettlement = flag === "waiting_for_settlement";
  const state: BudgetState = {
    limits: { calls: 2, usd: 0.1, tokens: 2_000_000 },
    used: {
      calls: hardStopped ? 2 : 1,
      settled_usd: 0,
      reserved_usd: waitingForSettlement ? 0.1 : 0,
      settled_tokens: 0,
      reserved_tokens: 0,
    },
    available: {
      calls: hardStopped ? 0 : 1,
      usd: waitingForSettlement ? 0 : 0.1,
      tokens: 2_000_000,
    },
    thresholds: {
      warning_limits: hardStopped ? ["calls"] : [],
      exhausted_limits: hardStopped ? ["calls"] : [],
      hard_stopped: hardStopped,
      awaiting_resume: flag === "awaiting_resume",
      waiting_for_settlement: waitingForSettlement,
    },
  };
  expect(validatorFor<BudgetState>("BudgetState")(state)).toBe(true);
  return state;
}

class MemoryStorage implements Storage {
  readonly #values = new Map<string, string>();

  get length(): number { return this.#values.size; }
  clear(): void { this.#values.clear(); }
  getItem(key: string): string | null { return this.#values.get(key) ?? null; }
  key(index: number): string | null { return [...this.#values.keys()][index] ?? null; }
  removeItem(key: string): void { this.#values.delete(key); }
  setItem(key: string, value: string): void { this.#values.set(key, value); }
}

function withDramaticTrigger(state: EngineState): {
  readonly state: EngineState;
  readonly trigger: PendingDecision;
} {
  const actorId = "chr_xiaoqing";
  const stateVersion = state.world.state_version + 1;
  const seq = state.world.last_event_seq + 1;
  const event: CommittedEvent = {
    event_id: `evt_${String(seq).padStart(6, "0")}`,
    run_id: RUN_ID,
    seq,
    state_version: stateVersion,
    tick: state.world.sim_tick,
    type: "environment_event",
    actor_id: null,
    payload: { kind: "paid_dispatch_test" },
    source: "rule",
    decision_id: null,
    proposal_id: null,
    cause_event_ids: [],
    perceived_by: [actorId],
    log_text: "付費派工測試事件。",
  };
  const trigger: PendingDecision = {
    actor_id: actorId,
    reason: "perceived_event",
    source_event_id: event.event_id,
    not_before_tick: state.world.sim_tick,
  };
  return {
    state: withStateHash({
      ...state,
      world: {
        ...state.world,
        run_id: RUN_ID,
        state_version: stateVersion,
        last_event_seq: seq,
      },
      events: [...state.events, event],
      pendingDecisions: [trigger],
      eventChainHead: nextEventChainHash(
        state.eventChainHead,
        event as unknown as CanonicalJsonValue,
      ),
    }),
    trigger,
  };
}

function paidContext(turn: number): DecisionContext {
  const prepared = withDramaticTrigger(createBuiltInSample());
  const context = issueDecision(prepared.state, {
    actorId: "chr_xiaoqing",
    decisionId: `dec_paidflow${String(turn).padStart(10, "0")}`,
    turnId: turn,
    leaseExpiresAt: "2030-01-01T00:00:00.000Z",
    maxModelCalls: 3,
    trigger: prepared.trigger,
  }).context;
  const paid = { ...context, semantic_attempt_limit: 3 };
  expect(validatorFor<DecisionContext>("DecisionContext")(paid)).toBe(true);
  return paid;
}

function causeFor(turn: number): Sha256 {
  return `sha256:${turn.toString(16).padStart(64, "0")}` as Sha256;
}

function pendingFor(turn: number): PendingDecision {
  return {
    actor_id: `chr_paidactor${String(turn).padStart(2, "0")}`,
    reason: "perceived_event",
    source_event_id: `evt_${String(turn).padStart(6, "0")}`,
    not_before_tick: 1080,
  };
}

const OUTPUT: ModelOutput = {
  action_type: "wait",
  target_id: "none",
  affordance_id: "none",
  item_id: "none",
  item_mode: "none",
  utterance: "",
  tone: "none",
  share_fact_id: "none",
  wait_minutes: 5,
  intent: "稍等一下",
  appraisal: { target_id: "none", feeling: "none" },
  desired_but_unavailable: "",
};

function committed(context: DecisionContext, proposalId: string | null): CommitResult {
  const result: CommitResult = {
    schema_version: "cog.v1",
    status: "committed",
    replayed: false,
    run_id: context.run_id,
    decision_id: context.decision_id,
    proposal_id: proposalId,
    state_version: 1,
    sim_tick: 1080,
    events: [{
      event_id: "evt_000099",
      run_id: context.run_id,
      seq: 99,
      state_version: 1,
      tick: 1080,
      type: "decision_fallback",
      actor_id: context.actor_id,
      payload: {},
      source: proposalId === null ? "fallback" : "model",
      decision_id: context.decision_id,
      proposal_id: proposalId,
      cause_event_ids: [],
      perceived_by: [context.actor_id],
      log_text: "已提交測試事件。",
    }],
    changed: { characters: [], relationships: [], objects: [], items: [], threads: [] },
    memories_written: [],
    pending_decisions: [],
    state_hash: `sha256:${"0".repeat(64)}`,
  };
  expect(validatorFor<CommitResult>("CommitResult")(result)).toBe(true);
  return result;
}

interface LedgerEntry {
  readonly request: AnthropicPermitRequest;
  state: "reserved" | "usage_unknown" | "settled";
  actualUsd: number | null;
  cachedSettlement?: BudgetSettlementResponse;
}

class ContractBudgetBackend implements SchedulerBackend {
  readonly permitRequests: AnthropicPermitRequest[] = [];
  readonly permitBodies: string[] = [];
  readonly settlementReports: AnthropicSettlementReport[] = [];
  readonly proposals: ActionProposal[] = [];
  readonly entries = new Map<string, LedgerEntry>();
  limits = { ...DEFAULT_LIMITS };
  calls = 0;
  settledUsd = 0;
  reservedUsd = 0;
  settledTokens = 0;
  reservedTokens = 0;
  openCount = 0;
  advanceCount = 0;
  householdFailures = 0;
  settlementFailures = 0;
  resumeRefusalMessage: string | null = null;
  fitOnlyOneReservation = false;
  pendingRefusals = 0;
  awaitingResume = false;
  reconciliationPending = false;

  async advance(): Promise<AdvanceResponse> {
    this.advanceCount += 1;
    const response: AdvanceResponse = {
      schema_version: "cog.v1",
      state_version: 1,
      sim_tick: 1081,
      events: [],
      pending_decisions: [],
      stopped_by: "max_ticks",
      state_hash: `sha256:${"0".repeat(64)}`,
    };
    expect(validatorFor<AdvanceResponse>("AdvanceResponse")(response)).toBe(true);
    return response;
  }

  async openDecision(): Promise<DecisionContext> {
    this.openCount += 1;
    return paidContext(this.openCount);
  }

  paidDispatchAuthority(context: DecisionContext): {
    readonly causeId: Sha256;
    readonly semanticAttemptLimit: number;
  } {
    const turn = Number(context.decision_id.slice(-10));
    return { causeId: causeFor(turn), semanticAttemptLimit: 3 };
  }

  async submitProposal(context: DecisionContext, proposal: ActionProposal): Promise<CommitResult> {
    this.proposals.push(proposal);
    return committed(context, proposal.proposal_id);
  }

  async abandon(
    context: DecisionContext,
    _reason: "aborted" | "timeout" | "refused" | "parse_failed" | "budget",
    _attemptsUsed: number,
  ): Promise<CommitResult> {
    return committed(context, null);
  }

  async acquireBudgetPermit(
    request: AnthropicPermitRequest,
    envelope?: BudgetPermitEnvelope,
  ): Promise<BudgetPermitResponse> {
    this.permitRequests.push(structuredClone(request));
    const permitBody = envelope?.bodyBytes ?? JSON.stringify({
      schema_version: "cog.v1",
      dispatch: {
        cause_id: request.cause_id,
        semantic_attempt: request.semantic_attempt,
        transport_order: request.transport_order,
        body_digest: request.body_digest,
      },
      decision_id: request.decision_id,
      model: request.model,
      price_table_version: request.price_table_version,
      request_variant: request.request_variant,
      retry_of_request_id: request.retry_of_request_id,
      input_tokens_upper_bound: request.input_tokens_upper_bound,
      max_output_tokens: request.max_tokens,
    });
    this.permitBodies.push(permitBody);
    expect(validatorFor("BudgetPermitRequest")(JSON.parse(permitBody))).toBe(true);

    if (this.householdFailures > 0) {
      this.householdFailures -= 1;
      throw this.contractError("RATE_LIMITED", undefined, 1_234, [{
        code: "FIELD_COMBINATION",
        path: "/budget/rate_cap",
        detail: "model_call_rate_cap_400_per_30_minutes",
      }]);
    }

    const existing = this.entries.get(request.request_id);
    if (existing !== undefined) {
      return this.permitResponse(
        existing,
        existing.state === "reserved" ? "dispatch_claimed" : existing.state,
        false,
      );
    }

    if (this.calls >= this.limits.calls) {
      throw this.contractError("RUN_BUDGET_EXHAUSTED", "exhausted", null, [], ["calls"]);
    }
    if (this.fitOnlyOneReservation && this.reservedUsd > 0) {
      this.pendingRefusals += 1;
      throw this.contractError("RUN_BUDGET_EXHAUSTED", "pending", 1, [], ["usd"]);
    }
    const availableUsd = Math.max(0, this.limits.usd - this.settledUsd - this.reservedUsd);
    const availableTokens = Math.max(0, this.limits.tokens - this.settledTokens - this.reservedTokens);
    if (request.cost_upper_bound_usd > availableUsd
      || request.total_tokens_upper_bound > availableTokens) {
      const blockedBy: BudgetDimension[] = [
        ...(request.cost_upper_bound_usd > availableUsd ? ["usd" as const] : []),
        ...(request.total_tokens_upper_bound > availableTokens ? ["tokens" as const] : []),
      ];
      const pending = this.reservedUsd > 0 || this.reservedTokens > 0;
      if (pending) this.pendingRefusals += 1;
      throw this.contractError(
        "RUN_BUDGET_EXHAUSTED",
        pending ? "pending" : "insufficient_balance",
        pending ? 1 : null,
        [],
        blockedBy,
      );
    }

    const entry: LedgerEntry = {
      request: structuredClone(request),
      state: "reserved",
      actualUsd: null,
    };
    this.entries.set(request.request_id, entry);
    this.calls += 1;
    this.reservedUsd += request.cost_upper_bound_usd;
    this.reservedTokens += request.total_tokens_upper_bound;
    return this.permitResponse(entry, "reserved", true);
  }

  async settleBudget(
    _runId: string,
    report: AnthropicSettlementReport,
  ): Promise<BudgetSettlementResponse> {
    this.settlementReports.push(structuredClone(report));
    expect(validatorFor("BudgetSettlementRequest")(report.settlement)).toBe(true);
    if (this.settlementFailures > 0) {
      this.settlementFailures -= 1;
      throw new Error("settlement sink unavailable");
    }
    const entry = this.entries.get(report.request_id);
    if (entry === undefined) throw new Error("unknown reservation");
    if (entry.cachedSettlement !== undefined) return structuredClone(entry.cachedSettlement);

    const reservedUsd = entry.request.cost_upper_bound_usd;
    if (report.settlement.status === "usage_unknown") {
      entry.state = "usage_unknown";
      const response = this.settlementResponse(entry, null, 0, 0);
      entry.cachedSettlement = response;
      return structuredClone(response);
    }

    const tokens = report.settlement.input_tokens
      + report.settlement.output_tokens
      + report.settlement.cache_read_input_tokens
      + report.settlement.cache_write_input_tokens;
    const actualUsd = (
      report.settlement.input_tokens * entry.request.rates.input
      + report.settlement.output_tokens * entry.request.rates.output
      + report.settlement.cache_read_input_tokens * entry.request.rates.cacheRead
      + report.settlement.cache_write_input_tokens * entry.request.rates.cacheWrite
    ) / 1_000_000;
    entry.state = "settled";
    entry.actualUsd = actualUsd;
    this.reservedUsd -= reservedUsd;
    this.reservedTokens -= entry.request.total_tokens_upper_bound;
    this.settledUsd += actualUsd;
    this.settledTokens += tokens;
    const response = this.settlementResponse(
      entry,
      actualUsd,
      Math.max(0, reservedUsd - actualUsd),
      Math.max(0, actualUsd - reservedUsd),
    );
    entry.cachedSettlement = response;
    return structuredClone(response);
  }

  async budgetReport(): Promise<BudgetReport> {
    const requests: BudgetEntry[] = [...this.entries.values()].map((entry) => ({
      request_id: entry.request.request_id,
      decision_id: entry.request.decision_id,
      request_variant: entry.request.request_variant,
      retry_of_request_id: entry.request.retry_of_request_id,
      state: entry.state,
      reserved_usd: entry.request.cost_upper_bound_usd,
      reserved_tokens: entry.request.total_tokens_upper_bound,
      dispatch: {
        cause_id: entry.request.cause_id,
        semantic_attempt: entry.request.semantic_attempt,
        transport_order: entry.request.transport_order,
        body_digest: entry.request.body_digest,
      },
      actual_usd: entry.actualUsd,
    }));
    const report: BudgetReport = {
      schema_version: "cog.v1",
      run_id: RUN_ID,
      ...this.budgetState(),
      requests,
    };
    expect(validatorFor<BudgetReport>("BudgetReport")(report)).toBe(true);
    return report;
  }

  budgetReconciliationPending(): boolean {
    return this.reconciliationPending;
  }

  async resumeBudget(): Promise<BudgetLimitsResponse> {
    // The real endpoint confirms reconciliation transactionally before it may
    // still refuse resume for a hard limit.
    this.reconciliationPending = false;
    if (this.resumeRefusalMessage !== null) {
      throw this.contractError(
        "RATE_LIMITED",
        "pending",
        500,
        [],
        ["usd"],
        this.resumeRefusalMessage,
      );
    }
    const current = this.budgetState();
    if (current.thresholds?.hard_stopped === true
      || current.thresholds?.waiting_for_settlement === true) {
      throw this.contractError(
        "RUN_BUDGET_EXHAUSTED",
        current.thresholds.hard_stopped ? "exhausted" : "pending",
        null,
        [],
        current.thresholds.exhausted_limits.length > 0
          ? current.thresholds.exhausted_limits
          : ["usd"],
      );
    }
    this.awaitingResume = false;
    const response: BudgetLimitsResponse = {
      schema_version: "cog.v1",
      run_id: RUN_ID,
      ...this.budgetState(),
    };
    expect(validatorFor<BudgetLimitsResponse>("BudgetLimitsResponse")(response)).toBe(true);
    return response;
  }

  private permitResponse(
    entry: LedgerEntry,
    status: BudgetPermitResponse["status"],
    dispatchAuthorized: boolean,
  ): BudgetPermitResponse {
    const request = entry.request;
    const response: BudgetPermitResponse = {
      schema_version: "cog.v1",
      status,
      dispatch_authorized: dispatchAuthorized,
      request_id: request.request_id,
      decision_id: request.decision_id,
      reserved_calls: 1,
      reserved_usd: request.cost_upper_bound_usd,
      reserved_tokens: request.total_tokens_upper_bound,
      authorization: {
        dispatch: {
          cause_id: request.cause_id,
          semantic_attempt: request.semantic_attempt,
          transport_order: request.transport_order,
          body_digest: request.body_digest,
        },
        model: request.model,
        price_table_version: request.price_table_version,
        request_variant: request.request_variant,
        retry_of_request_id: request.retry_of_request_id,
        input_tokens_upper_bound: request.input_tokens_upper_bound,
        max_output_tokens: request.max_tokens,
      },
      remaining_calls: Math.max(0, this.limits.calls - this.calls),
      remaining_usd: Math.max(0, this.limits.usd - this.settledUsd - this.reservedUsd),
      budget: this.budgetState(),
    };
    expect(validatorFor<BudgetPermitResponse>("BudgetPermitResponse")(response)).toBe(true);
    return response;
  }

  private settlementResponse(
    entry: LedgerEntry,
    actualUsd: number | null,
    releasedUsd: number,
    overrunUsd: number,
  ): BudgetSettlementResponse {
    const response: BudgetSettlementResponse = {
      schema_version: "cog.v1",
      status: entry.state === "usage_unknown" ? "usage_unknown" : "settled",
      request_id: entry.request.request_id,
      decision_id: entry.request.decision_id,
      reserved_usd: entry.request.cost_upper_bound_usd,
      actual_usd: actualUsd,
      released_usd: releasedUsd,
      overrun_usd: overrunUsd,
      remaining_calls: Math.max(0, this.limits.calls - this.calls),
      remaining_usd: Math.max(0, this.limits.usd - this.settledUsd - this.reservedUsd),
      budget: this.budgetState(),
    };
    expect(validatorFor<BudgetSettlementResponse>("BudgetSettlementResponse")(response)).toBe(true);
    return response;
  }

  private budgetState(): BudgetState {
    const exhaustedLimits: BudgetDimension[] = [
      ...(this.calls >= this.limits.calls ? ["calls" as const] : []),
      ...(this.settledUsd >= this.limits.usd ? ["usd" as const] : []),
      ...(this.settledTokens >= this.limits.tokens ? ["tokens" as const] : []),
    ];
    const totalUsd = this.settledUsd + this.reservedUsd;
    const warningLimits: Array<"calls" | "usd"> = [
      ...(this.limits.calls > 0 && this.calls / this.limits.calls >= 0.8
        ? ["calls" as const]
        : []),
      ...(this.limits.usd > 0 && totalUsd / this.limits.usd >= 0.8
        ? ["usd" as const]
        : []),
    ];
    const availableUsd = Math.max(0, this.limits.usd - totalUsd);
    const availableTokens = Math.max(
      0,
      this.limits.tokens - this.settledTokens - this.reservedTokens,
    );
    const hardStopped = exhaustedLimits.length > 0;
    if (hardStopped) this.awaitingResume = true;
    const state: BudgetState = {
      limits: { ...this.limits },
      used: {
        calls: this.calls,
        settled_usd: this.settledUsd,
        reserved_usd: this.reservedUsd,
        settled_tokens: this.settledTokens,
        reserved_tokens: this.reservedTokens,
      },
      available: {
        calls: Math.max(0, this.limits.calls - this.calls),
        usd: availableUsd,
        tokens: availableTokens,
      },
      thresholds: {
        warning_limits: warningLimits,
        exhausted_limits: exhaustedLimits,
        awaiting_resume: this.awaitingResume,
        waiting_for_settlement: !hardStopped
          && (this.reservedUsd > 0 || this.reservedTokens > 0)
          && (availableUsd === 0 || availableTokens === 0),
        hard_stopped: hardStopped,
      },
    };
    expect(validatorFor<BudgetState>("BudgetState")(state)).toBe(true);
    return state;
  }

  private contractError(
    code: "RATE_LIMITED" | "RUN_BUDGET_EXHAUSTED",
    reason: "exhausted" | "insufficient_balance" | "pending" | undefined,
    retryAfterMs: number | null,
    violations: ErrorResponse["error"]["violations"],
    blockedBy: readonly BudgetDimension[] = [],
    message: string = code,
  ): HttpError {
    const response: ErrorResponse = {
      schema_version: "cog.v1",
      request_id: "req_paiderror0001",
      error: {
        code,
        http_status: 429,
        message,
        retryable: reason !== "exhausted",
        retry_hint: {
          kind: reason === "exhausted" ? "stop" : "wait_and_retry",
          attempts_left: 2,
          ...(retryAfterMs === null ? {} : { retry_after_ms: retryAfterMs }),
        },
        violations,
        ...(reason === undefined ? {} : {
          budget_failure: {
            reason,
            blocked_by: blockedBy as [BudgetDimension, ...BudgetDimension[]],
          },
        }),
      },
    };
    expect(validatorFor<ErrorResponse>("ErrorResponse")(response)).toBe(true);
    return new HttpError(429, response);
  }
}

type PaidProviderMode =
  | "normal"
  | "refusal"
  | "repair"
  | "repair_too_large"
  | "missing_provider_id"
  | "provider_retry"
  | "provider_retry_exhausted"
  | "truncation"
  | "missing_usage"
  | "pending_settlement";

class PaidTestProvider implements ProposalProvider {
  readonly id = "anthropic";
  readonly rateLimits = {
    maxConcurrent: 2,
    maxCallsPerMinute: 12,
    burst: 2,
    minIntervalMs: 500,
  };
  providerPosts = 0;
  requestInvocations = 0;
  activePosts = 0;
  maxActivePosts = 0;
  readonly mode: PaidProviderMode;
  holdFirstPost: Promise<void> | null = null;
  onFirstPost: (() => void) | null = null;

  constructor(mode: PaidProviderMode = "normal") {
    this.mode = mode;
  }

  async request(
    context: DecisionContext,
    _repair?: RepairInstruction,
    options?: ProviderRequestOptions,
  ): Promise<ProviderResult> {
    this.requestInvocations += 1;
    if (typeof options?.permitIdentity !== "function"
      || options.acquireCallPermit === undefined
      || options.settleCallPermit === undefined) {
      throw new Error("modern paid callbacks are required");
    }
    if (this.mode === "repair_too_large" && this.requestInvocations === 2) {
      return {
        kind: "bad_output",
        latencyMs: 0,
        permitRefusal: { kind: "permit_refusal", reason: "repair_too_large" },
      };
    }
    const reports: AnthropicSettlementReport[] = [];
    const attempts = this.mode === "truncation" ? 2 : 1;
    let parent: string | null = options.retryOfRequestId ?? null;
    for (let attemptIndex = 0; attemptIndex < attempts; attemptIndex += 1) {
      const attempt: PermitAttempt = {
        attempt: attemptIndex,
        request_variant: attemptIndex === 0
          ? options.requestVariant ?? "initial"
          : "truncation_retry",
        retry_of_request_id: parent,
      };
      const identity = await options.permitIdentity(attempt);
      const request = this.permitRequest(context, identity, attempt);
      let granted: BudgetPermitResponse | boolean;
      try {
        granted = await options.acquireCallPermit(request);
      } catch {
        return { kind: "bad_output", latencyMs: 0 };
      }
      if (granted === false || granted === true || !granted.dispatch_authorized) {
        return { kind: "bad_output", latencyMs: 0 };
      }
      parent = request.request_id;
      this.providerPosts += 1;
      this.activePosts += 1;
      this.maxActivePosts = Math.max(this.maxActivePosts, this.activePosts);
      if (this.providerPosts === 1) {
        this.onFirstPost?.();
        if (this.holdFirstPost !== null) await this.holdFirstPost;
      }
      this.activePosts -= 1;

      const report: AnthropicSettlementReport = {
        request_id: request.request_id,
        decision_id: request.decision_id,
        body_digest: request.body_digest,
        settlement: this.mode === "missing_usage"
          ? {
              schema_version: "cog.v1",
              status: "usage_unknown",
              receipt: {
                body_digest: request.body_digest,
                provider_response_id: `msg_paid${String(this.providerPosts).padStart(8, "0")}`,
                outcome: "complete",
              },
            }
          : {
              schema_version: "cog.v1",
              status: "settled",
              receipt: {
                body_digest: request.body_digest,
                provider_response_id: `msg_paid${String(this.providerPosts).padStart(8, "0")}`,
                outcome: (this.mode === "provider_retry" && this.requestInvocations === 1)
                  || this.mode === "missing_provider_id"
                  || this.mode === "provider_retry_exhausted"
                  ? "rate_limited"
                  : attemptIndex === 0 && attempts === 2
                    ? "max_tokens"
                    : "complete",
              },
              input_tokens: 0,
              output_tokens: 0,
              cache_read_input_tokens: 0,
              cache_write_input_tokens: 0,
            },
      };
      expect(validatorFor("BudgetSettlementRequest")(report.settlement)).toBe(true);
      const delivered = await options.settleCallPermit(report);
      if (this.mode === "pending_settlement" && delivered === false) {
        const deliveredAgain = await options.settleCallPermit(report);
        if (deliveredAgain === false) reports.push(report);
      }
    }
    if ((this.mode === "repair" || this.mode === "repair_too_large")
        && this.requestInvocations === 1) {
      return { kind: "success", output: { malformed: true }, latencyMs: 1 };
    }
    if ((this.mode === "provider_retry" && this.requestInvocations === 1)
      || this.mode === "missing_provider_id"
      || this.mode === "provider_retry_exhausted") {
      return {
        kind: "provider_error",
        category: "rate_limited",
        status: 429,
        retryAfterMs: 700,
        providerRequestId: this.mode === "missing_provider_id"
          ? null
          : "msg_paid_rate_limit_01",
        latencyMs: 1,
      };
    }
    if (this.mode === "refusal") return { kind: "refusal", latencyMs: 1 };
    return {
      kind: "success",
      output: OUTPUT,
      latencyMs: 1,
      ...(reports.length === 0 ? {} : {
        pending_settlement: reports[0],
        pending_settlements: reports,
      }),
    };
  }

  private permitRequest(
    context: DecisionContext,
    identity: PermitRequestIdentity,
    attempt: PermitAttempt,
  ): AnthropicPermitRequest {
    const suffix = String((identity.semantic_attempt * 4 + identity.transport_order) % 10);
    return {
      schema_version: "cog.v1",
      request_id: identity.request_id,
      decision_id: context.decision_id,
      request_variant: attempt.request_variant,
      retry_of_request_id: attempt.retry_of_request_id,
      cause_id: identity.cause_id,
      semantic_attempt: identity.semantic_attempt,
      transport_order: identity.transport_order,
      template_id: context.prompt_template_version,
      model: "claude-haiku-5-5",
      body_digest: `sha256:${suffix.repeat(64)}` as Sha256,
      body_byte_length: 1_000,
      max_tokens: attempt.request_variant === "truncation_retry" ? 800 : 400,
      input_tokens_upper_bound: 600,
      output_tokens_upper_bound: attempt.request_variant === "truncation_retry" ? 800 : 400,
      total_tokens_upper_bound: attempt.request_variant === "truncation_retry" ? 1_400 : 1_000,
      cost_upper_bound_usd: 0.1,
      cost_upper_bound_nanos: 100_000_000,
      price_table_version: "anthropic-2026-12-05",
      rates: { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 1.25 },
    };
  }
}

function paidStore(storage = new MemoryStorage()): PaidDispatchStore {
  let next = 0;
  return new PaidDispatchStore(storage, {
    createRequestId: () => `req_paidflow${String(++next).padStart(10, "0")}`,
  });
}

function schedulerFor(
  backend: ContractBudgetBackend,
  provider: ProposalProvider,
  store: PaidDispatchStore,
  options: {
    readonly guard?: BudgetGuard;
    readonly delay?: (milliseconds: number) => Promise<void>;
    readonly now?: () => number;
    readonly onBudgetChange?: (view: BudgetView) => void;
  } = {},
): SimulationScheduler {
  let clock = 0;
  const delay = options.delay ?? (async (milliseconds: number) => { clock += milliseconds; });
  return new SimulationScheduler(backend, provider, {
    onBudgetChange: (_usage, view) => { options.onBudgetChange?.(view); },
  }, {
    intervalMs: 60_000,
    budgetGuard: options.guard ?? new BudgetGuard(),
    paidDispatchStore: store,
    delay,
    now: options.now ?? (() => clock),
  });
}

async function runDecision(scheduler: SimulationScheduler, turn: number): Promise<void> {
  scheduler.enqueuePending([pendingFor(turn)]);
  scheduler.start();
  await scheduler.flush();
}

describe("SimulationScheduler paid-dispatch browser path", () => {
  it("warns on the fourth of five calls, sends the fifth, blocks the sixth, and freezes advance", async () => {
    const backend = new ContractBudgetBackend();
    backend.limits = { calls: 5, usd: 100, tokens: 2_000_000 };
    const provider = new PaidTestProvider();
    const views: BudgetView[] = [];
    const scheduler = schedulerFor(backend, provider, paidStore(), {
      onBudgetChange: (view) => { views.push(view); },
    });

    for (let turn = 1; turn <= 6; turn += 1) await runDecision(scheduler, turn);

    expect(provider.providerPosts).toBe(5);
    expect(backend.permitRequests).toHaveLength(5);
    expect(backend.proposals).toHaveLength(5);
    expect(views.some((view) => view.usage.calls === 4
      && view.warningLimits.includes("calls")
      && !view.hardStopped)).toBe(true);
    expect(scheduler.stopState).toMatchObject({
      kind: "stopped",
      exhaustedLimits: ["calls"],
    });
    expect(scheduler.stopState?.message).toContain("呼叫次數");

    await scheduler.tickNow(1);
    expect(backend.advanceCount).toBe(0);
    scheduler.stop();
  });

  it.each([
    "hard_stopped",
    "awaiting_resume",
    "waiting_for_settlement",
  ] as const)("does not call advance from tickNow or clockPulse while %s is true", async (flag) => {
    const backend = new ContractBudgetBackend();
    const scheduler = schedulerFor(backend, new PaidTestProvider(), paidStore());
    scheduler.applyAuthoritativeBudget(frozenBudgetState(flag));
    scheduler.paused = false;

    await scheduler.tickNow(1);
    await (scheduler as unknown as { clockPulse(): Promise<void> }).clockPulse();

    expect(backend.advanceCount).toBe(0);
    scheduler.stop();
  });

  it("raises a hard-stop limit, resumes on the server, and advances again", async () => {
    const backend = new ContractBudgetBackend();
    backend.limits = { calls: 1, usd: 100, tokens: 2_000_000 };
    const scheduler = schedulerFor(backend, new PaidTestProvider(), paidStore());

    await runDecision(scheduler, 1);
    expect(scheduler.stopState?.exhaustedLimits).toEqual(["calls"]);

    backend.limits = { calls: 2, usd: 100, tokens: 2_000_000 };
    scheduler.applyAuthoritativeBudgetReport(await backend.budgetReport());
    expect(scheduler.budgetGuard.view).toMatchObject({
      hardStopped: false,
      awaitingResume: true,
    });

    await expect(scheduler.resumeBudget()).resolves.toMatchObject({
      thresholds: { awaiting_resume: false },
    });
    expect(scheduler.stopState).toBeNull();
    scheduler.start();
    await scheduler.tickNow(1);

    expect(backend.advanceCount).toBe(1);
    scheduler.stop();
  });

  it("keeps the local hard stop and surfaces the server reason when resume is refused", async () => {
    const backend = new ContractBudgetBackend();
    backend.limits = { calls: 1, usd: 100, tokens: 2_000_000 };
    const scheduler = schedulerFor(backend, new PaidTestProvider(), paidStore());

    await runDecision(scheduler, 1);
    backend.limits = { calls: 2, usd: 100, tokens: 2_000_000 };
    scheduler.applyAuthoritativeBudgetReport(await backend.budgetReport());
    const stopped = scheduler.stopState;
    scheduler.clearStop();
    expect(scheduler.stopState).toEqual(stopped);
    backend.resumeRefusalMessage = "仍有待結算，伺服器拒絕恢復。";

    await expect(scheduler.resumeBudget()).rejects.toThrow("仍有待結算，伺服器拒絕恢復。");

    expect(scheduler.stopState).toEqual(stopped);
    expect(scheduler.budgetGuard.view.awaitingResume).toBe(true);
    expect(backend.advanceCount).toBe(0);
    scheduler.stop();
  });

  it("gives a truncation resend its own permit and links it to the first transport", async () => {
    const backend = new ContractBudgetBackend();
    const provider = new PaidTestProvider("truncation");
    const scheduler = schedulerFor(backend, provider, paidStore());

    await runDecision(scheduler, 1);

    expect(provider.providerPosts).toBe(2);
    expect(backend.permitRequests).toHaveLength(2);
    const [first, second] = backend.permitRequests;
    expect(first).toMatchObject({
      request_variant: "initial",
      retry_of_request_id: null,
      transport_order: 1,
    });
    expect(second).toMatchObject({
      request_variant: "truncation_retry",
      retry_of_request_id: first?.request_id,
      transport_order: 2,
    });
    expect(second?.request_id).not.toBe(first?.request_id);
    expect(backend.settlementReports).toHaveLength(2);
    scheduler.stop();
  });

  it("starts a fresh permit identity for a semantic format repair", async () => {
    const backend = new ContractBudgetBackend();
    const provider = new PaidTestProvider("repair");
    const scheduler = schedulerFor(backend, provider, paidStore());

    await runDecision(scheduler, 1);

    expect(provider.providerPosts).toBe(2);
    expect(backend.permitRequests.map((request) => ({
      id: request.request_id,
      semantic: request.semantic_attempt,
      transport: request.transport_order,
      variant: request.request_variant,
      parent: request.retry_of_request_id,
    }))).toEqual([
      {
        id: backend.permitRequests[0]?.request_id,
        semantic: 1,
        transport: 1,
        variant: "initial",
        parent: null,
      },
      {
        id: backend.permitRequests[1]?.request_id,
        semantic: 2,
        transport: 1,
        variant: "initial",
        parent: null,
      },
    ]);
    expect(backend.permitRequests[1]?.request_id)
      .not.toBe(backend.permitRequests[0]?.request_id);
    expect(backend.proposals).toHaveLength(1);
    scheduler.stop();
  });

  it("surfaces reconciliation independently and clears it after server resume", async () => {
    const backend = new ContractBudgetBackend();
    backend.reconciliationPending = true;
    const scheduler = schedulerFor(backend, new PaidTestProvider(), paidStore());

    scheduler.applyAuthoritativeBudgetReport(await backend.budgetReport());
    expect(scheduler.budgetGuard.view).toMatchObject({
      pendingReconciliation: true,
      hardStopped: false,
      awaitingResume: false,
    });

    backend.reconciliationPending = false;
    await scheduler.resumeBudget();
    expect(scheduler.budgetGuard.view.pendingReconciliation).toBe(false);
    scheduler.stop();
  });

  it("clears a released budget stop after reconciliation confirmation", async () => {
    const backend = new ContractBudgetBackend();
    backend.limits = { calls: 1, usd: 100, tokens: 2_000_000 };
    backend.calls = 1;
    backend.reconciliationPending = true;
    const scheduler = schedulerFor(backend, new PaidTestProvider(), paidStore());

    scheduler.applyAuthoritativeBudgetReport(await backend.budgetReport());
    expect(scheduler.budgetGuard.view).toMatchObject({
      pendingReconciliation: true,
      hardStopped: true,
      awaitingResume: true,
    });
    expect(scheduler.stopState?.reason).toBe("budget_calls");

    backend.limits = { calls: 2, usd: 100, tokens: 2_000_000 };
    await expect(scheduler.confirmBudgetReconciliation()).resolves.toMatchObject({
      thresholds: {
        hard_stopped: false,
        awaiting_resume: false,
      },
    });
    expect(scheduler.budgetGuard.view).toMatchObject({
      pendingReconciliation: false,
      hardStopped: false,
      awaitingResume: false,
    });
    expect(scheduler.stopState).toBeNull();
    scheduler.stop();
  });

  it("keeps recent provider refusals when reconciliation releases a budget stop", async () => {
    let now = 1_000;
    const backend = new ContractBudgetBackend();
    backend.limits = { calls: 2, usd: 100, tokens: 2_000_000 };
    const provider = new PaidTestProvider("refusal");
    const scheduler = schedulerFor(backend, provider, paidStore(), {
      delay: async (milliseconds) => { now += milliseconds; },
      now: () => now,
    });

    await runDecision(scheduler, 1);
    await runDecision(scheduler, 2);
    expect(provider.providerPosts).toBe(2);
    expect(scheduler.stopState?.reason).toBe("budget_calls");

    backend.reconciliationPending = true;
    scheduler.applyAuthoritativeBudgetReport(await backend.budgetReport());
    expect(scheduler.budgetGuard.view.pendingReconciliation).toBe(true);

    backend.limits = { calls: 10, usd: 100, tokens: 2_000_000 };
    await scheduler.confirmBudgetReconciliation();
    expect(scheduler.stopState).toBeNull();

    await runDecision(scheduler, 3);
    await runDecision(scheduler, 4);

    expect(scheduler.stopState?.reason).toBe("refusal");
    expect(provider.providerPosts).toBe(3);
    scheduler.stop();
  });

  it("confirms reconciliation without clearing an unrelated usage-sync stop", async () => {
    const backend = new ContractBudgetBackend();
    backend.reconciliationPending = true;
    const scheduler = schedulerFor(backend, new PaidTestProvider(), paidStore());

    scheduler.applyAuthoritativeBudgetReport(await backend.budgetReport());
    expect(scheduler.budgetGuard.view).toMatchObject({
      pendingReconciliation: true,
      hardStopped: false,
      awaitingResume: false,
    });

    scheduler.stopForUsageSyncFailure();
    const usageSyncStop = scheduler.stopState;
    await scheduler.confirmBudgetReconciliation();
    expect(scheduler.budgetGuard.view.pendingReconciliation).toBe(false);
    expect(scheduler.stopState).toEqual(usageSyncStop);
    expect(scheduler.stopState?.reason).toBe("usage_sync");
    scheduler.stop();
  });

  it("refreshes the authoritative budget after reconciliation succeeds but resume is refused", async () => {
    const backend = new ContractBudgetBackend();
    backend.limits = { calls: 1, usd: 100, tokens: 2_000_000 };
    backend.calls = 1;
    backend.reconciliationPending = true;
    const scheduler = schedulerFor(backend, new PaidTestProvider(), paidStore());

    scheduler.applyAuthoritativeBudgetReport(await backend.budgetReport());
    expect(scheduler.budgetGuard.view.pendingReconciliation).toBe(true);
    expect(scheduler.stopState?.reason).toBe("budget_calls");

    await expect(scheduler.confirmBudgetReconciliation())
      .rejects.toThrow("RUN_BUDGET_EXHAUSTED");

    expect(backend.reconciliationPending).toBe(false);
    expect(scheduler.budgetGuard.view.pendingReconciliation).toBe(false);
    expect(scheduler.budgetGuard.view.hardStopped).toBe(true);
    expect(scheduler.stopState?.reason).toBe("budget_calls");
    scheduler.stop();
  });

  it("stops visibly before a permit or provider POST when a repair exceeds the cap", async () => {
    const backend = new ContractBudgetBackend();
    const provider = new PaidTestProvider("repair_too_large");
    const scheduler = schedulerFor(backend, provider, paidStore());

    await runDecision(scheduler, 1);

    expect(provider.providerPosts).toBe(1);
    expect(backend.permitRequests).toHaveLength(1);
    expect(scheduler.stopState).toMatchObject({
      kind: "stopped",
      reason: "paid_dispatch",
      message: "修復內容超過上限，已停止送出。",
    });
    scheduler.stop();
  });

  it("links a provider rate-limit retry and obtains a new transport permit before resending", async () => {
    const backend = new ContractBudgetBackend();
    const provider = new PaidTestProvider("provider_retry");
    const waits: number[] = [];
    let now = 0;
    const scheduler = schedulerFor(backend, provider, paidStore(), {
      now: () => now,
      delay: async (milliseconds) => {
        waits.push(milliseconds);
        now += milliseconds;
      },
    });

    await runDecision(scheduler, 1);

    const [first, retry] = backend.permitRequests;
    expect(provider.providerPosts).toBe(2);
    expect(waits).toContain(700);
    expect(first).toMatchObject({
      semantic_attempt: 1,
      transport_order: 1,
      request_variant: "initial",
      retry_of_request_id: null,
    });
    expect(retry).toMatchObject({
      semantic_attempt: 1,
      transport_order: 2,
      request_variant: "provider_retry",
      retry_of_request_id: first?.request_id,
    });
    expect(retry?.request_id).not.toBe(first?.request_id);
    expect(backend.proposals).toHaveLength(1);
    scheduler.stop();
  });

  it("pauses explicitly when a paid rate-limit response has no provider request id", async () => {
    const backend = new ContractBudgetBackend();
    const provider = new PaidTestProvider("missing_provider_id");
    const scheduler = schedulerFor(backend, provider, paidStore());

    await runDecision(scheduler, 1);

    expect(provider.providerPosts).toBe(1);
    expect(backend.permitRequests).toHaveLength(1);
    expect(backend.proposals).toHaveLength(0);
    expect(scheduler.stopState).toMatchObject({
      kind: "paused",
      reason: "rate_limited",
    });
    expect(scheduler.stopState?.message).toContain("缺少請求識別碼");
    scheduler.stop();
  });

  it("allows exactly two provider retries independent of transport order, then pauses", async () => {
    const backend = new ContractBudgetBackend();
    const provider = new PaidTestProvider("provider_retry_exhausted");
    const waits: number[] = [];
    let now = 0;
    const scheduler = schedulerFor(backend, provider, paidStore(), {
      now: () => now,
      delay: async (milliseconds) => {
        waits.push(milliseconds);
        now += milliseconds;
      },
    });

    await runDecision(scheduler, 1);

    expect(provider.providerPosts).toBe(3);
    expect(waits.slice(0, 2)).toEqual([700, 700]);
    expect(waits.at(-1)).toBe(3_600);
    expect(backend.permitRequests.map((request) => ({
      transport: request.transport_order,
      variant: request.request_variant,
    }))).toEqual([
      { transport: 1, variant: "initial" },
      { transport: 2, variant: "provider_retry" },
      { transport: 3, variant: "provider_retry" },
    ]);
    expect(backend.proposals).toHaveLength(0);
    expect(scheduler.stopState).toMatchObject({
      kind: "paused",
      reason: "rate_limited",
    });
    expect(scheduler.stopState?.message).toContain("兩次安全重試");
    scheduler.stop();
  });

  it("keeps missing usage as 待結算 and restores it from the server report after reload", async () => {
    const backend = new ContractBudgetBackend();
    const provider = new PaidTestProvider("missing_usage");
    const storage = new MemoryStorage();
    const firstGuard = new BudgetGuard();
    const first = schedulerFor(backend, provider, paidStore(storage), { guard: firstGuard });

    await runDecision(first, 1);

    expect(backend.settlementReports[0]?.settlement.status).toBe("usage_unknown");
    expect(firstGuard.view.pendingSettlementCount).toBe(1);
    expect(firstGuard.view.reservedUsd).toBe(0.1);

    const reloadedGuard = new BudgetGuard();
    const reloaded = schedulerFor(
      backend,
      new PaidTestProvider(),
      paidStore(storage),
      { guard: reloadedGuard },
    );
    await reloaded.synchronizePaidBudget(RUN_ID);

    expect(reloadedGuard.view.pendingSettlementCount).toBe(1);
    expect(reloadedGuard.view.reservedUsd).toBe(0.1);
    first.stop();
    reloaded.stop();
  });

  it("persists a rejected settlement sink and retries the identical report on next load", async () => {
    const backend = new ContractBudgetBackend();
    backend.settlementFailures = 2;
    const storage = new MemoryStorage();
    const store = paidStore(storage);
    const first = schedulerFor(
      backend,
      new PaidTestProvider("pending_settlement"),
      store,
    );

    await runDecision(first, 1);

    expect(store.pendingSettlementCount(RUN_ID)).toBe(1);
    expect(backend.settlementReports).toHaveLength(2);
    expect(backend.settlementReports[1]).toEqual(backend.settlementReports[0]);

    const reloadedStore = paidStore(storage);
    const reloaded = schedulerFor(backend, new PaidTestProvider(), reloadedStore);
    await reloaded.synchronizePaidBudget(RUN_ID);

    expect(reloadedStore.pendingSettlementCount(RUN_ID)).toBe(0);
    expect(backend.settlementReports).toHaveLength(3);
    expect(backend.settlementReports[2]).toEqual(backend.settlementReports[0]);
    first.stop();
    reloaded.stop();
  });

  it("takes over while the first provider POST is in flight and accepts its late settlement", async () => {
    const backend = new ContractBudgetBackend();
    const storage = new MemoryStorage();
    const firstProvider = new PaidTestProvider();
    let releaseFirstPost = (): void => undefined;
    firstProvider.holdFirstPost = new Promise<void>((resolve) => {
      releaseFirstPost = resolve;
    });
    let markFirstPostStarted = (): void => undefined;
    const firstPostStarted = new Promise<void>((resolve) => {
      markFirstPostStarted = resolve;
    });
    firstProvider.onFirstPost = markFirstPostStarted;
    const first = schedulerFor(backend, firstProvider, paidStore(storage));
    first.enqueuePending([pendingFor(1)]);
    first.start();
    const firstFlush = first.flush();
    await firstPostStarted;

    const firstRequestId = backend.permitRequests[0]?.request_id;
    expect(backend.settlementReports).toHaveLength(0);
    expect(backend.proposals).toHaveLength(0);

    backend.openCount = 0;
    const takeoverProvider = new PaidTestProvider();
    const takeover = schedulerFor(backend, takeoverProvider, paidStore(storage));
    await runDecision(takeover, 2);

    expect(firstProvider.providerPosts).toBe(1);
    expect(takeoverProvider.providerPosts).toBe(0);
    expect(backend.permitRequests).toHaveLength(2);
    expect(backend.permitRequests.slice(1).every((request) =>
      request.request_id === firstRequestId)).toBe(true);
    expect(backend.permitBodies[1]).toBe(backend.permitBodies[0]);
    expect(backend.settlementReports).toHaveLength(0);
    expect(backend.proposals).toHaveLength(0);
    expect(takeover.stopState?.reason).toBe("budget_pending");

    releaseFirstPost();
    await firstFlush;

    expect(backend.proposals).toHaveLength(1);
    expect(firstProvider.providerPosts + takeoverProvider.providerPosts).toBe(1);
    expect(backend.settlementReports).toHaveLength(1);
    expect(backend.settlementReports[0]).toMatchObject({
      request_id: firstRequestId,
      settlement: {
        status: "settled",
        receipt: { provider_response_id: "msg_paid00000001" },
      },
    });
    expect(backend.entries.get(firstRequestId ?? "")?.state).toBe("settled");
    first.stop();
    takeover.stop();
  });

  it("lets one in-flight hold use the balance and waits for settlement before permitting the other", async () => {
    const backend = new ContractBudgetBackend();
    backend.limits = { calls: 600, usd: 0.1, tokens: 2_000_000 };
    backend.fitOnlyOneReservation = true;
    const provider = new PaidTestProvider();
    let releaseFirst = (): void => undefined;
    let released = false;
    provider.holdFirstPost = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let now = 0;
    const views: BudgetView[] = [];
    const scheduler = schedulerFor(backend, provider, paidStore(), {
      now: () => now,
      delay: async (milliseconds) => {
        now += milliseconds;
        if (!released && backend.pendingRefusals > 0) {
          released = true;
          releaseFirst();
        }
        await Promise.resolve();
      },
      onBudgetChange: (view) => { views.push(view); },
    });

    scheduler.enqueuePending([pendingFor(1), pendingFor(2)]);
    scheduler.start();
    await scheduler.flush();

    expect(backend.pendingRefusals).toBeGreaterThanOrEqual(1);
    expect(views.some((view) => view.waitingForSettlement && !view.hardStopped)).toBe(true);
    expect(provider.providerPosts).toBe(2);
    expect(provider.maxActivePosts).toBe(1);
    expect(backend.proposals).toHaveLength(2);
    expect(scheduler.stopState).toBeNull();
    scheduler.stop();
  });

  it("backs off by the household-cap retry_after without treating it as a budget stop", async () => {
    const backend = new ContractBudgetBackend();
    backend.householdFailures = 1;
    const provider = new PaidTestProvider();
    const waits: number[] = [];
    let now = 0;
    const scheduler = schedulerFor(backend, provider, paidStore(), {
      now: () => now,
      delay: async (milliseconds) => {
        waits.push(milliseconds);
        now += milliseconds;
      },
    });

    await runDecision(scheduler, 1);

    expect(waits).toContain(1_234);
    expect(backend.permitRequests).toHaveLength(2);
    expect(backend.permitRequests[1]?.request_id).toBe(backend.permitRequests[0]?.request_id);
    expect(provider.providerPosts).toBe(1);
    expect(scheduler.stopState).toBeNull();
    scheduler.stop();
  });

  it("never asks the paid permit endpoint while the scheduler uses a mock provider", async () => {
    const backend = new ContractBudgetBackend();
    const mock: ProposalProvider = {
      id: "mock",
      async request(): Promise<ProviderResult> {
        return { kind: "success", output: OUTPUT, latencyMs: 0 };
      },
    };
    const scheduler = schedulerFor(backend, mock, paidStore());

    await runDecision(scheduler, 1);

    expect(backend.permitRequests).toHaveLength(0);
    expect(backend.proposals).toHaveLength(1);
    scheduler.stop();
  });
});
