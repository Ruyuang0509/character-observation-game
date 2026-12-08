import type {
  ModelPrice,
  ModelPriceTier,
  PriceTable,
  PriceTableEntry,
  TieredModelPrice,
  TokenUsage,
  UsageEntry,
} from "./types.ts";

// Haiku cache-read pricing uses the brief's provisional input x 0.1 value.
// Pricing boundaries are data: the selection algorithm below has no model-specific thresholds.
export const DEFAULT_PRICES: PriceTable = Object.freeze({
  "claude-haiku-5-5": tieredPrice([
    {
      upToInputTokens: 100_000,
      rates: { input: 0.10, output: 0.50, cacheRead: 0.01, cacheWrite: 0.125 },
    },
    {
      upToInputTokens: 200_000,
      rates: { input: 0.50, output: 2.50, cacheRead: 0.05, cacheWrite: 0.625 },
    },
  ]),
  "claude-sonnet-5-5": tieredPrice([
    {
      upToInputTokens: 200_000,
      rates: { input: 2, output: 10, cacheRead: 0.10, cacheWrite: 2.50 },
    },
  ]),
});

export type PriceTableFailureReason =
  | "missing_model"
  | "range_exceeded"
  | "invalid_table";

export class PriceTableError extends Error {
  readonly reason: PriceTableFailureReason;

  constructor(reason: PriceTableFailureReason, message: string) {
    super(message);
    this.name = "PriceTableError";
    this.reason = reason;
  }
}

function tieredPrice(tiers: readonly ModelPriceTier[]): TieredModelPrice {
  return Object.freeze({
    tiers: Object.freeze(tiers.map((tier) => Object.freeze({
      upToInputTokens: tier.upToInputTokens,
      rates: Object.freeze({ ...tier.rates }),
    }))),
  });
}

/**
 * Selects a component-wise maximum across every pricing tier the input bound
 * can reach. Thresholds and rates come entirely from the pinned table; no model
 * name or threshold is embedded in the selection algorithm.
 */
export function priceForBound(
  model: string,
  inputTokensUpperBound: number,
  prices: PriceTable = DEFAULT_PRICES,
): ModelPrice {
  if (!Number.isSafeInteger(inputTokensUpperBound) || inputTokensUpperBound < 0) {
    throw new PriceTableError("invalid_table", "input token bound must be a non-negative integer");
  }
  const entry = prices[model];
  if (entry === undefined) {
    throw new PriceTableError("missing_model", "No pinned price configured for model " + model);
  }
  if (!isTieredPrice(entry)) {
    throw new PriceTableError(
      "invalid_table",
      "Pinned paid-dispatch price for model " + model + " must define bounded tiers",
    );
  }
  if (!Array.isArray(entry.tiers)) {
    throw new PriceTableError(
      "invalid_table",
      "Pinned paid-dispatch tiers for model " + model + " must be an array",
    );
  }
  return ratesForTierBound(model, entry.tiers, inputTokensUpperBound);
}

function ratesForTierBound(
  model: string,
  tiers: readonly ModelPriceTier[],
  inputTokensUpperBound: number,
): ModelPrice {
  if (tiers.length === 0) {
    throw new PriceTableError("invalid_table", "Price table for model " + model + " has no tiers");
  }
  let previousUpperBound = -1;
  let containingTierIndex = -1;
  for (const [index, tier] of tiers.entries()) {
    if (!Number.isSafeInteger(tier.upToInputTokens)
      || tier.upToInputTokens < 0
      || tier.upToInputTokens <= previousUpperBound) {
      throw new PriceTableError(
        "invalid_table",
        "Price tiers for model " + model + " must have increasing integer upper bounds",
      );
    }
    assertRates(tier.rates, model);
    previousUpperBound = tier.upToInputTokens;
    if (containingTierIndex === -1 && inputTokensUpperBound <= tier.upToInputTokens) {
      containingTierIndex = index;
    }
  }
  if (containingTierIndex === -1) {
    throw new PriceTableError(
      "range_exceeded",
      "Input token bound exceeds the highest pinned price range for model " + model,
    );
  }

  const reachable = tiers.slice(0, containingTierIndex + 1);
  return Object.freeze({
    input: Math.max(...reachable.map((tier) => tier.rates.input)),
    output: Math.max(...reachable.map((tier) => tier.rates.output)),
    cacheRead: Math.max(...reachable.map((tier) => tier.rates.cacheRead)),
    cacheWrite: Math.max(...reachable.map((tier) => tier.rates.cacheWrite)),
  });
}

