import type {
  BudgetPermitResponse,
  BudgetRequestId,
  BudgetSettlementRequest,
  DecisionContext,
  DispatchReceipt,
  RequestVariant,
} from "@cog/contracts";

import { AnthropicFetchClient } from "./fetch-client.ts";
import {
  buildAnthropicRequest,
  determineImportance,
  stableStringify,
  type BuildRequestConfig,
  type BuiltAnthropicRequest,
} from "./request.ts";
import {
  ANTHROPIC_REPAIR_BYTE_CAP,
  computeAnthropicInputTokenUpperBound,
  computeAnthropicRepairPermitBounds,
  computeAnthropicRequestBounds,
  freezeAnthropicRequest,
  type FrozenAnthropicRequest,
} from "./permit.ts";
import type {
  AnthropicPermitRequest,
  AnthropicSettlementReport,
  AnthropicClientError,
  AnthropicMessageLike,
  AnthropicMessagesClient,
  DetailedProviderResult,
  ModelPrice,
  PermitAttempt,
  PermitRefusalReason,
  PermitRequestIdentity,
  PriceTable,
  ProviderRateLimits,
  ProviderResult,
  RepairInstruction,
  RequestOptions,
  TokenUsage,
  UsageEntry,
} from "./types.ts";
import {
  DEFAULT_PRICES,
  PriceTableError,
  estimateCost,
  priceForBound,
} from "./usage.ts";

export interface AnthropicProviderOptions extends BuildRequestConfig {
  readonly apiKey?: string;
  readonly client?: AnthropicMessagesClient;
  /** Overrides both importance-specific timeouts; primarily useful for tests. */
  readonly timeoutMs?: number;
  readonly routineTimeoutMs?: number;
  readonly keyTimeoutMs?: number;
  readonly prices?: PriceTable;
  readonly priceTableVersion?: string;
  readonly onUsage?: (entry: UsageEntry) => void;
}

const TIMED_OUT = Symbol("timed-out");
export const DEFAULT_ROUTINE_TIMEOUT_MS = 8000;
export const DEFAULT_KEY_TIMEOUT_MS = 20_000;
export const DEFAULT_PRICE_TABLE_VERSION = "anthropic-2026-12-05";
export const TRUNCATION_REPAIR =
  "The previous output was cut off at the token limit and could not be parsed. Return only one complete JSON object matching the response format, keeping every text field short.";

export const DEFAULT_CALLS_PER_MINUTE = 12;
export const MIN_CALLS_PER_MINUTE = 6;
export const MAX_CALLS_PER_MINUTE = 12;

export class ProviderConfigurationError extends TypeError {
  readonly code = "PROVIDER_CONFIGURATION_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "ProviderConfigurationError";
  }
}

type PermitAcquisition =
  | { readonly kind: "none" | "legacy" }
  | { readonly kind: "granted"; readonly response: BudgetPermitResponse }
  | {
    readonly kind: "refused";
    readonly reason: PermitRefusalReason;
    readonly legacyBooleanRefusal: boolean;
  };

type PermitMode = "none" | "legacy" | "modern";

interface ProviderRetryRequest {
  readonly request: BuiltAnthropicRequest;
  readonly verifiedBaseRequest?: BuiltAnthropicRequest;
}

class PermitRequestError extends Error {
  readonly reason: PermitRefusalReason;

  constructor(reason: PermitRefusalReason, message: string) {
    super(message);
    this.name = "PermitRequestError";
    this.reason = reason;
  }
}

export class AnthropicProvider {
  readonly id = "anthropic";
  #callsPerMinute = DEFAULT_CALLS_PER_MINUTE;

