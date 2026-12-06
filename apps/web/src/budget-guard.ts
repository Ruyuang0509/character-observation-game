import type {
  BudgetDimension as ContractBudgetDimension,
  BudgetReport,
  BudgetState as ContractBudgetState,
} from "@cog/contracts";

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

export type BudgetDimension = ContractBudgetDimension;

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

export interface BudgetView {
  readonly authoritative: boolean;
  readonly limits: BudgetLimits;
  /** Calls and committed amounts, including current reservations. */
  readonly usage: BudgetUsage;
  readonly available: BudgetUsage;
  readonly settledUsd: number;
  readonly reservedUsd: number;
  readonly settledTokens: number;
  readonly reservedTokens: number;
  readonly warningLimits: readonly ("calls" | "usd")[];
  readonly exhaustedLimits: readonly BudgetDimension[];
  readonly hardStopped: boolean;
  readonly awaitingResume: boolean;
  readonly pendingReconciliation: boolean;
  readonly waitingForSettlement: boolean;
  readonly pendingSettlementCount: number;
}

export const DEFAULT_BUDGET_LIMITS: BudgetLimits = {
  maxCalls: 600,
  maxTokens: 2_000_000,
  maxUsd: 0.5,
};

const WARNING_RATIO = 0.8;
const DIMENSION_ORDER: readonly BudgetDimension[] = ["calls", "usd", "tokens"];

function nonNegative(value: number, name: string): number {
  if (Number.isNaN(value) || value < 0) throw new RangeError(`${name} 必須是非負數。`);
  return value;
}

