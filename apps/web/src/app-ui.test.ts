import { describe, expect, it } from "vitest";

import type { CommittedEvent, CurrentAction } from "@cog/contracts";
import { BUILT_IN_WORLD_CONFIG } from "@cog/engine";

import {
  SCENE_UTTERANCE_VISIBLE_TICKS,
  appStatus,
  currentActionActivityLabel,
  isEventLogNearBottom,
  playbackStatusTransition,
  sceneUtterancesForPrefix,
} from "./app-ui.js";

function action(overrides: Partial<CurrentAction> = {}): CurrentAction {
  return {
    action_type: "interact_with",
    target_id: "obj_stove",
    affordance_id: "aff_cook",
    started_tick: 1,
    end_tick: 10,
    interruptible: true,
    started_event_id: "evt_app_ui_action",
    ...overrides,
  } as CurrentAction;
}

function event(
  seq: number,
  tick: number,
  type: CommittedEvent["type"],
  actorId: string | null,
  payload: Record<string, unknown>,
): CommittedEvent {
  return {
    event_id: "evt_app_ui_" + String(seq).padStart(6, "0"),
    run_id: "run_app_ui_test",
    seq,
    state_version: seq,
    tick,
    type,
    actor_id: actorId,
    payload,
    source: "rule",
    decision_id: null,
    proposal_id: null,
    cause_event_ids: [],
    perceived_by: [],
    log_text: "測試事件。",
  } as CommittedEvent;
}

describe("event log following", () => {
  it("keeps following while the reader is near the newest event", () => {
    expect(isEventLogNearBottom({
      scrollHeight: 1_000,
      scrollTop: 752,
      clientHeight: 200,
    })).toBe(true);
  });

  it("stops following after the reader scrolls up", () => {
    expect(isEventLogNearBottom({
      scrollHeight: 1_000,
      scrollTop: 700,
      clientHeight: 200,
    })).toBe(false);
  });
});

describe("character activity labels", () => {
  it.each([
    ["obj_stove", "aff_cook", "煮東西中"],
    ["obj_bed_wenwen", "aff_sleep_wenwen", "睡覺中"],
    ["obj_desk_wenwen", "aff_work_wenwen", "讀論文中"],
    ["obj_tv", "aff_watch_tv", "看電視中"],
  ])("resolves %s/%s from the active world config", (targetId, affordanceId, expected) => {
    expect(currentActionActivityLabel(action({
      target_id: targetId,
      affordance_id: affordanceId,
    }), BUILT_IN_WORLD_CONFIG)).toBe(expected);
  });

  it("falls back to the existing generic action label when content does not resolve", () => {
    expect(currentActionActivityLabel(action({
      target_id: "obj_missing",
      affordance_id: "aff_missing",
    }), BUILT_IN_WORLD_CONFIG)).toBe("使用物件中");
  });
});

describe("map utterance lifetime", () => {
  it("persists after newer non-utterance events and then expires by displayed tick", () => {
    const utterance = event(1, 10, "utterance", "chr_xiaoqing", { text: "你有聽到雨聲嗎？" });
    const movement = event(2, 20, "environment_event", "chr_azhe", { kind: "movement_timing" });

    expect(sceneUtterancesForPrefix([utterance, movement], 20)).toEqual([{
      eventId: utterance.event_id,
      actorId: "chr_xiaoqing",
      text: "你有聽到雨聲嗎？",
    }]);
    expect(sceneUtterancesForPrefix(
      [utterance, movement],
      10 + SCENE_UTTERANCE_VISIBLE_TICKS + 1,
    )).toEqual([]);
  });

  it("rebuilds the latest utterance per speaker from the sought prefix", () => {
    const earlier = event(1, 10, "utterance", "chr_xiaoqing", { text: "第一句" });
    const otherSpeaker = event(2, 12, "utterance", "chr_azhe", { text: "阿哲的話" });
    const later = event(3, 20, "utterance", "chr_xiaoqing", { text: "第二句" });

    expect(sceneUtterancesForPrefix([earlier, otherSpeaker, later], 20)
      .map(({ eventId }) => eventId)).toEqual([otherSpeaker.event_id, later.event_id]);
    expect(sceneUtterancesForPrefix([earlier], 10)
      .map(({ eventId }) => eventId)).toEqual([earlier.event_id]);
  });
});

describe("playback status", () => {
  it("moves through start, pause, and resume", () => {
    const started = playbackStatusTransition(appStatus("範例已載入，可以開始觀察。"), false);
    expect(started.text).toBe("觀察中…");
    const paused = playbackStatusTransition(started, true);
    expect(paused.text).toBe("已暫停。");
    expect(playbackStatusTransition(paused, false).text).toBe("觀察中…");
  });

  it.each(["warning", "error", "stop"] as const)(
    "does not replace an active %s message",
    (tone) => {
      const protectedStatus = appStatus("需要保留的訊息", tone);
      expect(playbackStatusTransition(protectedStatus, false)).toBe(protectedStatus);
      expect(playbackStatusTransition(protectedStatus, true)).toBe(protectedStatus);
    },
  );
});
