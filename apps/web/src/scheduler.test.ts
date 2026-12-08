import { describe, expect, it } from "vitest";

import type {
  ActionProposal,
  AdvanceResponse,
  CommitResult,
  CommittedEvent,
  DecisionContext,
  ErrorCode,
  ErrorResponse,
  PendingDecision,
} from "@cog/contracts";
import {
  createBuiltInSample,
  issueDecision,
  nextEventChainHash,
  withStateHash,
  type CanonicalJsonValue,
  type EngineState,
} from "@cog/engine";

import { HttpError, type SchedulerBackend } from "./api.js";
import { ActiveProvider } from "./active-provider.js";
import { BudgetGuard } from "./budget-guard.js";
import { MockProvider } from "./mock-provider.js";
import type {
  ProposalProvider,
  ProviderErrorCategory,
  ProviderRequestOptions,
  ProviderResult,
  ProviderRateLimits,
  RepairInstruction,
} from "./provider.js";
import { SimulationScheduler } from "./scheduler.js";

const pending: PendingDecision = {
  actor_id: "chr_xiaoqing",
  reason: "perceived_event",
  source_event_id: "evt_000001",
  not_before_tick: 1080,
};

const idlePending: PendingDecision = {
  actor_id: "chr_xiaoqing",
  reason: "idle",
  source_event_id: null,
  not_before_tick: 1080,
};

function withDramaticTrigger(state: EngineState, actorId: string): {
  readonly state: EngineState;
  readonly trigger: PendingDecision;
} {
  const stateVersion = state.world.state_version + 1;
  const seq = state.world.last_event_seq + 1;
  const event: CommittedEvent = {
    event_id: `evt_${String(seq).padStart(6, "0")}`,
    run_id: state.world.run_id,
    seq,
    state_version: stateVersion,
    tick: state.world.sim_tick,
    type: "environment_event",
    actor_id: null,
    payload: { kind: "test_dramatic_trigger" },
    source: "rule",
    decision_id: null,
    proposal_id: null,
    cause_event_ids: [],
    perceived_by: [actorId],
    log_text: "測試用的戲劇事件發生了。",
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
        state_version: stateVersion,
        last_event_seq: seq,
      },
      events: [...state.events, event],
      pendingDecisions: [
        ...state.pendingDecisions.filter((entry) =>
          entry.actor_id !== actorId || entry.reason !== trigger.reason),
        trigger,
      ],
      eventChainHead: nextEventChainHash(
        state.eventChainHead,
        event as unknown as CanonicalJsonValue,
      ),
    }),
    trigger,
  };
}

