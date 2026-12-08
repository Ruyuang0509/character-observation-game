import type {
  Affordance,
  CharacterState,
  LegalAction,
  ModelOutput,
  ObjectDef,
  Position,
} from "@cog/contracts";

import { isDramaticPendingDecision } from "./decision-reasons.js";
import {
  entertainmentKindForAffordance,
  entertainmentToleranceFor,
  type EntertainmentKind,
} from "./entertainment.js";
import {
  isOccupiedByOther,
  isReservedByOther,
  isStaticWalkable,
  objectSeatTiles,
  positionInLocation,
  staticGridFor,
} from "./movement.js";
import { findPath } from "./pathfinding.js";
import {
  isAwake,
  personaEnabled,
  personaLevelMultiplier,
  personaParamsFor,
  personaScheduleShiftMinutes,
} from "./persona.js";
import { SeededRng } from "./rng.js";
import { characterById } from "./state.js";
import type { EngineState } from "./types.js";

type NeedName = keyof CharacterState["needs"];

const NEED_NAMES: readonly NeedName[] = ["energy", "fun", "hunger", "social"];

interface ActivityCandidate {
  readonly candidateId: string;
  readonly object: ObjectDef;
  readonly affordance: Affordance;
  readonly path: Position[];
  readonly entertainmentKind: EntertainmentKind | null;
}

export interface SelectedRoutine {
  readonly kind: "activity" | "stroll" | "wait";
  readonly output: ModelOutput;
  readonly rng: SeededRng;
  readonly path: Position[];
  readonly destination: Position;
  readonly targetLocationId: string;
  readonly duration: number;
  readonly reservedObjectIds: string[];
  readonly interruptible: boolean;
  readonly activityLabel: string;
  readonly targetLabel: string;
  readonly animationKey?: string;
}

export interface ProtectedRoutine {
  readonly kind: "protected";
  readonly rng: SeededRng;
}

export type RoutineSelection = SelectedRoutine | ProtectedRoutine;

export interface RoutineSelectionOptions {
  readonly ignoreDecisionId?: string;
  readonly allowInterruptibleCurrent?: boolean;
  readonly legalActions?: readonly LegalAction[];
  readonly excludedOutputKeys?: readonly string[];
}

