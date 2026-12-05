import { describe, expect, it } from "vitest";

import type {
  ActionProposal,
  DecisionContext,
  ErrorCode,
  ModelOutput,
  PendingDecision,
} from "@cog/contracts";
import {
  SeededRng,
  advance,
  apply,
  applyFallback,
  createBuiltInSample,
  issueDecision,
  type EngineState,
} from "@cog/engine";

import { MockProvider } from "./mock-provider.js";
import { whitelistModelOutput, type RepairInstruction } from "./provider.js";

interface Rejection {
  readonly actorId: string;
  readonly decisionId: string;
  readonly code: ErrorCode;
  readonly actionType?: ModelOutput["action_type"];
  readonly targetId?: string;
  readonly violationCodes?: readonly string[];
}

interface OpenDecision {
  readonly context: DecisionContext;
  readonly pending: PendingDecision;
  readonly firstOutput: ModelOutput;
}

function withoutActorDecisions(state: EngineState, actorId: string): EngineState {
  return {
    ...state,
    runtime: {
      ...state.runtime,
      decisions: Object.fromEntries(Object.entries(state.runtime.decisions)
        .filter(([, decision]) => decision.actorId !== actorId)),
    },
  };
}

function openDecision(
  state: EngineState,
  pending: PendingDecision,
  sequence: number,
): { readonly state: EngineState; readonly context: DecisionContext } {
  const issued = issueDecision(withoutActorDecisions(state, pending.actor_id), {
    actorId: pending.actor_id,
    decisionId: `dec_maplive${String(sequence).padStart(6, "0")}`,
    turnId: sequence,
    leaseExpiresAt: "2030-01-01T00:00:00.000Z",
    trigger: pending,
    maxModelCalls: 3,
  });
  return { state: issued.newState, context: issued.context };
}

function proposal(
  context: DecisionContext,
  output: ModelOutput,
  attempt: number,
): ActionProposal {
  return {
    schema_version: "cog.v1",
    run_id: context.run_id,
    decision_id: context.decision_id,
    proposal_id: `prp_${context.decision_id.slice(4)}${String(attempt).padStart(2, "0")}`,
    base_state_version: context.base_state_version,
    context_digest: context.context_digest,
    attempt,
    output,
    client_meta: {
      provider: "mock",
      model: "mock-deterministic-1",
      latency_ms: 1,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  };
}

async function resolveDecision(
  initialState: EngineState,
  opened: OpenDecision,
  provider: MockProvider,
  rejections: Rejection[],
  nextSequence: () => number,
): Promise<EngineState> {
  let state = initialState;
  let context = opened.context;
  let output = opened.firstOutput;
  let repair: RepairInstruction | undefined;

  for (let attempt = 1; attempt <= context.max_model_calls; attempt += 1) {
    const result = apply(
      state,
      proposal(context, output, attempt),
      new SeededRng(state.world.rng_state),
    );
    if (result.ok) return result.newState;

    rejections.push({
      actorId: context.actor_id,
      decisionId: context.decision_id,
      code: result.error.code,
      actionType: output.action_type,
      targetId: output.target_id,
      violationCodes: result.error.violations.map((violation) => violation.code),
    });
    if (result.error.code === "STALE_CONTEXT") {
      const refreshed = openDecision(state, opened.pending, nextSequence());
      state = refreshed.state;
      context = refreshed.context;
      repair = { kind: "stale", details: ["情境已改變，請依新情境重新決定。"] };
    } else {
      repair = {
        kind: "rules",
        details: result.error.violations.map((violation) => violation.detail),
      };
    }

    const repaired = await provider.request(context, repair);
    if (repaired.kind !== "success") throw new Error(`mock repair failed: ${repaired.kind}`);
    const repairedOutput = whitelistModelOutput(repaired.output);
    if (repairedOutput === null) throw new Error("mock repair returned invalid output");
    output = repairedOutput;
  }

  const fallback = applyFallback(
    state,
    context.decision_id,
    `prp_mapfall${context.decision_id.slice(-6)}`,
    context.context_digest,
  );
  if (!fallback.ok) {
    rejections.push({
      actorId: context.actor_id,
      decisionId: context.decision_id,
      code: fallback.error.code,
    });
    const actor = state.world.characters.find((entry) => entry.character_id === context.actor_id);
    throw new Error(`fallback failed: ${JSON.stringify({
      code: fallback.error.code,
      violations: fallback.error.violations,
      actor: actor === undefined ? null : {
        position: actor.position,
        locationId: actor.location_id,
        currentAction: actor.current_action,
      },
      rejectionHistory: rejections.filter((entry) => entry.actorId === context.actor_id).slice(-5),
    })}`);
  }
  return fallback.newState;
}

describe("apt4.0 mock provider liveness", () => {
  it("advances a fixed-seed run without repeated NO_PATH or ILLEGAL_ACTION decisions", async () => {
    const provider = new MockProvider("normal");
    const rejections: Rejection[] = [];
    let state = createBuiltInSample("5f2c9a7e13b40d68");
    const initialTick = state.world.sim_tick;
    let sequence = 0;
    const nextSequence = (): number => {
      sequence += 1;
      return sequence;
    };

    while (state.world.sim_tick < initialTick + 600) {
      state = advance(state, 1, new SeededRng(state.world.rng_state)).newState;
      const pending = state.pendingDecisions
        .filter((entry) => entry.not_before_tick <= state.world.sim_tick)
        .filter((entry) => state.world.characters.find((character) =>
          character.character_id === entry.actor_id)?.current_action?.interruptible !== false)
        .filter((entry, index, entries) =>
          entries.findIndex((candidate) => candidate.actor_id === entry.actor_id) === index);
      const opened: OpenDecision[] = [];
      for (const next of pending) {
        const issued = openDecision(state, next, nextSequence());
        state = issued.state;
        const result = await provider.request(issued.context);
        if (result.kind !== "success") throw new Error(`mock request failed: ${result.kind}`);
        const output = whitelistModelOutput(result.output);
        if (output === null) throw new Error("mock request returned invalid output");
        opened.push({ context: issued.context, pending: next, firstOutput: output });
      }
      for (const decision of opened) {
        state = await resolveDecision(state, decision, provider, rejections, nextSequence);
      }
    }

    const repeatedRuleFailures = rejections.filter((rejection, index, entries) =>
      (rejection.code === "NO_PATH" || rejection.code === "ILLEGAL_ACTION") &&
      entries.some((candidate, candidateIndex) =>
        candidateIndex < index &&
        candidate.decisionId === rejection.decisionId &&
        candidate.code === rejection.code));

    expect(state.world.sim_tick - initialTick).toBe(600);
    expect(state.events.length).toBeGreaterThan(100);
    expect(state.events.some((event) => event.type === "utterance")).toBe(true);
    expect(state.events.some((event) =>
      event.type === "action_started" && event.payload["action_type"] === "move_to"),
    ).toBe(true);
    expect(state.events.filter((event) =>
      event.type === "action_interrupted" && event.payload["reason"] === "NO_PATH"),
    ).toEqual([]);
    expect(repeatedRuleFailures).toEqual([]);
  });
});