  /** Spec 10.3 (decided 2026-12-05): a token bucket, 12 calls/min by default, burst 2. */
  get rateLimits(): ProviderRateLimits {
    return { maxConcurrent: 2, maxCallsPerMinute: this.#callsPerMinute, minIntervalMs: 500, burst: 2 };
  }

  get callsPerMinute(): number {
    return this.#callsPerMinute;
  }

  /** The player's setting, clamped to MIN..MAX_CALLS_PER_MINUTE. */
  setCallsPerMinute(value: number): void {
    const whole = Number.isFinite(value) ? Math.round(value) : DEFAULT_CALLS_PER_MINUTE;
    this.#callsPerMinute = Math.min(MAX_CALLS_PER_MINUTE, Math.max(MIN_CALLS_PER_MINUTE, whole));
  }
  readonly #client: AnthropicMessagesClient;
  readonly #config: Required<Omit<BuildRequestConfig, "keyReasons">> & {
    readonly keyReasons: ReadonlySet<string>;
  };
  readonly #routineTimeoutMs: number;
  readonly #keyTimeoutMs: number;
  readonly #prices: PriceTable;
  readonly #priceTableVersion: string;
  readonly #onUsage: ((entry: UsageEntry) => void) | undefined;
  readonly #providerRetryRequests = new Map<BudgetRequestId, ProviderRetryRequest>();

