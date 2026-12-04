import { describe, expect, it } from "vitest";

import { SeededRng, advance, apply, type EngineState } from "../src/index.js";
import { REPLY_WAIT_TICKS } from "../src/mutations.js";
import { character, issue, kitchenState, outputFor, proposal } from "./helpers.js";

// Spec 5.2: after a line the speaker waits for the answer instead of being
// re-triggered at once and racing the addressee for the next line.

function speak(state: EngineState, actorId: string, targetId: string, intent: string): EngineState {
  const decision = issue(state, actorId);
  const result = apply(
    decision.state,
    proposal(decision.context, outputFor("talk_to", { target_id: targetId, utterance: "布丁是誰吃的？", intent })),
    new SeededRng("speak-" + actorId),
  );
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("talk_to was rejected");
  return result.newState;
}

const pendingFor = (state: EngineState, actorId: string) =>
  state.pendingDecisions.filter((entry) => entry.actor_id === actorId).map((entry) => entry.reason);

describe("speaker waits for a reply", () => {
  it("does not re-trigger the speaker or start a routine right after the line", () => {
    const spoken = speak(kitchenState(), "chr_azhe", "chr_xiaoqing", "等小晴回答");
    const after = advance(spoken, 2, new SeededRng("wait-1")).newState;

    expect(pendingFor(after, "chr_xiaoqing")).toContain("addressed");
    expect(pendingFor(after, "chr_azhe")).toEqual([]);
    expect(character(after, "chr_azhe").current_action).toBeNull();
    expect(after.runtime.awaitingReply?.["chr_azhe"]).toBeDefined();
  });

  it("ends the wait when the addressee answers", () => {
    const spoken = advance(speak(kitchenState(), "chr_azhe", "chr_xiaoqing", "等小晴回答"), 2, new SeededRng("wait-2")).newState;
    const answered = speak(spoken, "chr_xiaoqing", "chr_azhe", "");

    expect(answered.runtime.awaitingReply?.["chr_azhe"]).toBeUndefined();
    expect(pendingFor(answered, "chr_azhe")).toContain("addressed");
    expect(answered.runtime.awaitingReply?.["chr_xiaoqing"]).toBeUndefined();
  });

  it("lets the speaker decide again once nobody answers in time", () => {
    const spoken = advance(speak(kitchenState(), "chr_azhe", "chr_xiaoqing", "等小晴回答"), 1, new SeededRng("wait-3")).newState;
    const before = advance(spoken, REPLY_WAIT_TICKS - 2, new SeededRng("wait-4")).newState;
    expect(pendingFor(before, "chr_azhe")).toEqual([]);

    const later = advance(before, 3, new SeededRng("wait-5")).newState;
    expect(pendingFor(later, "chr_azhe")).toContain("plan_complete");
    expect(later.runtime.awaitingReply?.["chr_azhe"]).toBeUndefined();
    expect(character(later, "chr_azhe").short_term_intent).toBeNull();
  });

  it("is deterministic: the same inputs give the same state hash", () => {
    const run = () => advance(speak(kitchenState(), "chr_azhe", "chr_xiaoqing", "等小晴回答"), 12, new SeededRng("det")).newState;
    expect(run().world.state_hash).toBe(run().world.state_hash);
  });
});
