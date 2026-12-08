import type {
  AmbientLine,
  CharacterState,
  ModelOutput,
  PersonaPack,
  PersonaParams,
  PersonaSetup,
  Position,
  ReactionLine,
} from "@cog/contracts";

import { canonicalJson, sha256, type CanonicalJsonValue } from "./hash.js";
import { NEUTRAL_PERSONA_PARAMS, personaContentHash } from "./persona-content.js";
import { rulesetParameters } from "./rulesets.js";
import { characterById, locationAt, profileName, relationshipFor } from "./state.js";
import type { EngineState } from "./types.js";

export type AmbientSlot = AmbientLine["slot"];

export interface AmbientSelectionInput {
  readonly actorId: string;
  readonly path: readonly Position[];
  readonly output: Pick<ModelOutput, "action_type" | "target_id" | "affordance_id">;
  readonly causeEventIds?: readonly string[];
  readonly routine: boolean;
  readonly pendingSeq?: number;
}

export interface PersonaSetupIssue {
  readonly path: string;
  readonly detail: string;
}

export function personaEnabled(state: EngineState): boolean {
  return state.runtime.rulesetVersion === "rs_m7.1" && state.personaSetup !== undefined;
}

export function personaPackFor(
  state: EngineState,
  characterId: string,
): PersonaPack | undefined {
  if (!personaEnabled(state)) return undefined;
  return state.personaSetup?.packs.find((pack) => pack.character_id === characterId);
}

export function personaParamsFor(
  state: EngineState,
  characterId: string,
): PersonaParams {
  return personaPackFor(state, characterId)?.params ?? NEUTRAL_PERSONA_PARAMS;
}

export function personaLevelMultiplier(level: number): number {
  const normalized = Math.max(-2, Math.min(2, Math.trunc(level))) as -2 | -1 | 0 | 1 | 2;
  return rulesetParameters("rs_m7.1").persona?.levelMultipliers[normalized] ?? 1;
}

export function personaScheduleShiftMinutes(level: number): number {
  const normalized = Math.max(-2, Math.min(2, Math.trunc(level))) as -2 | -1 | 0 | 1 | 2;
  return rulesetParameters("rs_m7.1").persona?.scheduleShiftMinutes[normalized] ?? 0;
}

export function isAwake(character: CharacterState): boolean {
  return character.status === "active" &&
    !/^aff_sleep_[a-z0-9_]+$/u.test(character.current_action?.affordance_id ?? "");
}

function distance(left: Position, right: Position): number {
  return Math.abs(left.x - right.x) + Math.abs(left.y - right.y);
}

/** Stable first actual path encounter, including an adjacent tile. */
export function brushPastCharacter(
  state: EngineState,
  actorId: string,
  path: readonly Position[],
): CharacterState | undefined {
  if (path.length <= 1) return undefined;
  return state.world.characters
    .flatMap((other) => {
      if (other.character_id === actorId || !isAwake(other)) return [];
      const pathIndex = path.findIndex((tile) => distance(tile, other.position) <= 1);
      return pathIndex < 0 ? [] : [{ other, pathIndex }];
    })
    .sort((left, right) =>
      left.pathIndex - right.pathIndex ||
      left.other.character_id.localeCompare(right.other.character_id))[0]?.other;
}

function familiarSlot(
  state: EngineState,
  actorId: string,
  otherId: string,
  stranger: AmbientSlot,
  familiar: AmbientSlot,
): AmbientSlot {
  const threshold = rulesetParameters("rs_m7.1").persona?.familiarityThreshold ?? 60;
  return (relationshipFor(state, actorId, otherId)?.familiarity ?? 0) >= threshold
    ? familiar
    : stranger;
}

function tableCompanion(state: EngineState, actorId: string, targetId: string): CharacterState | undefined {
  return state.world.characters
    .filter((other) =>
      other.character_id !== actorId &&
      isAwake(other) &&
      other.current_action?.action_type === "interact_with" &&
      other.current_action.target_id === targetId &&
      other.current_action.affordance_id === "aff_share_table")
    .sort((left, right) => left.character_id.localeCompare(right.character_id))[0];
}

function greetedBy(
  state: EngineState,
  actorId: string,
  causeEventIds: readonly string[],
): CharacterState | undefined {
  for (const causeId of causeEventIds) {
    const event = state.events.find((candidate) => candidate.event_id === causeId);
    if (event?.type !== "utterance" || event.actor_id === null || event.actor_id === actorId) continue;
    const addressees = event.payload["addressee_ids"];
    if (!Array.isArray(addressees) || !addressees.includes(actorId)) continue;
    const greeter = characterById(state, event.actor_id);
    if (greeter !== undefined) return greeter;
  }
  return undefined;
}