  constructor(options: AnthropicProviderOptions) {
    if (options.client === undefined && options.apiKey === undefined) {
      throw new TypeError("apiKey is required when no client is injected");
    }
    this.#client = options.client ?? new AnthropicFetchClient({ apiKey: options.apiKey as string });
    this.#config = {
      routineModel: options.routineModel ?? "claude-haiku-5-5",
      keyModel: options.keyModel ?? "claude-haiku-5-5",
      routineMaxTokens: options.routineMaxTokens ?? 400,
      keyMaxTokens: options.keyMaxTokens ?? 1500,
      keyReasons: options.keyReasons instanceof Set
        ? options.keyReasons
        : new Set(options.keyReasons ?? ["thread_beat"]),
    };
    this.#routineTimeoutMs = options.timeoutMs
      ?? options.routineTimeoutMs
      ?? DEFAULT_ROUTINE_TIMEOUT_MS;
    this.#keyTimeoutMs = options.timeoutMs
      ?? options.keyTimeoutMs
      ?? DEFAULT_KEY_TIMEOUT_MS;
    this.#prices = options.prices ?? DEFAULT_PRICES;
    this.#priceTableVersion = options.priceTableVersion ?? DEFAULT_PRICE_TABLE_VERSION;
    this.#onUsage = options.onUsage;
  }

  async request(
    context: DecisionContext,
    repair?: RepairInstruction,
    options?: RequestOptions,
  ): Promise<ProviderResult> {
    return (await this.requestDetailed(context, repair, options)).result;
  }

  async requestDetailed(
    context: DecisionContext,
    repair?: RepairInstruction,
    options?: RequestOptions,
  ): Promise<DetailedProviderResult> {
    const permitMode = permitModeFor(options);
    assertPermitConfiguration(options, permitMode);
    const requestedRetryOfRequestId = options?.retryOfRequestId ?? null;
    const inheritedRetry = permitMode === "modern"
        && options?.requestVariant === "provider_retry"
        && requestedRetryOfRequestId !== null
      ? this.#providerRetryRequests.get(requestedRetryOfRequestId)
      : undefined;
    const missingProviderRetry = permitMode === "modern"
      && options?.requestVariant === "provider_retry"
      && inheritedRetry === undefined;
    const request = inheritedRetry?.request
      ?? buildAnthropicRequest(context, repair, options, this.#config);
    const verifiedBaseRequest = inheritedRetry !== undefined
      ? inheritedRetry.verifiedBaseRequest
      : repair === undefined
        ? undefined
        : buildAnthropicRequest(context, undefined, options, this.#config);
    const fixtureKey = await requestFixtureKey(request);
    const importance = determineImportance(context, options, this.#config.keyReasons);
    const startedAt = performance.now();
    const usageEntries: UsageEntry[] = [];
    const pendingSettlements: AnthropicSettlementReport[] = [];
    const usedPermitRequestIds = new Set<BudgetRequestId>();
    const finish = (result: ProviderResult): DetailedProviderResult => ({
      result: attachPendingSettlements(result, pendingSettlements),
      usage: usageEntries,
      fixtureKey,
    });
    if (missingProviderRetry) {
      return finish({
        kind: "bad_output",
        permitRefusal: { kind: "permit_refusal", reason: "invalid_identity" },
        latencyMs: performance.now() - startedAt,
      });
    }
    let currentRequest = request;
    let currentVerifiedBaseRequest = verifiedBaseRequest;
    let requestVariant: RequestVariant = options?.requestVariant ?? "initial";
    let retryOfRequestId: BudgetRequestId | null = options?.retryOfRequestId ?? null;
    let truncationAlreadyUsed = requestVariant === "truncation_retry"
      || options?.requestChain?.truncationAlreadyUsed === true
      // A provider retry without authoritative ancestry fails closed. Callers
      // must explicitly pass false to permit the first truncation child.
      || (requestVariant === "provider_retry" && options?.requestChain === undefined);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const frozen = await freezeAnthropicRequest(currentRequest);
      const verifiedBaseFrozen = currentVerifiedBaseRequest === undefined
        ? undefined
        : await freezeAnthropicRequest(currentVerifiedBaseRequest);
      let acquisition: PermitAcquisition = { kind: "none" };
      if (permitMode === "legacy") {
        acquisition = await acquireLegacyPermit(
          options?.acquireCallPermit as () => Promise<boolean>,
        );
      } else if (permitMode === "modern") {
        try {
          const permitRequest = await buildPermitRequest(
            context,
            currentRequest,
            frozen,
            verifiedBaseFrozen,
            requestVariant,
            retryOfRequestId,
            attempt,
            options as RequestOptions,
            this.#priceTableVersion,
            this.#prices,
          );
          if (usedPermitRequestIds.has(permitRequest.request_id)) {
            throw new PermitRequestError(
              "invalid_identity",
              "Each provider transport requires a fresh permit request id",
            );
          }
          usedPermitRequestIds.add(permitRequest.request_id);
          acquisition = await acquirePermit(
            options?.acquireCallPermit as (
              request: AnthropicPermitRequest,
            ) => Promise<BudgetPermitResponse | false>,
            permitRequest,
          );
        } catch (error) {
          acquisition = {
            kind: "refused",
            reason: error instanceof PriceTableError
              ? "pricing_unavailable"
              : error instanceof PermitRequestError
                ? error.reason
                : "error",
            legacyBooleanRefusal: false,
          };
        }
      }
      if (acquisition.kind === "refused") {
        const latencyMs = performance.now() - startedAt;
        return finish(acquisition.legacyBooleanRefusal
          ? { kind: "bad_output", latencyMs }
          : {
            kind: "bad_output",
            permitRefusal: { kind: "permit_refusal", reason: acquisition.reason },
            latencyMs,
          });
      }
      if (inheritedRetry !== undefined && requestedRetryOfRequestId !== null &&
          acquisition.kind === "granted") {
        this.#providerRetryRequests.delete(requestedRetryOfRequestId);
      }
      const timeoutMs = importance === "key" ? this.#keyTimeoutMs : this.#routineTimeoutMs;
      const call = await this.#callOnce(currentRequest, frozen.body, timeoutMs);
      const grantedPermit = acquisition.kind === "granted" ? acquisition.response : undefined;
      if (call.kind === "timeout") {
        rememberPendingSettlement(
          pendingSettlements,
          await settlePermit(
            options,
            grantedPermit,
            context.decision_id,
            frozen,
            undefined,
            undefined,
          ),
        );
        return finish({ kind: "timeout", latencyMs: performance.now() - startedAt });
      }
      if (call.kind === "error") {
        rememberPendingSettlement(
          pendingSettlements,
          await settlePermit(
            options,
            grantedPermit,
            context.decision_id,
            frozen,
            undefined,
            undefined,
          ),
        );
        return finish({ kind: "bad_output", latencyMs: performance.now() - startedAt });
      }
      if (call.kind === "provider_error") {
        const outcome = providerErrorOutcome(call.error.category);
        rememberPendingSettlement(
          pendingSettlements,
          await settlePermit(
            options,
            grantedPermit,
            context.decision_id,
            frozen,
            undefined,
            outcome === undefined || call.error.providerRequestId === null
              ? undefined
              : receipt(frozen, call.error.providerRequestId, outcome),
          ),
        );
        if (grantedPermit !== undefined
            && call.error.providerRequestId !== null
            && (call.error.category === "rate_limited"
              || call.error.category === "overloaded")) {
          this.#providerRetryRequests.set(grantedPermit.request_id, {
            request: currentRequest,
            ...(currentVerifiedBaseRequest === undefined
              ? {}
              : { verifiedBaseRequest: currentVerifiedBaseRequest }),
          });
        }
        return finish({
          kind: "provider_error",
          category: call.error.category,
          status: call.error.status,
          retryAfterMs: call.error.retryAfterMs,
          providerRequestId: call.error.providerRequestId,
          latencyMs: performance.now() - startedAt,
        });
      }

      const usage = tokenUsage(call.message);
      const output = call.message.stop_reason === "refusal"
        || call.message.stop_reason === "max_tokens"
        ? undefined
        : parseMessageOutput(call.message);
      const outcome = call.message.stop_reason === "refusal"
        ? "refused"
        : call.message.stop_reason === "max_tokens"
          ? "max_tokens"
          : output === undefined
            ? "invalid_output"
            : "complete";
      rememberPendingSettlement(
        pendingSettlements,
        await settlePermit(
          options,
          grantedPermit,
          context.decision_id,
          frozen,
          usage,
          call.message.id === undefined
            ? undefined
            : receipt(frozen, call.message.id, outcome),
        ),
      );

      // Settlement is durably handed off before either user observer runs.
      if (usage !== undefined) {
        try {
          const entry = toUsageEntry(
            usage,
            currentRequest.model,
            importance,
            call.latencyMs,
            context.actor_id,
            this.#prices,
          );
          usageEntries.push(entry);
          notifyUsageObserver(this.#onUsage, entry);
          notifyUsageObserver(options?.onUsage, entry);
        } catch {
          // Metering/observer failures cannot change response classification or settlement.
        }
      }

      if (call.message.stop_reason === "refusal") {
        return finish({ kind: "refusal", latencyMs: performance.now() - startedAt });
      }
      if (call.message.stop_reason === "max_tokens"
        && attempt === 0
        && !truncationAlreadyUsed) {
        // Spec section 9: truncation is a format repair with a doubled limit. Append only,
        // so the cached system blocks and earlier messages stay byte-identical.
        currentRequest = {
          ...currentRequest,
          max_tokens: currentRequest.max_tokens * 2,
          messages: [...currentRequest.messages, { role: "user", content: TRUNCATION_REPAIR }],
        };
        if (currentVerifiedBaseRequest !== undefined) {
          currentVerifiedBaseRequest = {
            ...currentVerifiedBaseRequest,
            max_tokens: currentVerifiedBaseRequest.max_tokens * 2,
            messages: [
              ...currentVerifiedBaseRequest.messages,
              { role: "user", content: TRUNCATION_REPAIR },
            ],
          };
        }
        requestVariant = "truncation_retry";
        retryOfRequestId = grantedPermit?.request_id ?? null;
        truncationAlreadyUsed = true;
        continue;
      }

      const latencyMs = performance.now() - startedAt;
      return finish(output === undefined
        ? { kind: "bad_output", latencyMs }
        : { kind: "success", output, latencyMs });
    }

    return finish({ kind: "bad_output", latencyMs: performance.now() - startedAt });
  }

  async #callOnce(
    request: BuiltAnthropicRequest,
    frozenBody: string,
    timeoutMs: number,
  ): Promise<
    | { readonly kind: "message"; readonly message: AnthropicMessageLike; readonly latencyMs: number }
    | { readonly kind: "timeout" }
    | {
      readonly kind: "provider_error";
      readonly error: AnthropicClientError & {
        readonly category: NonNullable<AnthropicClientError["category"]>;
      };
    }
    | { readonly kind: "error" }
  > {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(TIMED_OUT);
      }, timeoutMs);
    });
    const startedAt = performance.now();
    try {
      const message = await Promise.race([
        this.#client.messages.create(
          request as unknown as Record<string, unknown>,
          { signal: controller.signal, frozenBody },
        ),
        timeout,
      ]);
      return { kind: "message", message, latencyMs: performance.now() - startedAt };
    } catch (error) {
      if (error === TIMED_OUT || controller.signal.aborted) return { kind: "timeout" };
      if (isAnthropicClientError(error) && error.category !== null) {
        return { kind: "provider_error", error: { ...error, category: error.category } };
      }
      return { kind: "error" };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}

