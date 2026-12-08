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
