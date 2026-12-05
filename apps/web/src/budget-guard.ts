export interface BudgetLimits {
  readonly maxCalls: number;
  readonly maxTokens: number;
  readonly maxUsd: number;
}

export interface BudgetUsage {
  readonly calls: number;
  readonly tokens: number;
  readonly usd: number;
}

export interface ProviderUsage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cacheReadInputTokens?: number;
  readonly cacheCreationInputTokens?: number;
  readonly cacheWriteInputTokens?: number;
  readonly estimatedUsd?: number;
}

export type BudgetDimension = "calls" | "tokens" | "usd";

export interface BudgetWarning {
  readonly dimension: BudgetDimension;
  readonly ratio: number;
  readonly usage: BudgetUsage;
  readonly limits: BudgetLimits;
}

export interface BudgetGuardOptions {
  readonly limits?: Partial<BudgetLimits>;
  readonly usage?: Partial<BudgetUsage>;
  readonly onWarning?: (warning: BudgetWarning) => void;
}

export const DEFAULT_BUDGET_LIMITS: BudgetLimits = {
  maxCalls: 600,
  maxTokens: 2_000_000,
  maxUsd: 0.5,
};

const WARNING_RATIO = 0.8;

function nonNegative(value: number, name: string): number {
  if (Number.isNaN(value) || value < 0) throw new RangeError(`${name} 必須是非負數。`);
  return value;
}

function finiteUsage(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

export class BudgetGuard {
  readonly #onWarning: ((warning: BudgetWarning) => void) | undefined;
  readonly #warned = new Set<BudgetDimension>();
  #limits: BudgetLimits;
  #usage: BudgetUsage;
  #stopReason: BudgetDimension | null = null;

  constructor(options: BudgetGuardOptions = {}) {
    this.#limits = this.validateLimits({ ...DEFAULT_BUDGET_LIMITS, ...options.limits });
    this.#usage = {
      calls: nonNegative(options.usage?.calls ?? 0, "calls"),
      tokens: nonNegative(options.usage?.tokens ?? 0, "tokens"),
      usd: nonNegative(options.usage?.usd ?? 0, "usd"),
    };
    this.#onWarning = options.onWarning;
    this.evaluate();
  }

  get limits(): BudgetLimits {
    return { ...this.#limits };
  }

  get usage(): BudgetUsage {
    return { ...this.#usage };
  }

  get stopReason(): BudgetDimension | null {
    return this.#stopReason;
  }

  tryStartCall(): boolean {
    this.evaluate();
    if (this.#stopReason !== null) return false;
    this.#usage = { ...this.#usage, calls: this.#usage.calls + 1 };
    this.evaluate();
    return true;
  }

  recordUsage(usage: ProviderUsage): void {
    const tokens = finiteUsage(usage.inputTokens)
      + finiteUsage(usage.outputTokens)
      + finiteUsage(usage.cacheReadInputTokens)
      + finiteUsage(usage.cacheCreationInputTokens ?? usage.cacheWriteInputTokens);
    this.#usage = {
      ...this.#usage,
      tokens: this.#usage.tokens + tokens,
      usd: this.#usage.usd + finiteUsage(usage.estimatedUsd),
    };
    this.evaluate();
  }

  updateLimits(limits: Partial<BudgetLimits>): void {
    this.#limits = this.validateLimits({ ...this.#limits, ...limits });
    this.#stopReason = null;
    this.#warned.clear();
    this.evaluate();
  }

  resetUsage(usage: Partial<BudgetUsage> = {}): void {
    this.#usage = {
      calls: nonNegative(usage.calls ?? 0, "calls"),
      tokens: nonNegative(usage.tokens ?? 0, "tokens"),
      usd: nonNegative(usage.usd ?? 0, "usd"),
    };
    this.#stopReason = null;
    this.#warned.clear();
    this.evaluate();
  }

  clearStop(): void {
    this.#stopReason = null;
    this.evaluate();
  }

  private validateLimits(limits: BudgetLimits): BudgetLimits {
    return {
      maxCalls: nonNegative(limits.maxCalls, "maxCalls"),
      maxTokens: nonNegative(limits.maxTokens, "maxTokens"),
      maxUsd: nonNegative(limits.maxUsd, "maxUsd"),
    };
  }

  private evaluate(): void {
    const ratios: ReadonlyArray<readonly [BudgetDimension, number]> = [
      ["calls", this.ratio(this.#usage.calls, this.#limits.maxCalls)],
      ["tokens", this.ratio(this.#usage.tokens, this.#limits.maxTokens)],
      ["usd", this.ratio(this.#usage.usd, this.#limits.maxUsd)],
    ];
    for (const [dimension, ratio] of ratios) {
      if (ratio >= WARNING_RATIO && !this.#warned.has(dimension)) {
        this.#warned.add(dimension);
        this.#onWarning?.({
          dimension,
          ratio,
          usage: this.usage,
          limits: this.limits,
        });
      }
      if (ratio >= 1 && this.#stopReason === null) this.#stopReason = dimension;
    }
  }

  private ratio(value: number, limit: number): number {
    if (limit === Number.POSITIVE_INFINITY) return 0;
    if (limit === 0) return 1;
    return value / limit;
  }
}
