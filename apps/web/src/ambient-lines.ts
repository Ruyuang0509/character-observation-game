import type { CommittedEvent } from "@cog/contracts";

export const AMBIENT_LINE_VISIBLE_MS = 4_000;

export interface VisibleSceneAmbientLine {
  readonly eventId: string;
  readonly actorId: string;
  readonly text: string;
  readonly shownAtMs: number;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function ambientLineText(event: CommittedEvent): string | null {
  if (event.type !== "action_started") return null;
  const ambientLine = event.payload["ambient_line"];
  if (!isRecord(ambientLine)) return null;
  const text = ambientLine["text"];
  return typeof text === "string" && text.length > 0 ? text : null;
}

export function ambientLineEventIdsForPrefix(
  displayedEvents: readonly CommittedEvent[],
  displayTick: number,
): string[] {
  return displayedEvents.flatMap((event) => (
    event.tick <= displayTick
      && event.actor_id !== null
      && ambientLineText(event) !== null
      ? [event.event_id]
      : []
  ));
}

function prefixLengthAtTick(
  displayedEvents: readonly CommittedEvent[],
  displayTick: number,
): number {
  const last = displayedEvents[displayedEvents.length - 1];
  if (last === undefined) return 0;
  if (last.tick <= displayTick) return displayedEvents.length;

  let low = 0;
  let high = displayedEvents.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const event = displayedEvents[middle];
    if (event !== undefined && event.tick <= displayTick) low = middle + 1;
    else high = middle;
  }
  return low;
}

function commonEventPrefixLength(
  previous: readonly CommittedEvent[],
  previousLength: number,
  next: readonly CommittedEvent[],
  nextLength: number,
): number {
  const sharedLength = Math.min(previousLength, nextLength);
  if (sharedLength === 0) return 0;
  const previousBoundary = previous[sharedLength - 1];
  const nextBoundary = next[sharedLength - 1];
  if (sameEventIdentity(previousBoundary, nextBoundary)
      && sameEventIdentity(previous[0], next[0])) {
    return sharedLength;
  }
  let commonLength = 0;
  while (commonLength < sharedLength
      && sameEventIdentity(previous[commonLength], next[commonLength])) {
    commonLength += 1;
  }
  return commonLength;
}

function sameEventIdentity(
  left: CommittedEvent | undefined,
  right: CommittedEvent | undefined,
): boolean {
  return left !== undefined
    && right !== undefined
    && left.run_id === right.run_id
    && left.event_id === right.event_id
    && left.seq === right.seq;
}

interface IndexedAmbientEvent {
  readonly event: CommittedEvent;
  readonly prefixIndex: number;
}

/**
 * Tracks the ambient-only projection of a playback prefix. The normal append
 * path reads only newly crossed events and keeps the returned array stable
 * when an event has no ambient line.
 */
export class AmbientLinePrefixTracker {
  readonly #emptyAmbientEvents: readonly CommittedEvent[] = [];
  #prefixEvents: readonly CommittedEvent[] = [];
  #prefixLength = 0;
  #indexedAmbientEvents: readonly IndexedAmbientEvent[] = [];
  #ambientEvents: readonly CommittedEvent[] = this.#emptyAmbientEvents;

  update(
    displayedEvents: readonly CommittedEvent[],
    displayTick: number,
  ): readonly CommittedEvent[] {
    const nextPrefixLength = prefixLengthAtTick(displayedEvents, displayTick);
    const commonLength = commonEventPrefixLength(
      this.#prefixEvents,
      this.#prefixLength,
      displayedEvents,
      nextPrefixLength,
    );
    let nextIndexed: IndexedAmbientEvent[] | null = null;

    if (commonLength < this.#prefixLength) {
      const retained = this.#indexedAmbientEvents.filter(
        ({ prefixIndex }) => prefixIndex < commonLength,
      );
      if (retained.length !== this.#indexedAmbientEvents.length) {
        nextIndexed = retained;
      }
    }

    for (let index = commonLength; index < nextPrefixLength; index += 1) {
      const event = displayedEvents[index];
      if (event === undefined || event.actor_id === null || ambientLineText(event) === null) {
        continue;
      }
      if (nextIndexed === null) nextIndexed = [...this.#indexedAmbientEvents];
      nextIndexed.push({ event, prefixIndex: index });
    }

    this.#prefixEvents = displayedEvents;
    this.#prefixLength = nextPrefixLength;
    if (nextIndexed !== null) {
      this.#indexedAmbientEvents = nextIndexed;
      this.#ambientEvents = nextIndexed.length === 0
        ? this.#emptyAmbientEvents
        : nextIndexed.map(({ event }) => event);
    }
    return this.#ambientEvents;
  }
}

