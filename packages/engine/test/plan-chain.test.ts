import { describe, expect, it } from "vitest";

import {
  PLAN_COMPLETE_BUDGET_CAPACITY_FIXED,
  PLAN_COMPLETE_BUDGET_REFILL_PER_HOUR,
  PLAN_COMPLETE_BUDGET_TOKEN_COST_FIXED,
  PLAN_COMPLETE_CHAIN_LIMIT,
  SeededRng,
  advance,
  apply,
  issueDecision,
  planCompleteChainFor,
  planCompleteSlotAvailable,
  rebuildPlanCompleteBudget,
  rebuildPlanCompleteChains,
  replayPlanCompleteChains,
  runtimeWithConsumedPlanCompleteBudget,
  runtimeWithRefilledPlanCompleteBudget,
  runtimeWithPlanCompleteReset,
  withStateHash,
  type CommittedEvent,
  type DecisionContext,
  type EngineState,
  type ModelOutput,
  type PendingDecision,
  type PlanCompleteChainEntry,
  type WorldState,
} from "../src/index.js";
import { REPLY_WAIT_TICKS } from "../src/mutations.js";
import {
  character,
  kitchenState,
  outputFor,
  proposal,
  withCommittedDramaticTrigger,
} from "./helpers.js";

let decisionSequence = 0;

const EXPECTED_CHAIN_LIMIT = 12;
const EXPECTED_BUCKET_REFILL_PER_HOUR = 13;
const EXPECTED_BUCKET_BURST = 24;
const EXPECTED_BUCKET_TOKEN_FIXED = 60;
const EXPECTED_BUCKET_CAPACITY_FIXED = 1_440;

function pendingFor(state: EngineState, actorId: string, reason?: PendingDecision["reason"]): PendingDecision {
  const pending = state.pendingDecisions.find((entry) =>
    entry.actor_id === actorId && (reason === undefined || entry.reason === reason));
  if (pending === undefined) throw new Error(`Missing pending decision for ${actorId}: ${JSON.stringify({
    pending: state.pendingDecisions,
    chain: state.runtime.planCompleteChains?.[actorId],
    actor: state.world.characters.find((entry) => entry.character_id === actorId),
    events: state.events.slice(-4).map((entry) => ({ type: entry.type, payload: entry.payload, source: entry.source })),
  })}`);
  return pending;
}

function issuePending(
  state: EngineState,
  actorId: string,
  reason?: PendingDecision["reason"],
): { readonly state: EngineState; readonly context: DecisionContext } {
  const queued = pendingFor(state, actorId, reason);
  const readyState = queued.not_before_tick <= state.world.sim_tick
    ? state
    : advance(
        state,
        queued.not_before_tick - state.world.sim_tick,
        new SeededRng(state.world.rng_state),
      ).newState;
  decisionSequence += 1;
  const trigger = pendingFor(readyState, actorId, reason);
  const issued = issueDecision(readyState, {
    actorId,
    decisionId: "dec_" + String(decisionSequence).padStart(12, "0"),
    turnId: decisionSequence,
    leaseExpiresAt: "2030-01-01T00:00:00Z",
    trigger,
  });
  return { state: issued.newState, context: issued.context };
}

function commitPending(
  state: EngineState,
  actorId: string,
  output: ModelOutput,
  reason?: PendingDecision["reason"],
  source: "model" | "fallback" = "model",
): EngineState {
  const issued = issuePending(state, actorId, reason);
  const committed = apply(
    issued.state,
    proposal(issued.context, output),
    new SeededRng("plan-chain-commit-" + decisionSequence),
    { source },
  );
  expect(committed.ok, JSON.stringify(committed.ok ? null : committed.error)).toBe(true);
  if (!committed.ok) throw new Error("Plan-chain action was rejected.");
  return committed.newState;
}

function finishAction(state: EngineState, actorId: string): EngineState {
  const action = character(state, actorId).current_action;
  if (action === null) throw new Error(`Missing current action for ${actorId}.`);
  return advance(state, 240, new SeededRng(state.world.rng_state), {
    stopWhen: (candidate) => candidate.world.characters.find((entry) =>
      entry.character_id === actorId)?.current_action?.started_event_id !== action.started_event_id,
  }).newState;
}

function beginChain(
  state = kitchenState(),
  actorId = "chr_xiaoqing",
  waitMinutes = 1,
): EngineState {
  const prepared = withCommittedDramaticTrigger(state, actorId, "perceived_event");
  return finishAction(commitPending(
    prepared.state,
    actorId,
    outputFor("wait", { wait_minutes: waitMinutes, intent: "繼續處理這件事" }),
    "perceived_event",
  ), actorId);
}

function legacyState(state = kitchenState()): EngineState {
  const { planCompleteBudget: _currentBudget, ...runtime } = state.runtime;
  return {
    ...state,
    runtime: {
      ...runtime,
      rulesetVersion: "rs_m6.2",
    },
  };
}

function withChainDebug<T>(operation: () => T): T {
  const host = globalThis as {
    process?: { env: Record<string, string | undefined> };
  };
  const previous = host.process?.env["COG_DEBUG_CHAIN"];
  if (host.process !== undefined) host.process.env["COG_DEBUG_CHAIN"] = "1";
  try {
    return operation();
  } finally {
    if (host.process !== undefined) {
      if (previous === undefined) delete host.process.env["COG_DEBUG_CHAIN"];
      else host.process.env["COG_DEBUG_CHAIN"] = previous;
    }
  }
}

function event(
  state: EngineState,
  seq: number,
  type: CommittedEvent["type"],
  overrides: Partial<CommittedEvent> = {},
): CommittedEvent {
  return {
    event_id: "evt_" + String(seq).padStart(6, "0"),
    run_id: state.world.run_id,
    seq,
    state_version: state.world.state_version + 1,
    tick: state.world.sim_tick,
    type,
    actor_id: null,
    payload: {},
    source: "system",
    decision_id: null,
    proposal_id: null,
    cause_event_ids: [],
    perceived_by: [],
    log_text: "plan chain fixture",
    ...overrides,
  } as CommittedEvent;
}