function decisionContext(turn = 1, actorId = "chr_xiaoqing"): DecisionContext {
  const prepared = withDramaticTrigger(createBuiltInSample(), actorId);
  return issueDecision(prepared.state, {
    actorId,
    decisionId: `dec_01scheduler${turn}${actorId.slice(4)}`,
    turnId: turn,
    leaseExpiresAt: "2030-01-01T00:00:00.000Z",
    maxModelCalls: 3,
    trigger: prepared.trigger,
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
  readonly contexts: Array<DecisionContext | null>;
  readonly proposals: ActionProposal[] = [];
  readonly abandons: Array<{ reason: string; attempts: number }> = [];
  submitFailures: unknown[] = [];
  abandonReturnsNoContent = false;
  openCount = 0;

  constructor(contexts: Array<DecisionContext | null> = [decisionContext()]) {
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

  async openDecision(): Promise<DecisionContext | null> {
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

  async abandon(context: DecisionContext, reason: string, attemptsUsed: number): Promise<CommitResult | null> {
    this.abandons.push({ reason, attempts: attemptsUsed });
    return this.abandonReturnsNoContent ? null : committed(context, null);
  }
}

function providerError(
  category: ProviderErrorCategory,
  retryAfterMs: number | null = null,
): ProviderResult {
  return {
    kind: "provider_error",
    category,
    status: category === "auth" ? 401 : category === "quota" ? 402 : 429,
    retryAfterMs,
    providerRequestId: null,
    latencyMs: 1,
  };
}

class ScriptedProvider implements ProposalProvider {
  readonly id = "scripted";
  readonly rateLimits: ProviderRateLimits | undefined;
  requestCount = 0;

  constructor(
    readonly response: (
      requestCount: number,
      context: DecisionContext,
      repair?: RepairInstruction,
      options?: ProviderRequestOptions,
    ) => ProviderResult | Promise<ProviderResult>,
    rateLimits?: ProviderRateLimits,
  ) {
    this.rateLimits = rateLimits;
  }

  async request(
    context: DecisionContext,
    repair?: RepairInstruction,
    options?: ProviderRequestOptions,
  ): Promise<ProviderResult> {
    this.requestCount += 1;
    return await this.response(this.requestCount, context, repair, options);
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

async function runOnce(
  scheduler: SimulationScheduler,
  next: PendingDecision = pending,
): Promise<void> {
  scheduler.enqueuePending([next]);
  scheduler.start();
  await scheduler.flush();
}

describe("SimulationScheduler speed caps", () => {
  it("clamps paid speeds internally and reapplies the cap after a provider switch", () => {
    const mock = new MockProvider("normal");
    const anthropic: ProposalProvider = {
      id: "anthropic",
      async request(context, repair) {
        return await mock.request(context, repair);
      },
    };

    const paidScheduler = new SimulationScheduler(
      new FakeBackend(),
      anthropic,
      {},
      { intervalMs: 60_000 },
    );
    paidScheduler.setSpeed(4);
    expect(paidScheduler.speed).toBe(1);

    const mockBudget = new BudgetGuard();
    const activeProvider = new ActiveProvider(mock);
    const switchedScheduler = new SimulationScheduler(
      new FakeBackend(),
      activeProvider,
      {},
      { budgetGuard: mockBudget, intervalMs: 60_000 },
    );
    switchedScheduler.setSpeed(4);
    expect(switchedScheduler.speed).toBe(4);

    activeProvider.select(anthropic);
    switchedScheduler.setBudgetGuard(new BudgetGuard());
    expect(switchedScheduler.speed).toBe(1);

    paidScheduler.stop();
    switchedScheduler.stop();
  });
});

describe("SimulationScheduler 錯誤處理", () => {
  it.each([
    "world not loaded",
    "replay active",
  ])("啟動資格拒絕 %s 時 start 不會解除暫停或處理佇列", async () => {
    const backend = new FakeBackend();
    const provider = new MockProvider("normal");
    const pauseChanges: boolean[] = [];
    let eligible = false;
    const scheduler = new SimulationScheduler(backend, provider, {
      onPauseChange: (paused) => { pauseChanges.push(paused); },
    }, {
      canStart: () => eligible,
      intervalMs: 60_000,
    });
    scheduler.enqueuePending([pending]);

    scheduler.start();
    await scheduler.flush();

    expect(scheduler.paused).toBe(true);
    expect(backend.openCount).toBe(0);
    expect(provider.requestCount).toBe(0);
    expect(pauseChanges).toEqual([]);

    eligible = true;
    scheduler.start();
    await scheduler.flush();
    scheduler.stop();
    expect(backend.openCount).toBe(1);
    expect(provider.requestCount).toBe(1);
  });

  it("idle 不建立 lease 或呼叫供應商，dramatic pending 才直接開啟一次 decision", async () => {
    const idleBackend = new FakeBackend([null]);
    const idleProvider = new MockProvider("normal");
    const idleScheduler = new SimulationScheduler(
      idleBackend,
      idleProvider,
      {},
      { intervalMs: 60_000 },
    );

    await runOnce(idleScheduler, idlePending);
    idleScheduler.stop();
    expect(idleBackend.openCount).toBe(1);
    expect(idleProvider.requestCount).toBe(0);
    expect(idleBackend.proposals).toEqual([]);
    expect(idleBackend.abandons).toEqual([]);

    const backend = new FakeBackend();
    const provider = new MockProvider("normal");
    const scheduler = new SimulationScheduler(backend, provider, {}, { intervalMs: 60_000 });

    await runOnce(scheduler);
    scheduler.stop();
    expect(backend.openCount).toBe(1);
    expect(provider.requestCount).toBe(1);
    expect(backend.abandons).toEqual([]);
  });

  it("開啟決策回 204 時略過該項並繼續處理後續佇列", async () => {
    const azhePending = { ...pending, actor_id: "chr_azhe" };
    const azheContext = decisionContext(2, azhePending.actor_id);
    const backend = new FakeBackend([null, azheContext]);
    const provider = new MockProvider("normal");
    const errors: string[] = [];
    const scheduler = new SimulationScheduler(backend, provider, {
      onError: (message) => { errors.push(message); },
    }, { intervalMs: 60_000 });

    scheduler.enqueuePending([pending, azhePending]);
    scheduler.start();
    await scheduler.flush();
    scheduler.stop();

    expect(backend.openCount).toBe(2);
    expect(provider.requestCount).toBe(1);
    expect(backend.proposals.map((proposal) => proposal.decision_id)).toEqual([
      azheContext.decision_id,
    ]);
    expect(errors).toEqual([]);
  });

  it("放棄決策回 204 時不解參考空結果或中止排程", async () => {
    const backend = new FakeBackend();
    backend.abandonReturnsNoContent = true;
    const errors: string[] = [];
    const commits: CommitResult[] = [];
    const scheduler = new SimulationScheduler(backend, new MockProvider("refusal"), {
      onCommit: (result) => { commits.push(result); },
      onError: (message) => { errors.push(message); },
    }, { intervalMs: 60_000 });

    await runOnce(scheduler);
    scheduler.stop();

    expect(backend.abandons).toEqual([{ reason: "refused", attempts: 1 }]);
    expect(commits).toEqual([]);
    expect(errors).toEqual([]);
  });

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

  it("逾時不重試，立即以 timeout 放棄", async () => {
    const backend = new FakeBackend();
    const provider = new MockProvider("timeout");
    await run(backend, provider);
    expect(provider.requestCount).toBe(1);
    expect(backend.abandons).toEqual([{ reason: "timeout", attempts: 1 }]);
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

  it.each(["auth", "quota"] as const)("%s 錯誤立即停止，解除前不再呼叫供應商", async (category) => {
    const backend = new FakeBackend();
    const provider = new ScriptedProvider(() => providerError(category));
    const scheduler = new SimulationScheduler(backend, provider, {}, { intervalMs: 60_000 });
    await runOnce(scheduler);
    expect(scheduler.stopState).toMatchObject({ kind: "stopped", reason: category });
    await runOnce(scheduler);
    scheduler.stop();
    expect(provider.requestCount).toBe(1);
  });

  it("認證停止同時撞到呼叫預算時，解除後仍由預算停止擋住", async () => {
    const backend = new FakeBackend();
    const provider = new ScriptedProvider(() => providerError("auth"));
    const scheduler = new SimulationScheduler(backend, provider, {}, {
      intervalMs: 60_000,
      budgetGuard: new BudgetGuard({ limits: { maxCalls: 1 } }),
    });

    await runOnce(scheduler);
    expect(scheduler.stopState?.reason).toBe("auth");
    scheduler.clearStop();

    expect(scheduler.stopState?.reason).toBe("budget_calls");
    scheduler.stop();
  });

  it("限流依 retry-after 等待且不占模型嘗試次數", async () => {
    const waits: number[] = [];
    const backend = new FakeBackend();
    const normal = new MockProvider("normal");
    const provider = new ScriptedProvider(async (count, context, repair) =>
      count === 1 ? providerError("rate_limited", 1200) : await normal.request(context, repair));
    const scheduler = new SimulationScheduler(backend, provider, {}, {
      delay: async (milliseconds) => { waits.push(milliseconds); },
      intervalMs: 60_000,
    });
    await runOnce(scheduler);
    scheduler.stop();
    expect(waits).toEqual([1200]);
    expect(provider.requestCount).toBe(2);
    expect(backend.proposals[0]?.attempt).toBe(1);
  });

  it("沒有 retry-after 時從五秒加倍，連續限流累計超過六十秒即暫停", async () => {
    const waits: number[] = [];
    const backend = new FakeBackend();
    const provider = new ScriptedProvider(() => providerError("rate_limited"));
    const scheduler = new SimulationScheduler(backend, provider, {}, {
      delay: async (milliseconds) => { waits.push(milliseconds); },
      intervalMs: 60_000,
    });
    await runOnce(scheduler);
    scheduler.stop();
    expect(provider.requestCount).toBe(4);
    expect(waits).toEqual([5000, 10_000, 20_000]);
    expect(scheduler.stopState).toMatchObject({ kind: "paused", reason: "rate_limited" });
  });

  it("單次 retry-after 超過六十秒時不等待並暫停", async () => {
    const waits: number[] = [];
    const backend = new FakeBackend();
    const provider = new ScriptedProvider(() => providerError("rate_limited", 60_001));
    const scheduler = new SimulationScheduler(backend, provider, {}, {
      delay: async (milliseconds) => { waits.push(milliseconds); },
      intervalMs: 60_000,
    });
    await runOnce(scheduler);
    scheduler.stop();
    expect(waits).toEqual([]);
    expect(scheduler.stopState?.reason).toBe("rate_limited");
  });

  it.each(["network", "overloaded"] as const)(
    "%s 依 1、2 秒退避兩次，失敗後走規則備援且不占模型嘗試",
    async (category) => {
      const waits: number[] = [];
      const backend = new FakeBackend();
      const provider = new ScriptedProvider(() => providerError(category));
      const scheduler = new SimulationScheduler(backend, provider, {}, {
        delay: async (milliseconds) => { waits.push(milliseconds); },
        intervalMs: 60_000,
      });
      await runOnce(scheduler);
      scheduler.stop();
      expect(provider.requestCount).toBe(3);
      expect(waits).toEqual([1000, 2000]);
      expect(backend.abandons).toEqual([{ reason: "parse_failed", attempts: 0 }]);
    },
  );

  it("連續三個決策斷線後暫停", async () => {
    const backend = new FakeBackend();
    const provider = new ScriptedProvider(() => providerError("network"));
    const scheduler = new SimulationScheduler(backend, provider, {}, {
      delay: async () => undefined,
      intervalMs: 60_000,
    });
    await runOnce(scheduler);
    await runOnce(scheduler);
    await runOnce(scheduler);
    expect(scheduler.stopState?.reason).toBe("network");
    expect(provider.requestCount).toBe(9);
    scheduler.stop();
  });

  it("連續三個決策逾時後暫停，且每個決策只呼叫一次", async () => {
    const backend = new FakeBackend();
    const provider = new MockProvider("timeout");
    const scheduler = new SimulationScheduler(backend, provider, {}, { intervalMs: 60_000 });
    await runOnce(scheduler);
    await runOnce(scheduler);
    await runOnce(scheduler);
    expect(provider.requestCount).toBe(3);
    expect(scheduler.stopState?.reason).toBe("timeout");
    scheduler.stop();
  });

  it("十分鐘內三次拒答後暫停", async () => {
    let now = 1000;
    const backend = new FakeBackend();
    const provider = new MockProvider("refusal");
    const scheduler = new SimulationScheduler(backend, provider, {}, {
      now: () => now,
      intervalMs: 60_000,
    });
    await runOnce(scheduler);
    now += 60_000;
    await runOnce(scheduler);
    now += 60_000;
    await runOnce(scheduler);
    expect(provider.requestCount).toBe(3);
    expect(scheduler.stopState?.reason).toBe("refusal");
    scheduler.stop();
  });

  it("呼叫預算五次用完後，第六次不送出", async () => {
    const backend = new FakeBackend();
    const provider = new MockProvider("normal");
    const budgetGuard = new BudgetGuard({ limits: { maxCalls: 5 } });
    const scheduler = new SimulationScheduler(backend, provider, {}, {
      budgetGuard,
      intervalMs: 60_000,
    });
    for (let index = 0; index < 6; index += 1) await runOnce(scheduler);
    expect(provider.requestCount).toBe(5);
    expect(budgetGuard.usage.calls).toBe(5);
    expect(scheduler.stopState?.reason).toBe("budget_calls");
    scheduler.stop();
  });

  it("換成另一份預算後解除舊預算的停止，且不再扣舊預算", async () => {
    const backend = new FakeBackend();
    const provider = new MockProvider("normal");
    const claudeBudget = new BudgetGuard({ limits: { maxCalls: 2 } });
    const mockBudget = new BudgetGuard({
      limits: { maxCalls: Number.POSITIVE_INFINITY, maxTokens: Number.POSITIVE_INFINITY, maxUsd: Number.POSITIVE_INFINITY },
    });
    const scheduler = new SimulationScheduler(backend, provider, {}, {
      budgetGuard: claudeBudget,
      intervalMs: 60_000,
    });
    for (let index = 0; index < 3; index += 1) await runOnce(scheduler);
    expect(scheduler.stopState?.reason).toBe("budget_calls");

    scheduler.setBudgetGuard(mockBudget);
    expect(scheduler.stopState).toBeNull();
    for (let index = 0; index < 4; index += 1) await runOnce(scheduler);
    expect(provider.requestCount).toBe(6);
    expect(claudeBudget.usage.calls).toBe(2);
    expect(mockBudget.usage.calls).toBe(4);

    scheduler.setBudgetGuard(claudeBudget);
    expect(scheduler.stopState?.reason).toBe("budget_calls");
    scheduler.stop();
  });

  it.each([
    {
      label: "token",
      limits: { maxTokens: 120 },
      usage: { inputTokens: 100, outputTokens: 20 },
      reason: "budget_tokens",
    },
    {
      label: "美元",
      limits: { maxUsd: 0.01 },
      usage: { estimatedUsd: 0.01 },
      reason: "budget_usd",
    },
  ])("$label 用量到達上限後不再送出供應商請求", async ({ limits, usage, reason }) => {
    const backend = new FakeBackend();
    const normal = new MockProvider("normal");
    const provider = new ScriptedProvider(async (_count, context, repair, options) => {
      options?.onUsage?.(usage);
      return await normal.request(context, repair);
    });
    const budgetGuard = new BudgetGuard({ limits });
    const scheduler = new SimulationScheduler(backend, provider, {}, {
      budgetGuard,
      intervalMs: 60_000,
    });

    await runOnce(scheduler);
    await runOnce(scheduler);

    expect(provider.requestCount).toBe(1);
    expect(scheduler.stopState?.reason).toBe(reason);
    scheduler.stop();
  });

  it("截斷重試在呼叫預算邊界拿不到第二個許可", async () => {
    const backend = new FakeBackend();
    const normal = new MockProvider("normal");
    let networkCalls = 0;
    const provider = new ScriptedProvider(async (_count, context, repair, options) => {
      const acquireCallPermit = options?.acquireCallPermit;
      if (acquireCallPermit === undefined) throw new Error("缺少逐次呼叫許可");
      if (!await acquireCallPermit()) return { kind: "bad_output", latencyMs: 1 };
      networkCalls += 1;
      options?.onUsage?.({ inputTokens: 100, outputTokens: 20, estimatedUsd: 0.001 });
      if (!await acquireCallPermit()) return { kind: "bad_output", latencyMs: 1 };
      networkCalls += 1;
      return await normal.request(context, repair);
    }, { maxConcurrent: 2, maxCallsPerMinute: 6, minIntervalMs: 500 });
    const scheduler = new SimulationScheduler(backend, provider, {}, {
      budgetGuard: new BudgetGuard({ limits: { maxCalls: 1 } }),
      intervalMs: 60_000,
    });

    await runOnce(scheduler);

    expect(networkCalls).toBe(1);
    expect(scheduler.stopState?.reason).toBe("budget_calls");
    scheduler.stop();
  });

  it("截斷重試在每分鐘邊界等到取得第二個許可才送出", async () => {
    let now = 0;
    const waits: number[] = [];
    const backend = new FakeBackend();
    const normal = new MockProvider("normal");
    let networkCalls = 0;
    const provider = new ScriptedProvider(async (_count, context, repair, options) => {
      const acquireCallPermit = options?.acquireCallPermit;
      if (acquireCallPermit === undefined) throw new Error("缺少逐次呼叫許可");
      if (!await acquireCallPermit()) return { kind: "bad_output", latencyMs: 1 };
      networkCalls += 1;
      if (!await acquireCallPermit()) return { kind: "bad_output", latencyMs: 1 };
      networkCalls += 1;
      return await normal.request(context, repair);
    }, { maxConcurrent: 2, maxCallsPerMinute: 1, minIntervalMs: 0, burst: 1 });
    const scheduler = new SimulationScheduler(backend, provider, {}, {
      now: () => now,
      delay: async (milliseconds) => {
        waits.push(milliseconds);
        now += milliseconds;
      },
      intervalMs: 60_000,
    });

    await runOnce(scheduler);

    expect(networkCalls).toBe(2);
    expect(waits).toEqual([60_000]);
    scheduler.stop();
  });

  it("真模型供應商套用 0.5 秒間隔與平滑補充的每分鐘六次，mock 不套用", async () => {
    let now = 0;
    const waits: number[] = [];
    const backend = new FakeBackend();
    const normal = new MockProvider("normal");
    const provider = new ScriptedProvider(
      async (_count, context, repair) => await normal.request(context, repair),
      { maxConcurrent: 2, maxCallsPerMinute: 6, minIntervalMs: 500 },
    );
    const scheduler = new SimulationScheduler(backend, provider, {}, {
      now: () => now,
      delay: async (milliseconds) => {
        waits.push(milliseconds);
        now += milliseconds;
      },
      intervalMs: 60_000,
    });
    for (let index = 0; index < 7; index += 1) await runOnce(scheduler);
    scheduler.stop();
    expect(provider.requestCount).toBe(7);
    // Burst of 2, then one call every 10 s: no near-minute stall.
    expect(waits[0]).toBe(500);
    expect(Math.max(...waits)).toBeLessThanOrEqual(10_000);
    expect(now).toBeGreaterThanOrEqual(49_000);
    expect(now).toBeLessThanOrEqual(51_000);

    const mockWaits: number[] = [];
    const mockScheduler = new SimulationScheduler(new FakeBackend(), new MockProvider("normal"), {}, {
      delay: async (milliseconds) => { mockWaits.push(milliseconds); },
      intervalMs: 60_000,
    });
    await runOnce(mockScheduler);
    mockScheduler.stop();
    expect(mockWaits).toEqual([]);
  });

  it("最近二十個決策中七次規則備援時觸發熔斷", async () => {
    const backend = new FakeBackend();
    const normal = new MockProvider("normal");
    const provider = new ScriptedProvider(async (count, context, repair) =>
      count <= 21
        ? { kind: "bad_output", latencyMs: 1 }
        : await normal.request(context, repair));
    const scheduler = new SimulationScheduler(backend, provider, {}, {
      intervalMs: 60_000,
      budgetGuard: new BudgetGuard({ limits: { maxCalls: 100 } }),
    });
    for (let index = 0; index < 20; index += 1) await runOnce(scheduler);
    expect(backend.abandons).toHaveLength(7);
    expect(scheduler.stopState?.reason).toBe("circuit_breaker");
    scheduler.stop();
  });

  it("用量未能同步時在下一次供應商請求前停止", async () => {
    const backend = new FakeBackend();
    const provider = new MockProvider("normal");
    let syncChecks = 0;
    const scheduler = new SimulationScheduler(backend, provider, {
      beforeProviderRequest: () => {
        syncChecks += 1;
        return syncChecks === 1;
      },
    }, { intervalMs: 60_000 });

    await runOnce(scheduler);
    await runOnce(scheduler);

    expect(provider.requestCount).toBe(1);
    expect(scheduler.stopState).toMatchObject({ kind: "stopped", reason: "usage_sync" });
    scheduler.stop();
  });

  it("請求途中切換供應商仍使用送出當下的 provider 與 model", async () => {
    let releaseRequest = (): void => undefined;
    let markStarted = (): void => undefined;
    const requestGate = new Promise<void>((resolve) => { releaseRequest = resolve; });
    const requestStarted = new Promise<void>((resolve) => { markStarted = resolve; });
    const normal = new MockProvider("normal");
    const anthropic: ProposalProvider = {
      id: "anthropic",
      async request(context, repair) {
        markStarted();
        await requestGate;
        return await normal.request(context, repair);
      },
    };
    const activeProvider = new ActiveProvider(anthropic);
    const backend = new FakeBackend();
    const scheduler = new SimulationScheduler(backend, activeProvider, {}, { intervalMs: 60_000 });

    const running = runOnce(scheduler);
    await requestStarted;
    activeProvider.select(new MockProvider("normal"));
    releaseRequest();
    await running;

    expect(backend.proposals[0]?.client_meta).toMatchObject({
      provider: "anthropic",
      model: "claude-haiku-5-5",
    });
    scheduler.stop();
  });
});
