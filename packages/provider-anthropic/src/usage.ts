import type { ModelPrice, PriceTable, TokenUsage, UsageEntry } from "./types.ts";

// Haiku cache-read pricing uses the brief's provisional input x 0.1 value.
export const DEFAULT_PRICES: PriceTable = Object.freeze({
  "claude-haiku-5-5": Object.freeze({
    input: 0.10,
    output: 0.50,
    cacheRead: 0.01,
    cacheWrite: 0.125,
  }),
  "claude-sonnet-5-5": Object.freeze({
    input: 2,
    output: 10,
    cacheRead: 0.10,
    cacheWrite: 2.50,
  }),
});

export function estimateCost(
  model: string,
  usage: TokenUsage,
  prices: PriceTable = DEFAULT_PRICES,
): number {
  const price = priceFor(model, prices);
  return (
    usage.inputTokens * price.input
    + usage.cacheCreationInputTokens * price.cacheWrite
    + usage.cacheReadInputTokens * price.cacheRead
    + usage.outputTokens * price.output
  ) / 1_000_000;
}

export function priceFor(model: string, prices: PriceTable = DEFAULT_PRICES): ModelPrice {
  const exact = prices[model];
  if (exact !== undefined) return exact;
  const prefix = Object.keys(prices)
    .sort((a, b) => b.length - a.length)
    .find((candidate) => model.startsWith(candidate));
  const price = prefix === undefined ? undefined : prices[prefix];
  if (price === undefined) throw new Error(`No price configured for model ${model}`);
  return price;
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