function recentArrivalOrDeparture(
  state: EngineState,
  actorId: string,
): { readonly kind: "came_home" | "someone_left"; readonly other: CharacterState } | undefined {
  const actor = characterById(state, actorId);
  if (actor === undefined) return undefined;
  for (const event of [...state.events].reverse()) {
    if (event.tick < state.world.sim_tick - 1) break;
    if (event.type !== "action_completed" ||
        event.payload["action_type"] !== "move_to" ||
        event.actor_id === null || event.actor_id === actorId) continue;
    const other = characterById(state, event.actor_id);
    if (other === undefined) continue;
    const started = event.cause_event_ids
      .map((causeId) => state.events.find((candidate) => candidate.event_id === causeId))
      .find((candidate) =>
        candidate?.type === "action_started" &&
        candidate.actor_id === event.actor_id &&
        candidate.payload["action_type"] === "move_to");
    const rawPath = started?.payload["path"];
    if (!Array.isArray(rawPath) || rawPath.length < 2) continue;
    const path = rawPath.filter((value): value is Position =>
      typeof value === "object" && value !== null &&
      typeof (value as { x?: unknown }).x === "number" &&
      typeof (value as { y?: unknown }).y === "number");
    const origin = path[0];
    const destination = path.at(-1);
    if (origin === undefined || destination === undefined) continue;
    const originLocation = locationAt(state, origin);
    const destinationLocation = locationAt(state, destination);
    if (originLocation === undefined || destinationLocation === undefined ||
        originLocation === destinationLocation) continue;
    if (destinationLocation === actor.location_id) {
      return { kind: "came_home", other };
    }
    if (originLocation === actor.location_id) {
      return { kind: "someone_left", other };
    }
  }
  return undefined;
}

function reactionContext(
  state: EngineState,
  input: AmbientSelectionInput,
): { readonly slot: AmbientSlot; readonly otherId?: string } | undefined {
  const brushed = brushPastCharacter(state, input.actorId, input.path);
  if (brushed !== undefined) {
    return {
      slot: familiarSlot(
        state,
        input.actorId,
        brushed.character_id,
        "brush_past_stranger",
        "brush_past_familiar",
      ),
      otherId: brushed.character_id,
    };
  }

  if (input.output.action_type === "interact_with" &&
      input.output.affordance_id === "aff_share_table") {
    const companion = tableCompanion(state, input.actorId, input.output.target_id);
    if (companion !== undefined) {
      return {
        slot: familiarSlot(
          state,
          input.actorId,
          companion.character_id,
          "same_table_stranger",
          "same_table_familiar",
        ),
        otherId: companion.character_id,
      };
    }
  }

  const greeter = greetedBy(state, input.actorId, input.causeEventIds ?? []);
  if (greeter !== undefined) {
    return {
      slot: familiarSlot(
        state,
        input.actorId,
        greeter.character_id,
        "greeted_stranger",
        "greeted_familiar",
      ),
      otherId: greeter.character_id,
    };
  }

  const movement = recentArrivalOrDeparture(state, input.actorId);
  if (movement !== undefined) {
    return { slot: movement.kind, otherId: movement.other.character_id };
  }

  if (!input.routine) return undefined;
  const actor = characterById(state, input.actorId);
  if (actor === undefined || state.world.characters.some((other) =>
    other.character_id !== input.actorId &&
    isAwake(other) &&
    other.location_id === actor.location_id)) return undefined;
  const cooldown = rulesetParameters("rs_m7.1").persona?.aloneCooldownTicks ?? 120;
  const lastAlone = [...state.events].reverse().find((event) =>
    event.actor_id === input.actorId &&
    event.type === "action_started" &&
    (event.payload["ambient_line"] as { slot?: unknown } | undefined)?.slot === "alone");
  if (lastAlone !== undefined && state.world.sim_tick - lastAlone.tick < cooldown) return undefined;
  return { slot: "alone" };
}

function eligibleReactionLines(
  state: EngineState,
  actorId: string,
  lines: readonly ReactionLine[],
): ReactionLine[] {
  const rules = rulesetParameters("rs_m7.1").persona;
  const used = state.events
    .filter((event) => event.actor_id === actorId && event.type === "action_started")
    .flatMap((event) => {
      const ambient = event.payload["ambient_line"] as { line_id?: unknown } | undefined;
      return typeof ambient?.line_id === "string"
        ? [{ lineId: ambient.line_id, tick: event.tick, seq: event.seq }]
        : [];
    })
    .sort((left, right) => left.seq - right.seq);
  const recent = new Set(used.slice(-(rules?.repeatWindowLines ?? 5)).map((entry) => entry.lineId));
  const fresh = lines.filter((line) => !recent.has(line.line_id));
  if (fresh.length > 0) return fresh;
  const lastTick = new Map<string, number>();
  for (const use of used) lastTick.set(use.lineId, use.tick);
  return lines.filter((line) =>
    state.world.sim_tick - (lastTick.get(line.line_id) ?? Number.NEGATIVE_INFINITY) >=
      (rules?.reuseAfterTicks ?? 180));
}

function stableLineIndex(state: EngineState, actorId: string, seq: number, length: number): number {
  const digest = sha256(canonicalJson({
    seed: state.personaSeed ?? "",
    character_id: actorId,
    seq,
  } as unknown as CanonicalJsonValue));
  return Number.parseInt(digest.slice(0, 8), 16) % length;
}

/**
 * Resolves one action annotation from committed history. It neither reads nor
 * advances the simulation RNG.
 */
