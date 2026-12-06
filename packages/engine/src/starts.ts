import type {
  CharacterProfile,
  ResolvedStart,
  Start,
  WorldConfig,
} from "@cog/contracts";

import { isStaticWalkable, positionKey, staticGridForWorldConfig } from "./movement.js";
import { BUILT_IN_ROOM_KINDS, type RoomKind } from "./sample.js";

export type RunStartIssue =
  | "DUPLICATE_CHARACTER"
  | "INVALID_RELATIONSHIP"
  | "DUPLICATE_FACT"
  | "LOCATION_BOUNDS"
  | "ROOM_KIND_CONFLICT"
  | "START_CHARACTER_UNKNOWN"
  | "START_LOCATION_UNKNOWN"
  | "START_CHARACTER_DUPLICATE"
  | "START_CHARACTER_MISSING"
  | "START_POSITION_INVALID"
  | "ROOM_OCCUPIED"
  | "NO_FREE_TILE";

/** A semantic create-run failure that maps to request_issue.FIELD_COMBINATION. */
export class RunStartError extends Error {
  readonly issue: RunStartIssue;
  readonly requestPointer: string;

  constructor(issue: RunStartIssue, requestPointer: string) {
    super(issue + " at " + requestPointer);
    this.name = "RunStartError";
    this.issue = issue;
    this.requestPointer = requestPointer;
  }
}

function reject(issue: RunStartIssue, requestPointer: string): never {
  throw new RunStartError(issue, requestPointer);
}

/** Checks the cross-row invariants that JSON Schema cannot express. */
export function validateRunProfileReferences(
  worldConfig: WorldConfig,
  profiles: readonly CharacterProfile[],
): void {
  const characterIds = new Set<string>();
  for (let index = 0; index < profiles.length; index += 1) {
    const characterId = profiles[index]?.character_id;
    if (characterId === undefined || characterIds.has(characterId)) {
      reject("DUPLICATE_CHARACTER", "/profiles/" + index);
    }
    characterIds.add(characterId);
  }

  for (let index = 0; index < worldConfig.initial_relationships.length; index += 1) {
    const relationship = worldConfig.initial_relationships[index];
    if (relationship === undefined ||
        relationship.from_id === relationship.to_id ||
        !characterIds.has(relationship.from_id) ||
        !characterIds.has(relationship.to_id)) {
      reject("INVALID_RELATIONSHIP", "/world_config/initial_relationships/" + index);
    }
  }

  const factIds = new Set<string>();
  for (let profileIndex = 0; profileIndex < profiles.length; profileIndex += 1) {
    const profile = profiles[profileIndex];
    if (profile === undefined) continue;
    const groups = [
      ["backstory_facts", profile.backstory_facts] as const,
      ["secrets", profile.secrets] as const,
    ];
    for (const [field, facts] of groups) {
      for (let factIndex = 0; factIndex < facts.length; factIndex += 1) {
        const factId = facts[factIndex]?.fact_id;
        if (factId === undefined || factIds.has(factId)) {
          reject(
            "DUPLICATE_FACT",
            "/profiles/" + profileIndex + "/" + field + "/" + factIndex,
          );
        }
        factIds.add(factId);
      }
    }
  }
}

interface RoomInfo {
  readonly kind: RoomKind | undefined;
  readonly tiles: readonly { readonly x: number; readonly y: number }[];
}

function roomCatalog(worldConfig: WorldConfig): Readonly<Record<string, RoomKind>> | undefined {
  const sceneTemplateVersion = worldConfig.scene_template_version ?? worldConfig.content_version;
  const catalog = BUILT_IN_ROOM_KINDS[sceneTemplateVersion as keyof typeof BUILT_IN_ROOM_KINDS];
  return catalog?.sceneId === worldConfig.scene.scene_id ? catalog.locations : undefined;
}

