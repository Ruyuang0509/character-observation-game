import { randomBytes } from "node:crypto";

import cookie from "@fastify/cookie";
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from "fastify";

import {
  actionProposalValidator,
  commitResultValidator,
  decisionContextValidator,
  errorResponseValidator,
  saveSnapshotValidator,
  validatorFor,
  type AbandonRequest,
  type ActionProposal,
  type AdvanceRequest,
  type AdvanceResponse,
  type BudgetDimension,
  type BudgetLimitsRequest as ContractBudgetLimitsRequest,
  type BudgetLimitsResponse,
  type BudgetPermitRequest as ContractBudgetPermitRequest,
  type BudgetPermitResponse,
  type BudgetReport,
  type BudgetSettlementRequest as ContractBudgetSettlementRequest,
  type BudgetSettlementResponse,
  type BudgetState,
  type CharacterProfile,
  type CommittedEvent,
  type CommitResult,
  type CreateRunRequest,
  type CreateRunResponse,
  type DecisionContext,
  type DecisionRequest,
  type DispatchReceipt,
  type DramaticDecisionRecord,
  type ErrorCode,
  type ErrorResponse,
  type ImportBody,
  type ModelOutput,
  type PendingDecision,
  type PaidDispatch,
  type Position,
  type ReplayStep,
  type ReplayTrace,
  type ResolvedStart,
  type ResumedLegacyEnvelope,
  type RestoreWithEvidence,
  type ResumeEvidence,
  type ResumeStart,
  type RestoreIssue,
  type RunSummary,
  type SaveSnapshot,
  type UsageReport,
  type WorldConfig,
  type WorldState,
} from "@cog/contracts";
import {
  BUILT_IN_PROFILES,
  BUILT_IN_OPENING_HOOK,
  BUILT_IN_WORLD_CONFIG,
  DEFAULT_CREATE_RULESET_VERSION,
  EMPTY_EVENT_CHAIN_HASH,
  SeededRng,
  ResumeEvidenceError,
  RunStartError,
  advance,
  appendReplayDecisionRecord,
  appendReplayStep,
  apply,
  applyFallback,
  canActorDecideNow,
  canonicalJson,
  createBuiltInSample,
  createEngineState,
  createReplayTrace,
  deferBusyPendingDecisions,
  enqueuePendingDecision,
  entityVersion,
  isDecisionStale,
  isDramaticPendingDecision,
  isPerceivedEventStarter,
  linesSinceSnapshot,
  issueDecision,
  isRulesetVersion,
  nextEventChainHash,
  planCompletePendingAllowed,
  personaSetupIssues,
  personaSetupForProfiles,
  readyPendingDecisions,
  replayOpenLeases,
  replayOrderHighWater,
  resumeEvidenceFromState,
  resolveInitialStarts,
  resolvedStartsFromState,
  rebuildEntertainmentTolerance,
  replayPlanCompleteChains,
  sha256,
  stateHash,
  stateFromSnapshotAndResumeEvidence,
  utf8Bytes,
  validateResolvedStarts,
  validateRunProfileReferences,
  withStateHash,
  type CanonicalJsonValue,
  type DecisionRecord,
  type EngineState,
  type InFlightAction,
  type PlanCompleteChainReplay,
  type RulesetVersion,
} from "@cog/engine";
import {
  GameDatabase,
  type BudgetRequestVariant,
  type BudgetReservationRecord,
  type BudgetStatus,
  type DatabaseMigrationHooks,
  type KnownRunVersions,
  type RunVersions,
  type SemanticRepairInstruction,
  type StoredDecision,
  type StoredRun,
  type WriterEvidence,
} from "./database.js";
import { AppError, errorResponse, statusFor } from "./errors.js";

interface ProviderAnthropicBudgetModule {
  readonly ANTHROPIC_FRAMING_TOKEN_ALLOWANCE: number;
  readonly ANTHROPIC_REPAIR_BOUND_VERSION: string;
  readonly PriceTableError: typeof Error;
  readonly computeAnthropicRepairPermitBounds: (input: {
    readonly verified_base_body_byte_length: number;
    readonly max_output_tokens: number;
    readonly rates: {
      readonly input: number;
      readonly output: number;
      readonly cacheRead: number;
      readonly cacheWrite: number;
    };
  }) => {
    readonly input_tokens_upper_bound: number;
    readonly total_tokens_upper_bound: number;
    readonly cost_upper_bound_nanos: number;
  };
  readonly computeAnthropicRequestBounds: (input: {
    readonly body_byte_length: number;
    readonly max_output_tokens: number;
    readonly rates: {
      readonly input: number;
      readonly output: number;
      readonly cacheRead: number;
      readonly cacheWrite: number;
    };
  }) => {
    readonly input_tokens_upper_bound: number;
    readonly total_tokens_upper_bound: number;
    readonly cost_upper_bound_nanos: number;
  };
  readonly priceForBound: (model: string, inputTokensUpperBound: number) => {
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
  };
  readonly buildAnthropicRequest: (
    context: DecisionContext,
    repair?: { readonly kind: string; readonly details: readonly string[] },
  ) => {
    readonly model: string;
    readonly max_tokens: number;
    readonly messages: readonly {
      readonly role: "user";
      readonly content: string;
    }[];
    readonly [key: string]: unknown;
  };
  readonly freezeAnthropicRequest: (request: {
    readonly model: string;
    readonly max_tokens: number;
    readonly messages: readonly {
      readonly role: "user";
      readonly content: string;
    }[];
    readonly [key: string]: unknown;
  }) => Promise<{
    readonly body_digest: string;
    readonly body_byte_length: number;
  }>;
}

// Keep the server coupled to the provider's exported pure budget functions,
// but do not make downstream @cog/server consumers type-check the provider's
// unrelated adapter modules through its source-only workspace export.
const providerBudgetModuleSpecifier: string = "@cog/provider-anthropic";
const {
  ANTHROPIC_FRAMING_TOKEN_ALLOWANCE,
  ANTHROPIC_REPAIR_BOUND_VERSION,
  PriceTableError,
  buildAnthropicRequest,
  computeAnthropicRepairPermitBounds,
  computeAnthropicRequestBounds,
  freezeAnthropicRequest,
  priceForBound,
} = await import(providerBudgetModuleSpecifier) as ProviderAnthropicBudgetModule;

export interface ServerClock {
  now(): Date;
}

export interface ServerOptions {
  readonly databasePath?: string;
  readonly databaseMigrationHooks?: DatabaseMigrationHooks;
  readonly clock?: ServerClock;
  readonly leaseSeconds?: number;
  readonly decisionGraceTicks?: number;
  readonly maxModelCalls?: number;
  /** Present only while the paid-dispatch capability is negotiated for newly issued leases. */
  readonly semanticAttemptLimit?: number;
  /** Test-only determinism seam; production callers normally use secure random ids. */
  readonly idFactory?: (prefix: "run" | "dec" | "prp" | "sav" | "req" | "ply" | "ses") => string;
  readonly budgetLimits?: {
    readonly maxCalls?: number;
    readonly maxUsd?: number;
    readonly maxTokens?: number;
  };
}

export type CogServer = FastifyInstance & { readonly gameDatabase: GameDatabase };

type CreateRunBody = CreateRunRequest;

type BudgetPermitRequest = Omit<
  ContractBudgetPermitRequest,
  "dispatch" | "request_variant" | "retry_of_request_id"
> & {
  readonly dispatch: PaidDispatch | null;
  readonly request_variant: BudgetRequestVariant;
  readonly retry_of_request_id: string | null;
};

type BudgetLimitsRequest = ContractBudgetLimitsRequest;
type BudgetSettlementRequest = ContractBudgetSettlementRequest;

const SESSION_COOKIE = "cog_session";
const DEFAULT_SEED = "5f2c9a7e13b40d68";
const ENGINE_VERSION = "0.1.0";
const PROMPT_TEMPLATE_VERSION = "pt_char_action.1";
const LOG_TEMPLATE_VERSION = "lt_zh_tw.1";
const PORTABLE_SAVE_LIMIT_BYTES = 1_048_576;
const createRunResponseValidator = validatorFor<CreateRunResponse>("CreateRunResponse");
const NANOS_PER_USD = 1_000_000_000;
const DEFAULT_BUDGET_MAX_CALLS = 600;
const DEFAULT_BUDGET_MAX_USD = 0.5;
const DEFAULT_BUDGET_MAX_TOKENS = 2_000_000;
const SERVER_PRICE_TABLE_VERSION = "anthropic-2026-12-05";
const SERVER_MODEL = "claude-haiku-5-5";
const ROUTINE_MAX_OUTPUT_TOKENS = 400;
const KEY_MAX_OUTPUT_TOKENS = 1_500;
const PROVIDER_PROMPT_OVERHEAD_BYTES = ANTHROPIC_FRAMING_TOKEN_ALLOWANCE;
const DISPATCH_BOUND_VERSION = ANTHROPIC_REPAIR_BOUND_VERSION;
const TRUNCATION_REPAIR =
  "The previous output was cut off at the token limit and could not be parsed. " +
  "Return only one complete JSON object matching the response format, keeping every text field short.";

function skipJsonWhitespace(raw: string, start: number): number {
  let index = start;
  while (index < raw.length && /\s/u.test(raw[index] ?? "")) index += 1;
  return index;
}

function parseJsonStringAt(raw: string, start: number): { readonly value: string; readonly end: number } {
  if (raw[start] !== '"') throw new SyntaxError("Expected a JSON string.");
  let index = start + 1;
  while (index < raw.length) {
    const character = raw[index];
    if (character === '"') {
      const end = index + 1;
      return { value: JSON.parse(raw.slice(start, end)) as string, end };
    }
    if (character === "\\") index += 1;
    index += 1;
  }
  throw new SyntaxError("Unterminated JSON string.");
}

function skipJsonValueAt(raw: string, start: number): number {
  let index = skipJsonWhitespace(raw, start);
  const character = raw[index];
  if (character === '"') return parseJsonStringAt(raw, index).end;
  if (character === "{") {
    index = skipJsonWhitespace(raw, index + 1);
    if (raw[index] === "}") return index + 1;
    while (index < raw.length) {
      const key = parseJsonStringAt(raw, index);
      index = skipJsonWhitespace(raw, key.end);
      if (raw[index] !== ":") throw new SyntaxError("Expected a JSON object separator.");
      index = skipJsonWhitespace(raw, skipJsonValueAt(raw, index + 1));
      if (raw[index] === "}") return index + 1;
      if (raw[index] !== ",") throw new SyntaxError("Expected a JSON object delimiter.");
      index = skipJsonWhitespace(raw, index + 1);
    }
  }
  if (character === "[") {
    index = skipJsonWhitespace(raw, index + 1);
    if (raw[index] === "]") return index + 1;
    while (index < raw.length) {
      index = skipJsonWhitespace(raw, skipJsonValueAt(raw, index));
      if (raw[index] === "]") return index + 1;
      if (raw[index] !== ",") throw new SyntaxError("Expected a JSON array delimiter.");
      index = skipJsonWhitespace(raw, index + 1);
    }
  }
  const primitive = /^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/u
    .exec(raw.slice(index));
  if (primitive === null) throw new SyntaxError("Expected a JSON value.");
  return index + primitive[0].length;
}

function jsonNumberLiteral(raw: string, property: string): string | undefined {
  let index = skipJsonWhitespace(raw, 0);
  if (raw[index] !== "{") return undefined;
  index = skipJsonWhitespace(raw, index + 1);
  let literal: string | undefined;
  while (index < raw.length && raw[index] !== "}") {
    const key = parseJsonStringAt(raw, index);
    index = skipJsonWhitespace(raw, key.end);
    if (raw[index] !== ":") return undefined;
    const valueStart = skipJsonWhitespace(raw, index + 1);
    if (key.value === property) {
      literal = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/u
        .exec(raw.slice(valueStart))?.[0];
    }
    index = skipJsonWhitespace(raw, skipJsonValueAt(raw, valueStart));
    if (raw[index] === ",") index = skipJsonWhitespace(raw, index + 1);
    else if (raw[index] !== "}") return undefined;
  }
  return literal;
}

function usdLiteralToNanos(literal: string): number {
  const match = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(literal);
  if (match === null || match[1] === "-") throw new RangeError("Invalid USD literal.");
  const fraction = match[3] ?? "";
  const coefficientText = (match[2] ?? "0") + fraction;
  const significantCoefficient = coefficientText.replace(/^0+/u, "");
  if (significantCoefficient === "") return 0;
  const coefficient = BigInt(significantCoefficient);
  const exponent = Number(match[4] ?? "0");
  if (!Number.isSafeInteger(exponent)) throw new RangeError("USD exponent is out of range.");
  const power = exponent - fraction.length + 9;
  let nanos: bigint;
  if (power >= 0) {
    if (power > 30) throw new RangeError("USD amount is out of range.");
    nanos = coefficient * 10n ** BigInt(power);
  } else {
    const divisorPower = -power;
    if (divisorPower > significantCoefficient.length) return 0;
    const divisor = 10n ** BigInt(divisorPower);
    const quotient = coefficient / divisor;
    const remainder = coefficient % divisor;
    nanos = quotient + (remainder * 2n >= divisor ? 1n : 0n);
  }
  const result = Number(nanos);
  if (!Number.isSafeInteger(result)) throw new RangeError("USD amount is out of range.");
  return result;
}

const HISTORICAL_PRICE_TABLES: Readonly<Record<string, Readonly<Record<string, {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}>>>> = {
  [SERVER_PRICE_TABLE_VERSION]: {
    "claude-haiku-5-5": { input: 100, output: 500, cacheRead: 10, cacheWrite: 125 },
    "claude-sonnet-5-5": { input: 2_000, output: 10_000, cacheRead: 100, cacheWrite: 2_500 },
  },
};

