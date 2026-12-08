import { describe, expect, it } from "vitest";

import type { CharacterProfile, WorldConfig } from "@cog/contracts";
import {
  BUILT_IN_PROFILES,
  BUILT_IN_WORLD_CONFIG,
  RunStartError,
  resolveInitialStarts,
  validateResolvedStarts,
  validateRunProfileReferences,
} from "@cog/engine";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function twoProfiles(): CharacterProfile[] {
  const profiles = clone(BUILT_IN_PROFILES.slice(0, 2));
  const first = profiles[0];
  const second = profiles[1];
  if (first === undefined || second === undefined) throw new Error("Expected two built-in profiles.");
  first.character_id = "chr_a";
  first.name = "A";
  first.backstory_facts = [];
  first.secrets = [];
  second.character_id = "chr_b";
  second.name = "B";
  second.backstory_facts = [];
  second.secrets = [];
  return profiles;
}

function genericWorld(): WorldConfig {
  const world = clone(BUILT_IN_WORLD_CONFIG);
  return {
    ...world,
    world_id: "wld_start_example",
    content_version: "custom.1",
    scene: {
      scene_id: "scn_start_example",
      grid: { width: 6, height: 4, blocked_tiles: [] },
      locations: [
        {
          location_id: "loc_bedroom",
          name: "Bedroom",
          bounds: { x: 1, y: 1, w: 1, h: 1 },
          connects_to: ["loc_shared"],
          room_kind: "bedroom",
        },
        {
          location_id: "loc_shared",
          name: "Shared",
          bounds: { x: 3, y: 1, w: 2, h: 1 },
          connects_to: ["loc_bedroom"],
          room_kind: "shared",
        },
      ],
      objects: [],
    },
    items: [],
    initial_relationships: [],
    event_deck: [],
  } as unknown as WorldConfig;
}

function expectStartError(task: () => unknown, issue: RunStartError["issue"], pointer: string): void {
  try {
    task();
    throw new Error("Expected start resolution to fail.");
  } catch (error) {
    expect(error).toBeInstanceOf(RunStartError);
    expect(error).toMatchObject({ issue, requestPointer: pointer });
  }
}

