import type {
  ActionProposal,
  CharacterProfile,
  CommittedEvent,
  ErrorCode,
  ItemDef,
  LegalAction,
  Memory,
  ModelOutput,
  PendingDecision,
  PersonaSetup,
  Position,
  ViolationCode,
  WorldConfig,
  WorldState,
} from "@cog/contracts";

import type { RulesetVersion } from "./rulesets.js";

export interface DecisionRecord {
  readonly actorId: string;
  readonly legalActions: LegalAction[];
  readonly readSet: Readonly<Record<string, number>>;
  readonly contextDigest: string;
  readonly trigger: PendingDecision;
  /** Locations visible when the decision was issued; used for action-specific range rechecks. */
  readonly characterLocations?: Readonly<Record<string, string>>;
  /** Positions visible when the decision was issued; older saves may omit them. */
  readonly characterPositions?: Readonly<Record<string, Position>>;
  /**
   * The actor's conversation and its turn_count when the context was built.
   * Absent in older saves and when the actor was not in a conversation.
   * Read by isDecisionStale (spec 5.8).
   */
  readonly conversationSnapshot?: ConversationSnapshot;
}

export interface ConversationSnapshot {
  readonly conversationId: string;
  readonly turnCount: number;
}

export interface InFlightAction {
  readonly output: ModelOutput;
  readonly proposalId: string | null;
  readonly decisionId: string | null;
  readonly source: CommittedEvent["source"];
  readonly destination: Position;
  readonly targetLocationId: string;
  readonly reservedObjectIds: string[];
  readonly itemOwnerAtStart: string | null;
  readonly pathIndex: number;
  /** Original static destination used as the origin for nearest-free BFS. */
  readonly originalDestination?: Position;
  /** Exclusive final-tile claim. null means the action lost or released it. */
  readonly reservedTile?: Position | null;
  /** Action-commit tick used to arbitrate reservations across path reroutes. */
  readonly reservationStartedTick?: number;
  /** Character-occupied tiles captured when this path was committed. */
  readonly occupiedTilesAtCommit?: string[];
  /** At most one newly appeared blocker may cause a dynamic reroute attempt. */
  readonly rerouteAttempted?: boolean;
  /** Number of one-tick waits already spent trying to acquire a final tile. */
  readonly destinationWaitTicks?: number;
  /** Most recent tile on which this actor was the only standing character. null means there never was one. */
  readonly lastExclusivePosition?: Position | null;
}

export interface ItemRuntime {
  readonly definition: ItemDef;
  readonly ownerId: string | null;
}

export interface EntertainmentToleranceEntry {
  readonly valueFixed: number;
  readonly excluded: boolean;
  readonly updatedTick: number;
}

export type EntertainmentToleranceState = Readonly<Record<
  string,
  Readonly<Record<string, EntertainmentToleranceEntry>>
>>;

export interface PlanCompleteChainEntry {
  /** Committed model actions whose trigger was plan_complete in this chain. */
  readonly count: number;
  /** A reply deadline has supplied at least one counted decision in this chain. */
  readonly deadlineUsed: boolean;
  /** Highest committed source-event sequence that reset this character. */
  readonly lastResetEventSeq: number;
  /** The qualifying starter (or external thread cause) that owns this chain. */
  readonly starterEventId: string | null;
  /** External thread causes already applied for this character, regardless of delivery order. */
  readonly threadResetCauseEventIds: readonly string[];
}

export type PlanCompleteChainState = Readonly<Record<string, PlanCompleteChainEntry>>;

export interface PlanCompleteBudgetState {
  /** Available continuation tokens in fixed-point units (60 units = one token). */
  readonly tokensFixed: number;
  /** Game tick through which refill has been applied. */
  readonly updatedTick: number;
}

