import { describe, expect, it } from "vitest";

import type { CommittedEvent, Position } from "@cog/contracts";
import { BUILT_IN_WORLD_CONFIG, createBuiltInSample } from "@cog/engine";

import { ANIMATION_REGISTRY } from "./animation-registry.js";
import type { DisplayProjection } from "./player.js";
import { projectDisplayState } from "./player.js";
import {
  SCENE_ANIMATION_KEYS,
  SceneFocusController,
  characterPoseForAnimation,
  characterPoseMotion,
  compensatedCharacterOutlineColor,
  deriveActiveSceneAnimations,
  loadSceneArtForWorld,
  resolveSceneBubblePlacements,
  resolveSceneFloorPixelColor,
  resolveSceneLampAlpha,
  resolveSceneLighting,
  sceneCharacterClothingColor,
  sceneContrastRatio,
  sceneLightnessLstar,
  sceneNameTagColors,
  sceneTraceStateHash,
  sceneAnimationRenderPosition,
  sceneLampConditionMultiplier,
  type SceneAnimationKey,
} from "./scene-art.js";

const ART = loadSceneArtForWorld(BUILT_IN_WORLD_CONFIG);
const BASE_PROJECTION = projectDisplayState(createBuiltInSample().world, []);

function event(
  seq: number,
  type: CommittedEvent["type"],
  payload: Record<string, unknown>,
  actorId: string | null = "chr_xiaoqing",
  causeEventIds: CommittedEvent["cause_event_ids"] = [],
): CommittedEvent {
  return {
    event_id: "evt_scene_fix_" + String(seq).padStart(6, "0"),
    run_id: "run_scene_fix",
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
    log_text: "場景修正測試事件",
  };
}

function projectionWith({
  simTick = BASE_PROJECTION.simTick,
  weather = BASE_PROJECTION.environment.weather,
  occupiedObjectIds = [],
  renderedPositions = BASE_PROJECTION.renderedPositions,
}: {
  readonly simTick?: number;
  readonly weather?: DisplayProjection["environment"]["weather"];
  readonly occupiedObjectIds?: readonly string[];
  readonly renderedPositions?: Readonly<Record<string, Position>>;
} = {}): DisplayProjection {
  const occupied = new Set(occupiedObjectIds);
  return {
    ...BASE_PROJECTION,
    simTick,
    environment: { weather },
    renderedPositions,
    objects: BASE_PROJECTION.objects.map((object) => ({
      ...object,
      occupied_by: occupied.has(object.object_id) ? ["chr_xiaoqing"] : [],
    })),
  };
}

function lamp(lampId: string): typeof ART.lamps[number] {
  const result = ART.lamps.find((entry) => entry.lamp_id === lampId);
  if (result === undefined) throw new Error("Missing test lamp " + lampId);
  return result;
}

function startedForAnimation(key: SceneAnimationKey): readonly CommittedEvent[] {
  if (key === "idle") return [];
  if (key === "walk") {
    return [event(1, "action_started", {
      action_type: "move_to",
      target_id: "loc_hall",
      path: [{ x: 0, y: 5 }],
    })];
  }
  if (key === "talk_gesture") {
    return [event(1, "action_started", {
      action_type: "talk_to",
      target_id: "chr_azhe",
    })];
  }
  for (const object of BUILT_IN_WORLD_CONFIG.scene.objects) {
    const affordance = object.affordances.find((entry) => entry.animation_key === key);
    if (affordance !== undefined) {
      return [event(1, "action_started", {
        action_type: "interact_with",
        target_id: object.object_id,
        affordance_id: affordance.affordance_id,
        reserved_object_ids: [object.object_id],
      })];
    }
  }
  throw new Error("No authored affordance for animation " + key);
}

