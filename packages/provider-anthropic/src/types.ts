import type {
  BudgetPermitResponse,
  BudgetRequestId,
  BudgetSettlementRequest,
  DecisionContext,
  RequestVariant,
  Sha256,
} from "@cog/contracts";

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
  | {
    readonly kind: "bad_output";
    readonly latencyMs: number;
    readonly permitRefusal?: PermitRefusal;
  }
  | {
    readonly kind: "provider_error";
    readonly category: ProviderErrorCategory;
    readonly status: number;
    readonly retryAfterMs: number | null;
    readonly providerRequestId: string | null;
    readonly latencyMs: number;
    readonly output?: never;
  };

export type PermitRefusalReason =
  | "denied"
  | "error"
  | "authorization_mismatch"
  | "insufficient_bound";

export interface PermitRefusal {
  readonly kind: "permit_refusal";
  readonly reason: PermitRefusalReason;
}

export interface PermitRequestIdentity {
  /** The scheduler-owned id used as the permit URL identity. */
  readonly request_id?: BudgetRequestId;
  /** Stable identity shared by every transport attempt for one originating cause. */
  readonly cause_id?: Sha256;
  readonly semantic_attempt?: number;
  readonly transport_order?: number;
}

export interface PermitAttempt {
  readonly attempt: number;
  readonly request_variant: RequestVariant;
  readonly retry_of_request_id: BudgetRequestId | null;
}

export type PermitIdentitySource =
  | PermitRequestIdentity
  | ((attempt: PermitAttempt) => PermitRequestIdentity | Promise<PermitRequestIdentity>);

export interface AnthropicPermitRequest {
  readonly schema_version: "cog.v1";
  readonly request_id: BudgetRequestId | null;
  readonly decision_id: string;
  readonly request_variant: RequestVariant;
  readonly retry_of_request_id: BudgetRequestId | null;
  readonly cause_id: Sha256 | null;
  readonly semantic_attempt: number | null;
  readonly transport_order: number | null;
  readonly template_id: string;
  readonly model: string;
  readonly body_digest: Sha256;
  readonly body_byte_length: number;
  readonly max_tokens: number;
  readonly input_tokens_upper_bound: number;
  readonly output_tokens_upper_bound: number;
  readonly total_tokens_upper_bound: number;
  readonly cost_upper_bound_usd: number;
  readonly cost_upper_bound_nanos: number;
  readonly price_table_version: string;
  readonly rates: ModelPrice;
}

export type AcquireCallPermit = (
  request: AnthropicPermitRequest,
) => Promise<BudgetPermitResponse | false>;

export type LegacyAcquireCallPermit = () => Promise<boolean>;

export interface AnthropicSettlementReport {
  readonly request_id: BudgetRequestId;
  readonly decision_id: string;
  readonly body_digest: Sha256;
  readonly settlement: Readonly<BudgetSettlementRequest>;
}

export type SettleCallPermit = (
  report: AnthropicSettlementReport,
) => Promise<boolean | void>;

export interface RequestOptions {
  readonly importance?: Importance;
  /**
   * Called immediately before each underlying billable provider request. The
   * one-argument form is the paid-dispatch protocol. The zero-argument boolean
   * form remains temporarily supported for the existing web scheduler.
   */
  readonly acquireCallPermit?: AcquireCallPermit | LegacyAcquireCallPermit;
  /** Scheduler-owned identity. Use a resolver when one call may truncate and retry. */
  readonly permitIdentity?: PermitIdentitySource;
  readonly requestVariant?: RequestVariant;
  readonly retryOfRequestId?: BudgetRequestId | null;
  /** Reports exactly one logical settlement for each granted paid-dispatch permit. */
  readonly settleCallPermit?: SettleCallPermit;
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
  readonly id?: string;
  readonly stop_reason: string | null;
  readonly content: readonly unknown[];
  /** False means the client had to normalize one or more absent usage fields. */
  readonly usageComplete?: boolean;
  readonly usage: {
    readonly input_tokens?: number;
    readonly cache_creation_input_tokens?: number | null;
    readonly cache_read_input_tokens?: number | null;
    readonly output_tokens?: number;
  };
}

export interface AnthropicMessagesClient {
  readonly messages: {
    create(
      params: Record<string, unknown>,
      options?: { readonly signal?: AbortSignal; readonly frozenBody?: string },
    ): Promise<AnthropicMessageLike>;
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
