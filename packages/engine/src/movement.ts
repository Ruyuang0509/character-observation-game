import type { CharacterState, Position, WorldConfig } from "@cog/contracts";

import { findPath, type GridMap } from "./pathfinding.js";
import type { MutableEngineState } from "./mutations.js";
import type { EngineState, InFlightAction } from "./types.js";

export function positionKey(position: Position): string {
  return position.x + "," + position.y;
}

export function samePosition(left: Position, right: Position): boolean {
  return left.x === right.x && left.y === right.y;
}

/** The single static movement grid used by offers, validation, routines and walking. */
export function staticGridForWorldConfig(worldConfig: WorldConfig): GridMap {
  const blocked = new Map<string, Position>();
  for (const tile of worldConfig.scene.grid.blocked_tiles) {
    blocked.set(positionKey(tile), { ...tile });
  }
  // Object anchors are furniture even when older/custom content forgot to repeat
  // the anchor in blocked_tiles. Additional footprint tiles remain represented by
  // blocked_tiles because ObjectDef intentionally has no rendering footprint.
  for (const object of worldConfig.scene.objects) {
    blocked.set(positionKey(object.tile), { ...object.tile });
  }
  return {
    width: worldConfig.scene.grid.width,
    height: worldConfig.scene.grid.height,
    blocked: [...blocked.values()],
  };
}

/** The single static movement grid used by offers, validation, routines and walking. */
export function staticGridFor(state: EngineState): GridMap {
  return staticGridForWorldConfig(state.worldConfig);
}

export function isStaticWalkable(grid: GridMap, position: Position): boolean {
  return position.x >= 0 && position.y >= 0 &&
    position.x < grid.width && position.y < grid.height &&
    !grid.blocked.some((tile) => samePosition(tile, position));
}

export function positionInLocation(
  state: EngineState,
  position: Position,
  locationId: string,
): boolean {
  const location = state.worldConfig.scene.locations.find((entry) => entry.location_id === locationId);
  return location !== undefined &&
    position.x >= location.bounds.x &&
    position.y >= location.bounds.y &&
    position.x < location.bounds.x + location.bounds.w &&
    position.y < location.bounds.y + location.bounds.h;
}

function comparePath(left: readonly Position[], right: readonly Position[]): number {
  const leftEnd = left[left.length - 1];
  const rightEnd = right[right.length - 1];
  return left.length - right.length ||
    (leftEnd?.y ?? 0) - (rightEnd?.y ?? 0) ||
    (leftEnd?.x ?? 0) - (rightEnd?.x ?? 0);
}

export function pathToLocation(
  state: EngineState,
  actor: CharacterState,
  locationId: string,
): Position[] | null {
  const location = state.worldConfig.scene.locations.find((entry) => entry.location_id === locationId);
  if (location === undefined) return null;
  const grid = staticGridFor(state);
  const candidates: Position[][] = [];
  for (let y = location.bounds.y; y < location.bounds.y + location.bounds.h; y += 1) {
    for (let x = location.bounds.x; x < location.bounds.x + location.bounds.w; x += 1) {
      const path = findPath(grid, actor.position, { x, y });
      if (path !== null) candidates.push(path);
    }
  }
  candidates.sort(comparePath);
  return candidates[0] ?? null;
}

/** Static, in-location use positions next to an object. Capacity limits users, not transit. */
export function objectSeatTiles(state: EngineState, objectId: string): Position[] {
  const object = state.worldConfig.scene.objects.find((entry) => entry.object_id === objectId);
  if (object === undefined) return [];
  const grid = staticGridFor(state);
  return [
    { x: object.tile.x, y: object.tile.y - 1 },
    { x: object.tile.x - 1, y: object.tile.y },
    { x: object.tile.x + 1, y: object.tile.y },
    { x: object.tile.x, y: object.tile.y + 1 },
  ]
    .filter((tile) => isStaticWalkable(grid, tile) &&
      positionInLocation(state, tile, object.location_id))
    .sort((left, right) => left.y - right.y || left.x - right.x);
}