describe("M4 review: action poses", () => {
  it("keeps the renderer pose table in lockstep with every registered animation key", () => {
    expect(new Set(SCENE_ANIMATION_KEYS)).toEqual(ANIMATION_REGISTRY);
    for (const key of SCENE_ANIMATION_KEYS) {
      const events = startedForAnimation(key);
      const active = deriveActiveSceneAnimations(BUILT_IN_WORLD_CONFIG, events);
      if (key === "idle") {
        expect(active["chr_xiaoqing"]).toBeUndefined();
      } else {
        expect(active["chr_xiaoqing"]?.key).toBe(key);
      }
      const pose = characterPoseForAnimation(
        active["chr_xiaoqing"] ?? { key: "idle" },
      );
      expect(pose.animationKey).toBe(key);
      if (key !== "idle") expect(pose.actionLayer).not.toBe("none");
    }
  });

  it("stops every optional pose loop for reduced motion while preserving the pose", () => {
    for (const key of SCENE_ANIMATION_KEYS) {
      const events = startedForAnimation(key);
      const active = deriveActiveSceneAnimations(BUILT_IN_WORLD_CONFIG, events);
      const pose = characterPoseForAnimation(active["chr_xiaoqing"] ?? { key: "idle" });
      expect(characterPoseMotion(pose, 175, true)).toEqual({ x: 0, y: 0, rotation: 0 });
      if (pose.motionAmplitude > 0) {
        expect(characterPoseMotion(pose, 175, false)).not.toEqual({
          x: 0,
          y: 0,
          rotation: 0,
        });
      }
    }
  });

  it("returns to idle when the matching action completes", () => {
    const started = startedForAnimation("sleep")[0];
    if (started === undefined) throw new Error("Missing sleep start");
    const completed = event(
      2,
      "action_completed",
      { action_type: "interact_with", target_id: "obj_bed_xiaoqing" },
      "chr_xiaoqing",
      [started.event_id],
    );
    expect(deriveActiveSceneAnimations(
      BUILT_IN_WORLD_CONFIG,
      [started, completed],
    )["chr_xiaoqing"]).toBeUndefined();
  });

  it("renders walking until the display projection reaches an action destination", () => {
    const started = event(1, "action_started", {
      action_type: "interact_with",
      target_id: "obj_bed_xiaoqing",
      affordance_id: "aff_sleep_xiaoqing",
      path: [{ x: 0, y: 2 }, { x: 0, y: 1 }],
      reserved_object_ids: ["obj_bed_xiaoqing"],
    });
    const moving = projectionWith({
      renderedPositions: {
        ...BASE_PROJECTION.renderedPositions,
        chr_xiaoqing: { x: 0, y: 2 },
      },
    });
    const arrived = projectionWith({
      renderedPositions: {
        ...BASE_PROJECTION.renderedPositions,
        chr_xiaoqing: { x: 0, y: 1 },
      },
    });
    expect(deriveActiveSceneAnimations(
      BUILT_IN_WORLD_CONFIG,
      [started],
      moving,
    )["chr_xiaoqing"]?.key).toBe("walk");
    expect(deriveActiveSceneAnimations(
      BUILT_IN_WORLD_CONFIG,
      [started],
      arrived,
    )["chr_xiaoqing"]?.key).toBe("sleep");
  });

  it("places the sleeping pose on the authored bed instead of leaving it beside the bed", () => {
    expect(sceneAnimationRenderPosition(
      BUILT_IN_WORLD_CONFIG,
      { key: "sleep", objectId: "obj_bed_xiaoqing" },
      { x: 0, y: 1 },
    )).toEqual({ x: 1, y: 1 });
    expect(sceneAnimationRenderPosition(
      BUILT_IN_WORLD_CONFIG,
      { key: "wash", objectId: "obj_bath_sink" },
      { x: 18, y: 1 },
    )).toEqual({ x: 18, y: 1 });
  });
});

