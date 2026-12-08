import { describe, expect, it } from "vitest";

import type { CommittedEvent } from "@cog/contracts";

import {
  AMBIENT_LINE_VISIBLE_MS,
  AmbientLinePrefixTracker,
  SceneAmbientLineTimeline,
  sceneAmbientLinesForPrefix,
} from "./ambient-lines.js";

function event(
  seq: number,
  tick: number,
  actorId: string | null,
  text?: string,
): CommittedEvent {
  return {
    event_id: `evt_ambient_${String(seq).padStart(6, "0")}`,
    run_id: "run_ambient_test",
    seq,
    state_version: seq,
    tick,
    type: "action_started",
    actor_id: actorId,
    payload: text === undefined ? {} : {
      ambient_line: { line_id: `rl_test_${seq}`, slot: "alone", text },
    },
    source: "rule",
    decision_id: null,
    proposal_id: null,
    cause_event_ids: [],
    perceived_by: [],
    log_text: "測試事件。",
  } as CommittedEvent;
}

describe("map ambient-line selection", () => {
  it("does not restart an expired line when seeking backward over an unrelated event", () => {
    const ambient = event(1, 10, "chr_xiaoqing", "整理衣袖");
    const unrelated = event(2, 11, "chr_azhe");
    const timeline = new SceneAmbientLineTimeline();

    expect(timeline.update([ambient], 1_000)).toBe(true);
    expect(timeline.expire(1_000 + AMBIENT_LINE_VISIBLE_MS)).toBe(true);
    expect(timeline.lines).toEqual([]);

    expect(timeline.update([ambient], 6_000)).toBe(false);
    expect(timeline.lines).toEqual([]);

    const tracker = new AmbientLinePrefixTracker();
    const beforeSeek = tracker.update([ambient, unrelated], 11);
    const afterSeek = tracker.update([ambient], 10);
    expect(afterSeek).toBe(beforeSeek);
  });

  it("processes appended non-ambient events without changing the ambient prefix", () => {
    const tracker = new AmbientLinePrefixTracker();
    const existing = Array.from({ length: 2_000 }, (_, index) => (
      event(index + 1, index + 1, "chr_xiaoqing")
    ));
    const emptyPrefix = tracker.update(existing, existing.length);
    let indexedReads = 0;
    const appended = [...existing, event(2_001, 2_001, "chr_azhe")];
    const observed = new Proxy(appended, {
      get(target, property, receiver) {
        if (typeof property === "string" && /^\d+$/u.test(property)) indexedReads += 1;
        return Reflect.get(target, property, receiver);
      },
    });

    const nextPrefix = tracker.update(observed, appended.length);
    expect(nextPrefix).toBe(emptyPrefix);
    expect(indexedReads).toBeLessThan(10);
  });

  it("resets reused event IDs across run histories and only preserves exact event identities", () => {
    const original = event(1, 10, "chr_xiaoqing", "舊歷史的反應");
    const replacement = {
      ...original,
      run_id: "run_replacement_history",
      payload: {
        ambient_line: { line_id: "rl_replacement", slot: "alone", text: "新歷史的反應" },
      },
    } as CommittedEvent;
    const replacementWithoutAmbient = {
      ...replacement,
      payload: {},
    } as CommittedEvent;
    const tracker = new AmbientLinePrefixTracker();

    expect(tracker.update([original], 10)).toEqual([original]);
    expect(tracker.update([replacementWithoutAmbient], 10)).toEqual([]);

    const timeline = new SceneAmbientLineTimeline();
    expect(timeline.update([original], 1_000)).toBe(true);
    expect(timeline.lines[0]?.shownAtMs).toBe(1_000);
    expect(timeline.update([replacement], 2_000)).toBe(true);
    expect(timeline.lines).toEqual([{
      eventId: replacement.event_id,
      actorId: "chr_xiaoqing",
      text: "新歷史的反應",
      shownAtMs: 2_000,
    }]);

    const changedSequence = { ...replacement, seq: replacement.seq + 1 } as CommittedEvent;
    expect(timeline.update([changedSequence], 3_000)).toBe(true);
    expect(timeline.lines[0]?.shownAtMs).toBe(3_000);
  });

  it("restores a long ambient history with linear buffer work", () => {
    const history = Array.from({ length: 2_000 }, (_, index) => (
      event(index + 1, index + 1, "chr_xiaoqing", "反應 " + String(index + 1))
    ));
    const tracker = new AmbientLinePrefixTracker();
    const iteratorDescriptor = Object.getOwnPropertyDescriptor(
      Array.prototype,
      Symbol.iterator,
    );
    if (iteratorDescriptor === undefined) throw new Error("Array iterator descriptor missing");
    const originalIterator = Array.prototype[Symbol.iterator];
    let iteratedEntries = 0;

    Object.defineProperty(Array.prototype, Symbol.iterator, {
      ...iteratorDescriptor,
      value: function trackedArrayIterator(this: unknown[]) {
        const iterator = originalIterator.call(this);
        return (function* countEntries() {
          for (const value of iterator) {
            iteratedEntries += 1;
            yield value;
          }
        })();
      },
    });
    try {
      expect(tracker.update(history, history.length)).toHaveLength(history.length);
    } finally {
      Object.defineProperty(Array.prototype, Symbol.iterator, iteratorDescriptor);
    }

    expect(iteratedEntries).toBeLessThan(history.length * 2);
  });

  it("uses only the displayed prefix and keeps the newest line per character", () => {
    const earlier = event(1, 10, "chr_xiaoqing", "整理衣袖");
    const otherCharacter = event(2, 12, "chr_azhe", "扶正椅背");
    const latest = event(3, 15, "chr_xiaoqing", "望向窗外");
    const beyondPrefix = event(4, 20, "chr_xiaoqing", "未播放的反應");
    const shownAt = new Map([
      [earlier.event_id, 1_000],
      [otherCharacter.event_id, 1_500],
      [latest.event_id, 2_000],
      [beyondPrefix.event_id, 2_500],
    ]);

    expect(sceneAmbientLinesForPrefix(
      [earlier, otherCharacter, latest, beyondPrefix],
      15,
      shownAt,
      3_000,
    )).toEqual([
      {
        eventId: otherCharacter.event_id,
        actorId: "chr_azhe",
        text: "扶正椅背",
        shownAtMs: 1_500,
      },
      {
        eventId: latest.event_id,
        actorId: "chr_xiaoqing",
        text: "望向窗外",
        shownAtMs: 2_000,
      },
    ]);
  });

  it("expires by real milliseconds and never brings an older line back", () => {
    const earlier = event(1, 10, "chr_xiaoqing", "第一個反應");
    const latest = event(2, 11, "chr_xiaoqing", "第二個反應");
    const shownAt = new Map([
      [earlier.event_id, 1_000],
      [latest.event_id, 2_000],
    ]);

    expect(sceneAmbientLinesForPrefix(
      [earlier, latest],
      11,
      shownAt,
      2_000 + AMBIENT_LINE_VISIBLE_MS - 1,
    ).map(({ eventId }) => eventId)).toEqual([latest.event_id]);
    expect(sceneAmbientLinesForPrefix(
      [earlier, latest],
      11,
      shownAt,
      2_000 + AMBIENT_LINE_VISIBLE_MS,
    )).toEqual([]);
  });

  it("ignores malformed lines and action events without ambient text", () => {
    const missing = event(1, 10, "chr_xiaoqing");
    const noActor = event(2, 11, null, "沒有角色");
    const malformed = {
      ...event(3, 12, "chr_xiaoqing", "會被改掉"),
      payload: { ambient_line: { text: 42 } },
    } as unknown as CommittedEvent;
    const shownAt = new Map([
      [missing.event_id, 1_000],
      [noActor.event_id, 1_000],
      [malformed.event_id, 1_000],
    ]);

    expect(sceneAmbientLinesForPrefix(
      [missing, noActor, malformed],
      12,
      shownAt,
      1_001,
    )).toEqual([]);
  });
});