function finiteUsage(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function remaining(limit: number, used: number): number {
  return Number.isFinite(limit) ? Math.max(0, limit - used) : Number.POSITIVE_INFINITY;
}

function uniqueDimensions(values: readonly BudgetDimension[]): BudgetDimension[] {
  const selected = new Set(values);
  return DIMENSION_ORDER.filter((dimension) => selected.has(dimension));
}

export class BudgetGuard {
  readonly #onWarning: ((warning: BudgetWarning) => void) | undefined;
  readonly #warned = new Set<BudgetDimension>();
  #limits: BudgetLimits;
  #usage: BudgetUsage;
  #stopReasons: BudgetDimension[] = [];
  #authoritativeState: ContractBudgetState | null = null;
  #usageUnknownCount = 0;
  #localPendingSettlementCount = 0;
  #pendingReconciliation = false;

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
    return this.#stopReasons[0] ?? null;
  }

  get stopReasons(): readonly BudgetDimension[] {
    return [...this.#stopReasons];
  }

  get view(): BudgetView {
    const state = this.#authoritativeState;
    if (state === null) {
      const warningLimits = (["calls", "usd"] as const).filter((dimension) => {
        const usage = dimension === "calls" ? this.#usage.calls : this.#usage.usd;
        const limit = dimension === "calls" ? this.#limits.maxCalls : this.#limits.maxUsd;
        return Number.isFinite(limit) && limit > 0 && usage / limit >= WARNING_RATIO;
      });
      return {
        authoritative: false,
        limits: this.limits,
        usage: this.usage,
        available: {
          calls: remaining(this.#limits.maxCalls, this.#usage.calls),
          tokens: remaining(this.#limits.maxTokens, this.#usage.tokens),
          usd: remaining(this.#limits.maxUsd, this.#usage.usd),
        },
        settledUsd: this.#usage.usd,
        reservedUsd: 0,
        settledTokens: this.#usage.tokens,
        reservedTokens: 0,
        warningLimits,
        exhaustedLimits: this.stopReasons,
        hardStopped: this.#stopReasons.length > 0,
        awaitingResume: false,
        pendingReconciliation: this.#pendingReconciliation,
        waitingForSettlement: false,
        pendingSettlementCount: this.#localPendingSettlementCount,
      };
    }

    const thresholds = state.thresholds;
    const warningLimits = thresholds?.warning_limits ?? this.derivedWarningLimits(state);
    const exhaustedLimits = thresholds?.exhausted_limits ?? this.derivedExhaustedLimits(state);
    const hardStopped = thresholds?.hard_stopped ?? exhaustedLimits.length > 0;
    const waitingForSettlement = thresholds?.waiting_for_settlement ?? (
      !hardStopped &&
      (state.used.reserved_usd > 0 || state.used.reserved_tokens > 0) &&
      (state.available.usd === 0 || state.available.tokens === 0)
    );
    return {
      authoritative: true,
      limits: this.limits,
      usage: this.usage,
      available: {
        calls: state.available.calls,
        tokens: state.available.tokens,
        usd: state.available.usd,
      },
      settledUsd: state.used.settled_usd,
      reservedUsd: state.used.reserved_usd,
      settledTokens: state.used.settled_tokens,
      reservedTokens: state.used.reserved_tokens,
      warningLimits: [...warningLimits],
      exhaustedLimits: uniqueDimensions(exhaustedLimits),
      hardStopped,
      awaitingResume: thresholds?.awaiting_resume ?? false,
      pendingReconciliation: this.#pendingReconciliation,
      waitingForSettlement,
      pendingSettlementCount: this.#usageUnknownCount + this.#localPendingSettlementCount,
    };
  }

  tryStartCall(): boolean {
    this.evaluate();
    if (this.#stopReasons.length > 0) return false;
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

  applyAuthoritativeState(state: ContractBudgetState): void {
    this.#authoritativeState = structuredClone(state);
    this.#limits = this.validateLimits({
      maxCalls: state.limits.calls,
      maxTokens: state.limits.tokens,
      maxUsd: state.limits.usd,
    });
    this.#usage = {
      calls: state.used.calls,
      tokens: state.used.settled_tokens + state.used.reserved_tokens,
      usd: state.used.settled_usd + state.used.reserved_usd,
    };
    this.evaluate();
  }

  applyAuthoritativeReport(report: BudgetReport): void {
    this.#usageUnknownCount = report.requests.filter((entry) => entry.state === "usage_unknown").length;
    this.applyAuthoritativeState(report);
  }

  setLocalPendingSettlementCount(count: number): void {
    this.#localPendingSettlementCount = Math.max(0, Math.floor(count));
  }

  setPendingReconciliation(pending: boolean): void {
    this.#pendingReconciliation = pending;
  }

  updateLimits(limits: Partial<BudgetLimits>): void {
    this.#limits = this.validateLimits({ ...this.#limits, ...limits });
    this.#authoritativeState = null;
    this.#stopReasons = [];
    this.#warned.clear();
    this.evaluate();
  }

  resetUsage(usage: Partial<BudgetUsage> = {}): void {
    this.#usage = {
      calls: nonNegative(usage.calls ?? 0, "calls"),
      tokens: nonNegative(usage.tokens ?? 0, "tokens"),
      usd: nonNegative(usage.usd ?? 0, "usd"),
    };
    this.#authoritativeState = null;
    this.#usageUnknownCount = 0;
    this.#localPendingSettlementCount = 0;
    this.#pendingReconciliation = false;
    this.#stopReasons = [];
    this.#warned.clear();
    this.evaluate();
  }

  clearStop(): void {
    this.#stopReasons = [];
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
    if (this.#authoritativeState !== null) {
      const view = this.view;
      this.#stopReasons = view.hardStopped ? [...view.exhaustedLimits] : [];
      for (const dimension of view.warningLimits) {
        if (this.#warned.has(dimension)) continue;
        this.#warned.add(dimension);
        const used = dimension === "calls"
          ? this.#usage.calls
          : view.settledUsd + view.reservedUsd;
        const limit = dimension === "calls" ? this.#limits.maxCalls : this.#limits.maxUsd;
        this.#onWarning?.({
          dimension,
          ratio: this.ratio(used, limit),
          usage: this.usage,
          limits: this.limits,
        });
      }
      return;
    }

    const ratios: ReadonlyArray<readonly [BudgetDimension, number]> = [
      ["calls", this.ratio(this.#usage.calls, this.#limits.maxCalls)],
      ["tokens", this.ratio(this.#usage.tokens, this.#limits.maxTokens)],
      ["usd", this.ratio(this.#usage.usd, this.#limits.maxUsd)],
    ];
    const stopped: BudgetDimension[] = [];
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
      if (ratio >= 1) stopped.push(dimension);
    }
    this.#stopReasons = uniqueDimensions(stopped);
  }

  private derivedWarningLimits(state: ContractBudgetState): ("calls" | "usd")[] {
    const result: ("calls" | "usd")[] = [];
    if (this.ratio(state.used.calls, state.limits.calls) >= WARNING_RATIO) result.push("calls");
    if (this.ratio(
      state.used.settled_usd + state.used.reserved_usd,
      state.limits.usd,
    ) >= WARNING_RATIO) result.push("usd");
    return result;
  }

  private derivedExhaustedLimits(state: ContractBudgetState): BudgetDimension[] {
    const result: BudgetDimension[] = [];
    if (this.ratio(state.used.calls, state.limits.calls) >= 1) result.push("calls");
    // A reservation may temporarily fill these balances. Only settled usage is exhaustion.
    if (this.ratio(state.used.settled_usd, state.limits.usd) >= 1) result.push("usd");
    if (this.ratio(state.used.settled_tokens, state.limits.tokens) >= 1) result.push("tokens");
    return result;
  }

  private ratio(value: number, limit: number): number {
    if (limit === Number.POSITIVE_INFINITY) return 0;
    if (limit === 0) return 1;
    return value / limit;
  }
}