function chainEntry(
  overrides: Partial<PlanCompleteChainEntry> = {},
): PlanCompleteChainEntry {
  return {
    count: 0,
    deadlineUsed: false,
    lastResetEventSeq: 0,
    starterEventId: "evt_starter_fixture",
    threadResetCauseEventIds: [],
    ...overrides,
  };
}

describe("plan_complete chain cap", () => {
  it("pins the rs_m6.3 chain limit at 12 independently of production aliases", () => {
    expect(PLAN_COMPLETE_CHAIN_LIMIT).toBe(12);
  });

  it("lets twelve continued model actions finish, then opens no thirteenth decision and resumes routines", () => {
    let state = beginChain();
    expect(pendingFor(state, "chr_xiaoqing", "plan_complete")).toBeDefined();

    let lastActionEnd: number | undefined;
    for (let continuation = 1; continuation <= EXPECTED_CHAIN_LIMIT; continuation += 1) {
      state = commitPending(
        state,
        "chr_xiaoqing",
        outputFor("wait", {
          wait_minutes: 1,
          intent: continuation === EXPECTED_CHAIN_LIMIT ? "最後一步" : "再做一步",
        }),
        "plan_complete",
      );
      expect(planCompleteChainFor(state, "chr_xiaoqing")).toMatchObject({
        count: continuation,
        deadlineUsed: false,
      });
      lastActionEnd = character(state, "chr_xiaoqing").current_action?.end_tick;
      expect(lastActionEnd).toBeDefined();
      state = finishAction(state, "chr_xiaoqing");
      if (continuation < EXPECTED_CHAIN_LIMIT) {
        const nextContinuation = pendingFor(state, "chr_xiaoqing", "plan_complete");
        const completion = state.events.find((entry) =>
          entry.event_id === nextContinuation.source_event_id);
        expect(completion?.type).toBe("action_completed");
        expect(nextContinuation.not_before_tick).toBe(completion?.tick);
      }
    }

    expect(state.pendingDecisions.some((pending) =>
      pending.actor_id === "chr_xiaoqing" && pending.reason === "plan_complete")).toBe(false);
    expect(character(state, "chr_xiaoqing").short_term_intent).toBeNull();
    expect(character(state, "chr_xiaoqing").current_action).not.toBeNull();
    const completion = [...state.events].reverse().find((entry) =>
      entry.type === "action_completed" &&
      entry.actor_id === "chr_xiaoqing" &&
      entry.tick === lastActionEnd);
    const routine = state.events.find((entry) =>
      entry.type === "action_started" &&
      entry.actor_id === "chr_xiaoqing" &&
      entry.source === "rule" &&
      completion !== undefined && entry.seq > completion.seq);
    expect(completion).toBeDefined();
    expect(routine).toBeDefined();
  });

  it("keeps the original two-action terminal cap under rs_m6.2", () => {
    let state = beginChain(legacyState());
    expect(state.runtime.planCompleteBudget).toBeUndefined();
    expect(pendingFor(state, "chr_xiaoqing", "plan_complete")).toBeDefined();

    let lastActionEnd: number | undefined;
    for (let continuation = 1; continuation <= 2; continuation += 1) {
      state = commitPending(
        state,
        "chr_xiaoqing",
        outputFor("wait", {
          wait_minutes: 1,
          intent: continuation === 2 ? "舊規則最後一步" : "舊規則再一步",
        }),
        "plan_complete",
      );
      expect(planCompleteChainFor(state, "chr_xiaoqing")).toMatchObject({
        count: continuation,
        deadlineUsed: false,
      });
      lastActionEnd = character(state, "chr_xiaoqing").current_action?.end_tick;
      expect(lastActionEnd).toBeDefined();
      state = finishAction(state, "chr_xiaoqing");
      if (continuation < 2) {
        const nextContinuation = pendingFor(state, "chr_xiaoqing", "plan_complete");
        const completion = state.events.find((entry) =>
          entry.event_id === nextContinuation.source_event_id);
        expect(nextContinuation.reason).toBe("plan_complete");
        expect(completion?.type).toBe("action_completed");
        expect(nextContinuation.source_event_id).toBe(completion?.event_id);
        expect(nextContinuation.not_before_tick).toBe(completion?.tick);
      }
    }

    expect(state.pendingDecisions.some((pending) =>
      pending.actor_id === "chr_xiaoqing" && pending.reason === "plan_complete")).toBe(false);
    expect(character(state, "chr_xiaoqing").short_term_intent).toBeNull();
    expect(character(state, "chr_xiaoqing").current_action).not.toBeNull();
    const completion = [...state.events].reverse().find((entry) =>
      entry.type === "action_completed" &&
      entry.actor_id === "chr_xiaoqing" &&
      entry.tick === lastActionEnd);
    const routine = state.events.find((entry) =>
      entry.type === "action_started" &&
      entry.actor_id === "chr_xiaoqing" &&
      entry.source === "rule" &&
      completion !== undefined && entry.seq > completion.seq);
    expect(completion).toBeDefined();
    expect(routine).toBeDefined();
  });

  it("counts only committed model actions, not leases, rejected retries, or fallbacks", () => {
    const chained = beginChain();
    const issued = issuePending(chained, "chr_xiaoqing", "plan_complete");
    expect(planCompleteChainFor(issued.state, "chr_xiaoqing").count).toBe(0);

    const invalid = apply(
      issued.state,
      { ...proposal(issued.context, outputFor("wait")), context_digest: "sha256:" + "00".repeat(32) },
      new SeededRng("plan-chain-rejected"),
    );
    expect(invalid.ok).toBe(false);
    expect(planCompleteChainFor(invalid.newState, "chr_xiaoqing").count).toBe(0);

    const fallback = apply(
      issued.state,
      proposal(issued.context, outputFor("wait", { wait_minutes: 1, intent: "fallback intent" })),
      new SeededRng("plan-chain-fallback"),
      { source: "fallback" },
    );
    expect(fallback.ok).toBe(true);
    if (!fallback.ok) return;
    expect(planCompleteChainFor(fallback.newState, "chr_xiaoqing").count).toBe(0);
  });

  it("does not complete an old intent when an empty model intent leaves it in place", () => {
    const prepared = withCommittedDramaticTrigger(kitchenState(), "chr_xiaoqing");
    const withOldIntent = withStateHash({
      ...prepared.state,
      world: {
        ...prepared.state.world,
        characters: prepared.state.world.characters.map((actor) => actor.character_id === "chr_xiaoqing"
          ? {
              ...actor,
              short_term_intent: {
                text: "舊打算",
                set_tick: actor.entity_version,
                set_by_event_id: prepared.event.event_id,
              },
            }
          : actor) as WorldState["characters"],
      },
    });
    const completed = finishAction(commitPending(
      withOldIntent,
      "chr_xiaoqing",
      outputFor("wait", { wait_minutes: 1, intent: "" }),
      "perceived_event",
    ), "chr_xiaoqing");
    const completion = [...completed.events].reverse().find((entry) =>
      entry.type === "action_completed" && entry.actor_id === "chr_xiaoqing");

    expect(completion?.payload["plan_completed"]).toBeUndefined();
    expect(completed.pendingDecisions.some((pending) =>
      pending.actor_id === "chr_xiaoqing" && pending.reason === "plan_complete")).toBe(false);
    expect(character(completed, "chr_xiaoqing").short_term_intent?.text).toBe("舊打算");
  });

  it("requires a qualifying starter before any plan_complete slot exists", () => {
    const state = kitchenState();
    expect(planCompleteSlotAvailable(state, "chr_xiaoqing")).toBe(false);
    expect(rebuildPlanCompleteChains(state.events, state.world.threads)).toEqual({});
  });

  it("collects chain-end diagnostics only when enabled and keeps them outside the world hash", () => {
    const quiet = beginChain();
    expect(quiet.runtime.chainEndReasonCounts).toBeUndefined();

    const state = withChainDebug(() => beginChain());
    expect(state.runtime.chainEndReasonCounts).toEqual({ queued: 1 });
    const changedDebugCounts = withStateHash({
      ...state,
      runtime: {
        ...state.runtime,
        chainEndReasonCounts: { queued: 999, other: 7 },
      },
    });
    expect(changedDebugCounts.world.state_hash).toBe(state.world.state_hash);
  });
});

