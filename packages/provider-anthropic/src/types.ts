import type { DecisionContext } from "@cog/contracts";

export type Importance = "routine" | "key";

export interface RepairInstruction {
  readonly kind: "format" | "rules" | "stale";
  readonly details: readonly string[];
}

export type ProviderErrorCategory =
  | "auth"
  | "quota"
  | "rate_limited"
  | "overloaded"
  | "network";

export interface AnthropicClientError {
  readonly category: ProviderErrorCategory | null;
  readonly status: number;
  readonly retryAfterMs: number | null;
  readonly providerRequestId: string | null;
}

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

export interface RequestOptions {
  readonly importance?: Importance;
  /** Called immediately before each underlying billable provider request. */
  readonly acquireCallPermit?: () => Promise<boolean>;
  readonly onUsage?: (entry: UsageEntry) => void;
}

export interface ProposalProvider {
  readonly id: string;
  readonly rateLimits?: ProviderRateLimits | undefined;
  request(context: DecisionContext, repair?: RepairInstruction, options?: RequestOptions): Promise<ProviderResult>;
}

export interface ProviderRateLimits {
  readonly maxConcurrent: number;
  /** Steady refill rate of the call token bucket (spec 10.3). */
  readonly maxCallsPerMinute: number;
  /** Bucket size: how many calls may go out back to back. Default 2. */
  readonly burst?: number;
  readonly minIntervalMs: number;
}

export interface TokenUsage {
  readonly inputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly outputTokens: number;
}

export interface UsageEntry extends TokenUsage {
  readonly model: string;
  readonly importance: Importance;
  readonly latencyMs: number;
  readonly estimatedUsd: number;
  readonly actorId: string;
}

export interface ModelPrice {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

export type PriceTable = Readonly<Record<string, ModelPrice>>;

export interface AnthropicMessageLike {
  readonly stop_reason: string | null;
  readonly content: readonly unknown[];
  readonly usage: {
    readonly input_tokens?: number;
    readonly cache_creation_input_tokens?: number | null;
    readonly cache_read_input_tokens?: number | null;
    readonly output_tokens?: number;
  };
}

export interface AnthropicMessagesClient {
  readonly messages: {
    create(params: Record<string, unknown>, options?: { readonly signal?: AbortSignal }): Promise<AnthropicMessageLike>;
  };
}

export interface DetailedProviderResult {
  readonly result: ProviderResult;
  readonly usage: readonly UsageEntry[];
  readonly fixtureKey: string;
}

export interface RecordableProvider extends ProposalProvider {
  requestDetailed(
    context: DecisionContext,
    repair?: RepairInstruction,
    options?: RequestOptions,
  ): Promise<DetailedProviderResult>;
}
