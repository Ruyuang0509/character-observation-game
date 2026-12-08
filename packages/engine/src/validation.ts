import {
  actionProposalValidator,
  type ActionProposal,
  type Affordance,
  type CharacterState,
  type ErrorCode,
  type LegalAction,
  type ModelOutput,
  type Position,
  type ViolationCode,
} from "@cog/contracts";

import {
  pathToLocation as staticPathToLocation,
  pathToObjectSeat,
  staticGridFor,
} from "./movement.js";
import { findPath, pathToRange, type GridMap } from "./pathfinding.js";
import { planCompletePendingAllowed } from "./plan-chain.js";
import {
  characterById,
  entityVersion,
  isDecisionStale,
  manhattan,
} from "./state.js";
import type {
  DecisionRecord,
  EngineError,
  EngineState,
  RuleViolation,
} from "./types.js";

export interface ValidatedAction {
  readonly proposal: ActionProposal;
  readonly actor: CharacterState;
  readonly decision: DecisionRecord;
  readonly path: Position[];
  readonly destination: Position;
  readonly targetLocationId: string;
  readonly duration: number;
  readonly reservedObjectIds: string[];
  readonly affordance?: Affordance;
}

export type ValidationResult =
  | { readonly ok: true; readonly value: ValidatedAction }
  | { readonly ok: false; readonly error: EngineError };

function violation(code: ViolationCode, path: string, detail: string): RuleViolation {
  return { code, path, detail };
}

function failure(code: ErrorCode, violations: RuleViolation[] = []): ValidationResult {
  return { ok: false, error: { code, violations } };
}

export function gridFor(state: EngineState, actorId: string, allowCharacterId?: string): GridMap {
  if (state.runtime.rulesetVersion === "rs_core.1") {
    const characterTiles = state.world.characters
      .filter((character) =>
        character.character_id !== actorId &&
        character.character_id !== allowCharacterId &&
        character.status !== "away")
      .map((character) => character.position);
    return {
      width: state.worldConfig.scene.grid.width,
      height: state.worldConfig.scene.grid.height,
      blocked: [...state.worldConfig.scene.grid.blocked_tiles, ...characterTiles],
    };
  }
  return staticGridFor(state);
}

function isSameTickObjectContention(
  state: EngineState,
  decision: DecisionRecord,
  proposal: ActionProposal,
): boolean {
  if (proposal.output.action_type !== "interact_with") return false;
  const staleIds = Object.entries(decision.readSet)
    .filter(([entityId, expected]) => entityVersion(state, entityId) !== expected)
    .map(([entityId]) => entityId);
  if (staleIds.length !== 1 || staleIds[0] !== proposal.output.target_id) return false;
  return Object.values(state.runtime.inFlight).some((action) =>
    action.output.action_type === "interact_with" &&
    action.output.target_id === proposal.output.target_id &&
    (action.reservationStartedTick ?? Number.NEGATIVE_INFINITY) === state.world.sim_tick);
}

export function pathToLocation(state: EngineState, actor: CharacterState, locationId: string): Position[] | null {
  if (state.runtime.rulesetVersion === "rs_core.1") {
    const location = state.worldConfig.scene.locations.find((entry) => entry.location_id === locationId);
    if (location === undefined) return null;
    const grid = gridFor(state, actor.character_id);
    const candidates: Position[][] = [];
    for (let y = location.bounds.y; y < location.bounds.y + location.bounds.h; y += 1) {
      for (let x = location.bounds.x; x < location.bounds.x + location.bounds.w; x += 1) {
        const path = findPath(grid, actor.position, { x, y });
        if (path !== null) candidates.push(path);
      }
    }
    candidates.sort((left, right) =>
      left.length - right.length ||
      (left[left.length - 1]?.y ?? 0) - (right[right.length - 1]?.y ?? 0) ||
      (left[left.length - 1]?.x ?? 0) - (right[right.length - 1]?.x ?? 0));
    return candidates[0] ?? null;
  }
  return staticPathToLocation(state, actor, locationId);
}

