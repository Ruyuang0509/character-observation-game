import {
  modelOutputValidator,
  type BudgetPermitResponse,
  type BudgetRequestId,
  type DecisionContext,
  type ModelOutput,
  type RequestVariant,
} from "@cog/contracts";
import type {
  AnthropicPermitRequest,
  AnthropicSettlementReport,
  PermitIdentitySource,
  ProviderErrorCategory,
  ProviderResult,
  RepairInstruction,
  RequestChainState,
} from "@cog/provider-anthropic";

import type { ProviderUsage } from "./budget-guard.js";

export type {
  ProviderErrorCategory,
  ProviderResult,
  RepairInstruction,
};

export interface ProviderRateLimits {
  readonly maxConcurrent: number;
  /** Steady refill rate of the call token bucket. */
  readonly maxCallsPerMinute: number;
  readonly burst?: number;
  readonly minIntervalMs: number;
}

export interface ProviderRequestOptions {
  readonly importance?: "routine" | "key";
  /** Legacy local permit or the paid-dispatch v1 server permit. */
  readonly acquireCallPermit?: (
    request?: AnthropicPermitRequest,
  ) => Promise<BudgetPermitResponse | boolean>;
  readonly permitIdentity?: PermitIdentitySource;
  readonly settleCallPermit?: (
    report: AnthropicSettlementReport,
  ) => Promise<boolean | void>;
  readonly requestVariant?: RequestVariant;
  readonly retryOfRequestId?: BudgetRequestId | null;
  readonly requestChain?: RequestChainState;
  readonly onUsage?: (usage: ProviderUsage) => void;
}

export interface ProposalProvider {
  readonly id: string;
  /** Omit for local/mock providers that must not be throttled. */
  readonly rateLimits?: ProviderRateLimits | undefined;
  request(
    context: DecisionContext,
    repair?: RepairInstruction,
    options?: ProviderRequestOptions,
  ): Promise<ProviderResult>;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function whitelistModelOutput(value: unknown): ModelOutput | null {
  const source = record(value);
  if (source === null) return null;
  const appraisalSource = record(source["appraisal"]);
  if (appraisalSource === null) return null;
  const candidate = {
    action_type: source["action_type"],
    target_id: source["target_id"],
    affordance_id: source["affordance_id"],
    item_id: source["item_id"],
    item_mode: source["item_mode"],
    utterance: source["utterance"],
    tone: source["tone"],
    share_fact_id: source["share_fact_id"],
    wait_minutes: source["wait_minutes"],
    intent: source["intent"],
    appraisal: {
      target_id: appraisalSource["target_id"],
      feeling: appraisalSource["feeling"],
    },
    desired_but_unavailable: source["desired_but_unavailable"],
  };
  return modelOutputValidator(candidate) ? candidate : null;
}