export function pathToObjectSeat(
  state: EngineState,
  start: Position,
  objectId: string,
): Position[] | null {
  const grid = staticGridFor(state);
  const paths = objectSeatTiles(state, objectId)
    .map((seat) => findPath(grid, start, seat))
    .filter((path): path is Position[] => path !== null)
    .sort(comparePath);
  return paths[0] ?? null;
}

export function occupiedTilesAtCommit(state: EngineState, actorId: string): string[] {
  return [...new Set(state.world.characters
    .filter((character) => character.character_id !== actorId && character.status !== "away")
    .map((character) => positionKey(character.position)))].sort();
}

export function isOccupiedByOther(
  state: EngineState,
  actorId: string,
  position: Position,
): boolean {
  return state.world.characters.some((character) =>
    character.character_id !== actorId &&
    character.status !== "away" &&
    samePosition(character.position, position));
}

function actionReservedTile(action: InFlightAction): Position | null {
  // Undefined is an old save. Its destination was the implicit reservation.
  return action.reservedTile === undefined ? action.destination : action.reservedTile;
}

interface ReservationEntry {
  readonly actorId: string;
  readonly tile: Position;
  readonly startedTick: number;
}

function reservationEntries(state: EngineState): ReservationEntry[] {
  return Object.entries(state.runtime.inFlight).flatMap(([actorId, action]) => {
    const tile = actionReservedTile(action);
    if (tile === null) return [];
    const startedTick = action.reservationStartedTick ?? state.world.characters.find((entry) =>
      entry.character_id === actorId)?.current_action?.started_tick ?? Number.MAX_SAFE_INTEGER;
    return [{ actorId, tile, startedTick }];
  });
}

export function tileReservationOwner(state: EngineState, tile: Position): string | undefined {
  return reservationEntries(state)
    .filter((entry) => samePosition(entry.tile, tile))
    .sort((left, right) => left.startedTick - right.startedTick ||
      left.actorId.localeCompare(right.actorId))[0]?.actorId;
}

export function isReservedByOther(
  state: EngineState,
  actorId: string,
  tile: Position,
): boolean {
  const owner = tileReservationOwner(state, tile);
  return owner !== undefined && owner !== actorId;
}

function affordanceCapacity(state: EngineState, action: InFlightAction): number {
  if (action.output.action_type !== "interact_with") return 0;
  const object = state.worldConfig.scene.objects.find((entry) =>
    entry.object_id === action.output.target_id);
  return object?.affordances.find((entry) =>
    entry.affordance_id === action.output.affordance_id)?.capacity ?? 0;
}

/**
 * Resolves provisional same-tick claims without RNG. Older claims remain first;
 * claims made on the same tick are ordered by ascending character id.
 */
export function reconcileReservations(draft: MutableEngineState): void {
  let inFlight = { ...draft.runtime.inFlight };

  for (const object of draft.world.objects) {
    const contenders = Object.entries(inFlight)
      .filter(([, action]) =>
        action.output.action_type === "interact_with" &&
        action.output.target_id === object.object_id)
      .map(([actorId, action]) => ({
        actorId,
        action,
        startedTick: action.reservationStartedTick ?? draft.world.characters.find((entry) =>
          entry.character_id === actorId)?.current_action?.started_tick ?? Number.MAX_SAFE_INTEGER,
      }))
      .sort((left, right) => left.startedTick - right.startedTick ||
        left.actorId.localeCompare(right.actorId));
    if (contenders.length === 0) continue;

    const contenderIds = new Set(contenders.map((entry) => entry.actorId));
    const fixedOccupants = object.occupied_by.filter((actorId) => !contenderIds.has(actorId));
    const winners: string[] = [];
    for (const contender of contenders) {
      const capacity = affordanceCapacity(draft, contender.action);
      if (fixedOccupants.length + winners.length < capacity) winners.push(contender.actorId);
    }
    const winnerSet = new Set(winners);
    for (const contender of contenders) {
      const won = winnerSet.has(contender.actorId);
      inFlight[contender.actorId] = {
        ...contender.action,
        reservedObjectIds: won ? [object.object_id] : [],
        ...(won ? {} : { reservedTile: null }),
      };
    }
    const occupiedBy = [...fixedOccupants, ...winners] as typeof object.occupied_by;
    if (JSON.stringify(occupiedBy) !== JSON.stringify(object.occupied_by)) {
      draft.world = {
        ...draft.world,
        objects: draft.world.objects.map((entry) =>
          entry.object_id === object.object_id
            ? { ...entry, entity_version: entry.entity_version + 1, occupied_by: occupiedBy }
            : entry),
      };
    }
  }

  const groups = new Map<string, ReservationEntry[]>();
  for (const [actorId, action] of Object.entries(inFlight)) {
    const tile = actionReservedTile(action);
    if (tile === null) continue;
    const startedTick = action.reservationStartedTick ?? draft.world.characters.find((entry) =>
      entry.character_id === actorId)?.current_action?.started_tick ?? Number.MAX_SAFE_INTEGER;
    const key = positionKey(tile);
    groups.set(key, [...(groups.get(key) ?? []), { actorId, tile, startedTick }]);
  }
  for (const entries of groups.values()) {
    entries.sort((left, right) => left.startedTick - right.startedTick ||
      left.actorId.localeCompare(right.actorId));
    for (const loser of entries.slice(1)) {
      const action = inFlight[loser.actorId];
      if (action !== undefined) inFlight[loser.actorId] = { ...action, reservedTile: null };
    }
  }
  draft.runtime = { ...draft.runtime, inFlight };
}