describe("household plan_complete continuation budget", () => {
  it("pins R=13, B=24 and their fixed-point values independently of production aliases", () => {
    expect(PLAN_COMPLETE_BUDGET_REFILL_PER_HOUR).toBe(13);
    expect(PLAN_COMPLETE_BUDGET_CAPACITY_FIXED / PLAN_COMPLETE_BUDGET_TOKEN_COST_FIXED).toBe(24);
    expect(PLAN_COMPLETE_BUDGET_TOKEN_COST_FIXED).toBe(60);
    expect(PLAN_COMPLETE_BUDGET_CAPACITY_FIXED).toBe(1_440);
  });

  it("shares a 24-token burst across every continuation and refuses the next one", () => {
    let state = kitchenState();
    for (let token = 1; token <= EXPECTED_BUCKET_BURST; token += 1) {
      const result = runtimeWithConsumedPlanCompleteBudget(state);
      expect(result.consumed).toBe(true);
      state = { ...state, runtime: result.runtime };
      expect(state.runtime.planCompleteBudget?.tokensFixed)
        .toBe(EXPECTED_BUCKET_CAPACITY_FIXED - token * EXPECTED_BUCKET_TOKEN_FIXED);
    }

    const empty = runtimeWithConsumedPlanCompleteBudget(state);
    expect(empty.consumed).toBe(false);
    expect(empty.runtime.planCompleteBudget).toEqual({
      tokensFixed: 0,
      updatedTick: state.world.sim_tick,
    });
  });

  it("refills exactly 13 tokens per game hour over long segmented spans without drift", () => {
    const start = kitchenState();
    let state: EngineState = {
      ...start,
      runtime: {
        ...start.runtime,
        planCompleteBudget: {
          tokensFixed: 0,
          updatedTick: start.world.sim_tick,
        },
      },
    };

    for (let hour = 1; hour <= 1_000; hour += 1) {
      const tick = start.world.sim_tick + hour * 60;
      state = {
        ...state,
        world: { ...state.world, sim_tick: tick },
        runtime: runtimeWithRefilledPlanCompleteBudget(state, tick),
      };
      expect(state.runtime.planCompleteBudget?.tokensFixed)
        .toBe(EXPECTED_BUCKET_REFILL_PER_HOUR * EXPECTED_BUCKET_TOKEN_FIXED);
      for (let token = 0; token < EXPECTED_BUCKET_REFILL_PER_HOUR; token += 1) {
        const consumed = runtimeWithConsumedPlanCompleteBudget(state);
        expect(consumed.consumed).toBe(true);
        state = { ...state, runtime: consumed.runtime };
      }
      expect(state.runtime.planCompleteBudget).toEqual({
        tokensFixed: 0,
        updatedTick: tick,
      });
    }
  });

  it("caps long refills at the burst capacity", () => {
    const start = kitchenState();
    const empty: EngineState = {
      ...start,
      runtime: {
        ...start.runtime,
        planCompleteBudget: { tokensFixed: 0, updatedTick: start.world.sim_tick },
      },
    };
    const once = runtimeWithRefilledPlanCompleteBudget(empty, start.world.sim_tick + 100_000);
    const twice = runtimeWithRefilledPlanCompleteBudget(
      { ...empty, runtime: once },
      start.world.sim_tick + 200_000,
    );

    expect(once.planCompleteBudget?.tokensFixed).toBe(EXPECTED_BUCKET_CAPACITY_FIXED);
    expect(twice.planCompleteBudget?.tokensFixed).toBe(EXPECTED_BUCKET_CAPACITY_FIXED);
  });

  it("ends a chain with bucket_empty when less than one token is available", () => {
    const base = kitchenState();
    const oneToken: EngineState = {
      ...base,
      runtime: {
        ...base.runtime,
        planCompleteBudget: {
          tokensFixed: EXPECTED_BUCKET_TOKEN_FIXED,
          updatedTick: base.world.sim_tick,
        },
      },
    };
    let state = withChainDebug(() => beginChain(oneToken));
    expect(pendingFor(state, "chr_xiaoqing", "plan_complete")).toBeDefined();

    state = withChainDebug(() => finishAction(commitPending(
      state,
      "chr_xiaoqing",
      outputFor("wait", { wait_minutes: 1, intent: "額度不足就回日常" }),
      "plan_complete",
    ), "chr_xiaoqing"));

    expect(planCompleteChainFor(state, "chr_xiaoqing").count).toBe(1);
    expect(state.pendingDecisions.some((pending) =>
      pending.actor_id === "chr_xiaoqing" && pending.reason === "plan_complete")).toBe(false);
    expect(character(state, "chr_xiaoqing").short_term_intent).toBeNull();
    expect(character(state, "chr_xiaoqing").current_action).not.toBeNull();
    expect(state.runtime.chainEndReasonCounts).toEqual({
      queued: 1,
      bucket_empty: 1,
    });
  });
});