async function buildPermitRequest(
  context: DecisionContext,
  request: BuiltAnthropicRequest,
  frozen: FrozenAnthropicRequest,
  verifiedBaseFrozen: FrozenAnthropicRequest | undefined,
  requestVariant: RequestVariant,
  retryOfRequestId: BudgetRequestId | null,
  attempt: number,
  options: RequestOptions,
  priceTableVersion: string,
  prices: PriceTable,
): Promise<AnthropicPermitRequest> {
  let inputTokensUpperBound: number;
  if (verifiedBaseFrozen === undefined) {
    inputTokensUpperBound = computeAnthropicInputTokenUpperBound(frozen.body_byte_length);
  } else {
    const repairIncrement = frozen.body_byte_length - verifiedBaseFrozen.body_byte_length;
    if (!Number.isSafeInteger(repairIncrement)
      || repairIncrement < 0
      || repairIncrement > ANTHROPIC_REPAIR_BYTE_CAP) {
      throw new PermitRequestError(
        "repair_too_large",
        "Private repair request exceeds the versioned byte cap",
      );
    }
    inputTokensUpperBound = computeAnthropicRepairPermitBounds({
      verified_base_body_byte_length: verifiedBaseFrozen.body_byte_length,
      max_output_tokens: request.max_tokens,
      rates: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }).input_tokens_upper_bound;
  }
  const configuredRates = priceForBound(
    request.model,
    inputTokensUpperBound,
    prices,
  );
  const rates: ModelPrice = Object.freeze({
    input: configuredRates.input,
    output: configuredRates.output,
    cacheRead: configuredRates.cacheRead,
    cacheWrite: configuredRates.cacheWrite,
  });
  const bounds = verifiedBaseFrozen === undefined
    ? computeAnthropicRequestBounds({
        body_byte_length: frozen.body_byte_length,
        max_output_tokens: request.max_tokens,
        rates,
      })
    : computeAnthropicRepairPermitBounds({
        verified_base_body_byte_length: verifiedBaseFrozen.body_byte_length,
        max_output_tokens: request.max_tokens,
        rates,
      });
  const permitAttempt: PermitAttempt = Object.freeze({
    attempt,
    request_variant: requestVariant,
    retry_of_request_id: retryOfRequestId,
  });
  const identitySource = options.permitIdentity;
  if (identitySource === undefined) {
    throw new PermitRequestError("invalid_identity", "Modern permit identity is required");
  }
  if (typeof identitySource !== "function" && attempt > 0) {
    throw new PermitRequestError(
      "invalid_identity",
      "A permit identity resolver is required for a second transport",
    );
  }
  const identity: PermitRequestIdentity | undefined = typeof identitySource === "function"
    ? await identitySource(permitAttempt)
    : identitySource;
  assertPermitIdentity(identity);
  if ((requestVariant === "initial" && retryOfRequestId !== null)
    || (requestVariant !== "initial" && retryOfRequestId === null)) {
    throw new PermitRequestError(
      "invalid_identity",
      "Request variant and parent request id do not form a valid chain",
    );
  }

  return Object.freeze({
    schema_version: "cog.v1",
    request_id: identity.request_id,
    decision_id: context.decision_id,
    request_variant: requestVariant,
    retry_of_request_id: retryOfRequestId,
    cause_id: identity.cause_id,
    semantic_attempt: identity.semantic_attempt,
    transport_order: identity.transport_order,
    template_id: context.prompt_template_version,
    model: request.model,
    body_digest: frozen.body_digest,
    body_byte_length: frozen.body_byte_length,
    max_tokens: request.max_tokens,
    input_tokens_upper_bound: bounds.input_tokens_upper_bound,
    output_tokens_upper_bound: bounds.output_tokens_upper_bound,
    total_tokens_upper_bound: bounds.total_tokens_upper_bound,
    cost_upper_bound_usd: bounds.cost_upper_bound_usd,
    cost_upper_bound_nanos: bounds.cost_upper_bound_nanos,
    price_table_version: priceTableVersion,
    rates,
  });
}