function staticDistances(grid: GridMap, origin: Position): Map<string, number> {
  const distances = new Map<string, number>([[positionKey(origin), 0]]);
  const queue: Position[] = [{ ...origin }];
  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    if (current === undefined) continue;
    const distance = distances.get(positionKey(current)) ?? 0;
    const neighbors = [
      { x: current.x, y: current.y - 1 },
      { x: current.x - 1, y: current.y },
      { x: current.x + 1, y: current.y },
      { x: current.x, y: current.y + 1 },
    ];
    for (const neighbor of neighbors) {
      const key = positionKey(neighbor);
      if (distances.has(key) || !isStaticWalkable(grid, neighbor)) continue;
      distances.set(key, distance + 1);
      queue.push(neighbor);
    }
  }
  return distances;
}

export interface DestinationChoice {
  readonly destination: Position;
  readonly path: Position[];
}

/** Nearest free final tile, ordered exactly by (static BFS steps, y, x). */
export function nearestAvailableDestination(
  state: EngineState,
  actorId: string,
  action: InFlightAction,
): DestinationChoice | null {
  const actor = state.world.characters.find((entry) => entry.character_id === actorId);
  if (actor === undefined) return null;
  if (
    action.output.action_type === "interact_with" &&
    !action.reservedObjectIds.includes(action.output.target_id)
  ) return null;

  const grid = staticGridFor(state);
  const original = action.originalDestination ?? action.destination;
  const distances = staticDistances(grid, original);
  const candidates: Position[] = action.output.action_type === "interact_with"
    ? objectSeatTiles(state, action.output.target_id)
    : (() => {
        const result: Position[] = [];
        for (let y = 0; y < grid.height; y += 1) {
          for (let x = 0; x < grid.width; x += 1) {
            const tile = { x, y };
            if (isStaticWalkable(grid, tile) &&
                positionInLocation(state, tile, action.targetLocationId)) result.push(tile);
          }
        }
        return result;
      })();

  candidates.sort((left, right) =>
    (distances.get(positionKey(left)) ?? Number.POSITIVE_INFINITY) -
      (distances.get(positionKey(right)) ?? Number.POSITIVE_INFINITY) ||
    left.y - right.y || left.x - right.x);
  for (const candidate of candidates) {
    if (!distances.has(positionKey(candidate)) ||
        isOccupiedByOther(state, actorId, candidate) ||
        isReservedByOther(state, actorId, candidate)) continue;
    const path = findPath(grid, actor.position, candidate);
    if (path !== null) return { destination: { ...candidate }, path };
  }
  return null;
}

export function movementReservationSnapshot(state: EngineState): Record<string, unknown> {
  return Object.fromEntries(Object.entries(state.runtime.inFlight)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([actorId, action]) => [actorId, {
      tile: actionReservedTile(action),
      objects: [...action.reservedObjectIds],
    }]));
}
