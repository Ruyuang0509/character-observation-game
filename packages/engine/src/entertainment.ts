import type { Affordance, CommittedEvent, PersonaSetup } from "@cog/contracts";

import type { MutableEngineState } from "./mutations.js";
import { personaLevelMultiplier, personaPackFor } from "./persona.js";
import type { RulesetVersion } from "./rulesets.js";
import type {
  EngineState,
  EntertainmentToleranceEntry,
  EntertainmentToleranceState,
} from "./types.js";

export const ACTION_COMPLETED_PAYLOAD_VERSION = "action_completed.m6e.v1";
export const ENTERTAINMENT_TOLERANCE_SCALE = 1_000;
export const ENTERTAINMENT_EXCLUDE_THRESHOLD = 500;
export const ENTERTAINMENT_RESTORE_THRESHOLD = 300;
export const ENTERTAINMENT_DECAY_PER_TICK = 1;
export const ENTERTAINMENT_GAIN_PER_FUN_POINT = 10;

export type EntertainmentKind =
  | "watch_tv"
  | "desk_work"
  | "watch_rain"
  | `affordance:${string}`;

function withHysteresis(valueFixed: number, wasExcluded: boolean): boolean {
  if (valueFixed > ENTERTAINMENT_EXCLUDE_THRESHOLD) return true;
  if (valueFixed < ENTERTAINMENT_RESTORE_THRESHOLD) return false;
  return wasExcluded;
}

export function entertainmentToleranceGain(
  actualFunReduction: number,
  boredomRate = 0,
): number {
  return Math.trunc(
    Math.max(0, Math.round(actualFunReduction)) *
      ENTERTAINMENT_GAIN_PER_FUN_POINT *
      personaLevelMultiplier(boredomRate),
  );
}

function decayEntry(
  entry: EntertainmentToleranceEntry,
  throughTick: number,
): EntertainmentToleranceEntry {
  const elapsed = Math.max(0, throughTick - entry.updatedTick);
  const valueFixed = Math.max(
    0,
    entry.valueFixed - elapsed * ENTERTAINMENT_DECAY_PER_TICK,
  );
  return {
    valueFixed,
    excluded: withHysteresis(valueFixed, entry.excluded),
    updatedTick: Math.max(entry.updatedTick, throughTick),
  };
}

function sortedToleranceState(
  state: EntertainmentToleranceState,
): EntertainmentToleranceState {
  return Object.fromEntries(
    Object.entries(state)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([actorId, kinds]) => [
        actorId,
        Object.fromEntries(
          Object.entries(kinds)
            .sort(([left], [right]) => left.localeCompare(right)),
        ),
      ]),
  );
}

export function entertainmentKindForAffordance(
  affordance: Affordance,
): EntertainmentKind | null {
  if ((affordance.effects.fun ?? 0) >= 0) return null;
  if (affordance.animation_key === "watch_screen" || affordance.affordance_id.includes("tv")) {
    return "watch_tv";
  }
  if (affordance.animation_key === "work_desk" || affordance.affordance_id.startsWith("aff_work_")) {
    return "desk_work";
  }
  if (affordance.affordance_id.includes("rain")) return "watch_rain";

  const otherBenefits = Object.entries(affordance.effects).some(([need, effect]) =>
    need !== "fun" && (effect ?? 0) < 0);
  return otherBenefits ? null : `affordance:${affordance.affordance_id}`;
}