function clampNeed(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function routineOutput(
  actionType: "move_to" | "interact_with" | "wait",
  targetId: string,
  affordanceId = "none",
): ModelOutput {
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

export function routineOutputKey(output: ModelOutput): string {
  return [
    output.action_type,
    output.target_id,
    output.affordance_id,
    output.item_id,
    output.item_mode,
  ].join("::");
}

function isRoutineOutputAllowed(
  output: ModelOutput,
  options: RoutineSelectionOptions,
): boolean {
  if (options.excludedOutputKeys?.includes(routineOutputKey(output)) === true) return false;
  if (options.legalActions === undefined) return true;
  const action = options.legalActions.find((entry) =>
    entry.action_type === output.action_type);
  const offered = action?.options.find((entry) =>
    entry.target_id === output.target_id);
  if (offered === undefined) return false;
  return output.affordance_id === "none" ||
    (offered.affordance_ids as readonly string[] | undefined)
      ?.includes(output.affordance_id) === true;
}

function comparePath(left: readonly Position[], right: readonly Position[]): number {
  const leftEnd = left[left.length - 1];
  const rightEnd = right[right.length - 1];
  return left.length - right.length ||
    (leftEnd?.y ?? 0) - (rightEnd?.y ?? 0) ||
    (leftEnd?.x ?? 0) - (rightEnd?.x ?? 0);
}

function pathDuration(state: EngineState, path: readonly Position[]): number {
  return Math.max(1, Math.ceil((path.length - 1) * state.worldConfig.time.ticks_per_tile));
}

function pathToAvailableObjectSeat(
  state: EngineState,
  actorId: string,
  start: Position,
  objectId: string,
): Position[] | null {
  const grid = staticGridFor(state);
  const paths = objectSeatTiles(state, objectId)
    .filter((seat) =>
      !isOccupiedByOther(state, actorId, seat) &&
      !isReservedByOther(state, actorId, seat))
    .map((seat) => findPath(grid, start, seat))
    .filter((path): path is Position[] => path !== null)
    .sort(comparePath);
  return paths[0] ?? null;
}

function hasRequiredItem(
  state: EngineState,
  actor: CharacterState,
  affordance: Affordance,
): boolean {
  return affordance.requires_item_tag === undefined || actor.inventory.some((itemId) =>
    (state.runtime.items[itemId]?.definition.tags as readonly string[] | undefined)
      ?.includes(affordance.requires_item_tag ?? "") ?? false);
}

function isActorsPersonalObject(actorId: string, objectId: string): boolean {
  if (!objectId.startsWith("obj_bed_") && !objectId.startsWith("obj_desk_")) return true;
  return objectId.endsWith(actorId.replace(/^chr_/u, ""));
}

function feasibleActivities(
  state: EngineState,
  actor: CharacterState,
): ActivityCandidate[] {
  const candidates = state.worldConfig.scene.objects.flatMap((object) => {
    if (!isActorsPersonalObject(actor.character_id, object.object_id)) return [];
    const objectState = state.world.objects.find((entry) => entry.object_id === object.object_id);
    const route = pathToAvailableObjectSeat(
      state,
      actor.character_id,
      actor.position,
      object.object_id,
    );
    if (route === null) return [];
    return object.affordances.flatMap((affordance) => {
      const occupiedByOthers = objectState?.occupied_by.filter((id) =>
        id !== actor.character_id).length ?? 0;
      if (occupiedByOthers >= affordance.capacity ||
          !hasRequiredItem(state, actor, affordance)) return [];
      const entertainmentKind = entertainmentKindForAffordance(affordance);
      if (entertainmentKind !== null &&
          entertainmentToleranceFor(state, actor.character_id, entertainmentKind).excluded) return [];
      return [{
        candidateId: object.object_id + "::" + affordance.affordance_id,
        object,
        affordance,
        path: route,
        entertainmentKind,
      }];
    });
  });
  return candidates.sort((left, right) =>
    left.candidateId.localeCompare(right.candidateId));
}

function scheduleWeight(
  candidate: ActivityCandidate,
  need: NeedName,
  simTick: number,
): number {
  const minute = ((simTick % 1440) + 1440) % 1440;
  const hour = Math.floor(minute / 60);
  const mealTime = (hour >= 7 && hour < 9) ||
    (hour >= 12 && hour < 14) ||
    (hour >= 18 && hour < 21);
  const night = hour >= 22 || hour < 6;
  const evening = hour >= 17 && hour < 24;
  const affordanceId = candidate.affordance.affordance_id;

  if (affordanceId.includes("sleep")) return need === "energy" ? (night ? 220 : 45) : 100;
  if (need === "hunger") return mealTime ? 180 : 90;
  if (candidate.entertainmentKind === "watch_tv" && need === "fun") return evening ? 170 : 75;
  if (candidate.entertainmentKind === "desk_work" && need === "fun") {
    return hour >= 8 && hour < 23 ? 135 : 70;
  }
  if (candidate.entertainmentKind === "watch_rain" && (need === "fun" || need === "social")) {
    return evening ? 145 : 100;
  }
  if (need === "social") return evening ? 135 : 90;
  if (need === "energy") return night ? 150 : 85;
  return 100;
}

function normalScore(
  state: EngineState,
  actor: CharacterState,
  candidate: ActivityCandidate,
): number {
  const hasPersona = personaEnabled(state);
  const params = personaParamsFor(state, actor.character_id);
  const scoringTick = hasPersona
    ? state.world.sim_tick - personaScheduleShiftMinutes(params.schedule_shift)
    : state.world.sim_tick;
  let score = 0;
  for (const need of NEED_NAMES) {
    const before = actor.needs[need];
    const after = clampNeed(before + (candidate.affordance.effects[need] ?? 0));
    const actualChange = after - before;
    let weight = scheduleWeight(candidate, need, scoringTick);
    if (hasPersona) {
      weight = Math.trunc(weight * personaLevelMultiplier(params.need_weight[need]));
      if (need === "fun" &&
          (candidate.entertainmentKind === "watch_tv" ||
           candidate.entertainmentKind === "desk_work" ||
           candidate.entertainmentKind === "watch_rain")) {
        weight = Math.trunc(
          weight * personaLevelMultiplier(params.entertainment_pref[candidate.entertainmentKind]),
        );
      }
    }
    if (actualChange < 0) score += before * -actualChange * weight;
    else if (actualChange > 0) score -= Math.max(1, before) * actualChange * weight;
  }
  const personal = candidate.object.object_id.endsWith(
    actor.character_id.replace(/^chr_/u, ""),
  );
  if (personal) score = Math.trunc(score * 1.25);
  if (hasPersona && state.world.characters.some((other) =>
    other.character_id !== actor.character_id &&
    isAwake(other) &&
    other.location_id === candidate.object.location_id)) {
    score = Math.trunc(score * personaLevelMultiplier(params.sociability));
  }
  return score;
}

/** Inspectable score helper used by the fixed persona selector unit cases. */
export function routineScoreForTesting(
  state: EngineState,
  actorId: string,
  objectId: string,
  affordanceId: string,
): number | undefined {
  const actor = characterById(state, actorId);
  if (actor === undefined) return undefined;
  const candidate = feasibleActivities(state, actor).find((entry) =>
    entry.object.object_id === objectId &&
    entry.affordance.affordance_id === affordanceId);
  return candidate === undefined ? undefined : normalScore(state, actor, candidate);
}

function actualReduction(
  actor: CharacterState,
  affordance: Affordance,
  need: NeedName,
): number {
  const before = actor.needs[need];
  return before - clampNeed(before + (affordance.effects[need] ?? 0));
}

function pickStableTie<T extends { readonly candidateId: string }>(
  candidates: readonly T[],
  rng: SeededRng,
): { readonly chosen: T | undefined; readonly rng: SeededRng } {
  if (candidates.length <= 1) return { chosen: candidates[0], rng };
  const ordered = [...candidates].sort((left, right) =>
    left.candidateId.localeCompare(right.candidateId));
  const draw = rng.integer(0, ordered.length - 1);
  return { chosen: ordered[draw.value], rng: draw.rng };
}

function selectedActivity(
  state: EngineState,
  actor: CharacterState,
  candidate: ActivityCandidate,
  rng: SeededRng,
): SelectedRoutine {
  const local = candidate.object.location_id === actor.location_id;
  const output = outputForActivity(actor, candidate);
  const destination = candidate.path[candidate.path.length - 1] ?? actor.position;
  return {
    kind: "activity",
    output,
    rng,
    path: candidate.path,
    destination: { ...destination },
    targetLocationId: candidate.object.location_id,
    duration: local
      ? Math.max(candidate.affordance.duration_ticks, pathDuration(state, candidate.path))
      : pathDuration(state, candidate.path),
    reservedObjectIds: local ? [candidate.object.object_id] : [],
    interruptible: local ? (candidate.affordance.interruptible ?? true) : true,
    activityLabel: local ? candidate.affordance.label : "前往" + candidate.affordance.label,
    targetLabel: candidate.object.name,
    ...(local ? { animationKey: candidate.affordance.animation_key } : {}),
  };
}

function outputForActivity(
  actor: CharacterState,
  candidate: ActivityCandidate,
): ModelOutput {
  return candidate.object.location_id === actor.location_id
    ? routineOutput(
        "interact_with",
        candidate.object.object_id,
        candidate.affordance.affordance_id,
      )
    : routineOutput("move_to", candidate.object.object_id);
}

function pathToAvailableLocation(
  state: EngineState,
  actor: CharacterState,
  locationId: string,
): Position[] | null {
  const location = state.worldConfig.scene.locations.find((entry) =>
    entry.location_id === locationId);
  if (location === undefined) return null;
  const grid = staticGridFor(state);
  const paths: Position[][] = [];
  for (let y = location.bounds.y; y < location.bounds.y + location.bounds.h; y += 1) {
    for (let x = location.bounds.x; x < location.bounds.x + location.bounds.w; x += 1) {
      const destination = { x, y };
      if (!isStaticWalkable(grid, destination) ||
          !positionInLocation(state, destination, locationId) ||
          isOccupiedByOther(state, actor.character_id, destination) ||
          isReservedByOther(state, actor.character_id, destination)) continue;
      const path = findPath(grid, actor.position, destination);
      if (path !== null && path.length > 1) paths.push(path);
    }
  }
  paths.sort(comparePath);
  return paths[0] ?? null;
}

function selectStroll(
  state: EngineState,
  actor: CharacterState,
  rng: SeededRng,
  options: RoutineSelectionOptions,
): SelectedRoutine | null {
  const all = state.worldConfig.scene.locations
    .filter((location) => location.location_id !== actor.location_id)
    .map((location) => ({
      candidateId: location.location_id,
      location,
      path: pathToAvailableLocation(state, actor, location.location_id),
    }))
    .filter((entry): entry is typeof entry & { readonly path: Position[] } =>
      entry.path !== null)
    .filter((entry) =>
      isRoutineOutputAllowed(routineOutput("move_to", entry.location.location_id), options))
    .sort((left, right) => left.candidateId.localeCompare(right.candidateId));
  const publicLocations = all.filter((entry) =>
    !entry.location.location_id.startsWith("loc_room_"));
  const candidates = publicLocations.length > 0 ? publicLocations : all;
  const picked = pickStableTie(candidates, rng);
  if (picked.chosen === undefined) return null;
  const destination = picked.chosen.path[picked.chosen.path.length - 1] ?? actor.position;
  return {
    kind: "stroll",
    output: routineOutput("move_to", picked.chosen.location.location_id),
    rng: picked.rng,
    path: picked.chosen.path,
    destination: { ...destination },
    targetLocationId: picked.chosen.location.location_id,
    duration: pathDuration(state, picked.chosen.path),
    reservedObjectIds: [],
    interruptible: true,
    activityLabel: "散步",
    targetLabel: picked.chosen.location.name,
  };
}

function isProtected(
  state: EngineState,
  actor: CharacterState,
  options: RoutineSelectionOptions,
): boolean {
  if (actor.status !== "active") return true;
  if (actor.current_action !== null &&
      (!(options.allowInterruptibleCurrent ?? false) || !actor.current_action.interruptible)) return true;
  if (state.runtime.awaitingReply?.[actor.character_id] !== undefined) return true;
  if (state.pendingDecisions.some((pending) =>
    pending.actor_id === actor.character_id && isDramaticPendingDecision(pending))) return true;
  return Object.entries(state.runtime.decisions).some(([decisionId, decision]) =>
    decision.actorId === actor.character_id && decisionId !== options.ignoreDecisionId);
}

/**
 * Builds a deterministic rule movement to one specific location. Director
 * beats use this to bring one eligible witness to a waiting event without
 * creating model work before the witness is physically present.
 */
export function selectRoutineToLocation(
  state: EngineState,
  actorId: string,
  locationId: string,
  rng: SeededRng,
): SelectedRoutine | null {
  const actor = characterById(state, actorId);
  const location = state.worldConfig.scene.locations.find((entry) =>
    entry.location_id === locationId);
  if (actor === undefined || location === undefined ||
      actor.location_id === locationId || isProtected(state, actor, {})) return null;
  const path = pathToAvailableLocation(state, actor, locationId);
  if (path === null) return null;
  const destination = path[path.length - 1] ?? actor.position;
  return {
    kind: "stroll",
    output: routineOutput("move_to", locationId),
    rng,
    path,
    destination: { ...destination },
    targetLocationId: locationId,
    duration: pathDuration(state, path),
    reservedObjectIds: [],
    interruptible: true,
    activityLabel: "前往查看動靜",
    targetLabel: location.name,
  };
}

export function selectRoutine(
  state: EngineState,
  actorId: string,
  rng: SeededRng,
  options: RoutineSelectionOptions = {},
): RoutineSelection {
  const actor = characterById(state, actorId);
  if (actor === undefined || isProtected(state, actor, options)) {
    return { kind: "protected", rng };
  }

  const candidates = feasibleActivities(state, actor)
    .filter((candidate) =>
      isRoutineOutputAllowed(outputForActivity(actor, candidate), options));
  const urgentNeeds = NEED_NAMES
    .filter((need) => actor.needs[need] > 85)
    .sort((left, right) =>
      actor.needs[right] - actor.needs[left] || left.localeCompare(right));
  for (const need of urgentNeeds) {
    const ranked = candidates
      .map((candidate) => ({
        candidate,
        candidateId: candidate.candidateId,
        reduction: actualReduction(actor, candidate.affordance, need),
      }))
      .filter((entry) => entry.reduction > 0)
      .sort((left, right) =>
        right.reduction - left.reduction ||
        left.candidateId.localeCompare(right.candidateId));
    const best = ranked[0]?.reduction;
    if (best === undefined) continue;
    const picked = pickStableTie(ranked.filter((entry) => entry.reduction === best), rng);
    if (picked.chosen !== undefined) {
      return selectedActivity(state, actor, picked.chosen.candidate, picked.rng);
    }
  }

  const ranked = candidates
    .map((candidate) => ({
      candidate,
      candidateId: candidate.candidateId,
      score: normalScore(state, actor, candidate),
    }))
    .filter((entry) => entry.score > 0)
    .sort((left, right) =>
      right.score - left.score || left.candidateId.localeCompare(right.candidateId));
  const bestScore = ranked[0]?.score;
  if (bestScore !== undefined) {
    const picked = pickStableTie(ranked.filter((entry) => entry.score === bestScore), rng);
    if (picked.chosen !== undefined) {
      return selectedActivity(state, actor, picked.chosen.candidate, picked.rng);
    }
  }

  const stroll = selectStroll(state, actor, rng, options);
  if (stroll !== null) return stroll;
  return {
    kind: "wait",
    output: routineOutput("wait", "none"),
    rng,
    path: [{ ...actor.position }],
    destination: { ...actor.position },
    targetLocationId: actor.location_id,
    duration: 5,
    reservedObjectIds: [],
    interruptible: true,
    activityLabel: "短暫休息",
    targetLabel: state.worldConfig.scene.locations.find((entry) =>
      entry.location_id === actor.location_id)?.name ?? actor.location_id,
  };
}
