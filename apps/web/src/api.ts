import type {
  ActionProposal,
  AdvanceResponse,
  CharacterProfile,
  CommitResult,
  DecisionContext,
  ErrorResponse,
  PendingDecision,
  SaveSnapshot,
  UsageReport,
  WorldConfig,
  WorldState,
} from "@cog/contracts";

export class HttpError extends Error {
  readonly response: ErrorResponse | null;
  readonly status: number;

  constructor(status: number, response: ErrorResponse | null) {
    super(response?.error.message ?? `HTTP ${status}`);
    this.status = status;
    this.response = response;
  }

  get code(): ErrorResponse["error"]["code"] | "NETWORK" {
    return this.response?.error.code ?? "NETWORK";
  }
}

export interface RunSummary {
  readonly schema_version: "cog.v1";
  readonly run_id: string;
  readonly state_version: number;
  readonly sim_tick: number;
  readonly state_hash: string;
  readonly event_count: number;
  readonly world_config: WorldConfig;
  readonly state: WorldState;
  readonly usage: UsageReport;
}

export interface CreatedRun {
  readonly run_id: string;
  readonly state: WorldState;
  readonly events: CommitResult["events"];
}

export interface EventsResponse {
  readonly events: CommitResult["events"];
  readonly next_after_seq: number;
}

export interface SchedulerBackend {
  advance(maxTicks: number): Promise<AdvanceResponse>;
  canOpenDecision?(pending: PendingDecision): Promise<boolean>;
  openDecision(pending: PendingDecision): Promise<DecisionContext>;
  submitProposal(context: DecisionContext, proposal: ActionProposal): Promise<CommitResult>;
  abandon(context: DecisionContext, reason: "aborted" | "timeout" | "refused" | "parse_failed" | "budget", attemptsUsed: number): Promise<CommitResult>;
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
  if (response.status === 204) return undefined as T;
  return await response.json() as T;
}

export class ApiClient implements SchedulerBackend {
  runId: string | null = null;
  lockEpoch: number | null = null;

  private headers(): HeadersInit {
    return {
      "content-type": "application/json",
      ...(this.lockEpoch === null ? {} : { "X-Run-Lock-Epoch": String(this.lockEpoch) }),
    };
  }

  async createRun(worldConfig: WorldConfig, profiles: CharacterProfile[]): Promise<CreatedRun> {
    const created = await jsonResponse<CreatedRun>(fetch("/v1/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ world_config: worldConfig, profiles }),
    }));
    this.runId = created.run_id;
    await this.claim();
    return created;
  }

  async attach(runId: string): Promise<RunSummary> {
    this.runId = runId;
    await this.claim();
    return await this.summary();
  }

  async claim(): Promise<number> {
    if (this.runId === null) throw new Error("尚未選擇遊戲局。");
    const result = await jsonResponse<{ run_lock_epoch: number }>(fetch(`/v1/runs/${this.runId}/claim`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }));
    this.lockEpoch = result.run_lock_epoch;
    return result.run_lock_epoch;
  }

  async summary(): Promise<RunSummary> {
    if (this.runId === null) throw new Error("尚未選擇遊戲局。");
    return await jsonResponse<RunSummary>(fetch(`/v1/runs/${this.runId}`));
  }

  async state(): Promise<WorldState> {
    if (this.runId === null) throw new Error("尚未選擇遊戲局。");
    return await jsonResponse<WorldState>(fetch(`/v1/runs/${this.runId}/state`));
  }

  async events(afterSeq = 0, limit = 500): Promise<EventsResponse> {
    if (this.runId === null) throw new Error("尚未選擇遊戲局。");
    return await jsonResponse<EventsResponse>(fetch(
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

  async canOpenDecision(pending: PendingDecision): Promise<boolean> {
    const state = await this.state();
    const actor = state.characters.find((character) => character.character_id === pending.actor_id);
    return actor?.current_action?.interruptible !== false;
  }

  async openDecision(pending: PendingDecision): Promise<DecisionContext> {
    if (this.runId === null) throw new Error("尚未選擇遊戲局。");
    return await jsonResponse<DecisionContext>(fetch(`/v1/runs/${this.runId}/decisions`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        schema_version: "cog.v1",
        actor_id: pending.actor_id,
        kind: "character_action",
      }),
    }));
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
  ): Promise<CommitResult> {
    return await jsonResponse<CommitResult>(fetch(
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
    const result = await jsonResponse<{ save_id: string }>(fetch(`/v1/runs/${this.runId}/saves`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ label }),
    }));
    return result.save_id;
  }

  async exportSave(saveId: string): Promise<SaveSnapshot> {
    return await jsonResponse<SaveSnapshot>(fetch(`/v1/saves/${saveId}/export`));
  }

  async load(saveId: string): Promise<void> {
    await jsonResponse(fetch(`/v1/saves/${saveId}/load`, {
      method: "POST",
      headers: this.headers(),
      body: "{}",
    }));
  }

  async importSave(snapshot: SaveSnapshot): Promise<{ run_id: string; save_id: string }> {
    const result = await jsonResponse<{ run_id: string; save_id: string }>(fetch("/v1/saves/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(snapshot),
    }));
    this.runId = result.run_id;
    await this.claim();
    return result;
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
