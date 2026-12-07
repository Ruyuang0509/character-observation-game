import { describe, expect, it } from "vitest";

import type { CommittedEvent, SaveSnapshot, WorldState } from "@cog/contracts";
import { BUILT_IN_WORLD_CONFIG, createBuiltInSample } from "@cog/engine";

import { PrefixPlayer, projectDisplayState, type DisplayItemState } from "./player.js";
import { prepareReplay } from "./replay.js";
import {
  countCompletedAffordance,
  loadSceneArtForWorld,
  reduceLifeTraces,
  type LifeTraceNotice,
  type SceneArtV1,
} from "./scene-art.js";

const ART = loadSceneArtForWorld(BUILT_IN_WORLD_CONFIG);

function event(
  seq: number,
  type: CommittedEvent["type"],
  payload: Record<string, unknown>,
  options: {
    readonly actorId?: string | null;
    readonly causeEventIds?: readonly string[];
    readonly tick?: number;
  } = {},
): CommittedEvent {
  return {
    event_id: "evt_projection_" + String(seq).padStart(6, "0"),
    run_id: "run_projectiontest",
    seq,
    state_version: 0,
    tick: options.tick ?? 1080 + seq,
    type,
    actor_id: options.actorId === undefined ? "chr_xiaoqing" : options.actorId,
    payload,
    source: "rule",
    decision_id: null,
    proposal_id: null,
    cause_event_ids: [...(options.causeEventIds ?? [])] as CommittedEvent["cause_event_ids"],
    perceived_by: [],
    log_text: "投影事件 " + seq,
  };
}

function initialWorld(): WorldState {
  return structuredClone(createBuiltInSample().world);
}

function projectionWith(options: {
  readonly objectId?: string;
  readonly occupiedBy?: readonly string[];
  readonly itemId?: string;
  readonly holder?: DisplayItemState["holder"];
  readonly weather?: WorldState["environment"]["weather"];
  readonly simTick?: number;
} = {}): ReturnType<typeof projectDisplayState> {
  const state = initialWorld();
  if (options.objectId !== undefined) {
    state.objects = state.objects.map((object) => object.object_id === options.objectId
      ? {
          ...object,
          occupied_by: [...(options.occupiedBy ?? [])] as typeof object.occupied_by,
        }
      : object);
  }
  if (options.itemId !== undefined && options.holder !== undefined) {
    const holder = options.holder;
    state.items = state.items.map((item) => item.item_id === options.itemId
      ? { ...item, holder: { ...holder } }
      : item);
  }
  if (options.weather !== undefined) {
    state.environment = { ...state.environment, weather: options.weather };
  }
  if (options.simTick !== undefined) state.sim_tick = options.simTick;
  return projectDisplayState(state, []);
}

function trace(
  traceId: string,
  projection = projectionWith(),
  events: readonly CommittedEvent[] = [],
): { readonly when: string; readonly visual: string } {
  const resolved = reduceLifeTraces(ART, projection, events)
    .find((entry) => entry.trace_id === traceId);
  expect(resolved).toBeDefined();
  if (resolved === undefined) throw new Error("missing trace " + traceId);
  return { when: resolved.when, visual: resolved.visual };
}

function snapshot(events: CommittedEvent[], state: WorldState): SaveSnapshot {
  const sample = createBuiltInSample();
  return {
    schema_version: "cog.v1",
    save_id: "sav_projectiontest",
    run_id: state.run_id,
    created_at: "2030-01-01T00:00:00.000Z",
    label: "顯示投影測試",
    versions: {
      engine_version: "0.1.0",
      ruleset_version: "rs_core.1",
      content_version: sample.worldConfig.content_version,
      prompt_template_version: "pt_char_action.1",
      log_template_version: "lt_zh_tw.1",
    },
    seed: "5f2c9a7e13b40d68",
    world_config: sample.worldConfig,
    profiles: sample.profiles as SaveSnapshot["profiles"],
    state,
    memories: [],
    events,
    event_chain_head: "sha256:" + "0".repeat(64),
  };
}

