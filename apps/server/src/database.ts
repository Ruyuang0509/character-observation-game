import Database from "better-sqlite3";

import type {
  BudgetDimension,
  CommitResult,
  DecisionContext,
  DispatchReceipt,
  DramaticDecisionRecord,
  Memory,
  PaidDispatch,
  PricingEvidence,
  ReplayTrace,
  ResumeStart,
  ResumeEvidence,
  ResolvedStart,
  SaveSnapshot,
  UsageReport,
} from "@cog/contracts";
import {
  EMPTY_EVENT_CHAIN_HASH,
  isRulesetVersion,
  nextEventChainHash,
  resumeEvidenceFromState,
  type CanonicalJsonValue,
  type EngineState,
} from "@cog/engine";

interface RunRow {
  run_id: string;
  player_id: string;
  seed: string;
  lock_epoch: number;
  event_count: number;
  state_json: string;
  usage_json: string;
  created_at: string;
  timeline_id: string;
  timeline_generation: number;
  scheduler_mode: SchedulerMode | null;
  versions_json: string;
  initial_starts_json: string | null;
  writer_evidence_json: string | null;
  writer_started: number;
  decision_order_high_water: number;
  paid_dispatch_state: PaidDispatchState | null;
  paid_dispatch_cutover_usage_json: string | null;
  paid_dispatch_cutover_decision_order: number | null;
  paid_dispatch_upgraded_at: string | null;
}

interface DecisionRow {
  decision_id: string;
  run_id: string;
  actor_id: string;
  issued_tick: number;
  expires_at_ms: number;
  max_model_calls: number;
  attempts_used: number;
  context_digest: string;
  read_set_json: string;
  context_json: string;
  status: "open" | "resolved" | "expired";
  reason: string | null;
  source_event_id: string | null;
  decision_order: number | null;
  outcome: string | null;
  outcome_json: string | null;
  timeline_id: string;
  source_event_json: string | null;
}

interface ProposalRow {
  proposal_hash: string;
  result_json: string;
}

interface ProposalResultRow {
  proposal_id: string;
  result_json: string;
}

interface SaveRow {
  player_id: string;
  snapshot_json: string;
  engine_state_json: string | null;
  resume_evidence_json: string | null;
  versions_json: string | null;
  initial_starts_json: string | null;
  writer_evidence_json: string | null;
  timeline_id: string;
}

export type WriterEvidence =
  | {
      readonly kind: "1.1";
      readonly replayTrace: ReplayTrace;
      readonly replaySegments: readonly ReplayTrace[];
    }
  | {
      readonly kind: "restore";
      readonly initialStarts: readonly ResolvedStart[];
      readonly replayTrace: ReplayTrace;
      readonly replaySegments: readonly ReplayTrace[];
    }
  | {
      readonly kind: "resumed";
      readonly prefixSnapshot: SaveSnapshot;
      readonly resumeStart: ResumeStart;
      readonly replaySegments: readonly ReplayTrace[];
    };

export type SchedulerMode = "paid" | "mock";
export type PaidDispatchState = "legacy" | "enabled" | "blocked";

export interface DatabaseMigrationHooks {
  readonly beforeParseRunStateForVersionRecovery?: (runId: string) => void;
  /** Test-only reference path used to compare incremental persistence with full recomputation. */
  readonly forceFullEventChainHash?: boolean;
}

/** The immutable version selection pinned to a run, including 1.1 indexes kept internally in slice A. */
export interface KnownRunVersions {
  readonly engine_version: string;
  readonly ruleset_version: string;
  readonly content_version: string;
  readonly scene_template_version: string;
  readonly profile_versions: Readonly<Record<string, number>>;
  readonly prompt_template_version: string;
  readonly log_template_version: string;
}

/**
 * Null is persisted evidence that a legacy key could not be identified. It is
 * deliberately different from an empty or current version string.
 */
export type RunVersions = {
  readonly [Key in keyof KnownRunVersions]: KnownRunVersions[Key] | null;
};

interface BudgetRow {
  max_calls: number;
  max_usd_nanos: number;
  max_tokens: number;
  baseline_calls: number;
  baseline_usd_nanos: number;
  baseline_input_tokens: number;
  baseline_output_tokens: number;
  baseline_cache_read_input_tokens: number;
  baseline_cache_write_input_tokens: number;
  usage_baseline_migrated: number;
  usage_baseline_fields_repaired: number;
  usage_baseline_fields_repaired_v2: number;
  legacy_reconciliation_migrated_v3: number;
  hard_stopped: number;
  awaiting_resume: number;
  latched_exhausted_limits_json: string;
  legacy_overlap_unresolved: number;
  legacy_coverage_json: string;
  dispatch_bound_disabled: number;
  dispatch_bound_disabled_reason: string | null;
  dispatch_bound_disabled_at: string | null;
}

interface BudgetRequestRow {
  run_id: string;
  request_id: string;
  decision_id: string;
  request_hash: string;
  request_json: string;
  model: string;
  price_table_version: string;
  input_tokens_upper_bound: number;
  max_output_tokens: number;
  reserved_usd_nanos: number;
  state: "reserved" | "usage_unknown" | "settled";
  actual_usd_nanos: number | null;
  actual_input_tokens: number | null;
  actual_output_tokens: number | null;
  actual_cache_read_input_tokens: number | null;
  actual_cache_write_input_tokens: number | null;
  input_price_nanos: number;
  output_price_nanos: number;
  cache_read_price_nanos: number;
  cache_write_price_nanos: number;
  dispatch_claimed_at: string;
  request_variant: BudgetRequestVariant;
  retry_of_request_id: string | null;
  dispatch_json: string | null;
  cause_id: string | null;
  semantic_attempt: number | null;
  transport_order: number | null;
  body_digest: string | null;
  provider_response_id: string | null;
  receipt_outcome: DispatchReceipt["outcome"] | null;
  pricing_rate_source: PricingEvidence["rate_source"];
  pricing_token_source: PricingEvidence["token_source"];
  writer_version: string;
  prompt_template_version: string;
  bound_version: string;
  reservation_response_json: string;
  settlement_hash: string | null;
  settlement_request_json: string | null;
  settlement_response_json: string | null;
  created_at: string;
  updated_at: string;
}

export interface StoredRun {
  readonly runId: string;
  readonly playerId: string;
  readonly seed: string;
  readonly lockEpoch: number;
  readonly state: EngineState;
  readonly usage: UsageReport;
  readonly createdAt: string;
  readonly timelineId: string;
  readonly timelineGeneration: number;
  readonly schedulerMode: SchedulerMode;
  readonly versions: RunVersions;
  readonly initialStarts: readonly ResolvedStart[] | undefined;
  readonly writerEvidence: WriterEvidence | undefined;
  readonly writerStarted: boolean;
  readonly decisionOrderHighWater: number;
  readonly paidDispatchState: PaidDispatchState;
  readonly paidDispatchCutoverUsage: UsageReport | undefined;
  readonly paidDispatchCutoverDecisionOrder: number | undefined;
  readonly paidDispatchUpgradedAt: string | undefined;
}

export interface StoredDecision {
  readonly decisionId: string;
  readonly runId: string;
  readonly actorId: string;
  readonly issuedTick: number;
  readonly expiresAtMs: number;
  readonly maxModelCalls: number;
  readonly attemptsUsed: number;
  readonly contextDigest: string;
  readonly readSet: Readonly<Record<string, number>>;
  readonly context: DecisionContext;
  readonly status: DecisionRow["status"];
  readonly reason: string;
  readonly sourceEventId: string | null;
  readonly order: number;
  readonly outcome: string | null;
  readonly outcomeJson: unknown;
  readonly timelineId: string;
  readonly sourceEvent: EngineState["events"][number] | null;
}

export interface BudgetLimits {
  readonly maxCalls: number;
  readonly maxUsdNanos: number;
  readonly maxTokens: number;
}

export type BudgetRequestVariant = "initial" | "truncation_retry" | "provider_retry";

export interface SemanticRepairInstruction {
  readonly kind: "format" | "rules" | "stale";
  readonly details: readonly string[];
}