function optionFor(decision: DecisionRecord, output: ModelOutput): {
  readonly action?: LegalAction;
  readonly option?: LegalAction["options"][number];
} {
  const action = decision.legalActions.find((entry) => entry.action_type === output.action_type);
  const option = action?.options.find((entry) => entry.target_id === output.target_id);
  return {
    ...(action === undefined ? {} : { action }),
    ...(option === undefined ? {} : { option }),
  };
}

function validateSchema(input: unknown): ValidationResult | null {
  if (actionProposalValidator(input)) return null;
  const errors = actionProposalValidator.errors ?? [];
  const hasUnknown = errors.some((error) => error.keyword === "additionalProperties");
  if (hasUnknown) return failure("UNKNOWN_FIELD");
  if (errors.some((error) =>
    error.instancePath === "/output/wait_minutes" &&
    (error.keyword === "minimum" || error.keyword === "maximum"))) {
    return failure("ILLEGAL_ACTION", [
      violation("WAIT_OUT_OF_RANGE", "/output/wait_minutes", "wait_minutes must be from 1 to 60."),
    ]);
  }
  if (errors.some((error) =>
    error.instancePath === "/output/utterance" && error.keyword === "maxLength")) {
    return failure("CONTENT_REJECTED", [
      violation("FIELD_COMBINATION", "/output/utterance", "Utterance must contain 1 to 280 characters."),
    ]);
  }
  return failure("SCHEMA_INVALID");
}

function fieldCombinationViolations(output: ModelOutput): RuleViolation[] {
  const result: RuleViolation[] = [];
  const add = (path: string, detail: string): void => {
    result.push(violation("FIELD_COMBINATION", path, detail));
  };
  if (output.action_type !== "talk_to") {
    if (output.utterance !== "") result.push(violation("UTTERANCE_NOT_ALLOWED", "/output/utterance", "Only talk_to may include an utterance."));
    if (output.tone !== "none") add("/output/tone", "tone must be none unless action_type is talk_to.");
    if (output.share_fact_id !== "none") add("/output/share_fact_id", "share_fact_id is only valid for talk_to.");
  } else if (output.utterance.length === 0) {
    result.push(violation("UTTERANCE_REQUIRED", "/output/utterance", "talk_to requires spoken words."));
  }
  if (output.action_type !== "interact_with" && output.affordance_id !== "none") {
    add("/output/affordance_id", "affordance_id is only valid for interact_with.");
  }
  if (output.action_type !== "use_item") {
    if (output.item_id !== "none") add("/output/item_id", "item_id is only valid for use_item.");
    if (output.item_mode !== "none") add("/output/item_mode", "item_mode is only valid for use_item.");
  }
  if (output.action_type !== "wait" && output.wait_minutes !== 0) {
    add("/output/wait_minutes", "wait_minutes must be 0 unless action_type is wait.");
  }
  if ((output.appraisal.target_id === "none") !== (output.appraisal.feeling === "none")) {
    add("/output/appraisal", "appraisal target and feeling must either both be set or both be none.");
  }
  if (output.action_type === "use_item") {
    if (output.item_id === "none" || output.item_mode === "none") {
      add("/output/item_id", "use_item requires both item_id and item_mode.");
    } else if (output.item_mode === "consume" && output.target_id !== "none") {
      add("/output/target_id", "consume targets none.");
    } else if (output.item_mode !== "consume" && output.target_id === "none") {
      add("/output/target_id", "give and place require a target.");
    }
  }
  return result;
}

function contentViolations(output: ModelOutput): RuleViolation[] {
  const result: RuleViolation[] = [];
  const text = output.utterance;
  if (output.action_type === "talk_to" && (Array.from(text).length < 1 || Array.from(text).length > 280)) {
    result.push(violation("FIELD_COMBINATION", "/output/utterance", "Utterance must contain 1 to 280 characters."));
  }
  if (/[（(][^）)\r\n]{1,40}[）)]|\*[^*\r\n]{1,40}\*/u.test(text)) {
    result.push(violation("STAGE_DIRECTION", "/output/utterance", "Spoken words cannot contain stage directions."));
  }
  if (/[\u0000-\u001f\u007f-\u009f]/u.test(text)) {
    result.push(violation("FIELD_COMBINATION", "/output/utterance", "Control characters are not allowed."));
  }
  if (/[\u200b-\u200f\u202a-\u202e\u2060\u2066-\u206f\ufeff]/u.test(text)) {
    result.push(violation("FIELD_COMBINATION", "/output/utterance", "Zero-width and bidi control characters are not allowed."));
  }
  return result;
}

