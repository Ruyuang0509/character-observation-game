import { describe, expect, it } from "vitest";

import {
  MAX_LINES_SINCE_SNAPSHOT,
  SeededRng,
  advance,
  apply,
  isDecisionStale,
  type DecisionContext,
  type EngineState,
} from "../src/index.js";
import { validateProposal } from "../src/validation.js";
import { character, issue, kitchenState, outputFor, proposal } from "./helpers.js";

// Spec 5.8 (decided 2026-12-05): a new line in a conversation does not void
// what the others are thinking of saying. Lines commit in arrival order; a
// talk proposal is stale only after more than MAX_LINES_SINCE_SNAPSHOT lines.

let seq = 0;

function say(state: EngineState, actorId: string, text: string): EngineState {
  seq += 1;
  const decision = issue(state, actorId);
  const result = apply(
    decision.state,
    proposal(decision.context, outputFor("talk_to", { target_id: "room", utterance: text })),
    new SeededRng("say-" + String(seq)),
  );
  if (!result.ok) throw new Error("line rejected: " + JSON.stringify(result.error));
  return advance(result.newState, 2, new SeededRng("after-" + String(seq))).newState;
}

/** All three in one conversation, and 文文 holding an open decision from that moment. */
function wenwenThinking(): { state: EngineState; context: DecisionContext } {
  const opened = say(kitchenState(), "chr_azhe", "布丁是誰吃的？");
  return issue(opened, "chr_wenwen");
}

function interject(state: EngineState, context: DecisionContext, actionType: "talk_to" | "move_to" = "talk_to") {
  const output = actionType === "talk_to"
    ? outputFor("talk_to", { target_id: "room", utterance: "等一下，我有話要說。" })
    : outputFor("move_to", { target_id: "loc_living" });
  return apply(state, proposal(context, output), new SeededRng("interject"));
}

describe("interjections in a three-person conversation", () => {
  it("does not bump the other participants' versions on every line", () => {
    const opened = say(kitchenState(), "chr_azhe", "布丁是誰吃的？");
    const before = character(opened, "chr_wenwen").entity_version;
    const later = say(say(opened, "chr_xiaoqing", "不是我。"), "chr_azhe", "那是誰？");
    expect(character(later, "chr_wenwen").entity_version).toBe(before);
    expect(character(later, "chr_wenwen").conversation_id).toBe(character(opened, "chr_wenwen").conversation_id);
  });

  it("commits a line thought up while two others kept talking", () => {
    const thinking = wenwenThinking();
    const talked = say(say(thinking.state, "chr_xiaoqing", "不是我。"), "chr_azhe", "那是誰？");

    const result = interject(talked, thinking.context);
    expect(result.ok).toBe(true);
  });

  it("allows exactly MAX_LINES_SINCE_SNAPSHOT lines in between, and rejects one more", () => {
    const thinking = wenwenThinking();
    const speakers = ["chr_xiaoqing", "chr_azhe", "chr_xiaoqing", "chr_azhe"];
    let state = thinking.state;
    for (const speaker of speakers.slice(0, MAX_LINES_SINCE_SNAPSHOT)) state = say(state, speaker, "……");
    expect(interject(state, thinking.context).ok).toBe(true);

    state = say(state, speakers[MAX_LINES_SINCE_SNAPSHOT] ?? "chr_azhe", "……");
    const late = interject(state, thinking.context);
    expect(late.ok).toBe(false);
    if (!late.ok) expect(late.error.code).toBe("STALE_CONTEXT");
  });

  it("applies the line limit to talk_to only", () => {
    const thinking = wenwenThinking();
    let state = thinking.state;
    for (let index = 0; index <= MAX_LINES_SINCE_SNAPSHOT; index += 1) {
      state = say(state, index % 2 === 0 ? "chr_xiaoqing" : "chr_azhe", "……");
    }
    expect(interject(state, thinking.context, "move_to").ok).toBe(true);
  });

  it("gives the engine and the lease-reuse check the same verdict", () => {
    const thinking = wenwenThinking();
    const record = thinking.state.runtime.decisions[thinking.context.decision_id];
    expect(record?.conversationSnapshot).toBeDefined();
    let state = thinking.state;
    for (let index = 0; index <= MAX_LINES_SINCE_SNAPSHOT; index += 1) {
      const next = say(state, index % 2 === 0 ? "chr_xiaoqing" : "chr_azhe", "……");
      const reuseStale = isDecisionStale(next, record!);
      const engine = validateProposal(next, proposal(thinking.context,
        outputFor("talk_to", { target_id: "room", utterance: "我說。" })));
      expect(reuseStale).toBe(!engine.ok && engine.error.code === "STALE_CONTEXT");
      state = next;
    }
  });

  it("still voids a decision when the actor joins a different conversation", () => {
    const decision = issue(kitchenState(), "chr_wenwen");
    const addressed = say(decision.state, "chr_azhe", "文文，妳有看到布丁嗎？");
    expect(isDecisionStale(addressed, addressed.runtime.decisions[decision.context.decision_id]!)).toBe(true);
  });

  it("tells the model that others may speak meanwhile", () => {
    expect(wenwenThinking().context.output_rules.some((rule) => rule.startsWith("Others may speak while you decide"))).toBe(true);
  });
});