describe("M4 review: focus target throttling", () => {
  it("throttles a different actor in the same room and restarts the hold on acceptance", () => {
    const controller = new SceneFocusController(1000);
    const first = {
      locationId: "loc_kitchen",
      actorId: "chr_xiaoqing",
      eventId: "evt_1",
      markerPosition: { x: 6, y: 9 },
    };
    const second = {
      locationId: "loc_kitchen",
      actorId: "chr_azhe",
      eventId: "evt_2",
      markerPosition: { x: 7, y: 9 },
    };
    const third = {
      locationId: "loc_living",
      actorId: "chr_wenwen",
      eventId: "evt_3",
      markerPosition: { x: 14, y: 10 },
    };
    expect(controller.update(first, 0).target).toEqual(first);
    expect(controller.update(second, 200)).toEqual({ target: first, changed: false });
    expect(controller.update(second, 1000)).toEqual({ target: second, changed: true });
    expect(controller.update(third, 1500)).toEqual({ target: second, changed: false });
  });

  it("keeps the accepted marker snapshot when an actor moves between rooms", () => {
    const controller = new SceneFocusController(1000);
    const marker = { x: 1, y: 5 };
    const hall = {
      locationId: "loc_hall",
      actorId: "chr_xiaoqing",
      eventId: "evt_hall",
      markerPosition: marker,
    };
    const kitchen = {
      locationId: "loc_kitchen",
      actorId: "chr_xiaoqing",
      eventId: "evt_kitchen",
      markerPosition: { x: 6, y: 9 },
    };
    expect(controller.update(hall, 0).target?.markerPosition).toEqual({ x: 1, y: 5 });
    marker.x = 19;
    expect(controller.update(kitchen, 300).target).toMatchObject({
      locationId: "loc_hall",
      markerPosition: { x: 1, y: 5 },
    });
    expect(controller.update(kitchen, 1000).target).toMatchObject({
      locationId: "loc_kitchen",
      markerPosition: { x: 6, y: 9 },
    });
  });
});

describe("M4 review: authored lamp conditions", () => {
  it("keeps all eight lamps off in daytime regardless of focus or occupancy", () => {
    const projection = projectionWith({
      simTick: 600,
      occupiedObjectIds: ART.lamps.flatMap((entry) =>
        entry.occupied_by_object_id === undefined ? [] : [entry.occupied_by_object_id]),
    });
    const lighting = resolveSceneLighting(ART, 600, "clear");
    for (const fixture of ART.lamps) {
      expect(resolveSceneLampAlpha(
        fixture,
        lighting,
        fixture.location_id,
        BUILT_IN_WORLD_CONFIG,
        projection,
      )).toBe(0);
    }
  });

  it.each([
    "lamp_xq",
    "lamp_az",
    "lamp_ww",
  ])("%s switches strictly with its authored occupied object", (lampId) => {
    const fixture = lamp(lampId);
    expect(sceneLampConditionMultiplier(
      fixture,
      undefined,
      BUILT_IN_WORLD_CONFIG,
      projectionWith(),
    )).toBe(0);
    expect(sceneLampConditionMultiplier(
      fixture,
      undefined,
      BUILT_IN_WORLD_CONFIG,
      projectionWith({ occupiedObjectIds: [fixture.occupied_by_object_id as string] }),
    )).toBe(1);
  });

  it("switches the bathroom lamp for focus or a room occupant only", () => {
    const fixture = lamp("lamp_bath");
    expect(sceneLampConditionMultiplier(
      fixture, undefined, BUILT_IN_WORLD_CONFIG, projectionWith(),
    )).toBe(0);
    expect(sceneLampConditionMultiplier(
      fixture, "loc_bathroom", BUILT_IN_WORLD_CONFIG, projectionWith(),
    )).toBe(1);
    expect(sceneLampConditionMultiplier(
      fixture,
      "loc_kitchen",
      BUILT_IN_WORLD_CONFIG,
      projectionWith({
        renderedPositions: {
          ...BASE_PROJECTION.renderedPositions,
          chr_xiaoqing: { x: 18, y: 2 },
        },
      }),
    )).toBe(1);
  });

  it("turns the kitchen lamp fully off outside kitchen focus", () => {
    const fixture = lamp("lamp_kitchen");
    expect(sceneLampConditionMultiplier(
      fixture, "loc_living", BUILT_IN_WORLD_CONFIG, projectionWith(),
    )).toBe(0);
    expect(sceneLampConditionMultiplier(
      fixture, "loc_kitchen", BUILT_IN_WORLD_CONFIG, projectionWith(),
    )).toBe(1);
  });

  it("turns the living lamp off unless focused, sofa-occupied, or TV-occupied", () => {
    const fixture = lamp("lamp_living");
    expect(sceneLampConditionMultiplier(
      fixture, "loc_kitchen", BUILT_IN_WORLD_CONFIG, projectionWith(),
    )).toBe(0);
    expect(sceneLampConditionMultiplier(
      fixture, "loc_living", BUILT_IN_WORLD_CONFIG, projectionWith(),
    )).toBe(1);
    for (const objectId of ["obj_sofa", "obj_tv"]) {
      expect(sceneLampConditionMultiplier(
        fixture,
        "loc_kitchen",
        BUILT_IN_WORLD_CONFIG,
        projectionWith({ occupiedObjectIds: [objectId] }),
      )).toBe(1);
    }
  });

  it.each(["lamp_hall", "lamp_genkan"])("%s retains its dusk-after condition", (lampId) => {
    const fixture = lamp(lampId);
    const projection = projectionWith({ simTick: 1080 });
    expect(sceneLampConditionMultiplier(
      fixture, undefined, BUILT_IN_WORLD_CONFIG, projection,
    )).toBe(1);
    expect(resolveSceneLampAlpha(
      fixture,
      resolveSceneLighting(ART, 1080, "clear"),
      undefined,
      BUILT_IN_WORLD_CONFIG,
      projection,
    )).toBeGreaterThan(0);
  });
});

