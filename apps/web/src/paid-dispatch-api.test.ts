import { afterEach, describe, expect, it, vi } from "vitest";

import {
  validatorFor,
  type BudgetLimitsResponse,
  type BudgetPermitResponse,
  type BudgetReport,
  type BudgetSettlementResponse,
  type BudgetState,
  type Sha256,
} from "@cog/contracts";
import type {
  AnthropicPermitRequest,
  AnthropicSettlementReport,
} from "@cog/provider-anthropic";

import { ApiClient } from "./api.js";
import { createBudgetPermitEnvelope } from "./paid-dispatch-envelope.js";

const DIGEST = `sha256:${"1".repeat(64)}` as Sha256;
const CAUSE = `sha256:${"2".repeat(64)}` as Sha256;

function budgetState(overrides: Partial<BudgetState> = {}): BudgetState {
  const value: BudgetState = {
    limits: { calls: 600, usd: 0.5, tokens: 2_000_000 },
    used: {
      calls: 1,
      settled_usd: 0.001,
      reserved_usd: 0,
      settled_tokens: 20,
      reserved_tokens: 0,
    },
    available: { calls: 599, usd: 0.499, tokens: 1_999_980 },
    thresholds: {
      warning_limits: [],
      exhausted_limits: [],
      awaiting_resume: false,
      waiting_for_settlement: false,
      hard_stopped: false,
    },
    ...overrides,
  };
  expect(validatorFor<BudgetState>("BudgetState")(value)).toBe(true);
  return value;
}

function permitRequest(): AnthropicPermitRequest {
  return {
    schema_version: "cog.v1",
    request_id: "req_paid_api_0001",
    decision_id: "dec_paidapi000001",
    request_variant: "initial",
    retry_of_request_id: null,
    cause_id: CAUSE,
    semantic_attempt: 1,
    transport_order: 1,
    template_id: "pt_char_action.1",
    model: "claude-haiku-5-5",
    body_digest: DIGEST,
    body_byte_length: 100,
    max_tokens: 400,
    input_tokens_upper_bound: 500,
    output_tokens_upper_bound: 400,
    total_tokens_upper_bound: 900,
    cost_upper_bound_usd: 0.001,
    cost_upper_bound_nanos: 1_000_000,
    price_table_version: "anthropic-2026-12-05",
    rates: { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 1.25 },
  };
}

function permitResponse(): BudgetPermitResponse {
  const request = permitRequest();
  const value: BudgetPermitResponse = {
    schema_version: "cog.v1",
    status: "reserved",
    dispatch_authorized: true,
    request_id: request.request_id,
    decision_id: request.decision_id,
    reserved_calls: 1,
    reserved_usd: request.cost_upper_bound_usd,
    reserved_tokens: request.total_tokens_upper_bound,
    authorization: {
      dispatch: {
        cause_id: request.cause_id,
        semantic_attempt: request.semantic_attempt,
        transport_order: request.transport_order,
        body_digest: request.body_digest,
      },
      model: request.model,
      price_table_version: request.price_table_version,
      request_variant: request.request_variant,
      retry_of_request_id: request.retry_of_request_id,
      input_tokens_upper_bound: request.input_tokens_upper_bound,
      max_output_tokens: request.max_tokens,
    },
    remaining_calls: 599,
    remaining_usd: 0.499,
    budget: budgetState(),
  };
  expect(validatorFor<BudgetPermitResponse>("BudgetPermitResponse")(value)).toBe(true);
  return value;
}

function settlementReport(): AnthropicSettlementReport {
  const value: AnthropicSettlementReport = {
    request_id: "req_paid_api_0001",
    decision_id: "dec_paidapi000001",
    body_digest: DIGEST,
    settlement: {
      schema_version: "cog.v1",
      status: "settled",
      receipt: {
        body_digest: DIGEST,
        provider_response_id: "msg_paid_api_0001",
        outcome: "complete",
      },
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
    },
  };
  expect(validatorFor("BudgetSettlementRequest")(value.settlement)).toBe(true);
  return value;
}

function settlementResponse(): BudgetSettlementResponse {
  const value: BudgetSettlementResponse = {
    schema_version: "cog.v1",
    status: "settled",
    request_id: "req_paid_api_0001",
    decision_id: "dec_paidapi000001",
    reserved_usd: 0.001,
    actual_usd: 0.00001,
    released_usd: 0.00099,
    overrun_usd: 0,
    remaining_calls: 599,
    remaining_usd: 0.49999,
    budget: budgetState({
      used: {
        calls: 1,
        settled_usd: 0.00001,
        reserved_usd: 0,
        settled_tokens: 15,
        reserved_tokens: 0,
      },
      available: { calls: 599, usd: 0.49999, tokens: 1_999_985 },
    }),
  };
  expect(validatorFor<BudgetSettlementResponse>("BudgetSettlementResponse")(value)).toBe(true);
  return value;
}