describe("plan_complete resets", () => {
  it.each(["addressed", "interrupted", "perceived_event"] as const)(
    "resets %s once per committed source without changing another character",
    (reason) => {
      const base = kitchenState();
      const source = event(
        base,
        1,
        reason === "addressed"
          ? "utterance"
          : reason === "interrupted"
            ? "action_interrupted"
            : "environment_event",
        reason === "addressed"
          ? {
              actor_id: "chr_azhe",
              payload: { addressee_ids: ["chr_xiaoqing"] },
              perceived_by: ["chr_azhe", "chr_xiaoqing"],
            }
          : reason === "interrupted"
            ? { actor_id: "chr_xiaoqing" }
            : {
                payload: { kind: "env_power_flicker" },
                perceived_by: ["chr_xiaoqing"],
              },
      );
      const pending: PendingDecision = {
        actor_id: "chr_xiaoqing",
        reason,
        source_event_id: source.event_id,
        not_before_tick: base.world.sim_tick,
      };
      const capped: EngineState = {
        ...base,
        events: [source],
        runtime: {
          ...base.runtime,
          planCompleteChains: {
            chr_xiaoqing: chainEntry({ count: EXPECTED_CHAIN_LIMIT, deadlineUsed: true }),
            chr_azhe: chainEntry({ count: EXPECTED_CHAIN_LIMIT, deadlineUsed: true }),
          },
        },
      };
      const resetRuntime = runtimeWithPlanCompleteReset(capped, pending);
      expect(resetRuntime.planCompleteChains?.["chr_xiaoqing"]).toEqual({
        count: 0,
        deadlineUsed: false,
        lastResetEventSeq: 1,
        starterEventId: source.event_id,
        threadResetCauseEventIds: [],
      });
      expect(resetRuntime.planCompleteChains?.["chr_azhe"])
        .toEqual(chainEntry({ count: EXPECTED_CHAIN_LIMIT, deadlineUsed: true }));

      const afterOneDecision: EngineState = {
        ...capped,
        runtime: {
          ...resetRuntime,
          planCompleteChains: {
            ...resetRuntime.planCompleteChains,
            chr_xiaoqing: chainEntry({
              count: 1,
              lastResetEventSeq: 1,
              starterEventId: source.event_id,
            }),
          },
        },
      };
      expect(runtimeWithPlanCompleteReset(afterOneDecision, pending).planCompleteChains?.["chr_xiaoqing"]?.count)
        .toBe(1);
    },
  );

  it.each(["addressed", "interrupted", "perceived_event"] as const)(
    "keeps the full capped %s reset assertions under rs_m6.2",
    (reason) => {
      const base = legacyState();
      const source = event(
        base,
        1,
        reason === "addressed"
          ? "utterance"
          : reason === "interrupted"
            ? "action_interrupted"
            : "environment_event",
        reason === "addressed"
          ? {
              actor_id: "chr_azhe",
              payload: { addressee_ids: ["chr_xiaoqing"] },
              perceived_by: ["chr_azhe", "chr_xiaoqing"],
            }
          : reason === "interrupted"
            ? { actor_id: "chr_xiaoqing" }
            : {
                payload: { kind: "env_power_flicker" },
                perceived_by: ["chr_xiaoqing"],
              },
      );
      const pending: PendingDecision = {
        actor_id: "chr_xiaoqing",
        reason,
        source_event_id: source.event_id,
        not_before_tick: base.world.sim_tick,
      };
      const capped: EngineState = {
        ...base,
        events: [source],
        runtime: {
          ...base.runtime,
          planCompleteChains: {
            chr_xiaoqing: chainEntry({ count: 2, deadlineUsed: true }),
            chr_azhe: chainEntry({ count: 2, deadlineUsed: true }),
          },
        },
      };
      expect(capped.runtime.planCompleteBudget).toBeUndefined();
      const resetRuntime = runtimeWithPlanCompleteReset(capped, pending);
      expect(resetRuntime.planCompleteChains?.["chr_xiaoqing"]).toEqual({
        count: 0,
        deadlineUsed: false,
        lastResetEventSeq: 1,
        starterEventId: source.event_id,
        threadResetCauseEventIds: [],
      });
      expect(resetRuntime.planCompleteChains?.["chr_azhe"])
        .toEqual(chainEntry({ count: 2, deadlineUsed: true }));

      const afterOneDecision: EngineState = {
        ...capped,
        runtime: {
          ...resetRuntime,
          planCompleteChains: {
            ...resetRuntime.planCompleteChains,
            chr_xiaoqing: chainEntry({
              count: 1,
              lastResetEventSeq: 1,
              starterEventId: source.event_id,
            }),
          },
        },
      };
      expect(runtimeWithPlanCompleteReset(
        afterOneDecision,
        pending,
      ).planCompleteChains?.["chr_xiaoqing"]?.count).toBe(1);
    },
  );

  it("resets only a matching thread participant once per resolved external cause", () => {
    const base = kitchenState();
    const external = event(base, 1, "environment_event");
    const thread = event(base, 2, "thread_progressed", {
      payload: { thread_id: "thr_fixture", status: "escalating" },
      cause_event_ids: [external.event_id],
    });
    const pending: PendingDecision = {
      actor_id: "chr_xiaoqing",
      reason: "thread_beat",
      source_event_id: thread.event_id,
      not_before_tick: base.world.sim_tick,
    };
    const capped: EngineState = {
      ...base,
      events: [external, thread],
      world: {
        ...base.world,
        threads: [{
          thread_id: "thr_fixture",
          kind: "environment",
          title: "測試故事線",
          participant_ids: ["chr_xiaoqing"],
          status: "escalating",
          opened_event_id: thread.event_id,
          opened_tick: base.world.sim_tick,
          deadline_tick: base.world.sim_tick + 60,
          conditions: [{
            condition_id: "cond_fixture",
            type: "event_type_occurred",
            params: { event_type: "environment_event" },
          }],
          beat_event_ids: [thread.event_id],
          escalation_level: 1,
        }],
      },
      runtime: {
        ...base.runtime,
        planCompleteChains: {
          chr_xiaoqing: chainEntry({ count: EXPECTED_CHAIN_LIMIT, deadlineUsed: true }),
          chr_azhe: chainEntry({ count: EXPECTED_CHAIN_LIMIT, deadlineUsed: true }),
        },
      },
    };
    const resetRuntime = runtimeWithPlanCompleteReset(capped, pending);
    expect(resetRuntime.planCompleteChains?.["chr_xiaoqing"]).toEqual({
      count: 0,
      deadlineUsed: false,
      lastResetEventSeq: 1,
      starterEventId: external.event_id,
      threadResetCauseEventIds: [external.event_id],
    });

    const counted: EngineState = {
      ...capped,
      runtime: {
        ...resetRuntime,
        planCompleteChains: {
          ...resetRuntime.planCompleteChains,
          chr_xiaoqing: chainEntry({
            count: 1,
            lastResetEventSeq: 1,
            starterEventId: external.event_id,
            threadResetCauseEventIds: [external.event_id],
          }),
        },
      },
    };
    expect(runtimeWithPlanCompleteReset(counted, pending).planCompleteChains?.["chr_xiaoqing"]?.count)
      .toBe(1);

    const nonParticipant = runtimeWithPlanCompleteReset(counted, {
      ...pending,
      actor_id: "chr_azhe",
    });
    expect(nonParticipant.planCompleteChains?.["chr_azhe"])
      .toEqual(chainEntry({ count: EXPECTED_CHAIN_LIMIT, deadlineUsed: true }));

    const repeatedBeat = event(base, 3, "thread_progressed", {
      payload: { thread_id: "thr_fixture", status: "escalating" },
      cause_event_ids: [thread.event_id],
    });
    const repeatedState: EngineState = {
      ...counted,
      events: [...counted.events, repeatedBeat],
    };
    expect(runtimeWithPlanCompleteReset(repeatedState, {
      ...pending,
      source_event_id: repeatedBeat.event_id,
    }).planCompleteChains?.["chr_xiaoqing"]?.count).toBe(1);
  });

  it("keeps the full capped thread-participant reset assertions under rs_m6.2", () => {
    const base = legacyState();
    const external = event(base, 1, "environment_event");
    const thread = event(base, 2, "thread_progressed", {
      payload: { thread_id: "thr_fixture", status: "escalating" },
      cause_event_ids: [external.event_id],
    });
    const pending: PendingDecision = {
      actor_id: "chr_xiaoqing",
      reason: "thread_beat",
      source_event_id: thread.event_id,
      not_before_tick: base.world.sim_tick,
    };
    const capped: EngineState = {
      ...base,
      events: [external, thread],
      world: {
        ...base.world,
        threads: [{
          thread_id: "thr_fixture",
          kind: "environment",
          title: "測試故事線",
          participant_ids: ["chr_xiaoqing"],
          status: "escalating",
          opened_event_id: thread.event_id,
          opened_tick: base.world.sim_tick,
          deadline_tick: base.world.sim_tick + 60,
          conditions: [{
            condition_id: "cond_fixture",
            type: "event_type_occurred",
            params: { event_type: "environment_event" },
          }],
          beat_event_ids: [thread.event_id],
          escalation_level: 1,
        }],
      },
      runtime: {
        ...base.runtime,
        planCompleteChains: {
          chr_xiaoqing: chainEntry({ count: 2, deadlineUsed: true }),
          chr_azhe: chainEntry({ count: 2, deadlineUsed: true }),
        },
      },
    };
    expect(capped.runtime.planCompleteBudget).toBeUndefined();
    const resetRuntime = runtimeWithPlanCompleteReset(capped, pending);
    expect(resetRuntime.planCompleteChains?.["chr_xiaoqing"]).toEqual({
      count: 0,
      deadlineUsed: false,
      lastResetEventSeq: 1,
      starterEventId: external.event_id,
      threadResetCauseEventIds: [external.event_id],
    });

    const counted: EngineState = {
      ...capped,
      runtime: {
        ...resetRuntime,
        planCompleteChains: {
          ...resetRuntime.planCompleteChains,
          chr_xiaoqing: chainEntry({
            count: 1,
            lastResetEventSeq: 1,
            starterEventId: external.event_id,
            threadResetCauseEventIds: [external.event_id],
          }),
        },
      },
    };
    expect(runtimeWithPlanCompleteReset(counted, pending)
      .planCompleteChains?.["chr_xiaoqing"]?.count).toBe(1);

    const nonParticipant = runtimeWithPlanCompleteReset(counted, {
      ...pending,
      actor_id: "chr_azhe",
    });
    expect(nonParticipant.planCompleteChains?.["chr_azhe"])
      .toEqual(chainEntry({ count: 2, deadlineUsed: true }));

    const repeatedBeat = event(base, 3, "thread_progressed", {
      payload: { thread_id: "thr_fixture", status: "escalating" },
      cause_event_ids: [thread.event_id],
    });
    const repeatedState: EngineState = {
      ...counted,
      events: [...counted.events, repeatedBeat],
    };
    expect(runtimeWithPlanCompleteReset(repeatedState, {
      ...pending,
      source_event_id: repeatedBeat.event_id,
    }).planCompleteChains?.["chr_xiaoqing"]?.count).toBe(1);
  });

  it("accepts a distinct first-seen thread cause even when its sequence is older", () => {
    const base = kitchenState();
    const laterCause = event(base, 10, "environment_event");
    const earlierCause = event(base, 5, "environment_event");
    const laterBeat = event(base, 11, "thread_progressed", {
      payload: { thread_id: "thr_fixture", status: "escalating" },
      cause_event_ids: [laterCause.event_id],
    });
    const earlierBeat = event(base, 12, "thread_progressed", {
      payload: { thread_id: "thr_fixture", status: "escalating" },
      cause_event_ids: [earlierCause.event_id],
    });
    const state: EngineState = {
      ...base,
      events: [earlierCause, laterCause, laterBeat, earlierBeat],
      world: {
        ...base.world,
        threads: [{
          thread_id: "thr_fixture",
          kind: "environment",
          title: "測試故事線",
          participant_ids: ["chr_xiaoqing"],
          status: "escalating",
          opened_event_id: laterBeat.event_id,
          opened_tick: base.world.sim_tick,
          deadline_tick: base.world.sim_tick + 60,
          conditions: [{
            condition_id: "cond_fixture",
            type: "event_type_occurred",
            params: { event_type: "environment_event" },
          }],
          beat_event_ids: [laterBeat.event_id, earlierBeat.event_id],
          escalation_level: 1,
        }],
      },
      runtime: {
        ...base.runtime,
        planCompleteChains: {
          chr_xiaoqing: chainEntry({
            count: 1,
            lastResetEventSeq: laterCause.seq,
            starterEventId: laterCause.event_id,
            threadResetCauseEventIds: [laterCause.event_id],
          }),
        },
      },
    };
    const reset = runtimeWithPlanCompleteReset(state, {
      actor_id: "chr_xiaoqing",
      reason: "thread_beat",
      source_event_id: earlierBeat.event_id,
      not_before_tick: base.world.sim_tick,
    });
    expect(reset.planCompleteChains?.["chr_xiaoqing"]).toEqual(chainEntry({
      lastResetEventSeq: laterCause.seq,
      starterEventId: earlierCause.event_id,
      threadResetCauseEventIds: [laterCause.event_id, earlierCause.event_id],
    }));
  });
});