describe("M4 review: authored-pixel contrast", () => {
  it("keeps the compensated 2px outline at or above 3:1 for every walkable tile and light state", () => {
    const blocked = new Set(BUILT_IN_WORLD_CONFIG.scene.grid.blocked_tiles.map((tile) =>
      tile.x + "," + tile.y));
    const positions: Position[] = [];
    for (let y = 0; y < BUILT_IN_WORLD_CONFIG.scene.grid.height; y += 1) {
      for (let x = 0; x < BUILT_IN_WORLD_CONFIG.scene.grid.width; x += 1) {
        if (!blocked.has(x + "," + y)) positions.push({ x, y });
      }
    }
    const lightingStates = [
      { simTick: 600, weather: "clear" as const },
      { simTick: 600, weather: "rain" as const },
      { simTick: 1080, weather: "clear" as const },
      { simTick: 1080, weather: "rain" as const },
      { simTick: 1200, weather: "clear" as const },
      { simTick: 1200, weather: "rain" as const },
      { simTick: 1420, weather: "clear" as const },
      { simTick: 1420, weather: "rain" as const },
    ];
    const occupied = ART.lamps.flatMap((entry) =>
      entry.occupied_by_object_id === undefined ? [] : [entry.occupied_by_object_id]);
    occupied.push("obj_sofa", "obj_tv");
    const focusIds = [
      undefined,
      ...BUILT_IN_WORLD_CONFIG.scene.locations.map((location) => location.location_id),
    ];
    let minimum = Number.POSITIVE_INFINITY;
    let worst = "";
    for (const lighting of lightingStates) {
      for (const position of positions) {
        const projection = projectionWith({
          ...lighting,
          occupiedObjectIds: occupied,
          renderedPositions: {
            ...BASE_PROJECTION.renderedPositions,
            chr_xiaoqing: position,
          },
        });
        for (const focusId of focusIds) {
          const floor = resolveSceneFloorPixelColor(
            ART,
            BUILT_IN_WORLD_CONFIG,
            projection,
            focusId,
            position,
          );
          const outline = compensatedCharacterOutlineColor(ART, floor);
          const ratio = sceneContrastRatio(outline, floor);
          if (ratio < minimum) {
            minimum = ratio;
            worst = JSON.stringify({ lighting, position, focusId, floor, outline });
          }
        }
      }
    }
    expect(
      minimum,
      "lowest authored-pixel contrast fixture: " + worst,
    ).toBeGreaterThanOrEqual(ART.lighting.focus.character_floor_contrast_min);
  });
});