describe("create-run start allocation", () => {
  it("reserves specified rooms before deterministically filling unspecified profiles", () => {
    const profiles = twoProfiles();
    const world = genericWorld();

    expect(resolveInitialStarts(world, profiles, [
      { character_id: "chr_b", location_id: "loc_bedroom" },
    ])).toEqual([
      { character_id: "chr_a", location_id: "loc_shared", position: { x: 3, y: 1 } },
      { character_id: "chr_b", location_id: "loc_bedroom", position: { x: 1, y: 1 } },
    ]);

    expect(resolveInitialStarts(world, profiles, [
      { character_id: "chr_b", location_id: "loc_shared" },
      { character_id: "chr_a", location_id: "loc_shared" },
    ])).toEqual([
      { character_id: "chr_a", location_id: "loc_shared", position: { x: 3, y: 1 } },
      { character_id: "chr_b", location_id: "loc_shared", position: { x: 4, y: 1 } },
    ]);
  });

  it("treats object anchors as blocked even when blocked_tiles omits them", () => {
    const profiles = twoProfiles();
    const world = genericWorld();
    world.scene.locations = [{
      location_id: "loc_shared",
      name: "Shared",
      bounds: { x: 1, y: 1, w: 3, h: 1 },
      connects_to: [],
      room_kind: "shared",
    }];
    const furniture = clone(BUILT_IN_WORLD_CONFIG.scene.objects[0]);
    if (furniture === undefined) throw new Error("Expected built-in furniture.");
    furniture.object_id = "obj_furniture";
    furniture.location_id = "loc_shared";
    furniture.tile = { x: 1, y: 1 };
    world.scene.objects = [furniture];

    expect(resolveInitialStarts(world, profiles, [
      { character_id: "chr_a", location_id: "loc_shared" },
      { character_id: "chr_b", location_id: "loc_shared" },
    ])).toEqual([
      { character_id: "chr_a", location_id: "loc_shared", position: { x: 2, y: 1 } },
      { character_id: "chr_b", location_id: "loc_shared", position: { x: 3, y: 1 } },
    ]);
  });

  it("validates complete imported starts without reallocating their tiles", () => {
    const profiles = twoProfiles();
    const world = genericWorld();
    const valid = [
      { character_id: "chr_a", location_id: "loc_bedroom", position: { x: 1, y: 1 } },
      { character_id: "chr_b", location_id: "loc_shared", position: { x: 3, y: 1 } },
    ];
    expect(() => validateResolvedStarts(world, profiles, valid)).not.toThrow();

    expectStartError(
      () => validateResolvedStarts(world, profiles, valid.slice(0, 1)),
      "START_CHARACTER_MISSING",
      "/initial_starts",
    );
    expectStartError(
      () => validateResolvedStarts(world, profiles, [
        valid[0]!,
        { character_id: "chr_a", location_id: "loc_shared", position: { x: 3, y: 1 } },
      ]),
      "START_CHARACTER_DUPLICATE",
      "/initial_starts/1",
    );
    expectStartError(
      () => validateResolvedStarts(world, profiles, [
        valid[0]!,
        { character_id: "chr_b", location_id: "loc_shared", position: { x: 2, y: 1 } },
      ]),
      "START_POSITION_INVALID",
      "/initial_starts/1",
    );
    expectStartError(
      () => validateResolvedStarts(world, profiles, [
        valid[0]!,
        { character_id: "chr_b", location_id: "loc_bedroom", position: { x: 1, y: 1 } },
      ]),
      "ROOM_OCCUPIED",
      "/initial_starts/1",
    );
  });

  it("rejects out-of-grid rooms and conflicting known-template room kinds", () => {
    const profiles = twoProfiles();
    const outside = genericWorld();
    const outsideRoom = outside.scene.locations[1];
    if (outsideRoom === undefined) throw new Error("Expected shared room.");
    outsideRoom.bounds = { x: 5, y: 1, w: 2, h: 1 };
    expectStartError(
      () => resolveInitialStarts(outside, profiles, [
        { character_id: "chr_a", location_id: "loc_shared" },
      ]),
      "LOCATION_BOUNDS",
      "/world_config/scene/locations/1",
    );

    const known = clone(BUILT_IN_WORLD_CONFIG);
    const knownRoom = known.scene.locations[0];
    if (knownRoom === undefined) throw new Error("Expected built-in bedroom.");
    knownRoom.room_kind = "shared";
    expectStartError(
      () => resolveInitialStarts(known, clone(BUILT_IN_PROFILES), [
        { character_id: "chr_xiaoqing", location_id: "loc_room_xiaoqing" },
      ]),
      "ROOM_KIND_CONFLICT",
      "/world_config/scene/locations/0",
    );
  });

  it("validates character, relationship, then fact uniqueness in the specified order", () => {
    const world = genericWorld();
    const duplicateCharacters = twoProfiles();
    const duplicate = duplicateCharacters[1];
    if (duplicate === undefined) throw new Error("Expected second profile.");
    duplicate.character_id = "chr_a";
    world.initial_relationships = [{
      from_id: "chr_missing",
      to_id: "chr_missing",
      affinity: 0,
      trust: 0,
      familiarity: 0,
      labels: [],
      last_change_event_ids: [],
    }];
    expectStartError(
      () => validateRunProfileReferences(world, duplicateCharacters),
      "DUPLICATE_CHARACTER",
      "/profiles/1",
    );

    const validCharacters = twoProfiles();
    expectStartError(
      () => validateRunProfileReferences(world, validCharacters),
      "INVALID_RELATIONSHIP",
      "/world_config/initial_relationships/0",
    );

    world.initial_relationships = [];
    const first = validCharacters[0];
    const second = validCharacters[1];
    if (first === undefined || second === undefined) throw new Error("Expected two profiles.");
    first.backstory_facts = [{ fact_id: "fact_same", text: "one" }];
    second.secrets = [{ fact_id: "fact_same", text: "two" }];
    expectStartError(
      () => validateRunProfileReferences(world, validCharacters),
      "DUPLICATE_FACT",
      "/profiles/1/secrets/0",
    );
  });
});
