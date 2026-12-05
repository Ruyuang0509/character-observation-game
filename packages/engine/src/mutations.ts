import type {
  CharacterState,
  CommittedEvent,
  EventType,
  Memory,
  PendingDecision,
  WorldState,
} from "@cog/contracts";

import { nextEventChainHash, type CanonicalJsonValue } from "./hash.js";
import {
  planCompletePendingAllowed,
  runtimeWithPlanCompleteReset,
} from "./plan-chain.js";
import { cloneState, profileName, stateHash } from "./state.js";
import type { EngineState } from "./types.js";

export type MutableEngineState = {
  -readonly [Key in keyof EngineState]: EngineState[Key];
};

export interface EmitOptions {
  readonly type: EventType;
  readonly actorId: string | null;
  readonly payload: Record<string, unknown>;
  readonly source: CommittedEvent["source"];
  readonly decisionId?: string | null;
  readonly proposalId?: string | null;
  readonly causeEventIds?: readonly string[];
  readonly perceivedBy?: readonly string[];
  readonly logText: string;
}

export function beginBatch(state: EngineState): MutableEngineState {
  const draft = cloneState(state) as MutableEngineState;
  draft.world = {
    ...draft.world,
    state_version: draft.world.state_version + 1,
  };
  return draft;
}

export function emit(draft: MutableEngineState, options: EmitOptions): CommittedEvent {
  const event: CommittedEvent = {
    event_id: "evt_" + String(draft.world.last_event_seq + 1).padStart(6, "0"),
    run_id: draft.world.run_id,
    seq: draft.world.last_event_seq + 1,
    state_version: draft.world.state_version,
    tick: draft.world.sim_tick,
    type: options.type,
    actor_id: options.actorId,
    payload: options.payload,
    source: options.source,
    decision_id: options.decisionId ?? null,
    proposal_id: options.proposalId ?? null,
    cause_event_ids: [...(options.causeEventIds ?? [])].slice(0, 8) as CommittedEvent["cause_event_ids"],
    perceived_by: [...new Set(options.perceivedBy ?? [])].slice(0, 8) as CommittedEvent["perceived_by"],
    log_text: options.logText,
  };
  draft.events.push(event);
  draft.world = { ...draft.world, last_event_seq: event.seq };
  draft.eventChainHead = nextEventChainHash(
    draft.eventChainHead,
    event as unknown as CanonicalJsonValue,
  );
  return event;
}

export function charactersInLocation(draft: EngineState, locationId: string): string[] {
  return draft.world.characters
    .filter((character) => character.location_id === locationId && character.status !== "away")
    .map((character) => character.character_id);
}

export function replaceCharacter(
  draft: MutableEngineState,
  characterId: string,
  update: (character: CharacterState) => CharacterState,
): void {
  draft.world = {
    ...draft.world,
    characters: draft.world.characters.map((character) =>
      character.character_id === characterId ? update(character) : character,
    ) as WorldState["characters"],
  };
}

export function addPending(draft: MutableEngineState, pending: PendingDecision): void {
  draft.runtime = runtimeWithPlanCompleteReset(draft, pending);
  if (!planCompletePendingAllowed(draft, pending)) return;
  const priorities: Record<PendingDecision["reason"], number> = {
    addressed: 7,
    interrupted: 6,
    perceived_event: 5,
    thread_beat: 4,
    plan_complete: 3,
    need_urgent: 2,
    idle: 1,
  };
  const actor = draft.world.characters.find((entry) => entry.character_id === pending.actor_id);
  const busyUntil = actor?.current_action?.interruptible === false
    ? actor.current_action.end_tick
    : null;
  const existingIndex = draft.pendingDecisions.findIndex((entry) =>
    entry.actor_id === pending.actor_id && entry.reason === pending.reason);
  const queued = existingIndex < 0
    ? [
        ...draft.pendingDecisions,
        busyUntil === null
          ? pending
          : { ...pending, not_before_tick: Math.max(pending.not_before_tick, busyUntil) },
      ]
    : draft.pendingDecisions.map((entry, index) => index === existingIndex &&
        busyUntil !== null && entry.not_before_tick < busyUntil
      ? { ...entry, not_before_tick: busyUntil }
      : entry);
  draft.pendingDecisions = queued.sort((left, right) =>
    priorities[right.reason] - priorities[left.reason] ||
    left.not_before_tick - right.not_before_tick ||
    left.actor_id.localeCompare(right.actor_id));
}

