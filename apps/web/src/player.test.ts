import { describe, expect, it } from "vitest";

import type { CommittedEvent } from "@cog/contracts";

import { pathIndexAtTick, PrefixPlayer } from "./player.js";

function event(
  seq: number,
  options: {
    readonly tick?: number;
    readonly endTick?: number;
    readonly path?: Array<{ x: number; y: number }>;
  } = {},
): CommittedEvent {
  const tick = options.tick ?? seq;
  return {
    event_id: `evt_${String(seq).padStart(6, "0")}`,
    run_id: "run_01playerprefix",
    seq,
    state_version: seq,
    tick,
    type: "action_started",
    actor_id: "chr_xiaoqing",
    payload: {
      action_type: "move_to",
      target_id: "loc_living",
      end_tick: options.endTick ?? tick + 1,
      path: options.path ?? [],
      reserved_object_ids: [],
    },
    source: "rule",
    decision_id: null,
    proposal_id: null,
    cause_event_ids: [],
    perceived_by: ["chr_xiaoqing"],
    log_text: `事件 ${seq}`,
  };
}

describe("PrefixPlayer", () => {
  it("只播放從 seq 1 起連續的 committed-event 前綴", () => {
    const player = new PrefixPlayer();
    player.enqueue([event(2)]);
    expect(player.playAvailable()).toEqual([]);
    expect(player.snapshot().displayed).toEqual([]);
    player.enqueue([event(1)]);
    expect(player.playAvailable().map((entry) => entry.seq)).toEqual([1, 2]);
  });

  it("依顯示 tick 取路徑中的精確格子，暫停會凍結 tick 與顯示前綴", () => {
    const player = new PrefixPlayer({ chr_xiaoqing: { x: 0, y: 0 } });
    player.enqueue([
      event(1, {
        tick: 10,
        endTick: 14,
        path: [
          { x: 0, y: 0 },
          { x: 1, y: 0 },
          { x: 2, y: 0 },
          { x: 3, y: 0 },
          { x: 4, y: 0 },
        ],
      }),
      event(2, { tick: 12 }),
      event(3, { tick: 14 }),
    ]);
    expect(pathIndexAtTick(5, 10, 14, 12)).toBe(2);
    player.playNext();
    player.playNext();
    expect(player.snapshot()).toMatchObject({
      displayTick: 12,
      renderedPositions: { chr_xiaoqing: { x: 2, y: 0 } },
    });

    player.pause();
    expect(player.playNext()).toBeNull();
    expect(player.snapshot()).toMatchObject({
      displayTick: 12,
      displayed: [{ seq: 1 }, { seq: 2 }],
      renderedPositions: { chr_xiaoqing: { x: 2, y: 0 } },
    });

    player.resume();
    player.playNext();
    expect(player.snapshot()).toMatchObject({
      displayTick: 14,
      displayed: [{ seq: 1 }, { seq: 2 }, { seq: 3 }],
      renderedPositions: { chr_xiaoqing: { x: 4, y: 0 } },
    });
  });
});
