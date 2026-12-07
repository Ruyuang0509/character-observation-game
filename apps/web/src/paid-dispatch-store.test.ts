import { describe, expect, it } from "vitest";

import { validatorFor, type Sha256 } from "@cog/contracts";
import type {
  AnthropicPermitRequest,
  AnthropicSettlementReport,
  PermitAttempt,
} from "@cog/provider-anthropic";

import { PaidDispatchStore } from "./paid-dispatch-store.js";

class MemoryStorage implements Storage {
  readonly values = new Map<string, string>();

  get length(): number { return this.values.size; }
  clear(): void { this.values.clear(); }
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  key(index: number): string | null { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string): void { this.values.delete(key); }
  setItem(key: string, value: string): void { this.values.set(key, value); }
}

const CAUSE = `sha256:${"a".repeat(64)}` as Sha256;
const BODY = `sha256:${"b".repeat(64)}` as Sha256;

function attempt(overrides: Partial<PermitAttempt> = {}): PermitAttempt {
  return {
    attempt: 0,
    request_variant: "initial",
    retry_of_request_id: null,
    ...overrides,
  };
}

function settlement(requestId = "req_paid_store_001"): AnthropicSettlementReport {
  const report: AnthropicSettlementReport = {
    request_id: requestId,
    decision_id: "dec_paidstore0001",
    body_digest: BODY,
    settlement: {
      schema_version: "cog.v1",
      status: "usage_unknown",
      receipt: {
        body_digest: BODY,
        provider_response_id: "msg_paid_store_001",
        outcome: "complete",
      },
    },
  };
  expect(validatorFor("BudgetSettlementRequest")(report.settlement)).toBe(true);
  return report;
}

