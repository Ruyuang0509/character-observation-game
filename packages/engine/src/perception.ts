import type { CommittedEvent } from "@cog/contracts";

const MOVEMENT_TELEMETRY_KINDS: ReadonlySet<string> = new Set([
  "movement_timing",
  "movement_waited",
  "path_rerouted",
]);

export function eventImportance(event: CommittedEvent): number {
  if (event.type === "knowledge_gained" || event.type === "relationship_changed") return 8;
  if (event.type === "item_transferred" || event.type === "action_interrupted") return 6;
  if (event.type === "utterance") return event.payload["shared_fact_id"] === null ? 4 : 8;
  if (event.type === "environment_event") return 6;
  return 3;
}

/**
 * The shared rule used by the live perception dispatcher and event replay.
 * Conversation and interruption events have their own dramatic reasons;
 * movement environment events are telemetry rather than perceived work.
 */
export function isPerceivedEventStarter(
  event: CommittedEvent,
  actorId: string,
): boolean {
  if (!(event.perceived_by as readonly string[]).includes(actorId) ||
      event.actor_id === actorId) return false;
  if (event.type === "item_transferred") return true;
  if (event.type !== "environment_event") return false;
  const kind = event.payload["kind"];
  return typeof kind !== "string" || !MOVEMENT_TELEMETRY_KINDS.has(kind);
}
