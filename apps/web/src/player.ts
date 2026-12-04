import type { CommittedEvent, Position } from "@cog/contracts";

export interface PlayerSnapshot {
  readonly displayed: readonly CommittedEvent[];
  readonly displayTick: number;
  readonly renderedPositions: Readonly<Record<string, Position>>;
}

interface MovementPath {
  readonly path: readonly Position[];
  readonly startedTick: number;
  readonly endTick: number;
}

export function pathIndexAtTick(
  pathLength: number,
  startedTick: number,
  endTick: number,
  displayTick: number,
): number | null {
  if (!Number.isInteger(pathLength) || pathLength < 1) return null;
  const lastIndex = pathLength - 1;
  if (lastIndex === 0) return 0;
  const duration = endTick - startedTick;
  if (duration <= 0) return displayTick >= endTick ? lastIndex : 0;
  const elapsed = Math.max(0, Math.min(duration, displayTick - startedTick));
  return Math.min(lastIndex, Math.floor((elapsed * lastIndex) / duration));
}

function movementPath(event: CommittedEvent): MovementPath | null {
  const rawPath = event.payload["path"];
  const rawEndTick = event.payload["end_tick"];
  if (!Array.isArray(rawPath) || !Number.isInteger(rawEndTick)) return null;
  const path = rawPath.filter((point): point is Position =>
    typeof point === "object" && point !== null &&
    Number.isInteger((point as Position).x) && Number.isInteger((point as Position).y));
  if (path.length === 0) return null;
  return {
    path,
    startedTick: event.tick,
    endTick: rawEndTick as number,
  };
}

export class PrefixPlayer {
  private readonly committed = new Map<number, CommittedEvent>();
  private readonly displayedEvents: CommittedEvent[] = [];
  private readonly positions: Record<string, Position> = {};
  private readonly latestMovement = new Map<string, MovementPath>();
  private nextSeq = 1;
  private currentDisplayTick = 0;
  private paused = false;

  constructor(initialPositions: Readonly<Record<string, Position>> = {}, initialTick = 0) {
    this.currentDisplayTick = initialTick;
    for (const [id, position] of Object.entries(initialPositions)) {
      this.positions[id] = { ...position };
    }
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
    this.currentDisplayTick = Math.max(this.currentDisplayTick, event.tick);
    if (event.actor_id !== null) {
      const movement = movementPath(event);
      if (movement !== null) this.latestMovement.set(event.actor_id, movement);
    }
    for (const [actorId, movement] of this.latestMovement) {
      const index = pathIndexAtTick(
        movement.path.length,
        movement.startedTick,
        movement.endTick,
        this.currentDisplayTick,
      );
      const position = index === null ? undefined : movement.path[index];
      if (position !== undefined) this.positions[actorId] = { ...position };
    }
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
  }

  resume(): void {
    this.paused = false;
  }

  reset(initialPositions: Readonly<Record<string, Position>> = {}, initialTick = 0): void {
    this.committed.clear();
    this.displayedEvents.splice(0);
    this.latestMovement.clear();
    for (const key of Object.keys(this.positions)) delete this.positions[key];
    for (const [id, position] of Object.entries(initialPositions)) this.positions[id] = { ...position };
    this.nextSeq = 1;
    this.currentDisplayTick = initialTick;
  }

  snapshot(): PlayerSnapshot {
    return {
      displayed: [...this.displayedEvents],
      displayTick: this.currentDisplayTick,
      renderedPositions: Object.fromEntries(
        Object.entries(this.positions).map(([id, position]) => [id, { ...position }]),
      ),
    };
  }
}
