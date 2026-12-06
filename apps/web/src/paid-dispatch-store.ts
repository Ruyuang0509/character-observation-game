import { ulid } from "ulid";

import type { BudgetRequestId, RequestVariant, Sha256 } from "@cog/contracts";
import type {
  AnthropicPermitRequest,
  AnthropicSettlementReport,
  PermitAttempt,
  PermitRequestIdentity,
} from "@cog/provider-anthropic";

import {
  createBudgetPermitEnvelope,
  isBudgetPermitEnvelope,
  type BudgetPermitEnvelope,
} from "./paid-dispatch-envelope.js";

const STORAGE_KEY = "cog.paid-dispatch.v1";
const STORAGE_VERSION = 1;
const MAX_ATTEMPTS = 2_000;

interface StoredAttempt {
  readonly runId: string;
  readonly decisionId: string;
  readonly causeId: Sha256;
  readonly semanticAttempt: number;
  readonly transportOrder: number;
  readonly requestVariant: RequestVariant;
  readonly retryOfRequestId: BudgetRequestId | null;
  readonly requestId: BudgetRequestId;
  readonly permitEnvelope?: BudgetPermitEnvelope;
  /** Version-one records written before complete envelopes were persisted. */
  readonly bodyDigest?: Sha256;
}

interface StoredSettlement {
  readonly runId: string;
  readonly report: AnthropicSettlementReport;
}

interface StoredState {
  readonly version: 1;
  readonly attempts: readonly StoredAttempt[];
  readonly settlements: readonly StoredSettlement[];
}

export interface PaidDispatchIdentityInput {
  readonly runId: string;
  readonly decisionId: string;
  readonly causeId: Sha256;
  readonly semanticAttempt: number;
  /** Transport order used by provider attempt zero. */
  readonly baseTransportOrder: number;
  readonly attempt: PermitAttempt;
}

export interface PaidDispatchStoreOptions {
  readonly storageKey?: string;
  readonly createRequestId?: () => BudgetRequestId;
}