export function selectAmbientLine(
  state: EngineState,
  input: AmbientSelectionInput,
): AmbientLine | undefined {
  const pack = personaPackFor(state, input.actorId);
  if (pack === undefined) return undefined;
  const context = reactionContext(state, input);
  if (context === undefined) return undefined;
  const lines = eligibleReactionLines(state, input.actorId, pack.reactions[context.slot]);
  if (lines.length === 0) return undefined;
  const seq = input.pendingSeq ?? state.world.last_event_seq + 1;
  const selected = lines[stableLineIndex(state, input.actorId, seq, lines.length)];
  if (selected === undefined) return undefined;
  const otherName = context.otherId === undefined ? "" : profileName(state, context.otherId);
  const text = selected.text.replaceAll("{name}", () => otherName);
  if ([...text].length > 60 || text.includes("{")) return undefined;
  return {
    line_id: selected.line_id,
    slot: context.slot,
    text,
  };
}

export function greetingStyleTail(
  state: EngineState,
  actorId: string,
  otherId: string,
): string {
  const name = profileName(state, otherId);
  switch (personaParamsFor(state, actorId).greeting_style) {
    case "wave": return "途中向" + name + "揮了揮手。";
    case "verbal": return "途中向" + name + "打了聲招呼。";
    case "glance": return "途中看了" + name + "一眼。";
    case "none": return "";
    case "nod": return "途中向" + name + "點了點頭。";
  }
}

function reactionLines(pack: PersonaPack): readonly ReactionLine[] {
  return Object.values(pack.reactions).flat();
}

const TEMPLATE_QUOTE_CHARACTERS = new Set([
  ..."\"'`«»‹›“”‘’„‟‚‛「」『』〝〞〟﹁﹂﹃﹄｢｣＂＇",
  "❛", "❜", "❝", "❞", "❟", "❠",
]);

function invalidReactionCharacter(character: string): boolean {
  const codePoint = character.codePointAt(0) ?? 0;
  return TEMPLATE_QUOTE_CHARACTERS.has(character) ||
    /[\p{Pi}\p{Pf}]/u.test(character) ||
    codePoint === 0x0a || codePoint === 0x0b || codePoint === 0x0c ||
    codePoint === 0x0d || (codePoint >= 0x1c && codePoint <= 0x1e) ||
    codePoint === 0x85 || codePoint === 0x2028 || codePoint === 0x2029;
}

export function personaSetupIssues(
  setup: PersonaSetup,
  stateShape: Pick<EngineState, "profiles" | "worldConfig">,
): PersonaSetupIssue[] {
  const issues: PersonaSetupIssue[] = [];
  const expectedHash = personaContentHash({
    packs: setup.packs,
    opening_hook: setup.opening_hook,
  });
  if (setup.content_hash !== expectedHash) {
    issues.push({ path: "/persona_setup/content_hash", detail: "persona content hash mismatch" });
  }
  if (setup.opening_hook?.mystery !== undefined) {
    issues.push({ path: "/persona_setup/opening_hook/mystery", detail: "revision 1.2 reserves mystery" });
  }
  if (setup.opening_hook !== null) {
    const template = stateShape.worldConfig.event_deck.find((candidate) =>
      candidate.template_id === setup.opening_hook?.template_id);
    if (template === undefined) {
      issues.push({ path: "/persona_setup/opening_hook/template_id", detail: "opening hook template is missing" });
    } else if (template.location_id === undefined ||
        !stateShape.worldConfig.scene.locations.some((location) =>
          location.location_id === template.location_id)) {
      issues.push({ path: "/persona_setup/opening_hook/template_id", detail: "opening hook template cannot be dispatched" });
    }
  }

  const seenCharacters = new Set<string>();
  for (const [index, pack] of setup.packs.entries()) {
    const path = "/persona_setup/packs/" + String(index);
    if (seenCharacters.has(pack.character_id)) {
      issues.push({ path: path + "/character_id", detail: "duplicate character persona pack" });
    }
    seenCharacters.add(pack.character_id);
    const profile = stateShape.profiles.find((candidate) =>
      candidate.character_id === pack.character_id);
    if (profile === undefined) {
      issues.push({ path: path + "/character_id", detail: "persona character is not in this run" });
    } else if (profile.profile_version !== pack.for_profile_version) {
      issues.push({ path: path + "/for_profile_version", detail: "persona profile version mismatch" });
    }
    const seenLines = new Set<string>();
    for (const line of reactionLines(pack)) {
      if (seenLines.has(line.line_id)) {
        issues.push({ path: path + "/reactions", detail: "duplicate reaction line id" });
      }
      seenLines.add(line.line_id);
      if ([...line.text].length > 20) {
        issues.push({ path: path + "/reactions", detail: "reaction text exceeds 20 code points" });
      }
      const withoutName = line.text.replaceAll("{name}", "");
      if (/[{}]/u.test(withoutName) || [...line.text].some(invalidReactionCharacter)) {
        issues.push({ path: path + "/reactions", detail: "reaction text has a forbidden placeholder or character" });
      }
    }
  }
  return issues;
}
