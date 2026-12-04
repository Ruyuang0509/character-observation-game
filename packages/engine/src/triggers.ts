import type { CommittedEvent, PendingDecision } from "@cog/contracts";

import { eventImportance } from "./mutations.js";
import { characterById } from "./state.js";
import type { EngineState } from "./types.js";

const PRIORITY: Record<PendingDecision["reason"], number> = {
  addressed: 7,
  interrupted: 6,
  perceived_event: 5,
  thread_beat: 4,
  plan_complete: 3,
  need_urgent: 2,
  idle: 1,
};

export function computePendingDecisions(
  state: EngineState,
  committedEvents: readonly CommittedEvent[],
): PendingDecision[] {
  const pending: PendingDecision[] = [];
  const add = (entry: PendingDecision): void => {
    if (!pending.some((existing) =>
      existing.actor_id === entry.actor_id && existing.reason === entry.reason)) {
      pending.push(entry);
    }
  };
  for (const event of committedEvents) {
    if (event.type === "utterance") {
      const addressees = event.payload["addressee_ids"];
      if (Array.isArray(addressees)) {
        for (const actorId of addressees) {
          if (typeof actorId === "string") {
            add({
              actor_id: actorId,
              reason: "addressed",
              source_event_id: event.event_id,
              not_before_tick: event.tick + 1,
            });
          }
        }
      }
    }
    if (event.type === "action_interrupted" && event.actor_id !== null) {
      add({
        actor_id: event.actor_id,
        reason: "interrupted",
        source_event_id: event.event_id,
        not_before_tick: event.tick,
      });
    }
    if (event.type === "thread_opened" || event.type === "thread_progressed") {
      const threadId = event.payload["thread_id"];
      const thread = state.world.threads.find((entry) => entry.thread_id === threadId);
      for (const actorId of thread?.participant_ids ?? []) {
        add({
          actor_id: actorId,
          reason: "thread_beat",
          source_event_id: event.event_id,
          not_before_tick: event.tick,
        });
      }
    }
    if (eventImportance(event) >= 6) {
      for (const actorId of event.perceived_by) {
        if (actorId !== event.actor_id) {
          add({
            actor_id: actorId,
            reason: "perceived_event",
            source_event_id: event.event_id,
            not_before_tick: event.tick,
          });
        }
      }
    }
    if (event.type === "action_completed" && event.actor_id !== null) {
      const actor = characterById(state, event.actor_id);
      const elapsed = event.tick -
        (state.runtime.lastModelDecisionTick[event.actor_id] ?? Number.NEGATIVE_INFINITY);
      if (actor?.current_action === null && elapsed >= 30) {
        add({
          actor_id: event.actor_id,
          reason: "idle",
          source_event_id: event.event_id,
          not_before_tick: event.tick,
        });
      }
    }
  }
  return pending.sort((left, right) =>
    PRIORITY[right.reason] - PRIORITY[left.reason] ||
    left.not_before_tick - right.not_before_tick ||
    left.actor_id.localeCompare(right.actor_id));
}
