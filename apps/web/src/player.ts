import type { CommittedEvent, Position, WorldState } from "@cog/contracts";
import { pathIndexAtTick } from "@cog/engine";

export { pathIndexAtTick } from "@cog/engine";

export interface DisplayObjectState {
  readonly object_id: string;
  readonly occupied_by: readonly string[];
}

export interface DisplayItemState {
  readonly item_id: string;
  readonly holder: {
    readonly kind: "character" | "object" | "location" | "consumed";
    readonly id: string;
  };
}

export interface DisplayProjection {
  readonly simTick: number;
  readonly renderedPositions: Readonly<Record<string, Position>>;
  readonly objects: readonly DisplayObjectState[];
  readonly items: readonly DisplayItemState[];
  readonly environment: {
    readonly weather: WorldState["environment"]["weather"];
  };
}

export interface PlayerSnapshot extends DisplayProjection {
  readonly displayed: readonly CommittedEvent[];
  readonly displayTick: number;
}

interface MovementPath {
  readonly path: readonly Position[];
  readonly startedTick: number;
  readonly endTick: number;
  readonly ticksPerTile?: number;
}

interface MutableDisplayProjection {
  simTick: number;
  readonly positions: Record<string, Position>;
  readonly objects: Map<string, string[]>;
  readonly items: Map<string, DisplayItemState["holder"]>;
  weather: WorldState["environment"]["weather"];
  readonly latestMovement: Map<string, MovementPath>;
}

type InitialDisplayState = WorldState | Readonly<Record<string, Position>>;

const WEATHER_VALUES = new Set<WorldState["environment"]["weather"]>([
  "clear", "cloudy", "rain", "storm", "hot", "cold",
]);

function movementPath(event: CommittedEvent): MovementPath | null {
  const rawPath = event.payload["path"];
  const rawEndTick = event.payload["end_tick"];
  const rawTicksPerTile = event.payload["ticks_per_tile"];
  if (!Array.isArray(rawPath) || !Number.isInteger(rawEndTick)) return null;
  const path = rawPath.filter((point): point is Position =>
    typeof point === "object" && point !== null &&
    Number.isInteger((point as Position).x) && Number.isInteger((point as Position).y));
  if (path.length === 0) return null;
  return {
    path,
    startedTick: event.tick,
    endTick: rawEndTick as number,
    ...(typeof rawTicksPerTile === "number" && Number.isFinite(rawTicksPerTile) && rawTicksPerTile > 0
      ? { ticksPerTile: rawTicksPerTile }
      : {}),
  };
}

function samePath(left: readonly Position[], right: readonly Position[]): boolean {
  return left.length === right.length && left.every((point, index) => {
    const other = right[index];
    return other !== undefined && point.x === other.x && point.y === other.y;
  });
}

function activeMovement(
  character: WorldState["characters"][number],
  displayedPrefix: readonly CommittedEvent[],
): MovementPath | null {
  const action = character.current_action;
  if (action?.path === undefined || action.path.length === 0) return null;

  let ticksPerTile: number | undefined;
  for (let index = displayedPrefix.length - 1; index >= 0; index -= 1) {
    const event = displayedPrefix[index];
    if (event === undefined || event.actor_id !== character.character_id) continue;
    const candidate = movementPath(event);
    if (candidate === null || candidate.startedTick !== action.started_tick ||
        candidate.endTick !== action.end_tick || !samePath(candidate.path, action.path)) continue;
    ticksPerTile = candidate.ticksPerTile;
    break;
  }

  return {
    path: action.path.map((point) => ({ ...point })),
    startedTick: action.started_tick,
    endTick: action.end_tick,
    ...(ticksPerTile === undefined ? {} : { ticksPerTile }),
  };
}

function displayTickForCheckpoint(
  state: WorldState,
  displayedPrefix: readonly CommittedEvent[],
): number {
  if (displayedPrefix.length === 0) return state.sim_tick;
  return displayedPrefix.reduce((latest, event) => Math.max(latest, event.tick),
    displayedPrefix[0]?.tick ?? state.sim_tick);
}

