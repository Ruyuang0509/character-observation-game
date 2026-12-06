import { describe, expect, it } from "vitest";

import { validateContract, validatorFor, type WorldConfig } from "@cog/contracts";
import { BUILT_IN_WORLD_CONFIG, createBuiltInSample } from "@cog/engine";

import { ANIMATION_REGISTRY, assertAnimationsAvailable } from "./animation-registry.js";
import {
  BUNDLED_SCENE_ART_DOCUMENT,
  SceneArtValidationError,
  loadSceneArtForWorld,
  loadSceneArtFromSources,
  parseSceneArtV1,
  sceneArtVersionForWorld,
  type SceneArtV1,
} from "./scene-art.js";

type MutableJson = Record<string, any>;
type ArtMutation = (document: MutableJson) => void;
type SemanticMutation = (document: MutableJson, world: MutableJson) => void;

function sceneArtDocument(): MutableJson {
  return structuredClone(BUNDLED_SCENE_ART_DOCUMENT) as MutableJson;
}

function worldConfigDocument(): MutableJson {
  return structuredClone(BUILT_IN_WORLD_CONFIG) as unknown as MutableJson;
}

function parse(document = sceneArtDocument(), world = worldConfigDocument()): SceneArtV1 {
  return parseSceneArtV1(document, world as unknown as WorldConfig);
}

function validationError(
  document: MutableJson,
  world = worldConfigDocument(),
): SceneArtValidationError {
  try {
    parse(document, world);
  } catch (error) {
    expect(error).toBeInstanceOf(SceneArtValidationError);
    if (error instanceof SceneArtValidationError) return error;
    throw error;
  }
  throw new Error("Expected scene-art validation to fail.");
}

function key(tile: { readonly x: number; readonly y: number }): string {
  return `${tile.x},${tile.y}`;
}

function reachableTiles(world: WorldConfig, extraBlocked: readonly string[] = []): Set<string> {
  const blocked = new Set([...world.scene.grid.blocked_tiles.map(key), ...extraBlocked]);
  const reached = new Set<string>(["0,5"]);
  const queue = [{ x: 0, y: 5 }];
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const current = queue[cursor];
    if (current === undefined) continue;
    for (const next of [
      { x: current.x + 1, y: current.y },
      { x: current.x - 1, y: current.y },
      { x: current.x, y: current.y + 1 },
      { x: current.x, y: current.y - 1 },
    ]) {
      if (next.x < 0 || next.x >= world.scene.grid.width || next.y < 0 || next.y >= world.scene.grid.height) continue;
      const nextKey = key(next);
      if (blocked.has(nextKey) || reached.has(nextKey)) continue;
      reached.add(nextKey);
      queue.push(next);
    }
  }
  return reached;
}

function reachableCount(world: WorldConfig): number {
  return reachableTiles(world).size;
}