describe("reply deadlines in a plan_complete chain", () => {
  it("spends one token and one slot on each unanswered deadline without closing the chain", () => {
    const prepared = withCommittedDramaticTrigger(kitchenState(), "chr_xiaoqing");
    let state = finishAction(commitPending(
      prepared.state,
      "chr_xiaoqing",
      outputFor("talk_to", {
        target_id: "chr_azhe",
        utterance: "還有人要回應嗎？",
        intent: "等一個回答",
      }),
      "perceived_event",
    ), "chr_xiaoqing");
    const wait = state.runtime.awaitingReply?.["chr_xiaoqing"];
    expect(wait).toBeDefined();
    expect(state.runtime.planCompleteBudget?.tokensFixed)
      .toBe(1_380);
    if (wait === undefined) return;

    state = advance(
      state,
      Math.max(1, wait.untilTick - state.world.sim_tick),
      new SeededRng(state.world.rng_state),
    ).newState;
    expect(pendingFor(state, "chr_xiaoqing", "plan_complete")).toBeDefined();

    state = commitPending(
      state,
      "chr_xiaoqing",
      outputFor("talk_to", {
        target_id: "chr_azhe",
        utterance: "那我先去忙了。",
        intent: "說完再繼續",
      }),
      "plan_complete",
    );
    expect(planCompleteChainFor(state, "chr_xiaoqing")).toMatchObject({
      count: 1,
      deadlineUsed: true,
    });
    state = finishAction(state, "chr_xiaoqing");

    const secondWait = state.runtime.awaitingReply?.["chr_xiaoqing"];
    expect(secondWait).toBeDefined();
    // The second wait reserves its token when it opens, before its deadline is
    // known to be unanswered.
    expect(state.runtime.planCompleteBudget?.tokensFixed).toBe(1_380);
    expect(rebuildPlanCompleteBudget(
      state.events,
      state.world.sim_tick,
      state.world.threads,
    )).toEqual(state.runtime.planCompleteBudget);
    expect(state.pendingDecisions.some((pending) =>
      pending.actor_id === "chr_xiaoqing" && pending.reason === "plan_complete")).toBe(false);
    if (secondWait === undefined) return;

    state = advance(
      state,
      secondWait.untilTick - state.world.sim_tick,
      new SeededRng(state.world.rng_state),
    ).newState;
    expect(pendingFor(state, "chr_xiaoqing", "plan_complete")).toBeDefined();
    expect(character(state, "chr_xiaoqing").short_term_intent).toBeNull();

    state = commitPending(
      state,
      "chr_xiaoqing",
      outputFor("talk_to", {
        target_id: "chr_azhe",
        utterance: "第二次截止也照常計入。",
        intent: "仍可繼續",
      }),
      "plan_complete",
    );
    expect(planCompleteChainFor(state, "chr_xiaoqing")).toMatchObject({
      count: 2,
      deadlineUsed: true,
    });
    state = finishAction(state, "chr_xiaoqing");
    expect(state.runtime.awaitingReply?.["chr_xiaoqing"]).toBeDefined();
    expect(state.runtime.planCompleteBudget?.tokensFixed).toBe(1_380);
  });

  it("keeps the one-deadline terminal rule under rs_m6.2", () => {
    const prepared = withCommittedDramaticTrigger(legacyState(), "chr_xiaoqing");
    let state = finishAction(commitPending(
      prepared.state,
      "chr_xiaoqing",
      outputFor("talk_to", {
        target_id: "chr_azhe",
        utterance: "舊規則還有人要回應嗎？",
        intent: "等一個回答",
      }),
      "perceived_event",
    ), "chr_xiaoqing");
    const wait = state.runtime.awaitingReply?.["chr_xiaoqing"];
    expect(wait).toBeDefined();
    expect(state.runtime.planCompleteBudget).toBeUndefined();
    if (wait === undefined) return;

    state = advance(
      state,
      Math.max(1, wait.untilTick - state.world.sim_tick),
      new SeededRng(state.world.rng_state),
    ).newState;
    expect(pendingFor(state, "chr_xiaoqing", "plan_complete")).toBeDefined();

    state = finishAction(commitPending(
      state,
      "chr_xiaoqing",
      outputFor("talk_to", {
        target_id: "chr_azhe",
        utterance: "舊規則到這裡結束。",
        intent: "不能再開候答",
      }),
      "plan_complete",
    ), "chr_xiaoqing");

    expect(planCompleteChainFor(state, "chr_xiaoqing")).toMatchObject({
      count: 1,
      deadlineUsed: true,
    });
    expect(state.runtime.awaitingReply?.["chr_xiaoqing"]).toBeUndefined();
    expect(state.pendingDecisions.some((pending) =>
      pending.actor_id === "chr_xiaoqing" && pending.reason === "plan_complete")).toBe(false);
    expect(character(state, "chr_xiaoqing").short_term_intent).toBeNull();
    const later = advance(state, REPLY_WAIT_TICKS * 2, new SeededRng(state.world.rng_state)).newState;
    expect(later.pendingDecisions.some((pending) =>
      pending.actor_id === "chr_xiaoqing" && pending.reason === "plan_complete")).toBe(false);
  });

  it("a timely reply clears the wait and supplies a fresh addressed reset", () => {
    const prepared = withCommittedDramaticTrigger(kitchenState(), "chr_xiaoqing");
    let state = commitPending(
      prepared.state,
      "chr_xiaoqing",
      outputFor("talk_to", { target_id: "chr_azhe", utterance: "你會回答嗎？", intent: "等回答" }),
      "perceived_event",
    );
    state = advance(state, 1, new SeededRng(state.world.rng_state)).newState;
    expect(state.runtime.awaitingReply?.["chr_xiaoqing"]).toBeDefined();
    expect(state.runtime.planCompleteBudget?.tokensFixed).toBe(1_380);
    expect(rebuildPlanCompleteBudget(
      state.events,
      state.world.sim_tick,
      state.world.threads,
    )).toEqual(state.runtime.planCompleteBudget);

    state = commitPending(
      state,
      "chr_azhe",
      outputFor("talk_to", { target_id: "chr_xiaoqing", utterance: "會。", intent: "" }),
      "addressed",
    );
    expect(state.runtime.awaitingReply?.["chr_xiaoqing"]).toBeUndefined();
    expect(state.pendingDecisions.some((pending) =>
      pending.actor_id === "chr_xiaoqing" && pending.reason === "addressed")).toBe(true);
    expect(planCompleteChainFor(state, "chr_xiaoqing")).toMatchObject({ count: 0, deadlineUsed: false });
    expect(state.runtime.planCompleteBudget?.tokensFixed).toBe(1_380);
    const replayed = replayPlanCompleteChains(
      state.events,
      state.world.threads,
      state.world.sim_tick,
    );
    expect(replayed.budget).toEqual(state.runtime.planCompleteBudget);
    expect(replayed.state["chr_xiaoqing"]).toMatchObject({ count: 0, deadlineUsed: false });
  });

  it("replays wait supersession without refunding its reserved token or consuming a slot", () => {
    const base = kitchenState();
    const starter = event(base, 1, "environment_event", {
      tick: 1_080,
      payload: { kind: "env_power_flicker" },
      perceived_by: ["chr_xiaoqing"],
    });
    const completion = event(base, 2, "action_completed", {
      tick: 1_081,
      actor_id: "chr_xiaoqing",
      payload: { action_type: "talk_to", target_id: "chr_azhe" },
      perceived_by: ["chr_xiaoqing", "chr_azhe"],
    });
    const superseding = event(base, 3, "environment_event", {
      tick: 1_084,
      payload: { kind: "env_power_flicker" },
      perceived_by: ["chr_xiaoqing"],
    });

    const replayed = replayPlanCompleteChains(
      [starter, completion, superseding],
      base.world.threads,
      superseding.tick,
    );
    expect(replayed.budget).toEqual({ tokensFixed: 1_419, updatedTick: 1_084 });
    expect(replayed.state["chr_xiaoqing"]).toMatchObject({
      count: 0,
      deadlineUsed: false,
      starterEventId: superseding.event_id,
    });
    expect(replayed.sourceOwnerByEventId[completion.event_id]).toBe(starter.event_id);
  });

  it("replays fixed-point refill during a reply wait before any deadline slot commits", () => {
    const base = kitchenState();
    const events: CommittedEvent[] = [];
    let seq = 0;
    for (let reservation = 1; reservation < EXPECTED_BUCKET_BURST; reservation += 1) {
      seq += 1;
      const starter = event(base, seq, "environment_event", {
        tick: 1_081,
        payload: { kind: "env_power_flicker", reservation },
        perceived_by: ["chr_xiaoqing"],
      });
      events.push(starter);
      seq += 1;
      events.push(event(base, seq, "action_completed", {
        tick: 1_081,
        actor_id: "chr_xiaoqing",
        payload: { action_type: "wait", target_id: "none", plan_completed: true },
        cause_event_ids: [starter.event_id],
      }));
    }
    seq += 1;
    const talkStarter = event(base, seq, "environment_event", {
      tick: 1_081,
      payload: { kind: "env_power_flicker", reservation: EXPECTED_BUCKET_BURST },
      perceived_by: ["chr_xiaoqing"],
    });
    events.push(talkStarter);
    seq += 1;
    const talkCompletion = event(base, seq, "action_completed", {
      tick: 1_081,
      actor_id: "chr_xiaoqing",
      payload: { action_type: "talk_to", target_id: "chr_azhe" },
      cause_event_ids: [talkStarter.event_id],
      perceived_by: ["chr_xiaoqing", "chr_azhe"],
    });
    events.push(talkCompletion);

    const opened = replayPlanCompleteChains(
      events,
      base.world.threads,
      talkCompletion.tick,
    );
    expect(opened.budget).toEqual({ tokensFixed: 0, updatedTick: 1_081 });
    expect(opened.continuationAllowedEventIds.has(talkCompletion.event_id)).toBe(true);

    const atDeadline = replayPlanCompleteChains(
      events,
      base.world.threads,
      talkCompletion.tick + REPLY_WAIT_TICKS,
    );
    expect(atDeadline.budget).toEqual({ tokensFixed: 104, updatedTick: 1_089 });
    expect(atDeadline.state["chr_xiaoqing"]).toMatchObject({ count: 0, deadlineUsed: false });
  });

  it("supersedes an already-issued deadline when a fresh reply arrives at tick 1089", () => {
    const base = kitchenState();
    const at1080 = withStateHash({
      ...base,
      world: {
        ...base.world,
        sim_tick: 1080,
        environment: { ...base.world.environment, next_director_tick: 10_000 },
      },
    });
    const prepared = withCommittedDramaticTrigger(at1080, "chr_xiaoqing");
    let state = finishAction(commitPending(
      prepared.state,
      "chr_xiaoqing",
      outputFor("talk_to", {
        target_id: "chr_azhe",
        utterance: "你等一下會回答我嗎？",
        intent: "等待回答",
      }),
      "perceived_event",
    ), "chr_xiaoqing");
    const wait = state.runtime.awaitingReply?.["chr_xiaoqing"];
    expect(wait?.untilTick).toBe(1089);
    if (wait === undefined) return;
    state = advance(
      state,
      wait.untilTick - state.world.sim_tick,
      new SeededRng(state.world.rng_state),
    ).newState;
    expect(state.world.sim_tick).toBe(1089);

    const staleDeadline = issuePending(state, "chr_xiaoqing", "plan_complete");
    state = commitPending(
      staleDeadline.state,
      "chr_azhe",
      outputFor("talk_to", {
        target_id: "chr_xiaoqing",
        utterance: "會，我現在回答。",
        intent: "",
      }),
      "addressed",
    );
    expect(planCompleteChainFor(state, "chr_xiaoqing")).toMatchObject({
      count: 0,
      deadlineUsed: false,
    });
    expect(state.pendingDecisions.some((pending) =>
      pending.actor_id === "chr_xiaoqing" && pending.reason === "plan_complete")).toBe(false);

    const staleCommit = apply(
      state,
      proposal(
        staleDeadline.context,
        outputFor("wait", { wait_minutes: 1, intent: "不應提交的舊截止工作" }),
      ),
      new SeededRng("stale-deadline-at-1089"),
    );
    expect(staleCommit.ok).toBe(false);

    state = finishAction(commitPending(
      state,
      "chr_xiaoqing",
      outputFor("wait", { wait_minutes: 1, intent: "處理剛收到的回答" }),
      "addressed",
    ), "chr_xiaoqing");
    expect(pendingFor(state, "chr_xiaoqing", "plan_complete")).toBeDefined();
    expect(planCompleteChainFor(state, "chr_xiaoqing")).toMatchObject({
      count: 0,
      deadlineUsed: false,
    });
  });
});