function isWorldState(value: InitialDisplayState): value is WorldState {
  return "sim_tick" in value && "characters" in value && Array.isArray(value.characters);
}

function createMutableProjection(
  initial: InitialDisplayState,
  initialTick: number,
): MutableDisplayProjection {
  if (!isWorldState(initial)) {
    return {
      simTick: initialTick,
      positions: Object.fromEntries(
        Object.entries(initial).map(([id, position]) => [id, { ...position }]),
      ),
      objects: new Map(),
      items: new Map(),
      weather: "clear",
      latestMovement: new Map(),
    };
  }
  return {
    simTick: initial.sim_tick,
    positions: Object.fromEntries(initial.characters.map((character) => [
      character.character_id,
      { ...character.position },
    ])),
    objects: new Map(initial.objects.map((object) => [
      object.object_id,
      [...object.occupied_by],
    ])),
    items: new Map(initial.items.map((item) => [
      item.item_id,
      { ...item.holder },
    ])),
    weather: initial.environment.weather,
    latestMovement: new Map(),
  };
}

function snapshotProjection(projection: MutableDisplayProjection): DisplayProjection {
  return {
    simTick: projection.simTick,
    renderedPositions: Object.fromEntries(
      Object.entries(projection.positions).map(([id, position]) => [id, { ...position }]),
    ),
    objects: [...projection.objects].map(([objectId, occupiedBy]) => ({
      object_id: objectId,
      occupied_by: [...occupiedBy],
    })),
    items: [...projection.items].map(([itemId, holder]) => ({
      item_id: itemId,
      holder: { ...holder },
    })),
    environment: { weather: projection.weather },
  };
}

function updateRenderedPositions(
  projection: MutableDisplayProjection,
  timing: "recorded-steps" | "event-span" = "recorded-steps",
): void {
  for (const [actorId, movement] of projection.latestMovement) {
    const index = pathIndexAtTick(
      movement.path.length,
      movement.startedTick,
      movement.endTick,
      projection.simTick,
      timing === "recorded-steps" ? movement.ticksPerTile : undefined,
    );
    const position = index === null ? undefined : movement.path[index];
    if (position !== undefined) projection.positions[actorId] = { ...position };
  }
}

function reserveObjects(projection: MutableDisplayProjection, event: CommittedEvent): void {
  if (event.type !== "action_started" || event.actor_id === null) return;
  const rawObjectIds = event.payload["reserved_object_ids"];
  if (!Array.isArray(rawObjectIds)) return;
  for (const objectId of rawObjectIds) {
    if (typeof objectId !== "string") continue;
    const occupiedBy = projection.objects.get(objectId);
    if (occupiedBy === undefined || occupiedBy.includes(event.actor_id)) continue;
    occupiedBy.push(event.actor_id);
  }
}

function releaseObjects(projection: MutableDisplayProjection, event: CommittedEvent): void {
  if ((event.type !== "action_completed" && event.type !== "action_interrupted") ||
      event.actor_id === null) return;
  for (const [objectId, occupiedBy] of projection.objects) {
    if (!occupiedBy.includes(event.actor_id)) continue;
    projection.objects.set(objectId, occupiedBy.filter((actorId) => actorId !== event.actor_id));
  }
}

function updateItemHolder(projection: MutableDisplayProjection, event: CommittedEvent): void {
  const itemId = event.payload["item_id"];
  if (typeof itemId !== "string" || !projection.items.has(itemId)) return;
  if (event.type === "item_transferred") {
    const targetId = event.payload["to_id"];
    if (typeof targetId === "string") {
      projection.items.set(itemId, { kind: "character", id: targetId });
    }
    return;
  }
  if (event.type !== "action_completed" || event.payload["action_type"] !== "use_item") return;
  const actorId = event.actor_id;
  const targetId = event.payload["target_id"];
  const itemMode = event.payload["item_mode"];
  if (itemMode === "consume" && actorId !== null) {
    projection.items.set(itemId, { kind: "consumed", id: actorId });
  } else if (itemMode === "give" && typeof targetId === "string") {
    projection.items.set(itemId, { kind: "character", id: targetId });
  } else if (typeof targetId === "string") {
    projection.items.set(itemId, {
      kind: projection.objects.has(targetId) ? "object" : "location",
      id: targetId,
    });
  }
}