describe("apt4.0 built-in content", () => {
  it("loads the bundled scene-art selected by scene and content version", () => {
    const art = loadSceneArtForWorld(BUILT_IN_WORLD_CONFIG);
    expect(art.schema_version).toBe("scene-art.v1");
    expect(art.scene_id).toBe("scn_apartment");
    expect(art.content_version).toBe("apt4.0");
    expect(art.object_art).toHaveLength(14);
    expect(art.doors).toHaveLength(10);
    expect(art.layers).toHaveLength(9);
  });

  it("selects scene art by scene template version when world content changes", () => {
    const world = structuredClone(BUILT_IN_WORLD_CONFIG) as WorldConfig;
    world.content_version = "author-story.2";
    world.scene_template_version = "apt4.0";

    expect(sceneArtVersionForWorld(world)).toBe("apt4.0");
    expect(loadSceneArtForWorld(world).content_version).toBe("apt4.0");
  });

  it("keeps apt4.0 semantic checks when only world content changes", () => {
    const art = sceneArtDocument();
    const world = worldConfigDocument();
    world["content_version"] = "author-story.2";
    world["scene_template_version"] = "apt4.0";
    art["walls"]["interior_tiles"].pop();

    expect(validationError(art, world).issues.some((issue) =>
      issue.message.includes("apt4.0 必須有 51 格牆"))).toBe(true);
  });

  it("falls back to world content version for legacy data without a scene key", () => {
    const world = structuredClone(BUILT_IN_WORLD_CONFIG) as WorldConfig;
    delete world.scene_template_version;

    expect(sceneArtVersionForWorld(world)).toBe("apt4.0");
    expect(loadSceneArtForWorld(world).content_version).toBe("apt4.0");
  });

  it("keeps WorldConfig cog.v1-valid with apt4.0 package delivery in the genkan", () => {
    expect(
      validateContract("WorldConfig", BUILT_IN_WORLD_CONFIG),
      JSON.stringify(validatorFor("WorldConfig").errors, null, 2),
    ).toBe(true);
    expect(BUILT_IN_WORLD_CONFIG.content_version).toBe("apt4.0");
    expect(BUILT_IN_WORLD_CONFIG.event_deck.find((entry) =>
      entry.template_id === "env_package_arrives")?.location_id).toBe("loc_genkan");
  });

  it("starts all three characters on walkable tiles in their own rooms", () => {
    const sample = createBuiltInSample();
    const blocked = new Set(sample.worldConfig.scene.grid.blocked_tiles.map(key));
    for (const character of sample.world.characters) {
      const location = sample.worldConfig.scene.locations.find((entry) =>
        entry.location_id === character.location_id);
      expect(location).toBeDefined();
      expect(blocked.has(key(character.position))).toBe(false);
      expect(character.position.x).toBeGreaterThanOrEqual(location?.bounds.x ?? Number.POSITIVE_INFINITY);
      expect(character.position.x).toBeLessThan((location?.bounds.x ?? 0) + (location?.bounds.w ?? 0));
      expect(character.position.y).toBeGreaterThanOrEqual(location?.bounds.y ?? Number.POSITIVE_INFINITY);
      expect(character.position.y).toBeLessThan((location?.bounds.y ?? 0) + (location?.bounds.h ?? 0));
    }
  });

  it("derives exactly 68 blocked tiles from 51 walls and 17 footprints", () => {
    const art = parse();
    const walls = art.walls.interior_tiles.map(key);
    const footprints = art.object_art.flatMap((entry) => entry.footprint_tiles.map(key));
    const derived = new Set([...walls, ...footprints]);
    const blocked = new Set(BUILT_IN_WORLD_CONFIG.scene.grid.blocked_tiles.map(key));
    expect(walls).toHaveLength(51);
    expect(new Set(walls).size).toBe(51);
    expect(footprints).toHaveLength(17);
    expect(new Set(footprints).size).toBe(17);
    expect(derived.size).toBe(68);
    expect(blocked).toEqual(derived);
  });

  it("reaches all 172 walkable tiles", () => {
    expect(reachableCount(BUILT_IN_WORLD_CONFIG)).toBe(172);
  });

  it("keeps eight non-overlapping locations at area 40 or less and walls outside them", () => {
    const art = parse();
    const owned = new Set<string>();
    expect(BUILT_IN_WORLD_CONFIG.scene.locations).toHaveLength(8);
    for (const location of BUILT_IN_WORLD_CONFIG.scene.locations) {
      expect(location.bounds.w * location.bounds.h).toBeLessThanOrEqual(40);
      for (let y = location.bounds.y; y < location.bounds.y + location.bounds.h; y += 1) {
        for (let x = location.bounds.x; x < location.bounds.x + location.bounds.w; x += 1) {
          const tileKey = `${x},${y}`;
          expect(owned.has(tileKey)).toBe(false);
          owned.add(tileKey);
        }
      }
    }
    expect(art.walls.interior_tiles.every((tile) => !owned.has(key(tile)))).toBe(true);
  });
});