async function acquirePermit(
  callback: (
    request: AnthropicPermitRequest,
  ) => Promise<BudgetPermitResponse | false>,
  request: AnthropicPermitRequest,
): Promise<PermitAcquisition> {
  let response: BudgetPermitResponse | false;
  try {
    response = await callback(request);
  } catch {
    return { kind: "refused", reason: "error", legacyBooleanRefusal: false };
  }
  if (response === false) {
    return {
      kind: "refused",
      reason: "denied",
      legacyBooleanRefusal: false,
    };
  }
  const refusal = inspectPermit(response, request);
  return refusal === undefined
    ? { kind: "granted", response }
    : { kind: "refused", reason: refusal, legacyBooleanRefusal: false };
}

async function acquireLegacyPermit(
  callback: () => Promise<boolean>,
): Promise<PermitAcquisition> {
  try {
    return await callback()
      ? { kind: "legacy" }
      : { kind: "refused", reason: "denied", legacyBooleanRefusal: true };
  } catch {
    return { kind: "refused", reason: "error", legacyBooleanRefusal: false };
  }
}

function inspectPermit(
  value: unknown,
  request: AnthropicPermitRequest,
): PermitRefusalReason | undefined {
  if (!isRecord(value)) return "authorization_mismatch";
  const authorization = value["authorization"];
  if (!isRecord(authorization)) return "authorization_mismatch";
  const dispatch = authorization["dispatch"];
  if (!isRecord(dispatch)
    || value["schema_version"] !== request.schema_version
    || value["status"] !== "reserved"
    || value["dispatch_authorized"] !== true
    || value["reserved_calls"] !== 1
    || value["decision_id"] !== request.decision_id
    || value["request_id"] !== request.request_id
    || authorization["model"] !== request.model
    || authorization["price_table_version"] !== request.price_table_version
    || authorization["request_variant"] !== request.request_variant
    || authorization["retry_of_request_id"] !== request.retry_of_request_id
    || authorization["max_output_tokens"] !== request.max_tokens
    || dispatch["body_digest"] !== request.body_digest
    || dispatch["cause_id"] !== request.cause_id
    || dispatch["semantic_attempt"] !== request.semantic_attempt
    || dispatch["transport_order"] !== request.transport_order) {
    return "authorization_mismatch";
  }

  const authorizedInput = authorization["input_tokens_upper_bound"];
  const reservedTokens = value["reserved_tokens"];
  const reservedUsd = value["reserved_usd"];
  if (!isNonNegativeInteger(authorizedInput)
    || !isNonNegativeInteger(reservedTokens)
    || typeof reservedUsd !== "number"
    || !Number.isFinite(reservedUsd)
    || reservedUsd < 0) {
    return "authorization_mismatch";
  }
  const reservedNanos = Math.round(reservedUsd * 1_000_000_000);
  if (!Number.isSafeInteger(reservedNanos)) return "authorization_mismatch";
  if (authorizedInput < request.input_tokens_upper_bound
    || reservedTokens < request.total_tokens_upper_bound
    || reservedNanos < request.cost_upper_bound_nanos) {
    return "insufficient_bound";
  }
  if (authorizedInput !== request.input_tokens_upper_bound
    || reservedTokens !== request.total_tokens_upper_bound
    || reservedNanos !== request.cost_upper_bound_nanos) {
    return "authorization_mismatch";
  }
  return undefined;
}