function roomsFor(worldConfig: WorldConfig): ReadonlyMap<string, RoomInfo> {
  const grid = staticGridForWorldConfig(worldConfig);
  const catalog = roomCatalog(worldConfig);
  const rooms = new Map<string, RoomInfo>();
  for (let index = 0; index < worldConfig.scene.locations.length; index += 1) {
    const location = worldConfig.scene.locations[index];
    if (location === undefined) continue;
    const { bounds } = location;
    if (bounds.x < 0 || bounds.y < 0 ||
        bounds.x + bounds.w > grid.width || bounds.y + bounds.h > grid.height) {
      reject("LOCATION_BOUNDS", "/world_config/scene/locations/" + index);
    }
    const knownKind = catalog?.[location.location_id];
    if (knownKind !== undefined && location.room_kind !== undefined && location.room_kind !== knownKind) {
      reject("ROOM_KIND_CONFLICT", "/world_config/scene/locations/" + index);
    }
    const tiles: Array<{ x: number; y: number }> = [];
    for (let y = bounds.y; y < bounds.y + bounds.h; y += 1) {
      for (let x = bounds.x; x < bounds.x + bounds.w; x += 1) {
        const position = { x, y };
        if (isStaticWalkable(grid, position)) tiles.push(position);
      }
    }
    rooms.set(location.location_id, {
      kind: knownKind ?? location.room_kind,
      tiles,
    });
  }
  return rooms;
}

function genericLegacyDefaults(
  worldConfig: WorldConfig,
  profiles: readonly CharacterProfile[],
): ResolvedStart[] {
  const firstLocation = worldConfig.scene.locations[0];
  if (firstLocation === undefined) return [];
  // This intentionally mirrors the old initializer: object anchors were not
  // considered here. resolveInitialStarts will reject a preferred tile that is
  // not walkable under the new, shared static-grid rule.
  const blocked = new Set(worldConfig.scene.grid.blocked_tiles.map(positionKey));
  const positions: Array<{ x: number; y: number }> = [];
  for (let y = firstLocation.bounds.y; y < firstLocation.bounds.y + firstLocation.bounds.h; y += 1) {
    for (let x = firstLocation.bounds.x; x < firstLocation.bounds.x + firstLocation.bounds.w; x += 1) {
      if (!blocked.has(positionKey({ x, y }))) positions.push({ x, y });
    }
  }
  return profiles.flatMap((profile, index) => {
    const position = positions[index];
    return position === undefined
      ? []
      : [{ character_id: profile.character_id, location_id: firstLocation.location_id, position }];
  });
}

/**
 * Resolves a partial starts request. Specified rooms are reserved first in
 * profile order; remaining profiles try their legacy start, then locations and
 * tiles in stable input/y/x order.
 */
export function resolveInitialStarts(
  worldConfig: WorldConfig,
  profiles: readonly CharacterProfile[],
  requestedStarts: readonly Start[],
  legacyDefaults: readonly ResolvedStart[] = genericLegacyDefaults(worldConfig, profiles),
): ResolvedStart[] {
  validateRunProfileReferences(worldConfig, profiles);
  const rooms = roomsFor(worldConfig);
  const profileIds = new Set(profiles.map((profile) => profile.character_id));
  const requestedByCharacter = new Map<string, { readonly start: Start; readonly index: number }>();

  for (let index = 0; index < requestedStarts.length; index += 1) {
    const start = requestedStarts[index];
    if (start === undefined) continue;
    if (!profileIds.has(start.character_id)) {
      reject("START_CHARACTER_UNKNOWN", "/starts/" + index);
    }
    if (!rooms.has(start.location_id)) {
      reject("START_LOCATION_UNKNOWN", "/starts/" + index);
    }
    if (requestedByCharacter.has(start.character_id)) {
      reject("START_CHARACTER_DUPLICATE", "/starts/" + index);
    }
    requestedByCharacter.set(start.character_id, { start, index });
  }

  const usedTiles = new Set<string>();
  const occupantsByRoom = new Map<string, number>();
  const resolved = new Map<string, ResolvedStart>();
  const roomCanAccept = (locationId: string): boolean => {
    const room = rooms.get(locationId);
    if (room === undefined) return false;
    return room.kind === "shared" || (occupantsByRoom.get(locationId) ?? 0) === 0;
  };
  const place = (characterId: string, locationId: string, position: { x: number; y: number }): void => {
    usedTiles.add(positionKey(position));
    occupantsByRoom.set(locationId, (occupantsByRoom.get(locationId) ?? 0) + 1);
    resolved.set(characterId, { character_id: characterId, location_id: locationId, position: { ...position } });
  };
  const firstFreeTile = (locationId: string): { x: number; y: number } | undefined =>
    rooms.get(locationId)?.tiles.find((tile) => !usedTiles.has(positionKey(tile)));

  for (const profile of profiles) {
    const requested = requestedByCharacter.get(profile.character_id);
    if (requested === undefined) continue;
    if (!roomCanAccept(requested.start.location_id)) {
      reject("ROOM_OCCUPIED", "/starts/" + requested.index);
    }
    const tile = firstFreeTile(requested.start.location_id);
    if (tile === undefined) reject("NO_FREE_TILE", "/starts/" + requested.index);
    place(profile.character_id, requested.start.location_id, tile);
  }

  const defaults = new Map(legacyDefaults.map((entry) => [entry.character_id, entry]));
  for (let profileIndex = 0; profileIndex < profiles.length; profileIndex += 1) {
    const profile = profiles[profileIndex];
    if (profile === undefined || resolved.has(profile.character_id)) continue;
    const preferred = defaults.get(profile.character_id);
    if (preferred !== undefined) {
      const room = rooms.get(preferred.location_id);
      const isRoomTile = room?.tiles.some((tile) =>
        tile.x === preferred.position.x && tile.y === preferred.position.y) ?? false;
      if (isRoomTile && roomCanAccept(preferred.location_id) &&
          !usedTiles.has(positionKey(preferred.position))) {
        place(profile.character_id, preferred.location_id, preferred.position);
        continue;
      }
    }

    let placed = false;
    for (const location of worldConfig.scene.locations) {
      if (!roomCanAccept(location.location_id)) continue;
      const tile = firstFreeTile(location.location_id);
      if (tile === undefined) continue;
      place(profile.character_id, location.location_id, tile);
      placed = true;
      break;
    }
    if (!placed) reject("NO_FREE_TILE", "/profiles/" + profileIndex);
  }

  return profiles.map((profile) => {
    const start = resolved.get(profile.character_id);
    if (start === undefined) reject("NO_FREE_TILE", "/profiles/0");
    return start;
  });
}

