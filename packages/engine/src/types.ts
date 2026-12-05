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
  Position,
  ViolationCode,
  WorldConfig,
  WorldState,
} from "@cog/contracts";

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
  /** Most recent tile on which this actor was the only standing character. */
  readonly lastExclusivePosition?: Position;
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
  /** A reply deadline already supplied this chain's one closing decision. */
  readonly deadlineUsed: boolean;
  /** Highest committed source-event sequence that reset this character. */
  readonly lastResetEventSeq: number;
  /** The qualifying starter (or external thread cause) that owns this chain. */
  readonly starterEventId: string | null;
  /** External thread causes already applied for this character, regardless of delivery order. */
  readonly threadResetCauseEventIds: readonly string[];
}

export type PlanCompleteChainState = Readonly<Record<string, PlanCompleteChainEntry>>;

export interface EngineRuntime {
  readonly decisions: Readonly<Record<string, DecisionRecord>>;
  readonly inFlight: Readonly<Record<string, InFlightAction>>;
  readonly items: Readonly<Record<string, ItemRuntime>>;
  readonly factTexts: Readonly<Record<string, string>>;
  readonly lastModelDecisionTick: Readonly<Record<string, number>>;
  readonly entertainmentTolerance?: EntertainmentToleranceState;
  /** Per-character guard against self-perpetuating plan_complete decisions. */
  readonly planCompleteChains?: PlanCompleteChainState;
  /** Completion event -> starter event for pending or leased plan_complete work. */
  readonly planCompleteSourceOwners?: Readonly<Record<string, string>>;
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
}

export type ProposalInput = ActionProposal | unknown;
