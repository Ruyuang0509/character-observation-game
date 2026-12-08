export { advance } from "./advance.js";
export { apply, type ApplyOptions } from "./apply.js";
export {
  isDramaticDecisionReason,
  isDramaticPendingDecision,
  type DramaticDecisionReason,
} from "./decision-reasons.js";
export { applyFallback, fallbackOutputFor } from "./fallback.js";
export {
  ACTION_COMPLETED_PAYLOAD_VERSION,
  ENTERTAINMENT_DECAY_PER_TICK,
  ENTERTAINMENT_EXCLUDE_THRESHOLD,
  ENTERTAINMENT_GAIN_PER_FUN_POINT,
  ENTERTAINMENT_RESTORE_THRESHOLD,
  ENTERTAINMENT_TOLERANCE_SCALE,
  entertainmentToleranceGain,
  entertainmentKindForAffordance,
  entertainmentToleranceFor,
  rebuildEntertainmentTolerance,
  type EntertainmentKind,
} from "./entertainment.js";
export {
  BUILT_IN_OPENING_HOOK,
  BUILT_IN_PERSONA_PACKS,
  BUILT_IN_PERSONA_PACKS_BY_KEY,
  BUILT_IN_PERSONA_SETUP,
  NEUTRAL_PERSONA_PARAMS,
  createPersonaSetup,
  neutralPersonaSetup,
  personaContentHash,
  personaSetupForProfiles,
} from "./persona-content.js";
export {
  brushPastCharacter,
  greetingStyleTail,
  isAwake,
  personaEnabled,
  personaLevelMultiplier,
  personaPackFor,
  personaParamsFor,
  personaScheduleShiftMinutes,
  personaSetupIssues,
  selectAmbientLine,
  type AmbientSelectionInput,
  type AmbientSlot,
  type PersonaSetupIssue,
} from "./persona.js";
export {
  activityMinutesForWindow,
  activitySegmentsForWindow,
  jensenShannonDivergence,
  personaActivityCategory,
  type ActivityDistribution,
  type ActivityMinutes,
  type ActivitySegment,
} from "./persona-js-gate.js";
export {
  exportPersonaBlindTranscript,
  type BlindTranscriptEntry,
  type BlindTranscriptTrack,
  type PersonaBlindTranscript,
  type PersonaBlindTranscriptOptions,
} from "./persona-transcript.js";
export {
  buildDecisionContext,
  issueDecision,
  legalActionsFor,
  type DecisionContextOptions,
} from "./context.js";
export {
  EMPTY_EVENT_CHAIN_HASH,
  bytesToHex,
  canonicalJson,
  concatBytes,
  hexToBytes,
  nextEventChainHash,
  sha256,
  sha256Bytes,
  utf8Bytes,
  type CanonicalJsonValue,
} from "./hash.js";
export {
  memoryScore,
  selectMemories,
  type MemorySelectionContext,
} from "./memory.js";
export {
  isOccupiedByOther,
  isReservedByOther,
  isStaticWalkable,
  movementReservationSnapshot,
  nearestAvailableDestination,
  objectSeatTiles,
  occupiedTilesAtCommit,
  pathToLocation,
  pathToObjectSeat,
  positionInLocation,
  positionKey,
  samePosition,
  staticGridFor,
  staticGridForWorldConfig,
  tileReservationOwner,
  type DestinationChoice,
} from "./movement.js";
export {
  findPath,
  pathToRange,
  type GridMap,
} from "./pathfinding.js";
export {
  eventImportance,
  isPerceivedEventStarter,
} from "./perception.js";
export {
  PLAN_COMPLETE_BUDGET_BURST,
  PLAN_COMPLETE_BUDGET_CAPACITY_FIXED,
  PLAN_COMPLETE_BUDGET_REFILL_PER_HOUR,
  PLAN_COMPLETE_BUDGET_SCALE,
  PLAN_COMPLETE_BUDGET_TICKS_PER_HOUR,
  PLAN_COMPLETE_BUDGET_TOKEN_COST_FIXED,
  PLAN_COMPLETE_CHAIN_LIMIT,
  ensurePlanCompleteBudget,
  initialPlanCompleteBudget,
  isReplyDeadlineSource,
  planCompleteChainFor,
  planCompletePendingAllowed,
  planCompleteSlotAvailable,
  rebuildPlanCompleteBudget,
  rebuildPlanCompleteChains,
  replayPlanCompleteChains,
  runtimeWithConsumedPlanCompleteBudget,
  runtimeWithCommittedPlanComplete,
  runtimeWithRefilledPlanCompleteBudget,
  runtimeWithPlanCompleteReset,
  runtimeWithPlanCompleteSourceOwner,
  type PlanCompleteBudgetConsumption,
  type PlanCompleteChainReplay,
} from "./plan-chain.js";
export {
  CURRENT_RULESET_VERSION,
  RULESETS,
  isRulesetVersion,
  rulesetParameters,
  type PlanCompleteRules,
  type PersonaRules,
  type RulesetParameters,
  type RulesetVersion,
} from "./rulesets.js";
export { SeededRng } from "./rng.js";
export {
  ResumeEvidenceError,
  resumeEvidenceFromState,
  stateFromSnapshotAndResumeEvidence,
  type ResumeEvidenceRestoreOptions,
} from "./resume-evidence.js";
export {
  enqueuePendingDecision,
  type EnqueuePendingDecisionOptions,
} from "./mutations.js";
export {
  selectRoutine,
  routineScoreForTesting,
  type ProtectedRoutine,
  type RoutineSelection,
  type RoutineSelectionOptions,
  type SelectedRoutine,
} from "./routine-selector.js";
export { pathIndexAtTick } from "./timing.js";
export {
  BUILT_IN_ROOM_KINDS,
  BUILT_IN_PROFILES,
  BUILT_IN_WORLD_CONFIG,
  createBuiltInSample,
  type RoomKind,
} from "./sample.js";
export {
  RunStartError,
  resolveInitialStarts,
  resolvedStartsFromState,
  validateResolvedStarts,
  validateRunProfileReferences,
  type RunStartIssue,
} from "./starts.js";
export {
  characterById,
  canActorDecideNow,
  cloneState,
  computeReadSet,
  createEngineState,
  deferBusyPendingDecisions,
  entityVersion,
  isDecisionStale,
  isReadSetStale,
  linesSinceSnapshot,
  MAX_LINES_SINCE_SNAPSHOT,
  conversationStructureVersion,
  locationAt,
  manhattan,
  profileName,
  readyPendingDecisions,
  reservedObjectIds,
  stateHash,
  withStateHash,
} from "./state.js";
export { computePendingDecisions } from "./triggers.js";
export {
  appendReplayDecisionRecord,
  appendReplayStep,
  createReplayTrace,
  replayOpenLeases,
  replayOrderHighWater,
  type ReplayOpenLease,
} from "./replay.js";
export type {
  AdvanceOptions,
  AdvanceResult,
  AppliedResult,
  ApplyResult,
  ChainEndReason,
  ChainEndReasonCounts,
  CreateStateOptions,
  ConversationSnapshot,
  DecisionRecord,
  EngineError,
  EngineRuntime,
  EngineState,
  EntertainmentToleranceEntry,
  EntertainmentToleranceState,
  InFlightAction,
  ItemRuntime,
  PlanCompleteBudgetState,
  PlanCompleteChainEntry,
  PlanCompleteChainState,
  RejectedResult,
  RuleViolation,
} from "./types.js";

export type {
  ActionProposal,
  CharacterProfile,
  CharacterState,
  CommittedEvent,
  CurrentAction,
  DecisionContext,
  ErrorCode,
  ItemState,
  LegalAction,
  Memory,
  ModelOutput,
  ObjectState,
  PendingDecision,
  PersonaPack,
  PersonaParams,
  PersonaSetup,
  Position,
  Relationship,
  ViolationCode,
  WorldConfig,
  WorldState,
} from "@cog/contracts";

export const engineMilestone = 2;