const unknownFieldCases: ReadonlyArray<readonly [string, ArtMutation]> = [
  ["root", (art) => { art["unknown"] = true; }],
  ["grid", (art) => { art["grid"]["unknown"] = true; }],
  ["palette", (art) => { art["palette"]["unknown"] = "#000000"; }],
  ["walls", (art) => { art["walls"]["unknown"] = true; }],
  ["wall pixel point", (art) => { art["walls"]["shadow_offset_px"]["unknown"] = 1; }],
  ["interior render", (art) => { art["walls"]["interior_render"]["unknown"] = true; }],
  ["outer wall", (art) => { art["walls"]["outer"][0]["unknown"] = true; }],
  ["position", (art) => { art["walls"]["interior_tiles"][0]["unknown"] = 1; }],
  ["door", (art) => { art["doors"][0]["unknown"] = true; }],
  ["door render", (art) => { art["door_render"]["unknown"] = true; }],
  ["floor", (art) => { art["floors"][0]["unknown"] = true; }],
  ["object art", (art) => { art["object_art"][0]["unknown"] = true; }],
  ["decor", (art) => { art["decor"][0]["unknown"] = true; }],
  ["pixel size", (art) => { art["decor"][0]["size_px"]["unknown"] = 1; }],
  ["lamp", (art) => { art["lamps"][0]["unknown"] = true; }],
  ["lamp radius", (art) => { art["lamps"][0]["radius_px"]["unknown"] = 1; }],
  ["window", (art) => { art["window"]["unknown"] = true; }],
  ["window span", (art) => { art["window"]["tile_span"]["unknown"] = true; }],
  ["daylight wash", (art) => { art["window"]["daylight_wash"]["unknown"] = true; }],
  ["lighting", (art) => { art["lighting"]["unknown"] = true; }],
  ["time band", (art) => { art["lighting"]["time_bands"][0]["unknown"] = true; }],
  ["lighting state", (art) => { art["lighting"]["states"][0]["unknown"] = true; }],
  ["focus", (art) => { art["lighting"]["focus"]["unknown"] = true; }],
  ["trace", (art) => { art["traces"][0]["unknown"] = true; }],
  ["trace source", (art) => { art["traces"][0]["source"]["expression"] = "run()"; }],
  ["trace state", (art) => { art["traces"][0]["states"][0]["unknown"] = true; }],
];

describe("scene-art structural parser", () => {
  it.each(unknownFieldCases)("rejects additional properties at the %s layer", (_label, mutate) => {
    const art = sceneArtDocument();
    mutate(art);
    const error = validationError(art);
    expect(error.issues.some((issue) => issue.validator === 1 && issue.message.includes("未知欄位"))).toBe(true);
    expect(error.message).toContain("場景美術資料無法載入");
  });

  it("rejects malformed colors, non-finite numbers, bad opacity, and non-positive sizes", () => {
    const mutations: ArtMutation[] = [
      (art) => { art["palette"]["info"] = "#12345"; },
      (art) => { art["grid"]["tile_size_reference_px"] = Number.POSITIVE_INFINITY; },
      (art) => { art["lamps"][0]["max_opacity"] = 1.01; },
      (art) => { art["decor"][0]["size_px"]["w"] = 0; },
    ];
    for (const mutate of mutations) {
      const art = sceneArtDocument();
      mutate(art);
      expect(() => parse(art)).toThrow(SceneArtValidationError);
    }
  });

  it.each([
    ["fractional start", "north", 0.5, 20],
    ["fractional end", "north", 0, 19.5],
    ["empty span", "north", 4, 4],
    ["reversed span", "north", 5, 4],
    ["north span beyond width", "north", 0, 21],
    ["south span beyond width", "south", 0, 21],
    ["east span beyond height", "east", 0, 13],
    ["west span beyond height", "west", 0, 13],
  ] as const)("rejects an outer wall with %s", (_label, side, start, end) => {
    const art = sceneArtDocument();
    art["walls"]["outer"][0] = {
      ...art["walls"]["outer"][0],
      side,
      start,
      end,
    };
    const error = validationError(art);
    expect(error.issues.some((issue) => issue.path.startsWith("$.walls.outer[0]"))).toBe(true);
  });
});

const semanticCases: ReadonlyArray<readonly [string, number, SemanticMutation]> = [
  ["version mismatch", 2, (art) => { art["content_version"] = "apt4.1"; }],
  ["out-of-bounds tile", 3, (art) => { art["decor"][0]["tile"]["x"] = 20; }],
  ["duplicate id", 4, (art) => { art["doors"][1]["door_id"] = art["doors"][0]["door_id"]; }],
  ["overlapping location", 5, (_art, world) => { world["scene"]["locations"][1]["bounds"] = { x: 0, y: 0, w: 4, h: 4 }; }],
  ["missing floor", 6, (art) => { art["floors"].pop(); }],
  ["footprint not blocked", 7, (art, world) => {
    const missing = art["object_art"][0]["footprint_tiles"][0];
    world["scene"]["grid"]["blocked_tiles"] = world["scene"]["grid"]["blocked_tiles"].filter(
      (tile: MutableJson) => tile["x"] !== missing["x"] || tile["y"] !== missing["y"],
    );
  }],
  ["unexplained blocked tile", 8, (_art, world) => { world["scene"]["grid"]["blocked_tiles"].push({ x: 0, y: 0 }); }],
  ["capacity seat mismatch", 9, (art) => { art["object_art"].find((entry: MutableJson) => entry["object_id"] === "obj_dining_table")["stand_tiles"].pop(); }],
  ["disconnected walkable map", 11, (_art, world) => { world["scene"]["grid"]["blocked_tiles"].push({ x: 2, y: 4 }); }],
  ["blocked door", 12, (art, world) => { world["scene"]["grid"]["blocked_tiles"].push(structuredClone(art["doors"][0]["tile"])); }],
  ["one-way connects_to", 13, (_art, world) => { world["scene"]["locations"].find((entry: MutableJson) => entry["location_id"] === "loc_hall")["connects_to"] = []; }],
  ["wrong layer order", 14, (art) => { [art["layers"][0], art["layers"][1]] = [art["layers"][1], art["layers"][0]]; }],
  ["time-band gap", 15, (art) => { art["lighting"]["time_bands"][0]["start_minute"] = 361; }],
  ["palette drift", 16, (art) => { art["palette"]["info"] = "#000000"; }],
  ["trace with one state", 17, (art) => { art["traces"][0]["states"] = [art["traces"][0]["states"][0]]; }],
  ["animated rain without acceptance", 18, (art) => { art["window"]["rain_streaks_default_animated"] = true; }],
];

