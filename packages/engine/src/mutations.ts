import type {
  CharacterState,
  CommittedEvent,
  EventType,
  Memory,
  PendingDecision,
  WorldState,
} from "@cog/contracts";

import { nextEventChainHash, type CanonicalJsonValue } from "./hash.js";
import { eventImportance, isPerceivedEventStarter } from "./perception.js";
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

const PENDING_PRIORITY: Readonly<Record<PendingDecision["reason"], number>> = {
  addressed: 7,
  interrupted: 6,
  perceived_event: 5,
  thread_beat: 4,
  plan_complete: 3,
  need_urgent: 2,
  idle: 1,
};

export interface EnqueuePendingDecisionOptions {
  readonly busyUntil?: number | null;
  /**
   * Replay and save restoration temporarily put invalidated leases back beside
   * queued work. A retained lease must not coalesce a later source.
   */
  readonly retainedLeasedSources?: ReadonlySet<string>;
}

function sortPendingDecisions(pending: readonly PendingDecision[]): PendingDecision[] {
  return [...pending].sort((left, right) =>
    PENDING_PRIORITY[right.reason] - PENDING_PRIORITY[left.reason] ||
    left.not_before_tick - right.not_before_tick ||
    left.actor_id.localeCompare(right.actor_id));
}

function enqueueLegacyPendingDecision(
  state: EngineState,
  pending: PendingDecision,
  busyUntil: number | null,
): EngineState {
  const rulesetVersion = state.runtime.rulesetVersion;
  const existingIndex = state.pendingDecisions.findIndex((entry) =>
    entry.actor_id === pending.actor_id && entry.reason === pending.reason);
  const deferUntil = rulesetVersion === "rs_core.1" ? null : busyUntil;
  const queued = existingIndex < 0
    ? [
        ...state.pendingDecisions,
        deferUntil === null
          ? pending
          : { ...pending, not_before_tick: Math.max(pending.not_before_tick, deferUntil) },
      ]
    : state.pendingDecisions.map((entry, index) => index === existingIndex &&
        deferUntil !== null && entry.not_before_tick < deferUntil
      ? { ...entry, not_before_tick: deferUntil }
      : entry);
  return {
    ...state,
    pendingDecisions: sortPendingDecisions(queued),
  };
}

/**
 * Applies the authoritative live enqueue order to an immutable state. Replay
 * uses this too so superseded chain work is removed before duplicate checks.
 */
export function enqueuePendingDecision(
  state: EngineState,
  pending: PendingDecision,
  options: EnqueuePendingDecisionOptions = {},
): EngineState {
  if (state.runtime.rulesetVersion === "rs_core.1" ||
      state.runtime.rulesetVersion === "rs_m6.1") {
    return enqueueLegacyPendingDecision(state, pending, options.busyUntil ?? null);
  }
  const runtime = runtimeWithPlanCompleteReset(state, pending);
  const stateWithReset = runtime === state.runtime ? state : { ...state, runtime };
  let queued = state.pendingDecisions.filter((candidate) =>
    planCompletePendingAllowed(stateWithReset, candidate));
  if (!planCompletePendingAllowed(stateWithReset, pending)) {
    const pendingDecisions = sortPendingDecisions(queued);
    return runtime === state.runtime &&
        JSON.stringify(pendingDecisions) === JSON.stringify(state.pendingDecisions)
      ? state
      : { ...state, runtime, pendingDecisions };
  }

  const busyUntil = options.busyUntil ?? null;
  const deferred = busyUntil === null
    ? pending
    : { ...pending, not_before_tick: Math.max(pending.not_before_tick, busyUntil) };
  const exactIndex = queued.findIndex((candidate) =>
    candidate.actor_id === pending.actor_id &&
    candidate.reason === pending.reason &&
    candidate.source_event_id === pending.source_event_id);
  if (exactIndex >= 0) {
    const exact = queued[exactIndex];
    if (exact !== undefined && busyUntil !== null && exact.not_before_tick < busyUntil) {
      queued = queued.map((candidate, index) => index === exactIndex
        ? { ...candidate, not_before_tick: busyUntil }
        : candidate);
    }
  } else {
    const duplicateIndex = queued.findIndex((candidate) =>
      candidate.actor_id === pending.actor_id &&
      candidate.reason === pending.reason &&
      (candidate.source_event_id === null ||
        !options.retainedLeasedSources?.has(candidate.source_event_id)));
    if (duplicateIndex < 0) {
      queued = [...queued, deferred];
    } else {
      const duplicate = queued[duplicateIndex];
      if (duplicate !== undefined && busyUntil !== null && duplicate.not_before_tick < busyUntil) {
        queued = queued.map((candidate, index) => index === duplicateIndex
          ? { ...candidate, not_before_tick: busyUntil }
          : candidate);
      }
    }
  }

  return {
    ...state,
    runtime,
    pendingDecisions: sortPendingDecisions(queued),
  };
}

export function addPending(draft: MutableEngineState, pending: PendingDecision): void {
  const actor = draft.world.characters.find((entry) => entry.character_id === pending.actor_id);
  const busyUntil = actor?.current_action?.interruptible === false
    ? actor.current_action.end_tick
    : null;
  const enqueued = enqueuePendingDecision(draft, pending, { busyUntil });
  draft.runtime = enqueued.runtime;
  draft.pendingDecisions = enqueued.pendingDecisions;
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
  for (const characterId of event.perceived_by) {
    if (isPerceivedEventStarter(event, characterId)) {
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