describe("plan_complete event rebuild", () => {
  it("reconstructs the same per-character counter from ordered action causes", () => {
    let state = beginChain();
    state = finishAction(commitPending(
      state,
      "chr_xiaoqing",
      outputFor("wait", { wait_minutes: 1, intent: "重建我" }),
      "plan_complete",
    ), "chr_xiaoqing");

    expect(rebuildPlanCompleteChains(state.events, state.world.threads))
      .toEqual(state.runtime.planCompleteChains);
    expect(rebuildPlanCompleteBudget(
      state.events,
      state.world.sim_tick,
      state.world.threads,
    )).toEqual(state.runtime.planCompleteBudget);
  });

  it("replays env_power_flicker perception resets but excludes movement telemetry", () => {
    let state = beginChain();
    state = finishAction(commitPending(
      state,
      "chr_xiaoqing",
      outputFor("wait", { wait_minutes: 1, intent: "先計一次" }),
      "plan_complete",
    ), "chr_xiaoqing");
    const before = planCompleteChainFor(state, "chr_xiaoqing");
    expect(before.count).toBe(1);

    const flicker = event(state, state.world.last_event_seq + 1, "environment_event", {
      payload: { kind: "env_power_flicker" },
      source: "director",
      perceived_by: ["chr_xiaoqing"],
    });
    const movement = event(state, flicker.seq + 1, "environment_event", {
      payload: { kind: "movement_timing" },
      actor_id: "chr_azhe",
      perceived_by: ["chr_xiaoqing"],
    });
    const rebuilt = rebuildPlanCompleteChains(
      [...state.events, flicker, movement],
      state.world.threads,
    );
    expect(rebuilt["chr_xiaoqing"]).toMatchObject({
      count: 0,
      deadlineUsed: false,
      starterEventId: flicker.event_id,
    });
  });
});
