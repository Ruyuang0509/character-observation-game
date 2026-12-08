/* This file is generated from docs/contracts/cog-contracts.v1.schema.json. Do not edit directly. */

/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "SchemaVersion".
 */
export type SchemaVersion = "cog.v1";
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "RunId".
 */
export type RunId = string;
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "DecisionId".
 */
export type DecisionId = string;
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ProposalId".
 */
export type ProposalId = string;
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "SaveId".
 */
export type SaveId = string;
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "EventId".
 */
export type EventId = string;
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "CharacterId".
 */
export type CharacterId = string;
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "LocationId".
 */
export type LocationId = string;
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ObjectId".
 */
export type ObjectId = string;
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ItemId".
 */
export type ItemId = string;
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "AffordanceId".
 */
export type AffordanceId = string;
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "FactId".
 */
export type FactId = string;
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "MemoryId".
 */
export type MemoryId = string;
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ThreadId".
 */
export type ThreadId = string;
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ConversationId".
 */
export type ConversationId = string;
/**
 * Simulation time. 1 tick = 1 game minute; day = 1440 ticks.
 *
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "Tick".
 */
export type Tick = number;
/**
 * Increments by exactly 1 per committed batch (one DB transaction).
 *
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "StateVersion".
 */
export type StateVersion = number;
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "Sha256".
 */
export type Sha256 = string;
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "PersonaLevel".
 */
export type PersonaLevel = number;
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "RulesetVersionKey".
 */
export type RulesetVersionKey = string;
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "MoodLabel".
 */
export type MoodLabel =
  | "calm"
  | "happy"
  | "excited"
  | "tired"
  | "anxious"
  | "sad"
  | "irritated"
  | "angry"
  | "embarrassed";
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ActionType".
 */
export type ActionType = "move_to" | "talk_to" | "interact_with" | "use_item" | "wait";
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "Tone".
 */
export type Tone =
  | "none"
  | "neutral"
  | "warm"
  | "playful"
  | "apologetic"
  | "annoyed"
  | "angry"
  | "sad"
  | "nervous"
  | "teasing"
  | "formal";
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ThreadKind".
 */
export type ThreadKind =
  "conflict" | "secret" | "goal_pursuit" | "mystery" | "relationship_tension" | "environment";
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "RelationshipLabel".
 */
export type RelationshipLabel =
  | "stranger"
  | "acquaintance"
  | "friend"
  | "close_friend"
  | "rival"
  | "crush"
  | "partner"
  | "family"
  | "roommate"
  | "ex";
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ContentVersionKey".
 */
export type ContentVersionKey = string;
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "EventType".
 */
export type EventType =
  | "action_started"
  | "action_completed"
  | "action_interrupted"
  | "action_failed"
  | "utterance"
  | "conversation_started"
  | "conversation_ended"
  | "need_threshold"
  | "relationship_changed"
  | "item_transferred"
  | "knowledge_gained"
  | "environment_event"
  | "thread_opened"
  | "thread_progressed"
  | "thread_closed"
  | "memory_summarized"
  | "profile_amended"
  | "decision_fallback"
  | "run_paused";
/**
 * Immutable. Consumers can read, sort, and verify the event chain from events alone. Complete per-version WorldState reconstruction requires the pinned initial state and committed transaction inputs. Display text is rendered by a versioned server template at commit time and stored, so replays show the same words.
 *
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "CommittedEvent".
 */
export type CommittedEvent = {
  event_id: EventId;
  run_id: RunId;
  seq: number;
  state_version: StateVersion;
  tick: Tick;
  type: EventType;
  actor_id: CharacterId | null;
  payload: {
    [k: string]: unknown;
  };
  source: "model" | "fallback" | "rule" | "director" | "player" | "system";
  decision_id: DecisionId | null;
  proposal_id: ProposalId | null;
  /**
   * @maxItems 8
   */
  cause_event_ids:
    | []
    | [EventId]
    | [EventId, EventId]
    | [EventId, EventId, EventId]
    | [EventId, EventId, EventId, EventId]
    | [EventId, EventId, EventId, EventId, EventId]
    | [EventId, EventId, EventId, EventId, EventId, EventId]
    | [EventId, EventId, EventId, EventId, EventId, EventId, EventId]
    | [EventId, EventId, EventId, EventId, EventId, EventId, EventId, EventId];
  /**
   * @maxItems 8
   */
  perceived_by:
    | []
    | [CharacterId]
    | [CharacterId, CharacterId]
    | [CharacterId, CharacterId, CharacterId]
    | [CharacterId, CharacterId, CharacterId, CharacterId]
    | [CharacterId, CharacterId, CharacterId, CharacterId, CharacterId]
    | [CharacterId, CharacterId, CharacterId, CharacterId, CharacterId, CharacterId]
    | [CharacterId, CharacterId, CharacterId, CharacterId, CharacterId, CharacterId, CharacterId]
    | [
        CharacterId,
        CharacterId,
        CharacterId,
        CharacterId,
        CharacterId,
        CharacterId,
        CharacterId,
        CharacterId,
      ];
  log_text: string;
};
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ErrorCode".
 */
export type ErrorCode =
  | "SCHEMA_INVALID"
  | "UNKNOWN_FIELD"
  | "VERSION_UNSUPPORTED"
  | "RUN_NOT_FOUND"
  | "DECISION_NOT_FOUND"
  | "DECISION_EXPIRED"
  | "DECISION_ALREADY_RESOLVED"
  | "IDEMPOTENCY_CONFLICT"
  | "CONTEXT_DIGEST_MISMATCH"
  | "STALE_CONTEXT"
  | "ILLEGAL_ACTION"
  | "TARGET_BUSY"
  | "NO_PATH"
  | "CONTENT_REJECTED"
  | "ATTEMPTS_EXHAUSTED"
  | "RUN_BUDGET_EXHAUSTED"
  | "RATE_LIMITED"
  | "RUN_LOCKED"
  | "INTERNAL";
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ViolationCode".
 */
export type ViolationCode =
  | "OPTION_NOT_OFFERED"
  | "TARGET_NOT_FOUND"
  | "TARGET_NOT_VISIBLE"
  | "TARGET_NOT_IN_RANGE"
  | "TARGET_IS_SELF"
  | "TARGET_ASLEEP"
  | "ITEM_NOT_HELD"
  | "ITEM_MODE_INVALID"
  | "AFFORDANCE_NOT_ON_TARGET"
  | "AFFORDANCE_REQUIRES_ITEM"
  | "OBJECT_AT_CAPACITY"
  | "FACT_NOT_KNOWN"
  | "UTTERANCE_REQUIRED"
  | "UTTERANCE_NOT_ALLOWED"
  | "STAGE_DIRECTION"
  | "WAIT_OUT_OF_RANGE"
  | "FIELD_COMBINATION"
  | "ACTOR_BUSY"
  | "ACTOR_ASLEEP";
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "BudgetDimension".
 */
export type BudgetDimension = "calls" | "usd" | "tokens";
/**
 * Portable save. Has no field that can hold a provider credential; the canary test (docs §12) scans exports for key-shaped strings anyway. The symmetric portable import/export limit is 1 MiB (1,048,576 UTF-8 bytes) over the whole file, including evidence.
 *
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "SaveSnapshot".
 */