function defaultRequestId(): BudgetRequestId {
  return `req_${ulid().toLowerCase()}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRequestId(value: unknown): value is BudgetRequestId {
  return typeof value === "string" && /^[a-z0-9][a-z0-9._:-]{7,99}$/u.test(value);
}

function isSha256(value: unknown): value is Sha256 {
  return typeof value === "string" && /^sha256:[0-9a-f]{64}$/u.test(value);
}

function isAttempt(value: unknown): value is StoredAttempt {
  if (!isRecord(value)) return false;
  return typeof value["runId"] === "string"
    && typeof value["decisionId"] === "string"
    && isSha256(value["causeId"])
    && Number.isSafeInteger(value["semanticAttempt"])
    && Number.isSafeInteger(value["transportOrder"])
    && (value["requestVariant"] === "initial"
      || value["requestVariant"] === "truncation_retry"
      || value["requestVariant"] === "provider_retry")
    && (value["retryOfRequestId"] === null || isRequestId(value["retryOfRequestId"]))
    && isRequestId(value["requestId"])
    && (value["permitEnvelope"] === undefined || isBudgetPermitEnvelope(value["permitEnvelope"]))
    && (value["bodyDigest"] === undefined || isSha256(value["bodyDigest"]));
}

function isSettlement(value: unknown): value is StoredSettlement {
  if (!isRecord(value) || typeof value["runId"] !== "string" || !isRecord(value["report"])) {
    return false;
  }
  const report = value["report"];
  return isRequestId(report["request_id"])
    && typeof report["decision_id"] === "string"
    && isSha256(report["body_digest"])
    && isRecord(report["settlement"])
    && report["settlement"]["schema_version"] === "cog.v1"
    && (report["settlement"]["status"] === "settled"
      || report["settlement"]["status"] === "usage_unknown");
}

function emptyState(): StoredState {
  return { version: STORAGE_VERSION, attempts: [], settlements: [] };
}

function chainKey(attempt: Pick<StoredAttempt,
  "runId" | "causeId" | "semanticAttempt" | "transportOrder">): string {
  return [
    attempt.runId,
    attempt.causeId,
    attempt.semanticAttempt,
    attempt.transportOrder,
  ].join("|");
}

function sameSettlement(
  left: AnthropicSettlementReport,
  right: AnthropicSettlementReport,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Durable, origin-local handoff for paid request identities and settlements.
 * It stores protocol metadata and the sanitized BudgetPermitRequest bytes only;
 * provider credentials and Anthropic message bodies are never accepted.
 */
export class PaidDispatchStore {
  readonly #storage: Storage;
  readonly #storageKey: string;
  readonly #createRequestId: () => BudgetRequestId;

  constructor(storage: Storage, options: PaidDispatchStoreOptions = {}) {
    this.#storage = storage;
    this.#storageKey = options.storageKey ?? STORAGE_KEY;
    this.#createRequestId = options.createRequestId ?? defaultRequestId;
  }

  identityFor(input: PaidDispatchIdentityInput): PermitRequestIdentity {
    const transportOrder = input.baseTransportOrder + input.attempt.attempt;
    if (input.semanticAttempt < 1 || input.semanticAttempt > 3
      || transportOrder < 1 || transportOrder > 4) {
      throw new RangeError("付費送件次序超出契約範圍。");
    }
    const state = this.read();
    const candidate = {
      runId: input.runId,
      causeId: input.causeId,
      semanticAttempt: input.semanticAttempt,
      transportOrder,
    };
    const existing = state.attempts.find((entry) => chainKey(entry) === chainKey(candidate));
    if (existing !== undefined) {
      if (existing.decisionId !== input.decisionId
        || existing.requestVariant !== input.attempt.request_variant
        || existing.retryOfRequestId !== input.attempt.retry_of_request_id) {
        throw new Error("既有付費送件身分與本次請求鏈不一致。");
      }
      return {
        request_id: existing.requestId,
        cause_id: existing.causeId,
        semantic_attempt: existing.semanticAttempt,
        transport_order: existing.transportOrder,
      };
    }

    const requestId = this.#createRequestId();
    if (!isRequestId(requestId)) throw new Error("付費送件 request id 格式不合法。");
    const attempt: StoredAttempt = {
      ...candidate,
      decisionId: input.decisionId,
      requestVariant: input.attempt.request_variant,
      retryOfRequestId: input.attempt.retry_of_request_id,
      requestId,
    };
    this.write({
      ...state,
      attempts: [...state.attempts, attempt].slice(-MAX_ATTEMPTS),
    });
    return {
      request_id: requestId,
      cause_id: input.causeId,
      semantic_attempt: input.semanticAttempt,
      transport_order: transportOrder,
    };
  }

  rememberPermit(runId: string, request: AnthropicPermitRequest): BudgetPermitEnvelope {
    const state = this.read();
    const index = state.attempts.findIndex((entry) =>
      entry.runId === runId && entry.requestId === request.request_id);
    const existing = state.attempts[index];
    if (existing === undefined
      || existing.decisionId !== request.decision_id
      || existing.causeId !== request.cause_id
      || existing.semanticAttempt !== request.semantic_attempt
      || existing.transportOrder !== request.transport_order
      || existing.requestVariant !== request.request_variant
      || existing.retryOfRequestId !== request.retry_of_request_id) {
      throw new Error("付費送件許可未對應到已持久化的請求身分。");
    }
    if (existing.permitEnvelope !== undefined) {
      if (existing.permitEnvelope.bodyDigest !== request.body_digest) {
        throw new Error("同一付費送件身分不可改變凍結本文摘要。");
      }
      return structuredClone(existing.permitEnvelope);
    }
    if (existing.bodyDigest !== undefined && existing.bodyDigest !== request.body_digest) {
      throw new Error("同一付費送件身分不可改變凍結本文摘要。");
    }
    const permitEnvelope = createBudgetPermitEnvelope(request);
    const attempts = [...state.attempts];
    const { bodyDigest: _legacyDigest, ...identity } = existing;
    attempts[index] = { ...identity, permitEnvelope };
    this.write({ ...state, attempts });
    return structuredClone(permitEnvelope);
  }

  rememberSettlement(runId: string, report: AnthropicSettlementReport): void {
    const state = this.read();
    const index = state.settlements.findIndex((entry) =>
      entry.runId === runId && entry.report.request_id === report.request_id);
    if (index < 0) {
      this.write({ ...state, settlements: [...state.settlements, { runId, report }] });
      return;
    }
    const current = state.settlements[index];
    if (current === undefined || sameSettlement(current.report, report)) return;
    if (current.report.settlement.status !== "usage_unknown"
      || report.settlement.status !== "settled") {
      throw new Error("同一 request id 的待結算內容不一致。");
    }
    const settlements = [...state.settlements];
    settlements[index] = { runId, report };
    this.write({ ...state, settlements });
  }

  forgetSettlement(runId: string, report: AnthropicSettlementReport): void {
    const state = this.read();
    const settlements = state.settlements.filter((entry) =>
      entry.runId !== runId
      || entry.report.request_id !== report.request_id
      || !sameSettlement(entry.report, report));
    if (settlements.length !== state.settlements.length) this.write({ ...state, settlements });
  }

  pendingSettlements(runId: string): readonly AnthropicSettlementReport[] {
    return this.read().settlements
      .filter((entry) => entry.runId === runId)
      .map((entry) => structuredClone(entry.report));
  }

  pendingSettlementCount(runId: string): number {
    return this.read().settlements.filter((entry) => entry.runId === runId).length;
  }

  private read(): StoredState {
    const raw = this.#storage.getItem(this.#storageKey);
    if (raw === null) return emptyState();
    try {
      const value: unknown = JSON.parse(raw);
      if (!isRecord(value)
        || value["version"] !== STORAGE_VERSION
        || !Array.isArray(value["attempts"])
        || !Array.isArray(value["settlements"])) return emptyState();
      return {
        version: STORAGE_VERSION,
        attempts: value["attempts"].filter(isAttempt),
        settlements: value["settlements"].filter(isSettlement),
      };
    } catch {
      return emptyState();
    }
  }

  private write(state: StoredState): void {
    this.#storage.setItem(this.#storageKey, JSON.stringify(state));
  }
}