/**
 * Validates the fully resolved starts carried by a 1.1 save. Unlike
 * resolveInitialStarts, this never allocates or repairs a tile: imported
 * evidence must already name exactly one statically walkable tile for every
 * character in the run.
 */
export function validateResolvedStarts(
  worldConfig: WorldConfig,
  profiles: readonly CharacterProfile[],
  resolvedStarts: readonly ResolvedStart[],
): void {
  validateRunProfileReferences(worldConfig, profiles);
  const rooms = roomsFor(worldConfig);
  const profileIds = new Set(profiles.map((profile) => profile.character_id));
  const startsByCharacter = new Map<string, number>();
  const occupantsByRoom = new Map<string, number>();
  const occupiedRoomTiles = new Set<string>();

  for (let index = 0; index < resolvedStarts.length; index += 1) {
    const start = resolvedStarts[index];
    if (start === undefined) continue;
    const pointer = "/initial_starts/" + index;
    if (!profileIds.has(start.character_id)) {
      reject("START_CHARACTER_UNKNOWN", pointer);
    }
    if (startsByCharacter.has(start.character_id)) {
      reject("START_CHARACTER_DUPLICATE", pointer);
    }
    startsByCharacter.set(start.character_id, index);

    const room = rooms.get(start.location_id);
    if (room === undefined) reject("START_LOCATION_UNKNOWN", pointer);
    if (!room.tiles.some((tile) =>
      tile.x === start.position.x && tile.y === start.position.y)) {
      reject("START_POSITION_INVALID", pointer);
    }

    const occupants = occupantsByRoom.get(start.location_id) ?? 0;
    if (room.kind !== "shared" && occupants > 0) {
      reject("ROOM_OCCUPIED", pointer);
    }
    const roomTile = start.location_id + ":" + positionKey(start.position);
    if (occupiedRoomTiles.has(roomTile)) {
      reject("START_POSITION_INVALID", pointer);
    }
    occupiedRoomTiles.add(roomTile);
    occupantsByRoom.set(start.location_id, occupants + 1);
  }

  for (const profile of profiles) {
    if (!startsByCharacter.has(profile.character_id)) {
      reject("START_CHARACTER_MISSING", "/initial_starts");
    }
  }
}

export function resolvedStartsFromState(
  characters: readonly {
    readonly character_id: string;
    readonly location_id: string;
    readonly position: { readonly x: number; readonly y: number };
  }[],
): ResolvedStart[] {
  return characters.map((character) => ({
    character_id: character.character_id,
    location_id: character.location_id,
    position: { ...character.position },
  }));
}