function randomId(prefix: "run" | "dec" | "prp" | "sav" | "req" | "ply" | "ses"): string {
  return prefix + "_" + randomBytes(10).toString("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unknownField(errors: readonly { readonly keyword?: string }[] | null | undefined): boolean {
  return errors?.some((error) => error.keyword === "additionalProperties") ?? false;
}

function validateBody<T>(name: Parameters<typeof validatorFor>[0], value: unknown): T {
  const validator = validatorFor<T>(name);
  if (validator(value)) return value;
  throw new AppError(unknownField(validator.errors) ? "UNKNOWN_FIELD" : "SCHEMA_INVALID");
}

function validatedResponse<T>(
  name: Parameters<typeof validatorFor>[0],
  value: T,
): T {
  const validator = validatorFor<T>(name);
  if (!validator(value)) throw selfCheckFailure(String(name), validator.errors);
  return value;
}

function validateCreateRun(value: unknown): CreateRunBody {
  return validateBody<CreateRunRequest>("CreateRunRequest", value);
}

function finiteInteger(value: unknown, maximum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= maximum;
}

function validateBudgetPermit(value: unknown): BudgetPermitRequest {
  const parsed = validateBody<ContractBudgetPermitRequest>("BudgetPermitRequest", value);
  const requestVariant = parsed.request_variant ?? "initial";
  const retryOfRequestId = parsed.retry_of_request_id ?? null;
  return {
    ...parsed,
    dispatch: parsed.dispatch ?? null,
    request_variant: requestVariant,
    retry_of_request_id: retryOfRequestId,
  };
}

function validateBudgetLimits(value: unknown): BudgetLimitsRequest {
  return validateBody<BudgetLimitsRequest>("BudgetLimitsRequest", value);
}

function validateBudgetSettlement(value: unknown): BudgetSettlementRequest {
  return validateBody<BudgetSettlementRequest>("BudgetSettlementRequest", value);
}

function permitRequestMatchesStoredWriter(
  record: BudgetReservationRecord,
  body: BudgetPermitRequest,
  currentHash: string,
): boolean {
  if (record.requestHash === currentHash) return true;
  if (body.dispatch !== null) return false;
  const { dispatch: _dispatch, ...legacyBody } = body;
  return record.requestHash === proposalHash(legacyBody);
}

function settlementHashForStoredWriter(
  record: BudgetReservationRecord,
  body: BudgetSettlementRequest,
): string {
  const current = proposalHash(body);
  if (record.settlementHash === null || body.status !== "usage_unknown") return current;
  const legacy = proposalHash({
    ...body,
    input_tokens: 0,
    output_tokens: 0,
    cache_read_input_tokens: 0,
    cache_write_input_tokens: 0,
  });
  return record.settlementHash === legacy ? legacy : current;
}

function priceForModel(
  model: string,
  priceTableVersion = SERVER_PRICE_TABLE_VERSION,
  inputTokensUpperBound = 0,
): {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
} {
  if (priceTableVersion === SERVER_PRICE_TABLE_VERSION) {
    try {
      const price = priceForBound(model, inputTokensUpperBound);
      return {
        input: Math.ceil(price.input * 1_000),
        output: Math.ceil(price.output * 1_000),
        cacheRead: Math.ceil(price.cacheRead * 1_000),
        cacheWrite: Math.ceil(price.cacheWrite * 1_000),
      };
    } catch (error) {
      if (!(error instanceof PriceTableError)) throw error;
      throw new AppError("VERSION_UNSUPPORTED");
    }
  }
  const table = HISTORICAL_PRICE_TABLES[priceTableVersion];
  if (table === undefined) throw new AppError("VERSION_UNSUPPORTED");
  const prefix = Object.keys(table)
    .sort((left, right) => right.length - left.length)
    .find((candidate) => model.startsWith(candidate));
  const price = prefix === undefined ? undefined : table[prefix];
  if (price === undefined) throw new AppError("VERSION_UNSUPPORTED");
  return price;
}

function historicalPriceForModel(
  model: string,
  priceTableVersion: string,
  inputTokensUpperBound: number,
  writerVersion: string,
): ReturnType<typeof priceForModel> | undefined {
  if (writerVersion === "") {
    const table = HISTORICAL_PRICE_TABLES[priceTableVersion];
    const prefix = table === undefined
      ? undefined
      : Object.keys(table)
        .sort((left, right) => right.length - left.length)
        .find((candidate) => model.startsWith(candidate));
    const historical = prefix === undefined ? undefined : table?.[prefix];
    if (historical !== undefined) return historical;
  }
  try {
    return priceForModel(model, priceTableVersion, inputTokensUpperBound);
  } catch (error) {
    if (error instanceof AppError && error.code === "VERSION_UNSUPPORTED") return undefined;
    throw error;
  }
}

interface AuthoritativeBudgetRequest {
  readonly model: string;
  readonly priceTableVersion: string;
  readonly requestVariant: BudgetRequestVariant;
  readonly retryOfRequestId: string | null;
  readonly inputTokensUpperBound: number;
  readonly maxOutputTokens: number;
  readonly reservedUsdNanos: number;
  readonly reservedTokens: number;
  readonly price: ReturnType<typeof priceForModel>;
  readonly dispatch: PaidDispatch | null;
}

async function frozenVerifiedBase(
  decision: StoredDecision,
  requestVariant: BudgetRequestVariant = "initial",
): Promise<{
  readonly bodyDigest: string;
  readonly bodyByteLength: number;
  readonly maxOutputTokens: number;
}> {
  const initial = buildAnthropicRequest(decision.context);
  const providerRequest = requestVariant === "truncation_retry"
    ? {
        ...initial,
        max_tokens: initial.max_tokens * 2,
        messages: [
          ...initial.messages,
          { role: "user" as const, content: TRUNCATION_REPAIR },
        ],
      }
    : initial;
  const frozen = await freezeAnthropicRequest(providerRequest);
  return {
    bodyDigest: frozen.body_digest,
    bodyByteLength: frozen.body_byte_length,
    maxOutputTokens: providerRequest.max_tokens,
  };
}

async function authoritativeBudgetRequest(
  decision: StoredDecision,
  request: BudgetPermitRequest,
  parent: BudgetReservationRecord | undefined,
): Promise<AuthoritativeBudgetRequest> {
  const model = SERVER_MODEL;
  const priceTableVersion = SERVER_PRICE_TABLE_VERSION;
  const initialMaxOutputTokens = decision.reason === "thread_beat"
    ? KEY_MAX_OUTPUT_TOKENS
    : ROUTINE_MAX_OUTPUT_TOKENS;
  if (request.dispatch !== null && request.request_variant === "provider_retry") {
    if (parent?.dispatch === null || parent === undefined ||
        parent.dispatch.body_digest !== request.dispatch.body_digest) {
      throw new AppError("IDEMPOTENCY_CONFLICT");
    }
    if (request.input_tokens_upper_bound !== parent.inputTokensUpperBound ||
        request.max_output_tokens !== parent.maxOutputTokens) {
      throw new AppError("SCHEMA_INVALID");
    }
    return {
      model: parent.model,
      priceTableVersion: parent.priceTableVersion,
      requestVariant: request.request_variant,
      retryOfRequestId: request.retry_of_request_id,
      inputTokensUpperBound: parent.inputTokensUpperBound,
      maxOutputTokens: parent.maxOutputTokens,
      reservedUsdNanos: parent.reservedUsdNanos,
      reservedTokens: parent.inputTokensUpperBound + parent.maxOutputTokens,
      price: {
        input: parent.inputPriceNanos,
        output: parent.outputPriceNanos,
        cacheRead: parent.cacheReadPriceNanos,
        cacheWrite: parent.cacheWritePriceNanos,
      },
      dispatch: request.dispatch,
    };
  }

  if (request.dispatch === null) {
    const bodyByteLength = utf8Bytes(canonicalJson(
      decision.context as unknown as CanonicalJsonValue,
    )).length + (request.request_variant === "truncation_retry"
      ? utf8Bytes(TRUNCATION_REPAIR).length
      : 0);
    const maxOutputTokens = request.request_variant === "truncation_retry"
      ? initialMaxOutputTokens * 2
      : initialMaxOutputTokens;
    const inputTokensUpperBound = bodyByteLength + PROVIDER_PROMPT_OVERHEAD_BYTES;
    const price = priceForModel(model, priceTableVersion, inputTokensUpperBound);
    const bounds = computeAnthropicRequestBounds({
      body_byte_length: bodyByteLength,
      max_output_tokens: maxOutputTokens,
      rates: {
        input: price.input / 1_000,
        output: price.output / 1_000,
        cacheRead: price.cacheRead / 1_000,
        cacheWrite: price.cacheWrite / 1_000,
      },
    });
    return {
      model,
      priceTableVersion,
      requestVariant: request.request_variant,
      retryOfRequestId: request.retry_of_request_id,
      inputTokensUpperBound: bounds.input_tokens_upper_bound,
      maxOutputTokens,
      reservedUsdNanos: bounds.cost_upper_bound_nanos,
      reservedTokens: bounds.total_tokens_upper_bound,
      price,
      dispatch: null,
    };
  }

  const verifiedBase = await frozenVerifiedBase(decision, request.request_variant);
  const maxOutputTokens = verifiedBase.maxOutputTokens;
  if (request.max_output_tokens !== maxOutputTokens) throw new AppError("SCHEMA_INVALID");

  if (request.dispatch.semantic_attempt === 1) {
    if (request.dispatch.body_digest !== verifiedBase.bodyDigest) {
      throw new AppError("IDEMPOTENCY_CONFLICT");
    }
    const expectedInputTokensUpperBound = verifiedBase.bodyByteLength
      + PROVIDER_PROMPT_OVERHEAD_BYTES;
    if (request.input_tokens_upper_bound !== expectedInputTokensUpperBound) {
      throw new AppError("SCHEMA_INVALID");
    }
    const price = priceForModel(model, priceTableVersion, expectedInputTokensUpperBound);
    const bounds = computeAnthropicRequestBounds({
      body_byte_length: verifiedBase.bodyByteLength,
      max_output_tokens: maxOutputTokens,
      rates: {
        input: price.input / 1_000,
        output: price.output / 1_000,
        cacheRead: price.cacheRead / 1_000,
        cacheWrite: price.cacheWrite / 1_000,
      },
    });
    return {
      model,
      priceTableVersion,
      requestVariant: request.request_variant,
      retryOfRequestId: request.retry_of_request_id,
      inputTokensUpperBound: bounds.input_tokens_upper_bound,
      maxOutputTokens,
      reservedUsdNanos: bounds.cost_upper_bound_nanos,
      reservedTokens: bounds.total_tokens_upper_bound,
      price,
      dispatch: request.dispatch,
    };
  }

  const unpricedRepairBounds = computeAnthropicRepairPermitBounds({
    verified_base_body_byte_length: verifiedBase.bodyByteLength,
    max_output_tokens: maxOutputTokens,
    rates: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  });
  if (request.input_tokens_upper_bound > unpricedRepairBounds.input_tokens_upper_bound) {
    throw new AppError("SCHEMA_INVALID");
  }
  const inputTokensUpperBound = unpricedRepairBounds.input_tokens_upper_bound;
  const price = priceForModel(model, priceTableVersion, inputTokensUpperBound);
  const bounds = computeAnthropicRepairPermitBounds({
    verified_base_body_byte_length: verifiedBase.bodyByteLength,
    max_output_tokens: maxOutputTokens,
    rates: {
      input: price.input / 1_000,
      output: price.output / 1_000,
      cacheRead: price.cacheRead / 1_000,
      cacheWrite: price.cacheWrite / 1_000,
    },
  });
  return {
    model,
    priceTableVersion,
    requestVariant: request.request_variant,
    retryOfRequestId: request.retry_of_request_id,
    inputTokensUpperBound: bounds.input_tokens_upper_bound,
    maxOutputTokens,
    reservedUsdNanos: bounds.cost_upper_bound_nanos,
    reservedTokens: bounds.total_tokens_upper_bound,
    price,
    dispatch: request.dispatch,
  };
}

function paidDispatchCauseId(
  database: GameDatabase,
  run: StoredRun,
  decision: StoredDecision,
): string {
  let sourceEventChainHash = EMPTY_EVENT_CHAIN_HASH;
  for (const event of run.state.events) {
    sourceEventChainHash = nextEventChainHash(
      sourceEventChainHash,
      event as unknown as CanonicalJsonValue,
    );
    if (event.event_id === decision.sourceEventId) break;
  }
  const origin = decision.sourceEventId === null
    ? undefined
    : database.eventOrigin(run.runId, decision.sourceEventId, sourceEventChainHash);
  return proposalHash({
    original_run_id: run.runId,
    source_timeline_id: origin?.timelineId ?? decision.timelineId,
    source_event_chain_hash: origin?.chainHash ?? sourceEventChainHash,
    actor_id: decision.actorId,
    reason: decision.reason,
  });
}

function proposalRepairEvidence(
  database: GameDatabase,
  run: StoredRun,
  decision: StoredDecision,
  repair: SemanticRepairInstruction,
): {
  readonly causeId: string;
  readonly semanticAttempt: number;
  readonly repair: SemanticRepairInstruction;
} | undefined {
  const limit = decision.context.semantic_attempt_limit;
  if (limit === undefined) return undefined;
  const causeId = paidDispatchCauseId(database, run, decision);
  const parent = database.budgetRequests(run.runId)
    .filter((entry) => entry.dispatch?.cause_id === causeId)
    .sort((left, right) =>
      (right.dispatch?.semantic_attempt ?? 0) - (left.dispatch?.semantic_attempt ?? 0) ||
      (right.dispatch?.transport_order ?? 0) - (left.dispatch?.transport_order ?? 0))[0];
  const semanticAttempt = parent?.dispatch?.semantic_attempt;
  if ((parent?.receiptOutcome !== "complete" && parent?.receiptOutcome !== null) ||
      semanticAttempt === undefined ||
      semanticAttempt >= limit) return undefined;
  return { causeId, semanticAttempt: semanticAttempt + 1, repair };
}

function recordProposalRepair(
  database: GameDatabase,
  run: StoredRun,
  decision: StoredDecision,
  repair: SemanticRepairInstruction,
): void {
  const evidence = proposalRepairEvidence(database, run, decision, repair);
  if (evidence === undefined) return;
  database.recordSemanticRepair(
    run.runId,
    evidence.causeId,
    evidence.semanticAttempt,
    evidence.repair,
  );
}

async function nextBudgetReservationsForDecision(
  database: GameDatabase,
  run: StoredRun,
  decision: StoredDecision,
): Promise<AuthoritativeBudgetRequest[]> {
  const negotiated = decision.context.semantic_attempt_limit !== undefined;
  const causeId = negotiated ? paidDispatchCauseId(database, run, decision) : undefined;
  const allRequests = database.budgetRequests(run.runId);
  const requests = negotiated && causeId !== undefined
    ? allRequests.filter((entry) => entry.dispatch?.cause_id === causeId)
    : allRequests.filter((entry) => entry.decisionId === decision.decisionId);
  const childRequestIds = new Set(
    requests.flatMap((entry) => entry.retryOfRequestId === null ? [] : [entry.retryOfRequestId]),
  );
  const leaves = requests.filter((entry) => !childRequestIds.has(entry.requestId));
  const latestSemanticAttempt = negotiated && causeId !== undefined
    ? Math.max(
        0,
        ...requests
          .filter((entry) => entry.dispatch?.cause_id === causeId)
          .map((entry) => entry.dispatch?.semantic_attempt ?? 0),
      )
    : 0;
  const planningLeaves = negotiated && causeId !== undefined
    ? leaves.filter((entry) =>
        entry.dispatch?.cause_id === causeId &&
        entry.dispatch.semantic_attempt === latestSemanticAttempt)
    : leaves;

  const authorize = async (
    requestVariant: BudgetRequestVariant,
    parent: BudgetReservationRecord | undefined,
    semanticAttempt: number,
  ): Promise<AuthoritativeBudgetRequest> => {
    let inputTokensUpperBound = 0;
    let maxOutputTokens = decision.reason === "thread_beat"
      ? KEY_MAX_OUTPUT_TOKENS
      : ROUTINE_MAX_OUTPUT_TOKENS;
    let bodyDigest = parent?.dispatch?.body_digest ?? "sha256:" + "0".repeat(64);
    if (requestVariant === "truncation_retry") maxOutputTokens *= 2;

    if (negotiated && requestVariant === "provider_retry") {
      if (parent?.dispatch === null || parent === undefined) {
        throw new AppError("IDEMPOTENCY_CONFLICT");
      }
      inputTokensUpperBound = parent.inputTokensUpperBound;
      maxOutputTokens = parent.maxOutputTokens;
      bodyDigest = parent.dispatch.body_digest;
    } else if (negotiated && semanticAttempt === 1) {
      const frozenBase = await frozenVerifiedBase(decision, requestVariant);
      inputTokensUpperBound = frozenBase.bodyByteLength + PROVIDER_PROMPT_OVERHEAD_BYTES;
      maxOutputTokens = frozenBase.maxOutputTokens;
      bodyDigest = frozenBase.bodyDigest;
    }

    const dispatch: PaidDispatch | null = negotiated
      ? {
          cause_id: causeId as string,
          semantic_attempt: semanticAttempt,
          transport_order: parent === undefined ? 1 : (parent.dispatch?.transport_order ?? 0) + 1,
          body_digest: bodyDigest,
        }
      : null;
    return authoritativeBudgetRequest(decision, {
      schema_version: "cog.v1",
      decision_id: decision.decisionId,
      model: SERVER_MODEL,
      price_table_version: SERVER_PRICE_TABLE_VERSION,
      request_variant: requestVariant,
      retry_of_request_id: parent?.requestId ?? null,
      input_tokens_upper_bound: inputTokensUpperBound,
      max_output_tokens: maxOutputTokens,
      dispatch,
    }, parent);
  };

  if (requests.length === 0) return [await authorize("initial", undefined, 1)];

  const next: AuthoritativeBudgetRequest[] = [];
  for (const parent of planningLeaves) {
    const semanticAttempt = parent.dispatch?.semantic_attempt ?? 1;
    if (parent.receiptOutcome === "max_tokens") {
      const truncationUsed = negotiated && requests.some((entry) =>
        entry.dispatch?.semantic_attempt === semanticAttempt &&
        entry.requestVariant === "truncation_retry");
      if (truncationUsed) {
        if (semanticAttempt < (decision.context.semantic_attempt_limit ?? 0)) {
          next.push(await authorize("initial", undefined, semanticAttempt + 1));
        }
      } else {
        next.push(await authorize("truncation_retry", parent, semanticAttempt));
      }
    } else if (parent.receiptOutcome === "rate_limited" ||
        parent.receiptOutcome === "overloaded") {
      next.push(await authorize("provider_retry", parent, semanticAttempt));
    } else if (negotiated && (
        parent.receiptOutcome === "invalid_output" ||
        parent.receiptOutcome === "complete" && causeId !== undefined &&
          database.semanticRepair(run.runId, causeId, semanticAttempt + 1) !== undefined
      ) && semanticAttempt < (decision.context.semantic_attempt_limit ?? 0)) {
      next.push(await authorize("initial", undefined, semanticAttempt + 1));
    }
  }
  return next;
}

function actualRequestCostNanos(
  request: Extract<BudgetSettlementRequest, { readonly status: "settled" }>,
  reservation: BudgetReservationRecord,
): number | null {
  if (reservation.pricingRateSource === "unverified") return null;
  const value = request.input_tokens * reservation.inputPriceNanos +
    request.output_tokens * reservation.outputPriceNanos +
    request.cache_read_input_tokens * reservation.cacheReadPriceNanos +
    request.cache_write_input_tokens * reservation.cacheWritePriceNanos;
  if (!Number.isSafeInteger(value)) throw new AppError("SCHEMA_INVALID");
  return value;
}

function legacyUsageCostNanos(usage: UsageReport): number {
  const price = priceForModel(SERVER_MODEL, SERVER_PRICE_TABLE_VERSION);
  return usage.input_tokens * price.input +
    usage.output_tokens * price.output +
    (usage.cache_read_input_tokens ?? 0) * price.cacheRead +
    (usage.cache_write_input_tokens ?? 0) * price.cacheWrite;
}

function usd(nanos: number): number {
  return nanos / NANOS_PER_USD;
}

function budgetResponse(status: BudgetStatus): BudgetState {
  return {
    limits: { calls: status.maxCalls, usd: usd(status.maxUsdNanos), tokens: status.maxTokens },
    used: {
      calls: status.usedCalls,
      settled_usd: usd(status.settledUsdNanos),
      reserved_usd: usd(status.reservedUsdNanos),
      settled_tokens: status.settledTokens,
      reserved_tokens: status.reservedTokens,
    },
    available: {
      calls: status.availableCalls,
      usd: usd(status.availableUsdNanos),
      tokens: status.availableTokens,
    },
    thresholds: {
      warning_limits: [...status.warningLimits],
      exhausted_limits: [...status.exhaustedLimits],
      hard_stopped: status.hardStopped,
      awaiting_resume: status.awaitingResume,
      waiting_for_settlement: status.waitingForSettlement,
    },
  };
}

function validateBudgetRequestId(value: string): void {
  if (!/^[a-z0-9][a-z0-9._:-]{7,99}$/u.test(value)) throw new AppError("SCHEMA_INVALID");
}

function permitResponse(
  requestId: string,
  decisionId: string,
  authorization: AuthoritativeBudgetRequest,
  status: BudgetStatus,
): BudgetPermitResponse {
  return {
    schema_version: "cog.v1",
    status: "reserved",
    dispatch_authorized: true,
    request_id: requestId,
    decision_id: decisionId,
    reserved_calls: 1,
    reserved_usd: usd(authorization.reservedUsdNanos),
    reserved_tokens: authorization.reservedTokens,
    authorization: {
      ...(authorization.dispatch === null ? {} : { dispatch: authorization.dispatch }),
      model: authorization.model,
      price_table_version: authorization.priceTableVersion,
      request_variant: authorization.requestVariant,
      retry_of_request_id: authorization.retryOfRequestId,
      input_tokens_upper_bound: authorization.inputTokensUpperBound,
      max_output_tokens: authorization.maxOutputTokens,
    },
    remaining_calls: status.availableCalls,
    remaining_usd: usd(status.availableUsdNanos),
    budget: budgetResponse(status),
  };
}

function replayedPermitResponse(
  record: BudgetReservationRecord,
  status: BudgetStatus,
): BudgetPermitResponse {
  return {
    schema_version: "cog.v1",
    status: record.state === "reserved" ? "dispatch_claimed" : record.state,
    dispatch_authorized: false,
    request_id: record.requestId,
    decision_id: record.decisionId,
    reserved_calls: 1,
    reserved_usd: usd(record.reservedUsdNanos),
    reserved_tokens: record.inputTokensUpperBound + record.maxOutputTokens,
    authorization: {
      ...(record.dispatch === null ? {} : { dispatch: record.dispatch }),
      model: record.model,
      price_table_version: record.priceTableVersion,
      request_variant: record.requestVariant,
      retry_of_request_id: record.retryOfRequestId,
      input_tokens_upper_bound: record.inputTokensUpperBound,
      max_output_tokens: record.maxOutputTokens,
    },
    remaining_calls: status.availableCalls,
    remaining_usd: usd(status.availableUsdNanos),
    budget: budgetResponse(status),
  };
}

function settlementResponse(
  record: BudgetReservationRecord,
  status: BudgetStatus,
): BudgetSettlementResponse {
  return {
    schema_version: "cog.v1",
    status: record.state === "settled" ? "settled" : "usage_unknown",
    request_id: record.requestId,
    decision_id: record.decisionId,
    pricing_evidence: {
      price_table_version: record.priceTableVersion,
      rate_source: record.pricingRateSource,
      token_source: record.pricingTokenSource,
    },
    reserved_usd: usd(record.reservedUsdNanos),
    actual_usd: record.actualUsdNanos === null ? null : usd(record.actualUsdNanos),
    released_usd: record.actualUsdNanos === null
      ? 0
      : usd(Math.max(0, record.reservedUsdNanos - record.actualUsdNanos)),
    overrun_usd: record.actualUsdNanos === null
      ? 0
      : usd(Math.max(0, record.actualUsdNanos - record.reservedUsdNanos)),
    remaining_calls: status.availableCalls,
    remaining_usd: usd(status.availableUsdNanos),
    budget: budgetResponse(status),
  };
}

function usesBuiltInInitializer(
  body: Pick<CreateRunBody, "world_config" | "profiles">,
): boolean {
  const builtInIds = new Set(BUILT_IN_PROFILES.map((profile) => profile.character_id));
  const sceneTemplateVersion = body.world_config.scene_template_version ?? body.world_config.content_version;
  return body.world_config.world_id === BUILT_IN_WORLD_CONFIG.world_id &&
    body.world_config.scene.scene_id === BUILT_IN_WORLD_CONFIG.scene.scene_id &&
    sceneTemplateVersion === (BUILT_IN_WORLD_CONFIG.scene_template_version ?? BUILT_IN_WORLD_CONFIG.content_version) &&
    body.profiles.length === BUILT_IN_PROFILES.length &&
    body.profiles.every((profile) => builtInIds.has(profile.character_id));
}

function createLegacyInitialState(
  body: CreateRunBody,
  runId: string,
  seed: string,
  rulesetVersion: RulesetVersion = DEFAULT_CREATE_RULESET_VERSION,
  personaSetup?: NonNullable<EngineState["personaSetup"]>,
): EngineState {
  if (usesBuiltInInitializer(body)) {
    const sealedSetup = rulesetVersion === "rs_m7.1"
      ? personaSetup ?? personaSetupForProfiles(body.profiles, BUILT_IN_OPENING_HOOK)
      : undefined;
    const sample = createBuiltInSample(seed, rulesetVersion, {
      startTick: body.world_config.time.start_tick,
      ...(sealedSetup === undefined ? {} : { personaSetup: sealedSetup }),
    });
    return withStateHash({
      ...sample,
      worldConfig: body.world_config,
      profiles: body.profiles,
      world: { ...sample.world, run_id: runId },
    });
  }

  const firstLocation = body.world_config.scene.locations[0];
  if (firstLocation === undefined) throw new AppError("SCHEMA_INVALID");
  const blocked = new Set(body.world_config.scene.grid.blocked_tiles.map((position) => position.x + "," + position.y));
  const positions: Array<{ x: number; y: number }> = [];
  for (let y = firstLocation.bounds.y; y < firstLocation.bounds.y + firstLocation.bounds.h; y += 1) {
    for (let x = firstLocation.bounds.x; x < firstLocation.bounds.x + firstLocation.bounds.w; x += 1) {
      if (!blocked.has(x + "," + y)) positions.push({ x, y });
    }
  }
  if (positions.length < body.profiles.length) throw new AppError("SCHEMA_INVALID");
  const characters = body.profiles.map((profile, index) => ({
    character_id: profile.character_id,
    entity_version: 1,
    status: "active" as const,
    location_id: firstLocation.location_id,
    position: positions[index] ?? { x: firstLocation.bounds.x, y: firstLocation.bounds.y },
    current_action: null,
    needs: { hunger: 40, energy: 40, social: 40, fun: 40 },
    mood: { valence: 0, arousal: 30, label: "calm" as const },
    inventory: [],
    short_term_intent: null,
    conversation_id: null,
  }));
  return createEngineState({
    worldConfig: body.world_config,
    profiles: body.profiles,
    runId,
    seed,
    characters: characters as WorldState["characters"],
    itemHolders: Object.fromEntries(body.world_config.items.map((item) => [
      item.item_id,
      { kind: "location" as const, id: firstLocation.location_id },
    ])),
    rulesetVersion,
    ...(personaSetup === undefined ? {} : { personaSetup }),
  });
}

interface InitialRunState {
  readonly state: EngineState;
  readonly initialStarts: readonly ResolvedStart[];
}

function createInitialState(
  body: CreateRunBody,
  runId: string,
  seed: string,
  rulesetVersion: RulesetVersion = DEFAULT_CREATE_RULESET_VERSION,
  personaSetup?: NonNullable<EngineState["personaSetup"]>,
): InitialRunState {
  validateRunProfileReferences(body.world_config, body.profiles);
  if (body.starts === undefined) {
    const state = createLegacyInitialState(body, runId, seed, rulesetVersion, personaSetup);
    return { state, initialStarts: resolvedStartsFromState(state.world.characters) };
  }

  const builtIn = usesBuiltInInitializer(body);
  const builtInState = builtIn
    ? createLegacyInitialState(body, runId, seed, rulesetVersion, personaSetup)
    : undefined;
  const resolved = builtInState === undefined
    ? resolveInitialStarts(body.world_config, body.profiles, body.starts)
    : resolveInitialStarts(
        body.world_config,
        body.profiles,
        body.starts,
        resolvedStartsFromState(builtInState.world.characters),
      );
  const startsByCharacter = new Map(resolved.map((start) => [start.character_id, start]));

  if (builtInState !== undefined) {
    const characters = builtInState.world.characters.map((character) => {
      const start = startsByCharacter.get(character.character_id);
      return start === undefined
        ? character
        : { ...character, location_id: start.location_id, position: { ...start.position } };
    }) as WorldState["characters"];
    return {
      state: withStateHash({
        ...builtInState,
        world: { ...builtInState.world, characters },
      }),
      initialStarts: resolved,
    };
  }

  const firstLocation = body.world_config.scene.locations[0];
  if (firstLocation === undefined) throw new AppError("SCHEMA_INVALID");
  const characters = body.profiles.map((profile) => {
    const start = startsByCharacter.get(profile.character_id);
    if (start === undefined) throw new AppError("INTERNAL");
    return {
      character_id: profile.character_id,
      entity_version: 1,
      status: "active" as const,
      location_id: start.location_id,
      position: { ...start.position },
      current_action: null,
      needs: { hunger: 40, energy: 40, social: 40, fun: 40 },
      mood: { valence: 0, arousal: 30, label: "calm" as const },
      inventory: [],
      short_term_intent: null,
      conversation_id: null,
    };
  });
  return {
    state: createEngineState({
      worldConfig: body.world_config,
      profiles: body.profiles,
      runId,
      seed,
      characters: characters as WorldState["characters"],
      itemHolders: Object.fromEntries(body.world_config.items.map((item) => [
        item.item_id,
        { kind: "location" as const, id: firstLocation.location_id },
      ])),
      rulesetVersion,
      ...(personaSetup === undefined ? {} : { personaSetup }),
    }),
    initialStarts: resolved,
  };
}

function assertCreatePersonaSetup(state: EngineState): void {
  if (state.runtime.rulesetVersion !== "rs_m7.1") return;
  if (state.personaSetup === undefined) {
    throw new AppError("SCHEMA_INVALID", {
      violations: [{
        code: "FIELD_COMBINATION",
        path: "/ruleset_version",
        detail: "rs_m7.1 requires a sealed persona setup.",
      }],
    });
  }
  const issues = personaSetupIssues(state.personaSetup, {
    profiles: state.profiles,
    worldConfig: state.worldConfig,
  });
  if (issues.length === 0) return;
  throw new AppError("SCHEMA_INVALID", {
    violations: issues.slice(0, 20).map((issue) => ({
      code: "FIELD_COMBINATION" as const,
      path: issue.path,
      detail: issue.detail,
    })),
  });
}

function createRunFieldError(error: unknown): never {
  if (error instanceof RunStartError) {
    throw new AppError("SCHEMA_INVALID", {
      details: {
        request_issue: {
          code: "FIELD_COMBINATION",
          request_pointer: error.requestPointer,
        },
      },
    });
  }
  throw error;
}

function retainOpenDecisionRecords(
  state: EngineState,
  openDecisionIds: ReadonlySet<string>,
): EngineState {
  const decisions = Object.fromEntries(Object.entries(state.runtime.decisions)
    .filter(([decisionId]) => openDecisionIds.has(decisionId)));
  if (Object.keys(decisions).length === Object.keys(state.runtime.decisions).length) return state;
  return { ...state, runtime: { ...state.runtime, decisions } };
}

/** The engine's record carries the conversation snapshot; the stored row only the read set. */
function staleCheckRecord(state: EngineState, decision: StoredDecision): Pick<DecisionRecord, "readSet" | "conversationSnapshot"> {
  return state.runtime.decisions[decision.decisionId] ?? { readSet: decision.readSet };
}

function removeActorDecisionRecords(state: EngineState, actorId: string): EngineState {
  const decisions = Object.fromEntries(Object.entries(state.runtime.decisions)
    .filter(([, decision]) => decision.actorId !== actorId));
  if (Object.keys(decisions).length === Object.keys(state.runtime.decisions).length) return state;
  return { ...state, runtime: { ...state.runtime, decisions } };
}

const PENDING_PRIORITY: Record<PendingDecision["reason"], number> = {
  addressed: 7,
  interrupted: 6,
  perceived_event: 5,
  thread_beat: 4,
  plan_complete: 3,
  need_urgent: 2,
  idle: 1,
};

function hasCommittedSource(state: EngineState, pending: PendingDecision): boolean {
  return pending.source_event_id !== null && state.events.some((event) =>
    event.event_id === pending.source_event_id &&
    event.run_id === state.world.run_id &&
    event.seq <= state.world.last_event_seq);
}

function dramaticLeaseKey(pending: Pick<
  PendingDecision,
  "actor_id" | "reason" | "source_event_id"
>): string {
  return pending.actor_id + "\u0000" + pending.reason + "\u0000" +
    (pending.source_event_id ?? "");
}

function normalizedDramaticPending(
  state: EngineState,
  candidates: readonly PendingDecision[] = state.pendingDecisions,
  previouslyLeasedSources: ReadonlySet<string> = new Set(),
  retainedLeaseKeys: ReadonlySet<string> = new Set(),
): PendingDecision[] {
  const seen = new Set<string>();
  const pending: PendingDecision[] = [];
  // rs_core.1 predates dramatic-only scheduling. Its writer leased idle work
  // without a source event, so preserve that queue exactly at this boundary.
  if (state.runtime.rulesetVersion === "rs_core.1") {
    for (const candidate of candidates) {
      const key = candidate.actor_id + "\u0000" + candidate.reason;
      if (seen.has(key)) continue;
      seen.add(key);
      pending.push(candidate);
    }
    return pending;
  }
  const legal = candidates
    .filter((candidate) =>
      isDramaticPendingDecision(candidate) &&
      hasCommittedSource(state, candidate) &&
      (state.runtime.rulesetVersion === "rs_core.1" ||
        state.runtime.rulesetVersion === "rs_m6.1" ||
        planCompletePendingAllowed(state, candidate)))
    .sort((left, right) =>
      PENDING_PRIORITY[right.reason] - PENDING_PRIORITY[left.reason] ||
      left.not_before_tick - right.not_before_tick ||
      left.actor_id.localeCompare(right.actor_id));
  for (const candidate of legal) {
    const retainedLease = candidate.source_event_id !== null &&
      (previouslyLeasedSources.has(candidate.source_event_id) ||
        retainedLeaseKeys.has(dramaticLeaseKey(candidate)));
    const key = candidate.actor_id + "\u0000" + candidate.reason +
      (retainedLease
        ? "\u0000" + candidate.source_event_id
        : "");
    if (seen.has(key)) continue;
    seen.add(key);
    pending.push(candidate);
  }
  return pending;
}

function sanitizeDecisionState(
  state: EngineState,
  retainedLeaseKeys: ReadonlySet<string> = new Set(),
): EngineState {
  const pendingDecisions = normalizedDramaticPending(
    state,
    state.pendingDecisions,
    new Set(),
    retainedLeaseKeys,
  );
  return JSON.stringify(pendingDecisions) === JSON.stringify(state.pendingDecisions)
    ? state
    : { ...state, pendingDecisions };
}

function deferPendingForRuleset(state: EngineState): EngineState {
  return state.runtime.rulesetVersion === "rs_core.1"
    ? state
    : deferBusyPendingDecisions(state);
}

function nextDramaticTrigger(state: EngineState, actorId: string): PendingDecision | undefined {
  if (!canActorDecideNow(state, actorId)) return undefined;
  const pending = normalizedDramaticPending(state).find((candidate) =>
    candidate.actor_id === actorId && candidate.not_before_tick <= state.world.sim_tick);
  if (pending !== undefined || state.runtime.rulesetVersion !== "rs_core.1") return pending;
  // The core.1 writer allowed callers to lease an idle turn even when advance
  // had not materialized one in the private queue.
  return {
    actor_id: actorId,
    reason: "idle",
    source_event_id: null,
    not_before_tick: state.world.sim_tick,
  };
}

function storedDecisionHasCause(state: EngineState, decision: StoredDecision): boolean {
  if (state.runtime.rulesetVersion === "rs_core.1") return true;
  const trigger: PendingDecision = {
    actor_id: decision.actorId,
    reason: decision.context.trigger.reason,
    source_event_id: decision.context.trigger.source_event_id,
    not_before_tick: decision.issuedTick,
  };
  return isDramaticPendingDecision(trigger) &&
    hasCommittedSource(state, trigger) &&
    (state.runtime.rulesetVersion === "rs_m6.1" ||
      planCompletePendingAllowed(state, trigger));
}

function publishedPendingDecisions(state: EngineState): PendingDecision[] {
  if (state.runtime.rulesetVersion === "rs_core.1") return state.pendingDecisions;
  const ready = readyPendingDecisions(state);
  // rs_m7.1 idle work is resolved entirely by the rule scheduler. Publishing
  // it as leaseable work would make a client ask /decisions for a trigger the
  // server intentionally cannot lease, producing a spurious 204. Publish the
  // highest-priority dramatic turn for every actor. A commit can invalidate a
  // later turn for the same actor, but must not hide an independent witness.
  if (state.runtime.rulesetVersion !== "rs_m7.1") return ready;
  const actorIds = [...new Set(
    ready.filter(isDramaticPendingDecision).map((pending) => pending.actor_id),
  )];
  const published = actorIds.flatMap((actorId) => {
    const trigger = nextDramaticTrigger(state, actorId);
    return trigger === undefined ? [] : [trigger];
  }).sort((left, right) =>
    PENDING_PRIORITY[right.reason] - PENDING_PRIORITY[left.reason] ||
    left.not_before_tick - right.not_before_tick ||
    left.actor_id.localeCompare(right.actor_id));
  return published;
}

function storedDecisionCauseIsPending(state: EngineState, decision: StoredDecision): boolean {
  return state.pendingDecisions.some((pending) =>
    pending.actor_id === decision.actorId &&
    pending.reason === decision.context.trigger.reason &&
    pending.source_event_id === decision.context.trigger.source_event_id);
}

/** Put an invalidated lease's trigger back before removing its runtime record. */
function invalidateDecisionLease(state: EngineState, decision: StoredDecision): EngineState {
  const trigger = state.runtime.decisions[decision.decisionId]?.trigger ?? {
    actor_id: decision.actorId,
    reason: decision.context.trigger.reason,
    source_event_id: decision.context.trigger.source_event_id,
    not_before_tick: decision.issuedTick,
  };
  const alreadyQueued = state.pendingDecisions.some((pending) =>
    pending.actor_id === trigger.actor_id && pending.reason === trigger.reason);
  const pendingDecisions = (alreadyQueued
    ? state.pendingDecisions
    : [...state.pendingDecisions, trigger])
    .sort((left, right) =>
      PENDING_PRIORITY[right.reason] - PENDING_PRIORITY[left.reason] ||
      left.not_before_tick - right.not_before_tick ||
      left.actor_id.localeCompare(right.actor_id));
  return deferPendingForRuleset({
    ...removeActorDecisionRecords(state, decision.actorId),
    pendingDecisions,
  });
}

function changedBetween(before: EngineState, after: EngineState): CommitResult["changed"] {
  const changedBy = <T>(left: readonly T[], right: readonly T[], key: (value: T) => string): T[] => {
    const old = new Map(left.map((value) => [key(value), JSON.stringify(value)]));
    return right.filter((value) => old.get(key(value)) !== JSON.stringify(value));
  };
  return {
    characters: changedBy(before.world.characters, after.world.characters, (value) => value.character_id),
    relationships: changedBy(before.world.relationships, after.world.relationships, (value) => value.from_id + ":" + value.to_id),
    objects: changedBy(before.world.objects, after.world.objects, (value) => value.object_id),
    items: changedBy(before.world.items, after.world.items, (value) => value.item_id),
    threads: changedBy(before.world.threads, after.world.threads, (value) => value.thread_id),
  };
}

function commitResult(before: EngineState, after: EngineState, events: EngineState["events"], decisionId: string, proposalId: string | null): CommitResult {
  const result: CommitResult = {
    schema_version: "cog.v1",
    status: "committed",
    replayed: false,
    run_id: after.world.run_id,
    decision_id: decisionId,
    proposal_id: proposalId,
    state_version: after.world.state_version,
    sim_tick: after.world.sim_tick,
    events: events as CommitResult["events"],
    changed: changedBetween(before, after),
    memories_written: after.memories.slice(before.memories.length).map((memory) => memory.memory_id),
    pending_decisions: publishedPendingDecisions(after),
    state_hash: after.world.state_hash,
  };
  if (!commitResultValidator(result)) throw selfCheckFailure("commitResultValidator", commitResultValidator.errors);
  return result;
}

function proposalHash(value: unknown): string {
  return "sha256:" + sha256(canonicalJson(value as CanonicalJsonValue));
}

function replayedResult(json: string): CommitResult {
  const result = JSON.parse(json) as CommitResult;
  return { ...result, replayed: true };
}

function eventChainHead(events: SaveSnapshot["events"]): string {
  let head = EMPTY_EVENT_CHAIN_HASH;
  for (const event of events) {
    head = nextEventChainHash(head, event as unknown as CanonicalJsonValue);
  }
  return head;
}

function snapshotHistoryIsValid(snapshot: SaveSnapshot): boolean {
  return snapshot.state.run_id === snapshot.run_id &&
    snapshot.state.last_event_seq === snapshot.events.length &&
    snapshot.events.every((event, index) =>
      event.run_id === snapshot.run_id &&
      event.seq === index + 1 &&
      event.event_id === "evt_" + String(index + 1).padStart(6, "0")) &&
    eventChainHead(snapshot.events) === snapshot.event_chain_head &&
    stateHash(snapshot.state) === snapshot.state.state_hash;
}

function isVersionedRevision(
  revision: SaveSnapshot["versions"]["contract_revision"],
): revision is "1.1" | "1.2" {
  return revision === "1.1" || revision === "1.2";
}

function assertPersonaSnapshot(snapshot: SaveSnapshot): void {
  const personaRules = snapshot.versions.ruleset_version === "rs_m7.1";
  const personaRevision = snapshot.versions.contract_revision === "1.2";
  const hasPersonaFields = snapshot.persona_setup !== undefined ||
    snapshot.versions.persona_setup_hash !== undefined;
  if (!personaRules && !hasPersonaFields) return;
  if (personaRules && !personaRevision) {
    versionMismatch("/versions/contract_revision", "rs_m7.1 存檔必須標記契約修訂 1.2。");
  }
  if (!personaRevision) {
    versionMismatch("/versions/contract_revision", "persona 封存欄位必須標記契約修訂 1.2。");
  }
  const setup = snapshot.persona_setup;
  if (setup === undefined) {
    versionMismatch("/persona_setup", "persona 1.2 封存缺少 persona_setup。");
  }
  if (snapshot.versions.persona_setup_hash !== setup.content_hash) {
    versionMismatch("/versions/persona_setup_hash", "persona 封存雜湊索引不一致。");
  }
  const issues = personaSetupIssues(setup, {
    profiles: snapshot.profiles,
    worldConfig: snapshot.world_config,
  });
  for (const [index, event] of snapshot.events.entries()) {
    if (event.type !== "action_started") continue;
    const ambient = event.payload["ambient_line"] as { text?: unknown } | undefined;
    if (typeof ambient?.text === "string" && ambient.text.includes("{")) {
      issues.push({
        path: "/events/" + String(index) + "/payload/ambient_line/text",
        detail: "ambient line contains an unresolved placeholder",
      });
    }
  }
  if (issues.length > 0) {
    throw new AppError("SCHEMA_INVALID", {
      violations: issues.slice(0, 20).map((issue) => ({
        code: "FIELD_COMBINATION" as const,
        path: issue.path,
        detail: issue.detail,
      })),
    });
  }
}

function runVersionsForCreate(
  body: CreateRunBody,
  rulesetVersion: RulesetVersion = DEFAULT_CREATE_RULESET_VERSION,
): KnownRunVersions {
  return {
    engine_version: ENGINE_VERSION,
    ruleset_version: rulesetVersion,
    content_version: body.world_config.content_version,
    scene_template_version: body.world_config.scene_template_version ?? body.world_config.content_version,
    profile_versions: Object.fromEntries(body.profiles.map((profile) => [
      profile.character_id,
      profile.profile_version,
    ])),
    prompt_template_version: PROMPT_TEMPLATE_VERSION,
    log_template_version: LOG_TEMPLATE_VERSION,
  };
}

function versionMismatch(path: string, detail: string): never {
  throw new AppError("SCHEMA_INVALID", {
    violations: [{ code: "FIELD_COMBINATION", path, detail }],
  });
}

function versionsFromSnapshot(snapshot: SaveSnapshot): KnownRunVersions {
  assertPersonaSnapshot(snapshot);
  if (snapshot.versions.content_version !== snapshot.world_config.content_version) {
    versionMismatch("/versions/content_version", "存檔的世界內容版本互相矛盾。");
  }
  const profileVersions = Object.fromEntries(snapshot.profiles.map((profile) => [
    profile.character_id,
    profile.profile_version,
  ]));
  const sceneTemplateVersion = isVersionedRevision(snapshot.versions.contract_revision)
    ? snapshot.versions.scene_template_version
    : snapshot.versions.content_version;
  if (sceneTemplateVersion === undefined) {
    versionMismatch("/versions/scene_template_version", "存檔缺少場景範本版本。");
  }
  if (isVersionedRevision(snapshot.versions.contract_revision)) {
    if (Object.keys(profileVersions).length !== snapshot.profiles.length) {
      versionMismatch("/profiles", "存檔包含重複的角色識別碼。");
    }
    const profileIds = Object.keys(profileVersions).sort();
    const stateIds = snapshot.state.characters.map((character) => character.character_id);
    if (new Set(stateIds).size !== stateIds.length ||
        JSON.stringify([...stateIds].sort()) !== JSON.stringify(profileIds)) {
      versionMismatch("/versions/profile_versions", "存檔的角色版本索引與本局角色集合不一致。");
    }
    if (snapshot.world_config.scene_template_version !== sceneTemplateVersion) {
      versionMismatch("/versions/scene_template_version", "存檔的場景範本版本互相矛盾。");
    }
    const indexed = snapshot.versions.profile_versions;
    const expectedEntries = Object.entries(profileVersions).sort(([left], [right]) => left.localeCompare(right));
    const actualEntries = Object.entries(indexed ?? {}).sort(([left], [right]) => left.localeCompare(right));
    if (JSON.stringify(actualEntries) !== JSON.stringify(expectedEntries)) {
      versionMismatch("/versions/profile_versions", "存檔的角色版本索引與角色卡不一致。");
    }
  }
  if (!isRulesetVersion(snapshot.versions.ruleset_version)) {
    throw new AppError("VERSION_UNSUPPORTED");
  }
  return {
    engine_version: snapshot.versions.engine_version,
    ruleset_version: snapshot.versions.ruleset_version,
    content_version: snapshot.versions.content_version,
    scene_template_version: sceneTemplateVersion,
    profile_versions: profileVersions,
    prompt_template_version: snapshot.versions.prompt_template_version,
    log_template_version: snapshot.versions.log_template_version,
  };
}

const RUN_VERSION_KEYS = [
  "engine_version",
  "ruleset_version",
  "content_version",
  "scene_template_version",
  "profile_versions",
  "prompt_template_version",
  "log_template_version",
] as const satisfies readonly (keyof RunVersions)[];

function ensureSupportedRunVersions(
  versions: RunVersions,
): asserts versions is KnownRunVersions {
  if (typeof versions.ruleset_version === "string" &&
      !isRulesetVersion(versions.ruleset_version)) {
    throw new AppError("VERSION_UNSUPPORTED");
  }
  const missing = RUN_VERSION_KEYS.filter((key) => versions[key] === null);
  if (missing.length > 0) {
    const restoreIssues = missing.map((key) => ({
      code: "VERSION_EVIDENCE_MISSING" as const,
      detail: "missing version evidence: " + key,
    })) as NonNullable<ErrorResponse["error"]["restore_issues"]>;
    throw new AppError("SCHEMA_INVALID", {
      details: { restore_issues: restoreIssues },
      retryable: false,
      hint: "stop",
    });
  }
}

function assertStoredVersionsMatchSnapshot(snapshot: SaveSnapshot, versions: RunVersions): void {
  const pairs: Array<[keyof Pick<RunVersions,
    "engine_version" | "ruleset_version" | "content_version" |
    "prompt_template_version" | "log_template_version">, string]> = [
    ["engine_version", snapshot.versions.engine_version],
    ["ruleset_version", snapshot.versions.ruleset_version],
    ["content_version", snapshot.versions.content_version],
    ["prompt_template_version", snapshot.versions.prompt_template_version],
    ["log_template_version", snapshot.versions.log_template_version],
  ];
  for (const [key, value] of pairs) {
    if (versions[key] !== value) {
      versionMismatch("/versions/" + key, "存檔版本與內部保存的版本集合不一致。");
    }
  }
}

function validateSnapshotInitialStarts(snapshot: SaveSnapshot): void {
  if (!isVersionedRevision(snapshot.versions.contract_revision)) return;
  try {
    validateResolvedStarts(snapshot.world_config, snapshot.profiles, snapshot.initial_starts ?? []);
  } catch (error) {
    const ruleset = snapshot.versions.ruleset_version;
    const trace = snapshot.replay_trace;
    if (trace !== undefined && isRulesetVersion(ruleset)) {
      try {
        const legacy = createInitialState({
          world_config: snapshot.world_config,
          profiles: snapshot.profiles,
          seed: snapshot.seed,
        } as CreateRunBody, trace.origin_run_id, snapshot.seed, ruleset, snapshot.persona_setup);
        if (canonicalJson(legacy.initialStarts as unknown as CanonicalJsonValue) ===
            canonicalJson((snapshot.initial_starts ?? []) as unknown as CanonicalJsonValue) &&
            legacy.state.world.state_hash === trace.initial_state_hash) {
          return;
        }
      } catch {
        // Preserve the precise semantic validation error from the marked input.
      }
    }
    createRunFieldError(error);
  }
}

function unmarkedWorldConfig(worldConfig: WorldConfig): WorldConfig {
  const { scene_template_version: _sceneTemplateVersion, ...legacyWorld } = worldConfig;
  return {
    ...legacyWorld,
    scene: {
      ...legacyWorld.scene,
      locations: legacyWorld.scene.locations.map((location) => {
        const { room_kind: _roomKind, ...legacyLocation } = location;
        return legacyLocation;
      }) as WorldConfig["scene"]["locations"],
    },
  };
}

function writerTraces(evidence: WriterEvidence): readonly ReplayTrace[] {
  return evidence.kind === "resumed"
    ? evidence.replaySegments
    : [evidence.replayTrace, ...evidence.replaySegments];
}

function replaceLastWriterTrace(evidence: WriterEvidence, trace: ReplayTrace): WriterEvidence {
  if (evidence.kind === "resumed") {
    if (evidence.replaySegments.length === 0) throw new Error("Resumed writer has no replay segment.");
    return { ...evidence, replaySegments: [...evidence.replaySegments.slice(0, -1), trace] };
  }
  if (evidence.replaySegments.length === 0) return { ...evidence, replayTrace: trace };
  return { ...evidence, replaySegments: [...evidence.replaySegments.slice(0, -1), trace] };
}

function appendWriterStep(
  evidence: WriterEvidence,
  step: ReplayStep,
  before: EngineState,
  after: EngineState,
): WriterEvidence {
  const trace = writerTraces(evidence).at(-1);
  if (trace === undefined) throw new Error("Writer evidence has no replay segment.");
  return replaceLastWriterTrace(evidence, appendReplayStep(trace, step, before, after));
}

function appendWriterDecisionRecord(
  evidence: WriterEvidence,
  record: DramaticDecisionRecord,
): WriterEvidence {
  const trace = writerTraces(evidence).at(-1);
  if (trace === undefined) throw new Error("Writer evidence has no replay segment.");
  return replaceLastWriterTrace(evidence, appendReplayDecisionRecord(trace, record));
}

function closeWriterLeases(evidence: WriterEvidence, state: EngineState): WriterEvidence {
  let next = evidence;
  const trace = writerTraces(next).at(-1);
  if (trace === undefined) return next;
  for (const lease of replayOpenLeases(trace)) {
    next = appendWriterStep(next, {
      op: "close_lease",
      decision_id: lease.decisionId,
      requeue: true,
    }, state, state);
  }
  return next;
}

function writerEvidenceWithHighWater(
  evidence: WriterEvidence,
  orderHighWater: number,
): WriterEvidence {
  const trace = writerTraces(evidence).at(-1);
  if (trace === undefined || trace.order_high_water >= orderHighWater) return evidence;
  return replaceLastWriterTrace(evidence, { ...trace, order_high_water: orderHighWater });
}

function appendWriterSegment(
  evidence: WriterEvidence,
  state: EngineState,
  orderHighWater: number,
): WriterEvidence {
  const trace = createReplayTrace(state, orderHighWater);
  return { ...evidence, replaySegments: [...evidence.replaySegments, trace] };
}

function remapCommitResult(result: DramaticDecisionRecord["result"], runId: string): DramaticDecisionRecord["result"] {
  return {
    ...structuredClone(result),
    run_id: runId,
    events: result.events.map((event) => ({ ...event, run_id: runId })),
  } as DramaticDecisionRecord["result"];
}

function remapDecisionRecord(record: DramaticDecisionRecord, runId: string): DramaticDecisionRecord {
  return { ...structuredClone(record), result: remapCommitResult(record.result, runId) };
}

function traceForOutput(trace: ReplayTrace, runId: string): ReplayTrace {
  return {
    ...structuredClone(trace),
    decision_records: (trace.decision_records ?? []).map((record) =>
      remapDecisionRecord(record, runId)),
  };
}

function outputDecisionRecords(evidence: WriterEvidence, runId: string): DramaticDecisionRecord[] {
  return writerTraces(evidence)
    .flatMap((trace) => trace.decision_records ?? [])
    .map((record) => remapDecisionRecord(record, runId))
    .sort((left, right) => left.order - right.order);
}

function snapshotFor(run: StoredRun, saveId: string, label: string, createdAt: string): SaveSnapshot {
  ensureSupportedRunVersions(run.versions);
  const versioned = run.writerEvidence?.kind === "1.1";
  const personaVersioned = run.versions.ruleset_version === "rs_m7.1";
  const personaSetup = run.state.personaSetup;
  if (personaVersioned && (!versioned || personaSetup === undefined)) {
    throw new AppError("INTERNAL");
  }
  const replayTrace = versioned
    ? traceForOutput(run.writerEvidence.replayTrace, run.runId)
    : undefined;
  const replaySegments = versioned
    ? run.writerEvidence.replaySegments.map((trace) => traceForOutput(trace, run.runId))
    : [];
  const snapshot: SaveSnapshot = {
    schema_version: "cog.v1",
    save_id: saveId,
    run_id: run.runId,
    created_at: createdAt,
    label,
    versions: {
      engine_version: run.versions.engine_version,
      ruleset_version: run.versions.ruleset_version,
      content_version: run.versions.content_version,
      prompt_template_version: run.versions.prompt_template_version,
      log_template_version: run.versions.log_template_version,
      ...(versioned
        ? {
            contract_revision: personaVersioned ? "1.2" as const : "1.1" as const,
            scene_template_version: run.versions.scene_template_version,
            profile_versions: run.versions.profile_versions,
            ...(personaVersioned
              ? { persona_setup_hash: personaSetup!.content_hash }
              : {}),
          }
        : {}),
    },
    seed: run.seed,
    world_config: versioned
      ? {
          ...run.state.worldConfig,
          scene_template_version: run.versions.scene_template_version,
        }
      : unmarkedWorldConfig(run.state.worldConfig),
    profiles: run.state.profiles as SaveSnapshot["profiles"],
    state: run.state.world,
    memories: run.state.memories,
    events: run.state.events,
    event_chain_head: run.state.eventChainHead,
    ...(personaVersioned
      ? { persona_setup: personaSetup! }
      : {}),
    ...(versioned
      ? {
          initial_starts: run.initialStarts as NonNullable<SaveSnapshot["initial_starts"]>,
          resume_evidence: resumeEvidenceFromState(run.state),
          decision_records: outputDecisionRecords(run.writerEvidence, run.runId),
          replay_trace: replayTrace as ReplayTrace,
          ...(replaySegments.length === 0 ? {} : { replay_segments: replaySegments }),
        }
      : {}),
  };
  assertPersonaSnapshot(snapshot);
  if (!saveSnapshotValidator(snapshot)) throw selfCheckFailure("saveSnapshotValidator", saveSnapshotValidator.errors);
  return snapshot;
}

function usesHistoricalBuiltInOwnerInitializer(snapshot: SaveSnapshot): boolean {
  if (snapshot.world_config.content_version !== "apt3.1") return false;
  const profileIds = new Set(snapshot.profiles.map((profile) => profile.character_id));
  const itemIds = new Set(snapshot.world_config.items.map((item) => item.item_id));
  return snapshot.world_config.world_id === "wld_taipei_apartment" &&
    snapshot.world_config.scene.scene_id === "scn_apartment" &&
    profileIds.size === 3 &&
    ["chr_xiaoqing", "chr_azhe", "chr_wenwen"].every((actorId) => profileIds.has(actorId)) &&
    itemIds.size === 2 &&
    ["itm_pudding", "itm_umbrella"].every((itemId) => itemIds.has(itemId));
}

function legacyItemOwners(snapshot: SaveSnapshot): ReadonlyMap<string, string | null> {
  if (usesBuiltInInitializer({
    world_config: snapshot.world_config,
    profiles: snapshot.profiles,
  }) || usesHistoricalBuiltInOwnerInitializer(snapshot)) {
    const sample = createBuiltInSample(
      snapshot.seed,
      snapshot.versions.ruleset_version as RulesetVersion,
    );
    return new Map(Object.entries(sample.runtime.items)
      .map(([itemId, item]) => [itemId, item.ownerId] as const));
  }
  // Every supported legacy generic initializer created the declared item table
  // ownerless. Explicit null is proof from that pinned writer, not a holder guess.
  return new Map(snapshot.world_config.items.map((item) => [item.item_id, null] as const));
}

function legacyFactTexts(snapshot: SaveSnapshot): {
  readonly texts: Readonly<Record<string, string>>;
  readonly issues: RestoreIssue[];
} {
  const texts: Record<string, string> = Object.fromEntries(snapshot.profiles.flatMap((profile) => [
    ...profile.backstory_facts.map((fact) => [fact.fact_id, fact.text] as const),
    ...profile.secrets.map((fact) => [fact.fact_id, fact.text] as const),
  ]));
  const issues: RestoreIssue[] = [];
  for (const knowledge of snapshot.state.knowledge) {
    if (texts[knowledge.fact_id] !== undefined) continue;
    const source = knowledge.event_id === null
      ? undefined
      : snapshot.events.find((event) => event.event_id === knowledge.event_id);
    const actorId = source?.actor_id ?? knowledge.character_id;
    const itemId = knowledge.fact_id === "sec_ate_pudding"
      ? "itm_pudding"
      : knowledge.fact_id.startsWith("sec_consumed_")
        ? knowledge.fact_id.slice("sec_consumed_".length)
        : undefined;
    const profile = snapshot.profiles.find((entry) => entry.character_id === actorId);
    const item = itemId === undefined
      ? undefined
      : snapshot.world_config.items.find((entry) => entry.item_id === itemId);
    if (source?.type === "knowledge_gained" &&
        source.payload["fact_id"] === knowledge.fact_id &&
        profile !== undefined && item !== undefined) {
      texts[knowledge.fact_id] = profile.name + "在沒人看見時吃掉了" + item.name + "。";
      continue;
    }
    issues.push({
      code: "FACT_TEXT_EVIDENCE_MISSING",
      actor_id: knowledge.character_id,
      ...(knowledge.event_id === null ? {} : { event_id: knowledge.event_id }),
      detail: "history does not preserve text for fact " + knowledge.fact_id,
    });
  }
  return { texts, issues };
}

function legacyCompletionHadIntent(snapshot: SaveSnapshot, event: CommittedEvent): boolean | undefined {
  if (event.type !== "action_completed" || event.actor_id === null ||
      event.payload["action_type"] === "talk_to") return false;
  if (event.payload["plan_completed"] === true) return true;
  if (event.payload["plan_completed"] === false) return false;
  if (snapshot.versions.ruleset_version === "rs_m6.1" &&
      event.payload["payload_version"] === "action_completed.m6e.v1") {
    // 42d04b5's versioned writer only emitted plan_completed when an intent
    // actually completed, so absence is preserved negative evidence.
    return false;
  }
  const startedEventId = event.cause_event_ids[0];
  if (startedEventId === undefined) return undefined;
  const actor = snapshot.state.characters.find((entry) => entry.character_id === event.actor_id);
  const intent = actor?.short_term_intent;
  if (intent === null || intent === undefined) return undefined;
  if (snapshot.versions.ruleset_version === "rs_m6.1") return true;
  return intent.set_by_event_id === startedEventId ? true : undefined;
}

function reconstructedCorePending(snapshot: SaveSnapshot): PendingDecision[] | undefined {
  if (snapshot.versions.ruleset_version !== "rs_core.1") return undefined;
  const startTick = snapshot.world_config.time.start_tick;
  if (snapshot.events.length !== 0 || snapshot.state.last_event_seq !== 0 ||
      snapshot.state.sim_tick < startTick ||
      snapshot.state.characters.some((character) => character.current_action !== null)) {
    return undefined;
  }
  if (snapshot.state.sim_tick === startTick) return [];
  // With no committed event and no action, the core.1 tick loop has only one
  // observable outcome after its first tick: one idle turn per active actor.
  return snapshot.state.characters
    .filter((character) => character.status === "active")
    .map((character) => ({
      actor_id: character.character_id,
      reason: "idle" as const,
      source_event_id: null,
      not_before_tick: startTick + 1,
    }))
    .sort((left, right) => left.actor_id.localeCompare(right.actor_id));
}

interface LegacyPendingCandidate {
  readonly actorId: string;
  readonly reason: PendingDecision["reason"];
  readonly sourceEventId: string;
  readonly sourceSeq: number;
}

function legacyPendingCandidates(snapshot: SaveSnapshot): LegacyPendingCandidate[] {
  const result: LegacyPendingCandidate[] = [];
  const add = (
    actorId: string,
    reason: PendingDecision["reason"],
    event: CommittedEvent,
  ): void => {
    result.push({ actorId, reason, sourceEventId: event.event_id, sourceSeq: event.seq });
  };
  for (const [index, event] of snapshot.events.entries()) {
    if (event.type === "utterance") {
      const addressees = event.payload["addressee_ids"];
      if (Array.isArray(addressees)) {
        for (const actorId of addressees) if (typeof actorId === "string") add(actorId, "addressed", event);
      }
    }
    if (event.type === "action_interrupted" && event.actor_id !== null) {
      const replaced = snapshot.events.slice(index + 1).some((later) =>
        later.state_version === event.state_version &&
        later.type === "action_started" &&
        later.actor_id === event.actor_id &&
        later.decision_id === event.decision_id);
      if (!replaced) add(event.actor_id, "interrupted", event);
    }
    if (event.type === "action_completed" && event.actor_id !== null &&
        legacyCompletionHadIntent(snapshot, event) === true) {
      add(event.actor_id, "plan_complete", event);
    }
    for (const actorId of event.perceived_by) {
      if (isPerceivedEventStarter(event, actorId)) add(actorId, "perceived_event", event);
    }
    if (event.type === "thread_opened" || event.type === "thread_progressed") {
      const threadId = event.payload["thread_id"];
      const thread = snapshot.state.threads.find((entry) => entry.thread_id === threadId);
      for (const actorId of thread?.participant_ids ?? []) add(actorId, "thread_beat", event);
    }
  }
  return result;
}

function legacyRestoreIssues(snapshot: SaveSnapshot): RestoreIssue[] {
  const issues: RestoreIssue[] = [];
  const addIssue = (issue: RestoreIssue): void => {
    const key = issue.code + "\u0000" + (issue.actor_id ?? "") + "\u0000" +
      (issue.event_id ?? "") + "\u0000" + (issue.item_id ?? "");
    if (!issues.some((entry) =>
      entry.code + "\u0000" + (entry.actor_id ?? "") + "\u0000" +
        (entry.event_id ?? "") + "\u0000" + (entry.item_id ?? "") === key)) {
      issues.push(issue);
    }
  };

  if (snapshot.versions.ruleset_version === "rs_core.1" &&
      reconstructedCorePending(snapshot) === undefined) {
    addIssue({
      code: "PLAN_EVIDENCE_MISSING",
      detail: "bare core.1 history cannot reconstruct the legacy idle queue",
    });
  }

  for (const character of snapshot.state.characters) {
    const current = character.current_action;
    if (current === null) continue;
    // Even a one-tile action omits occupied_tiles_at_commit, the true reroute
    // attempt flag, reservation loss, and last-exclusive-position. The legacy
    // writer's next digest demonstrates that filling these from the save-point
    // shape is not an exact replay, so a bare file cannot resume this action.
    addIssue({
      code: "PATH_EVIDENCE_MISSING",
      actor_id: character.character_id,
      event_id: current.started_event_id,
      detail: "bare history cannot prove the committed path arbitration fields",
    });
  }

  const consumedAt = new Map<string, number>();
  for (const event of snapshot.events) {
    if ((event.type !== "action_started" && event.type !== "decision_fallback") ||
        event.actor_id === null) continue;
    for (const sourceEventId of event.cause_event_ids) {
      consumedAt.set(event.actor_id + "\u0000" + sourceEventId, event.seq);
    }
  }
  const candidatesByKey = new Map<string, LegacyPendingCandidate[]>();
  for (const candidate of legacyPendingCandidates(snapshot)) {
    const key = candidate.actorId + "\u0000" + candidate.reason;
    candidatesByKey.set(key, [...(candidatesByKey.get(key) ?? []), candidate]);
  }
  for (const candidates of candidatesByKey.values()) {
    candidates.sort((left, right) => left.sourceSeq - right.sourceSeq);
    for (let index = 1; index < candidates.length; index += 1) {
      const previous = candidates[index - 1];
      const current = candidates[index];
      if (previous === undefined || current === undefined) continue;
      const consumedSeq = consumedAt.get(previous.actorId + "\u0000" + previous.sourceEventId);
      if (consumedSeq === undefined || consumedSeq > current.sourceSeq) {
        addIssue({
          code: "PLAN_EVIDENCE_MISSING",
          actor_id: current.actorId,
          event_id: current.sourceEventId,
          detail: "bare history cannot distinguish an open lease from coalesced pending work",
        });
      }
    }
  }

  for (const event of snapshot.events) {
    if (event.type !== "action_completed" || event.actor_id === null ||
        event.payload["action_type"] === "talk_to" ||
        event.payload["plan_completed"] !== undefined ||
        legacyCompletionHadIntent(snapshot, event) !== undefined) continue;
    const consumed = snapshot.events.some((later) => later.seq > event.seq &&
      (later.type === "action_started" || later.type === "decision_fallback") &&
      later.actor_id === event.actor_id &&
      later.cause_event_ids.some((causeEventId) => causeEventId === event.event_id));
    if (!consumed) {
      addIssue({
        code: "PLAN_EVIDENCE_MISSING",
        actor_id: event.actor_id,
        event_id: event.event_id,
        detail: "bare history does not preserve whether this completion had an intent",
      });
    }
  }

  for (const issue of legacyFactTexts(snapshot).issues) addIssue(issue);
  return issues;
}

function untapedCoreImportIssues(snapshot: SaveSnapshot): RestoreIssue[] {
  const issues = legacyRestoreIssues(snapshot);
  if (snapshot.versions.ruleset_version !== "rs_core.1") return issues;
  const actors = snapshot.state.characters
    .filter((character) => character.status === "active")
    .map((character) => character.character_id)
    .sort((left, right) => left.localeCompare(right));
  for (const actorId of actors) {
    if (issues.some((issue) => issue.code === "PLAN_EVIDENCE_MISSING" &&
        issue.actor_id === actorId)) continue;
    issues.push({
      code: "PLAN_EVIDENCE_MISSING",
      actor_id: actorId,
      detail: "untaped core.1 import is missing this actor's idle lease evidence",
    });
  }
  if (issues.length === 0) {
    issues.push({
      code: "REPLAY_EVIDENCE_MISSING",
      detail: "untaped core.1 prefixes are not accepted for portable import",
    });
  }
  return issues;
}

function refuseUntapedCorePrefixImport(
  snapshot: SaveSnapshot,
  restore: RestoreWithEvidence | undefined,
  resumed: ResumedLegacyEnvelope | undefined,
): void {
  const prefix = (resumed?.prefix_snapshot ?? snapshot) as SaveSnapshot;
  const prefixRuleset = resumed?.resume_start.prefix_ruleset_version ??
    prefix.versions.ruleset_version;
  if (snapshot.versions.ruleset_version !== "rs_core.1" &&
      prefix.versions.ruleset_version !== "rs_core.1" &&
      prefixRuleset !== "rs_core.1") return;
  // A non-empty replay from the pinned initializer is the transaction tape.
  // resume_start instead declares an unverified legacy prefix, regardless of
  // how many post-prefix steps its envelope carries.
  const recordedPrefixSteps = restore?.replay_trace.steps ?? snapshot.replay_trace?.steps;
  if (resumed === undefined && recordedPrefixSteps !== undefined &&
      recordedPrefixSteps.length > 0) return;
  const diagnostic = prefix.versions.ruleset_version === "rs_core.1"
    ? prefix
    : {
        ...prefix,
        versions: { ...prefix.versions, ruleset_version: "rs_core.1" },
      };
  refuseLossyRestore(untapedCoreImportIssues(diagnostic));
}

function refuseLossyRestore(issues: readonly RestoreIssue[]): void {
  const first = issues[0];
  if (first === undefined) return;
  throw new AppError("SCHEMA_INVALID", {
    details: { restore_issues: [first, ...issues.slice(1)] },
    retryable: false,
    hint: "stop",
  });
}

interface HistoricalTileClaim {
  readonly tile: Position | null;
  readonly startedTick: number;
  readonly startedEventId: string;
}

function positionValue(value: unknown): Position | undefined {
  if (!isRecord(value) || !Number.isInteger(value["x"]) || !Number.isInteger(value["y"])) return undefined;
  return { x: value["x"] as number, y: value["y"] as number };
}

function pathValue(value: unknown): Position[] {
  if (!Array.isArray(value)) return [];
  return value.map(positionValue).filter((entry): entry is Position => entry !== undefined);
}

/** Replay exclusive final-tile claims without reviving claims already lost. */
function historicalTileClaims(snapshot: SaveSnapshot): ReadonlyMap<string, HistoricalTileClaim> {
  const claims = new Map<string, HistoricalTileClaim>();
  const reconcile = (): void => {
    const groups = new Map<string, Array<{ actorId: string; claim: HistoricalTileClaim }>>();
    for (const [actorId, claim] of claims) {
      if (claim.tile === null) continue;
      const key = claim.tile.x + "," + claim.tile.y;
      groups.set(key, [...(groups.get(key) ?? []), { actorId, claim }]);
    }
    for (const group of groups.values()) {
      group.sort((left, right) => left.claim.startedTick - right.claim.startedTick ||
        left.actorId.localeCompare(right.actorId));
      for (const loser of group.slice(1)) claims.set(loser.actorId, { ...loser.claim, tile: null });
    }
  };

  for (const event of [...snapshot.events].sort((left, right) => left.seq - right.seq)) {
    if (event.actor_id === null) continue;
    if (event.type === "action_started") {
      const tile = pathValue(event.payload["path"]).at(-1);
      if (tile !== undefined) {
        claims.set(event.actor_id, {
          tile: { ...tile },
          startedTick: event.tick,
          startedEventId: event.event_id,
        });
        reconcile();
      }
      continue;
    }
    if (event.type === "action_completed" || event.type === "action_interrupted") {
      claims.delete(event.actor_id);
      continue;
    }
    if (event.type === "environment_event" && event.payload["kind"] === "path_rerouted") {
      const previous = claims.get(event.actor_id);
      const destination = positionValue(event.payload["destination"]);
      if (previous !== undefined && destination !== undefined) {
        claims.set(event.actor_id, { ...previous, tile: destination });
        reconcile();
      }
    }
  }
  return claims;
}

function restoredInFlight(
  snapshot: SaveSnapshot,
  savedRuntime: EngineState["runtime"] | undefined,
  itemOwners: ReadonlyMap<string, string | null>,
): Readonly<Record<string, InFlightAction>> {
  const inFlight: Record<string, InFlightAction> = {};
  const tileClaims = historicalTileClaims(snapshot);
  const occupiedPositions = snapshot.state.characters.map((character) => ({
    actorId: character.character_id,
    position: character.position,
  }));
  for (const character of snapshot.state.characters) {
    const current = character.current_action;
    if (current === null) continue;
    const saved = savedRuntime?.inFlight[character.character_id];
    if (saved !== undefined) {
      inFlight[character.character_id] = structuredClone(saved);
      continue;
    }
    const started = snapshot.events.find((event) => event.event_id === current.started_event_id);
    const payload = started?.payload ?? {};
    const path = current.path === undefined || current.path.length === 0
      ? [{ ...character.position }]
      : current.path;
    const destination = path.at(-1) ?? character.position;
    const originalPath = pathValue(payload["path"]);
    const originalDestination = originalPath.at(-1) ?? destination;
    const targetObject = snapshot.world_config.scene.objects.find((object) =>
      object.object_id === current.target_id);
    const targetLocation = snapshot.world_config.scene.locations.find((location) =>
      location.location_id === current.target_id ||
      (destination.x >= location.bounds.x && destination.y >= location.bounds.y &&
        destination.x < location.bounds.x + location.bounds.w &&
        destination.y < location.bounds.y + location.bounds.h));
    // Final occupancy is authoritative. The action-start payload includes
    // provisional claims and would let a loser take capacity back on import.
    const reservedObjectIds = snapshot.state.objects
      .filter((object) => object.occupied_by.some((actorId) => actorId === character.character_id))
      .map((object) => object.object_id)
      .sort();
    const itemMode = payload["item_mode"];
    const output: ModelOutput = {
      action_type: current.action_type,
      target_id: current.target_id,
      affordance_id: current.affordance_id ?? "none",
      item_id: current.item_id ?? "none",
      item_mode: itemMode === "consume" || itemMode === "give" || itemMode === "place" ? itemMode : "none",
      utterance: "",
      tone: "none",
      share_fact_id: "none",
      wait_minutes: typeof payload["wait_minutes"] === "number" ? payload["wait_minutes"] : 0,
      intent: character.short_term_intent?.set_by_event_id === current.started_event_id
        ? character.short_term_intent.text
        : "",
      appraisal: { target_id: "none", feeling: "none" },
      desired_but_unavailable: "",
    };
    let pathIndex = 0;
    for (let index = 0; index < path.length; index += 1) {
      if (path[index]?.x === character.position.x && path[index]?.y === character.position.y) pathIndex = index;
    }
    const actionEvents = snapshot.events.filter((event) =>
      event.seq > (started?.seq ?? 0) &&
      event.actor_id === character.character_id &&
      event.cause_event_ids.some((causeEventId) => causeEventId === current.started_event_id));
    const lastRerouteSeq = actionEvents
      .filter((event) => event.type === "environment_event" && event.payload["kind"] === "path_rerouted")
      .at(-1)?.seq ?? (started?.seq ?? 0);
    const destinationWaitTicks = actionEvents.filter((event) =>
      event.seq > lastRerouteSeq &&
      event.type === "environment_event" &&
      event.payload["kind"] === "movement_waited").length;
    const otherPositions = new Set(occupiedPositions
      .filter((entry) => entry.actorId !== character.character_id)
      .map((entry) => entry.position.x + "," + entry.position.y));
    const lastExclusivePosition = [...path.slice(0, pathIndex + 1)].reverse()
      .find((position) => !otherPositions.has(position.x + "," + position.y)) ?? character.position;
    const claim = tileClaims.get(character.character_id);
    inFlight[character.character_id] = {
      output,
      proposalId: started?.proposal_id ?? null,
      decisionId: started?.decision_id ?? null,
      source: started?.source ?? "rule",
      destination,
      targetLocationId: targetObject?.location_id ?? targetLocation?.location_id ?? character.location_id,
      reservedObjectIds,
      itemOwnerAtStart: current.item_id === undefined
        ? null
        : itemOwners.get(current.item_id) ?? null,
      pathIndex,
      originalDestination: { ...originalDestination },
      reservedTile: claim?.startedEventId === current.started_event_id
        ? (claim.tile === null ? null : { ...claim.tile })
        : { ...destination },
      reservationStartedTick: started?.tick ?? current.started_tick,
      // Current occupants existed at the portable restore boundary. Calling
      // them newly appeared would cause a second, spurious reroute next tick.
      occupiedTilesAtCommit: [...otherPositions].sort(),
      rerouteAttempted: actionEvents.some((event) =>
        event.type === "environment_event" && event.payload["kind"] === "path_rerouted"),
      destinationWaitTicks,
      lastExclusivePosition: { ...lastExclusivePosition },
    };
  }
  return inFlight;
}

/** Legacy/non-dramatic leases lose authority without putting their cause back. */
function discardDecisionLease(state: EngineState, decision: StoredDecision): EngineState {
  return sanitizeDecisionState(removeActorDecisionRecords(state, decision.actorId));
}

function savedStateMatchesSnapshot(saved: EngineState | undefined, snapshot: SaveSnapshot): saved is EngineState {
  return saved !== undefined &&
    saved.world.run_id === snapshot.run_id &&
    saved.world.state_hash === snapshot.state.state_hash &&
    stateHash(saved.world) === snapshot.state.state_hash &&
    saved.world.last_event_seq === snapshot.state.last_event_seq &&
    saved.events.length === snapshot.events.length &&
    saved.eventChainHead === snapshot.event_chain_head;
}

function matchedSavePointLeaseDecisionIds(
  database: GameDatabase,
  runId: string,
  savedState: EngineState,
  writerEvidence: WriterEvidence | undefined,
): readonly string[] | undefined {
  const matched = new Set<string>();
  const matchesStoredDecision = (
    decisionId: string,
    trigger: Pick<PendingDecision, "actor_id" | "reason" | "source_event_id">,
  ): boolean => {
    const stored = database.getDecision(runId, decisionId);
    return stored !== undefined &&
      stored.actorId === trigger.actor_id &&
      stored.context.trigger.reason === trigger.reason &&
      stored.context.trigger.source_event_id === trigger.source_event_id;
  };
  for (const [decisionId, decision] of Object.entries(savedState.runtime.decisions)) {
    if (!matchesStoredDecision(decisionId, {
      actor_id: decision.actorId,
      reason: decision.trigger.reason,
      source_event_id: decision.trigger.source_event_id,
    })) return undefined;
    matched.add(decisionId);
  }

  if (writerEvidence !== undefined) {
    type IssueStep = Extract<ReplayStep, { readonly op: "issue" }>;
    const issues = new Map<string, IssueStep>();
    const requeuedByKey = new Map<string, IssueStep>();
    const pendingKeys = new Set(savedState.pendingDecisions
      .filter((pending) =>
        pending.source_event_id !== null && isDramaticPendingDecision(pending))
      .map(dramaticLeaseKey));
    for (const trace of writerTraces(writerEvidence)) {
      for (const step of trace.steps) {
        if (step.op === "issue") {
          issues.set(step.decision_id, step);
          continue;
        }
        if (step.op !== "close_lease" || !step.requeue) continue;
        const issue = issues.get(step.decision_id);
        if (issue === undefined ||
            issue.trigger.source_event_id === null ||
            !isDramaticPendingDecision(issue.trigger)) {
          continue;
        }
        const key = dramaticLeaseKey(issue.trigger);
        if (!pendingKeys.has(key)) continue;
        const previous = requeuedByKey.get(key);
        if (previous === undefined || issue.order > previous.order) {
          requeuedByKey.set(key, issue);
        }
      }
    }
    for (const issue of requeuedByKey.values()) {
      if (!matchesStoredDecision(issue.decision_id, issue.trigger)) continue;
      matched.add(issue.decision_id);
    }
  }

  return [...matched].sort((left, right) => left.localeCompare(right));
}

function historicalContinuationAllowed(
  snapshot: SaveSnapshot,
  eventId: string,
  planReplay: PlanCompleteChainReplay,
): boolean {
  // rs_m6.1 predates the later per-event continuation budget. Its writer
  // queued every eligible completion/reply deadline directly.
  return snapshot.versions.ruleset_version === "rs_m6.1" ||
    planReplay.continuationAllowedEventIds.has(eventId);
}

function rebuiltReplyWaits(
  snapshot: SaveSnapshot,
  planReplay: PlanCompleteChainReplay,
): { readonly awaitingReply: NonNullable<EngineState["runtime"]["awaitingReply"]>; readonly due: PendingDecision[] } {
  const awaiting: Record<string, { untilTick: number; sourceEventId: string }> = {};
  for (const event of [...snapshot.events].sort((left, right) => left.seq - right.seq)) {
    if (event.type === "action_started" && event.actor_id !== null) delete awaiting[event.actor_id];
    if (event.type === "utterance") {
      const addressees = event.payload["addressee_ids"];
      if (Array.isArray(addressees)) {
        for (const actorId of addressees) if (typeof actorId === "string") delete awaiting[actorId];
      }
    }
    if (event.type === "action_completed" && event.actor_id !== null &&
        event.payload["action_type"] === "talk_to" &&
        event.perceived_by.some((actorId) => actorId !== event.actor_id) &&
        historicalContinuationAllowed(snapshot, event.event_id, planReplay)) {
      awaiting[event.actor_id] = { untilTick: event.tick + 8, sourceEventId: event.event_id };
    }
  }
  const due: PendingDecision[] = [];
  for (const [actorId, wait] of Object.entries(awaiting)) {
    if (wait.untilTick > snapshot.state.sim_tick) continue;
    due.push({
      actor_id: actorId,
      reason: "plan_complete",
      source_event_id: wait.sourceEventId,
      not_before_tick: wait.untilTick,
    });
    delete awaiting[actorId];
  }
  return { awaitingReply: awaiting, due };
}

interface HistoricalBusyAction {
  readonly endTick: number;
  readonly interruptible: boolean;
}

function eventActionIsInterruptible(snapshot: SaveSnapshot, event: CommittedEvent): boolean {
  const targetId = event.payload["target_id"];
  const affordanceId = event.payload["affordance_id"];
  if (typeof targetId !== "string" || typeof affordanceId !== "string") return true;
  return snapshot.world_config.scene.objects.find((object) => object.object_id === targetId)
    ?.affordances.find((affordance) => affordance.affordance_id === affordanceId)
    ?.interruptible ?? true;
}

function rebuiltPendingFromEvents(
  snapshot: SaveSnapshot,
  state: EngineState,
  planReplay: PlanCompleteChainReplay,
): PendingDecision[] {
  let queue: PendingDecision[] = [];
  const inferredLeasedSources = new Set<string>();
  const busy = new Map<string, HistoricalBusyAction>();
  const events = [...state.events].sort((left, right) => left.seq - right.seq);
  const eventsById = new Map(events.map((event) => [event.event_id, event]));
  const eventuallyConsumedSources = new Set(events.flatMap((event) =>
    event.type === "action_started" || event.type === "decision_fallback"
      ? event.cause_event_ids
      : []));
  const sortQueue = (): void => {
    queue.sort((left, right) =>
      PENDING_PRIORITY[right.reason] - PENDING_PRIORITY[left.reason] ||
      left.not_before_tick - right.not_before_tick ||
      left.actor_id.localeCompare(right.actor_id));
  };
  const add = (pending: PendingDecision): void => {
    const actorBusy = busy.get(pending.actor_id);
    const queuedForReason = queue.find((entry) =>
      entry.actor_id === pending.actor_id &&
      entry.reason === pending.reason &&
      entry.source_event_id !== pending.source_event_id &&
      (entry.source_event_id === null || !inferredLeasedSources.has(entry.source_event_id)));
    const queuedSource = queuedForReason?.source_event_id;
    const queuedEvent = queuedSource === null || queuedSource === undefined
      ? undefined
      : eventsById.get(queuedSource);
    const pendingEvent = pending.source_event_id === null
      ? undefined
      : eventsById.get(pending.source_event_id);
    // Portable history has no lease-open event. A later commit therefore does
    // not prove that the first of two identical flickers was leased when the
    // second arrived: live enqueue coalesces them if both were still queued.
    // An exact local save can supply private evidence that the blocker was an
    // open lease. A generic portable file cannot distinguish that boundary
    // from two never-leased flickers, so its observable queued copy wins.
    const coalescedPowerFlickers = pending.reason === "perceived_event" &&
      queuedEvent?.type === "environment_event" &&
      queuedEvent.payload["kind"] === "env_power_flicker" &&
      pendingEvent?.type === "environment_event" &&
      pendingEvent.payload["kind"] === "env_power_flicker";
    const firstWasLeased = actorBusy?.interruptible !== false &&
      queuedSource !== null &&
      queuedSource !== undefined &&
      eventuallyConsumedSources.has(queuedSource) &&
      !coalescedPowerFlickers;
    if (firstWasLeased) {
      inferredLeasedSources.add(queuedSource);
    }
    queue = enqueuePendingDecision(
      { ...state, pendingDecisions: queue },
      pending,
      {
        busyUntil: actorBusy?.interruptible === false ? actorBusy.endTick : null,
        retainedLeasedSources: inferredLeasedSources,
      },
    ).pendingDecisions;
  };
  const consume = (event: CommittedEvent): void => {
    if (event.actor_id === null || event.decision_id === null) return;
    const encodedReason = event.type === "decision_fallback" ? event.payload["trigger_reason"] : undefined;
    const candidates = queue
      .map((pending, index) => ({ pending, index }))
      .filter(({ pending }) =>
        pending.actor_id === event.actor_id &&
        pending.source_event_id !== null &&
        event.cause_event_ids.some((causeEventId) => causeEventId === pending.source_event_id) &&
        (typeof encodedReason !== "string" || pending.reason === encodedReason))
      .sort((left, right) =>
        PENDING_PRIORITY[right.pending.reason] - PENDING_PRIORITY[left.pending.reason] ||
        left.pending.not_before_tick - right.pending.not_before_tick);
    const consumed = candidates[0];
    if (consumed !== undefined) {
      if (consumed.pending.source_event_id !== null) {
        inferredLeasedSources.delete(consumed.pending.source_event_id);
      }
      queue.splice(consumed.index, 1);
    }
  };

  events.forEach((event, index) => {
    if (event.type === "action_started" || event.type === "decision_fallback") consume(event);

    if (event.type === "action_started" && event.actor_id !== null) {
      const endTick = event.payload["end_tick"];
      const action = {
        endTick: typeof endTick === "number" ? endTick : event.tick,
        interruptible: eventActionIsInterruptible(snapshot, event),
      };
      busy.set(event.actor_id, action);
      if (!action.interruptible) {
        for (let pendingIndex = 0; pendingIndex < queue.length; pendingIndex += 1) {
          const pending = queue[pendingIndex];
          if (pending?.actor_id === event.actor_id && pending.not_before_tick < action.endTick) {
            queue[pendingIndex] = { ...pending, not_before_tick: action.endTick };
          }
        }
        sortQueue();
      }
    }

    if (event.type === "action_interrupted" && event.actor_id !== null) {
      busy.delete(event.actor_id);
      const replacedBySameDecision = event.decision_id !== null && events.slice(index + 1).some((later) =>
        later.state_version === event.state_version &&
        later.type === "action_started" &&
        later.actor_id === event.actor_id &&
        later.decision_id === event.decision_id);
      if (!replacedBySameDecision) {
        add({
          actor_id: event.actor_id,
          reason: "interrupted",
          source_event_id: event.event_id,
          not_before_tick: event.tick,
        });
      }
    }

    if (event.type === "action_completed" && event.actor_id !== null) {
      busy.delete(event.actor_id);
      const spokeToSomeone = event.payload["action_type"] === "talk_to" &&
        event.perceived_by.some((actorId) => actorId !== event.actor_id);
      if ((event.payload["plan_completed"] === true ||
            (event.payload["plan_completed"] === undefined &&
              legacyCompletionHadIntent(snapshot, event) === true)) &&
          !spokeToSomeone &&
          historicalContinuationAllowed(snapshot, event.event_id, planReplay)) {
        add({
          actor_id: event.actor_id,
          reason: "plan_complete",
          source_event_id: event.event_id,
          not_before_tick: event.tick,
        });
      }
    }

    if (event.type === "environment_event" && event.actor_id !== null &&
        event.payload["kind"] === "path_rerouted") {
      const current = busy.get(event.actor_id);
      const endTick = event.payload["end_tick"];
      if (current !== undefined && typeof endTick === "number") {
        busy.set(event.actor_id, { ...current, endTick });
      }
    }

    if (event.type === "utterance") {
      const addressees = event.payload["addressee_ids"];
      if (Array.isArray(addressees)) {
        for (const actorId of addressees) {
          if (typeof actorId === "string") {
            add({
              actor_id: actorId,
              reason: "addressed",
              source_event_id: event.event_id,
              not_before_tick: event.tick + 1,
            });
          }
        }
      }
    }

    const perceivedActors = [...event.perceived_by]
      .filter((actorId) => isPerceivedEventStarter(event, actorId))
      .sort((left, right) => left.localeCompare(right));
    perceivedActors.forEach((actorId, witnessIndex) => {
      add({
          actor_id: actorId,
          reason: "perceived_event",
          source_event_id: event.event_id,
          not_before_tick: event.tick +
            (event.type === "environment_event" &&
              (state.runtime.rulesetVersion === "rs_m7.1"
                ? event.source === "director"
                : event.payload["kind"] === "env_package_arrives")
              ? witnessIndex
              : 0),
        });
    });

    if (event.type === "thread_opened" || event.type === "thread_progressed") {
      const threadId = event.payload["thread_id"];
      const thread = state.world.threads.find((entry) => entry.thread_id === threadId);
      for (const actorId of thread?.participant_ids ?? []) {
        add({
          actor_id: actorId,
          reason: "thread_beat",
          source_event_id: event.event_id,
          not_before_tick: event.tick,
        });
      }
    }
  });
  return normalizedDramaticPending(state, queue, inferredLeasedSources);
}

interface PortableRestoreRules {
  readonly restoreInFlight: typeof restoredInFlight;
  readonly rebuildPending: typeof rebuiltPendingFromEvents;
  readonly rulesetVersion: RulesetVersion;
}

function portableRestoreRules(version: string): PortableRestoreRules {
  if (!isRulesetVersion(version)) throw new AppError("VERSION_UNSUPPORTED");
  return {
    restoreInFlight: restoredInFlight,
    rebuildPending: rebuiltPendingFromEvents,
    rulesetVersion: version,
  };
}

function stateFromSnapshot(
  snapshot: SaveSnapshot,
  runId: string,
  savedState?: EngineState,
  runVersions?: KnownRunVersions,
  sourceWorldConfig?: WorldConfig,
): EngineState {
  const rules = portableRestoreRules(runVersions?.ruleset_version ?? snapshot.versions.ruleset_version);
  const privateState = savedStateMatchesSnapshot(savedState, snapshot) ? savedState : undefined;
  const profileFactTexts = Object.fromEntries(snapshot.profiles.flatMap((profile) => [
    ...profile.backstory_facts.map((fact) => [fact.fact_id, fact.text] as const),
    ...profile.secrets.map((fact) => [fact.fact_id, fact.text] as const),
  ]));
  const knownFactIds = new Set(snapshot.state.knowledge.map((entry) => entry.fact_id));
  const legacyFacts = legacyFactTexts(snapshot).texts;
  const factTexts = {
    ...(privateState === undefined ? legacyFacts : profileFactTexts),
    ...Object.fromEntries(Object.entries(privateState?.runtime.factTexts ?? {}).filter(([factId]) =>
      knownFactIds.has(factId))),
  };
  const events = snapshot.events.map((event) => ({ ...event, run_id: runId }));
  const planReplay = replayPlanCompleteChains(
    events,
    snapshot.state.threads,
    snapshot.state.sim_tick,
    rules.rulesetVersion,
  );
  const lastModelDecisionTick = Object.fromEntries(snapshot.profiles.flatMap((profile) => {
    const modelTicks = events
      .filter((event) => event.actor_id === profile.character_id && event.source === "model")
      .map((event) => event.tick);
    return modelTicks.length === 0
      ? []
      : [[profile.character_id, Math.max(...modelTicks)]];
  }));
  const legacyOwners = legacyItemOwners(snapshot);
  const items = Object.fromEntries(snapshot.world_config.items.map((definition) => {
    const privateItem = privateState?.runtime.items[definition.item_id];
    return [
      definition.item_id,
      {
        definition,
        ownerId: privateItem === undefined
          ? legacyOwners.get(definition.item_id) ?? null
          : privateItem.ownerId,
      },
    ];
  }));
  const replyWaits = privateState === undefined
    ? rebuiltReplyWaits(snapshot, planReplay)
    : { awaitingReply: privateState.runtime.awaitingReply ?? {}, due: [] };
  const restoredWorldConfig = sourceWorldConfig ?? privateState?.worldConfig ?? {
    ...snapshot.world_config,
    scene_template_version: runVersions?.scene_template_version ??
      snapshot.versions.scene_template_version ??
      snapshot.versions.content_version,
  };
  const restored: EngineState = {
    ...(rules.rulesetVersion === "rs_m7.1" && snapshot.persona_setup !== undefined
      ? {
          personaSetup: structuredClone(snapshot.persona_setup),
          personaSeed: snapshot.seed,
        }
      : {}),
    worldConfig: restoredWorldConfig,
    profiles: snapshot.profiles,
    world: { ...snapshot.state, run_id: runId },
    memories: snapshot.memories,
    events,
    pendingDecisions: [],
    eventChainHead: eventChainHead(events),
    runtime: {
      decisions: {},
      inFlight: rules.restoreInFlight(snapshot, privateState?.runtime, legacyOwners),
      items,
      factTexts,
      lastModelDecisionTick: privateState?.runtime.lastModelDecisionTick ?? lastModelDecisionTick,
      entertainmentTolerance: privateState?.runtime.entertainmentTolerance ??
        rebuildEntertainmentTolerance(
          events,
          snapshot.state.sim_tick,
          snapshot.persona_setup,
          rules.rulesetVersion,
        ),
      rulesetVersion: rules.rulesetVersion,
      // Private saves persist the cache, but both same-run load and portable
      // import deliberately verify it from committed action causes in order.
      planCompleteChains: planReplay.state,
      ...(planReplay.budget === undefined ? {} : { planCompleteBudget: planReplay.budget }),
      planCompleteSourceOwners: planReplay.sourceOwnerByEventId,
      ...(process.env["COG_DEBUG_CHAIN"] === "1" &&
          privateState?.runtime.chainEndReasonCounts !== undefined
        ? { chainEndReasonCounts: { ...privateState.runtime.chainEndReasonCounts } }
        : {}),
      awaitingReply: replyWaits.awaitingReply,
    },
  };
  const pendingCandidates = privateState === undefined
    ? rules.rulesetVersion === "rs_core.1"
      ? reconstructedCorePending(snapshot) ?? []
      : [...rules.rebuildPending(snapshot, restored, planReplay), ...replyWaits.due]
    : [
        ...privateState.pendingDecisions,
        ...Object.values(privateState.runtime.decisions).map((decision) => decision.trigger),
      ];
  const previouslyLeasedSources = new Set(privateState === undefined
    ? pendingCandidates.flatMap((candidate, index) =>
        candidate.source_event_id !== null &&
          pendingCandidates.some((later, laterIndex) =>
            laterIndex > index &&
            later.actor_id === candidate.actor_id &&
            later.reason === candidate.reason)
          ? [candidate.source_event_id]
          : [])
    : Object.values(privateState.runtime.decisions).flatMap((decision) =>
        decision.trigger.source_event_id === null ? [] : [decision.trigger.source_event_id]));
  const restoredWithPending = {
    ...restored,
    pendingDecisions: normalizedDramaticPending(restored, pendingCandidates, previouslyLeasedSources),
  };
  return rules.rulesetVersion === "rs_core.1"
    ? restoredWithPending
    : deferPendingForRuleset(restoredWithPending);
}

/** Deterministically projects the public history through its pinned legacy restore rules. */
export function reconstructLegacyPendingDecisions(snapshot: SaveSnapshot): PendingDecision[] {
  return structuredClone(stateFromSnapshot(snapshot, snapshot.run_id).pendingDecisions);
}

function closeReplayStateLeases(state: EngineState): EngineState {
  let next = state;
  const decisions = Object.entries(state.runtime.decisions)
    .sort(([left], [right]) => left.localeCompare(right));
  for (const [decisionId, decision] of decisions) {
    next = enqueuePendingDecision(next, decision.trigger);
    const { [decisionId]: _closed, ...remaining } = next.runtime.decisions;
    next = { ...next, runtime: { ...next.runtime, decisions: remaining } };
  }
  return deferPendingForRuleset(next);
}

function remapEngineState(state: EngineState, runId: string): EngineState {
  const events = state.events.map((event) => ({ ...event, run_id: runId }));
  return {
    ...state,
    world: { ...state.world, run_id: runId },
    events,
    eventChainHead: eventChainHead(events),
  };
}

function snapshotWithoutInactivePersona(snapshot: SaveSnapshot): SaveSnapshot {
  if (snapshot.versions.ruleset_version === "rs_m7.1") return snapshot;
  const { persona_setup: _personaSetup, ...withoutPersona } = snapshot;
  const { persona_setup_hash: _personaSetupHash, ...versions } = snapshot.versions;
  return {
    ...withoutPersona,
    versions: {
      ...versions,
      ...(versions.contract_revision === "1.2"
        ? { contract_revision: "1.1" as const }
        : {}),
    },
  };
}

function attachVersionedEvidence(
  snapshot: SaveSnapshot,
  state: EngineState,
  evidence: WriterEvidence,
  initialStarts: readonly ResolvedStart[] | undefined,
): SaveSnapshot {
  if (evidence.kind !== "1.1") return snapshot;
  const replaySegments = evidence.replaySegments.map((trace) =>
    traceForOutput(trace, snapshot.run_id));
  const personaVersioned = state.runtime.rulesetVersion === "rs_m7.1";
  const personaSetup = state.personaSetup;
  if (personaVersioned && personaSetup === undefined) throw new AppError("INTERNAL");
  return {
    ...snapshot,
    versions: {
      ...snapshot.versions,
      contract_revision: personaVersioned ? "1.2" : "1.1",
      scene_template_version: snapshot.world_config.scene_template_version ??
        snapshot.versions.scene_template_version ?? snapshot.versions.content_version,
      profile_versions: Object.fromEntries(snapshot.profiles.map((profile) => [
        profile.character_id,
        profile.profile_version,
      ])),
      ...(personaVersioned
        ? { persona_setup_hash: personaSetup!.content_hash }
        : {}),
    },
    world_config: {
      ...snapshot.world_config,
      scene_template_version: snapshot.world_config.scene_template_version ??
        snapshot.versions.scene_template_version ?? snapshot.versions.content_version,
    },
    initial_starts: initialStarts as NonNullable<SaveSnapshot["initial_starts"]>,
    ...(personaVersioned ? { persona_setup: personaSetup! } : {}),
    resume_evidence: resumeEvidenceFromState(state),
    decision_records: outputDecisionRecords(evidence, snapshot.run_id),
    replay_trace: traceForOutput(evidence.replayTrace, snapshot.run_id),
    ...(replaySegments.length === 0 ? {} : { replay_segments: replaySegments }),
  };
}

function writerEvidenceWithoutUntapedCoreResume(
  versions: Pick<RunVersions, "ruleset_version">,
  evidence: WriterEvidence | undefined,
): WriterEvidence | undefined {
  return versions.ruleset_version === "rs_core.1" && evidence?.kind === "resumed"
    ? undefined
    : evidence;
}

function resumeWriterForLegacy(run: StoredRun): WriterEvidence | undefined {
  const existing = writerEvidenceWithoutUntapedCoreResume(run.versions, run.writerEvidence);
  if (existing !== undefined) return existing;
  if (run.versions.ruleset_version === "rs_core.1") return undefined;
  const prefix = snapshotFor(
    { ...run, writerEvidence: undefined },
    "sav_resumeprefix",
    "續玩起點",
    run.createdAt,
  );
  if (legacyRestoreIssues(prefix).length > 0) return undefined;
  const prefixThroughSeq = prefix.state.last_event_seq;
  const firstVersion = prefix.events[0]?.state_version ?? prefix.state.state_version;
  const resumeStart: ResumeStart = {
    contract_revision: "1.1",
    prefix_through_seq: prefixThroughSeq,
    prefix_state_version: prefix.state.state_version,
    prefix_sim_tick: prefix.state.sim_tick,
    prefix_state_hash: prefix.state.state_hash,
    prefix_event_chain_head: prefix.event_chain_head,
    prefix_ruleset_version: prefix.versions.ruleset_version,
    unverified_state_versions: {
      from: firstVersion,
      to: prefix.state.state_version,
    },
  };
  return {
    kind: "resumed",
    prefixSnapshot: { ...structuredClone(prefix), events: [] },
    resumeStart,
    replaySegments: [createReplayTrace(run.state, run.decisionOrderHighWater)],
  };
}

function replayEvidenceForPortable(
  snapshot: SaveSnapshot,
  evidence: WriterEvidence,
): SaveSnapshot | RestoreWithEvidence | ResumedLegacyEnvelope {
  if (evidence.kind === "1.1") return snapshot;
  if (evidence.kind === "restore") {
    return {
      snapshot,
      initial_starts: evidence.initialStarts as RestoreWithEvidence["initial_starts"],
      replay_trace: traceForOutput(evidence.replayTrace, snapshot.run_id),
      ...(evidence.replaySegments.length === 0
        ? {}
        : { replay_segments: evidence.replaySegments.map((trace) => traceForOutput(trace, snapshot.run_id)) }),
    };
  }
  return {
    snapshot: snapshot as ResumedLegacyEnvelope["snapshot"],
    prefix_snapshot: evidence.prefixSnapshot as ResumedLegacyEnvelope["prefix_snapshot"],
    resume_start: evidence.resumeStart,
    replay_segments: evidence.replaySegments.map((trace) =>
      traceForOutput(trace, snapshot.run_id)) as ResumedLegacyEnvelope["replay_segments"],
  };
}

function canonicalEqual(left: unknown, right: unknown): boolean {
  return canonicalJson(left as CanonicalJsonValue) === canonicalJson(right as CanonicalJsonValue);
}

function canonicalEqualOptional(left: unknown, right: unknown): boolean {
  if (left === undefined || right === undefined) return left === right;
  return canonicalEqual(left, right);
}

function replayMismatch(detail: string): never {
  throw new AppError("SCHEMA_INVALID", {
    details: {
      restore_issues: [{
        code: "REPLAY_EVIDENCE_MISSING",
        detail: detail.slice(0, 200),
      }],
    },
    retryable: false,
    hint: "stop",
  });
}

function normalizedTraceRecords(trace: ReplayTrace): ReplayTrace {
  return {
    ...structuredClone(trace),
    ...(trace.decision_records === undefined
      ? {}
      : { decision_records: trace.decision_records.map((record) =>
          remapDecisionRecord(record, trace.origin_run_id)) }),
  };
}

interface ReplayedIssue {
  readonly actorId: string;
  readonly trigger: PendingDecision;
  readonly issuedTick: number;
  readonly order: number;
  readonly contextDigest: string;
}

function assertReplayedDecisionRecord(
  trace: ReplayTrace,
  decisionId: string,
  outcome: "model" | "fallback",
  issue: ReplayedIssue,
  result: CommitResult,
  seen: Set<string>,
  requireRecords: boolean,
): void {
  if (trace.decision_records === undefined && !requireRecords) return;
  const matches = (trace.decision_records ?? []).filter((record) =>
    record.decision_id === decisionId);
  if (matches.length !== 1) replayMismatch("decision record count mismatch: " + decisionId);
  const record = matches[0];
  if (record === undefined || seen.has(decisionId)) replayMismatch("duplicate decision record: " + decisionId);
  seen.add(decisionId);
  if (record.actor_id !== issue.actorId ||
      record.reason !== issue.trigger.reason ||
      record.source_event_id !== issue.trigger.source_event_id ||
      record.issued_tick !== issue.issuedTick ||
      record.order !== issue.order ||
      record.outcome !== outcome) {
    replayMismatch("decision record source mismatch: " + decisionId);
  }
  const normalized = remapCommitResult(record.result, trace.origin_run_id);
  if (!canonicalEqual(normalized, result)) {
    replayMismatch("decision record result mismatch: " + decisionId);
  }
}

function replayOneTrace(
  initial: EngineState,
  rawTrace: ReplayTrace,
  requireRecords: boolean,
  allowOpaquePrefixCloses = false,
): EngineState {
  const trace = normalizedTraceRecords(rawTrace);
  let state = initial.world.run_id === trace.origin_run_id
    ? initial
    : remapEngineState(initial, trace.origin_run_id);
  if (state.world.state_hash !== trace.initial_state_hash) {
    replayMismatch("segment initial_state_hash mismatch");
  }
  const initialCheck = trace.checks[0];
  if (initialCheck === undefined ||
      initialCheck.state_version !== state.world.state_version ||
      initialCheck.state_hash !== state.world.state_hash) {
    replayMismatch("segment first check mismatch");
  }
  let checkIndex = 0;
  const issues = new Map<string, ReplayedIssue>();
  const issuedOrders = new Set<number>();
  const seenRecords = new Set<string>();
  const committedDecisionIds: string[] = [];
  let committedCount = 0;
  let opaquePrefixBoundaryOpen = allowOpaquePrefixCloses;

  for (const step of trace.steps) {
    const before = state;
    if (step.op === "advance") {
      opaquePrefixBoundaryOpen = false;
      state = advance(state, step.ticks, new SeededRng(state.world.rng_state)).newState;
    } else if (step.op === "issue") {
      opaquePrefixBoundaryOpen = false;
      if (issues.has(step.decision_id) || issuedOrders.has(step.order) || step.order > trace.order_high_water) {
        replayMismatch("issue identity or order mismatch: " + step.decision_id);
      }
      let issued: ReturnType<typeof issueDecision>;
      try {
        issued = issueDecision(state, {
          actorId: step.trigger.actor_id,
          decisionId: step.decision_id,
          turnId: step.order,
          leaseExpiresAt: step.lease_expires_at,
          trigger: step.trigger,
          maxModelCalls: step.max_model_calls,
          ...(step.semantic_attempt_limit === undefined
            ? {}
            : { semanticAttemptLimit: step.semantic_attempt_limit }),
          issueProfile: step.issue_profile ?? "dramatic",
        });
      } catch {
        replayMismatch("issue step could not be reconstructed: " + step.decision_id);
      }
      state = issued.newState;
      issues.set(step.decision_id, {
        actorId: step.trigger.actor_id,
        trigger: structuredClone(step.trigger),
        issuedTick: before.world.sim_tick,
        order: step.order,
        contextDigest: issued.context.context_digest,
      });
      issuedOrders.add(step.order);
    } else if (step.op === "close_lease") {
      const decision = state.runtime.decisions[step.decision_id];
      if (decision === undefined) {
        // A resumed legacy prefix cannot carry its private pre-upgrade lease
        // contexts. Leading close steps are therefore audit markers only: the
        // cold restore has already rebuilt each real cause into the pending
        // queue, and no model/fallback step may use these unissued ids.
        if (!opaquePrefixBoundaryOpen || issues.has(step.decision_id)) {
          replayMismatch("close_lease references a closed decision");
        }
      } else {
        let closed = step.requeue ? enqueuePendingDecision(state, decision.trigger) : state;
        const { [step.decision_id]: _closed, ...remaining } = closed.runtime.decisions;
        state = { ...closed, runtime: { ...closed.runtime, decisions: remaining } };
      }
    } else if (step.op === "model") {
      opaquePrefixBoundaryOpen = false;
      const issue = issues.get(step.proposal.decision_id);
      if (issue === undefined) replayMismatch("model step has no issue");
      if (step.proposal.context_digest !== issue.contextDigest) {
        replayMismatch("CONTEXT_DIGEST_MISMATCH: " + step.proposal.decision_id);
      }
      const applied = apply(state, step.proposal, new SeededRng(state.world.rng_state));
      if (!applied.ok) replayMismatch("model proposal failed replay: " + applied.error.code);
      state = applied.newState;
      const result = commitResult(before, state, applied.events, step.proposal.decision_id, step.proposal.proposal_id);
      if (isDramaticPendingDecision(issue.trigger)) {
        assertReplayedDecisionRecord(
          trace,
          step.proposal.decision_id,
          "model",
          issue,
          result,
          seenRecords,
          requireRecords,
        );
        committedDecisionIds.push(step.proposal.decision_id);
        committedCount += 1;
      }
    } else {
      opaquePrefixBoundaryOpen = false;
      const issue = issues.get(step.decision_id);
      const decision = state.runtime.decisions[step.decision_id];
      if (issue === undefined || decision === undefined) replayMismatch("fallback step has no issue");
      // ReplayStep.issue has no independently recorded digest in contract 1.1.
      // A model proposal supplies one for the comparison above; fallback and
      // still-open leases have no independent digest until the contract grows
      // such evidence, so structural replay is the strongest available check.
      const applied = applyFallback(
        state,
        step.decision_id,
        step.proposal_id,
        decision.contextDigest,
      );
      if (!applied.ok) replayMismatch("fallback failed replay: " + applied.error.code);
      state = applied.newState;
      const result = commitResult(before, state, applied.events, step.decision_id, null);
      if (isDramaticPendingDecision(issue.trigger)) {
        assertReplayedDecisionRecord(
          trace,
          step.decision_id,
          "fallback",
          issue,
          result,
          seenRecords,
          requireRecords,
        );
        committedDecisionIds.push(step.decision_id);
        committedCount += 1;
      }
    }

    if (state.world.state_version !== before.world.state_version) {
      checkIndex += 1;
      const check = trace.checks[checkIndex];
      if (state.world.state_version !== before.world.state_version + 1 ||
          check === undefined ||
          check.state_version !== state.world.state_version ||
          check.state_hash !== state.world.state_hash) {
        replayMismatch("per-version replay check mismatch");
      }
    }
  }
  if (checkIndex !== trace.checks.length - 1) replayMismatch("unused replay checks");
  if (state.eventChainHead !== trace.origin_event_chain_head) {
    replayMismatch("segment event-chain head mismatch");
  }
  if (trace.decision_records !== undefined || requireRecords) {
    const records = trace.decision_records ?? [];
    const expectedIds = [...committedDecisionIds].sort((left, right) =>
      (issues.get(left)?.order ?? 0) - (issues.get(right)?.order ?? 0));
    const actualIds = records.map((record) => record.decision_id);
    if (seenRecords.size !== committedCount ||
        records.length !== committedCount ||
        new Set(actualIds).size !== actualIds.length ||
        !canonicalEqual(actualIds, expectedIds)) {
      replayMismatch("decision records do not match committed steps");
    }
  }
  return state;
}

function replayTraceChain(
  initial: EngineState,
  traces: readonly ReplayTrace[],
  requireFirstRecords: boolean,
  allowOpaquePrefixCloses = false,
): EngineState {
  if (traces.length === 0) replayMismatch("portable replay has no segment");
  let state = initial;
  traces.forEach((trace, index) => {
    if (index > 0) state = closeReplayStateLeases(state);
    state = replayOneTrace(
      state,
      trace,
      index === 0 ? requireFirstRecords : true,
      index === 0 && allowOpaquePrefixCloses,
    );
  });
  return state;
}

function assertReplayMatchesSnapshot(state: EngineState, snapshot: SaveSnapshot): void {
  const stateWorldConfig = isVersionedRevision(snapshot.versions.contract_revision)
    ? state.worldConfig
    : unmarkedWorldConfig(state.worldConfig);
  if (state.world.run_id !== snapshot.run_id ||
      !canonicalEqual(stateWorldConfig, snapshot.world_config) ||
      !canonicalEqual(state.profiles, snapshot.profiles) ||
      !canonicalEqual(state.world, snapshot.state) ||
      !canonicalEqual(state.memories, snapshot.memories) ||
      !canonicalEqual(state.events, snapshot.events) ||
      (snapshot.versions.ruleset_version === "rs_m7.1" &&
        !canonicalEqualOptional(state.personaSetup, snapshot.persona_setup)) ||
      state.eventChainHead !== snapshot.event_chain_head) {
    replayMismatch("replayed terminal snapshot mismatch");
  }
}

function replayInitialState(
  snapshot: SaveSnapshot,
  initialStarts: readonly ResolvedStart[],
  originRunId: string,
  rulesetVersion: RulesetVersion,
): EngineState {
  const explicitBody = {
    world_config: snapshot.world_config,
    profiles: snapshot.profiles,
    seed: snapshot.seed,
    starts: initialStarts.map((start) => ({
      character_id: start.character_id,
      location_id: start.location_id,
    })),
  } as unknown as CreateRunBody;
  let initialized: InitialRunState | undefined;
  try {
    const explicit = createInitialState(
      explicitBody,
      originRunId,
      snapshot.seed,
      rulesetVersion,
      snapshot.persona_setup,
    );
    if (canonicalEqual(explicit.initialStarts, initialStarts)) initialized = explicit;
  } catch {
    // An omitted starts field intentionally uses the pinned legacy initializer.
  }
  if (initialized === undefined) {
    try {
      const legacy = createInitialState({
        world_config: snapshot.world_config,
        profiles: snapshot.profiles,
        seed: snapshot.seed,
      } as CreateRunBody, originRunId, snapshot.seed, rulesetVersion, snapshot.persona_setup);
      if (canonicalEqual(legacy.initialStarts, initialStarts)) initialized = legacy;
    } catch {
      // Report one stable replay-evidence diagnostic below.
    }
  }
  if (initialized === undefined) replayMismatch("initial_starts do not reproduce the pinned initializer");
  return rulesetVersion === "rs_m7.1" && snapshot.persona_setup !== undefined
    ? {
        ...initialized.state,
        personaSetup: structuredClone(snapshot.persona_setup),
        personaSeed: snapshot.seed,
      }
    : initialized.state;
}

interface ValidatedPortableReplay {
  readonly state: EngineState;
  readonly evidence: WriterEvidence;
  readonly initialStarts: readonly ResolvedStart[] | undefined;
}

function validateVersionedReplay(snapshot: SaveSnapshot): ValidatedPortableReplay {
  const trace = snapshot.replay_trace;
  const starts = snapshot.initial_starts;
  if (trace === undefined || starts === undefined || snapshot.resume_evidence === undefined) {
    replayMismatch("1.1 snapshot is missing replay evidence");
  }
  const ruleset = snapshot.versions.ruleset_version;
  if (!isRulesetVersion(ruleset)) throw new AppError("VERSION_UNSUPPORTED");
  const traces = [trace, ...(snapshot.replay_segments ?? [])].map(normalizedTraceRecords);
  const initial = replayInitialState(snapshot, starts, traces[0]?.origin_run_id ?? snapshot.run_id, ruleset);
  const state = replayTraceChain(initial, traces, true);
  assertReplayMatchesSnapshot(state, snapshot);
  let observed: ResumeEvidence;
  try {
    observed = resumeEvidenceFromState(state);
  } catch {
    replayMismatch("replayed state cannot produce resume evidence");
  }
  if (!canonicalEqual(observed, snapshot.resume_evidence)) {
    replayMismatch("resume_evidence does not match replayed state");
  }
  const expectedRecords = traces.flatMap((candidate) => candidate.decision_records ?? [])
    .map((record) => remapDecisionRecord(record, snapshot.run_id))
    .sort((left, right) => left.order - right.order);
  if (!canonicalEqual(expectedRecords, snapshot.decision_records ?? [])) {
    replayMismatch("top-level decision_records mismatch");
  }
  return {
    state,
    evidence: { kind: "1.1", replayTrace: traces[0] as ReplayTrace, replaySegments: traces.slice(1) },
    initialStarts: starts,
  };
}

function validateRestoreReplay(envelope: RestoreWithEvidence): ValidatedPortableReplay {
  const snapshot = envelope.snapshot;
  if (snapshot.versions.contract_revision === "1.2") {
    if (!canonicalEqual(snapshot.initial_starts, envelope.initial_starts) ||
        !canonicalEqual(snapshot.replay_trace, envelope.replay_trace) ||
        !canonicalEqual(snapshot.replay_segments ?? [], envelope.replay_segments ?? [])) {
      replayMismatch("inner and outer versioned replay evidence mismatch");
    }
    return validateVersionedReplay(snapshot);
  }
  const ruleset = snapshot.versions.ruleset_version;
  if (!isRulesetVersion(ruleset)) throw new AppError("VERSION_UNSUPPORTED");
  const traces = [envelope.replay_trace, ...(envelope.replay_segments ?? [])]
    .map(normalizedTraceRecords);
  const initial = replayInitialState(
    snapshot,
    envelope.initial_starts,
    traces[0]?.origin_run_id ?? snapshot.run_id,
    ruleset,
  );
  const state = replayTraceChain(initial, traces, envelope.replay_trace.decision_records !== undefined);
  assertReplayMatchesSnapshot(state, snapshot);
  return {
    state,
    evidence: {
      kind: "restore",
      initialStarts: envelope.initial_starts,
      replayTrace: traces[0] as ReplayTrace,
      replaySegments: traces.slice(1),
    },
    initialStarts: envelope.initial_starts,
  };
}

function validateResumedReplay(envelope: ResumedLegacyEnvelope): ValidatedPortableReplay {
  const snapshot = envelope.snapshot as SaveSnapshot;
  const prefixSnapshot = envelope.prefix_snapshot as SaveSnapshot;
  const marker = envelope.resume_start;
  const snapshotImmutable = {
    schema_version: snapshot.schema_version,
    versions: snapshot.versions,
    seed: snapshot.seed,
    world_config: snapshot.world_config,
    profiles: snapshot.profiles,
  };
  const prefixImmutable = {
    schema_version: prefixSnapshot.schema_version,
    versions: prefixSnapshot.versions,
    seed: prefixSnapshot.seed,
    world_config: prefixSnapshot.world_config,
    profiles: prefixSnapshot.profiles,
  };
  if (snapshot.run_id !== prefixSnapshot.run_id ||
      !canonicalEqual(snapshotImmutable, prefixImmutable) ||
      snapshot.versions.ruleset_version !== marker.prefix_ruleset_version) {
    replayMismatch("resumed prefix immutable fields mismatch");
  }
  if (!isRulesetVersion(marker.prefix_ruleset_version)) {
    throw new AppError("VERSION_UNSUPPORTED");
  }
  const prefixEvents = snapshot.events.filter((event) => event.seq <= marker.prefix_through_seq);
  const prefix: SaveSnapshot = {
    ...structuredClone(prefixSnapshot),
    events: prefixEvents,
    event_chain_head: marker.prefix_event_chain_head,
  };
  if (!snapshotHistoryIsValid(prefix) ||
      prefix.state.state_version !== marker.prefix_state_version ||
      prefix.state.sim_tick !== marker.prefix_sim_tick ||
      prefix.state.state_hash !== marker.prefix_state_hash ||
      prefix.state.last_event_seq !== marker.prefix_through_seq ||
      eventChainHead(prefixEvents) !== marker.prefix_event_chain_head) {
    replayMismatch("resumed prefix marker mismatch");
  }
  const firstVersion = prefixEvents[0]?.state_version ?? marker.prefix_state_version;
  if (marker.unverified_state_versions.from !== firstVersion ||
      marker.unverified_state_versions.to !== marker.prefix_state_version) {
    replayMismatch("resumed unverified_state_versions mismatch");
  }
  refuseLossyRestore(legacyRestoreIssues(prefix));
  const prefixState = stateFromSnapshot(
    prefix,
    prefix.run_id,
    undefined,
    versionsFromSnapshot(prefix),
  );
  const writerEventValidator = validatorFor<CommittedEvent>("WriterEvent11");
  for (const event of snapshot.events.filter((candidate) =>
    candidate.seq > marker.prefix_through_seq)) {
    if (!writerEventValidator(event)) replayMismatch("post-resume event is not WriterEvent11");
  }
  const traces = envelope.replay_segments.map(normalizedTraceRecords);
  const state = replayTraceChain(prefixState, traces, true, true);
  assertReplayMatchesSnapshot(state, snapshot);
  return {
    state,
    evidence: {
      kind: "resumed",
      prefixSnapshot: structuredClone(prefixSnapshot),
      resumeStart: structuredClone(marker),
      replaySegments: traces,
    },
    initialStarts: undefined,
  };
}

function rebindResumedEvidence(
  evidence: WriterEvidence,
  sourceSnapshot: SaveSnapshot,
  runId: string,
  saveId: string,
  createdAt: string,
): WriterEvidence {
  if (evidence.kind !== "resumed") return evidence;
  const prefixEvents = sourceSnapshot.events
    .filter((event) => event.seq <= evidence.resumeStart.prefix_through_seq)
    .map((event) => ({ ...event, run_id: runId }));
  const prefixHead = eventChainHead(prefixEvents);
  return {
    ...evidence,
    prefixSnapshot: {
      ...structuredClone(evidence.prefixSnapshot),
      save_id: saveId,
      run_id: runId,
      created_at: createdAt,
      state: { ...evidence.prefixSnapshot.state, run_id: runId },
      events: [],
      event_chain_head: prefixHead,
    },
    resumeStart: {
      ...evidence.resumeStart,
      prefix_event_chain_head: prefixHead,
    },
  };
}

// A response that fails its own contract is a server bug: report INTERNAL, and with COG_DEBUG_ERRORS=1 log which
// contract failed and the validator's error paths (schema paths only, no payload values).
function selfCheckFailure(contract: string, errors: unknown): AppError {
  if (process.env["COG_DEBUG_ERRORS"] === "1") {
    const paths = Array.isArray(errors)
      ? errors.map((entry) => isRecord(entry) ? String(entry["instancePath"]) + " " + String(entry["message"]) : "?")
      : [];
    console.error("[cog-server] response failed its contract", contract, paths.slice(0, 10));
  }
  return new AppError("INTERNAL");
}

function printChainEndReasons(state: Pick<EngineState, "runtime">): void {
  if (process.env["COG_DEBUG_CHAIN"] !== "1") return;
  const counts = Object.fromEntries(
    Object.entries(state.runtime.chainEndReasonCounts ?? {})
      .sort(([left], [right]) => left.localeCompare(right)),
  );
  console.log("[chain-end] " + JSON.stringify(counts));
}

export async function createServer(options: ServerOptions = {}): Promise<CogServer> {
  const id = options.idFactory ?? randomId;
  const maxBudgetCalls = options.budgetLimits?.maxCalls ?? DEFAULT_BUDGET_MAX_CALLS;
  const maxBudgetUsd = options.budgetLimits?.maxUsd ?? DEFAULT_BUDGET_MAX_USD;
  const maxBudgetTokens = options.budgetLimits?.maxTokens ?? DEFAULT_BUDGET_MAX_TOKENS;
  if (!Number.isSafeInteger(maxBudgetCalls) || maxBudgetCalls < 0 ||
      !Number.isFinite(maxBudgetUsd) || maxBudgetUsd < 0 || maxBudgetUsd > 1_000_000 ||
      !Number.isSafeInteger(maxBudgetTokens) || maxBudgetTokens < 0) {
    throw new RangeError("Invalid server budget limits.");
  }
  const database = new GameDatabase(
    options.databasePath ?? process.env["COG_DATABASE_PATH"] ?? "cog.sqlite",
    {
      maxCalls: maxBudgetCalls,
      maxUsdNanos: Math.round(maxBudgetUsd * NANOS_PER_USD),
      maxTokens: maxBudgetTokens,
    },
    legacyUsageCostNanos,
    historicalPriceForModel,
    options.databaseMigrationHooks,
  );
  const clock = options.clock ?? { now: () => new Date() };
  const leaseSeconds = options.leaseSeconds ?? 120;
  const graceTicks = options.decisionGraceTicks ?? 5;
  const maxModelCalls = options.maxModelCalls ?? 3;
  const semanticAttemptLimit = options.semanticAttemptLimit ?? 3;
  if (!Number.isInteger(semanticAttemptLimit) ||
      semanticAttemptLimit < 1 || semanticAttemptLimit > 3) {
    throw new RangeError("Invalid semantic attempt limit.");
  }
  const app = Fastify({ logger: false, bodyLimit: PORTABLE_SAVE_LIMIT_BYTES * 16 });
  const rawJsonBodies = new WeakMap<FastifyRequest, string>();
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser(
    "application/json",
    { parseAs: "string" },
    (request, body, done) => {
      const raw = body as string;
      rawJsonBodies.set(request, raw);
      try {
        done(null, JSON.parse(raw));
      } catch {
        done(Object.assign(new SyntaxError("Invalid JSON body."), {
          code: "FST_ERR_CTP_INVALID_JSON",
          statusCode: 400,
        }), undefined);
      }
    },
  );
  await app.register(cookie);
  const players = new WeakMap<FastifyRequest, string>();
  const queues = new Map<string, Promise<void>>();

  Object.defineProperty(app, "gameDatabase", { value: database, enumerable: true });

  async function withRunLock<T>(runId: string, task: () => Promise<T> | T): Promise<T> {
    const previous = queues.get(runId) ?? Promise.resolve();
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => gate);
    queues.set(runId, tail);
    await previous;
    try {
      return await task();
    } finally {
      release();
      if (queues.get(runId) === tail) queues.delete(runId);
    }
  }

  function playerId(request: FastifyRequest): string {
    const player = players.get(request);
    if (player === undefined) throw new AppError("INTERNAL");
    return player;
  }

  function ownedRun(request: FastifyRequest, runId: string): StoredRun {
    const run = database.getRun(runId, playerId(request));
    if (run === undefined) throw new AppError("RUN_NOT_FOUND", { details: { run_id: runId } });
    const writerEvidence = writerEvidenceWithoutUntapedCoreResume(
      run.versions,
      run.writerEvidence,
    );
    return writerEvidence === run.writerEvidence ? run : { ...run, writerEvidence };
  }

  function writableRun(request: FastifyRequest, runId: string): StoredRun {
    const run = ownedRun(request, runId);
    const epoch = request.headers["x-run-lock-epoch"];
    if (typeof epoch !== "string" || epoch !== String(run.lockEpoch) || run.lockEpoch === 0) {
      throw new AppError("RUN_LOCKED", { details: { run_id: runId, current_state_version: run.state.world.state_version } });
    }
    return run;
  }

  function continuableRun(request: FastifyRequest, runId: string): StoredRun {
    const run = writableRun(request, runId);
    ensureSupportedRunVersions(run.versions);
    return run;
  }

  function writerForOperation(run: StoredRun): WriterEvidence | undefined {
    return run.writerEvidence ?? resumeWriterForLegacy(run);
  }

  function beginWriterAtLegacyLeaseBoundary(
    run: StoredRun,
    initialState: EngineState,
  ): {
    readonly state: EngineState;
    readonly writerEvidence: WriterEvidence | undefined;
    readonly expiredDecisionIds: readonly string[];
    readonly started: boolean;
  } {
    if (run.writerEvidence !== undefined) {
      return {
        state: initialState,
        writerEvidence: run.writerEvidence,
        expiredDecisionIds: [],
        started: false,
      };
    }
    if (run.writerStarted) {
      return {
        state: initialState,
        writerEvidence: undefined,
        expiredDecisionIds: [],
        started: false,
      };
    }
    const openDecisions = database.openDecisions(run.runId);
    if (openDecisions.length === 0) {
      return {
        state: initialState,
        writerEvidence: undefined,
        expiredDecisionIds: [],
        started: false,
      };
    }
    let writerEvidence = resumeWriterForLegacy(run);
    if (writerEvidence === undefined) {
      return {
        state: initialState,
        writerEvidence: undefined,
        expiredDecisionIds: [],
        started: false,
      };
    }
    let state = initialState;
    const expiredDecisionIds: string[] = [];
    for (const decision of openDecisions) {
      const beforeClose = state;
      const requeue = storedDecisionHasCause(state, decision);
      state = requeue
        ? invalidateDecisionLease(state, decision)
        : discardDecisionLease(state, decision);
      writerEvidence = appendWriterStep(writerEvidence, {
        op: "close_lease",
        decision_id: decision.decisionId,
        requeue,
      }, beforeClose, state);
      expiredDecisionIds.push(decision.decisionId);
    }
    return { state, writerEvidence, expiredDecisionIds, started: true };
  }

  function completedDecisionRecord(
    run: StoredRun,
    decision: StoredDecision,
    outcome: "model" | "fallback",
    result: CommitResult,
    abandon?: AbandonRequest,
  ): DramaticDecisionRecord | undefined {
    if (decision.sourceEventId === null || !isDramaticPendingDecision({
      actor_id: decision.actorId,
      reason: decision.reason as PendingDecision["reason"],
      source_event_id: decision.sourceEventId,
      not_before_tick: decision.issuedTick,
    })) {
      // rs_core.1 also leased idle decisions. They resolve normally, but are
      // intentionally absent from the later dramatic-decision evidence type.
      if (run.versions.ruleset_version === "rs_core.1" && decision.reason === "idle") return undefined;
      throw new AppError("INTERNAL");
    }
    const dispatchIds = database.budgetRequests(run.runId)
      .filter((request) => request.decisionId === decision.decisionId)
      .map((request) => request.requestId);
    return {
      decision_id: decision.decisionId,
      actor_id: decision.actorId,
      reason: decision.reason as DramaticDecisionRecord["reason"],
      source_event_id: decision.sourceEventId,
      issued_tick: decision.issuedTick,
      order: decision.order,
      outcome,
      ...(abandon === undefined
        ? {}
        : { abandon_reason: abandon.reason, attempts_used: abandon.attempts_used }),
      dispatch_kind: dispatchIds.length > 0
        ? "paid"
        : run.schedulerMode === "mock"
          ? "mock"
          : "none",
      dispatch_ids: dispatchIds as DramaticDecisionRecord["dispatch_ids"],
      result: structuredClone(result) as DramaticDecisionRecord["result"],
    };
  }

  function loadInvalidatedLeaseKeysOnCurrentTimeline(run: StoredRun): ReadonlySet<string> {
    const currentEvents = new Map(run.state.events.map((event) => [event.event_id, JSON.stringify(event)]));
    return new Set(database.loadInvalidatedDecisions(run.runId).flatMap((decision) =>
      decision.sourceEventId !== null &&
      decision.sourceEvent !== null &&
      currentEvents.get(decision.sourceEventId) === JSON.stringify(decision.sourceEvent)
        ? [dramaticLeaseKey({
            actor_id: decision.actorId,
            reason: decision.context.trigger.reason,
            source_event_id: decision.sourceEventId,
          })]
        : []));
  }

  function verifyDecision(
    run: StoredRun,
    decisionId: string,
    recordExpiredProposal = false,
  ): StoredDecision {
    const decision = database.getDecision(run.runId, decisionId);
    if (decision === undefined) {
      throw new AppError("DECISION_NOT_FOUND", { details: { run_id: run.runId, decision_id: decisionId } });
    }
    if (clock.now().getTime() > decision.expiresAtMs) {
      const failure = new AppError("DECISION_EXPIRED", {
        details: { run_id: run.runId, decision_id: decisionId },
      });
      if (decision.status === "open") {
        const semanticRepair = recordExpiredProposal
          ? proposalRepairEvidence(database, run, decision, {
              kind: "stale",
              details: [failure.message],
            })
          : undefined;
        const prepared = deferPendingForRuleset(run.state);
        const requeue = storedDecisionHasCause(prepared, decision);
        const invalidated = requeue
          ? invalidateDecisionLease(prepared, decision)
          : discardDecisionLease(prepared, decision);
        const writer = run.writerEvidence;
        const recorded = writer === undefined
          ? undefined
          : appendWriterStep(writer, {
              op: "close_lease",
              decision_id: decision.decisionId,
              requeue,
            }, prepared, invalidated);
        database.commitState(
          run.runId,
          invalidated,
          run.state.events.length,
          run.state.memories.length,
          {
            expiredDecisionIds: [decision.decisionId],
            writerEvidence: recorded,
            ...(semanticRepair === undefined ? {} : { semanticRepair }),
          },
        );
      }
      throw failure;
    }
    if (decision.status !== "open") {
      throw new AppError("DECISION_ALREADY_RESOLVED", { details: { run_id: run.runId, decision_id: decisionId } });
    }
    if (!storedDecisionHasCause(run.state, decision)) {
      const failure = new AppError("DECISION_EXPIRED", {
        details: { run_id: run.runId, decision_id: decisionId },
      });
      const semanticRepair = recordExpiredProposal
        ? proposalRepairEvidence(database, run, decision, {
            kind: "stale",
            details: [failure.message],
          })
        : undefined;
      const discarded = discardDecisionLease(run.state, decision);
      const writer = run.writerEvidence;
      const recorded = writer === undefined
        ? undefined
        : appendWriterStep(writer, {
            op: "close_lease",
            decision_id: decision.decisionId,
            requeue: false,
          }, run.state, discarded);
      database.commitState(
        run.runId,
        discarded,
        run.state.events.length,
        run.state.memories.length,
        {
          expiredDecisionIds: [decision.decisionId],
          writerEvidence: recorded,
          ...(semanticRepair === undefined ? {} : { semanticRepair }),
        },
      );
      throw failure;
    }
    return decision;
  }

  app.addHook("onRequest", async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE];
    let player = token === undefined ? undefined : database.playerForSession(token);
    if (player === undefined) {
      const sessionToken = id("ses");
      player = id("ply");
      database.createSession(sessionToken, player, clock.now().toISOString());
      reply.setCookie(SESSION_COOKIE, sessionToken, {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
      });
    }
    players.set(request, player);
  });

  app.setErrorHandler((caught, request, reply) => {
    // Opt-in diagnostics: logs the error (never request bodies or headers) when COG_DEBUG_ERRORS=1.
    if (process.env["COG_DEBUG_ERRORS"] === "1" && !(caught instanceof AppError)) {
      console.error("[cog-server] unexpected error on", request.method, request.routeOptions.url, caught);
    }
    const error = caught instanceof AppError
      ? caught
      : (isRecord(caught) && caught["code"] === "FST_ERR_CTP_BODY_TOO_LARGE")
        ? new AppError("SCHEMA_INVALID", {
            status: 413,
            retryable: false,
            hint: "stop",
          })
      : (isRecord(caught) && (caught["code"] === "FST_ERR_CTP_INVALID_JSON" || caught["statusCode"] === 400))
        ? new AppError("SCHEMA_INVALID")
        : new AppError("INTERNAL");
    const response = errorResponse(error, id("req"));
    if (!errorResponseValidator(response)) {
      reply.status(500).send({
        schema_version: "cog.v1",
        request_id: id("req"),
        error: {
          code: "INTERNAL",
          http_status: 500,
          message: "伺服器暫時無法完成請求。",
          retryable: true,
          retry_hint: { kind: "resend_same", attempts_left: 0 },
          violations: [],
        },
      } satisfies ErrorResponse);
      return;
    }
    if (error.retryAfterMs !== undefined) {
      reply.header("Retry-After", String(Math.max(1, Math.ceil(error.retryAfterMs / 1_000))));
    }
    reply.status(statusFor(error)).send(response);
  });

  app.post("/v1/runs", async (request, reply) => {
    const body = validateCreateRun(request.body);
    const runId = id("run");
    const seed = body.seed ?? DEFAULT_SEED;
    const rulesetVersion = body.ruleset_version ?? DEFAULT_CREATE_RULESET_VERSION;
    const initialized = (() => {
      try {
        return createInitialState(body, runId, seed, rulesetVersion);
      } catch (error) {
        return createRunFieldError(error);
      }
    })();
    assertCreatePersonaSetup(initialized.state);
    const versions = runVersionsForCreate(body, rulesetVersion);
    const writerEvidence: WriterEvidence = {
      kind: "1.1",
      replayTrace: createReplayTrace(initialized.state),
      replaySegments: [],
    };
    database.createRun(
      runId,
      playerId(request),
      seed,
      initialized.state,
      clock.now().toISOString(),
      versions,
      initialized.initialStarts,
      body.scheduler_mode ?? "paid",
      writerEvidence,
    );
    const response: CreateRunResponse = {
      schema_version: "cog.v1",
      run_id: runId,
      state_version: initialized.state.world.state_version,
      sim_tick: initialized.state.world.sim_tick,
      state: initialized.state.world,
      events: initialized.state.events,
      event_chain_head: initialized.state.eventChainHead,
    };
    if (!createRunResponseValidator(response)) {
      throw selfCheckFailure("CreateRunResponse", createRunResponseValidator.errors);
    }
    reply.status(201).send(response);
  });

  app.get<{ Params: { runId: string } }>("/v1/runs/:runId", async (request) => {
    const run = ownedRun(request, request.params.runId);
    const response: RunSummary = {
      schema_version: "cog.v1",
      scheduler_mode: run.schedulerMode,
      run_id: run.runId,
      state_version: run.state.world.state_version,
      sim_tick: run.state.world.sim_tick,
      state_hash: run.state.world.state_hash,
      event_count: run.state.events.length,
      world_config: run.state.worldConfig,
      state: run.state.world,
      memory_counts: Object.fromEntries(run.state.profiles.map((profile) => [
        profile.character_id,
        run.state.memories.filter((memory) => memory.owner_id === profile.character_id).length,
      ])),
      usage: run.usage,
      budget: budgetResponse(database.budgetStatus(run.runId)),
    };
    return validatedResponse<RunSummary>("RunSummary", response);
  });

  app.post<{ Params: { runId: string } }>("/v1/runs/:runId/claim", async (request) => {
    ownedRun(request, request.params.runId);
    const epoch = database.claimRun(request.params.runId, playerId(request));
    if (epoch === undefined) throw new AppError("RUN_NOT_FOUND");
    return { schema_version: "cog.v1", run_id: request.params.runId, run_lock_epoch: epoch };
  });

  app.get<{ Params: { runId: string } }>("/v1/runs/:runId/state", async (request) =>
    ownedRun(request, request.params.runId).state.world);

  app.post<{ Params: { runId: string } }>("/v1/runs/:runId/advance", async (request) =>
    withRunLock(request.params.runId, () => {
      const run = continuableRun(request, request.params.runId);
      let writerEvidence = run.writerEvidence;
      const body = validateBody<AdvanceRequest>("AdvanceRequest", request.body);
      const budget = database.budgetStatus(run.runId);
      if (run.schedulerMode === "paid" &&
          (budget.hardStopped || budget.awaitingResume || budget.waitingForSettlement)) {
        return validatedResponse<AdvanceResponse>("AdvanceResponse", {
          schema_version: "cog.v1",
          state_version: run.state.world.state_version,
          sim_tick: run.state.world.sim_tick,
          events: [],
          pending_decisions: publishedPendingDecisions(run.state),
          stopped_by: "budget",
          state_hash: run.state.world.state_hash,
        });
      }
      const now = clock.now().getTime();
      const retainedLeaseKeys = loadInvalidatedLeaseKeysOnCurrentTimeline(run);
      let reconciledState = sanitizeDecisionState(
        deferPendingForRuleset(run.state),
        retainedLeaseKeys,
      );
      const writerBoundary = beginWriterAtLegacyLeaseBoundary(run, reconciledState);
      reconciledState = writerBoundary.state;
      writerEvidence = writerBoundary.writerEvidence;
      const open: StoredDecision[] = [];
      const expiredDecisionIds = [...writerBoundary.expiredDecisionIds];
      const boundaryDecisionIds = new Set(writerBoundary.expiredDecisionIds);
      for (const decision of database.openDecisions(run.runId)) {
        if (boundaryDecisionIds.has(decision.decisionId)) continue;
        const hasCause = storedDecisionHasCause(reconciledState, decision);
        if (hasCause && now <= decision.expiresAtMs && canActorDecideNow(reconciledState, decision.actorId)) {
          open.push(decision);
        } else {
          const beforeClose = reconciledState;
          reconciledState = hasCause
            ? invalidateDecisionLease(reconciledState, decision)
            : discardDecisionLease(reconciledState, decision);
          if (writerEvidence !== undefined) {
            writerEvidence = appendWriterStep(writerEvidence, {
              op: "close_lease",
              decision_id: decision.decisionId,
              requeue: hasCause,
            }, beforeClose, reconciledState);
          }
          expiredDecisionIds.push(decision.decisionId);
        }
      }
      reconciledState = retainOpenDecisionRecords(
        reconciledState,
        new Set(open.map((decision) => decision.decisionId)),
      );
      const leasedActorIds = new Set(open.map((decision) => decision.actorId));
      const hasActionableDramaticWork = reconciledState.runtime.rulesetVersion !== "rs_core.1" &&
        readyPendingDecisions(reconciledState)
          .some((pending) =>
            isDramaticPendingDecision(pending) && !leasedActorIds.has(pending.actor_id));
      const remaining = hasActionableDramaticWork
        ? 0
        : open.length === 0
          ? body.max_ticks
          : Math.max(0, Math.min(...open.map((decision) =>
              decision.issuedTick + graceTicks - run.state.world.sim_tick)));
      const ticks = Math.min(body.max_ticks, remaining);
      if (ticks === 0) {
        const response: AdvanceResponse = {
          schema_version: "cog.v1",
          state_version: reconciledState.world.state_version,
          sim_tick: reconciledState.world.sim_tick,
          events: [],
          pending_decisions: publishedPendingDecisions(reconciledState),
          stopped_by: "decision_grace",
          state_hash: reconciledState.world.state_hash,
        };
        { const selfCheck = validatorFor<AdvanceResponse>("AdvanceResponse"); if (!selfCheck(response)) throw selfCheckFailure("AdvanceResponse", selfCheck.errors); }
        if (reconciledState !== run.state || expiredDecisionIds.length > 0) {
          database.commitState(
            run.runId,
            reconciledState,
            run.state.events.length,
            run.state.memories.length,
            { expiredDecisionIds, writerEvidence },
          );
        }
        printChainEndReasons(reconciledState);
        return response;
      }
      const advanced = advance(
        reconciledState,
        ticks,
        new SeededRng(reconciledState.world.rng_state),
        {
          stopWhen: (candidate) => candidate.runtime.rulesetVersion !== "rs_core.1" &&
            readyPendingDecisions(candidate)
              .some((pending) =>
                isDramaticPendingDecision(pending) && !leasedActorIds.has(pending.actor_id)),
        },
      );
      const advancedTicks = advanced.newState.world.sim_tick - reconciledState.world.sim_tick;
      writerEvidence ??= writerForOperation(run);
      if (writerEvidence !== undefined) {
        writerEvidence = appendWriterStep(
          writerEvidence,
          { op: "advance", ticks: advancedTicks },
          reconciledState,
          advanced.newState,
        );
      }
      const response: AdvanceResponse = {
        schema_version: "cog.v1",
        state_version: advanced.newState.world.state_version,
        sim_tick: advanced.newState.world.sim_tick,
        events: advanced.events,
        pending_decisions: publishedPendingDecisions(advanced.newState),
        stopped_by: advancedTicks < body.max_ticks ? "decision_grace" : "max_ticks",
        state_hash: advanced.newState.world.state_hash,
      };
      { const selfCheck = validatorFor<AdvanceResponse>("AdvanceResponse"); if (!selfCheck(response)) throw selfCheckFailure("AdvanceResponse", selfCheck.errors); }
      database.commitState(
        run.runId,
        advanced.newState,
        run.state.events.length,
        run.state.memories.length,
        { expiredDecisionIds, writerEvidence },
      );
      printChainEndReasons(advanced.newState);
      return response;
    }));

  app.post<{ Params: { runId: string } }>("/v1/runs/:runId/decisions", async (request, reply) =>
    withRunLock(request.params.runId, () => {
      const run = continuableRun(request, request.params.runId);
      let writerEvidence = run.writerEvidence;
      const body = validateBody<DecisionRequest>("DecisionRequest", request.body);
      if (!run.state.world.characters.some((character) => character.character_id === body.actor_id)) {
        throw new AppError("DECISION_NOT_FOUND", { details: { run_id: run.runId } });
      }
      if (body.kind !== "character_action") {
        return reply.status(204).send();
      }
      const paidDispatchRequested = request.headers["x-cog-paid-dispatch"] === "1";
      let paidDispatchState = run.paidDispatchState;
      if (run.schedulerMode === "paid" &&
          paidDispatchRequested &&
          (paidDispatchState === "legacy" || paidDispatchState === "blocked")) {
        const cutover = database.enablePaidDispatch(
          run.runId,
          run.playerId,
          run.lockEpoch,
          clock.now().toISOString(),
        );
        if (cutover === "missing") {
          throw new AppError("RUN_NOT_FOUND", { details: { run_id: run.runId } });
        }
        if (cutover === "locked") {
          throw new AppError("RUN_LOCKED", {
            details: {
              run_id: run.runId,
              current_state_version: run.state.world.state_version,
            },
          });
        }
        paidDispatchState = cutover;
      }
      const negotiatedPaidDispatch = run.schedulerMode === "paid" &&
        paidDispatchRequested &&
        paidDispatchState === "enabled";
      if (run.schedulerMode === "paid" && paidDispatchState !== "legacy" &&
          !negotiatedPaidDispatch) {
        return reply.status(204).send();
      }
      const budget = database.budgetStatus(run.runId);
      if (run.schedulerMode === "paid" &&
          (budget.hardStopped || budget.awaitingResume || budget.waitingForSettlement)) {
        const existing = database.getOpenDecision(run.runId, body.actor_id);
        if (existing !== undefined) {
          const hasClaimedBudgetRequest = database.hasBudgetRequestForDecision(
            run.runId,
            existing.decisionId,
          );
          if (hasClaimedBudgetRequest && clock.now().getTime() <= existing.expiresAtMs) {
            if (existing.context.semantic_attempt_limit !== undefined &&
                negotiatedPaidDispatch) {
              reply.header("X-COG-Paid-Dispatch", "1");
              reply.header("X-COG-Cause-Id", paidDispatchCauseId(database, run, existing));
            }
            reply.status(201);
            return existing.context;
          }
          const prepared = deferPendingForRuleset(run.state);
          const requeue = storedDecisionHasCause(prepared, existing);
          const revoked = requeue
            ? invalidateDecisionLease(prepared, existing)
            : discardDecisionLease(prepared, existing);
          writerEvidence ??= writerForOperation(run);
          if (writerEvidence !== undefined) {
            writerEvidence = appendWriterStep(writerEvidence, {
              op: "close_lease",
              decision_id: existing.decisionId,
              requeue,
            }, prepared, revoked);
          }
          database.commitState(
            run.runId,
            revoked,
            run.state.events.length,
            run.state.memories.length,
            { expiredDecisionIds: [existing.decisionId], writerEvidence },
          );
        }
        return reply.status(204).send();
      }
      const retainedLeaseKeys = loadInvalidatedLeaseKeysOnCurrentTimeline(run);
      let decisionState = sanitizeDecisionState(
        deferPendingForRuleset(run.state),
        retainedLeaseKeys,
      );
      const writerBoundary = beginWriterAtLegacyLeaseBoundary(run, decisionState);
      decisionState = writerBoundary.state;
      writerEvidence = writerBoundary.writerEvidence;
      const expiredDecisionIds = [...writerBoundary.expiredDecisionIds];
      const existing = writerBoundary.started
        ? undefined
        : database.getOpenDecision(run.runId, body.actor_id);
      if (!canActorDecideNow(decisionState, body.actor_id)) {
        if (existing !== undefined) {
          const beforeClose = decisionState;
          const requeue = storedDecisionHasCause(decisionState, existing);
          decisionState = requeue
            ? invalidateDecisionLease(decisionState, existing)
            : discardDecisionLease(decisionState, existing);
          if (writerEvidence !== undefined) {
            writerEvidence = appendWriterStep(writerEvidence, {
              op: "close_lease",
              decision_id: existing.decisionId,
              requeue,
            }, beforeClose, decisionState);
          }
          expiredDecisionIds.push(existing.decisionId);
        } else {
          decisionState = removeActorDecisionRecords(decisionState, body.actor_id);
        }
        database.commitState(
          run.runId,
          decisionState,
          run.state.events.length,
          run.state.memories.length,
          { expiredDecisionIds, writerEvidence },
        );
        return reply.status(204).send();
      }
      if (existing !== undefined &&
          clock.now().getTime() <= existing.expiresAtMs &&
          storedDecisionHasCause(decisionState, existing)) {
        if (!isDecisionStale(decisionState, staleCheckRecord(decisionState, existing))) {
          const incompatibleLegacyLease = negotiatedPaidDispatch &&
            existing.context.semantic_attempt_limit === undefined;
          if (!incompatibleLegacyLease && decisionState !== run.state) {
            database.commitState(
              run.runId,
              decisionState,
              run.state.events.length,
              run.state.memories.length,
            );
          }
          if (!incompatibleLegacyLease && existing.context.semantic_attempt_limit !== undefined &&
              negotiatedPaidDispatch) {
            reply.header("X-COG-Paid-Dispatch", "1");
            reply.header("X-COG-Cause-Id", paidDispatchCauseId(database, run, existing));
          }
          if (!incompatibleLegacyLease) {
            reply.status(201);
            return existing.context;
          }
          if (database.hasBudgetRequestForDecision(run.runId, existing.decisionId)) {
            return reply.status(204).send();
          }
        }
      }
      if (existing !== undefined) {
        const beforeClose = decisionState;
        const requeue = storedDecisionHasCause(decisionState, existing);
        decisionState = requeue
          ? invalidateDecisionLease(decisionState, existing)
          : discardDecisionLease(decisionState, existing);
        if (writerEvidence !== undefined) {
          writerEvidence = appendWriterStep(writerEvidence, {
            op: "close_lease",
            decision_id: existing.decisionId,
            requeue,
          }, beforeClose, decisionState);
        }
        expiredDecisionIds.push(existing.decisionId);
      } else {
        decisionState = removeActorDecisionRecords(decisionState, body.actor_id);
      }
      decisionState = sanitizeDecisionState(
        deferPendingForRuleset(decisionState),
        retainedLeaseKeys,
      );
      const trigger = nextDramaticTrigger(decisionState, body.actor_id);
      if (trigger === undefined) {
        if (decisionState !== run.state || expiredDecisionIds.length > 0) {
          database.commitState(
            run.runId,
            decisionState,
            run.state.events.length,
            run.state.memories.length,
            { expiredDecisionIds, writerEvidence },
          );
        }
        return reply.status(204).send();
      }
      const decisionId = id("dec");
      const expiresAt = new Date(clock.now().getTime() + leaseSeconds * 1000);
      const decisionOrder = database.nextDecisionOrder(run.runId);
      const issueProfile = decisionState.runtime.rulesetVersion === "rs_core.1"
        ? "legacy" as const
        : "dramatic" as const;
      const issued = issueDecision(decisionState, {
        actorId: body.actor_id,
        decisionId,
        turnId: decisionOrder,
        leaseExpiresAt: expiresAt.toISOString(),
        trigger,
        maxModelCalls,
        ...(issueProfile === "legacy"
          ? { issueProfile }
          : {}),
        ...(negotiatedPaidDispatch ? { semanticAttemptLimit } : {}),
      });
      const context = issued.context;
      if (!decisionContextValidator(context)) throw selfCheckFailure("decisionContextValidator", decisionContextValidator.errors);
      const decision: StoredDecision = {
        decisionId,
        runId: run.runId,
        actorId: context.actor_id,
        issuedTick: decisionState.world.sim_tick,
        expiresAtMs: expiresAt.getTime(),
        maxModelCalls: context.max_model_calls,
        attemptsUsed: 0,
        contextDigest: context.context_digest,
        readSet: context.read_set,
        context,
        status: "open",
        reason: trigger.reason,
        sourceEventId: trigger.source_event_id,
        order: decisionOrder,
        outcome: null,
        outcomeJson: null,
        timelineId: run.timelineId,
        sourceEvent: decisionState.events.find((event) =>
          event.event_id === trigger.source_event_id) ?? null,
      };
      writerEvidence ??= writerForOperation(run);
      if (writerEvidence !== undefined) {
        writerEvidence = appendWriterStep(writerEvidence, {
          op: "issue",
          decision_id: decisionId,
          trigger: structuredClone(trigger),
          issue_profile: issueProfile,
          ...(context.semantic_attempt_limit === undefined
            ? {}
            : { semantic_attempt_limit: context.semantic_attempt_limit }),
          order: decisionOrder,
          lease_expires_at: expiresAt.toISOString(),
          max_model_calls: context.max_model_calls,
        }, decisionState, issued.newState);
      }
      database.insertDecision(run.runId, issued.newState, decision, expiredDecisionIds, writerEvidence);
      if (context.semantic_attempt_limit !== undefined && negotiatedPaidDispatch) {
        reply.header("X-COG-Paid-Dispatch", "1");
        reply.header("X-COG-Cause-Id", paidDispatchCauseId(database, run, decision));
      }
      reply.status(201);
      return context;
    }));

  app.post<{ Params: { runId: string; decisionId: string } }>(
    "/v1/runs/:runId/decisions/:decisionId/proposals",
    async (request) => withRunLock(request.params.runId, () => {
      const run = continuableRun(request, request.params.runId);
      const hash = proposalHash(request.body);
      const rawProposalId = isRecord(request.body) ? request.body["proposal_id"] : undefined;
      if (typeof rawProposalId === "string") {
        const stored = database.getProposal(run.runId, rawProposalId);
        if (stored !== undefined) {
          if (stored.proposal_hash !== hash) {
            throw new AppError("IDEMPOTENCY_CONFLICT", {
              details: { run_id: run.runId, decision_id: request.params.decisionId, proposal_id: rawProposalId },
            });
          }
          return replayedResult(stored.result_json);
        }
      }
      if (!actionProposalValidator(request.body)) {
        throw new AppError(unknownField(actionProposalValidator.errors) ? "UNKNOWN_FIELD" : "SCHEMA_INVALID");
      }
      const proposal = request.body;
      if (proposal.decision_id !== request.params.decisionId || proposal.run_id !== run.state.world.run_id) {
        throw new AppError("DECISION_NOT_FOUND", {
          details: { run_id: run.runId, decision_id: request.params.decisionId, proposal_id: proposal.proposal_id },
        });
      }
      let decision = verifyDecision(run, request.params.decisionId, true);
      const writerBoundary = beginWriterAtLegacyLeaseBoundary(run, run.state);
      if (writerBoundary.started) {
        database.commitState(
          run.runId,
          writerBoundary.state,
          run.state.events.length,
          run.state.memories.length,
          {
            expiredDecisionIds: writerBoundary.expiredDecisionIds,
            writerEvidence: writerBoundary.writerEvidence,
          },
        );
        decision = verifyDecision({
          ...run,
          state: writerBoundary.state,
          writerEvidence: writerBoundary.writerEvidence,
        }, request.params.decisionId);
      }
      if (!storedDecisionHasCause(run.state, decision)) {
        const failure = new AppError("DECISION_EXPIRED", {
          details: { run_id: run.runId, decision_id: decision.decisionId, proposal_id: proposal.proposal_id },
        });
        recordProposalRepair(database, run, decision, {
          kind: "stale",
          details: [failure.message],
        });
        throw failure;
      }
      if (
        proposal.context_digest !== decision.contextDigest ||
        proposal.base_state_version !== decision.context.base_state_version
      ) {
        const failure = new AppError("CONTEXT_DIGEST_MISMATCH", {
          details: { run_id: run.runId, decision_id: decision.decisionId, proposal_id: proposal.proposal_id },
        });
        recordProposalRepair(database, run, decision, {
          kind: "stale",
          details: [failure.message],
        });
        throw failure;
      }
      const failureAttemptsUsed = database.decisionFailureAttempts(run.runId, decision.decisionId);
      if (failureAttemptsUsed >= decision.maxModelCalls || proposal.attempt > decision.maxModelCalls) {
        // attemptsUsed is the server-side count of failed submissions; proposal.attempt is only a sanity bound.
        throw new AppError("ATTEMPTS_EXHAUSTED", {
          details: { run_id: run.runId, decision_id: decision.decisionId, proposal_id: proposal.proposal_id },
        });
      }
      if (isDecisionStale(run.state, staleCheckRecord(run.state, decision), proposal.output.action_type)) {
        if (process.env["COG_DEBUG_ERRORS"] === "1") {
          const changed = Object.entries(decision.readSet)
            .filter(([entityId, version]) => entityVersion(run.state, entityId) !== version)
            .map(([entityId, version]) => entityId + ":" + version + "->" + String(entityVersion(run.state, entityId)));
          const lines = linesSinceSnapshot(run.state, staleCheckRecord(run.state, decision).conversationSnapshot);
          console.error("[cog-server] stale context", decision.context.actor_id, changed.join(" "), "lines_since_snapshot=" + lines);
        }
        database.recordDecisionAttempt(decision.decisionId);
        const failure = new AppError("STALE_CONTEXT", {
          details: {
            run_id: run.runId,
            decision_id: decision.decisionId,
            proposal_id: proposal.proposal_id,
            current_state_version: run.state.world.state_version,
          },
          attemptsLeft: Math.max(0, decision.maxModelCalls - (failureAttemptsUsed + 1)),
        });
        recordProposalRepair(database, run, decision, {
          kind: "stale",
          details: [failure.message],
        });
        throw failure;
      }
      const applied = apply(run.state, proposal, new SeededRng(run.state.world.rng_state));
      if (!applied.ok) {
        database.recordDecisionAttempt(decision.decisionId);
        const failure = new AppError(applied.error.code, {
          violations: applied.error.violations,
          details: {
            run_id: run.runId,
            decision_id: decision.decisionId,
            proposal_id: proposal.proposal_id,
            current_state_version: run.state.world.state_version,
          },
          attemptsLeft: Math.max(0, decision.maxModelCalls - (failureAttemptsUsed + 1)),
        });
        recordProposalRepair(database, run, decision, {
          kind: "rules",
          details: applied.error.violations.length > 0
            ? applied.error.violations.map((violation) => violation.detail)
            : [failure.message],
        });
        throw failure;
      }
      const result = commitResult(run.state, applied.newState, applied.events, decision.decisionId, proposal.proposal_id);
      let writerEvidence = run.writerEvidence;
      const record = completedDecisionRecord(run, decision, "model", result);
      if (writerEvidence !== undefined) {
        writerEvidence = appendWriterStep(
          writerEvidence,
          { op: "model", proposal: structuredClone(proposal) },
          run.state,
          applied.newState,
        );
        if (record !== undefined) writerEvidence = appendWriterDecisionRecord(writerEvidence, record);
      }
      database.commitState(run.runId, applied.newState, run.state.events.length, run.state.memories.length, {
        decisionId: decision.decisionId,
        proposal: { proposalId: proposal.proposal_id, proposalHash: hash, result },
        ...(record === undefined
          ? {}
          : { decisionOutcome: { kind: "model", value: record } }),
        writerEvidence,
      });
      return result;
    }),
  );

  app.post<{ Params: { runId: string; decisionId: string } }>(
    "/v1/runs/:runId/decisions/:decisionId/abandon",
    async (request, reply) => withRunLock(request.params.runId, () => {
      const run = continuableRun(request, request.params.runId);
      const abandon = validateBody<AbandonRequest>("AbandonRequest", request.body);
      let decision = verifyDecision(run, request.params.decisionId);
      let decisionState = deferPendingForRuleset(run.state);
      const writerBoundary = beginWriterAtLegacyLeaseBoundary(run, decisionState);
      decisionState = writerBoundary.state;
      if (writerBoundary.started) {
        database.commitState(
          run.runId,
          decisionState,
          run.state.events.length,
          run.state.memories.length,
          {
            expiredDecisionIds: writerBoundary.expiredDecisionIds,
            writerEvidence: writerBoundary.writerEvidence,
          },
        );
        decision = verifyDecision({
          ...run,
          state: decisionState,
          writerEvidence: writerBoundary.writerEvidence,
        }, request.params.decisionId);
      }
      if (!canActorDecideNow(decisionState, decision.actorId)) {
        const requeued = invalidateDecisionLease(decisionState, decision);
        const writerEvidence = run.writerEvidence === undefined
          ? undefined
          : appendWriterStep(run.writerEvidence, {
              op: "close_lease",
              decision_id: decision.decisionId,
              requeue: true,
            }, decisionState, requeued);
        database.commitState(
          run.runId,
          requeued,
          run.state.events.length,
          run.state.memories.length,
          { expiredDecisionIds: [decision.decisionId], writerEvidence },
        );
        return reply.status(204).send();
      }
      if (isDecisionStale(decisionState, staleCheckRecord(decisionState, decision))) {
        throw new AppError("STALE_CONTEXT", { details: { run_id: run.runId, decision_id: decision.decisionId } });
      }
      if (abandon.reason === "budget" &&
          (abandon.attempts_used ?? 0) === 0 &&
          !database.hasBudgetRequestForDecision(run.runId, decision.decisionId)) {
        const requeued = invalidateDecisionLease(decisionState, decision);
        const currentWriter = writerBoundary.writerEvidence ?? run.writerEvidence;
        const writerEvidence = currentWriter === undefined
          ? undefined
          : appendWriterStep(currentWriter, {
              op: "close_lease",
              decision_id: decision.decisionId,
              requeue: true,
            }, decisionState, requeued);
        database.commitState(
          run.runId,
          requeued,
          decisionState.events.length,
          decisionState.memories.length,
          { expiredDecisionIds: [decision.decisionId], writerEvidence },
        );
        return reply.status(204).send();
      }
      const fallbackProposalId = id("prp");
      const applied = applyFallback(
        decisionState,
        decision.decisionId,
        fallbackProposalId,
        decision.contextDigest,
      );
      if (!applied.ok) throw new AppError(applied.error.code, { violations: applied.error.violations });
      const result = commitResult(decisionState, applied.newState, applied.events, decision.decisionId, null);
      let writerEvidence = run.writerEvidence;
      const record = completedDecisionRecord(run, decision, "fallback", result, abandon);
      if (writerEvidence !== undefined) {
        writerEvidence = appendWriterStep(writerEvidence, {
          op: "fallback",
          decision_id: decision.decisionId,
          proposal_id: fallbackProposalId,
        }, decisionState, applied.newState);
        if (record !== undefined) writerEvidence = appendWriterDecisionRecord(writerEvidence, record);
      }
      database.commitState(run.runId, applied.newState, decisionState.events.length, decisionState.memories.length, {
        decisionId: decision.decisionId,
        ...(record === undefined
          ? {}
          : { decisionOutcome: { kind: "fallback", value: record } }),
        writerEvidence,
      });
      return result;
    }),
  );

  app.get<{ Params: { runId: string }; Querystring: { after_seq?: string; limit?: string } }>(
    "/v1/runs/:runId/events",
    async (request) => {
      const run = ownedRun(request, request.params.runId);
      const afterSeq = Number(request.query.after_seq ?? "0");
      const limit = Number(request.query.limit ?? "100");
      if (!Number.isInteger(afterSeq) || afterSeq < 0 || !Number.isInteger(limit) || limit < 1 || limit > 500) {
        throw new AppError("SCHEMA_INVALID", { details: { run_id: run.runId } });
      }
      const events = database.events(run.runId, afterSeq, limit);
      return { schema_version: "cog.v1", events, next_after_seq: events.at(-1)?.seq ?? afterSeq };
    },
  );

  app.post<{ Params: { runId: string } }>("/v1/runs/:runId/saves", async (request, reply) =>
    withRunLock(request.params.runId, () => {
      const run = writableRun(request, request.params.runId);
      if (!isRecord(request.body)) throw new AppError("SCHEMA_INVALID");
      if (Object.keys(request.body).some((key) => key !== "label")) throw new AppError("UNKNOWN_FIELD");
      const label = request.body["label"];
      if (typeof label !== "string" || label.length > 60) throw new AppError("SCHEMA_INVALID");
      const saveId = id("sav");
      const createdAt = clock.now().toISOString();
      let resumeEvidence: ResumeEvidence;
      try {
        resumeEvidence = resumeEvidenceFromState(run.state);
      } catch (error) {
        if (error instanceof ResumeEvidenceError && error.restoreIssue !== undefined) {
          refuseLossyRestore([error.restoreIssue]);
        }
        throw error;
      }
      const snapshot = snapshotFor(run, saveId, label, createdAt);
      database.createSave(
        snapshot,
        playerId(request),
        run.state,
        run.versions,
        resumeEvidence,
        run.initialStarts,
        run.writerEvidence,
      );
      reply.status(201);
      return { schema_version: "cog.v1", save_id: saveId };
    }));

  app.get<{ Params: { saveId: string }; Querystring: { format?: string } }>(
    "/v1/saves/:saveId/export",
    async (request, reply) => {
    const snapshot = database.getSave(request.params.saveId, playerId(request));
    if (snapshot === undefined) throw new AppError("RUN_NOT_FOUND");
    if (!saveSnapshotValidator(snapshot)) throw selfCheckFailure("saveSnapshotValidator", saveSnapshotValidator.errors);
    if (request.query.format === undefined) return snapshot;
    if (request.query.format !== "portable") throw new AppError("SCHEMA_INVALID");
    const evidence = database.getSaveWriterEvidence(request.params.saveId, playerId(request));
    if (evidence === undefined && legacyRestoreIssues(snapshot).length > 0) {
      refuseLossyRestore([{
        code: "REPLAY_EVIDENCE_MISSING",
        detail: "private save boundary has no cold replay transaction evidence",
      }]);
    }
    const portable = evidence === undefined
      ? snapshot
      : replayEvidenceForPortable(snapshot, evidence);
    const validator = validatorFor<ImportBody>("ImportBody");
    if (!validator(portable)) throw selfCheckFailure("ImportBody", validator.errors);
    const bytes = utf8Bytes(JSON.stringify(portable)).length;
    reply.header("X-COG-Portable-Bytes", String(bytes));
    reply.header("X-COG-Portable-Limit", String(PORTABLE_SAVE_LIMIT_BYTES));
    if (bytes > PORTABLE_SAVE_LIMIT_BYTES) {
      throw new AppError("SCHEMA_INVALID", {
        status: 413,
        retryable: false,
        hint: "stop",
      });
    }
    return portable;
  });

  // P1 addition: load-in-place is required by spec 5.14/acceptance 5 but is absent from the spec 6.1 endpoint table.
  app.post<{ Params: { saveId: string } }>("/v1/saves/:saveId/load", async (request) => {
    const snapshot = database.getSave(request.params.saveId, playerId(request));
    if (snapshot === undefined) throw new AppError("RUN_NOT_FOUND");
    if (!saveSnapshotValidator(snapshot)) throw new AppError("SCHEMA_INVALID");
    return withRunLock(snapshot.run_id, () => {
      const run = writableRun(request, snapshot.run_id);
      if (!snapshotHistoryIsValid(snapshot)) throw new AppError("SCHEMA_INVALID");
      const ownerId = playerId(request);
      const snapshotVersions = versionsFromSnapshot(snapshot);
      const versions = database.getSaveVersions(request.params.saveId, ownerId) ?? snapshotVersions;
      assertStoredVersionsMatchSnapshot(snapshot, versions);
      ensureSupportedRunVersions(versions);
      const initialStarts = database.getSaveInitialStarts(request.params.saveId, ownerId);
      const savedState = database.getSaveState(request.params.saveId, ownerId);
      const storedEvidence = database.getSaveResumeEvidence(request.params.saveId, ownerId);
      let writerEvidence = database.getSaveWriterEvidence(request.params.saveId, ownerId);
      if (writerEvidence === undefined && isVersionedRevision(snapshot.versions.contract_revision)) {
        writerEvidence = validateVersionedReplay(snapshot).evidence;
      }
      const savePointWriterEvidence = writerEvidence;
      let restored: EngineState;
      const restoreOptions = {
        rulesetVersion: versions.ruleset_version as RulesetVersion,
        worldConfig: run.state.worldConfig,
      };
      if (versions.ruleset_version === "rs_core.1" &&
          savedStateMatchesSnapshot(savedState, snapshot)) {
        // The core.1 resume-evidence schema deliberately omits idle leases.
        // A same-run save has the exact private queue, so keep it instead of
        // projecting through the later dramatic-only evidence format.
        restored = stateFromSnapshot(snapshot, run.runId, savedState, versions);
      } else if (storedEvidence !== undefined) {
        restored = stateFromSnapshotAndResumeEvidence(snapshot, storedEvidence, restoreOptions);
      } else if (savedStateMatchesSnapshot(savedState, snapshot)) {
        try {
          const generatedEvidence = resumeEvidenceFromState(savedState);
          restored = stateFromSnapshotAndResumeEvidence(snapshot, generatedEvidence, restoreOptions);
        } catch (error) {
          if (!(error instanceof ResumeEvidenceError) || error.restoreIssue === undefined) throw error;
          if (!error.privateStateFallbackAllowed) {
            refuseLossyRestore([error.restoreIssue]);
            throw error;
          }
          restored = stateFromSnapshot(snapshot, run.runId, savedState, versions);
          if (restored.world.state_hash !== snapshot.state.state_hash ||
              stateHash(restored.world) !== snapshot.state.state_hash) {
            refuseLossyRestore([error.restoreIssue]);
            throw error;
          }
        }
      } else {
        refuseLossyRestore(legacyRestoreIssues(snapshot));
        restored = stateFromSnapshot(snapshot, run.runId, undefined, versions);
      }
      if (writerEvidence !== undefined) {
        writerEvidence = closeWriterLeases(writerEvidence, restored);
        restored = closeReplayStateLeases(restored);
        writerEvidence = writerEvidenceWithHighWater(
          writerEvidence,
          run.decisionOrderHighWater,
        );
      }
      const savePointLeaseDecisionIds = versions.ruleset_version === "rs_core.1" ||
          !savedStateMatchesSnapshot(savedState, snapshot)
        ? undefined
        : matchedSavePointLeaseDecisionIds(
            database,
            run.runId,
            savedState,
            savePointWriterEvidence,
          );
      database.loadSave(
        run.runId,
        restored,
        snapshot,
        versions,
        initialStarts,
        writerEvidence,
        run.decisionOrderHighWater,
        savePointLeaseDecisionIds,
      );
      return {
        schema_version: "cog.v1",
        run_id: run.runId,
        state_version: restored.world.state_version,
        sim_tick: restored.world.sim_tick,
        state_hash: restored.world.state_hash,
        event_count: restored.events.length,
      };
    });
  });

  app.post("/v1/saves/import", { bodyLimit: PORTABLE_SAVE_LIMIT_BYTES }, async (request, reply) => {
    const body = validateBody<ImportBody>("ImportBody", request.body);
    const resumed = isRecord(body) && "resume_start" in body
      ? body as unknown as ResumedLegacyEnvelope
      : undefined;
    const restore = resumed === undefined && isRecord(body) && "snapshot" in body
      ? body as RestoreWithEvidence
      : undefined;
    const snapshot = (resumed?.snapshot ?? restore?.snapshot ?? body) as SaveSnapshot;
    const snapshotVersions = versionsFromSnapshot(snapshot);
    validateSnapshotInitialStarts(snapshot);
    ensureSupportedRunVersions(snapshotVersions);
    if (!snapshotHistoryIsValid(snapshot)) replayMismatch("snapshot event or chain history mismatch");
    refuseUntapedCorePrefixImport(snapshot, restore, resumed);
    let restored: ValidatedPortableReplay | undefined;
    if (resumed !== undefined) {
      restored = validateResumedReplay(resumed);
    } else if (restore !== undefined) {
      if (snapshot.initial_starts !== undefined &&
          !canonicalEqual(snapshot.initial_starts, restore.initial_starts)) {
        replayMismatch("inner and outer initial_starts mismatch");
      }
      if (snapshot.replay_trace !== undefined &&
          !canonicalEqual(snapshot.replay_trace, restore.replay_trace)) {
        replayMismatch("inner and outer replay_trace mismatch");
      }
      restored = validateRestoreReplay(restore);
    } else if (isVersionedRevision(snapshot.versions.contract_revision)) {
      restored = validateVersionedReplay(snapshot);
    } else {
      refuseLossyRestore(legacyRestoreIssues(snapshot));
    }
    const ownerId = playerId(request);
    const versions = snapshotVersions;
    ensureSupportedRunVersions(versions);
    const initialStarts = restored?.initialStarts ?? snapshot.initial_starts;
    const runId = id("run");
    const saveId = id("sav");
    const createdAt = clock.now().toISOString();
    let sourceState = restored?.state ?? stateFromSnapshot(
      snapshot,
      snapshot.run_id,
      undefined,
      versions,
      undefined,
    );
    let writerEvidence = restored?.evidence;
    if (writerEvidence !== undefined) {
      writerEvidence = closeWriterLeases(writerEvidence, sourceState);
      sourceState = closeReplayStateLeases(sourceState);
    }
    const state = remapEngineState(sourceState, runId);
    const importSourceSnapshot = snapshotWithoutInactivePersona(snapshot);
    let importedSnapshot: SaveSnapshot = {
      ...importSourceSnapshot,
      save_id: saveId,
      run_id: runId,
      created_at: createdAt,
      state: state.world,
      events: state.events,
      event_chain_head: state.eventChainHead,
    };
    let orderHighWater = 0;
    if (writerEvidence !== undefined) {
      orderHighWater = replayOrderHighWater(writerTraces(writerEvidence));
      writerEvidence = rebindResumedEvidence(
        writerEvidence,
        snapshot,
        runId,
        saveId,
        createdAt,
      );
      writerEvidence = appendWriterSegment(writerEvidence, state, orderHighWater);
      importedSnapshot = attachVersionedEvidence(
        importedSnapshot,
        state,
        writerEvidence,
        initialStarts,
      );
    }
    if (!saveSnapshotValidator(importedSnapshot) || !snapshotHistoryIsValid(importedSnapshot)) {
      throw new AppError("INTERNAL");
    }
    database.importRun(
      runId,
      ownerId,
      snapshot.seed,
      state,
      importedSnapshot,
      createdAt,
      versions,
      initialStarts,
      writerEvidence,
      orderHighWater,
    );
    reply.status(201);
    return { schema_version: "cog.v1", run_id: runId, save_id: saveId, state_hash: state.world.state_hash };
  });

  app.get<{ Params: { runId: string } }>("/v1/runs/:runId/budget", async (request, reply) => {
    const run = ownedRun(request, request.params.runId);
    const status = database.budgetStatus(run.runId);
    if (status.legacyOverlapUnresolved) {
      reply.header("X-COG-Budget-Reconciliation", "pending");
    }
    const response: BudgetReport = {
      schema_version: "cog.v1",
      run_id: run.runId,
      ...budgetResponse(status),
      requests: database.budgetRequests(run.runId).map((entry) => ({
        request_id: entry.requestId,
        decision_id: entry.decisionId,
        request_variant: entry.requestVariant,
        retry_of_request_id: entry.retryOfRequestId,
        state: entry.state,
        reserved_usd: usd(entry.reservedUsdNanos),
        ...(entry.dispatch === null ? {} : { dispatch: entry.dispatch }),
        pricing_evidence: {
          price_table_version: entry.priceTableVersion,
          rate_source: entry.pricingRateSource,
          token_source: entry.pricingTokenSource,
        },
        reserved_tokens: entry.inputTokensUpperBound + entry.maxOutputTokens,
        actual_usd: entry.actualUsdNanos === null ? null : usd(entry.actualUsdNanos),
      })),
    };
    return validatedResponse<BudgetReport>("BudgetReport", response);
  });

  app.put<{ Params: { runId: string } }>(
    "/v1/runs/:runId/budget/limits",
    async (request) => withRunLock(request.params.runId, () => {
      const run = writableRun(request, request.params.runId);
      const body = validateBudgetLimits(request.body);
      const literal = jsonNumberLiteral(rawJsonBodies.get(request) ?? "", "max_usd") ??
        String(body.max_usd);
      let maxUsdNanos: number;
      try {
        maxUsdNanos = usdLiteralToNanos(literal);
      } catch {
        throw new AppError("SCHEMA_INVALID");
      }
      const status = database.updateBudgetLimits(run.runId, {
        maxCalls: body.max_calls,
        maxUsdNanos,
        maxTokens: body.max_tokens,
      });
      if (status === undefined) throw new AppError("INTERNAL");
      const response: BudgetLimitsResponse = {
        schema_version: "cog.v1",
        run_id: run.runId,
        ...budgetResponse(status),
      };
      return validatedResponse<BudgetLimitsResponse>("BudgetLimitsResponse", response);
    }),
  );

  app.post<{ Params: { runId: string } }>(
    "/v1/runs/:runId/budget/resume",
    async (request) => withRunLock(request.params.runId, async () => {
      const run = writableRun(request, request.params.runId);
      if (!isRecord(request.body) || Object.keys(request.body).length !== 0) {
        throw new AppError(isRecord(request.body) ? "UNKNOWN_FIELD" : "SCHEMA_INVALID");
      }
      let nextReservation: { usdNanos: number; tokens: number } | undefined;
      // Known late-proposal planning limitation: see the resume note in
      // packages/provider-anthropic/README.md; dispatch still rechecks the budget.
      const decisionKey = (decision: StoredDecision): string =>
        decision.context.semantic_attempt_limit === undefined
          ? decision.decisionId
          : paidDispatchCauseId(database, run, decision);
      const decisions = new Map<string, StoredDecision>();
      for (const decision of database.openDecisions(run.runId)) {
        decisions.set(decisionKey(decision), decision);
      }
      for (const request of database.budgetRequests(run.runId)) {
        const decision = database.getDecision(run.runId, request.decisionId);
        if (decision !== undefined &&
            storedDecisionCauseIsPending(run.state, decision) &&
            storedDecisionHasCause(run.state, decision)) {
          const key = decisionKey(decision);
          if (!decisions.has(key)) decisions.set(key, decision);
        }
      }
      for (const decision of decisions.values()) {
        for (const authorization of await nextBudgetReservationsForDecision(
          database,
          run,
          decision,
        )) {
          nextReservation = {
            usdNanos: Math.max(nextReservation?.usdNanos ?? 0, authorization.reservedUsdNanos),
            tokens: Math.max(nextReservation?.tokens ?? 0, authorization.reservedTokens),
          };
        }
      }
      const result = database.resumeBudget(
        run.runId,
        clock.now().toISOString(),
        nextReservation,
      );
      if (result.kind === "unavailable") {
        const blockedBy = result.blockedBy.length > 0 ? result.blockedBy : ["calls" as const];
        throw new AppError(
          result.reason === "pending" ? "RATE_LIMITED" : "RUN_BUDGET_EXHAUSTED",
          {
            details: {
              run_id: run.runId,
              budget_failure: {
                reason: result.reason,
                blocked_by: blockedBy as [BudgetDimension, ...BudgetDimension[]],
              },
            },
          },
        );
      }
      return validatedResponse<BudgetLimitsResponse>("BudgetLimitsResponse", {
        schema_version: "cog.v1",
        run_id: run.runId,
        ...budgetResponse(result.status),
      });
    }),
  );

  app.put<{ Params: { runId: string; requestId: string } }>(
    "/v1/runs/:runId/budget/requests/:requestId",
    async (request) => withRunLock(request.params.runId, async () => {
      const run = writableRun(request, request.params.runId);
      validateBudgetRequestId(request.params.requestId);
      const body = validateBudgetPermit(request.body);
      if (run.schedulerMode === "mock") {
        throw new AppError("IDEMPOTENCY_CONFLICT", { details: { run_id: run.runId } });
      }
      const requestHash = proposalHash(body);
      const existingReservation = database.getBudgetRequest(run.runId, request.params.requestId);
      if (existingReservation !== undefined) {
        if (!permitRequestMatchesStoredWriter(existingReservation, body, requestHash)) {
          throw new AppError("IDEMPOTENCY_CONFLICT", { details: { run_id: run.runId } });
        }
        return validatedResponse<BudgetPermitResponse>(
          "BudgetPermitResponse",
          replayedPermitResponse(existingReservation, database.budgetStatus(run.runId)),
        );
      }
      if (body.dispatch !== null
          && request.headers["x-cog-paid-dispatch"] !== ANTHROPIC_REPAIR_BOUND_VERSION) {
        throw new AppError("VERSION_UNSUPPORTED", {
          details: { run_id: run.runId, decision_id: body.decision_id },
          violations: [{
            code: "FIELD_COMBINATION",
            path: "/headers/x-cog-paid-dispatch",
            detail: "repair_bound_version_mismatch_reload_required",
          }],
        });
      }
      const pendingStatus = database.budgetStatus(run.runId);
      if (pendingStatus.legacyOverlapUnresolved) {
        throw new AppError("RATE_LIMITED", {
          details: {
            run_id: run.runId,
            budget_failure: {
              reason: "pending",
              blocked_by: ["calls", "usd", "tokens"],
            },
          },
          violations: [{
            code: "FIELD_COMBINATION",
            path: "/budget/status",
            detail: "pending_reconciliation",
          }],
        });
      }
      if ((body.dispatch === null && run.paidDispatchState === "enabled") ||
          (body.dispatch !== null && run.paidDispatchState !== "enabled")) {
        throw new AppError("IDEMPOTENCY_CONFLICT", { details: { run_id: run.runId } });
      }
      const decision = verifyDecision(run, body.decision_id);
      if (!storedDecisionHasCause(run.state, decision)) {
        throw new AppError("DECISION_NOT_FOUND", {
          details: { run_id: run.runId, decision_id: decision.decisionId },
        });
      }
      if (!canActorDecideNow(run.state, decision.actorId) ||
          isDecisionStale(run.state, staleCheckRecord(run.state, decision))) {
        throw new AppError("DECISION_EXPIRED", {
          details: { run_id: run.runId, decision_id: decision.decisionId },
        });
      }
      if (body.model !== SERVER_MODEL ||
          body.price_table_version !== SERVER_PRICE_TABLE_VERSION) {
        throw new AppError("VERSION_UNSUPPORTED", {
          details: { run_id: run.runId, decision_id: decision.decisionId },
        });
      }
      const semanticAttemptLimit = decision.context.semantic_attempt_limit;
      if ((semanticAttemptLimit === undefined) !== (body.dispatch === null)) {
        throw new AppError("IDEMPOTENCY_CONFLICT", {
          details: { run_id: run.runId, decision_id: decision.decisionId },
        });
      }
      if (body.dispatch !== null && (
        body.dispatch.cause_id !== paidDispatchCauseId(database, run, decision) ||
        semanticAttemptLimit === undefined ||
        body.dispatch.semantic_attempt > semanticAttemptLimit
      )) {
        throw new AppError("IDEMPOTENCY_CONFLICT", {
          details: { run_id: run.runId, decision_id: decision.decisionId },
        });
      }
      const parent = body.retry_of_request_id === null
        ? undefined
        : database.getBudgetRequest(run.runId, body.retry_of_request_id);
      const semanticParent = body.dispatch === null || body.dispatch.semantic_attempt <= 1
        ? undefined
        : database.budgetRequests(run.runId)
          .filter((entry) => entry.dispatch?.cause_id === body.dispatch?.cause_id &&
            entry.dispatch?.semantic_attempt === (body.dispatch?.semantic_attempt ?? 1) - 1)
          .sort((left, right) =>
            (right.dispatch?.transport_order ?? 0) - (left.dispatch?.transport_order ?? 0))[0];
      if (body.dispatch !== null && body.dispatch.semantic_attempt > 1 &&
          semanticParent === undefined) {
        throw new AppError("ATTEMPTS_EXHAUSTED", {
          details: { run_id: run.runId, decision_id: decision.decisionId },
        });
      }
      const authorization = await authoritativeBudgetRequest(decision, body, parent);
      const result = database.reserveBudget({
        runId: run.runId,
        requestId: request.params.requestId,
        decisionId: decision.decisionId,
        requestHash,
        requestJson: canonicalJson(body as unknown as CanonicalJsonValue),
        model: authorization.model,
        priceTableVersion: authorization.priceTableVersion,
        inputTokensUpperBound: authorization.inputTokensUpperBound,
        maxOutputTokens: authorization.maxOutputTokens,
        reservedUsdNanos: authorization.reservedUsdNanos,
        reservedTokens: authorization.reservedTokens,
        inputPriceNanos: authorization.price.input,
        outputPriceNanos: authorization.price.output,
        cacheReadPriceNanos: authorization.price.cacheRead,
        cacheWritePriceNanos: authorization.price.cacheWrite,
        requestVariant: authorization.requestVariant,
        retryOfRequestId: authorization.retryOfRequestId,
        dispatch: authorization.dispatch,
        promptTemplateVersion: decision.context.prompt_template_version,
        boundVersion: DISPATCH_BOUND_VERSION,
        createdAt: clock.now().toISOString(),
        authority: {
          playerId: run.playerId,
          lockEpoch: run.lockEpoch,
          actorId: decision.actorId,
          timelineId: run.timelineId,
          nowMs: () => clock.now().getTime(),
        },
      }, decision.maxModelCalls, (status) => JSON.stringify(permitResponse(
        request.params.requestId,
        decision.decisionId,
        authorization,
        status,
      )));
      if (result.kind === "conflict") {
        throw new AppError("IDEMPOTENCY_CONFLICT", {
          details: { run_id: run.runId, decision_id: decision.decisionId },
        });
      }
      if (result.kind === "unavailable") {
        if (result.reason === "run_locked") {
          throw new AppError("RUN_LOCKED", { details: { run_id: run.runId } });
        }
        if (result.reason === "decision_not_found") {
          throw new AppError("DECISION_NOT_FOUND", {
            details: { run_id: run.runId, decision_id: decision.decisionId },
          });
        }
        if (result.reason === "decision_expired") {
          throw new AppError("DECISION_EXPIRED", {
            details: { run_id: run.runId, decision_id: decision.decisionId },
          });
        }
        if (result.reason === "bound_disabled") {
          throw new AppError("VERSION_UNSUPPORTED", {
            details: { run_id: run.runId, decision_id: decision.decisionId },
          });
        }
        if (result.reason === "decision_allowance" || result.reason === "transport_retry") {
          throw new AppError("ATTEMPTS_EXHAUSTED", {
            details: { run_id: run.runId, decision_id: decision.decisionId },
          });
        }
        if (result.reason === "pending" || result.reason === "pending_reconciliation") {
          const blockedBy = result.blockedBy.length > 0
            ? result.blockedBy
            : ["usd" as const];
          throw new AppError("RATE_LIMITED", {
            details: {
              run_id: run.runId,
              decision_id: decision.decisionId,
              budget_failure: {
                reason: "pending",
                blocked_by: blockedBy as [BudgetDimension, ...BudgetDimension[]],
              },
            },
            ...(result.reason === "pending_reconciliation"
              ? {
                  violations: [{
                    code: "FIELD_COMBINATION" as const,
                    path: "/budget/status",
                    detail: "pending_reconciliation",
                  }],
                }
              : {}),
          });
        }
        if (result.reason === "rate_cap") {
          throw new AppError("RATE_LIMITED", {
            details: { run_id: run.runId, decision_id: decision.decisionId },
            ...(result.retryAfterMs === undefined
              ? {}
              : { retryAfterMs: result.retryAfterMs }),
            violations: [{
              code: "FIELD_COMBINATION",
              path: "/budget/rate_cap",
              detail: "model_call_rate_cap_400_per_30_minutes",
            }],
          });
        }
        const blockedBy = result.blockedBy.length > 0
          ? result.blockedBy
          : ["calls" as const];
        throw new AppError("RUN_BUDGET_EXHAUSTED", {
          details: {
            run_id: run.runId,
            decision_id: decision.decisionId,
            budget_failure: {
              reason: result.reason,
              blocked_by: blockedBy as [BudgetDimension, ...BudgetDimension[]],
            },
          },
          violations: [{
            code: "FIELD_COMBINATION",
            path: "/budget/status",
            detail: result.reason,
          }],
        });
      }
      if (result.kind === "replayed") {
        return validatedResponse<BudgetPermitResponse>(
          "BudgetPermitResponse",
          replayedPermitResponse(result.record, database.budgetStatus(run.runId)),
        );
      }
      return validatedResponse<BudgetPermitResponse>(
        "BudgetPermitResponse",
        permitResponse(request.params.requestId, decision.decisionId, authorization, result.status),
      );
    }),
  );

  app.put<{ Params: { runId: string; requestId: string } }>(
    "/v1/runs/:runId/budget/requests/:requestId/settlement",
    async (request) => withRunLock(request.params.runId, () => {
      // A provider response may return after another tab takes over. The
      // owning session may still settle this existing claim, but cannot open a
      // new one without the current epoch.
      const run = ownedRun(request, request.params.runId);
      validateBudgetRequestId(request.params.requestId);
      const body = validateBudgetSettlement(request.body);
      const reservation = database.getBudgetRequest(run.runId, request.params.requestId);
      if (reservation === undefined) {
        throw new AppError("DECISION_NOT_FOUND", { details: { run_id: run.runId } });
      }
      if (reservation.dispatch !== null &&
          body.status === "settled" &&
          body.receipt === undefined) {
        throw new AppError("IDEMPOTENCY_CONFLICT", {
          details: { run_id: run.runId, decision_id: reservation.decisionId },
        });
      }
      const actualUsdNanos = body.status === "usage_unknown"
        ? null
        : actualRequestCostNanos(body, reservation);
      const settlementHash = settlementHashForStoredWriter(reservation, body);
      const settlementRequestJson = canonicalJson(body as unknown as CanonicalJsonValue);
      const result = database.settleBudget(
        run.runId,
        request.params.requestId,
        settlementHash,
        body.status === "usage_unknown"
          ? {
              usdNanos: null,
              inputTokens: null,
              outputTokens: null,
              cacheReadInputTokens: null,
              cacheWriteInputTokens: null,
              receipt: body.receipt ?? null,
              settlementRequestJson,
            }
          : {
              usdNanos: actualUsdNanos,
              inputTokens: body.input_tokens,
              outputTokens: body.output_tokens,
              cacheReadInputTokens: body.cache_read_input_tokens,
              cacheWriteInputTokens: body.cache_write_input_tokens,
              receipt: body.receipt ?? null,
              settlementRequestJson,
            },
        clock.now().toISOString(),
        (status, updated) => JSON.stringify(validatedResponse<BudgetSettlementResponse>(
          "BudgetSettlementResponse",
          settlementResponse(updated, status),
        )),
      );
      if (result.kind === "missing") {
        throw new AppError("DECISION_NOT_FOUND", { details: { run_id: run.runId } });
      }
      if (result.kind === "conflict") {
        throw new AppError("IDEMPOTENCY_CONFLICT", {
          details: { run_id: run.runId, decision_id: reservation.decisionId },
        });
      }
      if (result.kind === "replayed") {
        if (result.record.settlementResponseJson === null) throw new AppError("INTERNAL");
        return validatedResponse<BudgetSettlementResponse>(
          "BudgetSettlementResponse",
          JSON.parse(result.record.settlementResponseJson) as BudgetSettlementResponse,
        );
      }
      const settled = database.getBudgetRequest(run.runId, request.params.requestId);
      if (settled?.settlementResponseJson === null || settled === undefined) throw new AppError("INTERNAL");
      return validatedResponse<BudgetSettlementResponse>(
        "BudgetSettlementResponse",
        JSON.parse(settled.settlementResponseJson) as BudgetSettlementResponse,
      );
    }),
  );

  app.post<{ Params: { runId: string } }>("/v1/runs/:runId/usage", async (request, reply) =>
    withRunLock(request.params.runId, () => {
      const run = writableRun(request, request.params.runId);
      const usage = validateBody<UsageReport>("UsageReport", request.body);
      const usageValues = [
        usage.calls,
        usage.input_tokens,
        usage.output_tokens,
        usage.cache_read_input_tokens ?? 0,
        usage.cache_write_input_tokens ?? 0,
      ];
      if (!usageValues.every((value) => Number.isSafeInteger(value)) ||
          !Number.isSafeInteger(legacyUsageCostNanos(usage)) ||
          !Number.isSafeInteger(usageValues.slice(1).reduce((sum, value) => sum + value, 0))) {
        throw new AppError("SCHEMA_INVALID");
      }
      if (!database.updateUsage(run.runId, usage)) throw new AppError("SCHEMA_INVALID");
      reply.status(204).send();
    }));

  app.addHook("onClose", async () => {
    database.close();
  });

  return app as unknown as CogServer;
}
