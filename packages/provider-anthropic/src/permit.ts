import type { Sha256 } from "@cog/contracts";

import type { BuiltAnthropicRequest } from "./request.ts";
import type { ModelPrice } from "./types.ts";

export const PROVIDER_INPUT_TOKEN_OVERHEAD = 4_096;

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

export interface FrozenAnthropicRequest {
  readonly body: string;
  readonly body_digest: Sha256;
  readonly body_byte_length: number;
}

/**
 * Conservative provider bound shared by the adapter and permit issuer.
 *
 * A UTF-8 byte cannot encode more than one model token, and the fixed overhead
 * covers provider-side framing and hidden instructions. Input/cache token kinds
 * are mutually exclusive, so the most expensive pinned input/cache rate is used.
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

  const inputTokens = input.body_byte_length + PROVIDER_INPUT_TOKEN_OVERHEAD;
  if (!Number.isSafeInteger(inputTokens)) {
    throw new RangeError("input token upper bound exceeds the safe integer range");
  }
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
