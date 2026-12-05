import { afterEach, describe, expect, it, vi } from "vitest";

import type { CommittedEvent } from "@cog/contracts";
import { BUILT_IN_WORLD_CONFIG, createBuiltInSample } from "@cog/engine";

import { projectDisplayState } from "./player.js";
import {
  SCENE_LAYER_ORDER,
  STATIC_CACHE_LAYERS,
  STATIC_CACHE_TEXTURE_COUNT,
  SceneFocusController,
  characterTileOffsets,
  deriveSceneFocusTarget,
  focusTransitionDurationMs,
  loadSceneArtForWorld,
  rgbMultiplierTint,
  resolveSceneLighting,
  sceneBubblePosition,
  sceneNonFocusMultiplier,
} from "./scene-art.js";

const ART = loadSceneArtForWorld(BUILT_IN_WORLD_CONFIG);

function committedEvent(
  seq: number,
  payload: Record<string, unknown>,
  actorId: string | null = "chr_xiaoqing",
): CommittedEvent {
  return {
    event_id: "evt_scene_" + String(seq).padStart(6, "0"),
    run_id: "run_scenetest",
    seq,
    state_version: seq,
    tick: 1080 + seq,
    type: "action_started",
    actor_id: actorId,
    payload,
    source: "rule",
    decision_id: null,
    proposal_id: null,
    cause_event_ids: [],
    perceived_by: [],
    log_text: "場景測試事件",
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("M4 scene composition", () => {
  it("uses the authored nine-layer order and one cache for the four static layers", () => {
    expect(SCENE_LAYER_ORDER).toEqual(ART.layers);
    expect(STATIC_CACHE_LAYERS).toEqual([
      "floor",
      "wall_shadow",
      "furniture",
      "decor",
    ]);
    expect(STATIC_CACHE_TEXTURE_COUNT).toBe(1);
  });

  it.each([
    [600, "clear", "day", 0, false],
    [600, "rain", "day", 0, true],
    [1080, "clear", "dusk", 0.7, false],
    [1080, "storm", "dusk", 0.85, true],
    [1200, "clear", "night", 1, false],
    [1200, "rain", "night", 1, true],
    [1420, "cloudy", "late_night", 0.65, false],
    [1420, "storm", "late_night", 0.7, true],
  ] as const)(
    "resolves tick %i and %s to %s lighting",
    (tick, weather, band, lampMultiplier, rainStreaks) => {
      const state = resolveSceneLighting(ART, tick, weather);
      expect(state.band).toBe(band);
      expect(state.lamp_multiplier).toBe(lampMultiplier);
      expect(state.rain_streaks).toBe(rainStreaks);
    },
  );

  it("derives one focus from an explicit object before the actor location", () => {
    const projection = projectDisplayState(createBuiltInSample().world, []);
    const event = committedEvent(1, { target_id: "obj_stove" }, "chr_xiaoqing");
    expect(deriveSceneFocusTarget(BUILT_IN_WORLD_CONFIG, projection, event)).toEqual({
      locationId: "loc_kitchen",
      actorId: "chr_xiaoqing",
      eventId: event.event_id,
      markerPosition: projection.renderedPositions["chr_xiaoqing"],
    });
  });

  it("offsets characters sharing a tile left and right in character-id order", () => {
    const offsets = characterTileOffsets({
      chr_wenwen: { x: 7, y: 5 },
      chr_xiaoqing: { x: 7, y: 5 },
      chr_azhe: { x: 8, y: 5 },
    });
    expect(offsets["chr_wenwen"]).toBeLessThan(0);
    expect(offsets["chr_xiaoqing"]).toBeGreaterThan(0);
    expect(offsets["chr_azhe"]).toBe(0);
  });

  it("keeps bubble anchors inside the stage and moves top-row speech below the actor", () => {
    expect(sceneBubblePosition(ART, { x: 0, y: 0 })).toMatchObject({
      leftPercent: 12,
      below: true,
    });
    const lower = sceneBubblePosition(ART, { x: 19, y: 11 });
    expect(lower.leftPercent).toBe(88);
    expect(lower.below).toBe(false);
  });
});

describe("acceptance 16: focus throttling and motion", () => {
  it("retains the first of three short focuses and switches at 1000 ms", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const controller = new SceneFocusController(1000);
    const kitchen = { locationId: "loc_kitchen", eventId: "evt_1" };
    const hall = { locationId: "loc_hall", eventId: "evt_2" };
    const living = { locationId: "loc_living", eventId: "evt_3" };

    expect(controller.update(kitchen).target).toEqual(kitchen);
    vi.advanceTimersByTime(200);
    expect(controller.update(hall).target).toEqual(kitchen);
    vi.advanceTimersByTime(799);
    expect(controller.update(living).target).toEqual(kitchen);
    vi.advanceTimersByTime(1);
    expect(controller.update(hall).target).toEqual(hall);
  });

  it("uses 180 ms normally, 0 ms for reduced motion, and a 62.5% RGB multiplier", () => {
    expect(focusTransitionDurationMs(ART, false)).toBe(180);
    expect(focusTransitionDurationMs(ART, true)).toBe(0);
    expect(sceneNonFocusMultiplier(ART, "loc_hall", "loc_kitchen")).toBe(0.625);
    const tint = rgbMultiplierTint(0.625);
    expect((tint & 0xff) / 255).toBeCloseTo(0.625, 2);
  });
});
