import { describe, expect, it } from "vitest";

import type {
  ActionProposal,
  AdvanceResponse,
  CommitResult,
  DecisionContext,
  ErrorCode,
  ErrorResponse,
  PendingDecision,
} from "@cog/contracts";
import { createBuiltInSample, issueDecision } from "@cog/engine";

import { HttpError, type SchedulerBackend } from "./api.js";
import { MockProvider } from "./mock-provider.js";
import { SimulationScheduler } from "./scheduler.js";

const pending: PendingDecision = {
  actor_id: "chr_xiaoqing",
  reason: "idle",
  source_event_id: null,
  not_before_tick: 1080,
};

function decisionContext(turn = 1, actorId = "chr_xiaoqing"): DecisionContext {
  return issueDecision(createBuiltInSample(), {
    actorId,
    decisionId: `dec_01scheduler${turn}${actorId.slice(4)}`,
    turnId: turn,
    leaseExpiresAt: "2030-01-01T00:00:00.000Z",
    maxModelCalls: 3,
  }).context;
}

function error(code: ErrorCode, violations: string[] = []): HttpError {
  const status = code === "DECISION_EXPIRED" ? 410 : code === "RUN_LOCKED" ? 423 : 422;
  const response: ErrorResponse = {
    schema_version: "cog.v1",
    request_id: "req_01scheduler",
    error: {
      code,
      http_status: status as ErrorResponse["error"]["http_status"],
      message: code,
      retryable: true,
      retry_hint: { kind: "repair_output", attempts_left: 2 },
      violations: violations.map((detail) => ({
        code: "OPTION_NOT_OFFERED",
        path: "/output/action_type",
        detail,
      })) as ErrorResponse["error"]["violations"],
    },
  };
  return new HttpError(status, response);
}

function committed(context: DecisionContext, proposalId: string | null): CommitResult {
  return {
    schema_version: "cog.v1",
    status: "committed",
    replayed: false,
    run_id: context.run_id,
    decision_id: context.decision_id,
    proposal_id: proposalId,
    state_version: 1,
    sim_tick: 1080,
    events: [{
      event_id: "evt_000001",
      run_id: context.run_id,
      seq: 1,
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
      log_text: "已提交事件。",
    }],
    changed: { characters: [], relationships: [], objects: [], items: [], threads: [] },
    memories_written: [],
    pending_decisions: [],
    state_hash: "sha256:" + "0".repeat(64),
  };
}

class FakeBackend implements SchedulerBackend {
  readonly contexts: DecisionContext[];
  readonly proposals: ActionProposal[] = [];
  readonly abandons: Array<{ reason: string; attempts: number }> = [];
  submitFailures: unknown[] = [];
  openCount = 0;

  constructor(contexts = [decisionContext()]) {
    this.contexts = contexts;
  }

  async advance(): Promise<AdvanceResponse> {
    return {
      schema_version: "cog.v1",
      state_version: 0,
      sim_tick: 1080,
      events: [],
      pending_decisions: [],
      stopped_by: "max_ticks",
      state_hash: "sha256:" + "0".repeat(64),
    };
  }

  async openDecision(): Promise<DecisionContext> {
    const context = this.contexts[Math.min(this.openCount, this.contexts.length - 1)];
    this.openCount += 1;
    if (context === undefined) throw new Error("缺少測試情境");
    return context;
  }

  async submitProposal(context: DecisionContext, proposal: ActionProposal): Promise<CommitResult> {
    this.proposals.push(proposal);
    const failure = this.submitFailures.shift();
    if (failure !== undefined) throw failure;
    return committed(context, proposal.proposal_id);
  }

  async abandon(context: DecisionContext, reason: string, attemptsUsed: number): Promise<CommitResult> {
    this.abandons.push({ reason, attempts: attemptsUsed });
    return committed(context, null);
  }
}

class ChaoticStaleBackend implements SchedulerBackend {
  readonly outcomes = new Map<string, "committed" | "abandoned">();
  readonly attempts = new Map<string, number>();
  openCount = 0;

  async advance(): Promise<AdvanceResponse> {
    return {
      schema_version: "cog.v1",
      state_version: 0,
      sim_tick: 1080,
      events: [],
      pending_decisions: [],
      stopped_by: "max_ticks",
      state_hash: "sha256:" + "0".repeat(64),
    };
  }

  async openDecision(next: PendingDecision): Promise<DecisionContext> {
    this.openCount += 1;
    return decisionContext(this.openCount, next.actor_id);
  }