async function settlePermit(
  options: RequestOptions | undefined,
  permit: BudgetPermitResponse | undefined,
  decisionId: string,
  frozen: FrozenAnthropicRequest,
  usage: TokenUsage | undefined,
  dispatchReceipt: DispatchReceipt | undefined,
): Promise<AnthropicSettlementReport | undefined> {
  const callback = options?.settleCallPermit;
  if (permit === undefined) return undefined;
  const settlement: BudgetSettlementRequest = usage === undefined
    ? Object.freeze({
      schema_version: "cog.v1",
      status: "usage_unknown",
      ...(dispatchReceipt === undefined ? {} : { receipt: dispatchReceipt }),
    })
    : Object.freeze({
      schema_version: "cog.v1",
      status: "settled",
      ...(dispatchReceipt === undefined ? {} : { receipt: dispatchReceipt }),
      input_tokens: usage.inputTokens,
      output_tokens: usage.outputTokens,
      cache_read_input_tokens: usage.cacheReadInputTokens,
      cache_write_input_tokens: usage.cacheCreationInputTokens,
    });
  const report: AnthropicSettlementReport = Object.freeze({
    request_id: permit.request_id,
    decision_id: decisionId,
    body_digest: frozen.body_digest,
    settlement,
  });
  if (callback === undefined) return report;

  // A transport retry is the same logical settlement and reuses the exact
  // frozen report object, preserving the server's idempotency hash.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      if (await callback(report) !== false) return undefined;
    } catch {
      // Retry once with the identical report.
    }
  }
  return report;
}