export type SaveSnapshot = {
  schema_version: SchemaVersion;
  save_id: SaveId;
  run_id: RunId;
  created_at: string;
  label: string;
  versions: {
    engine_version: string;
    ruleset_version: string;
    content_version: string;
    prompt_template_version: string;
    log_template_version: string;
    contract_revision?: "1.1" | "1.2";
    scene_template_version?: ContentVersionKey;
    profile_versions?: {
      [k: string]: number;
    };
    persona_setup_hash?: Sha256;
  };
  seed: string;
  world_config: WorldConfig;
  /**
   * @minItems 1
   * @maxItems 8
   */
  profiles:
    | [CharacterProfile]
    | [CharacterProfile, CharacterProfile]
    | [CharacterProfile, CharacterProfile, CharacterProfile]
    | [CharacterProfile, CharacterProfile, CharacterProfile, CharacterProfile]
    | [CharacterProfile, CharacterProfile, CharacterProfile, CharacterProfile, CharacterProfile]
    | [
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
      ]
    | [
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
      ]
    | [
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
      ];
  state: WorldState;
  memories: Memory[];
  /**
   * Full log from seq 1. Consumers can read, order, and verify the chain without model calls. Complete per-version state reconstruction additionally requires the pinned initial state and committed transaction inputs, including eventless batches.
   */
  events: CommittedEvent[];
  /**
   * Hash chain over canonical events: h_n = sha256(h_{n-1} || canonical(event_n)).
   */
  event_chain_head: string;
  persona_setup?: PersonaSetup;
  /**
   * @minItems 1
   * @maxItems 8
   */
  initial_starts?:
    | [ResolvedStart]
    | [ResolvedStart, ResolvedStart]
    | [ResolvedStart, ResolvedStart, ResolvedStart]
    | [ResolvedStart, ResolvedStart, ResolvedStart, ResolvedStart]
    | [ResolvedStart, ResolvedStart, ResolvedStart, ResolvedStart, ResolvedStart]
    | [ResolvedStart, ResolvedStart, ResolvedStart, ResolvedStart, ResolvedStart, ResolvedStart]
    | [
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
      ]
    | [
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
      ];
  resume_evidence?: ResumeEvidence;
  decision_records?: DramaticDecisionRecord[];
  replay_trace?: ReplayTrace;
  replay_segments?: ReplayTrace[];
};
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "DramaticPending".
 */
export type DramaticPending = PendingDecision & {
  reason?: DramaticReason;
  source_event_id?: EventId;
  [k: string]: unknown;
};
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "DramaticReason".
 */
export type DramaticReason =
  "addressed" | "interrupted" | "perceived_event" | "thread_beat" | "plan_complete";
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "DramaticDecisionRecord".
 */
export type DramaticDecisionRecord = {
  decision_id: DecisionId;
  actor_id: CharacterId;
  reason: DramaticReason;
  source_event_id: EventId;
  issued_tick: Tick;
  order: number;
  outcome: "model" | "fallback";
  abandon_reason?: "aborted" | "timeout" | "refused" | "parse_failed" | "budget";
  attempts_used?: number;
  dispatch_kind: "paid" | "mock" | "none";
  dispatch_ids: BudgetRequestId[];
  result: CommitResult & {
    events?: WriterEvent11[];
    [k: string]: unknown;
  };
};
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "BudgetRequestId".
 */
export type BudgetRequestId = string;
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "WriterEvent11".
 */
export type WriterEvent11 = CommittedEvent & {
  [k: string]: unknown;
};
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ReplayStep".
 */
export type ReplayStep =
  | {
      op: "advance";
      ticks: number;
    }
  | {
      op: "issue";
      decision_id: DecisionId;
      trigger: PendingDecision;
      issue_profile?: "legacy" | "dramatic";
      semantic_attempt_limit?: number;
      order: number;
      lease_expires_at: string;
      max_model_calls: number;
    }
  | {
      op: "close_lease";
      decision_id: DecisionId;
      requeue: boolean;
    }
  | {
      op: "model";
      proposal: ActionProposal;
    }
  | {
      op: "fallback";
      decision_id: DecisionId;
      proposal_id: ProposalId;
    };
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "UnmarkedSnapshot".
 */
export type UnmarkedSnapshot = SaveSnapshot & {
  versions?: {
    contract_revision?: never;
    [k: string]: unknown;
  };
  [k: string]: unknown;
};
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ImportBody".
 */
export type ImportBody = SaveSnapshot | RestoreWithEvidence | ResumedLegacyEnvelope;
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "DecisionHttpCase".
 */
export type DecisionHttpCase =
  | {
      status: 201;
      body: DramaticContext;
      headers?: {
        "X-COG-Paid-Dispatch": "1";
        "X-COG-Cause-Id": Sha256;
      };
    }
  | {
      status: 204;
    };
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "DramaticContext".
 */
export type DramaticContext = DecisionContext & {
  kind?: "character_action";
  trigger?: {
    reason?: DramaticReason;
    source_event_id?: EventId;
    [k: string]: unknown;
  };
  [k: string]: unknown;
};
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "PayloadActionCompletedM6".
 */
export type PayloadActionCompletedM6 = {
  payload_version: "action_completed.m6e.v1";
  action_type: ActionType;
  target_id: string;
  item_id?: ItemId;
  item_mode?: "consume" | "give" | "place";
  entertainment_kind?: ("watch_tv" | "desk_work" | "watch_rain") | string;
  actual_fun_reduction?: number;
  plan_completed?: true;
};
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "InterruptionBody".
 */
export type InterruptionBody =
  | {
      action_type: ActionType;
      position: Position;
      path: Position[];
      end_tick: Tick;
      ticks_per_tile: number;
      reason?: "NO_PATH" | "TARGET_BUSY";
    }
  | {
      action_type: ActionType;
      reason: "TARGET_BUSY";
    };
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "KnowledgeBody".
 */
export type KnowledgeBody =
  | {
      fact_id: FactId;
      via: "told";
      from_id: CharacterId;
    }
  | {
      fact_id: FactId;
      via: "witnessed";
    };
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "RequestVariant".
 */
export type RequestVariant = "initial" | "truncation_retry" | "provider_retry";
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "BudgetEntry".
 */
export type BudgetEntry = {
  request_id: BudgetRequestId;
  decision_id: DecisionId;
  request_variant: RequestVariant;
  retry_of_request_id: BudgetRequestId | null;
  state: "reserved" | "usage_unknown" | "settled";
  reserved_usd: number;
  dispatch?: PaidDispatch;
  pricing_evidence?: PricingEvidence;
  reserved_tokens?: number;
  actual_usd: number | null;
};
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "BudgetSettlementRequest".
 */
export type BudgetSettlementRequest =
  | {
      schema_version: SchemaVersion;
      status: "usage_unknown";
      receipt?: DispatchReceipt;
    }
  | {
      schema_version: SchemaVersion;
      receipt?: DispatchReceipt;
      status: "settled";
      input_tokens: number;
      output_tokens: number;
      cache_read_input_tokens: number;
      cache_write_input_tokens: number;
    };

/**
 * Bundle of all v1 contracts. Validate an instance against one definition with {"$ref": "<$id>#/$defs/<Name>"}. Annotation keyword x-origin says who writes a field: server (game backend), model (AI output), client (browser code), player (player input), content (authored content pack). Ajv strict mode needs ajv.addKeyword('x-origin').
 */