describe("scene-art cross-data validators", () => {
  it.each(semanticCases)("hard-fails %s through validator %i", (_label, validator, mutate) => {
    const art = sceneArtDocument();
    const world = worldConfigDocument();
    mutate(art, world);
    const error = validationError(art, world);
    expect(error.issues.some((issue) => issue.validator === validator)).toBe(true);
  });

  it("rejects an unknown scene/content pair before loading", () => {
    const world = worldConfigDocument();
    world["content_version"] = "apt9.9";
    expect(() => loadSceneArtFromSources(
      world as unknown as WorldConfig,
      [sceneArtDocument()],
    )).toThrow(/找不到 scene_id=.*content_version=apt9\.9/u);
  });

  it("names a missing scene template version explicitly", () => {
    const world = worldConfigDocument();
    world["content_version"] = "author-story.2";
    world["scene_template_version"] = "apt3.1";
    expect(() => loadSceneArtFromSources(
      world as unknown as WorldConfig,
      [sceneArtDocument()],
    )).toThrow(/找不到 scene_id=scn_apartment、scene_template_version=apt3\.1/u);
  });

  it("rejects a later seat when an earlier occupied seat blocks its only route", () => {
    const art = sceneArtDocument();
    const world = worldConfigDocument();
    const bench = art["object_art"].find((entry: MutableJson) => entry["object_id"] === "obj_entry_bench");
    bench["stand_tiles"] = [{ x: 2, y: 8 }, { x: 1, y: 9 }];

    const [firstSeat, laterSeat] = bench["stand_tiles"] as [
      { x: number; y: number },
      { x: number; y: number },
    ];
    expect(reachableTiles(world as unknown as WorldConfig).has(key(firstSeat))).toBe(true);
    expect(reachableTiles(world as unknown as WorldConfig).has(key(laterSeat))).toBe(true);
    expect(reachableTiles(world as unknown as WorldConfig, [key(firstSeat)]).has(key(laterSeat))).toBe(false);

    const error = validationError(art, world);
    expect(error.issues.every((issue) => issue.validator === 10)).toBe(true);
    expect(error.issues.some((issue) =>
      issue.validator === 10
      && issue.path.endsWith("stand_tiles[1]"))).toBe(true);
  });

  it("allows animated rain only with the explicit performance-acceptance flag", () => {
    const art = sceneArtDocument();
    art["window"]["rain_streaks_default_animated"] = true;
    expect(() => parseSceneArtV1(art, BUILT_IN_WORLD_CONFIG, {
      animatedRainPerformanceAccepted: true,
    })).not.toThrow();
  });
});

describe("animation registry", () => {
  it("contains every apt4.0 animation key", () => {
    expect(() => assertAnimationsAvailable(BUILT_IN_WORLD_CONFIG)).not.toThrow();
    expect([...ANIMATION_REGISTRY]).toEqual(expect.arrayContaining(["sleep", "work_desk", "wash"]));
  });

  it.each(["sleep", "work_desk", "wash"])("rejects content when %s is removed", (keyName) => {
    expect(ANIMATION_REGISTRY.delete(keyName)).toBe(true);
    try {
      expect(() => assertAnimationsAvailable(BUILT_IN_WORLD_CONFIG)).toThrow(new RegExp(keyName, "u"));
    } finally {
      ANIMATION_REGISTRY.add(keyName);
    }
  });
});
