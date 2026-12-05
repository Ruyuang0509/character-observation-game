import { describe, expect, it } from "vitest";

import type { CommittedEvent, SaveSnapshot, WorldState } from "@cog/contracts";
import { createBuiltInSample, stateHash } from "@cog/engine";

import {
  ReplayUnavailableError,
  prepareReplay,
  reconstructReplayInitialState,
} from "./replay.js";

function event(
  seq: number,
  type: CommittedEvent["type"],
  payload: Record<string, unknown>,
  stateVersion = 0,
): CommittedEvent {
  return {
    event_id: `evt_${String(seq).padStart(6, "0")}`,
    run_id: "run_01replaytest",
    seq,
    state_version: stateVersion,
    tick: 1080 + seq,
    type,
    actor_id: "chr_xiaoqing",
    payload,
    source: "rule",
    decision_id: null,
    proposal_id: null,
    cause_event_ids: [],
    perceived_by: ["chr_xiaoqing"],
    log_text: `事件 ${seq}`,
  };
}

function snapshot(
  events: CommittedEvent[],
  state: WorldState,
  options: {
    readonly worldConfig?: SaveSnapshot["world_config"];
    readonly profiles?: SaveSnapshot["profiles"];
  } = {},
): SaveSnapshot {
  const sample = createBuiltInSample();
  return {
    schema_version: "cog.v1",
    save_id: "sav_01replaytest",
    run_id: state.run_id,
    created_at: "2030-01-01T00:00:00.000Z",
    label: "回放測試",
    versions: {
      engine_version: "0.1.0",
      ruleset_version: "rs_core.1",
      content_version: sample.worldConfig.content_version,
      prompt_template_version: "pt_char_action.1",
      log_template_version: "lt_zh_tw.1",
    },
    seed: "5f2c9a7e13b40d68",
    world_config: options.worldConfig ?? sample.worldConfig,
    profiles: options.profiles ?? sample.profiles as SaveSnapshot["profiles"],
    state,
    memories: [],
    events,
    event_chain_head: "sha256:" + "0".repeat(64),
  };
}

describe("prepareReplay", () => {
  it("不依賴計時器就播放所有事件類型、保留台詞與路徑並驗證雜湊", () => {
    const initialState = createBuiltInSample().world;
    const finalWithoutHash = {
      ...initialState,
      state_version: 1,
      sim_tick: initialState.sim_tick + 1,
    };
    const finalState = { ...finalWithoutHash, state_hash: stateHash(finalWithoutHash) };
    const events = [
      event(1, "environment_event", { weather: "rain" }),
      event(2, "utterance", { text: "逐字保留的台詞" }),
      event(3, "action_started", {
        path: [{ x: 12, y: 2 }, { x: 5, y: 6 }, { x: 7, y: 8 }],
        end_tick: 1085,
      }, 1),
      event(4, "decision_fallback", {}, 1),
    ];
    const result = prepareReplay(
      snapshot(events, finalState),
      { chr_xiaoqing: { x: 12, y: 2 } },
      new Map([
        [initialState.state_version, initialState],
        [finalState.state_version, finalState],
      ]),
    );

    expect(result.matches).toBe(true);
    expect(result.displayed.map((entry) => entry.type)).toEqual(events.map((entry) => entry.type));
    expect(result.displayed[1]?.payload["text"]).toBe("逐字保留的台詞");
    expect(result.renderedPositions["chr_xiaoqing"]).toEqual({ x: 5, y: 6 });
    expect(result.comparisons).toEqual([
      {
        stateVersion: initialState.state_version,
        expected: initialState.state_hash,
        actual: initialState.state_hash,
        matches: true,
      },
      {
        stateVersion: finalState.state_version,
        expected: finalState.state_hash,
        actual: finalState.state_hash,
        matches: true,
      },
    ]);
  });

  it("事件序號有缺口時不會宣告回放成功", () => {
    const state = createBuiltInSample().world;
    const result = prepareReplay(
      snapshot([event(2, "environment_event", {})], state),
      {},
      new Map([[state.state_version, state]]),
    );
    expect(result.matches).toBe(false);
    expect(result.displayed).toEqual([]);
  });

  it("從不同 world id 的 apt4.0 存檔資料重建真正初態，不把 final state 當事件零", () => {
    const sample = createBuiltInSample("custom-world-replay");
    const worldConfig = structuredClone(sample.worldConfig);
    worldConfig.world_id = "wld_custom_apartment";
    const finalState = structuredClone(sample.world);
    finalState.sim_tick = 1440;

    const initial = reconstructReplayInitialState(snapshot([], finalState, { worldConfig }));

    expect(initial).not.toBe(finalState);
    expect(initial.sim_tick).toBe(worldConfig.time.start_tick);
    expect(initial.characters.map((character) => character.position)).toEqual([
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 3, y: 0 },
    ]);
    expect(initial.characters.map((character) => character.position))
      .not.toEqual(finalState.characters.map((character) => character.position));
    expect(initial.items.every((item) =>
      item.holder.kind === "location" &&
      item.holder.id === worldConfig.scene.locations[0]?.location_id)).toBe(true);
    expect(initial.environment.weather).toBe("clear");
  });

  it("從不同角色名冊重建一般開局，並明確拒絕不支援的引擎版本", () => {
    const sample = createBuiltInSample("custom-roster-replay");
    const profiles = [structuredClone(sample.profiles[0]!)] as SaveSnapshot["profiles"];
    const finalState = structuredClone(sample.world);
    finalState.characters = [structuredClone(finalState.characters[0]!)] as WorldState["characters"];

    const save = snapshot([], finalState, { profiles });
    const initial = reconstructReplayInitialState(save);
    expect(initial.characters).toHaveLength(1);
    expect(initial.characters[0]?.position).toEqual({ x: 0, y: 0 });
    expect(initial.characters[0]?.position).not.toEqual(finalState.characters[0]?.position);

    save.versions.engine_version = "9.0.0";
    expect(() => reconstructReplayInitialState(save))
      .toThrow(new ReplayUnavailableError(
        "存檔使用引擎版本 9.0.0，目前只支援 0.1.0。",
      ));
  });
});