describe("PaidDispatchStore", () => {
  it("第二個分頁沿用同一傳輸身分，且儲存內容沒有金鑰或供應商本文", () => {
    const storage = new MemoryStorage();
    let sequence = 0;
    const options = { createRequestId: () => `req_store_${String(++sequence).padStart(4, "0")}` };
    const firstTab = new PaidDispatchStore(storage, options);
    const identity = firstTab.identityFor({
      runId: "run_paid_store",
      decisionId: "dec_paidstore0001",
      causeId: CAUSE,
      semanticAttempt: 1,
      baseTransportOrder: 1,
      attempt: attempt(),
    });
    const secondTab = new PaidDispatchStore(storage, options);

    expect(secondTab.identityFor({
      runId: "run_paid_store",
      decisionId: "dec_paidstore0001",
      causeId: CAUSE,
      semanticAttempt: 1,
      baseTransportOrder: 1,
      attempt: attempt(),
    })).toEqual(identity);
    const persisted = [...storage.values.values()].join("\n");
    expect(persisted).not.toContain("sk-ant-");
    expect(persisted).not.toContain("messages");
  });

  it("截斷重試持久化自己的 request id 與父連結", () => {
    const storage = new MemoryStorage();
    let sequence = 0;
    const store = new PaidDispatchStore(storage, {
      createRequestId: () => `req_retry_${String(++sequence).padStart(4, "0")}`,
    });
    const first = store.identityFor({
      runId: "run_paid_store",
      decisionId: "dec_paidstore0001",
      causeId: CAUSE,
      semanticAttempt: 1,
      baseTransportOrder: 1,
      attempt: attempt(),
    });
    const retry = store.identityFor({
      runId: "run_paid_store",
      decisionId: "dec_paidstore0001",
      causeId: CAUSE,
      semanticAttempt: 1,
      baseTransportOrder: 1,
      attempt: attempt({
        attempt: 1,
        request_variant: "truncation_retry",
        retry_of_request_id: first.request_id,
      }),
    });

    expect(retry.request_id).not.toBe(first.request_id);
    expect(retry.transport_order).toBe(2);
  });

  it("頁面重載後保留 pending settlement，成功補送才移除", () => {
    const storage = new MemoryStorage();
    const report = settlement();
    new PaidDispatchStore(storage).rememberSettlement("run_paid_store", report);

    const reloaded = new PaidDispatchStore(storage);
    expect(reloaded.pendingSettlements("run_paid_store")).toEqual([report]);
    expect(reloaded.pendingSettlementCount("run_paid_store")).toBe(1);

    reloaded.forgetSettlement("run_paid_store", report);
    expect(new PaidDispatchStore(storage).pendingSettlements("run_paid_store")).toEqual([]);
  });

  it("同一 pending settlement 可重複交付而不重複排隊", () => {
    const storage = new MemoryStorage();
    const store = new PaidDispatchStore(storage);
    const report = settlement();
    store.rememberSettlement("run_paid_store", report);
    store.rememberSettlement("run_paid_store", structuredClone(report));
    expect(store.pendingSettlementCount("run_paid_store")).toBe(1);
  });

  it("permit 摘要必須對回先持久化的身分", () => {
    const storage = new MemoryStorage();
    const store = new PaidDispatchStore(storage, {
      createRequestId: () => "req_paid_store_001",
    });
    const identity = store.identityFor({
      runId: "run_paid_store",
      decisionId: "dec_paidstore0001",
      causeId: CAUSE,
      semanticAttempt: 1,
      baseTransportOrder: 1,
      attempt: attempt(),
    });
    const permit = {
      schema_version: "cog.v1",
      request_id: identity.request_id,
      decision_id: "dec_paidstore0001",
      request_variant: "initial",
      retry_of_request_id: null,
      cause_id: CAUSE,
      semantic_attempt: 1,
      transport_order: 1,
      template_id: "pt_char_action.1",
      model: "claude-haiku-5-5",
      body_digest: BODY,
      body_byte_length: 100,
      max_tokens: 400,
      input_tokens_upper_bound: 200,
      output_tokens_upper_bound: 400,
      total_tokens_upper_bound: 600,
      cost_upper_bound_usd: 0.001,
      cost_upper_bound_nanos: 1_000_000,
      price_table_version: "anthropic-2026-12-05",
      rates: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
    } satisfies AnthropicPermitRequest;

    expect(() => store.rememberPermit("run_paid_store", permit)).not.toThrow();
    expect(() => store.rememberPermit("run_paid_store", {
      ...permit,
      body_digest: `sha256:${"c".repeat(64)}`,
    })).toThrow("摘要");
  });

  it("重載後即使定價與設定改變也重播完全相同的 sanitized permit bytes", () => {
    const storage = new MemoryStorage();
    const options = { createRequestId: () => "req_paid_store_002" };
    const firstTab = new PaidDispatchStore(storage, options);
    const identity = firstTab.identityFor({
      runId: "run_paid_store",
      decisionId: "dec_paidstore0001",
      causeId: CAUSE,
      semanticAttempt: 1,
      baseTransportOrder: 1,
      attempt: attempt(),
    });
    const original: AnthropicPermitRequest = {
      schema_version: "cog.v1",
      request_id: identity.request_id,
      decision_id: "dec_paidstore0001",
      request_variant: "initial",
      retry_of_request_id: null,
      cause_id: CAUSE,
      semantic_attempt: 1,
      transport_order: 1,
      template_id: "pt_char_action.1",
      model: "claude-haiku-5-5",
      body_digest: BODY,
      body_byte_length: 100,
      max_tokens: 400,
      input_tokens_upper_bound: 200,
      output_tokens_upper_bound: 400,
      total_tokens_upper_bound: 600,
      cost_upper_bound_usd: 0.001,
      cost_upper_bound_nanos: 1_000_000,
      price_table_version: "anthropic-2026-12-05",
      rates: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
    };
    const persisted = firstTab.rememberPermit("run_paid_store", original);
    expect(validatorFor("BudgetPermitRequest")(JSON.parse(persisted.bodyBytes))).toBe(true);

    const secondTab = new PaidDispatchStore(storage, options);
    expect(secondTab.identityFor({
      runId: "run_paid_store",
      decisionId: "dec_paidstore0001",
      causeId: CAUSE,
      semanticAttempt: 1,
      baseTransportOrder: 1,
      attempt: attempt(),
    })).toEqual(identity);
    const replayed = secondTab.rememberPermit("run_paid_store", {
      ...original,
      price_table_version: "anthropic-2027-01-01",
      input_tokens_upper_bound: 275,
      max_tokens: 800,
      output_tokens_upper_bound: 800,
      total_tokens_upper_bound: 1_075,
      cost_upper_bound_usd: 0.003,
      cost_upper_bound_nanos: 3_000_000,
      rates: { input: 2, output: 3, cacheRead: 1, cacheWrite: 2 },
    });

    expect(replayed).toEqual(persisted);
    expect(replayed.bodyBytes).toBe(persisted.bodyBytes);
    expect(JSON.parse(replayed.bodyBytes)).toMatchObject({
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 200,
      max_output_tokens: 400,
    });
    const rawStorage = [...storage.values.values()].join("\n");
    expect(rawStorage).not.toContain("sk-ant-");
    expect(rawStorage).not.toContain("messages");
  });
});
