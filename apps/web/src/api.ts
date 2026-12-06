import type {
  ActionProposal,
  AdvanceResponse,
  BudgetLimitsResponse,
  BudgetPermitRequest,
  BudgetPermitResponse,
  BudgetReport,
  BudgetSettlementResponse,
  CharacterProfile,
  ClaimResponse,
  CommitResult,
  CreateRunRequest,
  CreateRunResponse,
  CreateSaveResponse,
  DecisionContext,
  ErrorResponse,
  EventsPage,
  ImportSaveResponse,
  LoadSaveResponse,
  PendingDecision,
  RunSummary as ContractRunSummary,
  SaveSnapshot,
  UsageReport,
  Sha256,
  WorldConfig,
  WorldState,
} from "@cog/contracts";
import { validatorFor, type ContractDefinitionName } from "@cog/contracts";
import {
  ANTHROPIC_REPAIR_BOUND_VERSION,
  type AnthropicPermitRequest,
  type AnthropicSettlementReport,
} from "@cog/provider-anthropic";

import {
  assertBudgetPermitEnvelopeIdentity,
  createBudgetPermitEnvelope,
  type BudgetPermitEnvelope,
} from "./paid-dispatch-envelope.js";

export class HttpError extends Error {
  readonly response: ErrorResponse | null;
  readonly status: number;

  constructor(status: number, response: ErrorResponse | null) {
    const baseMessage = response?.error.message ?? `HTTP ${status}`;
    const requestPointer = response?.error.request_issue?.request_pointer;
    super(requestPointer === undefined
      ? baseMessage
      : `${baseMessage}（請求內容 ${requestPointer}）`);
    this.status = status;
    this.response = response;
  }

  get code(): ErrorResponse["error"]["code"] | "NETWORK" {
    return this.response?.error.code ?? "NETWORK";
  }
}

export type CreateRunOptions = Pick<CreateRunRequest, "starts" | "scheduler_mode">;
type CreateRunStarts = NonNullable<CreateRunRequest["starts"]>;

export interface SchedulerBackend {
  advance(maxTicks: number): Promise<AdvanceResponse>;
  openDecision(pending: PendingDecision): Promise<DecisionContext | null>;
  submitProposal(context: DecisionContext, proposal: ActionProposal): Promise<CommitResult>;
  abandon(context: DecisionContext, reason: "aborted" | "timeout" | "refused" | "parse_failed" | "budget", attemptsUsed: number): Promise<CommitResult | null>;
  paidDispatchAuthority?(context: DecisionContext): PaidDispatchAuthority | null;
  acquireBudgetPermit?(
    request: AnthropicPermitRequest,
    persistedEnvelope?: BudgetPermitEnvelope,
  ): Promise<BudgetPermitResponse>;
  settleBudget?(runId: string, report: AnthropicSettlementReport): Promise<BudgetSettlementResponse>;
  budgetReport?(): Promise<BudgetReport>;
  budgetReconciliationPending?(): boolean;
  resumeBudget?(): Promise<BudgetLimitsResponse>;
}

export interface PaidDispatchAuthority {
  readonly causeId: Sha256;
  readonly semanticAttemptLimit: number;
}

async function jsonResponse<T>(request: Promise<Response>): Promise<T> {
  let response: Response;
  try {
    response = await request;
  } catch {
    throw new HttpError(0, null);
  }
  if (!response.ok) {
    let body: ErrorResponse | null = null;
    try {
      body = await response.json() as ErrorResponse;
    } catch {
      body = null;
    }
    throw new HttpError(response.status, body);
  }
  if (response.status === 204) return null as T;
  return await response.json() as T;
}

function contractValue<T>(definition: ContractDefinitionName, value: unknown): T {
  const validator = validatorFor<T>(definition);
  if (validator(value)) return value;
  throw new Error(`遊戲後端回傳不符合 ${definition} 契約。`);
}

