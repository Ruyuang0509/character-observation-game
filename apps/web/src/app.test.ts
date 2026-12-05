import { describe, expect, it } from "vitest";

import type { CommittedEvent } from "@cog/contracts";

import { formatCommittedEventText } from "./scene-art.js";

function event(
  seq: number,
  type: CommittedEvent["type"],
  payload: Record<string, unknown>,
  logText: string,
  actorId: string | null = "chr_xiaoqing",
  causeEventIds: CommittedEvent["cause_event_ids"] = [],
): CommittedEvent {
  return {
    event_id: "evt_app_" + String(seq).padStart(6, "0"),
    run_id: "run_app_test",
    seq,
    state_version: seq,
    tick: 1080 + seq,
    type,
    actor_id: actorId,
    payload,
    source: "rule",
    decision_id: null,
    proposal_id: null,
    cause_event_ids: causeEventIds,
    perceived_by: [],
    log_text: logText,
  };
}

describe("event log display text", () => {
  it.each([
    "move_to",
    "talk_to",
    "interact_with",
    "use_item",
    "wait",
  ])("keeps the engine-authored %s action text verbatim", (actionId) => {
    const logText = ` 小晴開始${actionId}。\n`;
    const started = event(
      1,
      "action_started",
      { action_type: actionId },
      logText,
    );
    expect(formatCommittedEventText(started)).toBe(logText);
  });

  it("does not replace an object interaction with its affordance label", () => {
    const logText = "小晴開始interact_with。";
    const started = event(
      1,
      "action_started",
      { action_type: "interact_with", affordance_id: "aff_work_xiaoqing" },
      logText,
    );
    expect(formatCommittedEventText(started)).toBe(logText);
  });

  it("preserves whitespace-only movement text instead of deriving a fallback", () => {
    const started = event(
      1,
      "action_started",
      { action_type: "move_to" },
      "阿哲開始move_to。",
      "chr_azhe",
    );
    const timing = event(
      2,
      "environment_event",
      { kind: "movement_timing" },
      "  ",
      "chr_azhe",
      [started.event_id],
    );
    expect(formatCommittedEventText(timing)).toBe("  ");
  });

  it("preserves empty committed-event text without a web-side fallback", () => {
    const emptyEvents = [
      event(1, "environment_event", { kind: "weather" }, "", null),
      event(2, "action_completed", { action_type: "wait" }, ""),
      event(3, "utterance", { text: "晚上好" }, ""),
    ];
    expect(emptyEvents.map(formatCommittedEventText)).toEqual(["", "", ""]);
  });
});
