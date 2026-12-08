import type { AmbientLine } from "@cog/contracts";

import { canonicalJson, sha256, type CanonicalJsonValue } from "./hash.js";
import type { EngineState } from "./types.js";

export interface BlindTranscriptEntry {
  /** Minutes from the requested window start. */
  readonly minute: number;
  readonly text: string;
  readonly ambient_line?: string;
}

export interface BlindTranscriptTrack {
  readonly participant: string;
  readonly entries: readonly BlindTranscriptEntry[];
}

export interface PersonaBlindTranscript {
  readonly schema_version: "persona_blind_transcript.v1";
  readonly duration_minutes: number;
  readonly includes_ambient_lines: boolean;
  readonly tracks: readonly BlindTranscriptTrack[];
}

export interface PersonaBlindTranscriptOptions {
  readonly startTick: number;
  readonly endTick: number;
  readonly includeAmbientLines?: boolean;
}

function replaceAllLiteral(value: string, search: string, replacement: string): string {
  return search === "" ? value : value.split(search).join(replacement);
}

function participantOrder(state: EngineState): readonly string[] {
  return state.profiles
    .map((profile) => profile.character_id)
    .sort((left, right) => {
      const rank = (characterId: string): string => sha256(canonicalJson({
        purpose: "persona_blind_transcript.v1",
        seed: state.personaSeed ?? "",
        character_id: characterId,
      } as unknown as CanonicalJsonValue));
      return rank(left).localeCompare(rank(right)) || left.localeCompare(right);
    });
}

function redactor(
  state: EngineState,
  participantById: ReadonlyMap<string, string>,
): (value: string) => string {
  const replacements: Array<readonly [string, string]> = [
    ...state.profiles.map((profile) => [
      profile.name,
      participantById.get(profile.character_id) ?? "觀察對象",
    ] as const),
    ...state.worldConfig.scene.locations.map((location, index) => [
      location.name,
      "地點 " + String(index + 1),
    ] as const),
    ...state.worldConfig.scene.objects.map((object, index) => [
      object.name,
      "家具 " + String(index + 1),
    ] as const),
    ...state.worldConfig.items.map((item, index) => [
      item.name,
      "物件 " + String(index + 1),
    ] as const),
  ].filter(([source]) => source !== "")
    .sort(([left], [right]) => right.length - left.length || left.localeCompare(right));
  return (input: string): string => {
    let result = input;
    for (const [source, replacement] of replacements) {
      result = replaceAllLiteral(result, source, replacement);
    }
    return result.replace(
      /(?:aff|chr|con|dec|evt|fact|itm|loc|mem|obj|pp|prp|run|scn|seed|thr|wld)_[A-Za-z0-9_]+/gu,
      "識別碼",
    );
  };
}

/**
 * Exports one inspectable, deterministic blind-match transcript. It contains
 * no run/event/content identifiers and replaces character, location, object,
 * and item names. Set includeAmbientLines=false for the control transcript.
 */
export function exportPersonaBlindTranscript(
  state: EngineState,
  options: PersonaBlindTranscriptOptions,
): PersonaBlindTranscript {
  if (!Number.isSafeInteger(options.startTick) ||
      !Number.isSafeInteger(options.endTick) ||
      options.endTick <= options.startTick) {
    throw new RangeError("blind transcript window must be a non-empty half-open tick range");
  }
  const includeAmbientLines = options.includeAmbientLines ?? true;
  const orderedIds = participantOrder(state);
  const participantById = new Map(orderedIds.map((characterId, index) => [
    characterId,
    "觀察對象 " + String.fromCharCode(65 + index),
  ]));
  const redact = redactor(state, participantById);
  const tracks = orderedIds.map((characterId) => {
    const entries = state.events
      .filter((event) =>
        event.actor_id === characterId &&
        event.type === "action_started" &&
        event.tick >= options.startTick &&
        event.tick < options.endTick)
      .sort((left, right) => left.tick - right.tick || left.seq - right.seq)
      .map((event): BlindTranscriptEntry => {
        const ambient = event.payload["ambient_line"] as AmbientLine | undefined;
        return {
          minute: event.tick - options.startTick,
          text: redact(event.log_text),
          ...(includeAmbientLines && ambient !== undefined
            ? { ambient_line: redact(ambient.text) }
            : {}),
        };
      });
    return {
      participant: participantById.get(characterId) ?? "觀察對象",
      entries,
    };
  });
  return {
    schema_version: "persona_blind_transcript.v1",
    duration_minutes: options.endTick - options.startTick,
    includes_ambient_lines: includeAmbientLines,
    tracks,
  };
}