export interface CharacterObservationGameDataContractsV1 {
  [k: string]: unknown;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "PersonaParams".
 */
export interface PersonaParams {
  schedule_shift: PersonaLevel;
  need_weight: {
    hunger: PersonaLevel;
    energy: PersonaLevel;
    social: PersonaLevel;
    fun: PersonaLevel;
  };
  entertainment_pref: {
    watch_tv: PersonaLevel;
    desk_work: PersonaLevel;
    watch_rain: PersonaLevel;
  };
  sociability: PersonaLevel;
  boredom_rate: PersonaLevel;
  greeting_style: "nod" | "wave" | "verbal" | "glance" | "none";
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ReactionLine".
 */
export interface ReactionLine {
  line_id: string;
  text: string;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ReactionLibrary".
 */
export interface ReactionLibrary {
  /**
   * @minItems 3
   * @maxItems 3
   */
  brush_past_stranger: [ReactionLine, ReactionLine, ReactionLine];
  /**
   * @minItems 3
   * @maxItems 3
   */
  brush_past_familiar: [ReactionLine, ReactionLine, ReactionLine];
  /**
   * @minItems 3
   * @maxItems 3
   */
  same_table_stranger: [ReactionLine, ReactionLine, ReactionLine];
  /**
   * @minItems 3
   * @maxItems 3
   */
  same_table_familiar: [ReactionLine, ReactionLine, ReactionLine];
  /**
   * @minItems 3
   * @maxItems 3
   */
  greeted_stranger: [ReactionLine, ReactionLine, ReactionLine];
  /**
   * @minItems 3
   * @maxItems 3
   */
  greeted_familiar: [ReactionLine, ReactionLine, ReactionLine];
  /**
   * @minItems 3
   * @maxItems 3
   */
  someone_left: [ReactionLine, ReactionLine, ReactionLine];
  /**
   * @minItems 3
   * @maxItems 3
   */
  came_home: [ReactionLine, ReactionLine, ReactionLine];
  /**
   * @minItems 6
   * @maxItems 6
   */
  alone: [ReactionLine, ReactionLine, ReactionLine, ReactionLine, ReactionLine, ReactionLine];
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "PersonaPack".
 */
export interface PersonaPack {
  character_id: CharacterId;
  pack_id: string;
  pack_version: number;
  for_profile_version: number;
  params: PersonaParams;
  reactions: ReactionLibrary;
}
/**
 * Reserved extension point. Revision 1.2 writers must not emit this field.
 *
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "OpeningHookMystery".
 */
export interface OpeningHookMystery {
  seed_id: string;
  answer_token: {
    kind: "owner";
    value: CharacterId;
  };
  reveal_template_id: string;
  dry_run: {
    reachable_by_tick: Tick;
  };
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "OpeningHook".
 */
export interface OpeningHook {
  template_id: string;
  due_within_ticks: number;
  mystery?: OpeningHookMystery;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "PersonaSetup".
 */
export interface PersonaSetup {
  setup_version: "persona_setup.v1";
  /**
   * @maxItems 8
   */
  packs:
    | []
    | [PersonaPack]
    | [PersonaPack, PersonaPack]
    | [PersonaPack, PersonaPack, PersonaPack]
    | [PersonaPack, PersonaPack, PersonaPack, PersonaPack]
    | [PersonaPack, PersonaPack, PersonaPack, PersonaPack, PersonaPack]
    | [PersonaPack, PersonaPack, PersonaPack, PersonaPack, PersonaPack, PersonaPack]
    | [PersonaPack, PersonaPack, PersonaPack, PersonaPack, PersonaPack, PersonaPack, PersonaPack]
    | [
        PersonaPack,
        PersonaPack,
        PersonaPack,
        PersonaPack,
        PersonaPack,
        PersonaPack,
        PersonaPack,
        PersonaPack,
      ];
  opening_hook: OpeningHook | null;
  content_hash: Sha256;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "AmbientLine".
 */
export interface AmbientLine {
  line_id: string;
  slot:
    | "brush_past_stranger"
    | "brush_past_familiar"
    | "same_table_stranger"
    | "same_table_familiar"
    | "greeted_stranger"
    | "greeted_familiar"
    | "someone_left"
    | "came_home"
    | "alone";
  text: string;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "Position".
 */
export interface Position {
  x: number;
  y: number;
}
/**
 * 0 = fully satisfied, 100 = urgent.
 *
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "Needs".
 */
export interface Needs {
  hunger: number;
  energy: number;
  social: number;
  fun: number;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "Mood".
 */
export interface Mood {
  valence: number;
  arousal: number;
  label: MoodLabel;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "NeedEffects".
 */
export interface NeedEffects {
  hunger?: number;
  energy?: number;
  social?: number;
  fun?: number;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "Affordance".
 */
export interface Affordance {
  affordance_id: AffordanceId;
  label: string;
  duration_ticks: number;
  capacity: number;
  effects: NeedEffects;
  requires_item_tag?: string;
  produces_item_template?: string;
  interruptible?: boolean;
  /**
   * Must exist in the client's animation registry; content validation rejects unknown keys.
   */
  animation_key: string;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "Location".
 */
export interface Location {
  location_id: LocationId;
  name: string;
  bounds: {
    x: number;
    y: number;
    w: number;
    h: number;
  };
  connects_to: LocationId[];
  room_kind?: "bedroom" | "shared";
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ObjectDef".
 */
export interface ObjectDef {
  object_id: ObjectId;
  name: string;
  location_id: LocationId;
  tile: Position;
  /**
   * @maxItems 8
   */
  affordances:
    | []
    | [Affordance]
    | [Affordance, Affordance]
    | [Affordance, Affordance, Affordance]
    | [Affordance, Affordance, Affordance, Affordance]
    | [Affordance, Affordance, Affordance, Affordance, Affordance]
    | [Affordance, Affordance, Affordance, Affordance, Affordance, Affordance]
    | [Affordance, Affordance, Affordance, Affordance, Affordance, Affordance, Affordance]
    | [
        Affordance,
        Affordance,
        Affordance,
        Affordance,
        Affordance,
        Affordance,
        Affordance,
        Affordance,
      ];
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ItemDef".
 */
export interface ItemDef {
  item_id: ItemId;
  name: string;
  /**
   * @maxItems 8
   */
  tags:
    | []
    | [string]
    | [string, string]
    | [string, string, string]
    | [string, string, string, string]
    | [string, string, string, string, string]
    | [string, string, string, string, string, string]
    | [string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string];
  consumable: boolean;
  consume_effects?: NeedEffects;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "WorldRule".
 */
export interface WorldRule {
  rule_id: string;
  text: string;
  /**
   * World rules are never changed by model output.
   */
  locked: true;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "EnvironmentEventTemplate".
 */
export interface EnvironmentEventTemplate {
  template_id: string;
  label: string;
  weight: number;
  cooldown_ticks: number;
  location_id?: LocationId;
  spawns_item?: ItemId;
  sets_flag?: string;
  opens_thread_kind?: ThreadKind;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "WorldConfig".
 */
export interface WorldConfig {
  schema_version: SchemaVersion;
  world_id: string;
  content_version: string;
  title: string;
  setting_summary: string;
  /**
   * @maxItems 20
   */
  world_rules:
    | []
    | [WorldRule]
    | [WorldRule, WorldRule]
    | [WorldRule, WorldRule, WorldRule]
    | [WorldRule, WorldRule, WorldRule, WorldRule]
    | [WorldRule, WorldRule, WorldRule, WorldRule, WorldRule]
    | [WorldRule, WorldRule, WorldRule, WorldRule, WorldRule, WorldRule]
    | [WorldRule, WorldRule, WorldRule, WorldRule, WorldRule, WorldRule, WorldRule]
    | [WorldRule, WorldRule, WorldRule, WorldRule, WorldRule, WorldRule, WorldRule, WorldRule]
    | [
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
      ]
    | [
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
      ]
    | [
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
      ]
    | [
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
      ]
    | [
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
      ]
    | [
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
      ]
    | [
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
      ]
    | [
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
      ]
    | [
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
      ]
    | [
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
      ]
    | [
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
      ]
    | [
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
        WorldRule,
      ];
  scene: {
    scene_id: string;
    grid: {
      width: number;
      height: number;
      blocked_tiles: Position[];
    };
    /**
     * @minItems 1
     * @maxItems 12
     */
    locations:
      | [Location]
      | [Location, Location]
      | [Location, Location, Location]
      | [Location, Location, Location, Location]
      | [Location, Location, Location, Location, Location]
      | [Location, Location, Location, Location, Location, Location]
      | [Location, Location, Location, Location, Location, Location, Location]
      | [Location, Location, Location, Location, Location, Location, Location, Location]
      | [Location, Location, Location, Location, Location, Location, Location, Location, Location]
      | [
          Location,
          Location,
          Location,
          Location,
          Location,
          Location,
          Location,
          Location,
          Location,
          Location,
        ]
      | [
          Location,
          Location,
          Location,
          Location,
          Location,
          Location,
          Location,
          Location,
          Location,
          Location,
          Location,
        ]
      | [
          Location,
          Location,
          Location,
          Location,
          Location,
          Location,
          Location,
          Location,
          Location,
          Location,
          Location,
          Location,
        ];
    /**
     * @maxItems 40
     */
    objects: ObjectDef[];
  };
  /**
   * @maxItems 60
   */
  items: ItemDef[];
  time: {
    start_tick: Tick;
    ticks_per_tile: number;
  };
  opening_situation: string;
  initial_relationships: Relationship[];
  /**
   * @maxItems 50
   */
  event_deck: EnvironmentEventTemplate[];
  scene_template_version?: ContentVersionKey;
}
/**
 * Directional: how from_id regards to_id. Numeric fields change only through relationship_changed events, each with a cause.
 *
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "Relationship".
 */
export interface Relationship {
  from_id: CharacterId;
  to_id: CharacterId;
  affinity: number;
  trust: number;
  familiarity: number;
  /**
   * @maxItems 3
   */
  labels:
    | []
    | [RelationshipLabel]
    | [RelationshipLabel, RelationshipLabel]
    | [RelationshipLabel, RelationshipLabel, RelationshipLabel];
  /**
   * @maxItems 5
   */
  last_change_event_ids:
    | []
    | [EventId]
    | [EventId, EventId]
    | [EventId, EventId, EventId]
    | [EventId, EventId, EventId, EventId]
    | [EventId, EventId, EventId, EventId, EventId];
}
/**
 * Locked core. Only the player changes it, which creates a new profile_version and a profile_amended event.
 *
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "CharacterProfile".
 */
export interface CharacterProfile {
  schema_version: SchemaVersion;
  character_id: CharacterId;
  profile_version: number;
  name: string;
  summary: string;
  /**
   * @maxItems 8
   */
  traits:
    | []
    | [string]
    | [string, string]
    | [string, string, string]
    | [string, string, string, string]
    | [string, string, string, string, string]
    | [string, string, string, string, string, string]
    | [string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string];
  speech_style: string;
  /**
   * @maxItems 12
   */
  backstory_facts:
    | []
    | [
        {
          fact_id: FactId;
          text: string;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
      ];
  /**
   * @maxItems 4
   */
  long_term_goals:
    | []
    | [
        {
          goal_id: string;
          text: string;
          priority: number;
        },
      ]
    | [
        {
          goal_id: string;
          text: string;
          priority: number;
        },
        {
          goal_id: string;
          text: string;
          priority: number;
        },
      ]
    | [
        {
          goal_id: string;
          text: string;
          priority: number;
        },
        {
          goal_id: string;
          text: string;
          priority: number;
        },
        {
          goal_id: string;
          text: string;
          priority: number;
        },
      ]
    | [
        {
          goal_id: string;
          text: string;
          priority: number;
        },
        {
          goal_id: string;
          text: string;
          priority: number;
        },
        {
          goal_id: string;
          text: string;
          priority: number;
        },
        {
          goal_id: string;
          text: string;
          priority: number;
        },
      ];
  /**
   * Things this character never does. Checked by the consistency eval, not by the rules engine.
   *
   * @maxItems 6
   */
  hard_limits:
    | []
    | [string]
    | [string, string]
    | [string, string, string]
    | [string, string, string, string]
    | [string, string, string, string, string]
    | [string, string, string, string, string, string];
  /**
   * @maxItems 4
   */
  secrets:
    | []
    | [
        {
          fact_id: FactId;
          text: string;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
        {
          fact_id: FactId;
          text: string;
        },
      ];
  /**
   * @maxItems 8
   */
  likes:
    | []
    | [string]
    | [string, string]
    | [string, string, string]
    | [string, string, string, string]
    | [string, string, string, string, string]
    | [string, string, string, string, string, string]
    | [string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string];
  /**
   * @maxItems 8
   */
  dislikes:
    | []
    | [string]
    | [string, string]
    | [string, string, string]
    | [string, string, string, string]
    | [string, string, string, string, string]
    | [string, string, string, string, string, string]
    | [string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string];
  sprite_key: string;
  locked: true;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "CurrentAction".
 */
export interface CurrentAction {
  action_type: ActionType;
  target_id: string;
  affordance_id?: AffordanceId;
  item_id?: ItemId;
  /**
   * @maxItems 256
   */
  path?: Position[];
  started_tick: Tick;
  end_tick: Tick;
  interruptible: boolean;
  started_event_id: EventId;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "CharacterState".
 */
export interface CharacterState {
  character_id: CharacterId;
  /**
   * Bumps whenever this entity changes; used for fine-grained staleness checks.
   */
  entity_version: number;
  status: "active" | "asleep" | "away";
  location_id: LocationId;
  position: Position;
  current_action: CurrentAction | null;
  needs: Needs;
  mood: Mood;
  /**
   * @maxItems 6
   */
  inventory:
    | []
    | [ItemId]
    | [ItemId, ItemId]
    | [ItemId, ItemId, ItemId]
    | [ItemId, ItemId, ItemId, ItemId]
    | [ItemId, ItemId, ItemId, ItemId, ItemId]
    | [ItemId, ItemId, ItemId, ItemId, ItemId, ItemId];
  short_term_intent: null | {
    text: string;
    set_tick: Tick;
    set_by_event_id: EventId;
  };
  conversation_id: ConversationId | null;
}
/**
 * Per-character memory. observation/told are written by the server from committed events; reflection/summary are model-written (derived=true) and never override events or profiles.
 *
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "Memory".
 */
export interface Memory {
  memory_id: MemoryId;
  owner_id: CharacterId;
  kind: "observation" | "told" | "reflection" | "summary";
  /**
   * witnessed = the owner perceived a committed event; hearsay = someone said it; inferred = model-written reflection or summary.
   */
  epistemic: "witnessed" | "hearsay" | "inferred";
  text: string;
  importance: number;
  created_tick: Tick;
  /**
   * @minItems 1
   * @maxItems 40
   */
  source_event_ids: [EventId, ...EventId[]];
  /**
   * @maxItems 8
   */
  about_ids:
    | []
    | [string]
    | [string, string]
    | [string, string, string]
    | [string, string, string, string]
    | [string, string, string, string, string]
    | [string, string, string, string, string, string]
    | [string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string];
  /**
   * @maxItems 4
   */
  fact_ids?:
    [] | [FactId] | [FactId, FactId] | [FactId, FactId, FactId] | [FactId, FactId, FactId, FactId];
  derived: boolean;
  superseded_by?: MemoryId;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ThreadCondition".
 */
export interface ThreadCondition {
  condition_id: string;
  type:
    | "knowledge_known_by"
    | "relationship_at_least"
    | "relationship_at_most"
    | "item_held_by"
    | "character_at_location"
    | "event_type_occurred"
    | "flag_set";
  params: {
    [k: string]: string | number | boolean;
  };
  outcome?: "resolved" | "escalate" | "abandoned";
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "StoryThread".
 */
export interface StoryThread {
  thread_id: ThreadId;
  kind: ThreadKind;
  title: string;
  /**
   * @minItems 1
   * @maxItems 4
   */
  participant_ids:
    | [CharacterId]
    | [CharacterId, CharacterId]
    | [CharacterId, CharacterId, CharacterId]
    | [CharacterId, CharacterId, CharacterId, CharacterId];
  status: "open" | "escalating" | "resolved" | "abandoned";
  opened_event_id: EventId;
  opened_tick: Tick;
  deadline_tick: Tick;
  /**
   * @minItems 1
   * @maxItems 6
   */
  conditions:
    | [ThreadCondition]
    | [ThreadCondition, ThreadCondition]
    | [ThreadCondition, ThreadCondition, ThreadCondition]
    | [ThreadCondition, ThreadCondition, ThreadCondition, ThreadCondition]
    | [ThreadCondition, ThreadCondition, ThreadCondition, ThreadCondition, ThreadCondition]
    | [
        ThreadCondition,
        ThreadCondition,
        ThreadCondition,
        ThreadCondition,
        ThreadCondition,
        ThreadCondition,
      ];
  /**
   * @maxItems 50
   */
  beat_event_ids: EventId[];
  escalation_level: number;
  closed_event_id?: EventId;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ObjectState".
 */
export interface ObjectState {
  object_id: ObjectId;
  entity_version: number;
  /**
   * @maxItems 8
   */
  occupied_by:
    | []
    | [CharacterId]
    | [CharacterId, CharacterId]
    | [CharacterId, CharacterId, CharacterId]
    | [CharacterId, CharacterId, CharacterId, CharacterId]
    | [CharacterId, CharacterId, CharacterId, CharacterId, CharacterId]
    | [CharacterId, CharacterId, CharacterId, CharacterId, CharacterId, CharacterId]
    | [CharacterId, CharacterId, CharacterId, CharacterId, CharacterId, CharacterId, CharacterId]
    | [
        CharacterId,
        CharacterId,
        CharacterId,
        CharacterId,
        CharacterId,
        CharacterId,
        CharacterId,
        CharacterId,
      ];
  flags: {
    [k: string]: string | number | boolean;
  };
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ItemState".
 */
export interface ItemState {
  item_id: ItemId;
  entity_version: number;
  holder: {
    kind: "character" | "object" | "location" | "consumed";
    id: string;
  };
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "Conversation".
 */
export interface Conversation {
  conversation_id: ConversationId;
  /**
   * @minItems 2
   * @maxItems 4
   */
  participant_ids:
    | [CharacterId, CharacterId]
    | [CharacterId, CharacterId, CharacterId]
    | [CharacterId, CharacterId, CharacterId, CharacterId];
  location_id: LocationId;
  started_tick: Tick;
  turn_count: number;
  last_speaker_id: CharacterId;
  status: "open" | "closed";
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "WorldState".
 */
export interface WorldState {
  schema_version: SchemaVersion;
  run_id: RunId;
  state_version: StateVersion;
  sim_tick: Tick;
  last_event_seq: number;
  /**
   * Seeded PRNG state (e.g. xoshiro128** as 4x32-bit hex). Only rule randomness reads it.
   */
  rng_state: string;
  /**
   * @minItems 1
   * @maxItems 8
   */
  characters:
    | [CharacterState]
    | [CharacterState, CharacterState]
    | [CharacterState, CharacterState, CharacterState]
    | [CharacterState, CharacterState, CharacterState, CharacterState]
    | [CharacterState, CharacterState, CharacterState, CharacterState, CharacterState]
    | [
        CharacterState,
        CharacterState,
        CharacterState,
        CharacterState,
        CharacterState,
        CharacterState,
      ]
    | [
        CharacterState,
        CharacterState,
        CharacterState,
        CharacterState,
        CharacterState,
        CharacterState,
        CharacterState,
      ]
    | [
        CharacterState,
        CharacterState,
        CharacterState,
        CharacterState,
        CharacterState,
        CharacterState,
        CharacterState,
        CharacterState,
      ];
  relationships: Relationship[];
  objects: ObjectState[];
  items: ItemState[];
  conversations: Conversation[];
  threads: StoryThread[];
  /**
   * Objective record of who knows which fact token, and how they learned it.
   */
  knowledge: {
    character_id: CharacterId;
    fact_id: FactId;
    via: "profile" | "witnessed" | "told";
    event_id: EventId | null;
  }[];
  environment: {
    weather: "clear" | "cloudy" | "rain" | "storm" | "hot" | "cold";
    flags: {
      [k: string]: string | number | boolean;
    };
    next_director_tick: Tick;
  };
  state_hash: Sha256;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "LegalAction".
 */
export interface LegalAction {
  action_type: ActionType;
  /**
   * @maxItems 24
   */
  options: {
    target_id: string;
    label: string;
    /**
     * @maxItems 8
     */
    affordance_ids?:
      | []
      | [AffordanceId]
      | [AffordanceId, AffordanceId]
      | [AffordanceId, AffordanceId, AffordanceId]
      | [AffordanceId, AffordanceId, AffordanceId, AffordanceId]
      | [AffordanceId, AffordanceId, AffordanceId, AffordanceId, AffordanceId]
      | [AffordanceId, AffordanceId, AffordanceId, AffordanceId, AffordanceId, AffordanceId]
      | [
          AffordanceId,
          AffordanceId,
          AffordanceId,
          AffordanceId,
          AffordanceId,
          AffordanceId,
          AffordanceId,
        ]
      | [
          AffordanceId,
          AffordanceId,
          AffordanceId,
          AffordanceId,
          AffordanceId,
          AffordanceId,
          AffordanceId,
          AffordanceId,
        ];
    /**
     * @maxItems 6
     */
    item_ids?:
      | []
      | [ItemId]
      | [ItemId, ItemId]
      | [ItemId, ItemId, ItemId]
      | [ItemId, ItemId, ItemId, ItemId]
      | [ItemId, ItemId, ItemId, ItemId, ItemId]
      | [ItemId, ItemId, ItemId, ItemId, ItemId, ItemId];
    /**
     * @maxItems 3
     */
    item_modes?:
      | []
      | ["consume" | "give" | "place"]
      | ["consume" | "give" | "place", "consume" | "give" | "place"]
      | ["consume" | "give" | "place", "consume" | "give" | "place", "consume" | "give" | "place"];
    est_duration_ticks?: number;
  }[];
}
/**
 * Everything the client may send to the model for one decision. Contains only what the actor can perceive or know. The client must not add game data to the prompt beyond this object.
 *
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "DecisionContext".
 */
export interface DecisionContext {
  schema_version: SchemaVersion;
  kind: "character_action" | "memory_summary";
  run_id: RunId;
  decision_id: DecisionId;
  /**
   * Monotonic per run; one per issued decision lease.
   */
  turn_id: number;
  actor_id: CharacterId;
  base_state_version: StateVersion;
  sim_tick: Tick;
  lease_expires_at: string;
  /**
   * Initial call plus repairs allowed for this decision.
   */
  max_model_calls: number;
  trigger: {
    reason:
      | "idle"
      | "addressed"
      | "interrupted"
      | "perceived_event"
      | "plan_complete"
      | "thread_beat"
      | "need_urgent";
    source_event_id: EventId | null;
  };
  prompt_template_version: string;
  persona: {
    character_id: CharacterId;
    profile_version: number;
    name: string;
    summary: string;
    traits: string[];
    speech_style: string;
    backstory: string[];
    long_term_goals: string[];
    hard_limits: string[];
    secrets: {
      fact_id: FactId;
      text: string;
    }[];
    likes: string[];
    dislikes: string[];
  };
  /**
   * @maxItems 20
   */
  world_rules:
    | []
    | [string]
    | [string, string]
    | [string, string, string]
    | [string, string, string, string]
    | [string, string, string, string, string]
    | [string, string, string, string, string, string]
    | [string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string, string, string, string]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ];
  visible_state: {
    clock_label: string;
    weather: string;
    location: {
      location_id: LocationId;
      name: string;
      exits: LocationId[];
    };
    self: {
      /**
       * @maxItems 4
       */
      needs_words:
        | []
        | [string]
        | [string, string]
        | [string, string, string]
        | [string, string, string, string];
      mood: MoodLabel;
      inventory: {
        item_id: ItemId;
        name: string;
      }[];
      current_intent: string | null;
      current_action_label: string | null;
    };
    /**
     * @maxItems 7
     */
    characters_present:
      | []
      | [
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
        ]
      | [
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
        ]
      | [
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
        ]
      | [
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
        ]
      | [
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
        ]
      | [
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
        ]
      | [
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
          {
            character_id: CharacterId;
            name: string;
            activity_label: string;
            distance_tiles: number;
          },
        ];
    /**
     * @maxItems 20
     */
    objects_present:
      | []
      | [
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
        ]
      | [
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
        ]
      | [
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
        ]
      | [
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
        ]
      | [
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
        ]
      | [
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
        ]
      | [
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
        ]
      | [
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
        ]
      | [
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
        ]
      | [
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
        ]
      | [
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
        ]
      | [
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
        ]
      | [
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
        ]
      | [
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
        ]
      | [
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
        ]
      | [
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
        ]
      | [
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
        ]
      | [
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
        ]
      | [
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
        ]
      | [
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
          {
            object_id: ObjectId;
            name: string;
            in_use_by: CharacterId[];
          },
        ];
    /**
     * @maxItems 12
     */
    recent_perceptions:
      | []
      | [
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
        ]
      | [
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
        ]
      | [
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
        ]
      | [
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
        ]
      | [
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
        ]
      | [
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
        ]
      | [
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
        ]
      | [
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
        ]
      | [
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
        ]
      | [
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
        ]
      | [
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
        ]
      | [
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
          {
            event_id: EventId;
            tick: Tick;
            text: string;
          },
        ];
  };
  /**
   * @maxItems 7
   */
  relationships_view:
    | []
    | [
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
      ]
    | [
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
      ]
    | [
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
      ]
    | [
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
      ]
    | [
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
      ]
    | [
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
      ]
    | [
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
        {
          character_id: CharacterId;
          name: string;
          labels: RelationshipLabel[];
          /**
           * Banded wording of affinity/trust, e.g. 'likes, trusts somewhat'. Raw numbers are not sent.
           */
          feeling_words: string;
        },
      ];
  /**
   * @maxItems 12
   */
  memories:
    | []
    | [
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
      ]
    | [
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
      ]
    | [
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
      ]
    | [
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
      ]
    | [
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
      ]
    | [
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
      ]
    | [
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
      ]
    | [
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
      ]
    | [
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
      ]
    | [
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
      ]
    | [
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
      ]
    | [
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
        {
          memory_id: MemoryId;
          epistemic: "witnessed" | "hearsay" | "inferred";
          text: string;
          tick: Tick;
        },
      ];
  /**
   * @maxItems 4
   */
  known_threads:
    | []
    | [
        {
          thread_id: ThreadId;
          title: string;
          my_view: string;
        },
      ]
    | [
        {
          thread_id: ThreadId;
          title: string;
          my_view: string;
        },
        {
          thread_id: ThreadId;
          title: string;
          my_view: string;
        },
      ]
    | [
        {
          thread_id: ThreadId;
          title: string;
          my_view: string;
        },
        {
          thread_id: ThreadId;
          title: string;
          my_view: string;
        },
        {
          thread_id: ThreadId;
          title: string;
          my_view: string;
        },
      ]
    | [
        {
          thread_id: ThreadId;
          title: string;
          my_view: string;
        },
        {
          thread_id: ThreadId;
          title: string;
          my_view: string;
        },
        {
          thread_id: ThreadId;
          title: string;
          my_view: string;
        },
        {
          thread_id: ThreadId;
          title: string;
          my_view: string;
        },
      ];
  conversation: null | {
    conversation_id: ConversationId;
    /**
     * @maxItems 10
     */
    lines:
      | []
      | [
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
        ]
      | [
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
        ]
      | [
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
        ]
      | [
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
        ]
      | [
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
        ]
      | [
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
        ]
      | [
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
        ]
      | [
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
        ]
      | [
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
        ]
      | [
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
          {
            event_id: EventId;
            speaker_name: string;
            text: string;
          },
        ];
  };
  /**
   * Fact tokens the actor knows (from profile, witnessed or told) and may disclose with share_fact_id. Secrets acquired in play appear here, not in persona.secrets.
   *
   * @maxItems 12
   */
  known_facts:
    | []
    | [
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
      ]
    | [
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
        {
          fact_id: FactId;
          text: string;
          is_secret: boolean;
        },
      ];
  /**
   * @minItems 1
   * @maxItems 5
   */
  legal_actions:
    | [LegalAction]
    | [LegalAction, LegalAction]
    | [LegalAction, LegalAction, LegalAction]
    | [LegalAction, LegalAction, LegalAction, LegalAction]
    | [LegalAction, LegalAction, LegalAction, LegalAction, LegalAction];
  /**
   * Per-decision instance of ModelOutput with enums narrowed to legal ids. Must use the portable subset (see docs §6.4); validate.py lints it.
   */
  response_schema: {
    [k: string]: unknown;
  };
  /**
   * @maxItems 12
   */
  output_rules:
    | []
    | [string]
    | [string, string]
    | [string, string, string]
    | [string, string, string, string]
    | [string, string, string, string, string]
    | [string, string, string, string, string, string]
    | [string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string, string, string, string]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ];
  /**
   * entity id -> entity_version the context was built from. The commit is rejected as STALE_CONTEXT if any of these changed.
   */
  read_set: {
    [k: string]: number;
  };
  context_digest: Sha256;
  semantic_attempt_limit?: number;
}
/**
 * Generic (server-side) shape of model output. The per-decision response_schema narrows the id patterns to enums. No nulls: absent values use 'none', '' or 0, so the same schema works under every provider's strict mode.
 *
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ModelOutput".
 */
export interface ModelOutput {
  action_type: ActionType;
  target_id: string;
  affordance_id: string;
  item_id: string;
  item_mode: "none" | "consume" | "give" | "place";
  utterance: string;
  tone: Tone;
  share_fact_id: string;
  wait_minutes: number;
  intent: string;
  appraisal: {
    target_id: string;
    feeling: "none" | "warmer" | "cooler" | "more_trust" | "less_trust";
  };
  /**
   * Design telemetry only. Never shown as an event, never changes state.
   */
  desired_but_unavailable: string;
}
/**
 * Whitelisted submission. Unknown fields are rejected (UNKNOWN_FIELD). Contains no raw provider request/response, headers or SDK objects.
 *
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ActionProposal".
 */
export interface ActionProposal {
  schema_version: SchemaVersion;
  run_id: RunId;
  decision_id: DecisionId;
  /**
   * Client-generated idempotency key (ULID). Reused verbatim on resend.
   */
  proposal_id: string;
  base_state_version: StateVersion;
  context_digest: Sha256;
  attempt: number;
  repair_of?: ProposalId;
  output: ModelOutput;
  /**
   * Self-reported by the client. Not proof of model provenance.
   */
  client_meta: {
    provider: "mock" | "anthropic" | "openrouter" | "openai" | "gemini";
    model: string;
    latency_ms: number;
    usage: {
      input_tokens: number;
      output_tokens: number;
      cache_read_input_tokens?: number;
      cache_write_input_tokens?: number;
    };
  };
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "PayloadActionStarted".
 */
export interface PayloadActionStarted {
  action_type: ActionType;
  target_id: string;
  affordance_id?: AffordanceId;
  item_id?: ItemId;
  item_mode?: "consume" | "give" | "place";
  wait_minutes?: number;
  end_tick: Tick;
  /**
   * @maxItems 256
   */
  path: Position[];
  reserved_object_ids: ObjectId[];
  animation_key?: string;
  ambient_line?: AmbientLine;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "PayloadUtterance".
 */
export interface PayloadUtterance {
  conversation_id: ConversationId;
  /**
   * @minItems 1
   * @maxItems 4
   */
  addressee_ids:
    | [CharacterId]
    | [CharacterId, CharacterId]
    | [CharacterId, CharacterId, CharacterId]
    | [CharacterId, CharacterId, CharacterId, CharacterId];
  text: string;
  tone: Tone;
  shared_fact_id: FactId | null;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "PayloadRelationshipChanged".
 */
export interface PayloadRelationshipChanged {
  from_id: CharacterId;
  to_id: CharacterId;
  delta: {
    affinity?: number;
    trust?: number;
    familiarity?: number;
  };
  after: {
    affinity: number;
    trust: number;
    familiarity: number;
  };
  reason_code: string;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "PayloadThread".
 */
export interface PayloadThread {
  thread_id: ThreadId;
  status: "open" | "escalating" | "resolved" | "abandoned";
  condition_id?: string;
  title?: string;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "PendingDecision".
 */
export interface PendingDecision {
  actor_id: CharacterId;
  reason:
    | "idle"
    | "addressed"
    | "interrupted"
    | "perceived_event"
    | "plan_complete"
    | "thread_beat"
    | "need_urgent";
  source_event_id: EventId | null;
  not_before_tick: Tick;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "CommitResult".
 */
export interface CommitResult {
  schema_version: SchemaVersion;
  status: "committed";
  /**
   * true when this proposal_id was already committed; the stored result is returned and nothing executes again.
   */
  replayed: boolean;
  run_id: RunId;
  decision_id: DecisionId;
  proposal_id: ProposalId | null;
  state_version: StateVersion;
  sim_tick: Tick;
  /**
   * @minItems 1
   */
  events: [CommittedEvent, ...CommittedEvent[]];
  changed: {
    characters: CharacterState[];
    relationships: Relationship[];
    objects: ObjectState[];
    items: ItemState[];
    threads: StoryThread[];
  };
  memories_written: MemoryId[];
  pending_decisions: PendingDecision[];
  state_hash: Sha256;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "AdvanceRequest".
 */
export interface AdvanceRequest {
  schema_version: SchemaVersion;
  max_ticks: number;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "AdvanceResponse".
 */
export interface AdvanceResponse {
  schema_version: SchemaVersion;
  state_version: StateVersion;
  sim_tick: Tick;
  events: CommittedEvent[];
  pending_decisions: PendingDecision[];
  stopped_by: "max_ticks" | "decision_grace" | "run_paused" | "budget";
  state_hash: Sha256;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "DecisionRequest".
 */
export interface DecisionRequest {
  schema_version: SchemaVersion;
  actor_id: CharacterId;
  kind: "character_action" | "memory_summary";
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "AbandonRequest".
 */
export interface AbandonRequest {
  schema_version: SchemaVersion;
  reason: "aborted" | "timeout" | "refused" | "parse_failed" | "budget";
  attempts_used?: number;
}
/**
 * Numbers only. Mirrors the client's budget counter so it survives a reload.
 *
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "UsageReport".
 */
export interface UsageReport {
  schema_version: SchemaVersion;
  calls: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number;
  cache_write_input_tokens?: number;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ErrorResponse".
 */
export interface ErrorResponse {
  schema_version: SchemaVersion;
  request_id: string;
  error: {
    code: ErrorCode;
    http_status: 400 | 404 | 409 | 410 | 422 | 423 | 429 | 500 | 413;
    message: string;
    retryable: boolean;
    retry_hint: {
      kind:
        | "none"
        | "resend_same"
        | "refetch_context"
        | "repair_output"
        | "use_fallback"
        | "wait_and_retry"
        | "stop";
      attempts_left: number;
      retry_after_ms?: number;
    };
    /**
     * @maxItems 20
     */
    violations:
      | []
      | [
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
        ]
      | [
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
        ]
      | [
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
        ]
      | [
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
        ]
      | [
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
        ]
      | [
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
        ]
      | [
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
        ]
      | [
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
        ]
      | [
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
        ]
      | [
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
        ]
      | [
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
        ]
      | [
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
        ]
      | [
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
        ]
      | [
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
        ]
      | [
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
        ]
      | [
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
        ]
      | [
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
        ]
      | [
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
        ]
      | [
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
        ]
      | [
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
          {
            code: ViolationCode;
            /**
             * JSON Pointer into the submitted proposal.
             */
            path: string;
            /**
             * Safe to show to the model in a repair prompt. Never contains other characters' private information.
             */
            detail: string;
          },
        ];
    run_id?: RunId;
    decision_id?: DecisionId;
    proposal_id?: ProposalId;
    current_state_version?: StateVersion;
    request_issue?: {
      code: "FIELD_COMBINATION";
      request_pointer: string;
    };
    budget_failure?: BudgetFailure;
    /**
     * @minItems 1
     */
    restore_issues?: [RestoreIssue, ...RestoreIssue[]];
  };
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "BudgetFailure".
 */
export interface BudgetFailure {
  reason: "exhausted" | "insufficient_balance" | "pending";
  /**
   * @minItems 1
   */
  blocked_by: [BudgetDimension, ...BudgetDimension[]];
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "RestoreIssue".
 */
export interface RestoreIssue {
  code:
    | "PLAN_EVIDENCE_MISSING"
    | "PATH_EVIDENCE_MISSING"
    | "OWNER_EVIDENCE_MISSING"
    | "REPLAY_EVIDENCE_MISSING"
    | "VERSION_EVIDENCE_MISSING"
    | "FACT_TEXT_EVIDENCE_MISSING"
    | "ENTERTAINMENT_EVIDENCE_MISSING"
    | "PAYLOAD_VERSION_UNSUPPORTED";
  actor_id?: CharacterId;
  event_id?: EventId;
  item_id?: ItemId;
  detail: string;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ResolvedStart".
 */
export interface ResolvedStart {
  character_id: CharacterId;
  location_id: LocationId;
  position: Position;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ResumeEvidence".
 */
export interface ResumeEvidence {
  state_version: StateVersion;
  state_hash: Sha256;
  event_chain_head: Sha256;
  fact_texts: {
    [k: string]: string;
  };
  pending_decisions: DramaticPending[];
  awaiting_reply: ReplyWait[];
  in_flight: SavedAction[];
  item_owners: SavedItemOwner[];
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ReplyWait".
 */
export interface ReplyWait {
  actor_id: CharacterId;
  source_event_id: EventId;
  until_tick: Tick;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "SavedAction".
 */
export interface SavedAction {
  actor_id: CharacterId;
  started_event_id: EventId;
  occupied_tiles_at_commit: Position[];
  obstacle_reroute_attempted: boolean;
  path_index: number;
  original_destination: Position;
  reserved_tile: Position | null;
  reservation_started_tick: Tick;
  destination_wait_ticks: number;
  last_exclusive_position: Position | null;
  target_location_id: LocationId;
  item_owner_at_start: CharacterId | null;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "SavedItemOwner".
 */
export interface SavedItemOwner {
  item_id: ItemId;
  owner_id: CharacterId | null;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ReplayTrace".
 */
export interface ReplayTrace {
  origin_run_id: RunId;
  initial_state_hash: Sha256;
  decision_records?: DramaticDecisionRecord[];
  origin_event_chain_head: Sha256;
  order_high_water: number;
  steps: ReplayStep[];
  /**
   * @minItems 1
   */
  checks: [
    {
      state_version: StateVersion;
      state_hash: Sha256;
    },
    ...{
      state_version: StateVersion;
      state_hash: Sha256;
    }[],
  ];
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ResumeStart".
 */
export interface ResumeStart {
  contract_revision: "1.1" | "1.2";
  prefix_through_seq: number;
  prefix_state_version: StateVersion;
  prefix_sim_tick: Tick;
  prefix_state_hash: Sha256;
  prefix_event_chain_head: Sha256;
  prefix_ruleset_version: RulesetVersionKey;
  unverified_state_versions: {
    from: StateVersion;
    to: StateVersion;
  };
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "Start".
 */
export interface Start {
  character_id: CharacterId;
  location_id: LocationId;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "CreateRunRequest".
 */
export interface CreateRunRequest {
  world_config: WorldConfig;
  /**
   * @minItems 1
   * @maxItems 8
   */
  profiles:
    | [CharacterProfile]
    | [CharacterProfile, CharacterProfile]
    | [CharacterProfile, CharacterProfile, CharacterProfile]
    | [CharacterProfile, CharacterProfile, CharacterProfile, CharacterProfile]
    | [CharacterProfile, CharacterProfile, CharacterProfile, CharacterProfile, CharacterProfile]
    | [
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
      ]
    | [
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
      ]
    | [
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
        CharacterProfile,
      ];
  seed?: string;
  scheduler_mode?: "paid" | "mock";
  ruleset_version?: "rs_m6.3" | "rs_m7.1";
  /**
   * @minItems 1
   * @maxItems 8
   */
  starts?:
    | [Start]
    | [Start, Start]
    | [Start, Start, Start]
    | [Start, Start, Start, Start]
    | [Start, Start, Start, Start, Start]
    | [Start, Start, Start, Start, Start, Start]
    | [Start, Start, Start, Start, Start, Start, Start]
    | [Start, Start, Start, Start, Start, Start, Start, Start];
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "CreateRunResponse".
 */
export interface CreateRunResponse {
  schema_version: SchemaVersion;
  run_id: RunId;
  state_version: StateVersion;
  sim_tick: Tick;
  state: WorldState;
  events: CommittedEvent[];
  event_chain_head: Sha256;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "RestoreWithEvidence".
 */
export interface RestoreWithEvidence {
  snapshot: SaveSnapshot;
  /**
   * @minItems 1
   * @maxItems 8
   */
  initial_starts:
    | [ResolvedStart]
    | [ResolvedStart, ResolvedStart]
    | [ResolvedStart, ResolvedStart, ResolvedStart]
    | [ResolvedStart, ResolvedStart, ResolvedStart, ResolvedStart]
    | [ResolvedStart, ResolvedStart, ResolvedStart, ResolvedStart, ResolvedStart]
    | [ResolvedStart, ResolvedStart, ResolvedStart, ResolvedStart, ResolvedStart, ResolvedStart]
    | [
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
      ]
    | [
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
        ResolvedStart,
      ];
  replay_trace: ReplayTrace;
  replay_segments?: ReplayTrace1[];
}
export interface ReplayTrace1 {
  origin_run_id: RunId;
  initial_state_hash: Sha256;
  decision_records?: DramaticDecisionRecord[];
  origin_event_chain_head: Sha256;
  order_high_water: number;
  steps: ReplayStep[];
  /**
   * @minItems 1
   */
  checks: [
    {
      state_version: StateVersion;
      state_hash: Sha256;
    },
    ...{
      state_version: StateVersion;
      state_hash: Sha256;
    }[],
  ];
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ResumedLegacyEnvelope".
 */
export interface ResumedLegacyEnvelope {
  snapshot: UnmarkedSnapshot;
  prefix_snapshot: UnmarkedSnapshot & {
    /**
     * @maxItems 0
     */
    events?: [];
    [k: string]: unknown;
  };
  resume_start: ResumeStart;
  /**
   * @minItems 1
   */
  replay_segments: [ReplayTrace2, ...ReplayTrace2[]];
}
export interface ReplayTrace2 {
  origin_run_id: RunId;
  initial_state_hash: Sha256;
  decision_records?: DramaticDecisionRecord[];
  origin_event_chain_head: Sha256;
  order_high_water: number;
  steps: ReplayStep[];
  /**
   * @minItems 1
   */
  checks: [
    {
      state_version: StateVersion;
      state_hash: Sha256;
    },
    ...{
      state_version: StateVersion;
      state_hash: Sha256;
    }[],
  ];
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "LoadSaveResponse".
 */
export interface LoadSaveResponse {
  schema_version: SchemaVersion;
  run_id: RunId;
  state_version: StateVersion;
  sim_tick: Tick;
  state_hash: Sha256;
  event_count: number;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ImportSaveResponse".
 */
export interface ImportSaveResponse {
  schema_version: SchemaVersion;
  run_id: RunId;
  save_id: SaveId;
  state_hash: Sha256;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "MovementBody".
 */
export interface MovementBody {
  kind: "movement_timing" | "path_rerouted" | "movement_waited";
  position: Position;
  path: Position[];
  end_tick: Tick;
  ticks_per_tile: number;
  destination: Position;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "DirectorBody".
 */
export interface DirectorBody {
  kind: string;
  template_id: string;
  location_id: LocationId;
  phase?: "noticed";
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "TransferBody".
 */
export interface TransferBody {
  item_id: ItemId;
  from_id: CharacterId;
  to_id: CharacterId;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "FallbackBody".
 */
export interface FallbackBody {
  reason: "routine_protected";
  trigger_reason: DramaticReason;
  trigger_not_before_tick: Tick;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "ClaimResponse".
 */
export interface ClaimResponse {
  schema_version: SchemaVersion;
  run_id: RunId;
  run_lock_epoch: number;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "EventsPage".
 */
export interface EventsPage {
  schema_version: SchemaVersion;
  events: CommittedEvent[];
  next_after_seq: number;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "CreateSaveRequest".
 */
export interface CreateSaveRequest {
  label: string;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "CreateSaveResponse".
 */
export interface CreateSaveResponse {
  schema_version: SchemaVersion;
  save_id: SaveId;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "BudgetAmounts".
 */
export interface BudgetAmounts {
  calls: number;
  usd: number;
  tokens: number;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "BudgetUsed".
 */
export interface BudgetUsed {
  calls: number;
  settled_usd: number;
  reserved_usd: number;
  settled_tokens: number;
  reserved_tokens: number;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "BudgetThresholds".
 */
export interface BudgetThresholds {
  warning_limits: ("calls" | "usd")[];
  exhausted_limits: BudgetDimension[];
  awaiting_resume: boolean;
  waiting_for_settlement: boolean;
  hard_stopped: boolean;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "BudgetState".
 */
export interface BudgetState {
  limits: BudgetAmounts;
  used: BudgetUsed;
  available: BudgetAmounts;
  thresholds?: BudgetThresholds;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "BudgetLimitsRequest".
 */
export interface BudgetLimitsRequest {
  schema_version: SchemaVersion;
  max_calls: number;
  max_usd: number;
  max_tokens: number;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "PaidDispatch".
 */
export interface PaidDispatch {
  cause_id: Sha256;
  semantic_attempt: number;
  transport_order: number;
  body_digest: Sha256;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "PricingEvidence".
 */
export interface PricingEvidence {
  price_table_version: string;
  rate_source: "pinned" | "historical_table" | "unverified";
  token_source: "reported" | "estimated" | "unknown";
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "BudgetLimitsResponse".
 */
export interface BudgetLimitsResponse {
  schema_version: SchemaVersion;
  run_id: RunId;
  limits: BudgetAmounts;
  used: BudgetUsed;
  available: BudgetAmounts;
  thresholds?: BudgetThresholds;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "BudgetReport".
 */
export interface BudgetReport {
  schema_version: SchemaVersion;
  run_id: RunId;
  limits: BudgetAmounts;
  used: BudgetUsed;
  available: BudgetAmounts;
  thresholds?: BudgetThresholds;
  requests: BudgetEntry[];
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "RunSummary".
 */
export interface RunSummary {
  schema_version: SchemaVersion;
  scheduler_mode?: "paid" | "mock";
  run_id: RunId;
  state_version: StateVersion;
  sim_tick: Tick;
  state_hash: Sha256;
  event_count: number;
  world_config: WorldConfig;
  state: WorldState;
  memory_counts: {
    [k: string]: number;
  };
  usage: UsageReport;
  budget: BudgetState;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "BudgetAuthorization".
 */
export interface BudgetAuthorization {
  dispatch?: PaidDispatch;
  model: string;
  price_table_version: string;
  request_variant: RequestVariant;
  retry_of_request_id: BudgetRequestId | null;
  input_tokens_upper_bound: number;
  max_output_tokens: number;
}
export interface BudgetPermitRequest {
  schema_version: SchemaVersion;
  dispatch?: PaidDispatch;
  decision_id: DecisionId;
  model: string;
  price_table_version: string;
  request_variant?: RequestVariant | null;
  retry_of_request_id?: BudgetRequestId | null;
  input_tokens_upper_bound: number;
  max_output_tokens: number;
}
export interface BudgetPermitResponse {
  schema_version: SchemaVersion;
  status: "reserved" | "dispatch_claimed" | "settled" | "usage_unknown";
  dispatch_authorized: boolean;
  request_id: BudgetRequestId;
  decision_id: DecisionId;
  reserved_calls: 1;
  reserved_usd: number;
  reserved_tokens: number;
  authorization: BudgetAuthorization;
  remaining_calls: number;
  remaining_usd: number;
  budget: BudgetState;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "DispatchReceipt".
 */
export interface DispatchReceipt {
  body_digest: Sha256;
  provider_response_id: string;
  outcome: "complete" | "max_tokens" | "invalid_output" | "refused" | "rate_limited" | "overloaded";
}
export interface BudgetSettlementResponse {
  schema_version: SchemaVersion;
  status: "settled" | "usage_unknown";
  request_id: BudgetRequestId;
  decision_id: DecisionId;
  pricing_evidence?: PricingEvidence;
  reserved_usd: number;
  actual_usd: number | null;
  released_usd: number;
  overrun_usd: number;
  remaining_calls: number;
  remaining_usd: number;
  budget: BudgetState;
}
/**
 * This interface was referenced by `CharacterObservationGameDataContractsV1`'s JSON-Schema
 * via the `definition` "LegacyUsageCase".
 */
export interface LegacyUsageCase {
  request: UsageReport;
  status: 204;
}