export function validateProposal(state: EngineState, input: unknown): ValidationResult {
  const schema = validateSchema(input);
  if (schema !== null) return schema;
  const proposal = input as ActionProposal;
  if (proposal.run_id !== state.world.run_id) return failure("RUN_NOT_FOUND");
  const decision = state.runtime.decisions[proposal.decision_id];
  if (decision === undefined) return failure("DECISION_NOT_FOUND");
  if (proposal.context_digest !== decision.contextDigest) return failure("CONTEXT_DIGEST_MISMATCH");
  if (state.runtime.rulesetVersion !== "rs_core.1" &&
      state.runtime.rulesetVersion !== "rs_m6.1" &&
      !planCompletePendingAllowed(state, decision.trigger)) return failure("STALE_CONTEXT");
  if (isDecisionStale(state, decision, proposal.output.action_type) &&
      !isSameTickObjectContention(state, decision, proposal)) return failure("STALE_CONTEXT");
  const actor = characterById(state, decision.actorId);
  if (actor === undefined) return failure("RUN_NOT_FOUND");
  if (actor.status === "asleep") {
    return failure("ILLEGAL_ACTION", [violation("ACTOR_ASLEEP", "/output/action_type", "The actor is asleep.")]);
  }
  if (actor.status === "away") {
    return failure("ILLEGAL_ACTION", [violation("OPTION_NOT_OFFERED", "/output/action_type", "The actor is away.")]);
  }
  if (actor.current_action !== null && !actor.current_action.interruptible) {
    return failure("ILLEGAL_ACTION", [violation("ACTOR_BUSY", "/output/action_type", "The current action cannot be interrupted.")]);
  }

  const output = proposal.output;
  const offered = optionFor(decision, output);
  if (offered.action === undefined || offered.option === undefined) {
    return failure("ILLEGAL_ACTION", [violation("OPTION_NOT_OFFERED", "/output/target_id", "The action or target was not offered in legal_actions.")]);
  }
  const fieldViolations = fieldCombinationViolations(output);
  if (fieldViolations.length > 0) return failure("ILLEGAL_ACTION", fieldViolations);
  if (output.affordance_id !== "none" && !((offered.option.affordance_ids ?? []) as readonly string[]).includes(output.affordance_id)) {
    return failure("ILLEGAL_ACTION", [violation("OPTION_NOT_OFFERED", "/output/affordance_id", "The affordance was not offered for this target.")]);
  }
  if (output.item_id !== "none" && !((offered.option.item_ids ?? []) as readonly string[]).includes(output.item_id)) {
    return failure("ILLEGAL_ACTION", [violation("OPTION_NOT_OFFERED", "/output/item_id", "The item was not offered for this action.")]);
  }
  if (output.item_mode !== "none" && !((offered.option.item_modes ?? []) as readonly string[]).includes(output.item_mode)) {
    return failure("ILLEGAL_ACTION", [violation("OPTION_NOT_OFFERED", "/output/item_mode", "The item mode was not offered for this target.")]);
  }
  if (output.appraisal.target_id !== "none") {
    const relationExists = state.world.relationships.some((relationship) =>
      relationship.from_id === actor.character_id &&
      relationship.to_id === output.appraisal.target_id);
    if (!relationExists) {
      return failure("ILLEGAL_ACTION", [violation("OPTION_NOT_OFFERED", "/output/appraisal/target_id", "The appraisal target was not offered.")]);
    }
  }
  const badContent = contentViolations(output);
  if (badContent.length > 0) return failure("CONTENT_REJECTED", badContent);

  let path: Position[] = [{ ...actor.position }];
  let destination = { ...actor.position };
  let targetLocationId = actor.location_id;
  let duration = 1;
  let reservedObjectIds: string[] = [];
  let affordance: Affordance | undefined;

  if (output.action_type === "move_to") {
    const location = state.worldConfig.scene.locations.find((entry) => entry.location_id === output.target_id);
    const object = state.worldConfig.scene.objects.find((entry) => entry.object_id === output.target_id);
    if (location === undefined && object === undefined) {
      return failure("ILLEGAL_ACTION", [violation("TARGET_NOT_FOUND", "/output/target_id", "The movement target does not exist.")]);
    }
    path = location !== undefined
      ? pathToLocation(state, actor, location.location_id) ?? []
      : pathToRange(gridFor(state, actor.character_id), actor.position, object?.tile ?? actor.position, 1) ?? [];
    if (path.length === 0) return failure("NO_PATH");
    destination = path[path.length - 1] ?? actor.position;
    targetLocationId = location?.location_id ?? object?.location_id ?? actor.location_id;
    duration = Math.max(1, Math.ceil((path.length - 1) * state.worldConfig.time.ticks_per_tile));
  } else if (output.action_type === "talk_to") {
    const targets = output.target_id === "room"
      ? state.world.characters.filter((character) =>
          character.character_id !== actor.character_id &&
          character.location_id === actor.location_id &&
          (state.runtime.rulesetVersion === "rs_core.1"
            ? character.status !== "away"
            : character.status === "active"))
      : [characterById(state, output.target_id)].filter((entry): entry is CharacterState => entry !== undefined);
    if (targets.length === 0) {
      return failure("ILLEGAL_ACTION", [violation("TARGET_NOT_FOUND", "/output/target_id", "The conversation target does not exist.")]);
    }
    if (targets.some((target) => target.status === "asleep")) {
      return failure("ILLEGAL_ACTION", [violation("TARGET_ASLEEP", "/output/target_id", "The conversation target is asleep.")]);
    }
    if (targets.some((target) => target.location_id !== actor.location_id)) {
      return failure("ILLEGAL_ACTION", [violation("TARGET_NOT_IN_RANGE", "/output/target_id", "The conversation target left the area.")]);
    }
    if (output.target_id !== "room") {
      const target = targets[0];
      path = target === undefined ? [] : pathToRange(
        gridFor(state, actor.character_id, target.character_id),
        actor.position,
        target.position,
        2,
      ) ?? [];
      if (path.length === 0) return failure("NO_PATH");
      destination = path[path.length - 1] ?? actor.position;
    }
    duration = state.runtime.rulesetVersion === "rs_core.1"
      ? 1 + Math.floor(Array.from(output.utterance).length / 40)
      : Math.max(
          1 + Math.floor(Array.from(output.utterance).length / 40),
          Math.max(1, Math.ceil((path.length - 1) * state.worldConfig.time.ticks_per_tile)),
        );
    if (output.share_fact_id !== "none" && !state.world.knowledge.some((knowledge) =>
      knowledge.character_id === actor.character_id && knowledge.fact_id === output.share_fact_id)) {
      return failure("ILLEGAL_ACTION", [violation("FACT_NOT_KNOWN", "/output/share_fact_id", "The speaker does not know this fact.")]);
    }
  } else if (output.action_type === "interact_with") {
    const objectDef = state.worldConfig.scene.objects.find((object) => object.object_id === output.target_id);
    const objectState = state.world.objects.find((object) => object.object_id === output.target_id);
    if (objectDef === undefined || objectState === undefined) {
      return failure("ILLEGAL_ACTION", [violation("TARGET_NOT_FOUND", "/output/target_id", "The object does not exist.")]);
    }
    affordance = objectDef.affordances.find((entry) => entry.affordance_id === output.affordance_id);
    if (affordance === undefined) {
      return failure("ILLEGAL_ACTION", [violation("AFFORDANCE_NOT_ON_TARGET", "/output/affordance_id", "The target does not offer this affordance.")]);
    }
    const sameTickContenders = new Set(state.runtime.rulesetVersion === "rs_core.1"
      ? []
      : Object.entries(state.runtime.inFlight)
          .filter(([, action]) =>
            action.output.action_type === "interact_with" &&
            action.output.target_id === objectDef.object_id &&
            (action.reservationStartedTick ?? Number.NEGATIVE_INFINITY) === state.world.sim_tick)
          .map(([actorId]) => actorId));
    const fixedOccupants = state.runtime.rulesetVersion === "rs_core.1"
      ? objectState.occupied_by
      : objectState.occupied_by.filter((actorId) => !sameTickContenders.has(actorId));
    if (fixedOccupants.length >= affordance.capacity) {
      return failure("TARGET_BUSY", [violation("OBJECT_AT_CAPACITY", "/output/target_id", "The object is at capacity.")]);
    }
    if (affordance.requires_item_tag !== undefined) {
      const held = actor.inventory.some((itemId) =>
        (state.runtime.items[itemId]?.definition.tags as readonly string[] | undefined)?.includes(affordance?.requires_item_tag ?? "") ?? false);
      if (!held) {
        return failure("ILLEGAL_ACTION", [violation("AFFORDANCE_REQUIRES_ITEM", "/output/affordance_id", "A required item is not held.")]);
      }
    }
    path = state.runtime.rulesetVersion === "rs_core.1"
      ? pathToRange(gridFor(state, actor.character_id), actor.position, objectDef.tile, 1) ?? []
      : pathToObjectSeat(state, actor.position, objectDef.object_id) ?? [];
    if (path.length === 0) return failure("NO_PATH");
    destination = path[path.length - 1] ?? actor.position;
    targetLocationId = objectDef.location_id;
    duration = state.runtime.rulesetVersion === "rs_core.1"
      ? affordance.duration_ticks
      : Math.max(
          affordance.duration_ticks,
          Math.max(1, Math.ceil((path.length - 1) * state.worldConfig.time.ticks_per_tile)),
        );
    reservedObjectIds = [objectDef.object_id];
  } else if (output.action_type === "use_item") {
    if (!(actor.inventory as readonly string[]).includes(output.item_id)) {
      return failure("ILLEGAL_ACTION", [violation("ITEM_NOT_HELD", "/output/item_id", "The actor does not hold this item.")]);
    }
    const item = state.runtime.items[output.item_id]?.definition;
    if (output.item_mode === "consume" && item?.consumable !== true) {
      return failure("ILLEGAL_ACTION", [violation("ITEM_MODE_INVALID", "/output/item_mode", "This item cannot be consumed.")]);
    }
    if (output.item_mode === "give") {
      const target = characterById(state, output.target_id);
      if (target === undefined) {
        return failure("ILLEGAL_ACTION", [violation("TARGET_NOT_FOUND", "/output/target_id", "The recipient does not exist.")]);
      }
      if (target.character_id === actor.character_id) {
        return failure("ILLEGAL_ACTION", [violation("TARGET_IS_SELF", "/output/target_id", "The recipient cannot be the actor.")]);
      }
      if (target.location_id !== actor.location_id || manhattan(actor.position, target.position) > 2) {
        return failure("ILLEGAL_ACTION", [violation("TARGET_NOT_IN_RANGE", "/output/target_id", "The recipient is more than two tiles away.")]);
      }
    }
    duration = output.item_mode === "give" ? 2 : 1;
  } else {
    if (output.wait_minutes < 1 || output.wait_minutes > 60) {
      return failure("ILLEGAL_ACTION", [violation("WAIT_OUT_OF_RANGE", "/output/wait_minutes", "wait_minutes must be from 1 to 60.")]);
    }
    duration = output.wait_minutes;
  }

  return {
    ok: true,
    value: {
      proposal,
      actor,
      decision,
      path,
      destination,
      targetLocationId,
      duration,
      reservedObjectIds,
      ...(affordance === undefined ? {} : { affordance }),
    },
  };
}