  async submitProposal(context: DecisionContext, proposal: ActionProposal): Promise<CommitResult> {
    const attempt = (this.attempts.get(context.actor_id) ?? 0) + 1;
    this.attempts.set(context.actor_id, attempt);
    if (proposal.output.action_type === "use_item") throw error("ILLEGAL_ACTION", ["物品不在手上"]);
    if (context.actor_id === "chr_azhe" && attempt === 2) throw error("STALE_CONTEXT");
    if (context.actor_id === "chr_azhe" && attempt === 3) throw error("ATTEMPTS_EXHAUSTED");
    this.outcomes.set(context.actor_id, "committed");
    return committed(context, proposal.proposal_id);
  }

  async abandon(context: DecisionContext): Promise<CommitResult> {
    this.outcomes.set(context.actor_id, "abandoned");
    return committed(context, null);
  }
}

async function run(backend: FakeBackend, provider: MockProvider): Promise<void> {
  const scheduler = new SimulationScheduler(backend, provider, {}, {
    delay: async () => undefined,
    intervalMs: 60_000,
  });
  scheduler.enqueuePending([pending]);
  scheduler.start();
  await scheduler.flush();
  scheduler.stop();
}

describe("SimulationScheduler 錯誤處理", () => {
  it("規則拒絕後要求供應商修復，再提交新 proposal id", async () => {
    const backend = new FakeBackend();
    backend.submitFailures = [error("ILLEGAL_ACTION", ["不在合法動作中"])];
    const provider = new MockProvider("chaotic");
    await run(backend, provider);
    expect(provider.requestCount).toBe(2);
    expect(backend.proposals).toHaveLength(2);
    expect(backend.proposals[1]?.repair_of).toBe(backend.proposals[0]?.proposal_id);
    expect(backend.abandons).toEqual([]);
  });

  it("STALE_CONTEXT 重新取得情境並重新詢問", async () => {
    const backend = new FakeBackend([decisionContext(1), decisionContext(2)]);
    backend.submitFailures = [error("STALE_CONTEXT")];
    const provider = new MockProvider("normal");
    await run(backend, provider);
    expect(backend.openCount).toBe(2);
    expect(provider.requestCount).toBe(2);
  });

  it("拒答不重試相同內容並以 refused 放棄", async () => {
    const backend = new FakeBackend();
    const provider = new MockProvider("refusal");
    await run(backend, provider);
    expect(provider.requestCount).toBe(1);
    expect(backend.proposals).toEqual([]);
    expect(backend.abandons).toEqual([{ reason: "refused", attempts: 1 }]);
  });

  it("逾時算失敗，三次用完後以 parse_failed 放棄", async () => {
    const backend = new FakeBackend();
    const provider = new MockProvider("timeout");
    await run(backend, provider);
    expect(provider.requestCount).toBe(3);
    expect(backend.abandons).toEqual([{ reason: "parse_failed", attempts: 3 }]);
  });

  it("後端回 ATTEMPTS_EXHAUSTED 時立即以 parse_failed 放棄", async () => {
    const backend = new FakeBackend();
    backend.submitFailures = [error("ATTEMPTS_EXHAUSTED")];
    await run(backend, new MockProvider("normal"));
    expect(backend.abandons).toEqual([{ reason: "parse_failed", attempts: 1 }]);
  });

  it("網路錯誤重送完全相同的 proposal id", async () => {
    const backend = new FakeBackend();
    backend.submitFailures = [new HttpError(0, null), new HttpError(0, null)];
    await run(backend, new MockProvider("normal"));
    expect(backend.proposals).toHaveLength(3);
    expect(new Set(backend.proposals.map((proposal) => proposal.proposal_id)).size).toBe(1);
  });

  it("亂來供應商遇到 stale context 與 server attempts 用盡時 flush 仍會結束", async () => {
    const backend = new ChaoticStaleBackend();
    const terminalErrors: string[] = [];
    const scheduler = new SimulationScheduler(backend, new MockProvider("chaotic"), {
      onError: (message) => { terminalErrors.push(message); },
    }, { delay: async () => undefined, intervalMs: 60_000 });
    scheduler.enqueuePending([
      pending,
      { ...pending, actor_id: "chr_azhe" },
    ]);
    scheduler.start();
    await scheduler.flush();
    scheduler.stop();

    expect(backend.outcomes).toEqual(new Map([
      ["chr_xiaoqing", "committed"],
      ["chr_azhe", "abandoned"],
    ]));
    expect(scheduler.activeActors.size).toBe(0);
    expect(scheduler.errorResponseCount).toBeGreaterThanOrEqual(4);
    expect(terminalErrors).toEqual([]);
  });
});