describe("display projection", () => {
  it("keeps live playback and replay on one prefix-derived snapshot", () => {
    const initial = initialWorld();
    const before = structuredClone(initial);
    const started = event(1, "action_started", {
      action_type: "interact_with",
      target_id: "obj_desk_xiaoqing",
      affordance_id: "aff_work_xiaoqing",
      reserved_object_ids: ["obj_desk_xiaoqing"],
      path: [{ x: 3, y: 3 }],
      end_tick: 1090,
    });
    const events = [
      started,
      event(2, "item_transferred", {
        item_id: "itm_umbrella",
        from_id: "chr_azhe",
        to_id: "chr_wenwen",
      }),
      event(3, "environment_event", { weather: "storm" }, { actorId: null }),
      event(4, "action_completed", {
        action_type: "interact_with",
        target_id: "obj_desk_xiaoqing",
      }, { causeEventIds: [started.event_id] }),
    ];

    const player = new PrefixPlayer(initial);
    player.enqueue(events);
    for (let length = 1; length <= events.length; length += 1) {
      expect(player.playNext()).toBe(events[length - 1]);
      const { displayed: _displayed, displayTick: _displayTick, ...live } = player.snapshot();
      expect(live).toEqual(projectDisplayState(initial, events.slice(0, length)));
    }

    const final = player.snapshot();
    expect(final.simTick).toBe(1084);
    expect(final.objects.find((object) =>
      object.object_id === "obj_desk_xiaoqing")?.occupied_by).toEqual([]);
    expect(final.items.find((item) => item.item_id === "itm_umbrella")?.holder)
      .toEqual({ kind: "character", id: "chr_wenwen" });
    expect(final.environment.weather).toBe("storm");

    const replay = prepareReplay(
      snapshot(events, initial),
      initial,
      new Map([[initial.state_version, initial]]),
    );
    const { displayed: _events, displayTick: _tick, comparisons: _comparisons,
      matches: _matches, ...replayProjection } = replay;
    expect(replayProjection).toEqual(projectDisplayState(initial, events));
    expect(replay.matches).toBe(true);
    expect(initial).toEqual(before);
  });

  it("restores a checkpoint atomically and continues at its next sequence", () => {
    const checkpoint = initialWorld();
    checkpoint.last_event_seq = 2;
    checkpoint.sim_tick = 1082;
    checkpoint.environment = { ...checkpoint.environment, weather: "cloudy" };
    const prefix = [
      event(1, "environment_event", { weather: "rain" }, { actorId: null }),
      event(2, "environment_event", { weather: "cloudy" }, { actorId: null }),
    ];
    const player = new PrefixPlayer();
    player.restoreCheckpoint(checkpoint, prefix);
    player.enqueue([
      event(3, "environment_event", { weather: "clear" }, { actorId: null, tick: 1083 }),
    ]);

    expect(player.snapshot()).toMatchObject({
      displayed: [{ seq: 1 }, { seq: 2 }],
      simTick: 1082,
      environment: { weather: "cloudy" },
    });
    expect(player.playNext()?.seq).toBe(3);
    expect(player.snapshot()).toMatchObject({
      displayed: [{ seq: 1 }, { seq: 2 }, { seq: 3 }],
      simTick: 1083,
      environment: { weather: "clear" },
    });
  });

  it("restores an active movement with the same display tick and path as uninterrupted playback", () => {
    const initial = initialWorld();
    const path = [
      { x: 3, y: 3 },
      { x: 2, y: 3 },
      { x: 2, y: 4 },
      { x: 2, y: 5 },
    ];
    const started = event(1, "action_started", {
      action_type: "move_to",
      target_id: "loc_hall",
      reserved_object_ids: [],
      path,
      end_tick: 1082,
      ticks_per_tile: 0.5,
    }, { tick: 1080 });
    const clock = event(2, "environment_event", {
      kind: "clock",
    }, { actorId: null, tick: 1081 });
    const completed = event(3, "action_completed", {
      action_type: "move_to",
      target_id: "loc_hall",
    }, { causeEventIds: [started.event_id], tick: 1082 });

    const uninterrupted = new PrefixPlayer(initial);
    uninterrupted.enqueue([started, clock, completed]);
    expect(uninterrupted.playNext()).toBe(started);
    expect(uninterrupted.playNext()).toBe(clock);

    const checkpoint = structuredClone(initial);
    checkpoint.last_event_seq = 2;
    checkpoint.sim_tick = 1081;
    checkpoint.characters = checkpoint.characters.map((character) =>
      character.character_id === "chr_xiaoqing"
        ? {
            ...character,
            location_id: "loc_hall",
            position: { ...path[2] },
            current_action: {
              action_type: "move_to",
              target_id: "loc_hall",
              path: path.map((point) => ({ ...point })),
              started_tick: 1080,
              end_tick: 1082,
              interruptible: true,
              started_event_id: started.event_id,
            },
          }
        : character) as WorldState["characters"];

    const restored = new PrefixPlayer();
    restored.restoreCheckpoint(checkpoint, [started, clock]);
    expect(restored.snapshot()).toEqual(uninterrupted.snapshot());
    expect(restored.snapshot().renderedPositions["chr_xiaoqing"]).toEqual(path[2]);

    restored.enqueue([completed]);
    expect(uninterrupted.playNext()).toBe(completed);
    expect(restored.playNext()).toBe(completed);
    expect(restored.snapshot()).toEqual(uninterrupted.snapshot());
    expect(restored.snapshot().renderedPositions["chr_xiaoqing"]).toEqual(path[3]);
  });
});