function updateWeather(projection: MutableDisplayProjection, event: CommittedEvent): void {
  if (event.type !== "environment_event") return;
  const weather = event.payload["weather"];
  if (typeof weather === "string" &&
      WEATHER_VALUES.has(weather as WorldState["environment"]["weather"])) {
    projection.weather = weather as WorldState["environment"]["weather"];
  }
}

function applyDisplayEvent(projection: MutableDisplayProjection, event: CommittedEvent): void {
  projection.simTick = Math.max(projection.simTick, event.tick);
  if (event.actor_id !== null) {
    const movement = movementPath(event);
    if (movement !== null) projection.latestMovement.set(event.actor_id, movement);
  }
  updateRenderedPositions(projection);
  reserveObjects(projection, event);
  releaseObjects(projection, event);
  updateItemHolder(projection, event);
  updateWeather(projection, event);
  if (event.actor_id !== null &&
      (event.type === "action_completed" || event.type === "action_interrupted")) {
    projection.latestMovement.delete(event.actor_id);
  }
}

/** Deterministic projection shared by live playback, seek/rebuild, and replay. */
export function projectDisplayState(
  initialState: WorldState,
  eventPrefix: readonly CommittedEvent[],
): DisplayProjection {
  const projection = createMutableProjection(initialState, initialState.sim_tick);
  for (const event of eventPrefix) applyDisplayEvent(projection, event);
  return snapshotProjection(projection);
}

export class PrefixPlayer {
  private readonly committed = new Map<number, CommittedEvent>();
  private readonly displayedEvents: CommittedEvent[] = [];
  private projection: MutableDisplayProjection;
  private nextSeq = 1;
  private paused = false;

  constructor(initial: InitialDisplayState = {}, initialTick = 0) {
    this.projection = createMutableProjection(initial, initialTick);
  }

  get isAnimating(): boolean {
    return !this.paused && this.committed.has(this.nextSeq);
  }

  enqueue(events: readonly CommittedEvent[]): void {
    for (const event of events) this.committed.set(event.seq, event);
  }

  playNext(): CommittedEvent | null {
    if (this.paused) return null;
    const event = this.committed.get(this.nextSeq);
    if (event === undefined) return null;
    this.committed.delete(this.nextSeq);
    this.displayedEvents.push(event);
    this.nextSeq += 1;
    applyDisplayEvent(this.projection, event);
    return event;
  }

  playAvailable(): CommittedEvent[] {
    const played: CommittedEvent[] = [];
    while (true) {
      const event = this.playNext();
      if (event === null) return played;
      played.push(event);
    }
  }

  pause(): void {
    this.paused = true;
    updateRenderedPositions(this.projection, "event-span");
  }

  resume(): void {
    this.paused = false;
    updateRenderedPositions(this.projection);
  }

  reset(initial: InitialDisplayState = {}, initialTick = 0): void {
    this.committed.clear();
    this.displayedEvents.splice(0);
    this.projection = createMutableProjection(initial, initialTick);
    this.nextSeq = 1;
  }

  /** Restore a save/server checkpoint without folding its older log over newer state. */
  restoreCheckpoint(state: WorldState, displayedPrefix: readonly CommittedEvent[]): void {
    this.committed.clear();
    this.displayedEvents.splice(0, this.displayedEvents.length, ...displayedPrefix);
    this.projection = createMutableProjection(state, state.sim_tick);
    this.projection.simTick = displayTickForCheckpoint(state, displayedPrefix);
    for (const character of state.characters) {
      const movement = activeMovement(character, displayedPrefix);
      if (movement !== null) this.projection.latestMovement.set(character.character_id, movement);
    }
    updateRenderedPositions(this.projection);
    this.nextSeq = state.last_event_seq + 1;
  }

  snapshot(): PlayerSnapshot {
    const projection = snapshotProjection(this.projection);
    return {
      ...projection,
      displayed: [...this.displayedEvents],
      displayTick: projection.simTick,
    };
  }
}
