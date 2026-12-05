import { describe, expect, it } from "vitest";

import {
  SeededRng,
  advance,
  apply,
  issueDecision,
  planCompleteChainFor,
  rebuildPlanCompleteChains,
  runtimeWithPlanCompleteReset,
  withStateHash,
  type CommittedEvent,
  type DecisionContext,
  type EngineState,
  type ModelOutput,
  type PendingDecision,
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

function beginChain(state = kitchenState(), actorId = "chr_xiaoqing"): EngineState {
  const prepared = withCommittedDramaticTrigger(state, actorId, "perceived_event");
  return finishAction(commitPending(
    prepared.state,
    actorId,
    outputFor("wait", { wait_minutes: 1, intent: "繼續處理這件事" }),
    "perceived_event",
  ), actorId);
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

describe("plan_complete chain cap", () => {
  it("lets two continued model actions finish, then opens no third decision and resumes routines", () => {
    let state = beginChain();
    expect(pendingFor(state, "chr_xiaoqing", "plan_complete")).toBeDefined();

    state = commitPending(
      state,
      "chr_xiaoqing",
      outputFor("wait", { wait_minutes: 1, intent: "再做一步" }),
      "plan_complete",
    );
    expect(planCompleteChainFor(state, "chr_xiaoqing")).toMatchObject({ count: 1, deadlineUsed: false });
    state = finishAction(state, "chr_xiaoqing");
    expect(pendingFor(state, "chr_xiaoqing", "plan_complete")).toBeDefined();

    state = commitPending(
      state,
      "chr_xiaoqing",
      outputFor("wait", { wait_minutes: 1, intent: "最後一步" }),
      "plan_complete",
    );
    expect(planCompleteChainFor(state, "chr_xiaoqing")).toMatchObject({ count: 2, deadlineUsed: false });
    const lastActionEnd = character(state, "chr_xiaoqing").current_action?.end_tick;
    expect(lastActionEnd).toBeDefined();
    state = finishAction(state, "chr_xiaoqing");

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
});

describe("plan_complete resets", () => {
  it.each(["addressed", "interrupted", "perceived_event"] as const)(
    "resets %s once per committed source without changing another character",
    (reason) => {
      const base = kitchenState();
      const source = event(base, 1, reason === "addressed"
        ? "utterance"
        : reason === "interrupted"
          ? "action_interrupted"
          : "environment_event");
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
            chr_xiaoqing: { count: 2, deadlineUsed: true, lastResetEventSeq: 0 },
            chr_azhe: { count: 2, deadlineUsed: true, lastResetEventSeq: 0 },
          },
        },
      };
      const resetRuntime = runtimeWithPlanCompleteReset(capped, pending);
      expect(resetRuntime.planCompleteChains?.["chr_xiaoqing"]).toEqual({
        count: 0,
        deadlineUsed: false,
        lastResetEventSeq: 1,
      });
      expect(resetRuntime.planCompleteChains?.["chr_azhe"]).toEqual({
        count: 2,
        deadlineUsed: true,
        lastResetEventSeq: 0,
      });

      const afterOneDecision: EngineState = {
        ...capped,
        runtime: {
          ...resetRuntime,
          planCompleteChains: {
            ...resetRuntime.planCompleteChains,
            chr_xiaoqing: { count: 1, deadlineUsed: false, lastResetEventSeq: 1 },
          },
        },
      };
      expect(runtimeWithPlanCompleteReset(afterOneDecision, pending).planCompleteChains?.["chr_xiaoqing"]?.count)
        .toBe(1);
    },
  );

  it("resets a thread beat once for its new external cause", () => {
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
      runtime: {
        ...base.runtime,
        planCompleteChains: {
          chr_xiaoqing: { count: 2, deadlineUsed: true, lastResetEventSeq: 0 },
        },
      },
    };
    const resetRuntime = runtimeWithPlanCompleteReset(capped, pending);
    expect(resetRuntime.planCompleteChains?.["chr_xiaoqing"]).toEqual({
      count: 0,
      deadlineUsed: false,
      lastResetEventSeq: 1,
    });

    const counted: EngineState = {
      ...capped,
      runtime: {
        ...resetRuntime,
        planCompleteChains: {
          chr_xiaoqing: { count: 1, deadlineUsed: false, lastResetEventSeq: 1 },
        },
      },
    };
    expect(runtimeWithPlanCompleteReset(counted, pending).planCompleteChains?.["chr_xiaoqing"]?.count)
      .toBe(1);
  });
});

describe("reply deadlines in a plan_complete chain", () => {
  it("uses one remaining slot once, then speaking and leaving an intent cannot restart the chain", () => {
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
  });
});