describe("map check 12: life-trace state table", () => {
  it.each([
    ["trace_xq_desk_light", "obj_desk_xiaoqing", "off", "warm_on"],
    ["trace_az_monitor", "obj_desk_azhe", "dark", "info_blue_on"],
    ["trace_ww_pages", "obj_desk_wenwen", "stacked", "open_with_page_motion"],
    ["trace_tv_screen", "obj_tv", "dark", "info_blue_on"],
  ] as const)("resolves %s from object occupancy", (traceId, objectId, empty, occupied) => {
    expect(trace(traceId, projectionWith({ objectId, occupiedBy: [] }))).toEqual({
      when: "empty",
      visual: empty,
    });
    expect(trace(traceId, projectionWith({
      objectId,
      occupiedBy: ["chr_xiaoqing"],
    }))).toEqual({
      when: "nonempty",
      visual: occupied,
    });
  });

  it.each([
    [{ kind: "location", id: "loc_genkan" }, "location:loc_genkan", "wet_in_rack"],
    [{ kind: "character", id: "chr_azhe" }, "character:*", "on_character"],
    [{ kind: "object", id: "obj_entry_bench" }, "object:*", "on_object"],
    [{ kind: "consumed", id: "chr_azhe" }, "consumed:*", "hidden"],
  ] as const)("resolves every umbrella holder state", (holder, when, visual) => {
    expect(trace("trace_umbrella", projectionWith({
      itemId: "itm_umbrella",
      holder,
    }))).toEqual({ when, visual });
  });

  it("hides an umbrella held by another location while keeping the genkan exact match", () => {
    expect(trace("trace_umbrella", projectionWith({
      itemId: "itm_umbrella",
      holder: { kind: "location", id: "loc_room_xiaoqing" },
    }))).toEqual({ when: "location:*", visual: "hidden" });
    expect(trace("trace_umbrella", projectionWith({
      itemId: "itm_umbrella",
      holder: { kind: "location", id: "loc_genkan" },
    }))).toEqual({ when: "location:loc_genkan", visual: "wet_in_rack" });
  });

  it("skips an unmapped trace, keeps the other traces, and reports a notice", () => {
    const baseTrace = ART.traces[0];
    expect(baseTrace).toBeDefined();
    if (baseTrace === undefined) throw new Error("missing bundled trace fixture");
    const missingTrace: SceneArtV1["traces"][number] = {
      ...baseTrace,
      trace_id: "trace_synthetic_missing",
      states: [{ when: "never", visual: "hidden" }],
    };
    const art: SceneArtV1 = {
      ...ART,
      traces: [missingTrace, ...ART.traces.slice(1)],
    };
    const notices: LifeTraceNotice[] = [];
    let resolved: ReturnType<typeof reduceLifeTraces> = [];

    expect(() => {
      resolved = reduceLifeTraces(art, projectionWith(), [], {
        onNotice: (notice) => notices.push(notice),
      });
    }).not.toThrow();
    expect(resolved).toHaveLength(art.traces.length - 1);
    expect(resolved.some((entry) => entry.trace_id === missingTrace.trace_id)).toBe(false);
    expect(resolved.some((entry) => entry.trace_id === "trace_az_monitor")).toBe(true);
    expect(notices).toEqual([{
      trace_id: missingTrace.trace_id,
      when: "empty",
      message: "生活痕跡 trace_synthetic_missing 沒有對應狀態 empty，已略過。",
    }]);
  });

  it.each([
    [{ kind: "object", id: "obj_fridge" }, "object:obj_fridge", "inside_fridge_glimpse"],
    [{ kind: "character", id: "chr_wenwen" }, "character:*", "on_character"],
    [{ kind: "object", id: "obj_dining_table" }, "object:obj_dining_table", "on_table"],
    [{ kind: "object", id: "obj_stove" }, "object:*", "on_object"],
    [{ kind: "location", id: "loc_kitchen" }, "location:*", "on_location"],
    [{ kind: "consumed", id: "chr_xiaoqing" }, "consumed:*", "hidden"],
  ] as const)("resolves every pudding holder state", (holder, when, visual) => {
    expect(trace("trace_pudding", projectionWith({
      itemId: "itm_pudding",
      holder,
    }))).toEqual({ when, visual });
  });

  it.each([
    ["rain", "rain|storm", "three_cold_puddles", "genkan_to_kitchen", "static_info_blue_streaks"],
    ["storm", "rain|storm", "three_cold_puddles", "genkan_to_kitchen", "static_info_blue_streaks"],
    ["clear", "other", "hidden", "hidden", "clear_glass"],
  ] as const)("groups %s into the specified weather traces", (
    weather,
    when,
    genkanVisual,
    hallVisual,
    windowVisual,
  ) => {
    const projection = projectionWith({ weather });
    expect(trace("trace_genkan_water", projection)).toEqual({ when, visual: genkanVisual });
    expect(trace("trace_hall_wet_footprints", projection)).toEqual({ when, visual: hallVisual });
    expect(trace("trace_window_weather", projection)).toEqual({ when, visual: windowVisual });
  });

  it.each([
    [360, "day", "info_blue_72"],
    [1020, "dusk", "warning_42"],
    [1140, "night", "surface_deep_82"],
    [1380, "late_night", "surface_deep_90"],
    [0, "late_night", "surface_deep_90"],
  ] as const)("resolves sim tick %i to %s", (simTick, when, visual) => {
    expect(trace("trace_window_time", projectionWith({ simTick }))).toEqual({ when, visual });
  });
});