function permitModeFor(options: RequestOptions | undefined): PermitMode {
  const callback = options?.acquireCallPermit;
  if (callback === undefined) return "none";
  if (options?.permitIdentity !== undefined
    || options?.settleCallPermit !== undefined
    || callback.length > 0) {
    return "modern";
  }
  return "legacy";
}

function assertPermitConfiguration(
  options: RequestOptions | undefined,
  mode: PermitMode,
): void {
  if (mode !== "modern") return;
  if (typeof options?.settleCallPermit !== "function") {
    throw new ProviderConfigurationError(
      "A durable settlement sink is required for modern paid-dispatch permits",
    );
  }
  if (options.permitIdentity === undefined) {
    throw new ProviderConfigurationError(
      "A complete scheduler-owned identity is required for modern paid-dispatch permits",
    );
  }
}

function assertPermitIdentity(value: unknown): asserts value is PermitRequestIdentity {
  if (!isRecord(value)
    || typeof value["request_id"] !== "string"
    || !/^[a-z0-9][a-z0-9._:-]{7,99}$/u.test(value["request_id"])
    || typeof value["cause_id"] !== "string"
    || !/^sha256:[0-9a-f]{64}$/u.test(value["cause_id"])
    || !isIntegerInRange(value["semantic_attempt"], 1, 3)
    || !isIntegerInRange(value["transport_order"], 1, 4)) {
    throw new PermitRequestError(
      "invalid_identity",
      "Paid-dispatch identity is incomplete or invalid",
    );
  }
}

