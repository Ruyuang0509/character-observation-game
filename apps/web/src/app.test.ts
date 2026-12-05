import { describe, expect, it } from "vitest";

import type { CharacterProfile, CommittedEvent } from "@cog/contracts";
import { BUILT_IN_PROFILES, BUILT_IN_WORLD_CONFIG } from "@cog/engine";

import { formatCommittedEventText } from "./scene-art.js";

const PROFILES = BUILT_IN_PROFILES as readonly CharacterProfile[];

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

function format(target: CommittedEvent, prefix: readonly CommittedEvent[] = [target]): string {
  const byId = new Map(prefix.map((entry) => [entry.event_id, entry]));
  return formatCommittedEventText(target, byId, PROFILES, BUILT_IN_WORLD_CONFIG);
}

describe("event log display text", () => {
  it.each([
    ["move_to", "移動"],
    ["talk_to", "交談"],
    ["use_item", "使用物品"],
    ["wait", "等待"],
  ])("maps the raw %s action id to %s", (actionId, label) => {
    const started = event(
      1,
      "action_started",
      { action_type: actionId },
      `小晴開始${actionId}。`,
    );
    expect(format(started)).toContain(label);
    expect(format(started)).not.toContain(actionId);
  });

  it("uses the authored affordance label for an object interaction", () => {
    const started = event(
      1,
      "action_started",
      { action_type: "interact_with", affordance_id: "aff_work_xiaoqing" },
      "小晴開始interact_with。",
    );
    expect(format(started)).toBe("小晴開始畫稿。");
  });

  it("turns an empty movement event into readable text from its action start", () => {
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
    expect(format(timing, [started, timing])).toBe("阿哲開始移動，移動路線已安排。");
  });

  it("never leaves a committed event line empty when stored text is missing", () => {
    const emptyEvents = [
      event(1, "environment_event", { kind: "weather" }, "", null),
      event(2, "action_completed", { action_type: "wait" }, ""),
      event(3, "utterance", { text: "晚上好" }, ""),
    ];
    const byId = new Map(emptyEvents.map((entry) => [entry.event_id, entry]));
    const labels = emptyEvents.map((entry) =>
      formatCommittedEventText(entry, byId, PROFILES, BUILT_IN_WORLD_CONFIG));
    expect(labels.every((label) => label.trim().length > 0)).toBe(true);
    expect(labels.join(" ")).not.toMatch(/move_to|talk_to|interact_with|use_item|wait/u);
  });
});