export function rebuildEntertainmentTolerance(
  events: readonly CommittedEvent[],
  throughTick: number,
  personaSetup?: PersonaSetup,
  rulesetVersion?: RulesetVersion,
): EntertainmentToleranceState {
  let result: EntertainmentToleranceState = {};
  const completions = [...events]
    .filter((event) =>
      event.type === "action_completed" &&
      event.actor_id !== null &&
      event.payload["payload_version"] === ACTION_COMPLETED_PAYLOAD_VERSION &&
      typeof event.payload["entertainment_kind"] === "string" &&
      typeof event.payload["actual_fun_reduction"] === "number")
    .sort((left, right) => left.seq - right.seq);

  for (const event of completions) {
    const actorId = event.actor_id;
    const kind = event.payload["entertainment_kind"];
    const actualFunReduction = event.payload["actual_fun_reduction"];
    if (actorId === null || typeof kind !== "string" ||
        typeof actualFunReduction !== "number" || !Number.isFinite(actualFunReduction)) continue;
    const current = decayEntry(
      result[actorId]?.[kind] ?? {
        valueFixed: 0,
        excluded: false,
        updatedTick: event.tick,
      },
      event.tick,
    );
    const boredomRate = rulesetVersion === "rs_m7.1"
      ? personaSetup?.packs.find((pack) => pack.character_id === actorId)?.params.boredom_rate ?? 0
      : 0;
    const valueFixed = Math.min(
      ENTERTAINMENT_TOLERANCE_SCALE,
      current.valueFixed + entertainmentToleranceGain(actualFunReduction, boredomRate),
    );
    result = {
      ...result,
      [actorId]: {
        ...(result[actorId] ?? {}),
        [kind]: {
          valueFixed,
          excluded: withHysteresis(valueFixed, current.excluded),
          updatedTick: event.tick,
        },
      },
    };
  }

  result = Object.fromEntries(Object.entries(result).map(([actorId, kinds]) => [
    actorId,
    Object.fromEntries(Object.entries(kinds).map(([kind, entry]) => [
      kind,
      decayEntry(entry, throughTick),
    ])),
  ]));
  return sortedToleranceState(result);
}

export function ensureEntertainmentTolerance(state: EngineState): EngineState {
  if (state.runtime.entertainmentTolerance !== undefined) return state;
  return {
    ...state,
    runtime: {
      ...state.runtime,
      entertainmentTolerance: rebuildEntertainmentTolerance(
        state.events,
        state.world.sim_tick,
        state.personaSetup,
        state.runtime.rulesetVersion,
      ),
    },
  };
}

export function entertainmentToleranceFor(
  state: EngineState,
  actorId: string,
  kind: EntertainmentKind,
): EntertainmentToleranceEntry {
  const stored = state.runtime.entertainmentTolerance?.[actorId]?.[kind];
  if (stored !== undefined) return decayEntry(stored, state.world.sim_tick);
  const rebuilt = state.runtime.entertainmentTolerance === undefined
    ? rebuildEntertainmentTolerance(
        state.events,
        state.world.sim_tick,
        state.personaSetup,
        state.runtime.rulesetVersion,
      )[actorId]?.[kind]
    : undefined;
  return rebuilt ?? { valueFixed: 0, excluded: false, updatedTick: state.world.sim_tick };
}

export function decayEntertainmentTolerance(
  draft: MutableEngineState,
  throughTick: number,
): void {
  const current = draft.runtime.entertainmentTolerance ??
    rebuildEntertainmentTolerance(
      draft.events,
      throughTick,
      draft.personaSetup,
      draft.runtime.rulesetVersion,
    );
  const decayed = Object.fromEntries(Object.entries(current).map(([actorId, kinds]) => [
    actorId,
    Object.fromEntries(Object.entries(kinds).map(([kind, entry]) => [
      kind,
      decayEntry(entry, throughTick),
    ])),
  ]));
  draft.runtime = {
    ...draft.runtime,
    entertainmentTolerance: sortedToleranceState(decayed),
  };
}

export function recordEntertainmentCompletion(
  draft: MutableEngineState,
  actorId: string,
  kind: EntertainmentKind,
  actualFunReduction: number,
): void {
  const tolerance = draft.runtime.entertainmentTolerance ??
    rebuildEntertainmentTolerance(
      draft.events,
      draft.world.sim_tick,
      draft.personaSetup,
      draft.runtime.rulesetVersion,
    );
  const current = decayEntry(
    tolerance[actorId]?.[kind] ?? {
      valueFixed: 0,
      excluded: false,
      updatedTick: draft.world.sim_tick,
    },
    draft.world.sim_tick,
  );
  const valueFixed = Math.min(
    ENTERTAINMENT_TOLERANCE_SCALE,
    current.valueFixed + entertainmentToleranceGain(
      actualFunReduction,
      personaPackFor(draft, actorId)?.params.boredom_rate ?? 0,
    ),
  );
  draft.runtime = {
    ...draft.runtime,
    entertainmentTolerance: sortedToleranceState({
      ...tolerance,
      [actorId]: {
        ...(tolerance[actorId] ?? {}),
        [kind]: {
          valueFixed,
          excluded: withHysteresis(valueFixed, current.excluded),
          updatedTick: draft.world.sim_tick,
        },
      },
    }),
  };
}