export type ChainEndReason =
  | "queued"
  | "awaiting_reply"
  | "no_intent"
  | "stale_intent_not_set_by_this_action"
  | "no_starter"
  | "chain_limit"
  | "bucket_empty"
  | "deadline_used"
  | "actor_busy_or_asleep"
  | "other";

export type ChainEndReasonCounts = Readonly<Partial<Record<ChainEndReason, number>>>;

export interface EngineRuntime {
  readonly decisions: Readonly<Record<string, DecisionRecord>>;
  readonly inFlight: Readonly<Record<string, InFlightAction>>;
  readonly items: Readonly<Record<string, ItemRuntime>>;
  readonly factTexts: Readonly<Record<string, string>>;
  readonly lastModelDecisionTick: Readonly<Record<string, number>>;
  readonly entertainmentTolerance?: EntertainmentToleranceState;
  /** Private run rules; absent only in engine states written before rulesets were cached. */
  readonly rulesetVersion?: RulesetVersion;
  /** Per-character guard against self-perpetuating plan_complete decisions. */
  readonly planCompleteChains?: PlanCompleteChainState;
  /** Household-wide token bucket for plan_complete continuations in bucketed rulesets. */
  readonly planCompleteBudget?: PlanCompleteBudgetState;
  /** Completion event -> starter event for pending or leased plan_complete work. */
  readonly planCompleteSourceOwners?: Readonly<Record<string, string>>;
  /** Debug-only cumulative outcomes; populated only with COG_DEBUG_CHAIN=1. */
  readonly chainEndReasonCounts?: ChainEndReasonCounts;
  /**
   * Speakers waiting for an answer after a talk_to. Absent in older saves.
   * While waiting they start no routine and get no plan_complete decision,
   * so they do not race the person they just spoke to (spec 5.2).
   */
  readonly awaitingReply?: Readonly<Record<string, AwaitingReply>>;
}

export interface AwaitingReply {
  readonly untilTick: number;
  readonly sourceEventId: string;
}

export interface EngineState {
  /** Sealed run content. Present only for rs_m7.1 states. */
  readonly personaSetup?: PersonaSetup;
  /** Original seed used only by deterministic persona-line hashing. */
  readonly personaSeed?: string;
  readonly worldConfig: WorldConfig;
  readonly profiles: CharacterProfile[];
  readonly world: WorldState;
  readonly memories: Memory[];
  readonly events: CommittedEvent[];
  readonly pendingDecisions: PendingDecision[];
  readonly eventChainHead: string;
  readonly runtime: EngineRuntime;
}

export interface RuleViolation {
  readonly code: ViolationCode;
  readonly path: string;
  readonly detail: string;
}

export interface EngineError {
  readonly code: ErrorCode;
  readonly violations: RuleViolation[];
}

export interface AppliedResult {
  readonly ok: true;
  readonly events: CommittedEvent[];
  readonly newState: EngineState;
}

export interface RejectedResult {
  readonly ok: false;
  readonly error: EngineError;
  readonly events: readonly [];
  readonly newState: EngineState;
}

export type ApplyResult = AppliedResult | RejectedResult;

export interface AdvanceResult {
  readonly events: CommittedEvent[];
  readonly newState: EngineState;
}

export interface AdvanceOptions {
  /** Stop after the first completed tick whose resulting state matches. */
  readonly stopWhen?: (state: EngineState) => boolean;
}

export interface CreateStateOptions {
  readonly worldConfig: WorldConfig;
  readonly profiles: CharacterProfile[];
  readonly runId: string;
  readonly seed: string;
  readonly characters: WorldState["characters"];
  readonly itemHolders: Readonly<Record<string, { readonly kind: "character" | "object" | "location" | "consumed"; readonly id: string }>>;
  readonly itemOwners?: Readonly<Record<string, string | null>>;
  readonly weather?: WorldState["environment"]["weather"];
  readonly rulesetVersion?: RulesetVersion;
  readonly personaSetup?: PersonaSetup;
}

export type ProposalInput = ActionProposal | unknown;