export function estimateCost(
  model: string,
  usage: TokenUsage,
  prices: PriceTable = DEFAULT_PRICES,
): number {
  const billedInputTokens = usage.inputTokens
    + usage.cacheCreationInputTokens
    + usage.cacheReadInputTokens;
  const price = priceFor(model, prices, billedInputTokens);
  return (
    usage.inputTokens * price.input
    + usage.cacheCreationInputTokens * price.cacheWrite
    + usage.cacheReadInputTokens * price.cacheRead
    + usage.outputTokens * price.output
  ) / 1_000_000;
}

export function priceFor(
  model: string,
  prices: PriceTable = DEFAULT_PRICES,
  inputTokens = 0,
): ModelPrice {
  const exact = prices[model];
  if (exact !== undefined) return ratesForUsage(model, exact, inputTokens);
  const prefix = Object.keys(prices)
    .sort((a, b) => b.length - a.length)
    .find((candidate) => model.startsWith(candidate));
  const price = prefix === undefined ? undefined : prices[prefix];
  if (price === undefined) throw new Error(`No price configured for model ${model}`);
  return ratesForUsage(model, price, inputTokens);
}

function ratesForUsage(model: string, entry: PriceTableEntry, inputTokens: number): ModelPrice {
  if (!isTieredPrice(entry)) {
    assertRates(entry, model);
    return entry;
  }
  return ratesForTierBound(model, entry.tiers, inputTokens);
}

function isTieredPrice(entry: PriceTableEntry): entry is TieredModelPrice {
  return "tiers" in entry;
}

function assertRates(rates: ModelPrice, model: string): void {
  for (const name of ["input", "output", "cacheRead", "cacheWrite"] as const) {
    const rate = rates[name];
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate < 0) {
      throw new PriceTableError(
        "invalid_table",
        "Price rate " + name + " for model " + model + " must be non-negative and finite",
      );
    }
  }
}

export interface UsageTotals extends TokenUsage {
  readonly estimatedUsd: number;
  readonly cacheHitRate: number;
}

export class UsageMeter {
  readonly #onWarning: ((kind: "cache_miss", message: string) => void) | undefined;
  readonly #zeroReadStreak = new Map<string, number>();
  #inputTokens = 0;
  #cacheCreationInputTokens = 0;
  #cacheReadInputTokens = 0;
  #outputTokens = 0;
  #estimatedUsd = 0;

  constructor(options: {
    readonly onWarning?: (kind: "cache_miss", message: string) => void;
  } = {}) {
    this.#onWarning = options.onWarning;
  }

  add(entry: UsageEntry): void {
    this.#inputTokens += entry.inputTokens;
    this.#cacheCreationInputTokens += entry.cacheCreationInputTokens;
    this.#cacheReadInputTokens += entry.cacheReadInputTokens;
    this.#outputTokens += entry.outputTokens;
    this.#estimatedUsd += entry.estimatedUsd;
    if (entry.cacheReadInputTokens > 0) {
      this.#zeroReadStreak.set(entry.actorId, 0);
      return;
    }
    const streak = (this.#zeroReadStreak.get(entry.actorId) ?? 0) + 1;
    this.#zeroReadStreak.set(entry.actorId, streak);
    if (streak === 3) {
      this.#onWarning?.(
        "cache_miss",
        `No prompt-cache read was reported for actor ${entry.actorId} in three consecutive calls.`,
      );
    }
  }

  get totals(): UsageTotals {
    const denominator = this.#cacheReadInputTokens
      + this.#cacheCreationInputTokens
      + this.#inputTokens;
    return {
      inputTokens: this.#inputTokens,
      cacheCreationInputTokens: this.#cacheCreationInputTokens,
      cacheReadInputTokens: this.#cacheReadInputTokens,
      outputTokens: this.#outputTokens,
      estimatedUsd: this.#estimatedUsd,
      cacheHitRate: denominator === 0 ? 0 : this.#cacheReadInputTokens / denominator,
    };
  }
}
