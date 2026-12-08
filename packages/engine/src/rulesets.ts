export const CURRENT_RULESET_VERSION = "rs_m7.1" as const;
/** New runs remain on the pre-persona rules until callers explicitly opt in. */
export const DEFAULT_CREATE_RULESET_VERSION = "rs_m6.3" as const;

export type RulesetVersion =
  | "rs_core.1"
  | "rs_m6.1"
  | "rs_m6.2"
  | "rs_m6.3"
  | typeof CURRENT_RULESET_VERSION;

export interface PlanCompleteRules {
  readonly chainLimit: number;
  /** Zero means this ruleset predates the household continuation bucket. */
  readonly bucketRefillPerHour: number;
  /** Zero means this ruleset predates the household continuation bucket. */
  readonly bucketBurst: number;
  readonly deadlineEndsChain: boolean;
}

export interface RulesetParameters {
  readonly planComplete: PlanCompleteRules;
  readonly persona?: PersonaRules;
}

export interface PersonaRules {
  readonly levelMultipliers: Readonly<Record<-2 | -1 | 0 | 1 | 2, number>>;
  readonly scheduleShiftMinutes: Readonly<Record<-2 | -1 | 0 | 1 | 2, number>>;
  readonly familiarityThreshold: number;
  readonly repeatWindowLines: number;
  readonly reuseAfterTicks: number;
  readonly aloneCooldownTicks: number;
}

const LEGACY_PLAN_COMPLETE = Object.freeze<PlanCompleteRules>({
  chainLimit: 2,
  bucketRefillPerHour: 0,
  bucketBurst: 0,
  deadlineEndsChain: true,
});

const M63_PLAN_COMPLETE = Object.freeze<PlanCompleteRules>({
  chainLimit: 12,
  bucketRefillPerHour: 13,
  bucketBurst: 24,
  deadlineEndsChain: false,
});

export const M71_PERSONA_RULES = Object.freeze<PersonaRules>({
  levelMultipliers: Object.freeze({
    [-2]: 0.6,
    [-1]: 0.8,
    0: 1,
    1: 1.25,
    2: 1.5,
  }),
  scheduleShiftMinutes: Object.freeze({
    [-2]: -120,
    [-1]: -60,
    0: 0,
    1: 60,
    2: 120,
  }),
  familiarityThreshold: 60,
  repeatWindowLines: 5,
  reuseAfterTicks: 180,
  aloneCooldownTicks: 120,
});

/**
 * Behaviour parameters are selected by the ruleset recorded on a run. Older
 * saves therefore keep their original limits instead of silently adopting the
 * current rules when they are loaded or imported.
 */
export const RULESETS: Readonly<Record<RulesetVersion, RulesetParameters>> = Object.freeze({
  "rs_core.1": Object.freeze({ planComplete: LEGACY_PLAN_COMPLETE }),
  "rs_m6.1": Object.freeze({ planComplete: LEGACY_PLAN_COMPLETE }),
  "rs_m6.2": Object.freeze({ planComplete: LEGACY_PLAN_COMPLETE }),
  "rs_m6.3": Object.freeze({ planComplete: M63_PLAN_COMPLETE }),
  [CURRENT_RULESET_VERSION]: Object.freeze({
    planComplete: M63_PLAN_COMPLETE,
    persona: M71_PERSONA_RULES,
  }),
});

export function isRulesetVersion(value: string): value is RulesetVersion {
  return Object.hasOwn(RULESETS, value);
}

export function rulesetParameters(version: RulesetVersion): RulesetParameters {
  return RULESETS[version];
}
