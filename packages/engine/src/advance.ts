import type {
  CharacterState,
  CommittedEvent,
  CurrentAction,
  NeedEffects,
  Position,
  WorldState,
} from "@cog/contracts";

import {
  isOccupiedByOther,
  isReservedByOther,
  isStaticWalkable,
  nearestAvailableDestination,
  occupiedTilesAtCommit,
  pathToObjectSeat,
  positionKey,
  reconcileReservations,
  samePosition,
  staticGridFor,
  tileReservationOwner,
} from "./movement.js";
import { findPath } from "./pathfinding.js";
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
import { SeededRng } from "./rng.js";
import { pathIndexAtTick } from "./timing.js";
import {
  characterById,
  deferBusyPendingDecisions,
  locationAt,
  profileName,
} from "./state.js";
import type {
  AdvanceResult,
  EngineState,
  InFlightAction,
} from "./types.js";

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
  if (character === undefined || fallback === undefined ||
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
  const perceivedBy = charactersInLocation(draft, character.location_id);
  let extraCause: string[] = [];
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
    if (affordance !== undefined) replaceCharacter(draft, actorId, (entry) => applyNeedEffects(entry, affordance.effects));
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
      action_type: output.action_type,
      target_id: output.target_id,
      ...(output.item_id === "none" ? {} : { item_id: output.item_id, item_mode: output.item_mode }),
    },
    source: action.source,
    decisionId: action.decisionId,
    proposalId: action.proposalId,
    causeEventIds: [character.current_action.started_event_id, ...extraCause],
    perceivedBy,
    logText: profileName(draft, actorId) + "完成了" + output.action_type + "。",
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
  const hadIntent = character.short_term_intent !== null;
  clearAction(draft, actorId);
  const spokeToSomeone = output.action_type === "talk_to" &&
    perceivedBy.some((id) => id !== actorId);
  if (spokeToSomeone) {
    // Finishing a line is not finishing the plan: the speaker now waits for the
    // answer instead of racing the addressee for the next line (spec 5.2).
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

function routineOutput(actionType: "move_to" | "interact_with" | "wait", targetId: string, affordanceId = "none"): InFlightAction["output"] {
  return {
    action_type: actionType,
    target_id: targetId,
    affordance_id: affordanceId,
    item_id: "none",
    item_mode: "none",
    utterance: "",
    tone: "none",
    share_fact_id: "none",
    wait_minutes: actionType === "wait" ? 5 : 0,
    intent: "",
    appraisal: { target_id: "none", feeling: "none" },
    desired_but_unavailable: "",
  };
}

function startRoutine(
  draft: MutableEngineState,
  actorId: string,
  reason: "need_urgent" | "idle",
  rng: SeededRng,
): SeededRng {
  const actor = characterById(draft, actorId);
  if (actor === undefined || actor.current_action !== null) return rng;
  const needs = Object.entries(actor.needs).sort((left, right) =>
    right[1] - left[1] || left[0].localeCompare(right[0]));
  const highest = needs[0]?.[0] as keyof CharacterState["needs"] | undefined;
  const candidates = highest === undefined ? [] : draft.worldConfig.scene.objects.flatMap((object) =>
    object.affordances
      .filter((affordance) => {
        const objectState = draft.world.objects.find((entry) => entry.object_id === object.object_id);
        const hasRequiredItem = affordance.requires_item_tag === undefined ||
          actor.inventory.some((itemId) =>
            (draft.runtime.items[itemId]?.definition.tags as readonly string[] | undefined)
              ?.includes(affordance.requires_item_tag ?? "") ?? false);
        return (affordance.effects[highest] ?? 0) < 0 &&
          (objectState?.occupied_by.length ?? 0) < affordance.capacity &&
          hasRequiredItem;
      })
      .map((affordance) => ({
        object,
        affordance,
        utility: -(affordance.effects[highest] ?? 0) * actor.needs[highest],
      })));
  candidates.sort((left, right) =>
    right.utility - left.utility ||
    left.object.object_id.localeCompare(right.object.object_id) ||
    left.affordance.affordance_id.localeCompare(right.affordance.affordance_id));
  let chosen = candidates[0];
  let nextRng = rng;
  if (candidates.length > 1 && candidates[0]?.utility === candidates[1]?.utility) {
    const draw = rng.integer(0, candidates.filter((entry) => entry.utility === candidates[0]?.utility).length - 1);
    chosen = candidates[draw.value];
    nextRng = draw.rng;
  }
  let output = routineOutput("wait", "none");
  let path: Position[] = [{ ...actor.position }];
  let destination = { ...actor.position };
  let targetLocationId = actor.location_id;
  let duration = 5;
  let reserved: string[] = [];
  let interruptible = true;
  if (chosen !== undefined) {
    const route = pathToObjectSeat(draft, actor.position, chosen.object.object_id);
    if (route !== null) {
      path = route;
      destination = route[route.length - 1] ?? actor.position;
      targetLocationId = chosen.object.location_id;
      if (chosen.object.location_id === actor.location_id) {
        output = routineOutput("interact_with", chosen.object.object_id, chosen.affordance.affordance_id);
        duration = Math.max(chosen.affordance.duration_ticks, pathDuration(draft, route));
        reserved = [chosen.object.object_id];
        interruptible = chosen.affordance.interruptible ?? true;
      } else {
        output = routineOutput("move_to", chosen.object.object_id);
        duration = Math.max(1, Math.ceil((route.length - 1) * draft.worldConfig.time.ticks_per_tile));
      }
    }
  }
  for (const objectId of reserved) {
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
  const started = emit(draft, {
    type: "action_started",
    actorId,
    payload: {
      action_type: output.action_type,
      target_id: output.target_id,
      ...(output.affordance_id === "none" ? {} : { affordance_id: output.affordance_id }),
      ...(output.action_type === "wait" ? { wait_minutes: output.wait_minutes } : {}),
      end_tick: draft.world.sim_tick + duration,
      path,
      reserved_object_ids: reserved,
    },
    source: "rule",
    perceivedBy: charactersInLocation(draft, actor.location_id),
    logText: profileName(draft, actorId) + "依照自己的需要開始例行活動。",
  });
  if (path.length > 1) {
    emit(draft, {
      type: "environment_event",
      actorId,
      payload: {
        kind: "movement_timing",
        position: { ...(path[0] ?? actor.position) },
        path,
        destination,
        end_tick: draft.world.sim_tick + duration,
        ticks_per_tile: draft.worldConfig.time.ticks_per_tile,
      },
      source: "rule",
      causeEventIds: [started.event_id],
      perceivedBy: charactersInLocation(draft, actor.location_id),
      logText: "",
    });
  }
  const current: CurrentAction = {
    action_type: output.action_type,
    target_id: output.target_id,
    ...(output.affordance_id === "none" ? {} : { affordance_id: output.affordance_id }),
    path,
    started_tick: draft.world.sim_tick,
    end_tick: draft.world.sim_tick + duration,
    interruptible,
    started_event_id: started.event_id,
  };
  replaceCharacter(draft, actorId, (entry) => ({
    ...entry,
    entity_version: entry.entity_version + 1,
    current_action: current,
  }));
  if (!interruptible) deferActorPendingDecisions(draft, actorId, current.end_tick);
  draft.runtime = {
    ...draft.runtime,
    inFlight: {
      ...draft.runtime.inFlight,
      [actorId]: {
        output,
        proposalId: null,
        decisionId: null,
        source: "rule",
        destination,
        targetLocationId,
        reservedObjectIds: reserved,
        itemOwnerAtStart: null,
        pathIndex: 0,
        originalDestination: { ...destination },
        reservedTile: { ...destination },
        reservationStartedTick: draft.world.sim_tick,
        occupiedTilesAtCommit: occupiedTilesAtCommit(draft, actorId),
        rerouteAttempted: false,
        destinationWaitTicks: 0,
        lastExclusivePosition: { ...actor.position },
      },
    },
  };
  reconcileReservations(draft);
  return nextRng;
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

export function advance(
  state: EngineState,
  ticks: number,
  rng: SeededRng,
): AdvanceResult {
  if (!Number.isInteger(ticks) || ticks < 0) throw new Error("ticks must be a non-negative integer.");
  if (ticks === 0) return { events: [], newState: deferBusyPendingDecisions(state) };
  const oldEventCount = state.events.length;
  const draft = beginBatch(deferBusyPendingDecisions(state));
  let currentRng = rng;
  for (let count = 0; count < ticks; count += 1) {
    draft.world = { ...draft.world, sim_tick: draft.world.sim_tick + 1 };
    updateNeeds(draft);
    reconcileReservations(draft);
    const activeAtStart = Object.keys(draft.runtime.inFlight).sort();
    const completionEventByActor = new Map<string, string>();
    for (const actorId of activeAtStart) {
      if (!progressPath(draft, actorId)) continue;
      const character = characterById(draft, actorId);
      if (character?.current_action !== null &&
          character?.current_action !== undefined &&
          character.current_action.end_tick <= draft.world.sim_tick &&
          actionHasArrived(draft, actorId)) {
        const completion = completeAction(draft, actorId);
        if (completion !== null) completionEventByActor.set(actorId, completion.event_id);
      }
    }
    for (const character of [...draft.world.characters]
      .sort((left, right) => left.character_id.localeCompare(right.character_id))) {
      if (character.current_action !== null || character.status !== "active") continue;
      if (draft.pendingDecisions.some((pending) =>
        pending.actor_id === character.character_id) ||
          Object.values(draft.runtime.decisions).some((decision) =>
            decision.actorId === character.character_id)) continue;
      const awaiting = draft.runtime.awaitingReply?.[character.character_id];
      if (awaiting !== undefined) {
        if (draft.world.sim_tick < awaiting.untilTick) continue;
        // Nobody answered: let the speaker decide again (say more, or move on).
        clearAwaitingReply(draft, character.character_id);
        if (character.short_term_intent !== null) {
          replaceCharacter(draft, character.character_id, (entry) => ({ ...entry, short_term_intent: null }));
        }
        addPending(draft, {
          actor_id: character.character_id,
          reason: "plan_complete",
          source_event_id: awaiting.sourceEventId,
          not_before_tick: draft.world.sim_tick,
        });
        continue;
      }
      const urgent = Object.values(character.needs).some((value) => value > 85);
      if (urgent) {
        currentRng = startRoutine(draft, character.character_id, "need_urgent", currentRng);
      } else {
        const elapsed = draft.world.sim_tick -
          (draft.runtime.lastModelDecisionTick[character.character_id] ?? Number.NEGATIVE_INFINITY);
        if (elapsed < 30) {
          currentRng = startRoutine(draft, character.character_id, "idle", currentRng);
        } else {
          addPending(draft, {
            actor_id: character.character_id,
            reason: "idle",
            source_event_id: completionEventByActor.get(character.character_id) ?? null,
            not_before_tick: draft.world.sim_tick,
          });
        }
      }
    }
    reconcileReservations(draft);
  }
  const nextState = finalizeBatch(draft, currentRng.serialize());
  return { events: nextState.events.slice(oldEventCount), newState: nextState };
}