export class ApiClient implements SchedulerBackend {
  runId: string | null = null;
  lockEpoch: number | null = null;
  readonly #paidDispatchAuthorities = new Map<string, PaidDispatchAuthority>();
  #paidDispatchEnabled = false;
  #budgetReconciliationPending = false;

  enablePaidDispatch(): void {
    this.#paidDispatchEnabled = true;
  }

  private headers(): Record<string, string> {
    return {
      "content-type": "application/json",
      ...(this.lockEpoch === null ? {} : { "X-Run-Lock-Epoch": String(this.lockEpoch) }),
    };
  }

  async createRun(
    worldConfig: WorldConfig,
    profiles: CharacterProfile[],
    options?: CreateRunOptions,
  ): Promise<CreateRunResponse>;
  async createRun(
    worldConfig: WorldConfig,
    profiles: CharacterProfile[],
    starts?: CreateRunStarts,
    schedulerMode?: CreateRunRequest["scheduler_mode"],
  ): Promise<CreateRunResponse>;
  async createRun(
    worldConfig: WorldConfig,
    profiles: CharacterProfile[],
    optionsOrStarts: CreateRunOptions | CreateRunStarts = {},
    schedulerMode?: CreateRunRequest["scheduler_mode"],
  ): Promise<CreateRunResponse> {
    const options: CreateRunOptions = Array.isArray(optionsOrStarts)
      ? {
          starts: optionsOrStarts as CreateRunStarts,
          ...(schedulerMode === undefined ? {} : { scheduler_mode: schedulerMode }),
        }
      : schedulerMode === undefined
        ? optionsOrStarts
        : { scheduler_mode: schedulerMode };
    const body: CreateRunRequest = {
      world_config: worldConfig,
      profiles: profiles as CreateRunRequest["profiles"],
      ...(options.starts === undefined ? {} : { starts: options.starts }),
      ...(options.scheduler_mode === undefined
        ? {}
        : { scheduler_mode: options.scheduler_mode }),
    };
    const created = await jsonResponse<CreateRunResponse>(fetch("/v1/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
    this.runId = created.run_id;
    await this.claim();
    return created;
  }

  async attach(runId: string): Promise<ContractRunSummary> {
    this.runId = runId;
    await this.claim();
    return await this.summary();
  }

  async claim(): Promise<number> {
    if (this.runId === null) throw new Error("尚未選擇遊戲局。");
    const result = await jsonResponse<ClaimResponse>(fetch(`/v1/runs/${this.runId}/claim`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }));
    this.lockEpoch = result.run_lock_epoch;
    return result.run_lock_epoch;
  }

  async summary(): Promise<ContractRunSummary> {
    if (this.runId === null) throw new Error("尚未選擇遊戲局。");
    return await jsonResponse<ContractRunSummary>(fetch(`/v1/runs/${this.runId}`));
  }

  async state(): Promise<WorldState> {
    if (this.runId === null) throw new Error("尚未選擇遊戲局。");
    return await jsonResponse<WorldState>(fetch(`/v1/runs/${this.runId}/state`));
  }

  async events(afterSeq = 0, limit = 500): Promise<EventsPage> {
    if (this.runId === null) throw new Error("尚未選擇遊戲局。");
    return await jsonResponse<EventsPage>(fetch(
      `/v1/runs/${this.runId}/events?after_seq=${afterSeq}&limit=${limit}`,
    ));
  }

  async advance(maxTicks: number): Promise<AdvanceResponse> {
    if (this.runId === null) throw new Error("尚未選擇遊戲局。");
    return await jsonResponse<AdvanceResponse>(fetch(`/v1/runs/${this.runId}/advance`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ schema_version: "cog.v1", max_ticks: maxTicks }),
    }));
  }

  async openDecision(pending: PendingDecision): Promise<DecisionContext | null> {
    if (this.runId === null) throw new Error("尚未選擇遊戲局。");
    let response: Response;
    try {
      response = await fetch(`/v1/runs/${this.runId}/decisions`, {
        method: "POST",
        headers: {
          ...this.headers(),
          ...(this.#paidDispatchEnabled ? { "X-COG-Paid-Dispatch": "1" } : {}),
        },
        body: JSON.stringify({
          schema_version: "cog.v1",
          actor_id: pending.actor_id,
          kind: "character_action",
        }),
      });
    } catch {
      throw new HttpError(0, null);
    }
    if (!response.ok) {
      let body: ErrorResponse | null = null;
      try {
        body = await response.json() as ErrorResponse;
      } catch {
        body = null;
      }
      throw new HttpError(response.status, body);
    }
    if (response.status === 204) return null;
    const context = await response.json() as DecisionContext;
    const capability = response.headers.get("X-COG-Paid-Dispatch");
    const causeId = response.headers.get("X-COG-Cause-Id");
    if (capability === "1"
      && causeId !== null
      && /^sha256:[0-9a-f]{64}$/u.test(causeId)
      && typeof context.semantic_attempt_limit === "number") {
      this.#paidDispatchAuthorities.set(context.decision_id, {
        causeId: causeId as Sha256,
        semanticAttemptLimit: context.semantic_attempt_limit,
      });
    } else {
      this.#paidDispatchAuthorities.delete(context.decision_id);
    }
    return context;
  }

  paidDispatchAuthority(context: DecisionContext): PaidDispatchAuthority | null {
    return this.#paidDispatchAuthorities.get(context.decision_id) ?? null;
  }

  async submitProposal(context: DecisionContext, proposal: ActionProposal): Promise<CommitResult> {
    return await jsonResponse<CommitResult>(fetch(
      `/v1/runs/${context.run_id}/decisions/${context.decision_id}/proposals`,
      {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(proposal),
      },
    ));
  }

  async abandon(
    context: DecisionContext,
    reason: "aborted" | "timeout" | "refused" | "parse_failed" | "budget",
    attemptsUsed: number,
  ): Promise<CommitResult | null> {
    return await jsonResponse<CommitResult | null>(fetch(
      `/v1/runs/${context.run_id}/decisions/${context.decision_id}/abandon`,
      {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ schema_version: "cog.v1", reason, attempts_used: attemptsUsed }),
      },
    ));
  }

  async save(label: string): Promise<string> {
    if (this.runId === null) throw new Error("尚未選擇遊戲局。");
    const result = await jsonResponse<CreateSaveResponse>(fetch(`/v1/runs/${this.runId}/saves`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ label }),
    }));
    return result.save_id;
  }

  async exportSave(saveId: string): Promise<SaveSnapshot> {
    return await jsonResponse<SaveSnapshot>(fetch(`/v1/saves/${saveId}/export`));
  }

  async load(saveId: string): Promise<LoadSaveResponse> {
    return await jsonResponse<LoadSaveResponse>(fetch(`/v1/saves/${saveId}/load`, {
      method: "POST",
      headers: this.headers(),
      body: "{}",
    }));
  }

  async importSave(snapshot: SaveSnapshot): Promise<ImportSaveResponse> {
    const result = await jsonResponse<ImportSaveResponse>(fetch("/v1/saves/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(snapshot),
    }));
    this.runId = result.run_id;
    await this.claim();
    return result;
  }

  async budgetReport(): Promise<BudgetReport> {
    if (this.runId === null) throw new Error("尚未選擇遊戲局。");
    const response = await fetch(`/v1/runs/${this.runId}/budget`);
    const value = await jsonResponse<unknown>(Promise.resolve(response));
    this.#budgetReconciliationPending =
      response.headers.get("X-COG-Budget-Reconciliation") === "pending";
    return contractValue<BudgetReport>("BudgetReport", value);
  }

  budgetReconciliationPending(): boolean {
    return this.#budgetReconciliationPending;
  }

  async setBudgetLimits(limits: {
    readonly maxCalls: number;
    readonly maxUsd: number;
    readonly maxTokens: number;
  }): Promise<BudgetLimitsResponse> {
    if (this.runId === null) throw new Error("尚未選擇遊戲局。");
    const body = contractValue("BudgetLimitsRequest", {
      schema_version: "cog.v1",
      max_calls: limits.maxCalls,
      max_usd: limits.maxUsd,
      max_tokens: limits.maxTokens,
    });
    const value = await jsonResponse<unknown>(fetch(`/v1/runs/${this.runId}/budget/limits`, {
      method: "PUT",
      headers: this.headers(),
      body: JSON.stringify(body),
    }));
    return contractValue<BudgetLimitsResponse>("BudgetLimitsResponse", value);
  }

  async resumeBudget(): Promise<BudgetLimitsResponse> {
    if (this.runId === null) throw new Error("尚未選擇遊戲局。");
    const value = await jsonResponse<unknown>(fetch(`/v1/runs/${this.runId}/budget/resume`, {
      method: "POST",
      headers: this.headers(),
      body: "{}",
    }));
    const response = contractValue<BudgetLimitsResponse>("BudgetLimitsResponse", value);
    this.#budgetReconciliationPending = false;
    return response;
  }

  async acquireBudgetPermit(
    request: AnthropicPermitRequest,
    persistedEnvelope?: BudgetPermitEnvelope,
  ): Promise<BudgetPermitResponse> {
    if (this.runId === null) throw new Error("尚未選擇遊戲局。");
    const envelope = persistedEnvelope ?? createBudgetPermitEnvelope(request);
    const body: BudgetPermitRequest = assertBudgetPermitEnvelopeIdentity(envelope, request);
    contractValue("BudgetPermitRequest", body);
    const value = await jsonResponse<unknown>(fetch(
      `/v1/runs/${this.runId}/budget/requests/${encodeURIComponent(request.request_id)}`,
      {
        method: "PUT",
        headers: {
          ...this.headers(),
          "X-COG-Paid-Dispatch": ANTHROPIC_REPAIR_BOUND_VERSION,
        },
        body: envelope.bodyBytes,
      },
    ));
    return contractValue<BudgetPermitResponse>("BudgetPermitResponse", value);
  }

  async settleBudget(
    runId: string,
    report: AnthropicSettlementReport,
  ): Promise<BudgetSettlementResponse> {
    const body = contractValue("BudgetSettlementRequest", report.settlement);
    const value = await jsonResponse<unknown>(fetch(
      `/v1/runs/${runId}/budget/requests/${encodeURIComponent(report.request_id)}/settlement`,
      {
        method: "PUT",
        // Settlement is owner-only. It intentionally remains valid after another tab claims the run.
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    ));
    return contractValue<BudgetSettlementResponse>("BudgetSettlementResponse", value);
  }

  async reportUsage(
    usage: Omit<UsageReport, "schema_version">,
    target?: { readonly runId: string; readonly lockEpoch: number | null },
  ): Promise<void> {
    const runId = target === undefined ? this.runId : target.runId;
    const lockEpoch = target === undefined ? this.lockEpoch : target.lockEpoch;
    if (runId === null) throw new Error("尚未選擇遊戲局。");
    const body: UsageReport = {
      schema_version: "cog.v1",
      calls: usage.calls,
      input_tokens: usage.input_tokens,
      output_tokens: usage.output_tokens,
      ...(usage.cache_read_input_tokens === undefined
        ? {}
        : { cache_read_input_tokens: usage.cache_read_input_tokens }),
      ...(usage.cache_write_input_tokens === undefined
        ? {}
        : { cache_write_input_tokens: usage.cache_write_input_tokens }),
    };
    await jsonResponse<void>(fetch(`/v1/runs/${runId}/usage`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(lockEpoch === null ? {} : { "X-Run-Lock-Epoch": String(lockEpoch) }),
      },
      body: JSON.stringify(body),
    }));
  }
}