describe("ApiClient paid-dispatch 1.1 contracts", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("permit 只送契約欄位，並在每個新送件上帶 current epoch", async () => {
    const response = permitResponse();
    const fetchMock = vi.fn(async () => Response.json(response));
    vi.stubGlobal("fetch", fetchMock);
    const client = new ApiClient();
    client.runId = "run_paidapi0001";
    client.lockEpoch = 7;

    await expect(client.acquireBudgetPermit(permitRequest())).resolves.toEqual(response);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/v1/runs/run_paidapi0001/budget/requests/req_paid_api_0001");
    expect(init.headers).toEqual({
      "content-type": "application/json",
      "X-Run-Lock-Epoch": "7",
      "X-COG-Paid-Dispatch": "anthropic-repair-cap.v1",
    });
    expect(validatorFor("BudgetPermitRequest")(JSON.parse(init.body as string))).toBe(true);
    expect(JSON.parse(init.body as string)).not.toHaveProperty("cost_upper_bound_usd");
    expect(JSON.parse(init.body as string)).not.toHaveProperty("rates");
  });

  it("permit recovery sends the persisted contract bytes despite later pricing changes", async () => {
    const original = permitRequest();
    const envelope = createBudgetPermitEnvelope(original);
    const response = permitResponse();
    const fetchMock = vi.fn(async () => Response.json(response));
    vi.stubGlobal("fetch", fetchMock);
    const client = new ApiClient();
    client.runId = "run_paidapi0001";
    client.lockEpoch = 7;

    await client.acquireBudgetPermit({
      ...original,
      price_table_version: "anthropic-2027-01-01",
      input_tokens_upper_bound: 700,
      max_tokens: 800,
      output_tokens_upper_bound: 800,
      total_tokens_upper_bound: 1_500,
      cost_upper_bound_usd: 0.003,
      cost_upper_bound_nanos: 3_000_000,
      rates: { input: 2, output: 3, cacheRead: 1, cacheWrite: 2 },
    }, envelope);

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.body).toBe(envelope.bodyBytes);
    expect(JSON.parse(init.body as string)).toMatchObject({
      price_table_version: original.price_table_version,
      input_tokens_upper_bound: original.input_tokens_upper_bound,
      max_output_tokens: original.max_tokens,
    });
    expect(validatorFor("BudgetPermitRequest")(JSON.parse(init.body as string))).toBe(true);
  });

  it("遲到與重複 settlement 不帶 epoch，且兩次送出完全相同的契約本文", async () => {
    const response = settlementResponse();
    const fetchMock = vi.fn(async () => Response.json(response));
    vi.stubGlobal("fetch", fetchMock);
    const client = new ApiClient();
    client.runId = "run_other_tab";
    client.lockEpoch = 99;
    const report = settlementReport();

    await client.settleBudget("run_paidapi0001", report);
    await client.settleBudget("run_paidapi0001", report);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const requests = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(requests.map(([url]) => url)).toEqual([
      "/v1/runs/run_paidapi0001/budget/requests/req_paid_api_0001/settlement",
      "/v1/runs/run_paidapi0001/budget/requests/req_paid_api_0001/settlement",
    ]);
    expect(requests[0]?.[1].headers).toEqual({ "content-type": "application/json" });
    expect(requests[0]?.[1].body).toBe(requests[1]?.[1].body);
    expect(validatorFor("BudgetSettlementRequest")(
      JSON.parse(requests[0]?.[1].body as string),
    )).toBe(true);
  });

  it("budget report validates 1.1 and exposes reconciliation independently of its body", async () => {
    const report: BudgetReport = {
      schema_version: "cog.v1",
      run_id: "run_paidapi0001",
      ...budgetState(),
      requests: [],
    };
    expect(validatorFor<BudgetReport>("BudgetReport")(report)).toBe(true);
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      if (String(input).endsWith("/limits")) {
        const response = { schema_version: "cog.v1", run_id: "run_paidapi0001", ...budgetState() };
        expect(validatorFor("BudgetLimitsResponse")(response)).toBe(true);
        return Response.json(response);
      }
      return Response.json(report, {
        headers: { "X-COG-Budget-Reconciliation": "pending" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new ApiClient();
    client.runId = "run_paidapi0001";
    client.lockEpoch = 8;

    await expect(client.budgetReport()).resolves.toEqual(report);
    expect(client.budgetReconciliationPending()).toBe(true);
    await expect(client.setBudgetLimits({
      maxCalls: 600,
      maxUsd: 0.5,
      maxTokens: 2_000_000,
    })).resolves.toMatchObject({ run_id: "run_paidapi0001" });
  });

  it("budget resume 帶 current epoch 並以 BudgetLimitsResponse validator 驗證", async () => {
    const response: BudgetLimitsResponse = {
      schema_version: "cog.v1",
      run_id: "run_paidapi0001",
      ...budgetState(),
    };
    expect(validatorFor<BudgetLimitsResponse>("BudgetLimitsResponse")(response)).toBe(true);
    const report: BudgetReport = {
      schema_version: "cog.v1",
      run_id: "run_paidapi0001",
      ...budgetState(),
      requests: [],
    };
    const fetchMock = vi.fn(async (input: string | URL | Request) =>
      String(input).endsWith("/budget")
        ? Response.json(report, { headers: { "X-COG-Budget-Reconciliation": "pending" } })
        : Response.json(response));
    vi.stubGlobal("fetch", fetchMock);
    const client = new ApiClient();
    client.runId = "run_paidapi0001";
    client.lockEpoch = 12;

    await client.budgetReport();
    expect(client.budgetReconciliationPending()).toBe(true);
    await expect(client.resumeBudget()).resolves.toEqual(response);
    expect(client.budgetReconciliationPending()).toBe(false);

    const [url, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe("/v1/runs/run_paidapi0001/budget/resume");
    expect(init).toEqual({
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Run-Lock-Epoch": "12",
      },
      body: "{}",
    });
  });
});