export interface BudgetRates {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

export interface BudgetStatus {
  readonly maxCalls: number;
  readonly maxUsdNanos: number;
  readonly maxTokens: number;
  readonly usedCalls: number;
  readonly settledUsdNanos: number;
  readonly reservedUsdNanos: number;
  readonly availableCalls: number;
  readonly availableUsdNanos: number;
  readonly settledTokens: number;
  readonly reservedTokens: number;
  readonly availableTokens: number;
  readonly warningLimits: readonly ("calls" | "usd")[];
  readonly exhaustedLimits: readonly BudgetDimension[];
  readonly hardStopped: boolean;
  readonly awaitingResume: boolean;
  readonly waitingForSettlement: boolean;
  readonly latchedExhaustedLimits: readonly BudgetDimension[];
  readonly legacyOverlapUnresolved: boolean;
}

export const MODEL_CALL_RATE_CAP = 400;
export const MODEL_CALL_RATE_WINDOW_MS = 30 * 60 * 1_000;
const MOCK_BUDGET_LIMITS: BudgetLimits = Object.freeze({
  maxCalls: 10_000_000,
  maxUsdNanos: 1_000_000 * 1_000_000_000,
  maxTokens: 1_000_000_000,
});

export interface BudgetReservationRecord {
  readonly runId: string;
  readonly requestId: string;
  readonly decisionId: string;
  readonly requestHash: string;
  readonly requestJson: string;
  readonly model: string;
  readonly priceTableVersion: string;
  readonly inputTokensUpperBound: number;
  readonly maxOutputTokens: number;
  readonly reservedUsdNanos: number;
  readonly state: BudgetRequestRow["state"];
  readonly actualUsdNanos: number | null;
  readonly actualInputTokens: number | null;
  readonly actualOutputTokens: number | null;
  readonly actualCacheReadInputTokens: number | null;
  readonly actualCacheWriteInputTokens: number | null;
  readonly inputPriceNanos: number;
  readonly outputPriceNanos: number;
  readonly cacheReadPriceNanos: number;
  readonly cacheWritePriceNanos: number;
  readonly dispatchClaimedAt: string;
  readonly requestVariant: BudgetRequestVariant;
  readonly retryOfRequestId: string | null;
  readonly dispatch: PaidDispatch | null;
  readonly providerResponseId: string | null;
  readonly receiptOutcome: DispatchReceipt["outcome"] | null;
  readonly pricingRateSource: PricingEvidence["rate_source"];
  readonly pricingTokenSource: PricingEvidence["token_source"];
  readonly promptTemplateVersion: string;
  readonly boundVersion: string;
  readonly reservationResponseJson: string;
  readonly settlementHash: string | null;
  readonly settlementRequestJson: string | null;
  readonly settlementResponseJson: string | null;
}

export interface NewBudgetReservation {
  readonly runId: string;
  readonly requestId: string;
  readonly decisionId: string;
  readonly requestHash: string;
  readonly requestJson: string;
  readonly model: string;
  readonly priceTableVersion: string;
  readonly inputTokensUpperBound: number;
  readonly maxOutputTokens: number;
  readonly reservedUsdNanos: number;
  readonly reservedTokens: number;
  readonly inputPriceNanos: number;
  readonly outputPriceNanos: number;
  readonly cacheReadPriceNanos: number;
  readonly cacheWritePriceNanos: number;
  readonly requestVariant: BudgetRequestVariant;
  readonly retryOfRequestId: string | null;
  readonly dispatch?: PaidDispatch | null;
  readonly promptTemplateVersion: string;
  readonly boundVersion: string;
  readonly createdAt: string;
  readonly authority?: {
    readonly playerId: string;
    readonly lockEpoch: number;
    readonly actorId: string;
    readonly timelineId: string;
    readonly nowMs: () => number;
  };
}

export type ReserveBudgetResult =
  | { readonly kind: "created"; readonly status: BudgetStatus }
  | { readonly kind: "replayed"; readonly record: BudgetReservationRecord }
  | { readonly kind: "conflict" }
  | {
      readonly kind: "unavailable";
      readonly reason:
        | "pending"
        | "pending_reconciliation"
        | "insufficient_balance"
        | "exhausted"
        | "rate_cap"
        | "decision_allowance"
        | "transport_retry"
        | "bound_disabled"
        | "run_locked"
        | "decision_not_found"
        | "decision_expired";
      readonly status: BudgetStatus;
      readonly blockedBy: readonly BudgetDimension[];
      readonly retryAfterMs?: number;
    };

export interface BudgetActualUsage {
  readonly usdNanos: number | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cacheReadInputTokens: number | null;
  readonly cacheWriteInputTokens: number | null;
  readonly receipt: DispatchReceipt | null;
  readonly settlementRequestJson: string;
}

export type SettleBudgetResult =
  | { readonly kind: "settled"; readonly status: BudgetStatus }
  | { readonly kind: "replayed"; readonly record: BudgetReservationRecord }
  | { readonly kind: "missing" }
  | { readonly kind: "conflict" };

export type ResumeBudgetResult =
  | { readonly kind: "resumed"; readonly status: BudgetStatus }
  | {
      readonly kind: "unavailable";
      readonly reason: "pending" | "exhausted";
      readonly status: BudgetStatus;
      readonly blockedBy: readonly BudgetDimension[];
    };

export interface CommitStateOptions {
  readonly decisionId?: string;
  readonly expiredDecisionIds?: readonly string[];
  readonly semanticRepair?: {
    readonly causeId: string;
    readonly semanticAttempt: number;
    readonly repair: SemanticRepairInstruction;
  };
  readonly proposal?: {
    readonly proposalId: string;
    readonly proposalHash: string;
    readonly result: CommitResult;
  };
  readonly decisionOutcome?: {
    readonly kind: string;
    readonly value: unknown;
  };
  readonly writerEvidence?: WriterEvidence | undefined;
}

const EMPTY_USAGE: UsageReport = {
  schema_version: "cog.v1",
  calls: 0,
  input_tokens: 0,
  output_tokens: 0,
};

function usageTokenTotal(usage: UsageReport): number {
  return usage.input_tokens + usage.output_tokens +
    (usage.cache_read_input_tokens ?? 0) + (usage.cache_write_input_tokens ?? 0);
}

function decisionRecordForRun(
  record: DramaticDecisionRecord,
  runId: string,
): DramaticDecisionRecord {
  return {
    ...structuredClone(record),
    result: {
      ...structuredClone(record.result),
      run_id: runId,
      events: record.result.events.map((event) => ({ ...event, run_id: runId })),
    },
  } as DramaticDecisionRecord;
}

function monotonicUsage(previous: UsageReport, reported: UsageReport): UsageReport {
  return {
    schema_version: "cog.v1",
    calls: Math.max(previous.calls, reported.calls),
    input_tokens: Math.max(previous.input_tokens, reported.input_tokens),
    output_tokens: Math.max(previous.output_tokens, reported.output_tokens),
    cache_read_input_tokens: Math.max(
      previous.cache_read_input_tokens ?? 0,
      reported.cache_read_input_tokens ?? 0,
    ),
    cache_write_input_tokens: Math.max(
      previous.cache_write_input_tokens ?? 0,
      reported.cache_write_input_tokens ?? 0,
    ),
  };
}

function usageIncrement(previous: UsageReport, current: UsageReport): UsageReport {
  return {
    schema_version: "cog.v1",
    calls: Math.max(0, current.calls - previous.calls),
    input_tokens: Math.max(0, current.input_tokens - previous.input_tokens),
    output_tokens: Math.max(0, current.output_tokens - previous.output_tokens),
    cache_read_input_tokens: Math.max(
      0,
      (current.cache_read_input_tokens ?? 0) - (previous.cache_read_input_tokens ?? 0),
    ),
    cache_write_input_tokens: Math.max(
      0,
      (current.cache_write_input_tokens ?? 0) - (previous.cache_write_input_tokens ?? 0),
    ),
  };
}

function summedUsage(left: UsageReport, right: UsageReport): UsageReport {
  const summed = {
    schema_version: "cog.v1" as const,
    calls: left.calls + right.calls,
    input_tokens: left.input_tokens + right.input_tokens,
    output_tokens: left.output_tokens + right.output_tokens,
    cache_read_input_tokens:
      (left.cache_read_input_tokens ?? 0) + (right.cache_read_input_tokens ?? 0),
    cache_write_input_tokens:
      (left.cache_write_input_tokens ?? 0) + (right.cache_write_input_tokens ?? 0),
  };
  const values = [
    summed.calls,
    summed.input_tokens,
    summed.output_tokens,
    summed.cache_read_input_tokens,
    summed.cache_write_input_tokens,
  ];
  if (!values.every((value) => Number.isSafeInteger(value) && value >= 0)) {
    throw new RangeError("Reconciled usage exceeds the safe integer range.");
  }
  return summed;
}

interface LegacyWriterVersions {
  readonly writer_commit: string;
  readonly engine_version: string;
  readonly prompt_template_version: string;
  readonly log_template_version: string;
}

/**
 * Authoritative legacy writer evidence. The serialized constants come from
 * tests/fixtures/legacy/87c5eda-snapshot-a.json and
 * tests/fixtures/legacy/42d04b5-snapshot-a.json. rs_m6.2 is the same writer
 * version set at commit 3927395, immediately before its ruleset changed.
 */
const LEGACY_WRITER_VERSIONS: Readonly<Record<string, LegacyWriterVersions>> = Object.freeze({
  "rs_core.1": Object.freeze({
    writer_commit: "87c5eda",
    engine_version: "0.1.0",
    prompt_template_version: "pt_char_action.1",
    log_template_version: "lt_zh_tw.1",
  }),
  "rs_m6.1": Object.freeze({
    writer_commit: "42d04b5",
    engine_version: "0.1.0",
    prompt_template_version: "pt_char_action.1",
    log_template_version: "lt_zh_tw.1",
  }),
  "rs_m6.2": Object.freeze({
    writer_commit: "3927395",
    engine_version: "0.1.0",
    prompt_template_version: "pt_char_action.1",
    log_template_version: "lt_zh_tw.1",
  }),
});

function profileVersionsFor(
  profiles: readonly { readonly character_id: string; readonly profile_version: number }[],
): Readonly<Record<string, number>> | null {
  const versions: Record<string, number> = {};
  for (const profile of profiles) {
    if (typeof profile.character_id !== "string" ||
        !Number.isInteger(profile.profile_version) ||
        profile.profile_version < 1 ||
        Object.hasOwn(versions, profile.character_id)) {
      return null;
    }
    versions[profile.character_id] = profile.profile_version;
  }
  return versions;
}

function legacyVersionsFromState(
  state: EngineState,
  recoveredRulesetVersion?: string,
): RunVersions {
  const rawRuleset = (state.runtime as { readonly rulesetVersion?: unknown }).rulesetVersion;
  // If neither the private state nor a matching save identifies the writer,
  // the only remaining known unmarked shape is commit 3927395's rs_m6.2 row.
  const rulesetVersion = rawRuleset === undefined
    ? recoveredRulesetVersion ?? "rs_m6.2"
    : typeof rawRuleset === "string" && rawRuleset.length > 0
      ? rawRuleset
      : null;
  const writer = rulesetVersion === null ? undefined : LEGACY_WRITER_VERSIONS[rulesetVersion];
  const contentVersion = typeof state.worldConfig.content_version === "string"
    ? state.worldConfig.content_version
    : null;
  const rawSceneVersion = (state.worldConfig as { readonly scene_template_version?: unknown })
    .scene_template_version;
  const sceneTemplateVersion = rawSceneVersion === undefined
    ? contentVersion
    : typeof rawSceneVersion === "string"
      ? rawSceneVersion
      : null;
  return {
    engine_version: writer?.engine_version ?? null,
    ruleset_version: rulesetVersion,
    content_version: contentVersion,
    scene_template_version: sceneTemplateVersion,
    profile_versions: profileVersionsFor(state.profiles),
    prompt_template_version: writer?.prompt_template_version ?? null,
    log_template_version: writer?.log_template_version ?? null,
  };
}

function rulesetFromStoredSnapshots(
  database: Database.Database,
  runId: string,
  seed: string,
  state: EngineState,
): string | undefined {
  const rows = database.prepare(
    "SELECT snapshot_json FROM saves WHERE run_id = ? ORDER BY created_at DESC, save_id DESC",
  ).all(runId) as Array<{ snapshot_json: string }>;
  const candidates: Array<{ ruleset: string; exactState: boolean }> = [];
  for (const row of rows) {
    let snapshot: SaveSnapshot;
    try {
      snapshot = JSON.parse(row.snapshot_json) as SaveSnapshot;
    } catch {
      continue;
    }
    const ruleset = snapshot.versions?.ruleset_version;
    if (snapshot.run_id !== runId || snapshot.seed !== seed ||
        typeof ruleset !== "string" || LEGACY_WRITER_VERSIONS[ruleset] === undefined) {
      continue;
    }
    candidates.push({
      ruleset,
      exactState: snapshot.state?.state_hash === state.world.state_hash,
    });
  }
  const exact = [...new Set(candidates.filter((candidate) => candidate.exactState)
    .map((candidate) => candidate.ruleset))];
  if (exact.length === 1) return exact[0];
  const pinned = [...new Set(candidates.map((candidate) => candidate.ruleset))];
  return pinned.length === 1 ? pinned[0] : undefined;
}

function parsedVersions(value: string | null | undefined, state: EngineState): RunVersions {
  return value === undefined || value === null || value === ""
    ? legacyVersionsFromState(state)
    : JSON.parse(value) as RunVersions;
}

function parsedInitialStarts(value: string | null | undefined): readonly ResolvedStart[] | undefined {
  return value === undefined || value === null || value === ""
    ? undefined
    : JSON.parse(value) as ResolvedStart[];
}

function parsedWriterEvidence(value: string | null | undefined): WriterEvidence | undefined {
  return value === undefined || value === null || value === ""
    ? undefined
    : JSON.parse(value) as WriterEvidence;
}

function writerEvidenceTraces(evidence: WriterEvidence): readonly ReplayTrace[] {
  return evidence.kind === "resumed"
    ? evidence.replaySegments
    : [evidence.replayTrace, ...evidence.replaySegments];
}

interface AppendedDecisionRecords {
  readonly segmentIndex: number;
  readonly records: readonly DramaticDecisionRecord[];
}

function sameReplaySegment(
  previous: ReplayTrace,
  next: ReplayTrace,
): boolean {
  const previousFirstCheck = previous.checks[0];
  const nextFirstCheck = next.checks[0];
  return previous.origin_run_id === next.origin_run_id &&
    previous.initial_state_hash === next.initial_state_hash &&
    previousFirstCheck.state_version === nextFirstCheck.state_version &&
    previousFirstCheck.state_hash === nextFirstCheck.state_hash;
}

function appendedDecisionRecords(
  previousEvidence: WriterEvidence,
  nextEvidence: WriterEvidence,
): AppendedDecisionRecords | undefined {
  if (previousEvidence.kind !== nextEvidence.kind) return undefined;
  const previousTraces = writerEvidenceTraces(previousEvidence);
  const nextTraces = writerEvidenceTraces(nextEvidence);
  if (previousTraces.length === 0 || previousTraces.length !== nextTraces.length) {
    return undefined;
  }

  const lastSegmentIndex = previousTraces.length - 1;
  for (let segmentIndex = 0; segmentIndex < previousTraces.length; segmentIndex += 1) {
    const previousTrace = previousTraces[segmentIndex];
    const nextTrace = nextTraces[segmentIndex];
    if (previousTrace === undefined || nextTrace === undefined ||
        !sameReplaySegment(previousTrace, nextTrace)) {
      return undefined;
    }
    const previousRecords = previousTrace.decision_records ?? [];
    const nextRecords = nextTrace.decision_records ?? [];
    if (segmentIndex === lastSegmentIndex
      ? nextRecords.length < previousRecords.length
      : nextRecords.length !== previousRecords.length) {
      return undefined;
    }
    const previousLast = previousRecords.at(-1);
    if (previousLast !== undefined &&
        JSON.stringify(previousLast) !== JSON.stringify(nextRecords[previousRecords.length - 1])) {
      return undefined;
    }
  }

  const previousLastRecords = previousTraces[lastSegmentIndex]?.decision_records ?? [];
  const nextLastRecords = nextTraces[lastSegmentIndex]?.decision_records ?? [];
  return {
    segmentIndex: lastSegmentIndex,
    records: nextLastRecords.slice(previousLastRecords.length),
  };
}

function parseRun(row: RunRow): StoredRun {
  const parsedState = JSON.parse(row.state_json) as EngineState;
  const versions = parsedVersions(row.versions_json, parsedState);
  const hydratedRuleset = typeof versions.ruleset_version === "string" &&
      isRulesetVersion(versions.ruleset_version)
    ? versions.ruleset_version
    : "rs_m6.2";
  // A persisted state without a private ruleset marker predates rs_m6.3.
  const state = parsedState.runtime.rulesetVersion === undefined
    ? {
        ...parsedState,
        runtime: {
          ...parsedState.runtime,
          rulesetVersion: hydratedRuleset,
        },
      }
    : parsedState;
  return {
    runId: row.run_id,
    playerId: row.player_id,
    seed: row.seed,
    lockEpoch: row.lock_epoch,
    state,
    usage: JSON.parse(row.usage_json) as UsageReport,
    createdAt: row.created_at,
    timelineId: row.timeline_id,
    timelineGeneration: row.timeline_generation,
    schedulerMode: row.scheduler_mode ?? "paid",
    versions,
    initialStarts: parsedInitialStarts(row.initial_starts_json),
    writerEvidence: parsedWriterEvidence(row.writer_evidence_json),
    writerStarted: row.writer_started === 1 || row.writer_evidence_json !== null,
    decisionOrderHighWater: row.decision_order_high_water,
    paidDispatchState: row.paid_dispatch_state ?? "legacy",
    paidDispatchCutoverUsage: row.paid_dispatch_cutover_usage_json === null
      ? undefined
      : JSON.parse(row.paid_dispatch_cutover_usage_json) as UsageReport,
    paidDispatchCutoverDecisionOrder: row.paid_dispatch_cutover_decision_order ?? undefined,
    paidDispatchUpgradedAt: row.paid_dispatch_upgraded_at ?? undefined,
  };
}

function parseDecision(row: DecisionRow): StoredDecision {
  const context = JSON.parse(row.context_json) as DecisionContext;
  return {
    decisionId: row.decision_id,
    runId: row.run_id,
    actorId: row.actor_id,
    issuedTick: row.issued_tick,
    expiresAtMs: row.expires_at_ms,
    maxModelCalls: row.max_model_calls,
    attemptsUsed: row.attempts_used,
    contextDigest: row.context_digest,
    readSet: JSON.parse(row.read_set_json) as Readonly<Record<string, number>>,
    context,
    status: row.status,
    reason: row.reason ?? context.trigger.reason,
    sourceEventId: row.source_event_id ?? context.trigger.source_event_id,
    order: row.decision_order ?? context.turn_id,
    outcome: row.outcome,
    outcomeJson: row.outcome_json === null ? null : JSON.parse(row.outcome_json) as unknown,
    timelineId: row.timeline_id,
    sourceEvent: row.source_event_json === null
      ? null
      : JSON.parse(row.source_event_json) as EngineState["events"][number],
  };
}

function parseBudgetRequest(row: BudgetRequestRow): BudgetReservationRecord {
  return {
    runId: row.run_id,
    requestId: row.request_id,
    decisionId: row.decision_id,
    requestHash: row.request_hash,
    requestJson: row.request_json,
    model: row.model,
    priceTableVersion: row.price_table_version,
    inputTokensUpperBound: row.input_tokens_upper_bound,
    maxOutputTokens: row.max_output_tokens,
    reservedUsdNanos: row.reserved_usd_nanos,
    state: row.state,
    actualUsdNanos: row.actual_usd_nanos,
    actualInputTokens: row.actual_input_tokens,
    actualOutputTokens: row.actual_output_tokens,
    actualCacheReadInputTokens: row.actual_cache_read_input_tokens,
    actualCacheWriteInputTokens: row.actual_cache_write_input_tokens,
    inputPriceNanos: row.input_price_nanos,
    outputPriceNanos: row.output_price_nanos,
    cacheReadPriceNanos: row.cache_read_price_nanos,
    cacheWritePriceNanos: row.cache_write_price_nanos,
    dispatchClaimedAt: row.dispatch_claimed_at,
    requestVariant: row.request_variant,
    retryOfRequestId: row.retry_of_request_id,
    dispatch: row.dispatch_json === null ? null : JSON.parse(row.dispatch_json) as PaidDispatch,
    providerResponseId: row.provider_response_id,
    receiptOutcome: row.receipt_outcome,
    pricingRateSource: row.pricing_rate_source,
    pricingTokenSource: row.pricing_token_source,
    promptTemplateVersion: row.prompt_template_version,
    boundVersion: row.bound_version,
    reservationResponseJson: row.reservation_response_json,
    settlementHash: row.settlement_hash,
    settlementRequestJson: row.settlement_request_json,
    settlementResponseJson: row.settlement_response_json,
  };
}

type EventWithChainHash = {
  readonly event: EngineState["events"][number];
  readonly chainHash: string;
};

function eventsWithChainHashesFrom(
  events: EngineState["events"],
  initialChainHash: string,
): EventWithChainHash[] {
  let chainHash = initialChainHash;
  return events.map((event) => {
    chainHash = nextEventChainHash(chainHash, event as unknown as CanonicalJsonValue);
    return { event, chainHash };
  });
}

export function eventsWithChainHashes(events: EngineState["events"]): EventWithChainHash[] {
  return eventsWithChainHashesFrom(events, EMPTY_EVENT_CHAIN_HASH);
}

function timelineId(runId: string, generation: number): string {
  return "timeline:" + runId + ":" + generation;
}

export class GameDatabase {
  readonly raw: Database.Database;
  readonly #defaultBudgetLimits: BudgetLimits;
  readonly #forceFullEventChainHash: boolean;
  readonly #legacyUsageCostNanos: (usage: UsageReport) => number;
  readonly #legacyRatesForModel: (
    model: string,
    priceTableVersion: string,
    inputTokensUpperBound: number,
    writerVersion: string,
  ) => BudgetRates | undefined;

