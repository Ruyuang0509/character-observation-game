import type { Sha256 } from "@cog/contracts";

import type { BuiltAnthropicRequest } from "./request.ts";
import type { ModelPrice } from "./types.ts";

/**
 * Pinned allowance for provider framing that is not present in the frozen JSON body.
 *
 * The value is a versioned protocol allowance, not proof that provider framing can
 * never exceed 4,096 tokens. A deployment must change/version it if its framing
 * evidence changes; requests also fail closed when their price schedule has no
 * range covering the resulting bound.
 */
export const ANTHROPIC_FRAMING_TOKEN_ALLOWANCE = 4_096;

/**
 * Maximum UTF-8 byte increase contributed by one private repair message.
 *
 * This bounds the difference between the complete request JSON with and
 * without that message for the same context and transport variant. The comma,
 * message frame, and JSON escaping are all part of the difference.
 */
export const ANTHROPIC_REPAIR_BYTE_CAP = 1_024;

/** Version carried by repair-permit requests in X-COG-Paid-Dispatch. */
export const ANTHROPIC_REPAIR_BOUND_VERSION = "anthropic-repair-cap.v1";

/** @deprecated Use ANTHROPIC_FRAMING_TOKEN_ALLOWANCE. */
export const PROVIDER_INPUT_TOKEN_OVERHEAD = ANTHROPIC_FRAMING_TOKEN_ALLOWANCE;

export interface AnthropicRequestBoundInput {
  readonly body_byte_length: number;
  readonly max_output_tokens: number;
  /** USD per one million tokens for each billed token kind. */
  readonly rates: ModelPrice;
}

export interface AnthropicRequestBounds {
  readonly input_tokens_upper_bound: number;
  readonly output_tokens_upper_bound: number;
  readonly total_tokens_upper_bound: number;
  readonly cost_upper_bound_nanos: number;
  readonly cost_upper_bound_usd: number;
}

export interface AnthropicRepairPermitBoundInput {
  /** Exact frozen JSON bytes after transport changes, but before private repair text. */
  readonly verified_base_body_byte_length: number;
  readonly max_output_tokens: number;
  /** USD per one million tokens for each billed token kind. */
  readonly rates: ModelPrice;
}

export interface FrozenAnthropicRequest {
  readonly body: string;
  readonly body_digest: Sha256;
  readonly body_byte_length: number;
}

/**
 * Conservative provider bound shared by the adapter and permit issuer.
 *
 * A byte-level tokenizer cannot produce more tokens than the UTF-8 byte length
 * of the exact frozen body: every token must consume at least one byte. The named
 * framing allowance is then added for bytes/tokens outside that body. The number
 * 4,096 is a pinned allowance, not a proof of a universal provider maximum.
 * Input/cache token kinds are mutually exclusive, so the most expensive selected
 * input/cache rate is used.
 */
export function computeAnthropicRequestBounds(
  input: AnthropicRequestBoundInput,
): AnthropicRequestBounds {
  assertNonNegativeSafeInteger(input.body_byte_length, "body_byte_length");
  assertPositiveSafeInteger(input.max_output_tokens, "max_output_tokens");
  const rates = input.rates;
  for (const [name, rate] of Object.entries(rates)) {
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate < 0) {
      throw new RangeError(`rates.${name} must be a non-negative finite number`);
    }
  }

  const inputTokens = computeAnthropicInputTokenUpperBound(input.body_byte_length);
  const outputTokens = input.max_output_tokens;
  const totalTokens = inputTokens + outputTokens;
  if (!Number.isSafeInteger(totalTokens)) {
    throw new RangeError("total token upper bound exceeds the safe integer range");
  }

  const maximumInputRate = Math.max(rates.input, rates.cacheRead, rates.cacheWrite);
  // USD/million-token * 1,000 = nanodollars/token. Round upward so custom
  // fractional rate tables can never make the bound smaller through rounding.
  const costNanos = Math.ceil(
    inputTokens * maximumInputRate * 1_000
      + outputTokens * rates.output * 1_000,
  );
  if (!Number.isSafeInteger(costNanos)) {
    throw new RangeError("cost upper bound exceeds the safe integer range");
  }

  return Object.freeze({
    input_tokens_upper_bound: inputTokens,
    output_tokens_upper_bound: outputTokens,
    total_tokens_upper_bound: totalTokens,
    cost_upper_bound_nanos: costNanos,
    cost_upper_bound_usd: costNanos / 1_000_000_000,
  });
}

/**
 * Computes the versioned reservation for a private semantic repair.
 *
 * The verified base excludes the private repair message. A truncation retry
 * must first append its fixed retry message and double max_output_tokens. The
 * reservation then adds ANTHROPIC_REPAIR_BYTE_CAP and the pinned 4,096-token
 * framing allowance.
 *
 * Trust boundary: the private body is tied to permit and settlement only by its
 * digest. A server cannot prove how many bytes a tampered client actually sends.
 * The 4,096 allowance is a framing assumption, not proof of a universal bound;
 * a model without evidence that supports it must not receive paid permits.
 */
export function computeAnthropicRepairPermitBounds(
  input: AnthropicRepairPermitBoundInput,
): AnthropicRequestBounds {
  assertNonNegativeSafeInteger(
    input.verified_base_body_byte_length,
    "verified_base_body_byte_length",
  );
  const boundedBodyByteLength = input.verified_base_body_byte_length
    + ANTHROPIC_REPAIR_BYTE_CAP;
  if (!Number.isSafeInteger(boundedBodyByteLength)) {
    throw new RangeError("repair body byte bound exceeds the safe integer range");
  }
  return computeAnthropicRequestBounds({
    body_byte_length: boundedBodyByteLength,
    max_output_tokens: input.max_output_tokens,
    rates: input.rates,
  });
}

/**
 * Returns the byte-level whole-request input bound before model pricing is chosen.
 * See ANTHROPIC_FRAMING_TOKEN_ALLOWANCE: its value is an explicit allowance and
 * must not be represented as proof of the provider's hidden framing maximum.
 */
export function computeAnthropicInputTokenUpperBound(bodyByteLength: number): number {
  assertNonNegativeSafeInteger(bodyByteLength, "body_byte_length");
  const inputTokens = bodyByteLength + ANTHROPIC_FRAMING_TOKEN_ALLOWANCE;
  if (!Number.isSafeInteger(inputTokens)) {
    throw new RangeError("input token upper bound exceeds the safe integer range");
  }
  return inputTokens;
}

/** Freezes the exact JSON string whose UTF-8 bytes will be sent by the fetch client. */
export async function freezeAnthropicRequest(
  request: BuiltAnthropicRequest,
): Promise<FrozenAnthropicRequest> {
  const body = JSON.stringify(request);
  const bytes = new TextEncoder().encode(body);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(
    new Uint8Array(hash),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
  return Object.freeze({
    body,
    body_digest: `sha256:${hex}`,
    body_byte_length: bytes.byteLength,
  });
}

function assertNonNegativeSafeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`);
  }
}

function assertPositiveSafeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
}
