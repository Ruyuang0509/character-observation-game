import type {
  CharacterState,
  CommittedEvent,
  Conversation,
  CurrentAction,
  ModelOutput,
  PayloadRelationshipChanged,
  Relationship,
  WorldState,
} from "@cog/contracts";

import { actionStartedText, movementTimingText } from "./activity-text.js";
import {
  addPending,
  beginBatch,
  charactersInLocation,
  clearAwaitingReply,
  deferActorPendingDecisions,
  emit,
  emitPerceivedTriggers,
  finalizeBatch,
  replaceCharacter,
  writeMemoriesForEvent,
  type MutableEngineState,
} from "./mutations.js";
import {
  isOccupiedByOther,
  isReservedByOther,
  isStaticWalkable,
  occupiedTilesAtCommit,
  reconcileReservations,
  staticGridFor,
} from "./movement.js";
import { SeededRng } from "./rng.js";
import { runtimeWithCommittedPlanComplete } from "./plan-chain.js";
import { selectAmbientLine } from "./persona.js";
import { characterById, locationAt, profileName } from "./state.js";
import type {
  ApplyResult,
  EngineState,
  InFlightAction,
} from "./types.js";
import { validateProposal, type ValidatedAction } from "./validation.js";

function releaseAction(
  draft: MutableEngineState,
  characterId: string,
  causeEventIds: readonly string[],
  decisionId: string | null,
  proposalId: string | null,
  schedulePending = true,
  settlePosition = true,
): CommittedEvent | null {
  const character = characterById(draft, characterId);
  if (character?.current_action === null || character?.current_action === undefined) return null;
  const runtime = draft.runtime.inFlight[characterId];
  if (settlePosition && runtime !== undefined && isOccupiedByOther(draft, characterId, character.position)) {
    const path = character.current_action.path ?? [];
    const forward = path.slice(runtime.pathIndex + 1)
      .find((tile) =>
        isStaticWalkable(staticGridFor(draft), tile) &&
        !isOccupiedByOther(draft, characterId, tile) &&
        !isReservedByOther(draft, characterId, tile));
    const fallback = forward ?? runtime.lastExclusivePosition;
    if (fallback !== undefined && fallback !== null &&
        !isOccupiedByOther(draft, characterId, fallback) &&
        !isReservedByOther(draft, characterId, fallback)) {
      replaceCharacter(draft, characterId, (entry) => ({
        ...entry,
        entity_version: entry.entity_version + 1,
        position: { ...fallback },
        location_id: locationAt(draft, fallback) ?? entry.location_id,
      }));
    }
  }
  const settledCharacter = characterById(draft, characterId) ?? character;
  for (const objectId of runtime?.reservedObjectIds ?? []) {
    draft.world = {
      ...draft.world,
      objects: draft.world.objects.map((object) =>
        object.object_id === objectId
          ? {
              ...object,
              entity_version: object.entity_version + 1,
              occupied_by: object.occupied_by.filter((id) => id !== characterId) as typeof object.occupied_by,
            }
          : object),
    };
  }
  replaceCharacter(draft, characterId, (entry) => ({
    ...entry,
    entity_version: entry.entity_version + 1,
    current_action: null,
  }));
  const { [characterId]: _removed, ...inFlight } = draft.runtime.inFlight;
  draft.runtime = { ...draft.runtime, inFlight };
  const event = emit(draft, {
    type: "action_interrupted",
    actorId: characterId,
    payload: draft.runtime.rulesetVersion === "rs_core.1"
      ? { action_type: character.current_action.action_type }
      : {
          action_type: character.current_action.action_type,
          position: { ...settledCharacter.position },
          path: [{ ...settledCharacter.position }],
          end_tick: draft.world.sim_tick,
          ticks_per_tile: draft.worldConfig.time.ticks_per_tile,
        },
    source: "rule",
    decisionId,
    proposalId,
    causeEventIds,
    perceivedBy: charactersInLocation(draft, settledCharacter.location_id),
    logText: profileName(draft, characterId) + "停下了原本正在做的事。",
  });
  if (schedulePending) {
    addPending(draft, {
      actor_id: characterId,
      reason: "interrupted",
      source_event_id: event.event_id,
      not_before_tick: draft.world.sim_tick,
    });
  }
  return event;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function changeRelationship(
  draft: MutableEngineState,
  fromId: string,
  toId: string,
  requestedDelta: { readonly affinity?: number; readonly trust?: number; readonly familiarity?: number },
  reasonCode: string,
  causeEventId: string,
  decisionId: string,
  proposalId: string | null,
): void {
  const current = draft.world.relationships.find((relationship) =>
    relationship.from_id === fromId && relationship.to_id === toId);
  if (current === undefined) return;
  const delta = {
    ...(requestedDelta.affinity === undefined ? {} : { affinity: clamp(requestedDelta.affinity, -10, 10) }),
    ...(requestedDelta.trust === undefined ? {} : { trust: clamp(requestedDelta.trust, -10, 10) }),
    ...(requestedDelta.familiarity === undefined ? {} : { familiarity: clamp(requestedDelta.familiarity, -10, 10) }),
  };
  const after = {
    affinity: clamp(current.affinity + (delta.affinity ?? 0), -100, 100),
    trust: clamp(current.trust + (delta.trust ?? 0), -100, 100),
    familiarity: clamp(current.familiarity + (delta.familiarity ?? 0), 0, 100),
  };
  const payload: PayloadRelationshipChanged = {
    from_id: fromId,
    to_id: toId,
    delta,
    after,
    reason_code: reasonCode,
  };
  const event = emit(draft, {
    type: "relationship_changed",
    actorId: fromId,
    payload: payload as unknown as Record<string, unknown>,
    source: "rule",
    decisionId,
    proposalId,
    causeEventIds: [causeEventId],
    perceivedBy: [],
    logText: profileName(draft, fromId) + "對" + profileName(draft, toId) + "的看法有了變化。",
  });
  draft.world = {
    ...draft.world,
    relationships: draft.world.relationships.map((relationship): Relationship =>
      relationship.from_id === fromId && relationship.to_id === toId
        ? {
            ...relationship,
            ...after,
            last_change_event_ids: [event.event_id, ...relationship.last_change_event_ids]
              .slice(0, 5) as Relationship["last_change_event_ids"],
          }
        : relationship),
  };
}

function toneDelta(tone: ModelOutput["tone"]): {
  readonly affinity?: number;
  readonly trust?: number;
} | null {
  if (tone === "warm" || tone === "playful") return { affinity: 2 };
  if (tone === "apologetic") return { affinity: 1, trust: 2 };
  if (tone === "annoyed") return { affinity: -2 };
  if (tone === "angry") return { affinity: -3, trust: -1 };
  if (tone === "teasing") return { affinity: 1 };
  return null;
}

function appraisalDelta(feeling: ModelOutput["appraisal"]["feeling"]): {
  readonly affinity?: number;
  readonly trust?: number;
} | null {
  if (feeling === "warmer") return { affinity: 2 };
  if (feeling === "cooler") return { affinity: -2 };
  if (feeling === "more_trust") return { trust: 2 };
  if (feeling === "less_trust") return { trust: -2 };
  return null;
}

function conversationForTalk(
  draft: MutableEngineState,
  actorId: string,
  addresseeIds: readonly string[],
): Conversation {
  const actor = characterById(draft, actorId);
  const existing = draft.world.conversations.find((conversation) =>
    conversation.status === "open" &&
    conversation.location_id === actor?.location_id &&
    conversation.participant_ids.includes(actorId) &&
    addresseeIds.every((id) => conversation.participant_ids.includes(id)));
  if (existing !== undefined) {
    const updated = { ...existing, turn_count: existing.turn_count + 1, last_speaker_id: actorId };
    draft.world = {
      ...draft.world,
      conversations: draft.world.conversations.map((conversation) =>
        conversation.conversation_id === existing.conversation_id ? updated : conversation),
    };
    return updated;
  }
  const participants = [actorId, ...addresseeIds].slice(0, 4) as Conversation["participant_ids"];
  const conversation: Conversation = {
    conversation_id: "cnv_" + String(draft.world.last_event_seq + 1).padStart(6, "0"),
    participant_ids: participants,
    location_id: actor?.location_id ?? "unknown",
    started_tick: draft.world.sim_tick,
    turn_count: 1,
    last_speaker_id: actorId,
    status: "open",
  };
  draft.world = { ...draft.world, conversations: [...draft.world.conversations, conversation] };
  return conversation;
}

function startTalk(
  draft: MutableEngineState,
  validated: ValidatedAction,
  started: CommittedEvent,
  source: "model" | "fallback",
  proposalId: string | null,
): void {
  const { output } = validated.proposal;
  const actorId = validated.actor.character_id;
  const addressees = output.target_id === "room"
    ? draft.world.characters
        .filter((character) =>
          character.character_id !== actorId &&
          character.location_id === validated.actor.location_id &&
          character.status === "active")
        .map((character) => character.character_id)
    : [output.target_id];

  for (const targetId of addressees) {
    const target = characterById(draft, targetId);
    if (
      target?.current_action !== null &&
      target?.current_action !== undefined &&
      target.current_action.interruptible &&
      target.current_action.action_type !== "talk_to"
    ) {
      releaseAction(
        draft,
        targetId,
        [started.event_id],
        validated.proposal.decision_id,
        proposalId,
      );
    }
  }

  const conversation = conversationForTalk(draft, actorId, addressees);
  // Spec 5.8: a new line is not a change to the people in the conversation,
  // so only someone joining it gets a new entity_version. Others keep their
  // pending decisions; the line limit in isDecisionStale bounds the drift.
  for (const participantId of conversation.participant_ids) {
    replaceCharacter(draft, participantId, (character) =>
      character.conversation_id === conversation.conversation_id
        ? character
        : {
            ...character,
            entity_version: character.entity_version + 1,
            conversation_id: conversation.conversation_id,
          });
  }
  const perceivedBy = charactersInLocation(draft, validated.actor.location_id);
  const utterance = emit(draft, {
    type: "utterance",
    actorId,
    payload: {
      conversation_id: conversation.conversation_id,
      addressee_ids: addressees,
      text: output.utterance,
      tone: output.tone,
      shared_fact_id: output.share_fact_id === "none" ? null : output.share_fact_id,
    },
    source,
    decisionId: validated.proposal.decision_id,
    proposalId,
    causeEventIds: [started.event_id],
    perceivedBy,
    logText: profileName(draft, actorId) + "對" +
      (output.target_id === "room" ? "房間裡的人" : profileName(draft, output.target_id)) +
      "說：「" + output.utterance + "」",
  });
  writeMemoriesForEvent(draft, utterance, {
    hearsayFor: addressees,
    factIds: output.share_fact_id === "none" ? [] : [output.share_fact_id],
  });

  for (const targetId of addressees) {
    // An answer ends the addressee's own wait for a reply.
    clearAwaitingReply(draft, targetId);
    addPending(draft, {
      actor_id: targetId,
      reason: "addressed",
      source_event_id: utterance.event_id,
      not_before_tick: draft.world.sim_tick + 1,
    });
    if (output.share_fact_id !== "none" && !draft.world.knowledge.some((knowledge) =>
      knowledge.character_id === targetId && knowledge.fact_id === output.share_fact_id)) {
      const knowledgeEvent = emit(draft, {
        type: "knowledge_gained",
        actorId: targetId,
        payload: { fact_id: output.share_fact_id, via: "told", from_id: actorId },
        source: "rule",
        decisionId: validated.proposal.decision_id,
        proposalId,
        causeEventIds: [utterance.event_id],
        perceivedBy: [targetId],
        logText: profileName(draft, targetId) + "從" + profileName(draft, actorId) + "口中知道了一件事。",
      });
      draft.world = {
        ...draft.world,
        knowledge: [...draft.world.knowledge, {
          character_id: targetId,
          fact_id: output.share_fact_id,
          via: "told",
          event_id: knowledgeEvent.event_id,
        }],
      };
    }
    const delta = toneDelta(output.tone);
    if (delta !== null) {
      changeRelationship(
        draft,
        targetId,
        actorId,
        delta,
        "rr_tone_" + output.tone,
        utterance.event_id,
        validated.proposal.decision_id,
        proposalId,
      );
    }
  }
}

export interface ApplyOptions {
  readonly source?: "model" | "fallback";
  readonly proposalId?: string | null;
}

export function apply(
  state: EngineState,
  proposal: unknown,
  rng: SeededRng,
  options: ApplyOptions = {},
): ApplyResult {
  const validation = validateProposal(state, proposal);
  if (!validation.ok) {
    return { ok: false, error: validation.error, events: [], newState: state };
  }
  const validated = validation.value;
  const output = validated.proposal.output;
  const actorId = validated.actor.character_id;
  const source = options.source ?? "model";
  const committedProposalId = options.proposalId === undefined
    ? validated.proposal.proposal_id
    : options.proposalId;
  const oldEventCount = state.events.length;
  const draft = beginBatch(state);
  const legacyCore = draft.runtime.rulesetVersion === "rs_core.1";
  draft.runtime = runtimeWithCommittedPlanComplete(
    draft,
    validated.decision.trigger,
    source,
  );

  if (validated.actor.current_action?.interruptible === true) {
    releaseAction(
      draft,
      actorId,
      [],
      validated.proposal.decision_id,
      committedProposalId,
      legacyCore,
      legacyCore,
    );
  }
  for (const objectId of validated.reservedObjectIds) {
    draft.world = {
      ...draft.world,
      objects: draft.world.objects.map((object) =>
        object.object_id === objectId
          ? {
              ...object,
              entity_version: object.entity_version + 1,
              occupied_by: [...object.occupied_by, actorId] as typeof object.occupied_by,
            }
          : object),
    };
  }
  const perceivedBy = charactersInLocation(draft, validated.actor.location_id);
  const occupiedAtCommit = occupiedTilesAtCommit(draft, actorId);
  const itemOwnerAtStart = output.item_id === "none"
    ? null
    : draft.runtime.items[output.item_id]?.ownerId ?? null;
  const causeEventIds = draft.runtime.rulesetVersion === "rs_core.1" ||
      validated.decision.trigger.source_event_id === null
    ? []
    : [validated.decision.trigger.source_event_id];
  const ambientLine = selectAmbientLine(draft, {
    actorId,
    path: validated.path,
    output,
    causeEventIds,
    routine: false,
    pendingSeq: draft.world.last_event_seq + 1,
  });
  const started = emit(draft, {
    type: "action_started",
    actorId,
    payload: {
      action_type: output.action_type,
      target_id: output.target_id,
      ...(output.affordance_id === "none" ? {} : { affordance_id: output.affordance_id }),
      ...(output.item_id === "none" ? {} : { item_id: output.item_id, item_mode: output.item_mode }),
      ...(output.action_type === "wait" ? { wait_minutes: output.wait_minutes } : {}),
      end_tick: draft.world.sim_tick + validated.duration,
      path: validated.path,
      reserved_object_ids: validated.reservedObjectIds,
      ...(validated.affordance === undefined ? {} : { animation_key: validated.affordance.animation_key }),
      ...(ambientLine === undefined ? {} : { ambient_line: ambientLine }),
    },
    source,
    decisionId: validated.proposal.decision_id,
    proposalId: committedProposalId,
    causeEventIds,
    perceivedBy,
    logText: legacyCore
      ? profileName(draft, actorId) + "開始" + output.action_type + "。"
      : actionStartedText(draft, actorId, output),
  });
  if (draft.runtime.rulesetVersion !== "rs_core.1" && validated.path.length > 1) {
    emit(draft, {
      type: "environment_event",
      actorId,
      payload: {
        kind: "movement_timing",
        position: { ...(validated.path[0] ?? validated.actor.position) },
        path: validated.path,
        destination: validated.destination,
        end_tick: draft.world.sim_tick + validated.duration,
        ticks_per_tile: draft.worldConfig.time.ticks_per_tile,
      },
      source: "rule",
      decisionId: validated.proposal.decision_id,
      proposalId: committedProposalId,
      causeEventIds: [started.event_id],
      perceivedBy,
      logText: movementTimingText(draft, actorId, output),
    });
  }
  const currentAction: CurrentAction = {
    action_type: output.action_type,
    target_id: output.target_id,
    ...(output.affordance_id === "none" ? {} : { affordance_id: output.affordance_id }),
    ...(output.item_id === "none" ? {} : { item_id: output.item_id }),
    path: validated.path,
    started_tick: draft.world.sim_tick,
    end_tick: draft.world.sim_tick + validated.duration,
    interruptible: validated.affordance?.interruptible ?? true,
    started_event_id: started.event_id,
  };
  replaceCharacter(draft, actorId, (character): CharacterState => ({
    ...character,
    entity_version: character.entity_version + 1,
    current_action: currentAction,
    ...(output.intent === ""
      ? {}
      : { short_term_intent: { text: output.intent, set_tick: draft.world.sim_tick, set_by_event_id: started.event_id } }),
  }));
  if (!legacyCore && !currentAction.interruptible) {
    deferActorPendingDecisions(draft, actorId, currentAction.end_tick);
  }
  const inFlight: InFlightAction = {
    output,
    proposalId: committedProposalId,
    decisionId: validated.proposal.decision_id,
    source,
    destination: validated.destination,
    targetLocationId: validated.targetLocationId,
    reservedObjectIds: validated.reservedObjectIds,
    itemOwnerAtStart,
    pathIndex: 0,
    originalDestination: { ...validated.destination },
    reservedTile: { ...validated.destination },
    reservationStartedTick: draft.world.sim_tick,
    occupiedTilesAtCommit: occupiedAtCommit,
    rerouteAttempted: false,
    destinationWaitTicks: 0,
    lastExclusivePosition: { ...validated.actor.position },
  };
  const { [validated.proposal.decision_id]: _resolved, ...decisions } = draft.runtime.decisions;
  draft.runtime = {
    ...draft.runtime,
    decisions,
    inFlight: { ...draft.runtime.inFlight, [actorId]: inFlight },
    lastModelDecisionTick: source === "fallback" &&
        draft.runtime.rulesetVersion === "rs_core.1"
      ? draft.runtime.lastModelDecisionTick
      : {
          ...draft.runtime.lastModelDecisionTick,
          [actorId]: draft.world.sim_tick,
        },
  };
  if (!legacyCore) reconcileReservations(draft);
  // Acting again (answering a bystander, walking off, ...) ends any wait for a reply.
  clearAwaitingReply(draft, actorId);

  if (output.action_type === "talk_to") {
    startTalk(draft, validated, started, source, committedProposalId);
  }
  const appraisal = appraisalDelta(output.appraisal.feeling);
  if (appraisal !== null && output.appraisal.target_id !== "none") {
    changeRelationship(
      draft,
      actorId,
      output.appraisal.target_id,
      appraisal,
      "rr_appraisal_" + output.appraisal.feeling,
      started.event_id,
      validated.proposal.decision_id,
      committedProposalId,
    );
  }
  emitPerceivedTriggers(draft, started);
  const nextState = finalizeBatch(draft, rng.serialize());
  return {
    ok: true,
    events: nextState.events.slice(oldEventCount),
    newState: nextState,
  };
}