describe("M4 review: bubble collision avoidance", () => {
  it.each([1440, 1024, 360])(
    "collapses the older same-tile bubble to a marker at %ipx",
    (width) => {
      const placements = resolveSceneBubblePlacements(ART, [
        { eventId: "evt_old", position: { x: 7, y: 5 } },
        { eventId: "evt_new", position: { x: 7, y: 5 } },
      ], width);
      expect(placements.map((placement) => placement.mode)).toEqual(["marker", "bubble"]);
    },
  );

  it.each([1440, 1024, 360])(
    "collapses the older adjacent-speaker bubble to a marker at %ipx",
    (width) => {
      const placements = resolveSceneBubblePlacements(ART, [
        { eventId: "evt_old", position: { x: 7, y: 5 } },
        { eventId: "evt_new", position: { x: 8, y: 5 } },
      ], width);
      expect(placements.map((placement) => placement.mode)).toEqual(["marker", "bubble"]);
    },
  );
});

describe("M5 mockup flaw corrections", () => {
  it("keeps the daytime focused kitchen comfortable and brighter than dimmed rooms", () => {
    const projection = projectionWith({ simTick: 600, weather: "clear" });
    const samples = [
      ["loc_room_xiaoqing", { x: 0, y: 2 }],
      ["loc_room_azhe", { x: 5, y: 2 }],
      ["loc_room_wenwen", { x: 10, y: 2 }],
      ["loc_bathroom", { x: 18, y: 2 }],
      ["loc_hall", { x: 0, y: 5 }],
      ["loc_genkan", { x: 0, y: 8 }],
      ["loc_kitchen", { x: 7, y: 9 }],
      ["loc_living", { x: 13, y: 9 }],
    ] as const;
    const lightness = new Map(samples.map(([locationId, position]) => [
      locationId,
      sceneLightnessLstar(resolveSceneFloorPixelColor(
        ART,
        BUILT_IN_WORLD_CONFIG,
        projection,
        "loc_kitchen",
        position,
      )),
    ]));
    const kitchen = lightness.get("loc_kitchen") ?? 0;
    expect(kitchen).toBeGreaterThanOrEqual(50);
    expect(kitchen).toBeLessThanOrEqual(65);
    expect(kitchen).toBeGreaterThan(Math.max(
      ...[...lightness.entries()]
        .filter(([locationId]) => locationId !== "loc_kitchen")
        .map(([, value]) => value),
    ));
  });

  it("keeps Xiaoqing's authored clothing colour fixed across all lighting states", () => {
    const states = [
      [600, "clear"], [600, "rain"], [1080, "clear"], [1080, "storm"],
      [1200, "clear"], [1200, "rain"], [1420, "cloudy"], [1420, "storm"],
    ] as const;
    expect(states.map(([tick, weather]) => {
      resolveSceneLighting(ART, tick, weather);
      return sceneCharacterClothingColor(ART, "chr_xiaoqing");
    })).toEqual(states.map(() => ART.palette.xiaoqing));
  });

  it("uses a high-contrast name treatment and authored bathroom decoration", () => {
    const nameTag = sceneNameTagColors(ART);
    expect(sceneContrastRatio(nameTag.foreground, nameTag.outline)).toBeGreaterThanOrEqual(4.5);
    expect(ART.decor
      .filter((entry) => entry.location_id === "loc_bathroom")
      .map((entry) => entry.kind))
      .toEqual(["bath_mat", "towel"]);
    expect(ART.decor
      .filter((entry) => entry.location_id === "loc_bathroom")
      .every((entry) => entry.tile.x >= 18)).toBe(true);
  });

  it("hashes identical trace projections identically without hidden state", () => {
    const projection = projectionWith({ simTick: 1080, weather: "rain" });
    expect(sceneTraceStateHash(ART, projection, []))
      .toBe(sceneTraceStateHash(ART, structuredClone(projection), []));
    expect(sceneTraceStateHash(ART, projection, []))
      .not.toBe(sceneTraceStateHash(
        ART,
        projectionWith({ simTick: 1080, weather: "clear" }),
        [],
      ));
  });
});
