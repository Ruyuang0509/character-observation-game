import type {
  CharacterState,
  CommittedEvent,
  CurrentAction,
  NeedEffects,
  PendingDecision,
  Position,
  WorldState,
} from "@cog/contracts";

import {
  actionCompletedText,
  movementTimingText,
  participantNames,
  sharedMealCompanionIds,
} from "./activity-text.js";
import { isDramaticPendingDecision } from "./decision-reasons.js";
import {
  ACTION_COMPLETED_PAYLOAD_VERSION,
  decayEntertainmentTolerance,
  ensureEntertainmentTolerance,
  entertainmentKindForAffordance,
  recordEntertainmentCompletion,
  type EntertainmentKind,
} from "./entertainment.js";
import {
  isOccupiedByOther,
  isReservedByOther,
  isStaticWalkable,
  nearestAvailableDestination,
  occupiedTilesAtCommit,
  positionKey,
  reconcileReservations,
  samePosition,
  staticGridFor,
  tileReservationOwner,
} from "./movement.js";
import { findPath } from "./pathfinding.js";
import {
  ensurePlanCompleteBudget,
  planCompleteChainFor,
  planCompletePendingAllowed,
  runtimeWithConsumedPlanCompleteBudget,
  runtimeWithRefilledPlanCompleteBudget,
  runtimeWithPlanCompleteSourceOwner,
} from "./plan-chain.js";
import {
  brushPastCharacter,
  greetingStyleTail,
  personaPackFor,
  selectAmbientLine,
} from "./persona.js";
import {
  addPending,
  beginBatch,
  clearAwaitingReply,
  charactersInLocation,
  deferActorPendingDecisions,
  emit,
  emitPerceivedTriggers,
  finalizeBatch,
  replaceCharacter,
  setAwaitingReply,
  writeMemoriesForEvent,
  type MutableEngineState,
} from "./mutations.js";
import { advanceCore1 } from "./legacy-core-advance.js";
import { SeededRng } from "./rng.js";
import { CURRENT_RULESET_VERSION, rulesetParameters } from "./rulesets.js";
import {
  selectRoutine,
  selectRoutineToLocation,
  type SelectedRoutine,
} from "./routine-selector.js";
import { pathIndexAtTick } from "./timing.js";
import {
  characterById,
  deferBusyPendingDecisions,
  locationAt,
  profileName,
} from "./state.js";
import type {
  AdvanceOptions,
  AdvanceResult,
  ChainEndReason,
  EngineState,
  InFlightAction,
} from "./types.js";

function chainDebugEnabled(): boolean {
  const host = globalThis as {
    readonly process?: { readonly env?: Readonly<Record<string, string | undefined>> };
  };
  return host.process?.env?.["COG_DEBUG_CHAIN"] === "1";
}

function recordChainEndReason(
  draft: MutableEngineState,
  reason: ChainEndReason,
): void {
  if (!chainDebugEnabled()) return;
  const counts = draft.runtime.chainEndReasonCounts ?? {};
  draft.runtime = {
    ...draft.runtime,
    chainEndReasonCounts: {
      ...counts,
      [reason]: (counts[reason] ?? 0) + 1,
    },
  };
}