function attachPendingSettlements(
  result: ProviderResult,
  pending: readonly AnthropicSettlementReport[],
): ProviderResult {
  const reports = Object.freeze([...pending]);
  const first = reports[0];
  if (first === undefined) return result;
  return {
    ...result,
    pending_settlement: first,
    pending_settlements: reports,
  };
}

function rememberPendingSettlement(
  pending: AnthropicSettlementReport[],
  report: AnthropicSettlementReport | undefined,
): void {
  if (report !== undefined) pending.push(report);
}

function notifyUsageObserver(
  observer: ((entry: UsageEntry) => void) | undefined,
  entry: UsageEntry,
): void {
  try {
    observer?.(entry);
  } catch {
    // Observers are telemetry only; they cannot alter provider or settlement results.
  }
}

function receipt(
  frozen: FrozenAnthropicRequest,
  providerResponseId: string,
  outcome: DispatchReceipt["outcome"],
): DispatchReceipt {
  return Object.freeze({
    body_digest: frozen.body_digest,
    provider_response_id: providerResponseId,
    outcome,
  });
}

function providerErrorOutcome(
  category: NonNullable<AnthropicClientError["category"]>,
): DispatchReceipt["outcome"] | undefined {
  if (category === "rate_limited") return "rate_limited";
  if (category === "overloaded") return "overloaded";
  return undefined;
}

function isAnthropicClientError(value: unknown): value is AnthropicClientError {
  if (!isRecord(value)) return false;
  const category = value["category"];
  return (category === null
      || category === "auth"
      || category === "quota"
      || category === "rate_limited"
      || category === "overloaded"
      || category === "network")
    && typeof value["status"] === "number"
    && (value["retryAfterMs"] === null || typeof value["retryAfterMs"] === "number")
    && (value["providerRequestId"] === null || typeof value["providerRequestId"] === "string");
}

export async function requestFixtureKey(request: BuiltAnthropicRequest): Promise<string> {
  const bytes = new TextEncoder().encode(stableStringify(request));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function parseMessageOutput(message: AnthropicMessageLike): Record<string, unknown> | undefined {
  const text = message.content
    .filter(isTextBlock)
    .map((block) => block.text)
    .join("");
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function tokenUsage(message: AnthropicMessageLike): TokenUsage | undefined {
  if (message.usageComplete === false) return undefined;
  const inputTokens = message.usage.input_tokens;
  const outputTokens = message.usage.output_tokens;
  const cacheCreationInputTokens = message.usage.cache_creation_input_tokens;
  const cacheReadInputTokens = message.usage.cache_read_input_tokens;
  if (!isNonNegativeInteger(inputTokens)
    || !isNonNegativeInteger(outputTokens)
    || !isNonNegativeInteger(cacheCreationInputTokens)
    || !isNonNegativeInteger(cacheReadInputTokens)) return undefined;
  return {
    inputTokens,
    outputTokens,
    cacheCreationInputTokens,
    cacheReadInputTokens,
  };
}

function toUsageEntry(
  usage: TokenUsage,
  model: string,
  importance: "routine" | "key",
  latencyMs: number,
  actorId: string,
  prices: PriceTable,
): UsageEntry {
  return {
    ...usage,
    model,
    importance,
    latencyMs,
    actorId,
    estimatedUsd: estimateCost(model, usage, prices),
  };
}

function isTextBlock(value: unknown): value is { readonly type: "text"; readonly text: string } {
  return isRecord(value) && value["type"] === "text" && typeof value["text"] === "string";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number"
    && Number.isSafeInteger(value)
    && value >= 0;
}

function isIntegerInRange(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number"
    && Number.isSafeInteger(value)
    && value >= minimum
    && value <= maximum;
}
