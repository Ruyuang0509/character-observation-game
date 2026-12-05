import { modelOutputValidator, type DecisionContext, type ModelOutput } from "@cog/contracts";

import type { ProviderUsage } from "./budget-guard.js";

export interface RepairInstruction {
  readonly kind: "format" | "rules" | "stale";
  readonly details: string[];
}

export type ProviderErrorCategory =
  | "auth"
  | "quota"
  | "rate_limited"
  | "overloaded"
  | "network";

export type ProviderResult =
  | { readonly kind: "success"; readonly output: unknown; readonly latencyMs: number }
  | { readonly kind: "refusal"; readonly latencyMs: number }
  | { readonly kind: "timeout"; readonly latencyMs: number }
  | { readonly kind: "bad_output"; readonly latencyMs: number }
  | {
    readonly kind: "provider_error";
    readonly category: ProviderErrorCategory;
    readonly status: number;
    readonly retryAfterMs: number | null;
    readonly providerRequestId: string | null;
    readonly latencyMs: number;
    readonly output?: never;
  };

export interface ProviderRateLimits {
  readonly maxConcurrent: number;
  /** Steady refill rate of the call token bucket (spec 10.3). */
  readonly maxCallsPerMinute: number;
  /** Bucket size: how many calls may go out back to back. Default 2. */
  readonly burst?: number;
  readonly minIntervalMs: number;
}

export interface ProviderRequestOptions {
  readonly importance?: "routine" | "key";
  /** Called immediately before each underlying billable provider request. */
  readonly acquireCallPermit?: () => Promise<boolean>;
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
