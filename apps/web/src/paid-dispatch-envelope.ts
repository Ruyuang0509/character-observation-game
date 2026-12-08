import {
  validatorFor,
  type BudgetPermitRequest,
  type Sha256,
} from "@cog/contracts";
import type { AnthropicPermitRequest } from "@cog/provider-anthropic";

/**
 * The complete, sanitized server permit request. These are the exact bytes sent
 * to the budget endpoint; provider credentials and Anthropic messages are not
 * part of the contract DTO and therefore can never enter this envelope.
 */
export interface BudgetPermitEnvelope {
  readonly bodyBytes: string;
  readonly bodyDigest: Sha256;
}

function permitBody(request: AnthropicPermitRequest): BudgetPermitRequest {
  return {
    schema_version: request.schema_version,
    dispatch: {
      cause_id: request.cause_id,
      semantic_attempt: request.semantic_attempt,
      transport_order: request.transport_order,
      body_digest: request.body_digest,
    },
    decision_id: request.decision_id,
    model: request.model,
    price_table_version: request.price_table_version,
    request_variant: request.request_variant,
    retry_of_request_id: request.retry_of_request_id,
    input_tokens_upper_bound: request.input_tokens_upper_bound,
    max_output_tokens: request.max_tokens,
  };
}

export function createBudgetPermitEnvelope(
  request: AnthropicPermitRequest,
): BudgetPermitEnvelope {
  const body = permitBody(request);
  const validate = validatorFor<BudgetPermitRequest>("BudgetPermitRequest");
  if (!validate(body)) throw new Error("付費送件許可內容不符合 BudgetPermitRequest 契約。");
  return {
    bodyBytes: JSON.stringify(body),
    bodyDigest: request.body_digest,
  };
}

export function budgetPermitBody(
  envelope: BudgetPermitEnvelope,
): BudgetPermitRequest {
  let value: unknown;
  try {
    value = JSON.parse(envelope.bodyBytes);
  } catch {
    throw new Error("已持久化的付費送件許可不是合法 JSON。");
  }
  const validate = validatorFor<BudgetPermitRequest>("BudgetPermitRequest");
  if (!validate(value)) throw new Error("已持久化的付費送件許可不符合契約。");
  if (value.dispatch?.body_digest !== envelope.bodyDigest) {
    throw new Error("已持久化的付費送件許可摘要不一致。");
  }
  return value;
}

export function isBudgetPermitEnvelope(value: unknown): value is BudgetPermitEnvelope {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate["bodyBytes"] !== "string"
    || typeof candidate["bodyDigest"] !== "string"
    || !/^sha256:[0-9a-f]{64}$/u.test(candidate["bodyDigest"])) return false;
  try {
    budgetPermitBody(candidate as unknown as BudgetPermitEnvelope);
    return true;
  } catch {
    return false;
  }
}

export function assertBudgetPermitEnvelopeIdentity(
  envelope: BudgetPermitEnvelope,
  request: AnthropicPermitRequest,
): BudgetPermitRequest {
  const body = budgetPermitBody(envelope);
  const dispatch = body.dispatch;
  if (body.decision_id !== request.decision_id
    || body.request_variant !== request.request_variant
    || body.retry_of_request_id !== request.retry_of_request_id
    || dispatch?.cause_id !== request.cause_id
    || dispatch.semantic_attempt !== request.semantic_attempt
    || dispatch.transport_order !== request.transport_order) {
    throw new Error("已持久化的付費送件許可不屬於本次傳輸身分。");
  }
  return body;
}
