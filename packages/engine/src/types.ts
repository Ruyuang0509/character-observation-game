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
}

export interface ItemRuntime {
  readonly definition: ItemDef;
  readonly ownerId: string | null;
}

export interface EngineRuntime {
  readonly decisions: Readonly<Record<string, DecisionRecord>>;
  readonly inFlight: Readonly<Record<string, InFlightAction>>;
  readonly items: Readonly<Record<string, ItemRuntime>>;
  readonly factTexts: Readonly<Record<string, string>>;
  readonly lastModelDecisionTick: Readonly<Record<string, number>>;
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