function completedCookEvents(amount: number): CommittedEvent[] {
  const events: CommittedEvent[] = [];
  for (let index = 0; index < amount; index += 1) {
    const started = event(events.length + 1, "action_started", {
      action_type: "interact_with",
      target_id: "obj_stove",
      affordance_id: "aff_cook",
      reserved_object_ids: ["obj_stove"],
      path: [{ x: 6, y: 11 }],
      end_tick: 1100 + index,
    });
    events.push(started);
    events.push(event(events.length + 1, "action_completed", {
      action_type: "interact_with",
      target_id: "obj_stove",
    }, { causeEventIds: [started.event_id] }));
  }
  return events;
}

describe("map checks 12 and 13: completed affordance count", () => {
  it.each([
    [0, "0", "none"],
    [1, "1", "one_bowl"],
    [2, "2", "bowl_and_plate"],
    [3, "3", "three_piece_stack"],
    [4, "3", "three_piece_stack"],
  ] as const)("maps %i completed cooks to state %s", (amount, when, visual) => {
    const events = completedCookEvents(amount);
    expect(countCompletedAffordance(events, "aff_cook", 3)).toBe(Math.min(amount, 3));
    expect(trace("trace_cooked_dishes", projectionWith(), events)).toEqual({ when, visual });
  });

  it("counts only a completion joined to a non-interrupted matching start", () => {
    const completedStart = event(1, "action_started", {
      action_type: "interact_with",
      target_id: "obj_stove",
      affordance_id: "aff_cook",
      reserved_object_ids: ["obj_stove"],
    });
    const interruptedStart = event(3, "action_started", {
      action_type: "interact_with",
      target_id: "obj_stove",
      affordance_id: "aff_cook",
      reserved_object_ids: ["obj_stove"],
    });
    const events = [
      completedStart,
      event(2, "action_completed", {
        action_type: "interact_with",
        target_id: "obj_stove",
      }, { causeEventIds: [completedStart.event_id] }),
      interruptedStart,
      event(4, "action_interrupted", {
        action_type: "interact_with",
        reason: "NO_PATH",
      }, { causeEventIds: [interruptedStart.event_id] }),
      event(5, "action_completed", {
        action_type: "interact_with",
        target_id: "obj_stove",
      }, { causeEventIds: [interruptedStart.event_id] }),
      event(6, "action_completed", {
        action_type: "interact_with",
        target_id: "obj_stove",
      }),
    ];
    const projection = projectionWith();
    const projectionBefore = structuredClone(projection);
    const eventsBefore = structuredClone(events);

    expect(countCompletedAffordance(events, "aff_cook", 3)).toBe(1);
    expect(trace("trace_cooked_dishes", projection, events)).toEqual({
      when: "1",
      visual: "one_bowl",
    });
    expect(reduceLifeTraces(ART, projection, events))
      .toEqual(reduceLifeTraces(ART, projection, events));
    expect(projection).toEqual(projectionBefore);
    expect(events).toEqual(eventsBefore);
  });
});