function clampNeed(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function applyNeedEffects(character: CharacterState, effects: NeedEffects): CharacterState {
  return {
    ...character,
    entity_version: character.entity_version + 1,
    needs: {
      hunger: clampNeed(character.needs.hunger + (effects.hunger ?? 0)),
      energy: clampNeed(character.needs.energy + (effects.energy ?? 0)),
      social: clampNeed(character.needs.social + (effects.social ?? 0)),
      fun: clampNeed(character.needs.fun + (effects.fun ?? 0)),
    },
  };
}

function occupiedAvoidanceGrid(draft: EngineState, actorId: string): {
  readonly width: number;
  readonly height: number;
  readonly blocked: Position[];
} {
  const grid = staticGridFor(draft);
  return {
    width: grid.width,
    height: grid.height,
    blocked: [
      ...grid.blocked,
      ...draft.world.characters
        .filter((character) => character.character_id !== actorId && character.status !== "away")
        .map((character) => character.position),
    ],
  };
}

function releaseReservations(draft: MutableEngineState, actorId: string, action: InFlightAction): void {
  for (const objectId of action.reservedObjectIds) {
    draft.world = {
      ...draft.world,
      objects: draft.world.objects.map((object) =>
        object.object_id === objectId
          ? {
              ...object,
              entity_version: object.entity_version + 1,
              occupied_by: object.occupied_by.filter((id) => id !== actorId) as typeof object.occupied_by,
            }
          : object),
    };
  }
}

function clearAction(draft: MutableEngineState, actorId: string): void {
  replaceCharacter(draft, actorId, (character) => ({
    ...character,
    entity_version: character.entity_version + 1,
    current_action: null,
  }));
  const { [actorId]: _removed, ...inFlight } = draft.runtime.inFlight;
  draft.runtime = { ...draft.runtime, inFlight };
}

function interruptNoPath(
  draft: MutableEngineState,
  actorId: string,
  action: InFlightAction,
  causeEventId: string,
): void {
  const character = characterById(draft, actorId);
  if (character === undefined) return;
  const position = { ...character.position };
  releaseReservations(draft, actorId, action);
  clearAction(draft, actorId);
  const event = emit(draft, {
    type: "action_interrupted",
    actorId,
    payload: {
      action_type: action.output.action_type,
      reason: "NO_PATH",
      position,
      path: [position],
      end_tick: draft.world.sim_tick,
      ticks_per_tile: draft.worldConfig.time.ticks_per_tile,
    },
    source: "rule",
    decisionId: action.decisionId,
    proposalId: action.proposalId,
    causeEventIds: [causeEventId],
    perceivedBy: charactersInLocation(draft, character.location_id),
    logText: profileName(draft, actorId) + "因為路被擋住，只好停下來。",
  });
  addPending(draft, {
    actor_id: actorId,
    reason: "interrupted",
    source_event_id: event.event_id,
    not_before_tick: draft.world.sim_tick,
  });
}

function pathDuration(draft: EngineState, path: readonly Position[]): number {
  return Math.max(1, Math.ceil((path.length - 1) * draft.worldConfig.time.ticks_per_tile));
}

function commitReroute(
  draft: MutableEngineState,
  actorId: string,
  action: InFlightAction,
  path: Position[],
  destination: Position,
  rerouteAttempted: boolean,
): void {
  const character = characterById(draft, actorId);
  const currentAction = character?.current_action;
  if (character === undefined || currentAction === null || currentAction === undefined) return;
  const travelEndTick = draft.world.sim_tick + pathDuration(draft, path);
  const endTick = action.output.action_type === "move_to"
    ? travelEndTick
    : Math.max(currentAction.end_tick, travelEndTick);
  replaceCharacter(draft, actorId, (entry) => ({
    ...entry,
    entity_version: entry.entity_version + 1,
    current_action: entry.current_action === null
      ? null
      : {
          ...entry.current_action,
          path,
          started_tick: draft.world.sim_tick,
          end_tick: endTick,
        },
  }));
  const updated: InFlightAction = {
    ...action,
    destination: { ...destination },
    reservedTile: { ...destination },
    pathIndex: 0,
    occupiedTilesAtCommit: occupiedTilesAtCommit(draft, actorId),
    rerouteAttempted,
    destinationWaitTicks: 0,
    ...(isOccupiedByOther(draft, actorId, character.position)
      ? (action.lastExclusivePosition === undefined
          ? {}
          : { lastExclusivePosition: action.lastExclusivePosition })
      : { lastExclusivePosition: { ...character.position } }),
  };
  draft.runtime = {
    ...draft.runtime,
    inFlight: { ...draft.runtime.inFlight, [actorId]: updated },
  };
  reconcileReservations(draft);
  emit(draft, {
    type: "environment_event",
    actorId,
    payload: {
      kind: "path_rerouted",
      path,
      destination,
      end_tick: endTick,
      position: { ...character.position },
      ticks_per_tile: draft.worldConfig.time.ticks_per_tile,
    },
    source: "rule",
    decisionId: action.decisionId,
    proposalId: action.proposalId,
    causeEventIds: [currentAction.started_event_id],
    perceivedBy: charactersInLocation(draft, character.location_id),
    logText: profileName(draft, actorId) + "調整了前進路線。",
  });
}

function restoreLastExclusivePosition(
  draft: MutableEngineState,
  actorId: string,
  action: InFlightAction,
): void {
  const character = characterById(draft, actorId);
  const fallback = action.lastExclusivePosition;
  if (character === undefined || fallback === undefined || fallback === null ||
      !isOccupiedByOther(draft, actorId, character.position) ||
      isOccupiedByOther(draft, actorId, fallback) ||
      isReservedByOther(draft, actorId, fallback) ||
      !isStaticWalkable(staticGridFor(draft), fallback)) return;
  replaceCharacter(draft, actorId, (entry) => ({
    ...entry,
    entity_version: entry.entity_version + 1,
    position: { ...fallback },
    location_id: locationAt(draft, fallback) ?? entry.location_id,
  }));
}

function releaseForDestinationReplan(
  draft: MutableEngineState,
  actorId: string,
  action: InFlightAction,
): void {
  restoreLastExclusivePosition(draft, actorId, action);
  const character = characterById(draft, actorId);
  const position = character === undefined ? undefined : { ...character.position };
  releaseReservations(draft, actorId, action);
  clearAction(draft, actorId);
  const event = emit(draft, {
    type: "action_interrupted",
    actorId,
    payload: {
      action_type: action.output.action_type,
      reason: "TARGET_BUSY",
      ...(position === undefined
        ? {}
        : {
            position,
            path: [position],
            end_tick: draft.world.sim_tick,
            ticks_per_tile: draft.worldConfig.time.ticks_per_tile,
          }),
    },
    source: "rule",
    decisionId: action.decisionId,
    proposalId: action.proposalId,
    causeEventIds: character?.current_action === null || character?.current_action === undefined
      ? []
      : [character.current_action.started_event_id],
    perceivedBy: charactersInLocation(draft, character?.location_id ?? ""),
    logText: profileName(draft, actorId) + "等不到可用的位置，重新考慮要做的事。",
  });
  addPending(draft, {
    actor_id: actorId,
    reason: "interrupted",
    source_event_id: event.event_id,
    not_before_tick: draft.world.sim_tick,
  });
}

type FinalResolution = "ready" | "deferred" | "cleared";

function resolveFinalTile(
  draft: MutableEngineState,
  actorId: string,
  action: InFlightAction,
): FinalResolution {
  reconcileReservations(draft);
  action = draft.runtime.inFlight[actorId] ?? action;
  const ownsTile = tileReservationOwner(draft, action.destination) === actorId;
  const ownsObject = action.output.action_type !== "interact_with" ||
    action.reservedObjectIds.includes(action.output.target_id);
  if (ownsTile && ownsObject && !isOccupiedByOther(draft, actorId, action.destination)) {
    return "ready";
  }

  const choice = nearestAvailableDestination(draft, actorId, action);
  if (choice !== null) {
    commitReroute(
      draft,
      actorId,
      action,
      choice.path,
      choice.destination,
      action.rerouteAttempted ?? false,
    );
    return "deferred";
  }

  const waits = action.destinationWaitTicks ?? 0;
  if (waits < 1) {
    const character = characterById(draft, actorId);
    const endTick = Math.max(
      character?.current_action?.end_tick ?? draft.world.sim_tick,
      draft.world.sim_tick + 1,
    );
    replaceCharacter(draft, actorId, (entry) => ({
      ...entry,
      entity_version: entry.entity_version + 1,
      current_action: entry.current_action === null
        ? null
        : {
            ...entry.current_action,
            end_tick: endTick,
          },
    }));
    draft.runtime = {
      ...draft.runtime,
      inFlight: {
        ...draft.runtime.inFlight,
        [actorId]: { ...action, destinationWaitTicks: waits + 1 },
      },
    };
    if (character !== undefined) {
      const position = { ...character.position };
      emit(draft, {
        type: "environment_event",
        actorId,
        payload: {
          kind: "movement_waited",
          position,
          path: [position],
          destination: position,
          end_tick: endTick,
          ticks_per_tile: draft.worldConfig.time.ticks_per_tile,
        },
        source: "rule",
        decisionId: action.decisionId,
        proposalId: action.proposalId,
        causeEventIds: character.current_action === null
          ? []
          : [character.current_action.started_event_id],
        perceivedBy: charactersInLocation(draft, character.location_id),
        logText: profileName(draft, actorId) + "暫時等候可用的位置。",
      });
    }
    return "deferred";
  }
  releaseForDestinationReplan(draft, actorId, action);
  return "cleared";
}

function progressPath(draft: MutableEngineState, actorId: string): boolean {
  reconcileReservations(draft);
  let character = characterById(draft, actorId);
  let action = draft.runtime.inFlight[actorId];
  const currentAction = character?.current_action;
  const path = currentAction?.path;
  if (character === undefined || action === undefined || currentAction === null ||
      currentAction === undefined || path === undefined) return true;
  if (path.length <= 1) return resolveFinalTile(draft, actorId, action) !== "cleared";

  const desiredIndex = pathIndexAtTick(
    path.length,
    currentAction.started_tick,
    currentAction.end_tick,
    draft.world.sim_tick,
    draft.worldConfig.time.ticks_per_tile,
  ) ?? action.pathIndex;
  while (action.pathIndex < desiredIndex) {
    const nextIndex: number = action.pathIndex + 1;
    const next: Position | undefined = path[nextIndex];
    if (next === undefined) return true;
    const staticGrid = staticGridFor(draft);
    const isAdjacent = Math.abs(next.x - character.position.x) +
      Math.abs(next.y - character.position.y) === 1;
    if (!isAdjacent || !isStaticWalkable(staticGrid, next)) {
      interruptNoPath(draft, actorId, action, currentAction.started_event_id);
      return false;
    }

    if (nextIndex === path.length - 1) {
      const resolution = resolveFinalTile(draft, actorId, action);
      if (resolution === "cleared") return false;
      if (resolution === "deferred") return true;
      action = draft.runtime.inFlight[actorId] ?? action;
    }

    const occupied = isOccupiedByOther(draft, actorId, next);
    const wasOccupiedAtCommit = (action.occupiedTilesAtCommit ?? []).includes(positionKey(next));
    if (occupied && !wasOccupiedAtCommit && !(action.rerouteAttempted ?? false)) {
      action = { ...action, rerouteAttempted: true };
      draft.runtime = {
        ...draft.runtime,
        inFlight: { ...draft.runtime.inFlight, [actorId]: action },
      };
      const rerouted = findPath(occupiedAvoidanceGrid(draft, actorId), character.position, action.destination);
      if (rerouted !== null) {
        commitReroute(draft, actorId, action, rerouted, action.destination, true);
        return true;
      }
      // A person is temporary, not a wall. A one-tile doorway therefore remains
      // traversable even when no occupied-tile-avoiding alternative exists.
    }

    const nextLocation = locationAt(draft, next) ?? character.location_id;
    replaceCharacter(draft, actorId, (entry) => ({
      ...entry,
      entity_version: entry.entity_version + 1,
      position: { ...next },
      location_id: nextLocation,
    }));
    action = {
      ...action,
      pathIndex: nextIndex,
      ...(occupied ? {} : { lastExclusivePosition: { ...next } }),
    };
    draft.runtime = {
      ...draft.runtime,
      inFlight: { ...draft.runtime.inFlight, [actorId]: action },
    };
    character = characterById(draft, actorId) ?? character;
  }
  return true;
}

function transferItem(
  draft: MutableEngineState,
  actorId: string,
  targetId: string,
  itemId: string,
  action: InFlightAction,
): CommittedEvent {
  replaceCharacter(draft, actorId, (character) => ({
    ...character,
    entity_version: character.entity_version + 1,
    inventory: character.inventory.filter((id) => id !== itemId) as CharacterState["inventory"],
  }));
  replaceCharacter(draft, targetId, (character) => ({
    ...character,
    entity_version: character.entity_version + 1,
    inventory: [...character.inventory, itemId].slice(0, 6) as CharacterState["inventory"],
  }));
  draft.world = {
    ...draft.world,
    items: draft.world.items.map((item) =>
      item.item_id === itemId
        ? { ...item, entity_version: item.entity_version + 1, holder: { kind: "character", id: targetId } }
        : item),
  };
  const actor = characterById(draft, actorId);
  return emit(draft, {
    type: "item_transferred",
    actorId,
    payload: { item_id: itemId, from_id: actorId, to_id: targetId },
    source: "rule",
    decisionId: action.decisionId,
    proposalId: action.proposalId,
    perceivedBy: charactersInLocation(draft, actor?.location_id ?? ""),
    logText: profileName(draft, actorId) + "把物品交給了" + profileName(draft, targetId) + "。",
  });
}

function completeAction(draft: MutableEngineState, actorId: string): CommittedEvent | null {
  const character = characterById(draft, actorId);
  const action = draft.runtime.inFlight[actorId];
  if (character === undefined || character.current_action === null || action === undefined) return null;
  const output = action.output;
  const hadIntent = draft.runtime.rulesetVersion === "rs_m6.1"
    ? character.short_term_intent !== null
    : character.short_term_intent?.set_by_event_id === character.current_action.started_event_id;
  const perceivedBy = charactersInLocation(draft, character.location_id);
  let extraCause: string[] = [];
  let entertainmentKind: EntertainmentKind | null = null;
  let actualFunReduction = 0;
  if (output.action_type === "move_to") {
    replaceCharacter(draft, actorId, (entry) => ({
      ...entry,
      entity_version: entry.entity_version + 1,
      // progressPath is authoritative: completion never teleports an actor past
      // a delayed, rerouted, or occupied final tile.
      location_id: locationAt(draft, entry.position) ?? action.targetLocationId,
      needs: {
        ...entry.needs,
        energy: clampNeed(entry.needs.energy + Math.floor(((entry.current_action?.path?.length ?? 1) - 1) / 10)),
      },
    }));
  } else if (output.action_type === "talk_to") {
    replaceCharacter(draft, actorId, (entry) => applyNeedEffects(entry, { social: -10 }));
  } else if (output.action_type === "interact_with") {
    const object = draft.worldConfig.scene.objects.find((entry) => entry.object_id === output.target_id);
    const affordance = object?.affordances.find((entry) => entry.affordance_id === output.affordance_id);
    if (affordance !== undefined) {
      const funBefore = characterById(draft, actorId)?.needs.fun ?? character.needs.fun;
      replaceCharacter(draft, actorId, (entry) => applyNeedEffects(entry, affordance.effects));
      const funAfter = characterById(draft, actorId)?.needs.fun ?? funBefore;
      entertainmentKind = entertainmentKindForAffordance(affordance);
      actualFunReduction = Math.max(0, funBefore - funAfter);
      if (entertainmentKind !== null) {
        recordEntertainmentCompletion(
          draft,
          actorId,
          entertainmentKind,
          actualFunReduction,
        );
      }
    }
  } else if (output.action_type === "use_item") {
    if (output.item_mode === "consume") {
      const definition = draft.runtime.items[output.item_id]?.definition;
      replaceCharacter(draft, actorId, (entry) => {
        const without = {
          ...entry,
          inventory: entry.inventory.filter((id) => id !== output.item_id) as CharacterState["inventory"],
        };
        return definition?.consume_effects === undefined ? without : applyNeedEffects(without, definition.consume_effects);
      });
      draft.world = {
        ...draft.world,
        items: draft.world.items.map((item) =>
          item.item_id === output.item_id
            ? { ...item, entity_version: item.entity_version + 1, holder: { kind: "consumed", id: actorId } }
            : item),
      };
    } else if (output.item_mode === "give") {
      const transfer = transferItem(draft, actorId, output.target_id, output.item_id, action);
      writeMemoriesForEvent(draft, transfer);
      emitPerceivedTriggers(draft, transfer);
      extraCause = [transfer.event_id];
    } else {
      replaceCharacter(draft, actorId, (entry) => ({
        ...entry,
        entity_version: entry.entity_version + 1,
        inventory: entry.inventory.filter((id) => id !== output.item_id) as CharacterState["inventory"],
      }));
      const objectExists = draft.world.objects.some((object) => object.object_id === output.target_id);
      draft.world = {
        ...draft.world,
        items: draft.world.items.map((item) =>
          item.item_id === output.item_id
            ? {
                ...item,
                entity_version: item.entity_version + 1,
                holder: { kind: objectExists ? "object" : "location", id: output.target_id },
              }
            : item),
      };
    }
  } else {
    replaceCharacter(draft, actorId, (entry) =>
      applyNeedEffects(entry, { energy: -Math.max(1, Math.ceil(output.wait_minutes / 10)) }));
  }
  releaseReservations(draft, actorId, action);
  const completion = emit(draft, {
    type: "action_completed",
    actorId,
    payload: {
      payload_version: ACTION_COMPLETED_PAYLOAD_VERSION,
      action_type: output.action_type,
      target_id: output.target_id,
      ...(output.item_id === "none" ? {} : { item_id: output.item_id, item_mode: output.item_mode }),
      ...(entertainmentKind === null
        ? {}
        : {
            entertainment_kind: entertainmentKind,
            actual_fun_reduction: actualFunReduction,
          }),
      ...(hadIntent ? { plan_completed: true } : {}),
    },
    source: action.source,
    decisionId: action.decisionId,
    proposalId: action.proposalId,
    causeEventIds: [character.current_action.started_event_id, ...extraCause],
    perceivedBy,
    logText: actionCompletedText(draft, actorId, output),
  });
  writeMemoriesForEvent(draft, completion);
  emitPerceivedTriggers(draft, completion);

  if (
    output.action_type === "use_item" &&
    output.item_mode === "consume" &&
    action.itemOwnerAtStart !== null &&
    action.itemOwnerAtStart !== actorId &&
    perceivedBy.filter((id) => id !== actorId).length === 0
  ) {
    const factId = output.item_id === "itm_pudding" ? "sec_ate_pudding" : "sec_consumed_" + output.item_id;
    if (!draft.world.knowledge.some((knowledge) =>
      knowledge.character_id === actorId && knowledge.fact_id === factId)) {
      const secretEvent = emit(draft, {
        type: "knowledge_gained",
        actorId,
        payload: { fact_id: factId, via: "witnessed" },
        source: "rule",
        decisionId: action.decisionId,
        proposalId: action.proposalId,
        causeEventIds: [completion.event_id],
        perceivedBy: [actorId],
        logText: profileName(draft, actorId) + "知道這件事當時沒有人看見。",
      });
      draft.world = {
        ...draft.world,
        knowledge: [...draft.world.knowledge, {
          character_id: actorId,
          fact_id: factId,
          via: "witnessed",
          event_id: secretEvent.event_id,
        }],
      };
      draft.runtime = {
        ...draft.runtime,
        factTexts: {
          ...draft.runtime.factTexts,
          [factId]: profileName(draft, actorId) + "在沒人看見時吃掉了" +
            (draft.runtime.items[output.item_id]?.definition.name ?? output.item_id) + "。",
        },
      };
    }
  }
  clearAction(draft, actorId);
  const spokeToSomeone = output.action_type === "talk_to" &&
    perceivedBy.some((id) => id !== actorId);
  if (draft.runtime.rulesetVersion === "rs_core.1" ||
      draft.runtime.rulesetVersion === "rs_m6.1") {
    if (spokeToSomeone) {
      setAwaitingReply(draft, actorId, completion.event_id);
    } else if (hadIntent) {
      replaceCharacter(draft, actorId, (entry) => ({ ...entry, short_term_intent: null }));
      addPending(draft, {
        actor_id: actorId,
        reason: "plan_complete",
        source_event_id: completion.event_id,
        not_before_tick: draft.world.sim_tick,
      });
    }
    return completion;
  }
  const continuation: PendingDecision = {
    actor_id: actorId,
    reason: "plan_complete",
    source_event_id: completion.event_id,
    not_before_tick: draft.world.sim_tick,
  };
  let continuationAvailable = false;
  let unavailableReason: ChainEndReason | null = null;
  if (spokeToSomeone || hadIntent) {
    const chain = planCompleteChainFor(draft, actorId);
    const rules = rulesetParameters(
      draft.runtime.rulesetVersion ?? CURRENT_RULESET_VERSION,
    ).planComplete;
    const runtimeWithOwner = runtimeWithPlanCompleteSourceOwner(
      draft,
      actorId,
      completion.event_id,
    );
    if (planCompletePendingAllowed({ runtime: runtimeWithOwner }, continuation)) {
      const consumption = runtimeWithConsumedPlanCompleteBudget({
        runtime: runtimeWithOwner,
        world: draft.world,
      });
      if (consumption.consumed) {
        draft.runtime = consumption.runtime;
        continuationAvailable = true;
      } else {
        unavailableReason = "bucket_empty";
      }
    } else if (chain.starterEventId === null) {
      unavailableReason = "no_starter";
    } else if (chain.count >= rules.chainLimit) {
      unavailableReason = "chain_limit";
    } else if (rules.deadlineEndsChain && chain.deadlineUsed) {
      unavailableReason = "deadline_used";
    } else {
      unavailableReason = "other";
    }
  }
  let chainEndReason: ChainEndReason;
  if (spokeToSomeone && continuationAvailable) {
    // Finishing a line is not finishing the plan: the speaker now waits for the
    // answer instead of racing the addressee for the next line (spec 5.2).
    setAwaitingReply(draft, actorId, completion.event_id);
    chainEndReason = "awaiting_reply";
  } else if (hadIntent) {
    replaceCharacter(draft, actorId, (entry) => ({ ...entry, short_term_intent: null }));
    if (continuationAvailable) {
      addPending(draft, continuation);
      const queued = draft.pendingDecisions.some((pending) =>
        pending.actor_id === actorId &&
        pending.reason === "plan_complete" &&
        pending.source_event_id === completion.event_id);
      if (queued) {
        chainEndReason = "queued";
      } else {
        const actor = characterById(draft, actorId);
        chainEndReason = actor?.status !== "active" || actor.current_action !== null
          ? "actor_busy_or_asleep"
          : "other";
      }
    } else {
      chainEndReason = unavailableReason ?? "other";
    }
  } else if (spokeToSomeone) {
    chainEndReason = unavailableReason ?? "other";
  } else {
    chainEndReason = character.short_term_intent === null
      ? "no_intent"
      : "stale_intent_not_set_by_this_action";
  }
  if (action.source === "model") {
    recordChainEndReason(draft, chainEndReason);
  }
  return completion;
}

function routineLogText(
  draft: EngineState,
  actorId: string,
  selected: SelectedRoutine,
  hasBrushAmbient: boolean,
): string {
  const actor = characterById(draft, actorId);
  const legacyNodTarget = selected.path.length <= 1 || actor === undefined
    ? undefined
    : draft.world.characters
        .filter((character) =>
          character.character_id !== actorId &&
          character.status === "active" &&
          character.location_id === actor.location_id)
        .sort((left, right) => left.character_id.localeCompare(right.character_id))[0];
  const sharedMealCompanions = selected.output.action_type === "interact_with" &&
      selected.output.affordance_id === "aff_share_table"
    ? sharedMealCompanionIds(draft, actorId, selected.output)
    : null;
  const historicalMealWording = draft.runtime.rulesetVersion === "rs_m6.1" ||
    draft.runtime.rulesetVersion === "rs_m6.2";
  const activity = sharedMealCompanions === null || historicalMealWording
    ? profileName(draft, actorId) + "開始" + selected.activityLabel +
      "，目標是" + selected.targetLabel + "。"
    : (sharedMealCompanions.length === 0
        ? profileName(draft, actorId)
        : participantNames(draft, actorId, sharedMealCompanions)) +
      "開始" +
      (selected.path.length <= 1 ? "" : "前往") +
      (sharedMealCompanions.length === 0 ? "吃東西" : "一起吃東西") +
      "，目標是" + selected.targetLabel + "。";
  if (draft.runtime.rulesetVersion !== "rs_m7.1" ||
      personaPackFor(draft, actorId) === undefined) {
    return legacyNodTarget === undefined
      ? activity
      : activity + "途中向" + profileName(draft, legacyNodTarget.character_id) + "點了點頭。";
  }
  const brushTarget = brushPastCharacter(draft, actorId, selected.path);
  if (brushTarget === undefined || hasBrushAmbient) return activity;
  return activity + greetingStyleTail(draft, actorId, brushTarget.character_id);
}

function startSelectedRoutine(
  draft: MutableEngineState,
  actorId: string,
  selected: SelectedRoutine,
): void {
  const actor = characterById(draft, actorId);
  if (actor === undefined || actor.current_action !== null) return;
  const occupiedAtCommit = occupiedTilesAtCommit(draft, actorId);

  for (const objectId of selected.reservedObjectIds) {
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
  const ambientLine = selectAmbientLine(draft, {
    actorId,
    path: selected.path,
    output: selected.output,
    routine: true,
    pendingSeq: draft.world.last_event_seq + 1,
  });
  const started = emit(draft, {
    type: "action_started",
    actorId,
    payload: {
      action_type: selected.output.action_type,
      target_id: selected.output.target_id,
      ...(selected.output.affordance_id === "none"
        ? {}
        : { affordance_id: selected.output.affordance_id }),
      ...(selected.output.action_type === "wait"
        ? { wait_minutes: selected.output.wait_minutes }
        : {}),
      end_tick: draft.world.sim_tick + selected.duration,
      path: selected.path,
      reserved_object_ids: selected.reservedObjectIds,
      ...(selected.animationKey === undefined
        ? {}
        : { animation_key: selected.animationKey }),
      ...(ambientLine === undefined ? {} : { ambient_line: ambientLine }),
    },
    source: "rule",
    perceivedBy: charactersInLocation(draft, actor.location_id),
    logText: routineLogText(
      draft,
      actorId,
      selected,
      ambientLine?.slot === "brush_past_stranger" ||
        ambientLine?.slot === "brush_past_familiar",
    ),
  });
  if (selected.path.length > 1) {
    emit(draft, {
      type: "environment_event",
      actorId,
      payload: {
        kind: "movement_timing",
        position: { ...(selected.path[0] ?? actor.position) },
        path: selected.path,
        destination: selected.destination,
        end_tick: draft.world.sim_tick + selected.duration,
        ticks_per_tile: draft.worldConfig.time.ticks_per_tile,
      },
      source: "rule",
      causeEventIds: [started.event_id],
      perceivedBy: charactersInLocation(draft, actor.location_id),
      logText: movementTimingText(draft, actorId, selected.output),
    });
  }
  const current: CurrentAction = {
    action_type: selected.output.action_type,
    target_id: selected.output.target_id,
    ...(selected.output.affordance_id === "none"
      ? {}
      : { affordance_id: selected.output.affordance_id }),
    path: selected.path,
    started_tick: draft.world.sim_tick,
    end_tick: draft.world.sim_tick + selected.duration,
    interruptible: selected.interruptible,
    started_event_id: started.event_id,
  };
  replaceCharacter(draft, actorId, (entry) => ({
    ...entry,
    entity_version: entry.entity_version + 1,
    current_action: current,
  }));
  if (!selected.interruptible) deferActorPendingDecisions(draft, actorId, current.end_tick);
  draft.runtime = {
    ...draft.runtime,
    inFlight: {
      ...draft.runtime.inFlight,
      [actorId]: {
        output: selected.output,
        proposalId: null,
        decisionId: null,
        source: "rule",
        destination: selected.destination,
        targetLocationId: selected.targetLocationId,
        reservedObjectIds: selected.reservedObjectIds,
        itemOwnerAtStart: null,
        pathIndex: 0,
        originalDestination: { ...selected.destination },
        reservedTile: { ...selected.destination },
        reservationStartedTick: draft.world.sim_tick,
        occupiedTilesAtCommit: occupiedAtCommit,
        rerouteAttempted: false,
        destinationWaitTicks: 0,
        lastExclusivePosition: { ...actor.position },
      },
    },
  };
  reconcileReservations(draft);
}

function startRoutine(
  draft: MutableEngineState,
  actorId: string,
  rng: SeededRng,
): SeededRng {
  const actor = characterById(draft, actorId);
  if (actor === undefined || actor.current_action !== null) return rng;
  const selected = selectRoutine(draft, actorId, rng);
  if (selected.kind === "protected") return selected.rng;
  startSelectedRoutine(draft, actorId, selected);
  return selected.rng;
}

function updateNeeds(draft: MutableEngineState): void {
  // Integer-only need steps keep canonical JSON hashes and SQLite round-trips exact.
  // Passive drift is unrelated to an already-open decision, so it deliberately
  // does not bump entity_version and make the actor's own context stale.
  const tick = draft.world.sim_tick;
  draft.world = {
    ...draft.world,
    characters: draft.world.characters.map((character) => ({
      ...character,
      needs: {
        hunger: clampNeed(character.needs.hunger + (tick % 10 === 0 ? 1 : 0)),
        energy: clampNeed(character.needs.energy + (character.status === "asleep"
          ? (tick % 5 === 0 ? -1 : 0)
          : (tick % 20 === 0 ? 1 : 0))),
        social: clampNeed(character.needs.social + (tick % 20 === 0 ? 1 : 0)),
        fun: clampNeed(character.needs.fun + (tick % 30 === 0 ? 1 : 0)),
      },
    })) as WorldState["characters"],
  };
}

function actionHasArrived(draft: EngineState, actorId: string): boolean {
  const character = characterById(draft, actorId);
  const action = draft.runtime.inFlight[actorId];
  const path = character?.current_action?.path;
  if (character === undefined || action === undefined || path === undefined) return false;
  const ownsObject = action.output.action_type !== "interact_with" ||
    action.reservedObjectIds.includes(action.output.target_id);
  return action.pathIndex >= path.length - 1 &&
    samePosition(character.position, action.destination) &&
    !isOccupiedByOther(draft, actorId, character.position) &&
    tileReservationOwner(draft, character.position) === actorId &&
    ownsObject;
}

const OPENING_WITNESS_TARGET = 2;

function emitDirectorPerceivedTriggers(
  draft: MutableEngineState,
  event: CommittedEvent,
): void {
  [...event.perceived_by]
    .sort((left, right) => left.localeCompare(right))
    .forEach((characterId, index) => {
      addPending(draft, {
        actor_id: characterId,
        reason: "perceived_event",
        source_event_id: event.event_id,
        // Stagger co-witnesses so each receives a fresh, causally identical
        // turn instead of opening simultaneous stale contexts.
        not_before_tick: draft.world.sim_tick + index,
      });
    });
}

/**
 * Deals the built-in package beat when its director clock is due. One physical
 * delivery may wait for a witness, so another clock edge cannot replace its
 * cause id. Only characters actually in the location perceive the event.
 */
function dealDueDirectorEvent(draft: MutableEngineState): void {
  if (typeof draft.world.environment.flags["package_waiting_event_id"] === "string") return;
  const openingHook = draft.runtime.rulesetVersion === "rs_m7.1"
    ? draft.personaSetup?.opening_hook
    : null;
  const openingHookFired = openingHook === null || openingHook === undefined
    ? true
    : draft.events.some((event) =>
        event.type === "environment_event" &&
        event.payload["template_id"] === openingHook.template_id);
  const openingPending = openingHook !== null &&
    openingHook !== undefined &&
    !openingHookFired;
  if (!openingPending &&
      draft.world.sim_tick < draft.world.environment.next_director_tick) return;
  const templateId = openingPending
    ? openingHook.template_id
    : "env_package_arrives";
  const template = draft.worldConfig.event_deck.find((entry) =>
    entry.template_id === templateId);
  if (template === undefined || template.location_id === undefined) return;

  const witnesses = charactersInLocation(draft, template.location_id)
    .sort((left, right) => left.localeCompare(right));
  draft.world = {
    ...draft.world,
    environment: {
      ...draft.world.environment,
      next_director_tick: draft.world.sim_tick + template.cooldown_ticks,
    },
  };
  const event = emit(draft, {
    type: "environment_event",
    actorId: null,
    payload: {
      kind: template.template_id,
      template_id: template.template_id,
      location_id: template.location_id,
    },
    source: "director",
    perceivedBy: witnesses,
    logText: template.label + "。",
  });
  if (witnesses.length === 0) {
    draft.world = {
      ...draft.world,
      environment: {
        ...draft.world.environment,
        flags: {
          ...draft.world.environment.flags,
          package_waiting_event_id: event.event_id,
        },
      },
    };
  }
  writeMemoriesForEvent(draft, event);
  emitDirectorPerceivedTriggers(draft, event);
}

function waitingDirectorEvent(draft: EngineState): {
  readonly sourceEventId: string;
  readonly template: EngineState["worldConfig"]["event_deck"][number];
  readonly locationId: string;
} | undefined {
  const sourceEventId = draft.world.environment.flags["package_waiting_event_id"];
  if (typeof sourceEventId !== "string") return undefined;
  const source = draft.events.find((event) =>
    event.event_id === sourceEventId && event.type === "environment_event");
  const templateId = source?.payload["template_id"];
  const locationId = source?.payload["location_id"];
  if (typeof templateId !== "string" || typeof locationId !== "string") return undefined;
  const template = draft.worldConfig.event_deck.find((entry) => entry.template_id === templateId);
  return template === undefined ? undefined : { sourceEventId, template, locationId };
}

/**
 * A waiting delivery rings once through the rule layer: the nearest eligible
 * character, with stable actor-id tie breaking, walks to the genkan. This is
 * not dramatic work; perception is emitted only after arrival.
 */
function summonWaitingDirectorWitness(
  draft: MutableEngineState,
  rng: SeededRng,
): SeededRng {
  const waiting = waitingDirectorEvent(draft);
  if (waiting === undefined) return rng;

  let currentRng = rng;
  while (charactersInLocation(draft, waiting.locationId).length +
      Object.values(draft.runtime.inFlight).filter((action) =>
        action.targetLocationId === waiting.locationId).length <
      OPENING_WITNESS_TARGET) {
    const candidates = [...draft.world.characters]
      // Urgent needs keep their higher behaviour-tree priority. The knock only
      // redirects someone who would otherwise choose scheduled routine work.
      .filter((character) => Object.values(character.needs).every((need) => need <= 85))
      .sort((left, right) => left.character_id.localeCompare(right.character_id))
      .map((character) => ({
        actorId: character.character_id,
        selected: selectRoutineToLocation(
          draft,
          character.character_id,
          waiting.locationId,
          currentRng,
        ),
      }))
      .filter((entry): entry is {
        readonly actorId: string;
        readonly selected: SelectedRoutine;
      } => entry.selected !== null)
      .sort((left, right) =>
        left.selected.path.length - right.selected.path.length ||
        left.actorId.localeCompare(right.actorId));
    const reception = candidates[0];
    if (reception === undefined) break;
    startSelectedRoutine(draft, reception.actorId, reception.selected);
    currentRng = reception.selected.rng;
  }
  return currentRng;
}

/** Emits the first actual perception when an unwitnessed delivery is found. */
function noticeWaitingDirectorEvent(draft: MutableEngineState): void {
  const waiting = waitingDirectorEvent(draft);
  if (waiting === undefined) return;
  const witnesses = charactersInLocation(draft, waiting.locationId)
    .sort((left, right) => left.localeCompare(right));
  if (witnesses.length === 0) return;
  const inboundWitnesses = Object.entries(draft.runtime.inFlight).filter(([actorId, action]) =>
    !witnesses.includes(actorId) && action.targetLocationId === waiting.locationId);
  if (witnesses.length < OPENING_WITNESS_TARGET && inboundWitnesses.length > 0) return;

  const { package_waiting_event_id: _noticed, ...flags } =
    draft.world.environment.flags;
  draft.world = {
    ...draft.world,
    environment: {
      ...draft.world.environment,
      // Historical rules restarted the package cooldown on notice. Preserve
      // those sealed hashes; rs_m7.1 keeps the deadline established when its
      // opening delivery was committed.
      ...(draft.runtime.rulesetVersion === "rs_m7.1"
        ? {}
        : { next_director_tick: draft.world.sim_tick + waiting.template.cooldown_ticks }),
      flags,
    },
  };
  const event = emit(draft, {
    type: "environment_event",
    actorId: null,
    payload: {
      kind: waiting.template.template_id,
      template_id: waiting.template.template_id,
      location_id: waiting.locationId,
      phase: "noticed",
    },
    source: "director",
    causeEventIds: [waiting.sourceEventId],
    perceivedBy: witnesses,
    logText: witnesses.length === 1
      ? profileName(draft, witnesses[0] ?? "") + "注意到" + waiting.template.label + "。"
      : waiting.template.label + "被看見了。",
  });
  writeMemoriesForEvent(draft, event);
  emitDirectorPerceivedTriggers(draft, event);
}

function isHoldingForDirectorWitness(
  draft: EngineState,
  actorId: string,
): boolean {
  const waiting = waitingDirectorEvent(draft);
  const actor = characterById(draft, actorId);
  if (waiting === undefined || actor?.location_id !== waiting.locationId) return false;
  return Object.entries(draft.runtime.inFlight).some(([otherActorId, action]) =>
    otherActorId !== actorId && action.targetLocationId === waiting.locationId);
}

export function advance(
  state: EngineState,
  ticks: number,
  rng: SeededRng,
  options: AdvanceOptions = {},
): AdvanceResult {
  if (state.runtime.rulesetVersion === "rs_core.1") {
    return advanceCore1(state, ticks, rng);
  }
  if (!Number.isInteger(ticks) || ticks < 0) throw new Error("ticks must be a non-negative integer.");
  if (ticks === 0) return { events: [], newState: deferBusyPendingDecisions(state) };
  const oldEventCount = state.events.length;
  const prepared = ensurePlanCompleteBudget(
    ensureEntertainmentTolerance(deferBusyPendingDecisions(state)),
  );
  const draft = beginBatch(prepared);
  let currentRng = rng;
  for (let count = 0; count < ticks; count += 1) {
    draft.world = { ...draft.world, sim_tick: draft.world.sim_tick + 1 };
    draft.runtime = runtimeWithRefilledPlanCompleteBudget(draft, draft.world.sim_tick);
    decayEntertainmentTolerance(draft, draft.world.sim_tick);
    updateNeeds(draft);
    reconcileReservations(draft);
    const activeAtStart = Object.keys(draft.runtime.inFlight).sort();
    for (const actorId of activeAtStart) {
      if (!progressPath(draft, actorId)) continue;
      const character = characterById(draft, actorId);
      if (character?.current_action !== null &&
          character?.current_action !== undefined &&
          character.current_action.end_tick <= draft.world.sim_tick &&
          actionHasArrived(draft, actorId)) {
        completeAction(draft, actorId);
      }
    }
    dealDueDirectorEvent(draft);
    currentRng = summonWaitingDirectorWitness(draft, currentRng);
    noticeWaitingDirectorEvent(draft);
    for (const character of [...draft.world.characters]
      .sort((left, right) => left.character_id.localeCompare(right.character_id))) {
      if (character.current_action !== null || character.status !== "active") continue;
      if (draft.pendingDecisions.some((pending) =>
        pending.actor_id === character.character_id &&
        isDramaticPendingDecision(pending)) ||
          Object.values(draft.runtime.decisions).some((decision) =>
            decision.actorId === character.character_id)) continue;
      const awaiting = draft.runtime.awaitingReply?.[character.character_id];
      if (awaiting !== undefined) {
        if (draft.world.sim_tick < awaiting.untilTick) continue;
        if (draft.runtime.rulesetVersion === "rs_core.1" ||
            draft.runtime.rulesetVersion === "rs_m6.1") {
          clearAwaitingReply(draft, character.character_id);
          if (character.short_term_intent !== null) {
            replaceCharacter(draft, character.character_id, (entry) => ({
              ...entry,
              short_term_intent: null,
            }));
          }
          addPending(draft, {
            actor_id: character.character_id,
            reason: "plan_complete",
            source_event_id: awaiting.sourceEventId,
            not_before_tick: draft.world.sim_tick,
          });
          continue;
        }
        // Nobody answered. A deadline may consume one remaining slot, but it
        // never reopens a capped chain.
        clearAwaitingReply(draft, character.character_id);
        const sourceCompletion = draft.events.find((event) =>
          event.event_id === awaiting.sourceEventId && event.type === "action_completed");
        if (character.short_term_intent !== null && sourceCompletion?.cause_event_ids.some(
          (eventId) => eventId === character.short_term_intent?.set_by_event_id,
        ) === true) {
          replaceCharacter(draft, character.character_id, (entry) => ({ ...entry, short_term_intent: null }));
        }
        const deadline: PendingDecision = {
          actor_id: character.character_id,
          reason: "plan_complete",
          source_event_id: awaiting.sourceEventId,
          not_before_tick: draft.world.sim_tick,
        };
        if (planCompletePendingAllowed(draft, deadline)) {
          addPending(draft, deadline);
          continue;
        }
      }
      // A waiting co-witness is below reply deadlines and urgent needs in the
      // behaviour tree. It may hold only otherwise-scheduled routine work.
      if (isHoldingForDirectorWitness(draft, character.character_id) &&
          Object.values(character.needs).every((need) => need <= 85)) continue;
      currentRng = startRoutine(draft, character.character_id, currentRng);
    }
    reconcileReservations(draft);
    if (options.stopWhen?.(draft) === true) break;
  }
  const nextState = finalizeBatch(draft, currentRng.serialize());
  return { events: nextState.events.slice(oldEventCount), newState: nextState };
}