  constructor(
    path: string,
    defaultBudgetLimits: BudgetLimits = {
      maxCalls: 600,
      maxUsdNanos: 500_000_000,
      maxTokens: 2_000_000,
    },
    legacyUsageCostNanos: (usage: UsageReport) => number = () => 0,
    legacyRatesForModel: (
      model: string,
      priceTableVersion: string,
      inputTokensUpperBound: number,
      writerVersion: string,
    ) => BudgetRates | undefined = () => undefined,
    migrationHooks: DatabaseMigrationHooks = {},
  ) {
    this.#defaultBudgetLimits = defaultBudgetLimits;
    this.#forceFullEventChainHash = migrationHooks.forceFullEventChainHash ?? false;
    this.#legacyUsageCostNanos = legacyUsageCostNanos;
    this.#legacyRatesForModel = legacyRatesForModel;
    this.raw = new Database(path);
    this.raw.pragma("journal_mode = WAL");
    this.raw.pragma("foreign_keys = ON");
    this.raw.pragma("busy_timeout = 5000");
    this.raw.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        session_token TEXT PRIMARY KEY,
        player_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS runs (
        run_id TEXT PRIMARY KEY,
        player_id TEXT NOT NULL,
        seed TEXT NOT NULL,
        lock_epoch INTEGER NOT NULL DEFAULT 0,
        event_count INTEGER NOT NULL DEFAULT 0,
        state_json TEXT NOT NULL,
        usage_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        timeline_id TEXT NOT NULL,
        timeline_generation INTEGER NOT NULL DEFAULT 0,
        scheduler_mode TEXT NOT NULL DEFAULT 'paid' CHECK (scheduler_mode IN ('paid', 'mock')),
        versions_json TEXT NOT NULL DEFAULT '',
        legacy_ruleset_recovery_migrated INTEGER NOT NULL DEFAULT 1,
        initial_starts_json TEXT,
        writer_evidence_json TEXT,
        writer_started INTEGER NOT NULL DEFAULT 0,
        decision_order_high_water INTEGER NOT NULL DEFAULT 0,
        paid_dispatch_state TEXT NOT NULL DEFAULT 'legacy',
        paid_dispatch_cutover_usage_json TEXT,
        paid_dispatch_cutover_decision_order INTEGER,
        paid_dispatch_upgraded_at TEXT
      );
      CREATE TABLE IF NOT EXISTS events (
        run_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        event_json TEXT NOT NULL,
        chain_hash TEXT NOT NULL,
        PRIMARY KEY (run_id, seq),
        FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS memories (
        run_id TEXT NOT NULL,
        memory_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        memory_json TEXT NOT NULL,
        PRIMARY KEY (run_id, memory_id),
        FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS decisions (
        decision_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        issued_tick INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        max_model_calls INTEGER NOT NULL,
        attempts_used INTEGER NOT NULL DEFAULT 0,
        context_digest TEXT NOT NULL,
        read_set_json TEXT NOT NULL,
        context_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'expired')),
        reason TEXT,
        source_event_id TEXT,
        decision_order INTEGER,
        outcome TEXT,
        outcome_json TEXT,
        timeline_id TEXT NOT NULL,
        source_event_json TEXT,
        FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS decisions_open_actor
        ON decisions(run_id, actor_id, status);
      CREATE UNIQUE INDEX IF NOT EXISTS decisions_one_open_actor
        ON decisions(run_id, actor_id) WHERE status = 'open';
      CREATE TABLE IF NOT EXISTS proposals (
        proposal_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        proposal_hash TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (run_id, proposal_id),
        FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS saves (
        save_id TEXT PRIMARY KEY,
        player_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        snapshot_json TEXT NOT NULL,
        engine_state_json TEXT,
        resume_evidence_json TEXT,
        versions_json TEXT,
        initial_starts_json TEXT,
        writer_evidence_json TEXT,
        timeline_id TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS decision_records (
        run_id TEXT NOT NULL,
        segment_index INTEGER NOT NULL,
        decision_id TEXT NOT NULL,
        record_json TEXT NOT NULL,
        PRIMARY KEY (run_id, segment_index, decision_id),
        FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS event_origins (
        run_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        source_timeline_id TEXT NOT NULL,
        source_event_chain_hash TEXT NOT NULL,
        PRIMARY KEY (run_id, event_id, source_event_chain_hash),
        FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS event_origin_occurrences (
        run_id TEXT NOT NULL,
        occurrence_timeline_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        source_timeline_id TEXT NOT NULL,
        source_event_chain_hash TEXT NOT NULL,
        PRIMARY KEY (run_id, occurrence_timeline_id, event_id, source_event_chain_hash),
        FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS run_budgets (
        run_id TEXT PRIMARY KEY,
        max_calls INTEGER NOT NULL,
        max_usd_nanos INTEGER NOT NULL,
        max_tokens INTEGER NOT NULL,
        baseline_calls INTEGER NOT NULL DEFAULT 0,
        baseline_usd_nanos INTEGER NOT NULL DEFAULT 0,
        baseline_input_tokens INTEGER NOT NULL DEFAULT 0,
        baseline_output_tokens INTEGER NOT NULL DEFAULT 0,
        baseline_cache_read_input_tokens INTEGER NOT NULL DEFAULT 0,
        baseline_cache_write_input_tokens INTEGER NOT NULL DEFAULT 0,
        usage_baseline_migrated INTEGER NOT NULL DEFAULT 0,
        usage_baseline_fields_repaired INTEGER NOT NULL DEFAULT 1,
        usage_baseline_fields_repaired_v2 INTEGER NOT NULL DEFAULT 1,
        legacy_reconciliation_migrated_v3 INTEGER NOT NULL DEFAULT 1,
        hard_stopped INTEGER NOT NULL DEFAULT 0,
        awaiting_resume INTEGER NOT NULL DEFAULT 0,
        latched_exhausted_limits_json TEXT NOT NULL DEFAULT '[]',
        legacy_overlap_unresolved INTEGER NOT NULL DEFAULT 0,
        legacy_coverage_json TEXT NOT NULL DEFAULT '{"schema_version":"cog.v1","calls":0,"input_tokens":0,"output_tokens":0}',
        dispatch_bound_disabled INTEGER NOT NULL DEFAULT 0,
        dispatch_bound_disabled_reason TEXT,
        dispatch_bound_disabled_at TEXT,
        FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS budget_requests (
        run_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        decision_id TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        request_json TEXT NOT NULL,
        model TEXT NOT NULL,
        price_table_version TEXT NOT NULL,
        input_tokens_upper_bound INTEGER NOT NULL,
        max_output_tokens INTEGER NOT NULL,
        reserved_usd_nanos INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('reserved', 'usage_unknown', 'settled')),
        actual_usd_nanos INTEGER,
        actual_input_tokens INTEGER,
        actual_output_tokens INTEGER,
        actual_cache_read_input_tokens INTEGER,
        actual_cache_write_input_tokens INTEGER,
        input_price_nanos INTEGER NOT NULL,
        output_price_nanos INTEGER NOT NULL,
        cache_read_price_nanos INTEGER NOT NULL,
        cache_write_price_nanos INTEGER NOT NULL,
        dispatch_claimed_at TEXT NOT NULL,
        request_variant TEXT NOT NULL DEFAULT 'initial'
          CHECK (request_variant IN ('initial', 'truncation_retry', 'provider_retry')),
        retry_of_request_id TEXT,
        dispatch_json TEXT,
        cause_id TEXT,
        semantic_attempt INTEGER,
        transport_order INTEGER,
        body_digest TEXT,
        provider_response_id TEXT,
        receipt_outcome TEXT,
        pricing_rate_source TEXT NOT NULL DEFAULT 'pinned',
        pricing_token_source TEXT NOT NULL DEFAULT 'estimated',
        writer_version TEXT NOT NULL DEFAULT 'cogv1-d',
        prompt_template_version TEXT NOT NULL DEFAULT '',
        bound_version TEXT NOT NULL DEFAULT '',
        reservation_response_json TEXT NOT NULL,
        settlement_hash TEXT,
        settlement_request_json TEXT,
        settlement_response_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (run_id, request_id),
        FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE,
        FOREIGN KEY (decision_id) REFERENCES decisions(decision_id)
      );
      CREATE INDEX IF NOT EXISTS budget_requests_run_created
        ON budget_requests(run_id, created_at);
      CREATE TABLE IF NOT EXISTS budget_reconciliations (
        run_id TEXT NOT NULL,
        reconciliation_order INTEGER NOT NULL,
        legacy_usage_json TEXT NOT NULL,
        ledger_usage_json TEXT NOT NULL,
        chosen_usage_json TEXT NOT NULL,
        legacy_usd_nanos INTEGER NOT NULL,
        ledger_usd_nanos INTEGER NOT NULL,
        chosen_usd_nanos INTEGER NOT NULL,
        confirmed_at TEXT NOT NULL,
        PRIMARY KEY (run_id, reconciliation_order),
        FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS semantic_repairs (
        run_id TEXT NOT NULL,
        cause_id TEXT NOT NULL,
        semantic_attempt INTEGER NOT NULL,
        repair_json TEXT NOT NULL,
        PRIMARY KEY (run_id, cause_id, semantic_attempt),
        FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE
      );
    `);
    this.migrateEventOrigins();
    this.ensureColumn("decisions", "reason", "TEXT");
    this.ensureColumn("decisions", "source_event_id", "TEXT");
    this.ensureColumn("decisions", "decision_order", "INTEGER");
    this.ensureColumn("decisions", "outcome", "TEXT");
    this.ensureColumn("decisions", "outcome_json", "TEXT");
    this.ensureColumn("decisions", "timeline_id", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("decisions", "source_event_json", "TEXT");
    this.ensureColumn("saves", "engine_state_json", "TEXT");
    this.ensureColumn("saves", "resume_evidence_json", "TEXT");
    this.ensureColumn("saves", "versions_json", "TEXT");
    this.ensureColumn("saves", "initial_starts_json", "TEXT");
    this.ensureColumn("saves", "writer_evidence_json", "TEXT");
    this.ensureColumn("saves", "timeline_id", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("runs", "timeline_id", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("runs", "timeline_generation", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("runs", "scheduler_mode", "TEXT NOT NULL DEFAULT 'paid'");
    this.ensureColumn("runs", "versions_json", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn(
      "runs",
      "legacy_ruleset_recovery_migrated",
      "INTEGER NOT NULL DEFAULT 0",
    );
    this.ensureColumn("runs", "initial_starts_json", "TEXT");
    this.ensureColumn("runs", "writer_evidence_json", "TEXT");
    this.ensureColumn("runs", "writer_started", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("runs", "decision_order_high_water", "INTEGER NOT NULL DEFAULT 0");
    const eventCountAdded = this.ensureColumn("runs", "event_count", "INTEGER NOT NULL DEFAULT 0");
    if (eventCountAdded) {
      this.raw.prepare(`
        UPDATE runs SET event_count = (
          SELECT COUNT(*) FROM events WHERE events.run_id = runs.run_id
        )
      `).run();
    }
    this.raw.exec(`
      CREATE TRIGGER IF NOT EXISTS events_increment_run_count
      AFTER INSERT ON events
      BEGIN
        UPDATE runs SET event_count = event_count + 1 WHERE run_id = NEW.run_id;
      END;
      CREATE TRIGGER IF NOT EXISTS events_decrement_run_count
      AFTER DELETE ON events
      BEGIN
        UPDATE runs SET event_count = event_count - 1 WHERE run_id = OLD.run_id;
      END;
    `);
    this.ensureColumn("runs", "paid_dispatch_state", "TEXT NOT NULL DEFAULT 'legacy'");
    this.ensureColumn("runs", "paid_dispatch_cutover_usage_json", "TEXT");
    this.ensureColumn("runs", "paid_dispatch_cutover_decision_order", "INTEGER");
    this.ensureColumn("runs", "paid_dispatch_upgraded_at", "TEXT");
    this.raw.prepare(
      "UPDATE runs SET writer_started = 1 WHERE writer_evidence_json IS NOT NULL",
    ).run();
    this.raw.prepare("UPDATE runs SET scheduler_mode = 'paid' WHERE scheduler_mode IS NULL").run();
    const maxTokensAdded = this.ensureColumn(
      "run_budgets",
      "max_tokens",
      "INTEGER NOT NULL DEFAULT 2000000",
    );
    this.ensureColumn("run_budgets", "baseline_calls", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("run_budgets", "baseline_usd_nanos", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("run_budgets", "baseline_input_tokens", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("run_budgets", "baseline_output_tokens", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("run_budgets", "baseline_cache_read_input_tokens", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("run_budgets", "baseline_cache_write_input_tokens", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("run_budgets", "usage_baseline_migrated", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn(
      "run_budgets",
      "usage_baseline_fields_repaired",
      "INTEGER NOT NULL DEFAULT 0",
    );
    this.ensureColumn(
      "run_budgets",
      "usage_baseline_fields_repaired_v2",
      "INTEGER NOT NULL DEFAULT 0",
    );
    this.ensureColumn(
      "run_budgets",
      "legacy_reconciliation_migrated_v3",
      "INTEGER NOT NULL DEFAULT 0",
    );
    this.ensureColumn("run_budgets", "hard_stopped", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("run_budgets", "awaiting_resume", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn(
      "run_budgets",
      "latched_exhausted_limits_json",
      "TEXT NOT NULL DEFAULT '[]'",
    );
    this.ensureColumn(
      "run_budgets",
      "legacy_overlap_unresolved",
      "INTEGER NOT NULL DEFAULT 0",
    );
    this.ensureColumn(
      "run_budgets",
      "legacy_coverage_json",
      "TEXT NOT NULL DEFAULT '" + JSON.stringify(EMPTY_USAGE) + "'",
    );
    this.ensureColumn("run_budgets", "dispatch_bound_disabled", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("run_budgets", "dispatch_bound_disabled_reason", "TEXT");
    this.ensureColumn("run_budgets", "dispatch_bound_disabled_at", "TEXT");
    // fix2 briefly persisted a server-global breaker. It was unsafe because a
    // settlement from one player could disable paid dispatch for every run.
    this.raw.exec("DROP TABLE IF EXISTS disabled_dispatch_bounds");
    this.ensureColumn("budget_requests", "actual_input_tokens", "INTEGER");
    this.ensureColumn("budget_requests", "actual_output_tokens", "INTEGER");
    this.ensureColumn("budget_requests", "actual_cache_read_input_tokens", "INTEGER");
    this.ensureColumn("budget_requests", "actual_cache_write_input_tokens", "INTEGER");
    const ratesWereAdded = [
      this.ensureColumn("budget_requests", "input_price_nanos", "INTEGER NOT NULL DEFAULT 0"),
      this.ensureColumn("budget_requests", "output_price_nanos", "INTEGER NOT NULL DEFAULT 0"),
      this.ensureColumn("budget_requests", "cache_read_price_nanos", "INTEGER NOT NULL DEFAULT 0"),
      this.ensureColumn("budget_requests", "cache_write_price_nanos", "INTEGER NOT NULL DEFAULT 0"),
    ].some(Boolean);
    this.ensureColumn("budget_requests", "dispatch_claimed_at", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn(
      "budget_requests",
      "request_variant",
      "TEXT NOT NULL DEFAULT 'initial'",
    );
    this.ensureColumn("budget_requests", "retry_of_request_id", "TEXT");
    this.ensureColumn("budget_requests", "dispatch_json", "TEXT");
    this.ensureColumn("budget_requests", "cause_id", "TEXT");
    this.ensureColumn("budget_requests", "semantic_attempt", "INTEGER");
    this.ensureColumn("budget_requests", "transport_order", "INTEGER");
    this.ensureColumn("budget_requests", "body_digest", "TEXT");
    this.ensureColumn("budget_requests", "provider_response_id", "TEXT");
    this.ensureColumn("budget_requests", "receipt_outcome", "TEXT");
    this.ensureColumn(
      "budget_requests",
      "pricing_rate_source",
      "TEXT NOT NULL DEFAULT ''",
    );
    this.ensureColumn(
      "budget_requests",
      "pricing_token_source",
      "TEXT NOT NULL DEFAULT 'unknown'",
    );
    this.ensureColumn("budget_requests", "writer_version", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("budget_requests", "prompt_template_version", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("budget_requests", "bound_version", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("budget_requests", "settlement_request_json", "TEXT");
    if (maxTokensAdded) {
      this.raw.prepare("UPDATE run_budgets SET max_tokens = ?")
        .run(this.#defaultBudgetLimits.maxTokens);
    }
    this.migrateBudgetRequestVariants();
    this.raw.exec(
      "DROP INDEX IF EXISTS budget_requests_one_truncation_retry;" +
      "CREATE INDEX IF NOT EXISTS budget_requests_run_created " +
      "ON budget_requests(run_id, created_at);" +
      "CREATE UNIQUE INDEX IF NOT EXISTS budget_requests_one_child " +
      "ON budget_requests(run_id, retry_of_request_id) " +
      "WHERE retry_of_request_id IS NOT NULL;" +
      "CREATE UNIQUE INDEX IF NOT EXISTS budget_requests_dispatch_identity " +
      "ON budget_requests(run_id, cause_id, semantic_attempt, transport_order) " +
      "WHERE cause_id IS NOT NULL;",
    );
    this.backfillLegacyRates(ratesWereAdded);
    const existingRuns = this.raw.prepare("SELECT run_id, timeline_generation FROM runs").all() as Array<{
      run_id: string;
      timeline_generation: number;
    }>;
    const setTimeline = this.raw.prepare("UPDATE runs SET timeline_id = ? WHERE run_id = ? AND timeline_id = ''");
    for (const run of existingRuns) setTimeline.run(timelineId(run.run_id, run.timeline_generation), run.run_id);
    const legacyEvents = this.raw.prepare(
      "SELECT events.run_id, events.event_json, events.chain_hash, runs.timeline_id " +
      "FROM events JOIN runs ON runs.run_id = events.run_id ORDER BY events.run_id, events.seq",
    ).all() as Array<{
      run_id: string;
      event_json: string;
      chain_hash: string;
      timeline_id: string;
    }>;
    const rememberEventOrigin = this.raw.prepare(
      "INSERT OR IGNORE INTO event_origins(" +
      "run_id, event_id, source_timeline_id, source_event_chain_hash) VALUES (?, ?, ?, ?)",
    );
    for (const row of legacyEvents) {
      const event = JSON.parse(row.event_json) as EngineState["events"][number];
      rememberEventOrigin.run(row.run_id, event.event_id, row.timeline_id, row.chain_hash);
    }
    this.raw.exec(
      "INSERT OR IGNORE INTO event_origin_occurrences(" +
      "run_id, occurrence_timeline_id, event_id, source_timeline_id, source_event_chain_hash) " +
      "SELECT origins.run_id, origins.source_timeline_id, origins.event_id, " +
      "origins.source_timeline_id, origins.source_event_chain_hash FROM event_origins AS origins;" +
      "INSERT OR IGNORE INTO event_origin_occurrences(" +
      "run_id, occurrence_timeline_id, event_id, source_timeline_id, source_event_chain_hash) " +
      "SELECT origins.run_id, runs.timeline_id, origins.event_id, " +
      "origins.source_timeline_id, origins.source_event_chain_hash " +
      "FROM event_origins AS origins JOIN runs ON runs.run_id = origins.run_id;" +
      "UPDATE saves SET timeline_id = COALESCE((" +
      "SELECT runs.timeline_id FROM runs WHERE runs.run_id = saves.run_id" +
      "), '') WHERE timeline_id = '';",
    );
    const legacyRuns = this.raw.prepare(
      "SELECT run_id, seed, state_json, versions_json FROM runs " +
      "WHERE legacy_ruleset_recovery_migrated = 0",
    ).all() as Array<{
      run_id: string;
      seed: string;
      state_json: string;
      versions_json: string;
    }>;
    const setVersions = this.raw.prepare("UPDATE runs SET versions_json = ? WHERE run_id = ?");
    const markRulesetRecovered = this.raw.prepare(
      "UPDATE runs SET legacy_ruleset_recovery_migrated = 1 WHERE run_id = ?",
    );
    for (const run of legacyRuns) {
      migrationHooks.beforeParseRunStateForVersionRecovery?.(run.run_id);
      const state = JSON.parse(run.state_json) as EngineState;
      const rawRuleset = (state.runtime as { readonly rulesetVersion?: unknown }).rulesetVersion;
      const recovered = rawRuleset === undefined
        ? rulesetFromStoredSnapshots(this.raw, run.run_id, run.seed, state)
        : undefined;
      const storedRuleset = run.versions_json === ""
        ? undefined
        : (JSON.parse(run.versions_json) as Partial<RunVersions>).ruleset_version;
      if (run.versions_json === "" ||
          (recovered !== undefined && storedRuleset !== recovered)) {
        setVersions.run(
          JSON.stringify(legacyVersionsFromState(state, recovered)),
          run.run_id,
        );
      }
      markRulesetRecovered.run(run.run_id);
    }
    this.raw.prepare(`
      UPDATE decisions SET timeline_id = (
        SELECT timeline_id FROM runs WHERE runs.run_id = decisions.run_id
      ) WHERE timeline_id = ''
    `).run();
    const missingCauses = this.raw.prepare(`
      SELECT decision_id, run_id, source_event_id FROM decisions
      WHERE source_event_json IS NULL AND source_event_id IS NOT NULL
    `).all() as Array<{ decision_id: string; run_id: string; source_event_id: string }>;
    const eventsForRun = this.raw.prepare("SELECT event_json FROM events WHERE run_id = ? ORDER BY seq");
    const saveCause = this.raw.prepare("UPDATE decisions SET source_event_json = ? WHERE decision_id = ?");
    for (const decision of missingCauses) {
      const source = (eventsForRun.all(decision.run_id) as Array<{ event_json: string }>)
        .map((row) => JSON.parse(row.event_json) as EngineState["events"][number])
        .find((event) => event.event_id === decision.source_event_id);
      if (source !== undefined) saveCause.run(JSON.stringify(source), decision.decision_id);
    }
    this.raw.prepare(`
      INSERT OR IGNORE INTO run_budgets(run_id, max_calls, max_usd_nanos, max_tokens)
      SELECT run_id, ?, ?, ? FROM runs
    `).run(defaultBudgetLimits.maxCalls, defaultBudgetLimits.maxUsdNanos, defaultBudgetLimits.maxTokens);
    this.raw.prepare(`
      UPDATE budget_requests SET dispatch_claimed_at = created_at
      WHERE dispatch_claimed_at = ''
    `).run();
    this.migrateUsageBaselines();
    this.repairFlattenedUsageBaselines();
    this.migrateLegacyReconciliationV3();
  }

  private migrateEventOrigins(): void {
    const primaryKey = (this.raw.pragma("table_info(event_origins)") as Array<{
      name: string;
      pk: number;
    }>)
      .filter((column) => column.pk > 0)
      .sort((left, right) => left.pk - right.pk)
      .map((column) => column.name);
    if (primaryKey.includes("source_event_chain_hash")) return;

    this.raw.exec(
      "BEGIN IMMEDIATE;" +
      "ALTER TABLE event_origins RENAME TO event_origins_before_chain_identity;" +
      "CREATE TABLE event_origins (" +
      "run_id TEXT NOT NULL, event_id TEXT NOT NULL, source_timeline_id TEXT NOT NULL, " +
      "source_event_chain_hash TEXT NOT NULL, " +
      "PRIMARY KEY (run_id, event_id, source_event_chain_hash), " +
      "FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE);" +
      "INSERT INTO event_origins(run_id, event_id, source_timeline_id, source_event_chain_hash) " +
      "SELECT run_id, event_id, source_timeline_id, source_event_chain_hash " +
      "FROM event_origins_before_chain_identity;" +
      "DROP TABLE event_origins_before_chain_identity;" +
      "COMMIT;",
    );
  }

  private migrateBudgetRequestVariants(): void {
    const table = this.raw.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'budget_requests'",
    ).get() as { sql: string } | undefined;
    if (table?.sql.includes("'provider_retry'") === true) return;

    this.raw.exec(
      "DROP INDEX IF EXISTS budget_requests_run_created;" +
      "DROP INDEX IF EXISTS budget_requests_one_truncation_retry;" +
      "DROP INDEX IF EXISTS budget_requests_one_child;" +
      "DROP INDEX IF EXISTS budget_requests_dispatch_identity;" +
      "BEGIN IMMEDIATE;" +
      "ALTER TABLE budget_requests RENAME TO budget_requests_before_dispatch_v1;" +
      "CREATE TABLE budget_requests (" +
      "run_id TEXT NOT NULL, request_id TEXT NOT NULL, decision_id TEXT NOT NULL, " +
      "request_hash TEXT NOT NULL, request_json TEXT NOT NULL, model TEXT NOT NULL, " +
      "price_table_version TEXT NOT NULL, input_tokens_upper_bound INTEGER NOT NULL, " +
      "max_output_tokens INTEGER NOT NULL, reserved_usd_nanos INTEGER NOT NULL, " +
      "state TEXT NOT NULL CHECK (state IN ('reserved', 'usage_unknown', 'settled')), " +
      "actual_usd_nanos INTEGER, actual_input_tokens INTEGER, actual_output_tokens INTEGER, " +
      "actual_cache_read_input_tokens INTEGER, actual_cache_write_input_tokens INTEGER, " +
      "input_price_nanos INTEGER NOT NULL, output_price_nanos INTEGER NOT NULL, " +
      "cache_read_price_nanos INTEGER NOT NULL, cache_write_price_nanos INTEGER NOT NULL, " +
      "dispatch_claimed_at TEXT NOT NULL, request_variant TEXT NOT NULL DEFAULT 'initial' " +
      "CHECK (request_variant IN ('initial', 'truncation_retry', 'provider_retry')), " +
      "retry_of_request_id TEXT, dispatch_json TEXT, cause_id TEXT, semantic_attempt INTEGER, " +
      "transport_order INTEGER, body_digest TEXT, provider_response_id TEXT, receipt_outcome TEXT, " +
      "pricing_rate_source TEXT NOT NULL DEFAULT 'unverified', " +
      "pricing_token_source TEXT NOT NULL DEFAULT 'unknown', " +
      "writer_version TEXT NOT NULL DEFAULT '', " +
      "prompt_template_version TEXT NOT NULL DEFAULT '', " +
      "bound_version TEXT NOT NULL DEFAULT '', " +
      "reservation_response_json TEXT NOT NULL, settlement_hash TEXT, " +
      "settlement_request_json TEXT, settlement_response_json TEXT, " +
      "created_at TEXT NOT NULL, updated_at TEXT NOT NULL, " +
      "PRIMARY KEY (run_id, request_id), " +
      "FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE, " +
      "FOREIGN KEY (decision_id) REFERENCES decisions(decision_id));" +
      "INSERT INTO budget_requests(" +
      "run_id, request_id, decision_id, request_hash, request_json, model, price_table_version, " +
      "input_tokens_upper_bound, max_output_tokens, reserved_usd_nanos, state, actual_usd_nanos, " +
      "actual_input_tokens, actual_output_tokens, actual_cache_read_input_tokens, " +
      "actual_cache_write_input_tokens, input_price_nanos, output_price_nanos, " +
      "cache_read_price_nanos, cache_write_price_nanos, dispatch_claimed_at, request_variant, " +
      "retry_of_request_id, dispatch_json, cause_id, semantic_attempt, transport_order, body_digest, " +
      "provider_response_id, receipt_outcome, pricing_rate_source, pricing_token_source, " +
      "writer_version, prompt_template_version, bound_version, reservation_response_json, " +
      "settlement_hash, settlement_request_json, " +
      "settlement_response_json, created_at, updated_at) SELECT " +
      "run_id, request_id, decision_id, request_hash, request_json, model, price_table_version, " +
      "input_tokens_upper_bound, max_output_tokens, reserved_usd_nanos, state, actual_usd_nanos, " +
      "actual_input_tokens, actual_output_tokens, actual_cache_read_input_tokens, " +
      "actual_cache_write_input_tokens, input_price_nanos, output_price_nanos, " +
      "cache_read_price_nanos, cache_write_price_nanos, dispatch_claimed_at, request_variant, " +
      "retry_of_request_id, dispatch_json, cause_id, semantic_attempt, transport_order, body_digest, " +
      "provider_response_id, receipt_outcome, pricing_rate_source, pricing_token_source, " +
      "writer_version, prompt_template_version, bound_version, reservation_response_json, " +
      "settlement_hash, settlement_request_json, " +
      "settlement_response_json, created_at, updated_at FROM budget_requests_before_dispatch_v1;" +
      "DROP TABLE budget_requests_before_dispatch_v1;" +
      "COMMIT;",
    );
  }

  private backfillLegacyRates(ratesWereAdded: boolean): void {
    const rows = this.raw.prepare(
      "SELECT rowid AS request_rowid, model, price_table_version, input_tokens_upper_bound, state, " +
      "input_price_nanos, output_price_nanos, cache_read_price_nanos, cache_write_price_nanos, " +
      "actual_input_tokens, actual_output_tokens, actual_cache_read_input_tokens, " +
      "actual_cache_write_input_tokens, pricing_rate_source, writer_version FROM budget_requests",
    ).all() as Array<{
      request_rowid: number;
      model: string;
      price_table_version: string;
      input_tokens_upper_bound: number;
      state: BudgetRequestRow["state"];
      input_price_nanos: number;
      output_price_nanos: number;
      cache_read_price_nanos: number;
      cache_write_price_nanos: number;
      actual_input_tokens: number | null;
      actual_output_tokens: number | null;
      actual_cache_read_input_tokens: number | null;
      actual_cache_write_input_tokens: number | null;
      pricing_rate_source: string;
      writer_version: string;
    }>;
    const update = this.raw.prepare(
      "UPDATE budget_requests SET input_price_nanos = ?, output_price_nanos = ?, " +
      "cache_read_price_nanos = ?, cache_write_price_nanos = ?, " +
      "pricing_rate_source = ?, pricing_token_source = ? WHERE rowid = ?",
    );
    const transaction = this.raw.transaction(() => {
      for (const row of rows) {
        const hasFourStoredRates = !ratesWereAdded &&
          row.input_price_nanos > 0 &&
          row.output_price_nanos > 0 &&
          row.cache_read_price_nanos > 0 &&
          row.cache_write_price_nanos > 0;
        const hasWriterEvidence = row.writer_version === "cogv1-d" &&
          (row.pricing_rate_source === "pinned" ||
            row.pricing_rate_source === "historical_table");
        const historical = hasWriterEvidence
          ? undefined
          : this.#legacyRatesForModel(
              row.model,
              row.price_table_version,
              row.input_tokens_upper_bound,
              row.writer_version,
            );
        const rates = hasFourStoredRates && hasWriterEvidence
          ? {
              input: row.input_price_nanos,
              output: row.output_price_nanos,
              cacheRead: row.cache_read_price_nanos,
              cacheWrite: row.cache_write_price_nanos,
            }
          : historical ?? {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
            };
        const rateSource: PricingEvidence["rate_source"] =
          hasFourStoredRates && hasWriterEvidence
            ? row.pricing_rate_source as "pinned" | "historical_table"
            : historical === undefined
              ? "unverified"
              : "historical_table";
        const hasReportedTokens = row.actual_input_tokens !== null &&
          row.actual_output_tokens !== null &&
          row.actual_cache_read_input_tokens !== null &&
          row.actual_cache_write_input_tokens !== null;
        const tokenSource: PricingEvidence["token_source"] = hasReportedTokens
          ? "reported"
          : row.state === "reserved" ? "estimated" : "unknown";
        update.run(
          rates.input,
          rates.output,
          rates.cacheRead,
          rates.cacheWrite,
          rateSource,
          tokenSource,
          row.request_rowid,
        );
      }
    });
    transaction();
  }

  private budgetCommitmentsUnsafe(runId: string): {
    readonly usedCalls: number;
    readonly usdNanos: number;
    readonly tokens: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cacheReadInputTokens: number;
    readonly cacheWriteInputTokens: number;
  } {
    const row = this.raw.prepare(
      "SELECT COUNT(*) AS used_calls, " +
      "COALESCE(SUM(CASE WHEN state = 'settled' " +
      "THEN COALESCE(actual_usd_nanos, reserved_usd_nanos) " +
      "ELSE reserved_usd_nanos END), 0) AS usd_nanos, " +
      "COALESCE(SUM(CASE WHEN state = 'settled' THEN " +
      "CASE WHEN actual_input_tokens IS NOT NULL AND actual_output_tokens IS NOT NULL " +
      "AND actual_cache_read_input_tokens IS NOT NULL " +
      "AND actual_cache_write_input_tokens IS NOT NULL " +
      "THEN actual_input_tokens + actual_output_tokens + " +
      "actual_cache_read_input_tokens + actual_cache_write_input_tokens " +
      "ELSE input_tokens_upper_bound + max_output_tokens END " +
      "ELSE input_tokens_upper_bound + max_output_tokens END), 0) AS tokens, " +
      "COALESCE(SUM(CASE WHEN state = 'settled' AND actual_input_tokens IS NOT NULL " +
      "AND actual_output_tokens IS NOT NULL AND actual_cache_read_input_tokens IS NOT NULL " +
      "AND actual_cache_write_input_tokens IS NOT NULL THEN actual_input_tokens " +
      "ELSE input_tokens_upper_bound END), 0) AS input_tokens, " +
      "COALESCE(SUM(CASE WHEN state = 'settled' AND actual_input_tokens IS NOT NULL " +
      "AND actual_output_tokens IS NOT NULL AND actual_cache_read_input_tokens IS NOT NULL " +
      "AND actual_cache_write_input_tokens IS NOT NULL THEN actual_output_tokens " +
      "ELSE max_output_tokens END), 0) AS output_tokens, " +
      "COALESCE(SUM(CASE WHEN state = 'settled' THEN " +
      "CASE WHEN actual_input_tokens IS NOT NULL AND actual_output_tokens IS NOT NULL " +
      "AND actual_cache_read_input_tokens IS NOT NULL " +
      "AND actual_cache_write_input_tokens IS NOT NULL " +
      "THEN actual_cache_read_input_tokens ELSE 0 END ELSE 0 END), 0) " +
      "AS cache_read_input_tokens, " +
      "COALESCE(SUM(CASE WHEN state = 'settled' THEN " +
      "CASE WHEN actual_input_tokens IS NOT NULL AND actual_output_tokens IS NOT NULL " +
      "AND actual_cache_read_input_tokens IS NOT NULL " +
      "AND actual_cache_write_input_tokens IS NOT NULL " +
      "THEN actual_cache_write_input_tokens ELSE 0 END ELSE 0 END), 0) " +
      "AS cache_write_input_tokens " +
      "FROM budget_requests WHERE run_id = ?",
    ).get(runId) as {
      used_calls: number;
      usd_nanos: number;
      tokens: number;
      input_tokens: number;
      output_tokens: number;
      cache_read_input_tokens: number;
      cache_write_input_tokens: number;
    };
    return {
      usedCalls: row.used_calls,
      usdNanos: row.usd_nanos,
      tokens: row.tokens,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      cacheReadInputTokens: row.cache_read_input_tokens,
      cacheWriteInputTokens: row.cache_write_input_tokens,
    };
  }

  private migrateUsageBaselines(): void {
    const rows = this.raw.prepare(
      "SELECT run_budgets.run_id, runs.usage_json " +
      "FROM run_budgets JOIN runs ON runs.run_id = run_budgets.run_id " +
      "WHERE run_budgets.usage_baseline_migrated = 0",
    ).all() as Array<{ run_id: string; usage_json: string }>;
    const requestCount = this.raw.prepare(
      "SELECT COUNT(*) AS count FROM budget_requests WHERE run_id = ?",
    );
    const legacySettled = this.raw.prepare(
      "SELECT rowid AS request_rowid, input_tokens_upper_bound, max_output_tokens " +
      "FROM budget_requests WHERE run_id = ? AND state = 'settled' AND (" +
      "actual_input_tokens IS NULL OR actual_output_tokens IS NULL " +
      "OR actual_cache_read_input_tokens IS NULL OR actual_cache_write_input_tokens IS NULL)",
    );
    const update = this.raw.prepare(
      "UPDATE run_budgets SET baseline_calls = ?, baseline_usd_nanos = ?, " +
      "baseline_input_tokens = ?, baseline_output_tokens = ?, " +
      "baseline_cache_read_input_tokens = ?, baseline_cache_write_input_tokens = ?, " +
      "usage_baseline_migrated = 1, legacy_overlap_unresolved = ?, " +
      "legacy_coverage_json = ? WHERE run_id = ?",
    );
    const transaction = this.raw.transaction(() => {
      for (const row of rows) {
        const usage = JSON.parse(row.usage_json) as UsageReport;
        const requests = requestCount.get(row.run_id) as { count: number };
        const missingTokens = legacySettled.all(row.run_id) as Array<{
          request_rowid: number;
          input_tokens_upper_bound: number;
          max_output_tokens: number;
        }>;
        const commitments = this.budgetCommitmentsUnsafe(row.run_id);
        const usageCostNanos = this.#legacyUsageCostNanos(usage);
        const exactKnownCoverage = requests.count === 0 || (
          usage.calls === commitments.usedCalls &&
          usageCostNanos === commitments.usdNanos &&
          missingTokens.length === 0 &&
          usageTokenTotal(usage) === commitments.tokens
        );
        const unresolved = !exactKnownCoverage && (
          usage.calls > 0 || usageCostNanos > 0 || usageTokenTotal(usage) > 0
        );
        update.run(
          Math.max(0, usage.calls - commitments.usedCalls),
          Math.max(0, usageCostNanos - commitments.usdNanos),
          Math.max(0, usage.input_tokens - commitments.inputTokens),
          Math.max(0, usage.output_tokens - commitments.outputTokens),
          Math.max(0, (usage.cache_read_input_tokens ?? 0) - commitments.cacheReadInputTokens),
          Math.max(0, (usage.cache_write_input_tokens ?? 0) - commitments.cacheWriteInputTokens),
          Number(unresolved),
          JSON.stringify(unresolved ? EMPTY_USAGE : usage),
          row.run_id,
        );
      }
    });
    transaction();
  }

  private repairFlattenedUsageBaselines(): void {
    const rows = this.raw.prepare(
      "SELECT budgets.*, runs.usage_json FROM run_budgets AS budgets " +
      "JOIN runs ON runs.run_id = budgets.run_id " +
      "WHERE budgets.usage_baseline_fields_repaired_v2 = 0",
    ).all() as Array<BudgetRow & { run_id: string; usage_json: string }>;
    const update = this.raw.prepare(
      "UPDATE run_budgets SET baseline_input_tokens = ?, baseline_output_tokens = ?, " +
      "baseline_cache_read_input_tokens = ?, baseline_cache_write_input_tokens = ?, " +
      "usage_baseline_fields_repaired = 1, usage_baseline_fields_repaired_v2 = 1, " +
      "legacy_overlap_unresolved = MAX(legacy_overlap_unresolved, ?), " +
      "legacy_coverage_json = ? WHERE run_id = ?",
    );
    const transaction = this.raw.transaction(() => {
      for (const row of rows) {
        const mirror = JSON.parse(row.usage_json) as UsageReport;
        const baselineTotal = row.baseline_input_tokens + row.baseline_output_tokens +
          row.baseline_cache_read_input_tokens + row.baseline_cache_write_input_tokens;
        const mirrorTotal = usageTokenTotal(mirror);
        const looksFlattened = row.usage_baseline_migrated === 1 &&
          row.baseline_output_tokens === 0 &&
          row.baseline_cache_read_input_tokens === 0 &&
          row.baseline_cache_write_input_tokens === 0 &&
          (mirror.output_tokens > 0 ||
            (mirror.cache_read_input_tokens ?? 0) > 0 ||
            (mirror.cache_write_input_tokens ?? 0) > 0);
        const mirrorProvesAllFourFields = looksFlattened && baselineTotal === mirrorTotal;
        // A mismatched old flattened total may encode overlap with negotiated
        // rows. Preserve that exact total and keep the overlap unresolved; do
        // not guess which token kind the old writer subtracted.
        const unresolved = looksFlattened && !mirrorProvesAllFourFields && mirrorTotal > 0;
        update.run(
          mirrorProvesAllFourFields ? mirror.input_tokens : row.baseline_input_tokens,
          mirrorProvesAllFourFields ? mirror.output_tokens : row.baseline_output_tokens,
          mirrorProvesAllFourFields
            ? mirror.cache_read_input_tokens ?? 0
            : row.baseline_cache_read_input_tokens,
          mirrorProvesAllFourFields
            ? mirror.cache_write_input_tokens ?? 0
            : row.baseline_cache_write_input_tokens,
          Number(unresolved),
          JSON.stringify(mirror),
          row.run_id,
        );
      }
    });
    transaction();
  }

  private migrateLegacyReconciliationV3(): void {
    const rows = this.raw.prepare(
      "SELECT budgets.run_id, budgets.legacy_overlap_unresolved, runs.usage_json, " +
      "(SELECT COUNT(*) FROM budget_requests AS request " +
      "WHERE request.run_id = budgets.run_id) AS request_count " +
      "FROM run_budgets AS budgets JOIN runs ON runs.run_id = budgets.run_id " +
      "WHERE budgets.legacy_reconciliation_migrated_v3 = 0",
    ).all() as Array<{
      run_id: string;
      legacy_overlap_unresolved: number;
      usage_json: string;
      request_count: number;
    }>;
    const update = this.raw.prepare(
      "UPDATE run_budgets SET legacy_reconciliation_migrated_v3 = 1, " +
      "legacy_overlap_unresolved = ? WHERE run_id = ?",
    );
    const blockEnabledRun = this.raw.prepare(
      "UPDATE runs SET paid_dispatch_state = 'blocked' " +
      "WHERE run_id = ? AND paid_dispatch_state = 'enabled'",
    );
    const transaction = this.raw.transaction(() => {
      for (const row of rows) {
        const mirror = JSON.parse(row.usage_json) as UsageReport;
        // Mixed old-writer mirrors and request rows have no request-level
        // coverage evidence. Do not repair or split them during upgrade: the
        // owner confirms the conservative per-field sum through /resume.
        const pending = row.legacy_overlap_unresolved === 1 || (
          row.request_count > 0 && (mirror.calls > 0 || usageTokenTotal(mirror) > 0)
        );
        update.run(Number(pending), row.run_id);
        if (pending) blockEnabledRun.run(row.run_id);
      }
    });
    transaction();
  }

  private ensureColumn(
    table: "runs" | "decisions" | "saves" | "run_budgets" | "budget_requests",
    column: string,
    definition: string,
  ): boolean {
    const columns = this.raw.pragma("table_info(" + table + ")") as Array<{ name: string }>;
    if (!columns.some((entry) => entry.name === column)) {
      this.raw.exec("ALTER TABLE " + table + " ADD COLUMN " + column + " " + definition);
      return true;
    }
    return false;
  }

  close(): void {
    if (this.raw.open) this.raw.close();
  }

  playerForSession(token: string): string | undefined {
    const row = this.raw.prepare("SELECT player_id FROM sessions WHERE session_token = ?")
      .get(token) as { player_id: string } | undefined;
    return row?.player_id;
  }

  createSession(token: string, playerId: string, createdAt: string): void {
    this.raw.prepare("INSERT INTO sessions(session_token, player_id, created_at) VALUES (?, ?, ?)")
      .run(token, playerId, createdAt);
  }

  private insertDecisionRecordsUnsafe(
    runId: string,
    segmentIndex: number,
    records: readonly DramaticDecisionRecord[],
  ): void {
    if (records.length === 0) return;
    const insert = this.raw.prepare(`
      INSERT INTO decision_records(run_id, segment_index, decision_id, record_json)
      VALUES (?, ?, ?, ?)
    `);
    for (const record of records) {
      insert.run(
        runId,
        segmentIndex,
        record.decision_id,
        JSON.stringify(decisionRecordForRun(record, runId)),
      );
    }
  }

  private rebuildDecisionRecordsUnsafe(runId: string, evidence: WriterEvidence | undefined): void {
    this.raw.prepare("DELETE FROM decision_records WHERE run_id = ?").run(runId);
    if (evidence === undefined) return;
    const insert = this.raw.prepare(`
      INSERT INTO decision_records(run_id, segment_index, decision_id, record_json)
      VALUES (?, ?, ?, ?)
    `);
    writerEvidenceTraces(evidence).forEach((trace, segmentIndex) => {
      for (const record of trace.decision_records ?? []) {
        insert.run(
          runId,
          segmentIndex,
          record.decision_id,
          JSON.stringify(decisionRecordForRun(record, runId)),
        );
      }
    });
  }

  private storedDecisionRecordTailsMatchUnsafe(
    runId: string,
    evidence: WriterEvidence,
  ): boolean {
    const traces = writerEvidenceTraces(evidence);
    const unexpectedSegment = this.raw.prepare(`
      SELECT segment_index FROM decision_records
      WHERE run_id = ? AND segment_index >= ?
      LIMIT 1
    `).get(runId, traces.length) as { segment_index: number } | undefined;
    if (unexpectedSegment !== undefined) return false;

    const storedRecord = this.raw.prepare(`
      SELECT record_json FROM decision_records
      WHERE run_id = ? AND segment_index = ? AND decision_id = ?
    `);
    const anyStoredRecord = this.raw.prepare(`
      SELECT 1 AS present FROM decision_records
      WHERE run_id = ? AND segment_index = ?
      LIMIT 1
    `);
    for (let segmentIndex = 0; segmentIndex < traces.length; segmentIndex += 1) {
      const records = traces[segmentIndex]?.decision_records ?? [];
      const lastRecord = records.at(-1);
      if (lastRecord === undefined) {
        if (anyStoredRecord.get(runId, segmentIndex) !== undefined) return false;
        continue;
      }
      const row = storedRecord.get(
        runId,
        segmentIndex,
        lastRecord.decision_id,
      ) as { record_json: string } | undefined;
      if (row?.record_json !== JSON.stringify(decisionRecordForRun(lastRecord, runId))) {
        return false;
      }
    }
    return true;
  }

  private syncDecisionRecordsUnsafe(
    runId: string,
    evidence: WriterEvidence | undefined,
    previousEvidence?: WriterEvidence,
  ): void {
    if (previousEvidence !== undefined && evidence !== undefined) {
      const appended = appendedDecisionRecords(previousEvidence, evidence);
      if (appended !== undefined &&
          this.storedDecisionRecordTailsMatchUnsafe(runId, previousEvidence)) {
        this.insertDecisionRecordsUnsafe(runId, appended.segmentIndex, appended.records);
        return;
      }
    }
    this.rebuildDecisionRecordsUnsafe(runId, evidence);
  }

  createRun(
    runId: string,
    playerId: string,
    seed: string,
    state: EngineState,
    createdAt: string,
    versions: RunVersions,
    initialStarts?: readonly ResolvedStart[],
    schedulerMode: SchedulerMode = "paid",
    writerEvidence?: WriterEvidence,
    decisionOrderHighWater = 0,
  ): void {
    const initialTimelineId = timelineId(runId, 0);
    const initialEventRows = eventsWithChainHashes(state.events);
    const transaction = this.raw.transaction(() => {
      this.raw.prepare(`
        INSERT INTO runs(
          run_id, player_id, seed, state_json, usage_json, created_at,
          timeline_id, timeline_generation, scheduler_mode, versions_json, initial_starts_json,
          writer_evidence_json, writer_started, decision_order_high_water
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)
      `).run(
        runId,
        playerId,
        seed,
        JSON.stringify(state),
        JSON.stringify(EMPTY_USAGE),
        createdAt,
        initialTimelineId,
        schedulerMode,
        JSON.stringify(versions),
        initialStarts === undefined ? null : JSON.stringify(initialStarts),
        writerEvidence === undefined ? null : JSON.stringify(writerEvidence),
        writerEvidence === undefined ? 0 : 1,
        decisionOrderHighWater,
      );
      this.rememberEventOriginsUnsafe(
        runId,
        initialTimelineId,
        initialTimelineId,
        initialEventRows,
      );
      this.raw.prepare(`
        INSERT INTO run_budgets(
          run_id, max_calls, max_usd_nanos, max_tokens, usage_baseline_migrated
        ) VALUES (?, ?, ?, ?, 1)
      `).run(
        runId,
        schedulerMode === "mock" ? MOCK_BUDGET_LIMITS.maxCalls : this.#defaultBudgetLimits.maxCalls,
        schedulerMode === "mock"
          ? MOCK_BUDGET_LIMITS.maxUsdNanos
          : this.#defaultBudgetLimits.maxUsdNanos,
        schedulerMode === "mock" ? MOCK_BUDGET_LIMITS.maxTokens : this.#defaultBudgetLimits.maxTokens,
      );
      this.syncDecisionRecordsUnsafe(runId, writerEvidence);
    });
    transaction();
  }

  getRun(runId: string, playerId: string): StoredRun | undefined {
    const row = this.raw.prepare("SELECT * FROM runs WHERE run_id = ? AND player_id = ?")
      .get(runId, playerId) as RunRow | undefined;
    return row === undefined ? undefined : parseRun(row);
  }

  /** Internal restore evidence used until slice C enables the complete 1.1 writer. */
  initialStarts(runId: string): readonly ResolvedStart[] | undefined {
    const row = this.raw.prepare("SELECT initial_starts_json FROM runs WHERE run_id = ?")
      .get(runId) as { initial_starts_json: string | null } | undefined;
    return parsedInitialStarts(row?.initial_starts_json);
  }

  runVersions(runId: string): RunVersions | undefined {
    const row = this.raw.prepare("SELECT versions_json, state_json FROM runs WHERE run_id = ?")
      .get(runId) as { versions_json: string; state_json: string } | undefined;
    return row === undefined
      ? undefined
      : parsedVersions(row.versions_json, JSON.parse(row.state_json) as EngineState);
  }

  eventOrigin(
    runId: string,
    eventId: string,
    chainHash: string,
  ): { readonly timelineId: string; readonly chainHash: string } | undefined {
    const row = this.raw.prepare(
      "SELECT origins.source_timeline_id, origins.source_event_chain_hash " +
      "FROM event_origin_occurrences AS origins " +
      "JOIN runs ON runs.run_id = origins.run_id " +
      "AND runs.timeline_id = origins.occurrence_timeline_id " +
      "WHERE origins.run_id = ? AND origins.event_id = ? " +
      "AND origins.source_event_chain_hash = ?",
    ).get(runId, eventId, chainHash) as {
      source_timeline_id: string;
      source_event_chain_hash: string;
    } | undefined;
    return row === undefined
      ? undefined
      : { timelineId: row.source_timeline_id, chainHash: row.source_event_chain_hash };
  }

  private rememberEventOriginsUnsafe(
    runId: string,
    occurrenceTimelineId: string,
    sourceTimelineId: string,
    rows: readonly { readonly event: EngineState["events"][number]; readonly chainHash: string }[],
  ): void {
    const rememberHistory = this.raw.prepare(
      "INSERT OR IGNORE INTO event_origins(" +
      "run_id, event_id, source_timeline_id, source_event_chain_hash) VALUES (?, ?, ?, ?)",
    );
    const rememberOccurrence = this.raw.prepare(
      "INSERT OR IGNORE INTO event_origin_occurrences(" +
      "run_id, occurrence_timeline_id, event_id, source_timeline_id, " +
      "source_event_chain_hash) VALUES (?, ?, ?, ?, ?)",
    );
    for (const { event, chainHash } of rows) {
      rememberHistory.run(runId, event.event_id, sourceTimelineId, chainHash);
      rememberOccurrence.run(
        runId,
        occurrenceTimelineId,
        event.event_id,
        sourceTimelineId,
        chainHash,
      );
    }
  }

  private restoreEventOriginsUnsafe(
    runId: string,
    savedTimelineId: string,
    nextTimelineId: string,
    rows: readonly { readonly event: EngineState["events"][number]; readonly chainHash: string }[],
  ): void {
    const savedOrigin = this.raw.prepare(
      "SELECT source_timeline_id, source_event_chain_hash " +
      "FROM event_origin_occurrences WHERE run_id = ? AND occurrence_timeline_id = ? " +
      "AND event_id = ? AND source_event_chain_hash = ?",
    );
    const historicalOrigin = this.raw.prepare(
      "SELECT source_timeline_id, source_event_chain_hash FROM event_origins " +
      "WHERE run_id = ? AND event_id = ? AND source_event_chain_hash = ?",
    );
    const insert = this.raw.prepare(
      "INSERT OR IGNORE INTO event_origin_occurrences(" +
      "run_id, occurrence_timeline_id, event_id, source_timeline_id, " +
      "source_event_chain_hash) VALUES (?, ?, ?, ?, ?)",
    );
    for (const { event, chainHash } of rows) {
      const origin = (savedOrigin.get(
        runId,
        savedTimelineId,
        event.event_id,
        chainHash,
      ) ?? historicalOrigin.get(runId, event.event_id, chainHash)) as {
        source_timeline_id: string;
        source_event_chain_hash: string;
      } | undefined;
      insert.run(
        runId,
        nextTimelineId,
        event.event_id,
        origin?.source_timeline_id ?? savedTimelineId,
        origin?.source_event_chain_hash ?? chainHash,
      );
    }
  }

  claimRun(runId: string, playerId: string): number | undefined {
    const transaction = this.raw.transaction((): number | undefined => {
      const row = this.raw.prepare("SELECT lock_epoch FROM runs WHERE run_id = ? AND player_id = ?")
        .get(runId, playerId) as { lock_epoch: number } | undefined;
      if (row === undefined) return undefined;
      const epoch = row.lock_epoch + 1;
      this.raw.prepare("UPDATE runs SET lock_epoch = ? WHERE run_id = ?").run(epoch, runId);
      return epoch;
    });
    return transaction();
  }

  updateUsage(runId: string, usage: UsageReport): boolean {
    const transaction = this.raw.transaction((): boolean => {
      const run = this.raw.prepare("SELECT usage_json FROM runs WHERE run_id = ?")
        .get(runId) as { usage_json: string } | undefined;
      if (run === undefined) return false;
      const merged = monotonicUsage(JSON.parse(run.usage_json) as UsageReport, usage);
      const values = [
        merged.calls,
        merged.input_tokens,
        merged.output_tokens,
        merged.cache_read_input_tokens ?? 0,
        merged.cache_write_input_tokens ?? 0,
      ];
      const tokenTotal = usageTokenTotal(merged);
      const costNanos = this.#legacyUsageCostNanos(merged);
      if (!values.every((value) => Number.isSafeInteger(value) && value >= 0) ||
          !Number.isSafeInteger(tokenTotal) || !Number.isSafeInteger(costNanos)) {
        return false;
      }
      this.raw.prepare("UPDATE runs SET usage_json = ? WHERE run_id = ?")
        .run(JSON.stringify(merged), runId);
      const baseline = this.raw.prepare("SELECT * FROM run_budgets WHERE run_id = ?")
        .get(runId) as BudgetRow | undefined;
      if (baseline === undefined) return true;
      const commitments = this.budgetCommitmentsUnsafe(runId);
      const requestCount = this.raw.prepare(
        "SELECT COUNT(*) AS count FROM budget_requests WHERE run_id = ?",
      ).get(runId) as { count: number };
      if (requestCount.count === 0) {
        this.raw.prepare(
          "UPDATE run_budgets SET baseline_calls = MAX(baseline_calls, ?), " +
          "baseline_usd_nanos = MAX(baseline_usd_nanos, ?), " +
          "baseline_input_tokens = MAX(baseline_input_tokens, ?), " +
          "baseline_output_tokens = MAX(baseline_output_tokens, ?), " +
          "baseline_cache_read_input_tokens = MAX(baseline_cache_read_input_tokens, ?), " +
          "baseline_cache_write_input_tokens = MAX(baseline_cache_write_input_tokens, ?), " +
          "usage_baseline_migrated = 1, usage_baseline_fields_repaired = 1, " +
          "usage_baseline_fields_repaired_v2 = 1, " +
          "legacy_overlap_unresolved = 0, " +
          "legacy_coverage_json = ? WHERE run_id = ?",
        ).run(
          merged.calls,
          this.#legacyUsageCostNanos(merged),
          merged.input_tokens,
          merged.output_tokens,
          merged.cache_read_input_tokens ?? 0,
          merged.cache_write_input_tokens ?? 0,
          JSON.stringify(merged),
          runId,
        );
        this.budgetStatusUnsafe(runId);
        return true;
      }
      void baseline;
      void commitments;
      this.reconcileLegacyUsageUnsafe(runId, merged);
      this.budgetStatusUnsafe(runId);
      return true;
    });
    return transaction.immediate();
  }

  private reconcileLegacyUsageUnsafe(runId: string, suppliedMirror?: UsageReport): void {
    const row = this.raw.prepare(
      "SELECT budgets.*, runs.usage_json FROM run_budgets AS budgets " +
      "JOIN runs ON runs.run_id = budgets.run_id WHERE budgets.run_id = ?",
    ).get(runId) as (BudgetRow & { usage_json: string }) | undefined;
    if (row === undefined) return;
    const mirror = suppliedMirror ?? JSON.parse(row.usage_json) as UsageReport;
    const coverage = JSON.parse(row.legacy_coverage_json) as UsageReport;
    const increment = usageIncrement(coverage, mirror);
    const advanced = increment.calls > 0 || usageTokenTotal(increment) > 0;
    if (!advanced) return;
    // A cumulative mirror that advances after request rows exist cannot prove
    // which request, if any, it covers. Pause instead of assigning any part of
    // the increment to the baseline. The owner resolves this explicitly via
    // POST /v1/runs/:runId/budget/resume, which records the conservative
    // per-field sum before paid dispatch is enabled again.
    this.raw.prepare(
      "UPDATE run_budgets SET usage_baseline_migrated = 1, " +
      "usage_baseline_fields_repaired = 1, " +
      "usage_baseline_fields_repaired_v2 = 1, " +
      "legacy_reconciliation_migrated_v3 = 1, legacy_overlap_unresolved = 1 " +
      "WHERE run_id = ?",
    ).run(runId);
    this.raw.prepare(
      "UPDATE runs SET paid_dispatch_state = 'blocked' " +
      "WHERE run_id = ? AND paid_dispatch_state = 'enabled'",
    ).run(runId);
  }

  budgetStatus(runId: string): BudgetStatus {
    return this.budgetStatusUnsafe(runId);
  }

  updateBudgetLimits(runId: string, limits: BudgetLimits): BudgetStatus | undefined {
    const transaction = this.raw.transaction((): BudgetStatus | undefined => {
      const result = this.raw.prepare(
        "UPDATE run_budgets SET max_calls = ?, max_usd_nanos = ?, max_tokens = ? WHERE run_id = ?",
      ).run(limits.maxCalls, limits.maxUsdNanos, limits.maxTokens, runId);
      return result.changes === 0 ? undefined : this.budgetStatusUnsafe(runId);
    });
    return transaction();
  }

  markVerifiedDispatchBoundFailure(runId: string, disabledAt: string): boolean {
    const result = this.raw.prepare(
      "UPDATE run_budgets SET dispatch_bound_disabled = 1, " +
      "dispatch_bound_disabled_reason = 'server_recomputed_mismatch', " +
      "dispatch_bound_disabled_at = ? WHERE run_id = ?",
    ).run(disabledAt, runId);
    return result.changes === 1;
  }

  clearDispatchBoundBreaker(runId: string): boolean {
    const result = this.raw.prepare(
      "UPDATE run_budgets SET dispatch_bound_disabled = 0, " +
      "dispatch_bound_disabled_reason = NULL, dispatch_bound_disabled_at = NULL " +
      "WHERE run_id = ?",
    ).run(runId);
    return result.changes === 1;
  }

  enablePaidDispatch(
    runId: string,
    playerId: string,
    lockEpoch: number,
    upgradedAt: string,
  ): "enabled" | "blocked" | "missing" | "locked" {
    const transaction = this.raw.transaction((): "enabled" | "blocked" | "missing" | "locked" => {
      const run = this.raw.prepare(
        "SELECT player_id, lock_epoch, usage_json, decision_order_high_water, paid_dispatch_state " +
        "FROM runs WHERE run_id = ?",
      ).get(runId) as {
        player_id: string;
        lock_epoch: number;
        usage_json: string;
        decision_order_high_water: number;
        paid_dispatch_state: PaidDispatchState | null;
      } | undefined;
      if (run === undefined || run.player_id !== playerId) return "missing";
      if (run.lock_epoch === 0 || run.lock_epoch !== lockEpoch) return "locked";
      if (run.paid_dispatch_state === "enabled") return "enabled";
      const budget = this.raw.prepare(
        "SELECT legacy_overlap_unresolved FROM run_budgets WHERE run_id = ?",
      ).get(runId) as { legacy_overlap_unresolved: number } | undefined;
      const nextState: PaidDispatchState = budget?.legacy_overlap_unresolved === 1
        ? "blocked"
        : "enabled";
      if (nextState === "enabled") {
        this.raw.prepare(
          "UPDATE budget_requests SET state = 'usage_unknown', pricing_token_source = 'unknown' " +
          "WHERE run_id = ? AND dispatch_json IS NULL AND state = 'reserved'",
        ).run(runId);
      }
      if (run.paid_dispatch_state === "legacy") {
        this.raw.prepare(
          "UPDATE runs SET paid_dispatch_state = ?, paid_dispatch_cutover_usage_json = ?, " +
          "paid_dispatch_cutover_decision_order = ?, paid_dispatch_upgraded_at = ? WHERE run_id = ?",
        ).run(
          nextState,
          run.usage_json,
          run.decision_order_high_water,
          upgradedAt,
          runId,
        );
      } else if (nextState === "enabled") {
        this.raw.prepare(
          "UPDATE runs SET paid_dispatch_state = 'enabled', " +
          "paid_dispatch_upgraded_at = COALESCE(paid_dispatch_upgraded_at, ?) WHERE run_id = ?",
        ).run(upgradedAt, runId);
      }
      return nextState;
    });
    return transaction.immediate();
  }

  hasBudgetRequestForDecision(runId: string, decisionId: string): boolean {
    const row = this.raw.prepare(
      "SELECT 1 AS found FROM budget_requests WHERE run_id = ? AND decision_id = ? LIMIT 1",
    ).get(runId, decisionId) as { found: number } | undefined;
    return row !== undefined;
  }

  private confirmLegacyReconciliationUnsafe(runId: string, confirmedAt: string): void {
    const row = this.raw.prepare(
      "SELECT budgets.legacy_overlap_unresolved, runs.usage_json " +
      "FROM run_budgets AS budgets JOIN runs ON runs.run_id = budgets.run_id " +
      "WHERE budgets.run_id = ?",
    ).get(runId) as {
      legacy_overlap_unresolved: number;
      usage_json: string;
    } | undefined;
    if (row === undefined || row.legacy_overlap_unresolved !== 1) return;

    const legacy = JSON.parse(row.usage_json) as UsageReport;
    const ledger = this.budgetCommitmentsUnsafe(runId);
    const ledgerUsage: UsageReport = {
      schema_version: "cog.v1",
      calls: ledger.usedCalls,
      input_tokens: ledger.inputTokens,
      output_tokens: ledger.outputTokens,
      cache_read_input_tokens: ledger.cacheReadInputTokens,
      cache_write_input_tokens: ledger.cacheWriteInputTokens,
    };
    const chosen = summedUsage(legacy, ledgerUsage);
    const legacyUsdNanos = this.#legacyUsageCostNanos(legacy);
    const chosenUsdNanos = legacyUsdNanos + ledger.usdNanos;
    if (!Number.isSafeInteger(chosenUsdNanos)) {
      throw new RangeError("Reconciled USD usage exceeds the safe integer range.");
    }
    const order = this.raw.prepare(
      "SELECT COALESCE(MAX(reconciliation_order), 0) + 1 AS next_order " +
      "FROM budget_reconciliations WHERE run_id = ?",
    ).get(runId) as { next_order: number };

    this.raw.prepare(
      "INSERT INTO budget_reconciliations(" +
      "run_id, reconciliation_order, legacy_usage_json, ledger_usage_json, chosen_usage_json, " +
      "legacy_usd_nanos, ledger_usd_nanos, chosen_usd_nanos, confirmed_at" +
      ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      runId,
      order.next_order,
      JSON.stringify(legacy),
      JSON.stringify(ledgerUsage),
      JSON.stringify(chosen),
      legacyUsdNanos,
      ledger.usdNanos,
      chosenUsdNanos,
      confirmedAt,
    );
    this.raw.prepare(
      "UPDATE run_budgets SET baseline_calls = ?, baseline_usd_nanos = ?, " +
      "baseline_input_tokens = ?, baseline_output_tokens = ?, " +
      "baseline_cache_read_input_tokens = ?, baseline_cache_write_input_tokens = ?, " +
      "legacy_overlap_unresolved = 0, legacy_coverage_json = ?, " +
      "legacy_reconciliation_migrated_v3 = 1 WHERE run_id = ?",
    ).run(
      legacy.calls,
      legacyUsdNanos,
      legacy.input_tokens,
      legacy.output_tokens,
      legacy.cache_read_input_tokens ?? 0,
      legacy.cache_write_input_tokens ?? 0,
      JSON.stringify(legacy),
      runId,
    );
    this.raw.prepare(
      "UPDATE runs SET paid_dispatch_state = 'enabled' " +
      "WHERE run_id = ? AND paid_dispatch_state = 'blocked'",
    ).run(runId);
  }

  resumeBudget(
    runId: string,
    confirmedAt: string,
    nextReservation?: { readonly usdNanos: number; readonly tokens: number },
  ): ResumeBudgetResult {
    const transaction = this.raw.transaction((): ResumeBudgetResult => {
      let status = this.budgetStatusUnsafe(runId);
      if (status.legacyOverlapUnresolved) {
        this.confirmLegacyReconciliationUnsafe(runId, confirmedAt);
        status = this.budgetStatusUnsafe(runId);
      }
      if (status.hardStopped || status.awaitingResume && status.exhaustedLimits.length > 0) {
        return {
          kind: "unavailable",
          reason: "exhausted",
          status,
          blockedBy: status.exhaustedLimits.length > 0
            ? status.exhaustedLimits
            : status.latchedExhaustedLimits,
        };
      }
      if (status.waitingForSettlement) {
        const pending: BudgetDimension[] = [
          ...(status.availableUsdNanos === 0 ? ["usd" as const] : []),
          ...(status.availableTokens === 0 ? ["tokens" as const] : []),
        ];
        return {
          kind: "unavailable",
          reason: "pending",
          status,
          blockedBy: pending.length > 0 ? pending : ["usd"],
        };
      }
      if (nextReservation !== undefined) {
        const blockedBy: BudgetDimension[] = [
          ...(status.availableCalls < 1 ? ["calls" as const] : []),
          ...(status.availableUsdNanos < nextReservation.usdNanos ? ["usd" as const] : []),
          ...(status.availableTokens < nextReservation.tokens ? ["tokens" as const] : []),
        ];
        if (blockedBy.length > 0) {
          return {
            kind: "unavailable",
            reason: "exhausted",
            status,
            blockedBy,
          };
        }
      }
      this.raw.prepare(
        "UPDATE run_budgets SET awaiting_resume = 0, hard_stopped = 0, " +
        "latched_exhausted_limits_json = '[]' WHERE run_id = ?",
      ).run(runId);
      return { kind: "resumed", status: this.budgetStatusUnsafe(runId) };
    });
    return transaction.immediate();
  }

  budgetRequests(runId: string): BudgetReservationRecord[] {
    return (this.raw.prepare(`
      SELECT * FROM budget_requests WHERE run_id = ? ORDER BY rowid
    `).all(runId) as BudgetRequestRow[]).map(parseBudgetRequest);
  }

  getBudgetRequest(runId: string, requestId: string): BudgetReservationRecord | undefined {
    const row = this.raw.prepare(`
      SELECT * FROM budget_requests WHERE run_id = ? AND request_id = ?
    `).get(runId, requestId) as BudgetRequestRow | undefined;
    return row === undefined ? undefined : parseBudgetRequest(row);
  }

  recordSemanticRepair(
    runId: string,
    causeId: string,
    semanticAttempt: number,
    repair: SemanticRepairInstruction,
  ): void {
    if (!Number.isSafeInteger(semanticAttempt) || semanticAttempt < 2 ||
        repair.details.length === 0 || repair.details.some((detail) => detail.length === 0)) {
      throw new RangeError("Invalid semantic repair evidence.");
    }
    this.raw.prepare(
      "INSERT INTO semantic_repairs(run_id, cause_id, semantic_attempt, repair_json) " +
      "VALUES (?, ?, ?, ?) ON CONFLICT(run_id, cause_id, semantic_attempt) DO UPDATE " +
      "SET repair_json = excluded.repair_json",
    ).run(runId, causeId, semanticAttempt, JSON.stringify(repair));
  }

  semanticRepair(
    runId: string,
    causeId: string,
    semanticAttempt: number,
  ): SemanticRepairInstruction | undefined {
    const row = this.raw.prepare(
      "SELECT repair_json FROM semantic_repairs " +
      "WHERE run_id = ? AND cause_id = ? AND semantic_attempt = ?",
    ).get(runId, causeId, semanticAttempt) as { repair_json: string } | undefined;
    return row === undefined
      ? undefined
      : JSON.parse(row.repair_json) as SemanticRepairInstruction;
  }

  decisionFailureAttempts(runId: string, decisionId: string): number {
    const row = this.raw.prepare(
      "SELECT COALESCE(SUM(candidate.attempts_used), 0) AS attempts " +
      "FROM decisions AS current JOIN decisions AS candidate " +
      "ON candidate.run_id = current.run_id " +
      "AND candidate.actor_id = current.actor_id " +
      "AND candidate.reason IS current.reason " +
      "AND candidate.source_event_id IS current.source_event_id " +
      "WHERE current.run_id = ? AND current.decision_id = ?",
    ).get(runId, decisionId) as { attempts: number };
    return row.attempts;
  }

  private semanticAttemptCountUnsafe(
    runId: string,
    decisionId: string,
    causeId: string | null,
  ): number {
    if (causeId !== null) {
      const paid = this.raw.prepare(
        "SELECT COUNT(*) AS count FROM budget_requests WHERE run_id = ? " +
        "AND cause_id = ? AND request_variant = 'initial'",
      ).get(runId, causeId) as { count: number };
      return paid.count;
    }
    const initial = this.raw.prepare(
      "SELECT COUNT(*) AS count FROM budget_requests AS request " +
      "JOIN decisions AS candidate ON candidate.decision_id = request.decision_id " +
      "JOIN decisions AS current ON current.run_id = candidate.run_id " +
      "WHERE current.run_id = ? AND current.decision_id = ? " +
      "AND request.run_id = current.run_id AND request.request_variant = 'initial' " +
      "AND candidate.actor_id = current.actor_id " +
      "AND candidate.reason IS current.reason " +
      "AND candidate.source_event_id IS current.source_event_id",
    ).get(runId, decisionId) as { count: number };
    return Math.max(initial.count, this.decisionFailureAttempts(runId, decisionId));
  }

  private rollingPermitStatusUnsafe(
    runId: string,
    createdAt: string,
  ): { readonly reached: boolean; readonly retryAfterMs: number } {
    const nowMs = Date.parse(createdAt);
    if (!Number.isFinite(nowMs)) throw new RangeError("Budget reservation time must be ISO-8601.");
    const cutoff = new Date(nowMs - MODEL_CALL_RATE_WINDOW_MS).toISOString();
    const row = this.raw.prepare(
      "SELECT request.created_at FROM budget_requests AS request " +
      "JOIN runs AS request_run ON request_run.run_id = request.run_id " +
      "JOIN runs AS current_run ON current_run.run_id = ? " +
      "WHERE request_run.player_id = current_run.player_id AND request.created_at > ? " +
      "ORDER BY request.created_at DESC, request.request_id DESC LIMIT 1 OFFSET ?",
    ).get(runId, cutoff, MODEL_CALL_RATE_CAP - 1) as { created_at: string } | undefined;
    if (row === undefined) {
      return { reached: false, retryAfterMs: 0 };
    }
    // An upgraded ledger may already contain more than 400 in-window permits.
    // The oldest expiry is then too early; the 400th newest is the first expiry
    // that makes one more reservation legal.
    const boundaryMs = Date.parse(row.created_at);
    return {
      reached: true,
      retryAfterMs: Number.isFinite(boundaryMs)
        ? Math.max(1, boundaryMs + MODEL_CALL_RATE_WINDOW_MS - nowMs)
        : MODEL_CALL_RATE_WINDOW_MS,
    };
  }

  reserveBudget(
    reservation: NewBudgetReservation,
    maxDecisionCalls: number,
    responseFor: (status: BudgetStatus) => string,
  ): ReserveBudgetResult {
    const transaction = this.raw.transaction((): ReserveBudgetResult => {
      if (reservation.authority !== undefined) {
        const run = this.raw.prepare(
          "SELECT player_id, lock_epoch, timeline_id FROM runs WHERE run_id = ?",
        ).get(reservation.runId) as {
          player_id: string;
          lock_epoch: number;
          timeline_id: string;
        } | undefined;
        if (run === undefined || run.player_id !== reservation.authority.playerId ||
            run.lock_epoch !== reservation.authority.lockEpoch ||
            run.timeline_id !== reservation.authority.timelineId) {
          if (run === undefined) throw new Error("Run disappeared during budget reservation.");
          return {
            kind: "unavailable",
            reason: "run_locked",
            status: this.budgetStatusUnsafe(reservation.runId),
            blockedBy: [],
          };
        }
      }
      const existing = this.getBudgetRequest(reservation.runId, reservation.requestId);
      if (existing !== undefined) {
        return existing.requestHash === reservation.requestHash
          ? { kind: "replayed", record: existing }
          : { kind: "conflict" };
      }
      if (reservation.authority !== undefined) {
        const nowMs = reservation.authority.nowMs();
        const decision = this.raw.prepare(
          "SELECT actor_id, status, expires_at_ms, timeline_id FROM decisions " +
          "WHERE run_id = ? AND decision_id = ?",
        ).get(reservation.runId, reservation.decisionId) as {
          actor_id: string;
          status: DecisionRow["status"];
          expires_at_ms: number;
          timeline_id: string;
        } | undefined;
        const reason = decision === undefined ||
            decision.actor_id !== reservation.authority.actorId ||
            decision.timeline_id !== reservation.authority.timelineId
          ? "decision_not_found" as const
          : decision.status !== "open" || nowMs > decision.expires_at_ms
            ? "decision_expired" as const
            : undefined;
        if (reason !== undefined) {
          return {
            kind: "unavailable",
            reason,
            status: this.budgetStatusUnsafe(reservation.runId),
            blockedBy: [],
          };
        }
      }
      const dispatch = reservation.dispatch ?? null;
      const before = this.budgetStatusUnsafe(reservation.runId);
      if (before.legacyOverlapUnresolved) {
        return {
          kind: "unavailable",
          reason: "pending_reconciliation",
          status: before,
          blockedBy: ["calls", "usd", "tokens"],
        };
      }
      const bound = this.raw.prepare(
        "SELECT dispatch_bound_disabled FROM run_budgets WHERE run_id = ?",
      ).get(reservation.runId) as { dispatch_bound_disabled: number };
      if (dispatch !== null && bound.dispatch_bound_disabled === 1) {
        return {
          kind: "unavailable",
          reason: "bound_disabled",
          status: before,
          blockedBy: [],
        };
      }
      if (before.awaitingResume || before.hardStopped) {
        return {
          kind: "unavailable",
          reason: "exhausted",
          status: before,
          blockedBy: before.exhaustedLimits.length > 0
            ? before.exhaustedLimits
            : before.latchedExhaustedLimits,
        };
      }
      if (reservation.requestVariant === "initial" &&
          this.semanticAttemptCountUnsafe(
            reservation.runId,
            reservation.decisionId,
            dispatch?.cause_id ?? null,
          ) >= maxDecisionCalls) {
        return {
          kind: "unavailable",
          reason: "decision_allowance",
          status: before,
          blockedBy: [],
        };
      }
      if (reservation.requestVariant !== "initial") {
        const parent = reservation.retryOfRequestId === null
          ? undefined
          : this.getBudgetRequest(reservation.runId, reservation.retryOfRequestId);
        const existingChild = reservation.retryOfRequestId === null
          ? { count: 0 }
          : this.raw.prepare(
              "SELECT COUNT(*) AS count FROM budget_requests " +
              "WHERE run_id = ? AND retry_of_request_id = ?",
            ).get(reservation.runId, reservation.retryOfRequestId) as { count: number };
        const retryCount = dispatch === null
          ? this.raw.prepare(
              "WITH RECURSIVE ancestors(request_id, retry_of_request_id, request_variant) AS (" +
              "SELECT request_id, retry_of_request_id, request_variant FROM budget_requests " +
              "WHERE run_id = ? AND request_id = ? UNION ALL " +
              "SELECT parent.request_id, parent.retry_of_request_id, parent.request_variant " +
              "FROM budget_requests AS parent JOIN ancestors AS child " +
              "ON parent.run_id = ? AND parent.request_id = child.retry_of_request_id) " +
              "SELECT COUNT(*) AS count FROM ancestors WHERE request_variant = ?",
            ).get(
              reservation.runId,
              reservation.retryOfRequestId,
              reservation.runId,
              reservation.requestVariant,
            ) as { count: number }
          : this.raw.prepare(
              "SELECT COUNT(*) AS count FROM budget_requests WHERE run_id = ? " +
              "AND cause_id = ? AND semantic_attempt = ? AND request_variant = ?",
            ).get(
              reservation.runId,
              dispatch.cause_id,
              dispatch.semantic_attempt,
              reservation.requestVariant,
            ) as { count: number };
        const retryLimitReached = reservation.requestVariant === "provider_retry"
          ? retryCount.count >= 2
          : retryCount.count >= 1;
        const receiptMatches = reservation.requestVariant === "truncation_retry"
          ? parent?.receiptOutcome === "max_tokens"
          : parent?.receiptOutcome === "rate_limited" || parent?.receiptOutcome === "overloaded";
        if (parent === undefined ||
            parent.decisionId !== reservation.decisionId ||
            existingChild.count > 0 ||
            retryLimitReached ||
            !receiptMatches ||
            (dispatch === null && parent.dispatch !== null) ||
            (dispatch !== null && (
              parent.dispatch === null ||
              parent.dispatch.cause_id !== dispatch.cause_id ||
              parent.dispatch.semantic_attempt !== dispatch.semantic_attempt ||
              parent.dispatch.transport_order + 1 !== dispatch.transport_order ||
              (reservation.requestVariant === "provider_retry" && (
                parent.dispatch.body_digest !== dispatch.body_digest ||
                parent.model !== reservation.model ||
                parent.inputTokensUpperBound !== reservation.inputTokensUpperBound ||
                parent.maxOutputTokens !== reservation.maxOutputTokens
              ))
            ))) {
          return {
            kind: "unavailable",
            reason: "transport_retry",
            status: before,
            blockedBy: [],
          };
        }
      } else if (dispatch !== null) {
        const previousSemantic = dispatch.semantic_attempt === 1
          ? undefined
          : this.raw.prepare(
              "SELECT current.semantic_attempt, current.receipt_outcome, " +
              "EXISTS(SELECT 1 FROM budget_requests used WHERE used.run_id = current.run_id " +
              "AND used.cause_id = current.cause_id " +
              "AND used.semantic_attempt = current.semantic_attempt " +
              "AND used.request_variant = 'truncation_retry') AS truncation_used " +
              "FROM budget_requests current " +
              "WHERE current.run_id = ? AND current.cause_id = ? AND current.semantic_attempt = ? " +
              "ORDER BY transport_order DESC LIMIT 1",
            ).get(
              reservation.runId,
              dispatch.cause_id,
              dispatch.semantic_attempt - 1,
            ) as {
              semantic_attempt: number;
              receipt_outcome: string | null;
              truncation_used: number;
            } | undefined;
        const maxSemantic = this.raw.prepare(
          "SELECT COALESCE(MAX(semantic_attempt), 0) AS attempt FROM budget_requests " +
          "WHERE run_id = ? AND cause_id = ?",
        ).get(reservation.runId, dispatch.cause_id) as { attempt: number };
        const invalidSemanticStart = dispatch.semantic_attempt > 1 && (
          maxSemantic.attempt !== dispatch.semantic_attempt - 1 ||
          previousSemantic === undefined ||
          (previousSemantic.receipt_outcome !== "invalid_output" &&
            previousSemantic.receipt_outcome !== "complete" &&
            !(previousSemantic.receipt_outcome === "max_tokens" &&
              previousSemantic.truncation_used === 1))
        );
        if (dispatch.transport_order !== 1 || invalidSemanticStart) {
          return {
            kind: "unavailable",
            reason: "transport_retry",
            status: before,
            blockedBy: [],
          };
        }
      }
      if (dispatch !== null) {
        const claimed = this.raw.prepare(
          "SELECT request_id FROM budget_requests WHERE run_id = ? AND cause_id = ? " +
          "AND semantic_attempt = ? AND transport_order = ?",
        ).get(
          reservation.runId,
          dispatch.cause_id,
          dispatch.semantic_attempt,
          dispatch.transport_order,
        ) as { request_id: string } | undefined;
        if (claimed !== undefined) return { kind: "conflict" };
      }
      const rolling = this.rollingPermitStatusUnsafe(
        reservation.runId,
        reservation.createdAt,
      );
      if (rolling.reached) {
        return {
          kind: "unavailable",
          reason: "rate_cap",
          status: before,
          blockedBy: [],
          retryAfterMs: rolling.retryAfterMs,
        };
      }
      const blockedBy = ([
        ...(before.availableCalls < 1 ? ["calls" as const] : []),
        ...(before.availableUsdNanos < reservation.reservedUsdNanos ? ["usd" as const] : []),
        ...(before.availableTokens < reservation.reservedTokens ? ["tokens" as const] : []),
      ]) satisfies BudgetDimension[];
      if (blockedBy.length > 0) {
        const exhausted = before.exhaustedLimits.filter((dimension) => blockedBy.includes(dimension));
        const insufficient = blockedBy.filter((dimension) =>
          dimension === "calls" ||
          (dimension === "usd" &&
            before.maxUsdNanos - before.settledUsdNanos < reservation.reservedUsdNanos) ||
          (dimension === "tokens" &&
            before.maxTokens - before.settledTokens < reservation.reservedTokens));
        const reason = exhausted.length > 0
          ? "exhausted"
          : insufficient.length > 0
            ? "insufficient_balance"
            : "pending";
        return {
          kind: "unavailable",
          reason,
          status: before,
          blockedBy: reason === "exhausted" ? before.exhaustedLimits : blockedBy,
        };
      }
      this.raw.prepare(
        "INSERT INTO budget_requests(" +
        "run_id, request_id, decision_id, request_hash, request_json, model, " +
        "price_table_version, input_tokens_upper_bound, max_output_tokens, reserved_usd_nanos, " +
        "state, actual_usd_nanos, actual_input_tokens, actual_output_tokens, " +
        "actual_cache_read_input_tokens, actual_cache_write_input_tokens, " +
        "input_price_nanos, output_price_nanos, cache_read_price_nanos, cache_write_price_nanos, " +
        "dispatch_claimed_at, request_variant, retry_of_request_id, dispatch_json, cause_id, " +
        "semantic_attempt, transport_order, body_digest, provider_response_id, receipt_outcome, " +
        "pricing_rate_source, pricing_token_source, writer_version, prompt_template_version, " +
        "bound_version, reservation_response_json, settlement_hash, " +
        "settlement_request_json, settlement_response_json, created_at, updated_at) VALUES (" +
        "@runId, @requestId, @decisionId, @requestHash, @requestJson, @model, @priceTableVersion, " +
        "@inputTokensUpperBound, @maxOutputTokens, @reservedUsdNanos, 'reserved', NULL, NULL, NULL, " +
        "NULL, NULL, @inputPriceNanos, @outputPriceNanos, @cacheReadPriceNanos, " +
        "@cacheWritePriceNanos, @createdAt, @requestVariant, @retryOfRequestId, @dispatchJson, " +
        "@causeId, @semanticAttempt, @transportOrder, @bodyDigest, NULL, NULL, 'pinned', " +
        "'estimated', 'cogv1-d', @promptTemplateVersion, @boundVersion, '{}', NULL, NULL, NULL, " +
        "@createdAt, @createdAt)",
      ).run({
        ...reservation,
        dispatchJson: dispatch === null ? null : JSON.stringify(dispatch),
        causeId: dispatch?.cause_id ?? null,
        semanticAttempt: dispatch?.semantic_attempt ?? null,
        transportOrder: dispatch?.transport_order ?? null,
        bodyDigest: dispatch?.body_digest ?? null,
      });
      const after = this.budgetStatusUnsafe(reservation.runId);
      const responseJson = responseFor(after);
      this.raw.prepare(
        "UPDATE budget_requests SET reservation_response_json = ? " +
        "WHERE run_id = ? AND request_id = ?",
      ).run(responseJson, reservation.runId, reservation.requestId);
      return { kind: "created", status: after };
    });
    return transaction.immediate();
  }

  settleBudget(
    runId: string,
    requestId: string,
    settlementHash: string,
    actual: BudgetActualUsage,
    updatedAt: string,
    responseFor: (status: BudgetStatus, record: BudgetReservationRecord) => string,
  ): SettleBudgetResult {
    const transaction = this.raw.transaction((): SettleBudgetResult => {
      const existing = this.getBudgetRequest(runId, requestId);
      if (existing === undefined) return { kind: "missing" };
      const hasReportedTokens = actual.inputTokens !== null &&
        actual.outputTokens !== null &&
        actual.cacheReadInputTokens !== null &&
        actual.cacheWriteInputTokens !== null;
      const existingHasReportedTokens = existing.actualInputTokens !== null &&
        existing.actualOutputTokens !== null &&
        existing.actualCacheReadInputTokens !== null &&
        existing.actualCacheWriteInputTokens !== null;
      const reconcilesRecoveredRates = existing.state === "usage_unknown" &&
        actual.usdNanos !== null &&
        hasReportedTokens &&
        existingHasReportedTokens &&
        existing.actualInputTokens === actual.inputTokens &&
        existing.actualOutputTokens === actual.outputTokens &&
        existing.actualCacheReadInputTokens === actual.cacheReadInputTokens &&
        existing.actualCacheWriteInputTokens === actual.cacheWriteInputTokens &&
        (existing.settlementHash === settlementHash ||
          existing.settlementRequestJson === actual.settlementRequestJson);
      const recordsFirstCutoverSettlement = existing.state === "usage_unknown" &&
        existing.settlementHash === null &&
        existing.settlementResponseJson === null &&
        !existingHasReportedTokens;
      if (existing.settlementHash === settlementHash &&
          existing.settlementResponseJson !== null &&
          !reconcilesRecoveredRates) {
        return { kind: "replayed", record: existing };
      }
      if (existing.state === "settled") {
        return { kind: "conflict" };
      }
      if (existing.state === "usage_unknown" &&
          !recordsFirstCutoverSettlement &&
          (!hasReportedTokens || existingHasReportedTokens && !reconcilesRecoveredRates)) {
        return { kind: "conflict" };
      }
      if (existing.dispatch !== null &&
          ((hasReportedTokens && actual.receipt === null) ||
            (actual.receipt !== null &&
              actual.receipt.body_digest !== existing.dispatch.body_digest))) {
        return { kind: "conflict" };
      }
      if (actual.receipt !== null) {
        if ((existing.providerResponseId !== null &&
              existing.providerResponseId !== actual.receipt.provider_response_id) ||
            (existing.receiptOutcome !== null &&
              existing.receiptOutcome !== actual.receipt.outcome)) {
          return { kind: "conflict" };
        }
        const reused = this.raw.prepare(
          "SELECT request.request_id FROM budget_requests AS request " +
          "JOIN runs AS request_run ON request_run.run_id = request.run_id " +
          "JOIN runs AS current_run ON current_run.run_id = ? " +
          "WHERE request_run.player_id = current_run.player_id " +
          "AND request.provider_response_id = ? " +
          "AND NOT (request.run_id = ? AND request.request_id = ?) LIMIT 1",
        ).get(
          runId,
          actual.receipt.provider_response_id,
          runId,
          requestId,
        ) as { request_id: string } | undefined;
        if (reused !== undefined) return { kind: "conflict" };
      }

      const nextState = actual.usdNanos === null ? "usage_unknown" : "settled";
      this.raw.prepare(
        "UPDATE budget_requests SET state = ?, actual_usd_nanos = ?, " +
        "actual_input_tokens = ?, actual_output_tokens = ?, " +
        "actual_cache_read_input_tokens = ?, actual_cache_write_input_tokens = ?, " +
        "settlement_hash = ?, settlement_request_json = ?, provider_response_id = ?, " +
        "receipt_outcome = ?, pricing_token_source = ?, updated_at = ? " +
        "WHERE run_id = ? AND request_id = ?",
      ).run(
        nextState,
        actual.usdNanos,
        actual.inputTokens,
        actual.outputTokens,
        actual.cacheReadInputTokens,
        actual.cacheWriteInputTokens,
        settlementHash,
        actual.settlementRequestJson,
        actual.receipt?.provider_response_id ?? existing.providerResponseId,
        actual.receipt?.outcome ?? existing.receiptOutcome,
        hasReportedTokens ? "reported" : "unknown",
        updatedAt,
        runId,
        requestId,
      );
      this.reconcileLegacyUsageUnsafe(runId);
      const status = this.budgetStatusUnsafe(runId);
      const updated = this.getBudgetRequest(runId, requestId);
      if (updated === undefined) throw new Error("Budget request disappeared during settlement.");
      const responseJson = responseFor(status, updated);
      this.raw.prepare(
        "UPDATE budget_requests SET settlement_response_json = ? " +
        "WHERE run_id = ? AND request_id = ?",
      ).run(responseJson, runId, requestId);
      return { kind: "settled", status };
    });
    return transaction();
  }

  private budgetStatusUnsafe(runId: string): BudgetStatus {
    let limits = this.raw.prepare("SELECT * FROM run_budgets WHERE run_id = ?")
      .get(runId) as BudgetRow | undefined;
    if (limits === undefined) {
      const run = this.raw.prepare("SELECT scheduler_mode FROM runs WHERE run_id = ?")
        .get(runId) as { scheduler_mode: SchedulerMode | null } | undefined;
      const defaults = run?.scheduler_mode === "mock"
        ? MOCK_BUDGET_LIMITS
        : this.#defaultBudgetLimits;
      this.raw.prepare(`
        INSERT INTO run_budgets(
          run_id, max_calls, max_usd_nanos, max_tokens, usage_baseline_migrated
        ) VALUES (?, ?, ?, ?, 1)
      `).run(
        runId,
        defaults.maxCalls,
        defaults.maxUsdNanos,
        defaults.maxTokens,
      );
      limits = {
        max_calls: defaults.maxCalls,
        max_usd_nanos: defaults.maxUsdNanos,
        max_tokens: defaults.maxTokens,
        baseline_calls: 0,
        baseline_usd_nanos: 0,
        baseline_input_tokens: 0,
        baseline_output_tokens: 0,
        baseline_cache_read_input_tokens: 0,
        baseline_cache_write_input_tokens: 0,
        usage_baseline_migrated: 1,
        usage_baseline_fields_repaired: 1,
        usage_baseline_fields_repaired_v2: 1,
        legacy_reconciliation_migrated_v3: 1,
        hard_stopped: 0,
        awaiting_resume: 0,
        latched_exhausted_limits_json: "[]",
        legacy_overlap_unresolved: 0,
        legacy_coverage_json: JSON.stringify(EMPTY_USAGE),
        dispatch_bound_disabled: 0,
        dispatch_bound_disabled_reason: null,
        dispatch_bound_disabled_at: null,
      };
    }
    const totals = this.raw.prepare(`
      SELECT
        COUNT(*) AS used_calls,
        COALESCE(SUM(CASE WHEN state = 'settled' AND actual_usd_nanos IS NOT NULL
          THEN actual_usd_nanos ELSE 0 END), 0) AS settled_usd_nanos,
        COALESCE(SUM(CASE WHEN state = 'settled' AND actual_usd_nanos IS NOT NULL
          THEN 0 ELSE reserved_usd_nanos END), 0) AS reserved_usd_nanos,
        COALESCE(SUM(CASE WHEN state = 'settled'
          AND actual_input_tokens IS NOT NULL
          AND actual_output_tokens IS NOT NULL
          AND actual_cache_read_input_tokens IS NOT NULL
          AND actual_cache_write_input_tokens IS NOT NULL
          THEN actual_input_tokens + actual_output_tokens +
            actual_cache_read_input_tokens + actual_cache_write_input_tokens
          ELSE 0 END), 0) AS settled_tokens,
        COALESCE(SUM(CASE WHEN state = 'settled'
          AND actual_input_tokens IS NOT NULL
          AND actual_output_tokens IS NOT NULL
          AND actual_cache_read_input_tokens IS NOT NULL
          AND actual_cache_write_input_tokens IS NOT NULL
          THEN 0 ELSE input_tokens_upper_bound + max_output_tokens END), 0) AS reserved_tokens
      FROM budget_requests WHERE run_id = ?
    `).get(runId) as {
      used_calls: number;
      settled_usd_nanos: number;
      reserved_usd_nanos: number;
      settled_tokens: number;
      reserved_tokens: number;
    };
    const mirrorRow = this.raw.prepare("SELECT usage_json FROM runs WHERE run_id = ?")
      .get(runId) as { usage_json: string } | undefined;
    const mirror = mirrorRow === undefined
      ? EMPTY_USAGE
      : JSON.parse(mirrorRow.usage_json) as UsageReport;
    const mirrorUsdNanos = this.#legacyUsageCostNanos(mirror);
    const baselineAndSettledUsdNanos = limits.baseline_usd_nanos + totals.settled_usd_nanos;
    const baselineAndSettledTokens = limits.baseline_input_tokens + limits.baseline_output_tokens +
      limits.baseline_cache_read_input_tokens + limits.baseline_cache_write_input_tokens +
      totals.settled_tokens;
    const pendingReconciliation = limits.legacy_overlap_unresolved === 1;
    // A pending mirror is ambiguous evidence, so it cannot replace or raise
    // the proven baseline and settled ledger usage shown to the player.
    const settledUsdNanos = !pendingReconciliation
      ? Math.max(baselineAndSettledUsdNanos, mirrorUsdNanos - totals.reserved_usd_nanos)
      : baselineAndSettledUsdNanos;
    const settledTokens = !pendingReconciliation
      ? Math.max(baselineAndSettledTokens, usageTokenTotal(mirror) - totals.reserved_tokens)
      : baselineAndSettledTokens;
    const usedCalls = !pendingReconciliation
      ? Math.max(limits.baseline_calls + totals.used_calls, mirror.calls)
      : limits.baseline_calls + totals.used_calls;
    const committedUsdNanos = settledUsdNanos + totals.reserved_usd_nanos;
    const committedTokens = settledTokens + totals.reserved_tokens;
    const exhaustedLimits: BudgetDimension[] = [
      ...(usedCalls >= limits.max_calls ? ["calls" as const] : []),
      ...(settledUsdNanos >= limits.max_usd_nanos ? ["usd" as const] : []),
      ...(settledTokens >= limits.max_tokens ? ["tokens" as const] : []),
    ];
    const hardStopped = exhaustedLimits.length > 0;
    const parsedLatched = (() => {
      try {
        const value = JSON.parse(limits.latched_exhausted_limits_json) as unknown;
        return Array.isArray(value)
          ? value.filter((entry): entry is BudgetDimension =>
              entry === "calls" || entry === "usd" || entry === "tokens")
          : [];
      } catch {
        return [];
      }
    })();
    const dimensionOrder: readonly BudgetDimension[] = ["calls", "usd", "tokens"];
    const latchedExhaustedLimits = hardStopped
      ? dimensionOrder.filter((dimension) =>
          parsedLatched.includes(dimension) || exhaustedLimits.includes(dimension))
      : parsedLatched;
    const awaitingResume = hardStopped || limits.awaiting_resume === 1;
    if (limits.hard_stopped !== Number(hardStopped) ||
        limits.awaiting_resume !== Number(awaitingResume) ||
        limits.latched_exhausted_limits_json !== JSON.stringify(latchedExhaustedLimits)) {
      this.raw.prepare(
        "UPDATE run_budgets SET hard_stopped = ?, awaiting_resume = ?, " +
        "latched_exhausted_limits_json = ? WHERE run_id = ?",
      ).run(
        Number(hardStopped),
        Number(awaitingResume),
        JSON.stringify(latchedExhaustedLimits),
        runId,
      );
    }
    const waitingForSettlement = !pendingReconciliation && !hardStopped && (
      (settledUsdNanos < limits.max_usd_nanos &&
        committedUsdNanos >= limits.max_usd_nanos &&
        totals.reserved_usd_nanos > 0) ||
      (settledTokens < limits.max_tokens &&
        committedTokens >= limits.max_tokens &&
        totals.reserved_tokens > 0)
    );
    const warningLimits: ("calls" | "usd")[] = [
      ...(limits.max_calls > 0 && usedCalls * 5 >= limits.max_calls * 4
        ? ["calls" as const]
        : []),
      ...(limits.max_usd_nanos > 0 &&
        (pendingReconciliation ? settledUsdNanos : committedUsdNanos) * 5 >=
          limits.max_usd_nanos * 4
        ? ["usd" as const]
        : []),
    ];
    return {
      maxCalls: limits.max_calls,
      maxUsdNanos: limits.max_usd_nanos,
      maxTokens: limits.max_tokens,
      usedCalls,
      settledUsdNanos,
      reservedUsdNanos: totals.reserved_usd_nanos,
      settledTokens,
      reservedTokens: totals.reserved_tokens,
      availableCalls: pendingReconciliation ? 0 : Math.max(0, limits.max_calls - usedCalls),
      availableUsdNanos: pendingReconciliation
        ? 0
        : Math.max(0, limits.max_usd_nanos - committedUsdNanos),
      availableTokens: pendingReconciliation
        ? 0
        : Math.max(0, limits.max_tokens - committedTokens),
      warningLimits,
      exhaustedLimits,
      hardStopped,
      awaitingResume,
      waitingForSettlement,
      latchedExhaustedLimits,
      legacyOverlapUnresolved: pendingReconciliation,
    };
  }

  nextDecisionOrder(runId: string): number {
    const row = this.raw.prepare(`
      SELECT MAX(
        COALESCE((SELECT MAX(decision_order) FROM decisions WHERE run_id = ?), 0),
        COALESCE((SELECT decision_order_high_water FROM runs WHERE run_id = ?), 0)
      ) AS decision_order
    `).get(runId, runId) as { decision_order: number };
    return row.decision_order + 1;
  }

  insertDecision(
    runId: string,
    state: EngineState,
    decision: StoredDecision,
    expiredDecisionIds: readonly string[] = [],
    writerEvidence?: WriterEvidence,
  ): void {
    const transaction = this.raw.transaction(() => {
      const previous = this.raw.prepare(
        "SELECT writer_evidence_json FROM runs WHERE run_id = ?",
      ).get(runId) as { writer_evidence_json: string | null } | undefined;
      const previousEvidence = parsedWriterEvidence(previous?.writer_evidence_json);
      this.raw.prepare(`
        UPDATE runs SET state_json = ?,
          writer_evidence_json = ?,
          writer_started = MAX(writer_started, ?),
          decision_order_high_water = MAX(decision_order_high_water, ?)
        WHERE run_id = ?
      `).run(
        JSON.stringify(state),
        writerEvidence === undefined ? null : JSON.stringify(writerEvidence),
        writerEvidence === undefined ? 0 : 1,
        decision.order,
        runId,
      );
      this.expireDecisionRows(expiredDecisionIds);
      this.raw.prepare(`
        INSERT INTO decisions(
          decision_id, run_id, actor_id, issued_tick, expires_at_ms, max_model_calls, attempts_used,
          context_digest, read_set_json, context_json, status, reason, source_event_id, decision_order,
          outcome, outcome_json, timeline_id, source_event_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        decision.decisionId,
        runId,
        decision.actorId,
        decision.issuedTick,
        decision.expiresAtMs,
        decision.maxModelCalls,
        decision.attemptsUsed,
        decision.contextDigest,
        JSON.stringify(decision.readSet),
        JSON.stringify(decision.context),
        decision.status,
        decision.reason,
        decision.sourceEventId,
        decision.order,
        decision.outcome,
        decision.outcomeJson === null ? null : JSON.stringify(decision.outcomeJson),
        decision.timelineId,
        decision.sourceEvent === null ? null : JSON.stringify(decision.sourceEvent),
      );
      this.syncDecisionRecordsUnsafe(runId, writerEvidence, previousEvidence);
    });
    transaction();
  }

  getDecision(runId: string, decisionId: string): StoredDecision | undefined {
    const row = this.raw.prepare("SELECT * FROM decisions WHERE run_id = ? AND decision_id = ?")
      .get(runId, decisionId) as DecisionRow | undefined;
    return row === undefined ? undefined : parseDecision(row);
  }

  getOpenDecision(runId: string, actorId: string): StoredDecision | undefined {
    const row = this.raw.prepare(`
      SELECT * FROM decisions
      WHERE run_id = ? AND actor_id = ? AND status = 'open'
      ORDER BY rowid DESC LIMIT 1
    `).get(runId, actorId) as DecisionRow | undefined;
    return row === undefined ? undefined : parseDecision(row);
  }

  // The attempt counter is kept by the server; the client's `attempt` field is self-reported and never trusted.
  recordDecisionAttempt(decisionId: string): void {
    this.raw.prepare(`
      UPDATE decisions SET attempts_used = attempts_used + 1 WHERE decision_id = ? AND status = 'open'
    `).run(decisionId);
  }

  openDecisions(runId: string): StoredDecision[] {
    return (this.raw.prepare(
      "SELECT * FROM decisions WHERE run_id = ? AND status = 'open' " +
      "ORDER BY decision_order, decision_id",
    )
      .all(runId) as DecisionRow[]).map(parseDecision);
  }

  loadInvalidatedDecisions(runId: string): StoredDecision[] {
    return (this.raw.prepare(`
      SELECT * FROM decisions
      WHERE run_id = ? AND status = 'resolved' AND outcome = 'load_invalidated'
    `).all(runId) as DecisionRow[]).map(parseDecision);
  }

  // Idempotency keys are scoped to a run so one player's proposal_id can never replay another run's result.
  getProposal(runId: string, proposalId: string): ProposalRow | undefined {
    return this.raw.prepare("SELECT proposal_hash, result_json FROM proposals WHERE run_id = ? AND proposal_id = ?")
      .get(runId, proposalId) as ProposalRow | undefined;
  }

  commitState(runId: string, state: EngineState, oldEventCount: number, oldMemoryCount: number, options: CommitStateOptions = {}): void {
    const transaction = this.raw.transaction(() => {
      if (options.semanticRepair !== undefined) {
        this.recordSemanticRepair(
          runId,
          options.semanticRepair.causeId,
          options.semanticRepair.semanticAttempt,
          options.semanticRepair.repair,
        );
      }
      const previous = this.raw.prepare(
        "SELECT state_json, writer_evidence_json, timeline_id, event_count " +
        "FROM runs WHERE run_id = ?",
      ).get(runId) as {
        state_json: string;
        writer_evidence_json: string | null;
        timeline_id: string;
        event_count: number;
      } | undefined;
      const previousState = previous === undefined ? undefined : JSON.parse(previous.state_json) as EngineState;
      const storedTail = this.raw.prepare(`
        SELECT seq, chain_hash FROM events WHERE run_id = ? ORDER BY seq DESC LIMIT 1
      `).get(runId) as { seq: number; chain_hash: string } | undefined;
      const previousLastEvent = previousState?.events.at(-1);
      const storedPrefixIsCurrent =
        !this.#forceFullEventChainHash &&
        Number.isInteger(oldEventCount) &&
        oldEventCount >= 0 &&
        oldEventCount <= state.events.length &&
        previousState !== undefined &&
        previousState.events.length === oldEventCount &&
        previous?.event_count === oldEventCount &&
        (oldEventCount === 0
          ? storedTail === undefined &&
            previousState.eventChainHead === EMPTY_EVENT_CHAIN_HASH
          : storedTail !== undefined &&
            previousLastEvent !== undefined &&
            storedTail.seq === previousLastEvent.seq &&
            storedTail.chain_hash === previousState.eventChainHead);
      const incrementalEventRows = storedPrefixIsCurrent
        ? eventsWithChainHashesFrom(
            state.events.slice(oldEventCount),
            storedTail?.chain_hash ?? EMPTY_EVENT_CHAIN_HASH,
          )
        : undefined;
      const continuedHead = incrementalEventRows?.at(-1)?.chainHash ??
        storedTail?.chain_hash ?? EMPTY_EVENT_CHAIN_HASH;
      // Engine emit() appends to the in-memory event list and advances this
      // head in the same mutation. Restore/import paths recompute it from the
      // restored list. Equality here therefore proves that the incoming list
      // extends this transaction's stored prefix; otherwise use the old full path.
      const incomingExtendsStoredPrefix = incrementalEventRows !== undefined &&
        continuedHead === state.eventChainHead;
      const newEventRows = incomingExtendsStoredPrefix
        ? incrementalEventRows
        : eventsWithChainHashes(state.events).slice(oldEventCount);
      const unrecordedWorldBatch = options.writerEvidence === undefined &&
        previous?.writer_evidence_json !== null &&
        previousState !== undefined &&
        (previousState.world.state_version !== state.world.state_version ||
          previousState.world.state_hash !== state.world.state_hash ||
          previousState.eventChainHead !== state.eventChainHead);
      if (options.writerEvidence !== undefined || unrecordedWorldBatch) {
        this.raw.prepare(
          "UPDATE runs SET state_json = ?, writer_evidence_json = ?, " +
          "writer_started = MAX(writer_started, ?) WHERE run_id = ?",
        )
          .run(
            JSON.stringify(state),
            options.writerEvidence === undefined ? null : JSON.stringify(options.writerEvidence),
            options.writerEvidence === undefined ? 0 : 1,
            runId,
          );
      } else {
        this.raw.prepare("UPDATE runs SET state_json = ? WHERE run_id = ?")
          .run(JSON.stringify(state), runId);
      }
      const eventInsert = this.raw.prepare(`
        INSERT INTO events(run_id, seq, event_json, chain_hash) VALUES (?, ?, ?, ?)
      `);
      for (const { event, chainHash } of newEventRows) {
        eventInsert.run(runId, event.seq, JSON.stringify(event), chainHash);
      }
      if (previous !== undefined) {
        // A byte-identical event committed after rewind is a new occurrence on
        // the current timeline. Keep both origins; loading a save selects the
        // occurrence mapping captured by that save's timeline.
        this.rememberEventOriginsUnsafe(
          runId,
          previous.timeline_id,
          previous.timeline_id,
          newEventRows,
        );
      }
      const memoryInsert = this.raw.prepare(`
        INSERT INTO memories(run_id, memory_id, owner_id, memory_json) VALUES (?, ?, ?, ?)
      `);
      for (const memory of state.memories.slice(oldMemoryCount)) {
        memoryInsert.run(runId, memory.memory_id, memory.owner_id, JSON.stringify(memory));
      }
      if (options.decisionId !== undefined) {
        const outcome = options.decisionOutcome ?? { kind: "resolved", value: null };
        this.raw.prepare(`
          UPDATE decisions
          SET status = 'resolved', outcome = ?, outcome_json = ?
          WHERE decision_id = ?
        `).run(outcome.kind, JSON.stringify(outcome.value), options.decisionId);
      }
      this.expireDecisionRows(options.expiredDecisionIds ?? []);
      if (options.proposal !== undefined) {
        this.raw.prepare(`
          INSERT INTO proposals(proposal_id, run_id, proposal_hash, result_json, created_at)
          VALUES (?, ?, ?, ?, ?)
        `).run(
          options.proposal.proposalId,
          runId,
          options.proposal.proposalHash,
          JSON.stringify(options.proposal.result),
          new Date().toISOString(),
        );
      }
      if (options.writerEvidence !== undefined || unrecordedWorldBatch) {
        this.syncDecisionRecordsUnsafe(
          runId,
          options.writerEvidence,
          parsedWriterEvidence(previous?.writer_evidence_json),
        );
      }
    });
    transaction();
  }

  private expireDecisionRows(decisionIds: readonly string[]): void {
    if (decisionIds.length === 0) return;
    const expire = this.raw.prepare(
      "UPDATE decisions SET status = 'expired', outcome = 'expired', outcome_json = 'null' " +
      "WHERE decision_id = ? AND status = 'open'",
    );
    for (const decisionId of decisionIds) expire.run(decisionId);
  }

  events(runId: string, afterSeq: number, limit: number): EngineState["events"] {
    const rows = this.raw.prepare(`
      SELECT event_json FROM events WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?
    `).all(runId, afterSeq, limit) as Array<{ event_json: string }>;
    return rows.map((row) => JSON.parse(row.event_json) as EngineState["events"][number]);
  }

  eventCount(runId: string): number {
    const row = this.raw.prepare("SELECT COUNT(*) AS count FROM events WHERE run_id = ?")
      .get(runId) as { count: number };
    return row.count;
  }

  memories(runId: string): Memory[] {
    const rows = this.raw.prepare("SELECT memory_json FROM memories WHERE run_id = ? ORDER BY rowid")
      .all(runId) as Array<{ memory_json: string }>;
    return rows.map((row) => JSON.parse(row.memory_json) as Memory);
  }

  createSave(
    snapshot: SaveSnapshot,
    playerId: string,
    state: EngineState,
    versions: RunVersions,
    resumeEvidence: ResumeEvidence,
    initialStarts?: readonly ResolvedStart[],
    writerEvidence?: WriterEvidence,
  ): void {
    this.raw.prepare(`
      INSERT INTO saves(
        save_id, player_id, run_id, snapshot_json, engine_state_json,
        resume_evidence_json, versions_json, initial_starts_json, writer_evidence_json,
        timeline_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, (
        SELECT timeline_id FROM runs WHERE run_id = ?
      ), ?)
    `).run(
      snapshot.save_id,
      playerId,
      snapshot.run_id,
      JSON.stringify(snapshot),
      JSON.stringify(state),
      JSON.stringify(resumeEvidence),
      JSON.stringify(versions),
      initialStarts === undefined ? null : JSON.stringify(initialStarts),
      writerEvidence === undefined ? null : JSON.stringify(writerEvidence),
      snapshot.run_id,
      snapshot.created_at,
    );
  }

  getSave(saveId: string, playerId: string): SaveSnapshot | undefined {
    const row = this.raw.prepare(`
      SELECT * FROM saves WHERE save_id = ? AND player_id = ?
    `)
      .get(saveId, playerId) as SaveRow | undefined;
    return row === undefined ? undefined : JSON.parse(row.snapshot_json) as SaveSnapshot;
  }

  getSaveState(saveId: string, playerId: string): EngineState | undefined {
    const row = this.raw.prepare(`
      SELECT * FROM saves WHERE save_id = ? AND player_id = ?
    `).get(saveId, playerId) as SaveRow | undefined;
    return row?.engine_state_json === null || row?.engine_state_json === undefined
      ? undefined
      : JSON.parse(row.engine_state_json) as EngineState;
  }

  getSaveResumeEvidence(saveId: string, playerId: string): ResumeEvidence | undefined {
    const row = this.raw.prepare(`
      SELECT * FROM saves WHERE save_id = ? AND player_id = ?
    `).get(saveId, playerId) as SaveRow | undefined;
    return row?.resume_evidence_json === null || row?.resume_evidence_json === undefined
      ? undefined
      : JSON.parse(row.resume_evidence_json) as ResumeEvidence;
  }

  getSaveVersions(saveId: string, playerId: string): RunVersions | undefined {
    const row = this.raw.prepare(`
      SELECT * FROM saves WHERE save_id = ? AND player_id = ?
    `).get(saveId, playerId) as SaveRow | undefined;
    if (row === undefined) return undefined;
    if (row.versions_json !== null && row.versions_json !== "") {
      return JSON.parse(row.versions_json) as RunVersions;
    }
    const snapshot = JSON.parse(row.snapshot_json) as SaveSnapshot;
    return {
      engine_version: snapshot.versions.engine_version,
      ruleset_version: snapshot.versions.ruleset_version,
      content_version: snapshot.versions.content_version,
      scene_template_version: snapshot.versions.scene_template_version ?? snapshot.versions.content_version,
      profile_versions: snapshot.versions.profile_versions ?? profileVersionsFor(snapshot.profiles),
      prompt_template_version: snapshot.versions.prompt_template_version,
      log_template_version: snapshot.versions.log_template_version,
    };
  }

  getSaveInitialStarts(saveId: string, playerId: string): readonly ResolvedStart[] | undefined {
    const row = this.raw.prepare(`
      SELECT * FROM saves WHERE save_id = ? AND player_id = ?
    `).get(saveId, playerId) as SaveRow | undefined;
    if (row === undefined) return undefined;
    return parsedInitialStarts(row.initial_starts_json) ??
      (JSON.parse(row.snapshot_json) as SaveSnapshot).initial_starts;
  }

  getSaveWriterEvidence(saveId: string, playerId: string): WriterEvidence | undefined {
    const row = this.raw.prepare("SELECT * FROM saves WHERE save_id = ? AND player_id = ?")
      .get(saveId, playerId) as SaveRow | undefined;
    return parsedWriterEvidence(row?.writer_evidence_json);
  }

  decisionRecords(runId: string): DramaticDecisionRecord[] {
    const rows = this.raw.prepare(`
      SELECT record_json FROM decision_records WHERE run_id = ?
      ORDER BY segment_index, rowid
    `).all(runId) as Array<{ record_json: string }>;
    return rows.map((row) => JSON.parse(row.record_json) as DramaticDecisionRecord);
  }

  loadSave(
    runId: string,
    state: EngineState,
    snapshot: SaveSnapshot,
    versions: RunVersions,
    initialStarts?: readonly ResolvedStart[],
    writerEvidence?: WriterEvidence,
    decisionOrderHighWater = 0,
    savePointLeaseDecisionIds?: readonly string[],
  ): void {
    const eventRows = eventsWithChainHashes(state.events);
    const transaction = this.raw.transaction(() => {
      const current = this.raw.prepare(`
        SELECT timeline_id, timeline_generation FROM runs WHERE run_id = ?
      `).get(runId) as {
        timeline_id: string;
        timeline_generation: number;
      } | undefined;
      if (current === undefined) throw new Error("Run disappeared while loading a save.");
      const saved = this.raw.prepare(
        "SELECT timeline_id FROM saves WHERE save_id = ?",
      ).get(snapshot.save_id) as { timeline_id: string } | undefined;
      const savedTimelineId = saved?.timeline_id === undefined || saved.timeline_id === ""
        ? current.timeline_id
        : saved.timeline_id;
      const nextGeneration = current.timeline_generation + 1;
      const nextTimelineId = timelineId(runId, nextGeneration);
      this.raw.prepare(`
        UPDATE runs
        SET seed = ?, state_json = ?, timeline_id = ?, timeline_generation = ?,
            versions_json = ?, initial_starts_json = ?, writer_evidence_json = ?,
            writer_started = MAX(writer_started, ?),
            decision_order_high_water = MAX(decision_order_high_water, ?)
        WHERE run_id = ?
      `).run(
        snapshot.seed,
        JSON.stringify(state),
        nextTimelineId,
        nextGeneration,
        JSON.stringify(versions),
        initialStarts === undefined ? null : JSON.stringify(initialStarts),
        writerEvidence === undefined ? null : JSON.stringify(writerEvidence),
        writerEvidence === undefined ? 0 : 1,
        decisionOrderHighWater,
        runId,
      );

      this.raw.prepare("DELETE FROM events WHERE run_id = ?").run(runId);
      const eventInsert = this.raw.prepare(`
        INSERT INTO events(run_id, seq, event_json, chain_hash) VALUES (?, ?, ?, ?)
      `);
      for (const { event, chainHash } of eventRows) {
        eventInsert.run(runId, event.seq, JSON.stringify(event), chainHash);
      }
      this.restoreEventOriginsUnsafe(runId, savedTimelineId, nextTimelineId, eventRows);

      this.raw.prepare("DELETE FROM memories WHERE run_id = ?").run(runId);
      const memoryInsert = this.raw.prepare(`
        INSERT INTO memories(run_id, memory_id, owner_id, memory_json) VALUES (?, ?, ?, ?)
      `);
      for (const memory of state.memories) {
        memoryInsert.run(runId, memory.memory_id, memory.owner_id, JSON.stringify(memory));
      }

      if (savePointLeaseDecisionIds === undefined) {
        this.raw.prepare(`
          UPDATE decisions
          SET status = 'resolved', outcome = 'load_invalidated', outcome_json = 'null'
          WHERE run_id = ? AND status = 'open'
        `).run(runId);
      } else {
        const retainedIds = new Set(savePointLeaseDecisionIds);
        const retainSavePointLease = this.raw.prepare(`
          UPDATE decisions
          SET status = 'resolved', outcome = 'load_invalidated', outcome_json = 'null'
          WHERE run_id = ? AND decision_id = ?
        `);
        for (const decisionId of retainedIds) {
          retainSavePointLease.run(runId, decisionId);
        }
        const openRows = this.raw.prepare(`
          SELECT decision_id FROM decisions WHERE run_id = ? AND status = 'open'
        `).all(runId) as Array<{ decision_id: string }>;
        const discardOpenLease = this.raw.prepare(`
          UPDATE decisions
          SET status = 'resolved', outcome = 'load_discarded', outcome_json = 'null'
          WHERE run_id = ? AND decision_id = ? AND status = 'open'
        `);
        for (const row of openRows) discardOpenLease.run(runId, row.decision_id);

        const invalidatedRows = this.raw.prepare(`
          SELECT decision_id FROM decisions
          WHERE run_id = ? AND status = 'resolved' AND outcome = 'load_invalidated'
        `).all(runId) as Array<{ decision_id: string }>;
        const supersedePriorLease = this.raw.prepare(`
          UPDATE decisions
          SET outcome = 'load_superseded', outcome_json = 'null'
          WHERE run_id = ? AND decision_id = ?
            AND status = 'resolved' AND outcome = 'load_invalidated'
        `);
        for (const row of invalidatedRows) {
          if (!retainedIds.has(row.decision_id)) {
            supersedePriorLease.run(runId, row.decision_id);
          }
        }
      }
      const proposalRows = this.raw.prepare("SELECT proposal_id, result_json FROM proposals WHERE run_id = ?")
        .all(runId) as ProposalResultRow[];
      const deleteProposal = this.raw.prepare("DELETE FROM proposals WHERE run_id = ? AND proposal_id = ?");
      const restoredEvents = new Map(state.events.map((event) => [event.seq, JSON.stringify(event)]));
      for (const row of proposalRows) {
        const result = JSON.parse(row.result_json) as CommitResult;
        if (result.events.some((event) => restoredEvents.get(event.seq) !== JSON.stringify(event))) {
          deleteProposal.run(runId, row.proposal_id);
        }
      }
      this.syncDecisionRecordsUnsafe(runId, writerEvidence);
    });
    transaction();
  }

  importRun(
    runId: string,
    playerId: string,
    seed: string,
    state: EngineState,
    snapshot: SaveSnapshot,
    createdAt: string,
    versions: RunVersions,
    initialStarts?: readonly ResolvedStart[],
    writerEvidence?: WriterEvidence,
    decisionOrderHighWater = 0,
  ): void {
    const eventRows = eventsWithChainHashes(state.events);
    const resumeEvidence = resumeEvidenceFromState(state);
    const transaction = this.raw.transaction(() => {
      this.createRun(
        runId,
        playerId,
        seed,
        state,
        createdAt,
        versions,
        initialStarts,
        "paid",
        writerEvidence,
        decisionOrderHighWater,
      );
      const eventInsert = this.raw.prepare(`
        INSERT INTO events(run_id, seq, event_json, chain_hash) VALUES (?, ?, ?, ?)
      `);
      for (const { event, chainHash } of eventRows) {
        eventInsert.run(runId, event.seq, JSON.stringify(event), chainHash);
      }
      const memoryInsert = this.raw.prepare(`
        INSERT INTO memories(run_id, memory_id, owner_id, memory_json) VALUES (?, ?, ?, ?)
      `);
      for (const memory of state.memories) {
        memoryInsert.run(runId, memory.memory_id, memory.owner_id, JSON.stringify(memory));
      }
      this.createSave(
        snapshot,
        playerId,
        state,
        versions,
        resumeEvidence,
        initialStarts,
        writerEvidence,
      );
    });
    transaction();
  }
}