/** Defers already-queued work when an actor starts a non-interruptible action. */
export function deferActorPendingDecisions(
  draft: MutableEngineState,
  actorId: string,
  endTick: number,
): void {
  draft.pendingDecisions = draft.pendingDecisions.map((pending) =>
    pending.actor_id === actorId && pending.not_before_tick < endTick
      ? { ...pending, not_before_tick: endTick }
      : pending);
}

export function eventImportance(event: CommittedEvent): number {
  if (event.type === "knowledge_gained" || event.type === "relationship_changed") return 8;
  if (event.type === "item_transferred" || event.type === "action_interrupted") return 6;
  if (event.type === "utterance") return event.payload["shared_fact_id"] === null ? 4 : 8;
  if (event.type === "environment_event") return 6;
  return 3;
}

export function writeMemoriesForEvent(
  draft: MutableEngineState,
  event: CommittedEvent,
  options: { readonly hearsayFor?: readonly string[]; readonly factIds?: readonly string[] } = {},
): string[] {
  const written: string[] = [];
  for (const ownerId of event.perceived_by) {
    const hearsay = options.hearsayFor?.includes(ownerId) ?? false;
    const aboutIds = [
      ...(event.actor_id === null ? [] : [event.actor_id]),
      ...Object.values(event.payload).filter((value): value is string =>
        typeof value === "string" && (value.startsWith("chr_") || value.startsWith("obj_") || value.startsWith("itm_"))),
    ];
    const memory: Memory = {
      memory_id: "mem_" + ownerId.replace(/^chr_/u, "") + "_" + String(event.seq).padStart(6, "0"),
      owner_id: ownerId,
      kind: hearsay ? "told" : "observation",
      epistemic: hearsay ? "hearsay" : "witnessed",
      text: event.log_text,
      importance: eventImportance(event),
      created_tick: event.tick,
      source_event_ids: [event.event_id],
      about_ids: [...new Set(aboutIds)].slice(0, 8) as Memory["about_ids"],
      ...(options.factIds === undefined || options.factIds.length === 0
        ? {}
        : { fact_ids: [...options.factIds].slice(0, 4) as NonNullable<Memory["fact_ids"]> }),
      derived: false,
    };
    draft.memories.push(memory);
    written.push(memory.memory_id);
  }
  return written;
}

export function emitPerceivedTriggers(draft: MutableEngineState, event: CommittedEvent): void {
  if (eventImportance(event) < 6) return;
  for (const characterId of event.perceived_by) {
    if (characterId !== event.actor_id) {
      addPending(draft, {
        actor_id: characterId,
        reason: "perceived_event",
        source_event_id: event.event_id,
        not_before_tick: draft.world.sim_tick,
      });
    }
  }
}

export function finalizeBatch(draft: MutableEngineState, rngState: string): EngineState {
  draft.world = { ...draft.world, rng_state: rngState };
  const hash = stateHash(draft.world);
  draft.world = { ...draft.world, state_hash: hash };
  return draft;
}

export function actionLabel(state: EngineState, actorId: string, actionType: string): string {
  return profileName(state, actorId) + "開始" + actionType + "。";
}

/** Game minutes a speaker waits for an answer before it may speak or act again. */
export const REPLY_WAIT_TICKS = 8;

export function setAwaitingReply(draft: MutableEngineState, actorId: string, sourceEventId: string): void {
  draft.runtime = {
    ...draft.runtime,
    awaitingReply: {
      ...(draft.runtime.awaitingReply ?? {}),
      [actorId]: { untilTick: draft.world.sim_tick + REPLY_WAIT_TICKS, sourceEventId },
    },
  };
}

export function clearAwaitingReply(draft: MutableEngineState, actorId: string): void {
  const current = draft.runtime.awaitingReply;
  if (current === undefined || !(actorId in current)) return;
  const next = { ...current };
  delete next[actorId];
  draft.runtime = { ...draft.runtime, awaitingReply: next };
}