function sameVisibleAmbientLines(
  left: readonly VisibleSceneAmbientLine[],
  right: readonly VisibleSceneAmbientLine[],
): boolean {
  return left.length === right.length && left.every((line, index) => {
    const other = right[index];
    return other !== undefined
      && line.eventId === other.eventId
      && line.actorId === other.actorId
      && line.text === other.text
      && line.shownAtMs === other.shownAtMs;
  });
}

/** Owns real-time presentation timestamps independently from app playback. */
export class SceneAmbientLineTimeline {
  #ambientEvents: readonly CommittedEvent[] = [];
  #shownAtByEventId: ReadonlyMap<string, number> = new Map();
  #lines: readonly VisibleSceneAmbientLine[] = [];

  get lines(): readonly VisibleSceneAmbientLine[] {
    return this.#lines;
  }

  get nextExpiryMs(): number | null {
    const expiry = Math.min(...this.#lines.map(
      ({ shownAtMs }) => shownAtMs + AMBIENT_LINE_VISIBLE_MS,
    ));
    return Number.isFinite(expiry) ? expiry : null;
  }

  update(ambientEvents: readonly CommittedEvent[], observedAtMs: number): boolean {
    if (ambientEvents === this.#ambientEvents) return false;
    const commonLength = commonEventPrefixLength(
      this.#ambientEvents,
      this.#ambientEvents.length,
      ambientEvents,
      ambientEvents.length,
    );
    const nextShownAt = new Map<string, number>();
    for (let index = 0; index < commonLength; index += 1) {
      const eventId = ambientEvents[index]?.event_id;
      if (eventId === undefined) continue;
      const existing = this.#shownAtByEventId.get(eventId);
      if (existing !== undefined) nextShownAt.set(eventId, existing);
    }
    for (let index = commonLength; index < ambientEvents.length; index += 1) {
      const eventId = ambientEvents[index]?.event_id;
      if (eventId !== undefined) nextShownAt.set(eventId, observedAtMs);
    }
    this.#ambientEvents = ambientEvents;
    this.#shownAtByEventId = nextShownAt;
    return this.#refresh(observedAtMs);
  }

  expire(nowMs: number): boolean {
    return this.#refresh(nowMs);
  }

  #refresh(nowMs: number): boolean {
    const nextLines = sceneAmbientLinesForPrefix(
      this.#ambientEvents,
      Number.POSITIVE_INFINITY,
      this.#shownAtByEventId,
      nowMs,
    );
    if (sameVisibleAmbientLines(this.#lines, nextLines)) return false;
    this.#lines = nextLines;
    return true;
  }
}

/**
 * Select ambient text only from the committed prefix currently on screen.
 * Real-time presentation timestamps are supplied by the UI so simulation
 * speed never changes the four-second lifetime.
 */
export function sceneAmbientLinesForPrefix(
  displayedEvents: readonly CommittedEvent[],
  displayTick: number,
  shownAtByEventId: ReadonlyMap<string, number>,
  nowMs: number,
  visibleMs = AMBIENT_LINE_VISIBLE_MS,
): VisibleSceneAmbientLine[] {
  const selected: VisibleSceneAmbientLine[] = [];
  const seenActors = new Set<string>();
  for (let index = displayedEvents.length - 1; index >= 0; index -= 1) {
    const event = displayedEvents[index];
    if (event === undefined || event.tick > displayTick || event.actor_id === null) continue;
    const text = ambientLineText(event);
    if (text === null || seenActors.has(event.actor_id)) continue;

    // The newest ambient event owns this character's slot even after expiry;
    // an older reaction must never reappear underneath it.
    seenActors.add(event.actor_id);
    const shownAtMs = shownAtByEventId.get(event.event_id);
    if (shownAtMs === undefined || nowMs - shownAtMs >= visibleMs) continue;
    selected.push({
      eventId: event.event_id,
      actorId: event.actor_id,
      text,
      shownAtMs,
    });
  }
  return selected.reverse();
}
