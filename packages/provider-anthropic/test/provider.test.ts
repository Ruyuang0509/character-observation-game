import type { BudgetPermitResponse, DecisionContext } from "@cog/contracts";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";

import {
  ANTHROPIC_VERSION,
  AnthropicFetchClient,
  AnthropicProvider,
  ANTHROPIC_FRAMING_TOKEN_ALLOWANCE,
  ANTHROPIC_REPAIR_BYTE_CAP,
  DEFAULT_KEY_TIMEOUT_MS,
  DEFAULT_ROUTINE_TIMEOUT_MS,
  MemoryFixtureStore,
  RecordingProvider,
  ReplayProvider,
  UsageMeter,
  buildAnthropicRequest,
  computeAnthropicInputTokenUpperBound,
  computeAnthropicRepairPermitBounds,
  computeAnthropicRequestBounds,
  estimateCost,
  freezeAnthropicRequest,
  parseRetryAfter,
  priceForBound,
  type AnthropicPermitRequest,
  type AnthropicSettlementReport,
  type AnthropicMessageLike,
  type AnthropicMessagesClient,
  type RepairInstruction,
  type RequestOptions,
  type UsageEntry,
} from "../src/index.ts";

const CANARY_KEY = "sk-ant-CANARY-provider-error-test";

const validOutput = {
  action_type: "wait",
  target_id: "none",
  affordance_id: "none",
  item_id: "none",
  item_mode: "none",
  utterance: "",
  tone: "none",
  share_fact_id: "none",
  wait_minutes: 5,
  intent: "Wait here briefly.",
  appraisal: { target_id: "none", feeling: "none" },
  desired_but_unavailable: "",
};

async function exampleContext(): Promise<DecisionContext> {
  const text = await readFile(
    resolve(process.cwd(), "docs/contracts/examples/01-decision-context.json"),
    "utf8",
  );
  return JSON.parse(text) as DecisionContext;
}

function message(
  stopReason: string | null = "end_turn",
  text = JSON.stringify(validOutput),
  usage: Partial<AnthropicMessageLike["usage"]> = {},
): AnthropicMessageLike {
  return {
    stop_reason: stopReason,
    content: [{ type: "text", text }],
    usage: {
      input_tokens: 100,
      output_tokens: 20,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      ...usage,
    },
  };
}

function fakeClient(responses: readonly (AnthropicMessageLike | Promise<AnthropicMessageLike>)[]): {
  readonly client: AnthropicMessagesClient;
  readonly create: ReturnType<typeof vi.fn>;
} {
  let index = 0;
  const create = vi.fn(async () => {
    const response = responses[index++];
    if (response === undefined) throw new Error("No fake response queued");
    return await response;
  });
  return { client: { messages: { create } }, create };
}

const TEST_CAUSE_ID = `sha256:${"c".repeat(64)}`;

function response(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function permitIdentity(attempt: number) {
  return {
    request_id: `req_provider_${attempt + 1}`,
    cause_id: TEST_CAUSE_ID,
    semantic_attempt: 1,
    transport_order: attempt + 1,
  } as const;
}

interface PermitOverrides {
  readonly bodyDigest?: string;
  readonly causeId?: string;
  readonly inputTokensUpperBound?: number;
  readonly maxOutputTokens?: number;
  readonly reservedTokens?: number;
  readonly reservedUsd?: number;
  readonly requestId?: string;
  readonly model?: string;
}

function grantedPermit(
  request: AnthropicPermitRequest,
  overrides: PermitOverrides = {},
): BudgetPermitResponse {
  return {
    schema_version: "cog.v1",
    status: "reserved",
    dispatch_authorized: true,
    request_id: overrides.requestId ?? request.request_id,
    decision_id: request.decision_id,
    reserved_calls: 1,
    reserved_usd: overrides.reservedUsd ?? request.cost_upper_bound_usd,
    reserved_tokens: overrides.reservedTokens ?? request.total_tokens_upper_bound,
    authorization: {
      dispatch: {
        cause_id: overrides.causeId ?? request.cause_id,
        semantic_attempt: request.semantic_attempt,
        transport_order: request.transport_order,
        body_digest: overrides.bodyDigest ?? request.body_digest,
      },
      model: overrides.model ?? request.model,
      price_table_version: request.price_table_version,
      request_variant: request.request_variant,
      retry_of_request_id: request.retry_of_request_id,
      input_tokens_upper_bound:
        overrides.inputTokensUpperBound ?? request.input_tokens_upper_bound,
      max_output_tokens: overrides.maxOutputTokens ?? request.max_tokens,
    },
    remaining_calls: 99,
    remaining_usd: 99,
    budget: {
      limits: { calls: 100, usd: 100, tokens: 100_000_000 },
      used: {
        calls: 1,
        settled_usd: 0,
        reserved_usd: overrides.reservedUsd ?? request.cost_upper_bound_usd,
        settled_tokens: 0,
        reserved_tokens: overrides.reservedTokens ?? request.total_tokens_upper_bound,
      },
      available: {
        calls: 99,
        usd: 99,
        tokens: 100_000_000 - (overrides.reservedTokens ?? request.total_tokens_upper_bound),
      },
    },
  };
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return `sha256:${Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("")}`;
}

describe("Anthropic request construction", () => {
  it("keeps both cacheable system blocks and the output format byte-identical across variable state", async () => {
    const first = await exampleContext();
    const second = structuredClone(first);
    second.run_id = "run_changed";
    second.decision_id = "dec_changed";
    second.turn_id += 1;
    second.sim_tick += 50;
    second.visible_state.clock_label = "later";
    const a = buildAnthropicRequest(first);
    const b = buildAnthropicRequest(second);
    expect(JSON.stringify(a.system)).toBe(JSON.stringify(b.system));
    expect(JSON.stringify(a.output_config.format)).toBe(JSON.stringify(b.output_config.format));
    expect(JSON.stringify(a.messages)).not.toBe(JSON.stringify(b.messages));
  });

  it("sends an output schema without keywords that structured outputs reject", async () => {
    const forbidden = new Set([
      "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
      "minLength", "maxLength", "oneOf", "not",
    ]);
    const found: string[] = [];
    const walk = (node: unknown, path: string): void => {
      if (Array.isArray(node)) {
        node.forEach((item, index) => walk(item, `${path}[${index}]`));
        return;
      }
      if (typeof node !== "object" || node === null) return;
      for (const [key, value] of Object.entries(node)) {
        // Inside "properties" the keys are field names, not schema keywords.
        const isKeyword = !path.endsWith(".properties");
        if (isKeyword && forbidden.has(key)) found.push(`${path}.${key}`);
        if (isKeyword && key === "additionalProperties" && value !== false) found.push(`${path}.${key}`);
        walk(value, `${path}.${key}`);
      }
    };
    const request = buildAnthropicRequest(await exampleContext());
    walk(request.output_config.format.schema, "schema");
    expect(found).toEqual([]);
  });

  it("shares the framework block but varies the persona block between actors", async () => {
    const first = await exampleContext();
    const second = structuredClone(first);
    second.persona.character_id = "chr_other";
    second.persona.name = "Other";
    const a = buildAnthropicRequest(first);
    const b = buildAnthropicRequest(second);
    expect(a.system[0]).toEqual(b.system[0]);
    expect(a.system[1]).not.toEqual(b.system[1]);
  });

  it("omits every volatile or backend-only field from the request", async () => {
    const context = await exampleContext();
    context.run_id = "run_unique_volatile";
    context.decision_id = "dec_unique_volatile";
    context.turn_id = 987654;
    context.base_state_version = 765432;
    context.sim_tick = 876543;
    context.lease_expires_at = "2099-01-02T03:04:05Z";
    context.context_digest = "sha256:" + "f".repeat(64);
    const wire = JSON.stringify(buildAnthropicRequest(context));
    for (const marker of [
      "run_unique_volatile",
      "dec_unique_volatile",
      "987654",
      "765432",
      "876543",
      "2099-01-02T03:04:05Z",
      "read_set",
      "context_digest",
      "max_model_calls",
      "response_schema",
    ]) {
      expect(wire).not.toContain(marker);
    }
  });

  it("routes routine and key requests and retries one max-token truncation at double the limit", async () => {
    const context = await exampleContext();
    const routine = buildAnthropicRequest(context);
    expect(routine).toMatchObject({
      model: "claude-haiku-5-5",
      max_tokens: 400,
      thinking: { type: "disabled" },
      output_config: { effort: "low" },
    });
    const key = buildAnthropicRequest(context, undefined, { importance: "key" });
    expect(key).toMatchObject({
      model: "claude-haiku-5-5",
      max_tokens: 1500,
      output_config: { effort: "medium" },
    });
    expect(key).not.toHaveProperty("thinking");

    const fake = fakeClient([message("max_tokens", "{"), message()]);
    const provider = new AnthropicProvider({ client: fake.client, timeoutMs: 100 });
    const acquireCallPermit = vi.fn(async () => true);
    const onUsage = vi.fn();
    await expect(provider.request(context, undefined, {
      acquireCallPermit,
      onUsage,
    })).resolves.toMatchObject({ kind: "success" });
    expect(fake.create).toHaveBeenCalledTimes(2);
    expect(acquireCallPermit).toHaveBeenCalledTimes(2);
    expect(onUsage).toHaveBeenCalledTimes(2);
    expect(fake.create.mock.calls[0]?.[0]).toMatchObject({ max_tokens: 400 });
    expect(fake.create.mock.calls[1]?.[0]).toMatchObject({ max_tokens: 800 });
    const firstCall = fake.create.mock.calls[0]?.[0] as typeof routine;
    const retryCall = fake.create.mock.calls[1]?.[0] as typeof routine;
    expect(retryCall.system).toEqual(firstCall.system);
    expect(retryCall.messages.slice(0, firstCall.messages.length)).toEqual(firstCall.messages);
    expect(retryCall.messages).toHaveLength(firstCall.messages.length + 1);
    expect(retryCall.messages.at(-1)?.content).toContain("cut off");
  });

  it("does not send a max-token retry when its per-call permit is refused", async () => {
    const context = await exampleContext();
    const fake = fakeClient([message("max_tokens", "{"), message()]);
    const acquireCallPermit = vi.fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const onUsage = vi.fn();
    const provider = new AnthropicProvider({ client: fake.client, timeoutMs: 100 });

    await expect(provider.request(context, undefined, {
      acquireCallPermit,
      onUsage,
    })).resolves.toMatchObject({ kind: "bad_output" });

    expect(acquireCallPermit).toHaveBeenCalledTimes(2);
    expect(fake.create).toHaveBeenCalledOnce();
    expect(onUsage).toHaveBeenCalledOnce();
  });

  it("maps refusal, timeout, and invalid JSON to provider results", async () => {
    const context = await exampleContext();
    const refusal = new AnthropicProvider({
      client: fakeClient([message("refusal")]).client,
      timeoutMs: 100,
    });
    await expect(refusal.request(context)).resolves.toMatchObject({ kind: "refusal" });

    const invalid = new AnthropicProvider({
      client: fakeClient([message("end_turn", "[]")]).client,
      timeoutMs: 100,
    });
    await expect(invalid.request(context)).resolves.toMatchObject({ kind: "bad_output" });

    const never = new Promise<AnthropicMessageLike>(() => undefined);
    const timedOutClient = fakeClient([never]);
    const timeout = new AnthropicProvider({
      client: timedOutClient.client,
      timeoutMs: 5,
    });
    await expect(timeout.request(context)).resolves.toMatchObject({ kind: "timeout" });
    expect(timedOutClient.create).toHaveBeenCalledOnce();
  });

  it("appends repair details without changing any preceding request content", async () => {
    const context = await exampleContext();
    const original = buildAnthropicRequest(context);
    const repaired = buildAnthropicRequest(context, {
      kind: "rules",
      details: ["TARGET_NOT_IN_RANGE"],
    });
    expect(repaired.system).toEqual(original.system);
    expect(repaired.output_config).toEqual(original.output_config);
    expect(repaired.messages.slice(0, original.messages.length)).toEqual(original.messages);
    expect(repaired.messages).toHaveLength(original.messages.length + 1);
  });
});

describe("paid dispatch permits and settlement", () => {
  const requestCases: readonly {
    readonly label: string;
    readonly repair?: RepairInstruction;
    readonly requestOptions: Pick<RequestOptions, "importance">;
  }[] = [
    { label: "normal", requestOptions: {} },
    { label: "critical thinking", requestOptions: { importance: "key" } },
    {
      label: "bounded format repair",
      repair: { kind: "format", details: ["INVALID_OUTPUT"] },
      requestOptions: {},
    },
  ];

  it.each(requestCases)(
    "freezes, prices, permits, and sends the exact $label bytes",
    async ({ repair, requestOptions }) => {
      const context = await exampleContext();
      const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) =>
        response({ id: "msg_paid_1", ...message() }));
      const client = new AnthropicFetchClient({
        apiKey: CANARY_KEY,
        fetch: fetchMock as typeof fetch,
      });
      const acquireCallPermit = vi.fn(async (request: AnthropicPermitRequest) =>
        grantedPermit(request));
      const settleCallPermit = vi.fn(async (_report: AnthropicSettlementReport) => undefined);
      const provider = new AnthropicProvider({ client, timeoutMs: 100 });

      await expect(provider.request(context, repair, {
        ...requestOptions,
        acquireCallPermit,
        permitIdentity: ({ attempt }) => permitIdentity(attempt),
        settleCallPermit,
      })).resolves.toMatchObject({ kind: "success" });

      expect(fetchMock).toHaveBeenCalledOnce();
      expect(acquireCallPermit).toHaveBeenCalledOnce();
      expect(settleCallPermit).toHaveBeenCalledOnce();
      const expectedRequest = buildAnthropicRequest(context, repair, requestOptions);
      const expectedFrozen = await freezeAnthropicRequest(expectedRequest);
      const sentBody = fetchMock.mock.calls[0]![1]!.body;
      expect(sentBody).toBe(expectedFrozen.body);
      const permitRequest = acquireCallPermit.mock.calls[0]?.[0] as AnthropicPermitRequest;
      const verifiedBase = repair === undefined
        ? undefined
        : await freezeAnthropicRequest(buildAnthropicRequest(context, undefined, requestOptions));
      const unpricedInputBound = verifiedBase === undefined
        ? computeAnthropicInputTokenUpperBound(expectedFrozen.body_byte_length)
        : computeAnthropicRepairPermitBounds({
            verified_base_body_byte_length: verifiedBase.body_byte_length,
            max_output_tokens: expectedRequest.max_tokens,
            rates: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          }).input_tokens_upper_bound;
      const rates = priceForBound(
        expectedRequest.model,
        unpricedInputBound,
      );
      const bounds = verifiedBase === undefined
        ? computeAnthropicRequestBounds({
            body_byte_length: expectedFrozen.body_byte_length,
            max_output_tokens: expectedRequest.max_tokens,
            rates,
          })
        : computeAnthropicRepairPermitBounds({
            verified_base_body_byte_length: verifiedBase.body_byte_length,
            max_output_tokens: expectedRequest.max_tokens,
            rates,
          });
      expect(permitRequest).toMatchObject({
        decision_id: context.decision_id,
        template_id: context.prompt_template_version,
        model: expectedRequest.model,
        body_digest: expectedFrozen.body_digest,
        body_byte_length: expectedFrozen.body_byte_length,
        max_tokens: expectedRequest.max_tokens,
        input_tokens_upper_bound: bounds.input_tokens_upper_bound,
        output_tokens_upper_bound: bounds.output_tokens_upper_bound,
        total_tokens_upper_bound: bounds.total_tokens_upper_bound,
        cost_upper_bound_nanos: bounds.cost_upper_bound_nanos,
        cost_upper_bound_usd: bounds.cost_upper_bound_usd,
        rates,
      });
      expect(permitRequest.body_digest).toBe(await sha256(sentBody as string));
      expect(settleCallPermit.mock.calls[0]?.[0]).toMatchObject({
        request_id: "req_provider_1",
        body_digest: permitRequest.body_digest,
        settlement: {
          status: "settled",
          input_tokens: 100,
          output_tokens: 20,
          cache_read_input_tokens: 0,
          cache_write_input_tokens: 0,
          receipt: {
            provider_response_id: "msg_paid_1",
            body_digest: permitRequest.body_digest,
            outcome: "complete",
          },
        },
      });
    },
  );

  it.each([1_023, 1_024])(
    "reserves the fixed repair cap and sends once at a %i-byte real increment",
    async (increment) => {
      const context = await exampleContext();
      const base = await freezeAnthropicRequest(buildAnthropicRequest(context));
      const emptyRepair: RepairInstruction = { kind: "rules", details: [""] };
      const emptyFrozen = await freezeAnthropicRequest(buildAnthropicRequest(context, emptyRepair));
      const fixedIncrement = emptyFrozen.body_byte_length - base.body_byte_length;
      const repair: RepairInstruction = {
        kind: "rules",
        details: ["x".repeat(increment - fixedIncrement)],
      };
      const repaired = await freezeAnthropicRequest(buildAnthropicRequest(context, repair));
      expect(repaired.body_byte_length - base.body_byte_length).toBe(increment);

      const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) =>
        response({ id: `msg_repair_boundary_${increment}`, ...message() }));
      const provider = new AnthropicProvider({
        client: new AnthropicFetchClient({
          apiKey: CANARY_KEY,
          fetch: fetchMock as typeof fetch,
        }),
        timeoutMs: 100,
      });
      const acquireCallPermit = vi.fn(async (request: AnthropicPermitRequest) =>
        grantedPermit(request));
      const settleCallPermit = vi.fn(async (_report: AnthropicSettlementReport) => undefined);

      await expect(provider.request(context, repair, {
        acquireCallPermit,
        permitIdentity: ({ attempt }) => permitIdentity(attempt),
        settleCallPermit,
      })).resolves.toMatchObject({ kind: "success" });

      expect(acquireCallPermit).toHaveBeenCalledOnce();
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(settleCallPermit).toHaveBeenCalledOnce();
      const permit = acquireCallPermit.mock.calls[0]?.[0] as AnthropicPermitRequest;
      expect(permit.input_tokens_upper_bound).toBe(
        base.body_byte_length + ANTHROPIC_REPAIR_BYTE_CAP + ANTHROPIC_FRAMING_TOKEN_ALLOWANCE,
      );
      expect(permit.body_digest).toBe(repaired.body_digest);
      expect(settleCallPermit.mock.calls[0]?.[0]).toMatchObject({
        body_digest: repaired.body_digest,
        settlement: {
          receipt: { body_digest: repaired.body_digest },
        },
      });
    },
  );

  it("stops a 1,025-byte repair before either permit or provider POST", async () => {
    const context = await exampleContext();
    const base = await freezeAnthropicRequest(buildAnthropicRequest(context));
    const emptyRepair: RepairInstruction = { kind: "rules", details: [""] };
    const emptyFrozen = await freezeAnthropicRequest(buildAnthropicRequest(context, emptyRepair));
    const fixedIncrement = emptyFrozen.body_byte_length - base.body_byte_length;
    const repair: RepairInstruction = {
      kind: "rules",
      details: ["x".repeat(1_025 - fixedIncrement)],
    };
    const repaired = await freezeAnthropicRequest(buildAnthropicRequest(context, repair));
    expect(repaired.body_byte_length - base.body_byte_length).toBe(1_025);

    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) =>
      response({ id: "must_not_send", ...message() }));
    const acquireCallPermit = vi.fn(async (request: AnthropicPermitRequest) =>
      grantedPermit(request));
    const provider = new AnthropicProvider({
      client: new AnthropicFetchClient({
        apiKey: CANARY_KEY,
        fetch: fetchMock as typeof fetch,
      }),
      timeoutMs: 100,
    });

    await expect(provider.request(context, repair, {
      acquireCallPermit,
      permitIdentity: ({ attempt }) => permitIdentity(attempt),
      settleCallPermit: async () => undefined,
    })).resolves.toMatchObject({
      kind: "bad_output",
      permitRefusal: { kind: "permit_refusal", reason: "repair_too_large" },
    });
    expect(acquireCallPermit).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses the most expensive reachable tier when the input bound crosses a threshold", async () => {
    const context = await exampleContext();
    const expectedRequest = buildAnthropicRequest(context);
    const frozen = await freezeAnthropicRequest(expectedRequest);
    const inputBound = computeAnthropicInputTokenUpperBound(frozen.body_byte_length);
    const highRates = {
      input: 5,
      output: 7,
      cacheRead: 9,
      cacheWrite: 11,
    };
    const prices = {
      [expectedRequest.model]: {
        tiers: [
          {
            upToInputTokens: inputBound - 1,
            rates: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
          },
          {
            upToInputTokens: inputBound + 1_000,
            rates: highRates,
          },
        ],
      },
    } as const;
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) =>
      response({ id: "msg_tiered_rate", ...message() }));
    const provider = new AnthropicProvider({
      client: new AnthropicFetchClient({
        apiKey: CANARY_KEY,
        fetch: fetchMock as typeof fetch,
      }),
      prices,
      timeoutMs: 100,
    });
    const acquireCallPermit = vi.fn(async (request: AnthropicPermitRequest) =>
      grantedPermit(request));

    await expect(provider.request(context, undefined, {
      acquireCallPermit,
      permitIdentity: ({ attempt }) => permitIdentity(attempt),
      settleCallPermit: async () => undefined,
    })).resolves.toMatchObject({ kind: "success" });

    expect(fetchMock).toHaveBeenCalledOnce();
    const permitRequest = acquireCallPermit.mock.calls[0]?.[0] as AnthropicPermitRequest;
    expect(permitRequest.rates).toEqual(highRates);
    expect(permitRequest.cost_upper_bound_nanos).toBe(Math.ceil(
      inputBound * highRates.cacheWrite * 1_000
        + expectedRequest.max_tokens * highRates.output * 1_000,
    ));
  });

  it("fails closed before permit acquisition when the model has no pinned rate", async () => {
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) =>
      response({ id: "must_not_send", ...message() }));
    const acquireCallPermit = vi.fn(async (request: AnthropicPermitRequest) =>
      grantedPermit(request));
    const provider = new AnthropicProvider({
      client: new AnthropicFetchClient({
        apiKey: CANARY_KEY,
        fetch: fetchMock as typeof fetch,
      }),
      prices: {},
      timeoutMs: 100,
    });

    await expect(provider.request(await exampleContext(), undefined, {
      acquireCallPermit,
      permitIdentity: ({ attempt }) => permitIdentity(attempt),
      settleCallPermit: async () => undefined,
    })).resolves.toMatchObject({
      kind: "bad_output",
      permitRefusal: { kind: "permit_refusal", reason: "pricing_unavailable" },
    });
    expect(acquireCallPermit).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails closed when the input bound exceeds the table's highest range", async () => {
    const context = await exampleContext();
    const frozen = await freezeAnthropicRequest(buildAnthropicRequest(context));
    const inputBound = computeAnthropicInputTokenUpperBound(frozen.body_byte_length);
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) =>
      response({ id: "must_not_send", ...message() }));
    const acquireCallPermit = vi.fn(async (request: AnthropicPermitRequest) =>
      grantedPermit(request));
    const provider = new AnthropicProvider({
      client: new AnthropicFetchClient({
        apiKey: CANARY_KEY,
        fetch: fetchMock as typeof fetch,
      }),
      prices: {
        "claude-haiku-5-5": {
          tiers: [{
            upToInputTokens: inputBound - 1,
            rates: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
          }],
        },
      },
      timeoutMs: 100,
    });

    await expect(provider.request(context, undefined, {
      acquireCallPermit,
      permitIdentity: ({ attempt }) => permitIdentity(attempt),
      settleCallPermit: async () => undefined,
    })).resolves.toMatchObject({
      kind: "bad_output",
      permitRefusal: { kind: "permit_refusal", reason: "pricing_unavailable" },
    });
    expect(acquireCallPermit).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses a separate linked permit for a truncation-doubled resend", async () => {
    const context = await exampleContext();
    let responseIndex = 0;
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) => {
      const index = responseIndex++;
      return response({
        id: `msg_truncation_${index + 1}`,
        ...message(index === 0 ? "max_tokens" : "end_turn", index === 0 ? "{" : undefined),
      });
    });
    const client = new AnthropicFetchClient({
      apiKey: CANARY_KEY,
      fetch: fetchMock as typeof fetch,
    });
    const acquireCallPermit = vi.fn(async (request: AnthropicPermitRequest) =>
      grantedPermit(request));
    const settleCallPermit = vi.fn(async (_report: AnthropicSettlementReport) => undefined);
    const provider = new AnthropicProvider({ client, timeoutMs: 100 });

    await expect(provider.request(context, undefined, {
      acquireCallPermit,
      permitIdentity: ({ attempt }) => permitIdentity(attempt),
      settleCallPermit,
    })).resolves.toMatchObject({ kind: "success" });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(acquireCallPermit).toHaveBeenCalledTimes(2);
    expect(settleCallPermit).toHaveBeenCalledTimes(2);
    const firstPermit = acquireCallPermit.mock.calls[0]?.[0] as AnthropicPermitRequest;
    const retryPermit = acquireCallPermit.mock.calls[1]?.[0] as AnthropicPermitRequest;
    const firstBody = fetchMock.mock.calls[0]![1]!.body as string;
    const retryBody = fetchMock.mock.calls[1]![1]!.body as string;
    const firstRates = priceForBound(
      firstPermit.model,
      firstPermit.input_tokens_upper_bound,
    );
    const retryRates = priceForBound(
      retryPermit.model,
      retryPermit.input_tokens_upper_bound,
    );
    expect(firstPermit).toMatchObject({
      request_variant: "initial",
      retry_of_request_id: null,
      max_tokens: 400,
      transport_order: 1,
      rates: firstRates,
    });
    expect(retryPermit).toMatchObject({
      request_variant: "truncation_retry",
      retry_of_request_id: "req_provider_1",
      max_tokens: 800,
      transport_order: 2,
      rates: retryRates,
    });
    expect(firstPermit.body_digest).toBe(await sha256(firstBody));
    expect(retryPermit.body_digest).toBe(await sha256(retryBody));
    expect(firstPermit.body_digest).not.toBe(retryPermit.body_digest);
    expect(firstPermit.body_byte_length).toBe(new TextEncoder().encode(firstBody).byteLength);
    expect(retryPermit.body_byte_length).toBe(new TextEncoder().encode(retryBody).byteLength);
    expect(retryPermit.input_tokens_upper_bound).toBe(
      retryPermit.body_byte_length + ANTHROPIC_FRAMING_TOKEN_ALLOWANCE,
    );
    expect(retryPermit.output_tokens_upper_bound).toBe(800);
    expect(JSON.parse(retryBody)).toMatchObject({ max_tokens: 800 });
    expect(JSON.parse(retryBody).messages.at(-1).content).toContain("cut off");
    expect(settleCallPermit.mock.calls[0]?.[0]).toMatchObject({
      request_id: "req_provider_1",
      settlement: { status: "settled", receipt: { outcome: "max_tokens" } },
    });
    expect(settleCallPermit.mock.calls[1]?.[0]).toMatchObject({
      request_id: "req_provider_2",
      settlement: { status: "settled", receipt: { outcome: "complete" } },
    });
  });

  it("reuses the parent digest and bounds for a provider retry after truncation", async () => {
    const context = await exampleContext();
    let responseIndex = 0;
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) => {
      const index = responseIndex++;
      if (index === 0) {
        return response({ id: "msg_retry_truncated", ...message("max_tokens", "{") });
      }
      if (index === 1) {
        return response(
          { error: { type: "rate_limit_error", message: "slow down" } },
          429,
          { "request-id": "msg_retry_limited", "retry-after": "0" },
        );
      }
      return response({ id: "msg_retry_complete", ...message() });
    });
    const provider = new AnthropicProvider({
      client: new AnthropicFetchClient({
        apiKey: CANARY_KEY,
        fetch: fetchMock as typeof fetch,
      }),
      timeoutMs: 100,
    });
    const requests: AnthropicPermitRequest[] = [];
    const acquireCallPermit = vi.fn(async (request: AnthropicPermitRequest) => {
      requests.push(request);
      return grantedPermit(request);
    });
    const settleCallPermit = vi.fn(async (_report: AnthropicSettlementReport) => undefined);

    await expect(provider.request(context, undefined, {
      acquireCallPermit,
      permitIdentity: ({ attempt }) => permitIdentity(attempt),
      settleCallPermit,
    })).resolves.toMatchObject({
      kind: "provider_error",
      category: "rate_limited",
      providerRequestId: "msg_retry_limited",
    });
    const truncationParent = requests[1];
    if (truncationParent === undefined) throw new Error("Missing truncation parent permit.");

    await expect(provider.request(context, undefined, {
      requestVariant: "provider_retry",
      retryOfRequestId: truncationParent.request_id,
      requestChain: { truncationAlreadyUsed: true },
      acquireCallPermit,
      permitIdentity: () => ({
        request_id: "req_provider_3",
        cause_id: TEST_CAUSE_ID,
        semantic_attempt: 1,
        transport_order: 3,
      }),
      settleCallPermit,
    })).resolves.toMatchObject({ kind: "success" });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[2]?.[1]?.body).toBe(fetchMock.mock.calls[1]?.[1]?.body);
    const retry = requests[2];
    expect(retry).toMatchObject({
      request_variant: "provider_retry",
      retry_of_request_id: truncationParent.request_id,
      body_digest: truncationParent.body_digest,
      input_tokens_upper_bound: truncationParent.input_tokens_upper_bound,
      total_tokens_upper_bound: truncationParent.total_tokens_upper_bound,
      cost_upper_bound_nanos: truncationParent.cost_upper_bound_nanos,
      max_tokens: 800,
    });
    expect(settleCallPermit).toHaveBeenCalledTimes(3);
  });

  it("keeps a frozen provider-retry parent across retryable permit refusals", async () => {
    const context = await exampleContext();
    let responseIndex = 0;
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) => {
      if (responseIndex++ === 0) {
        return response(
          { error: { type: "rate_limit_error", message: "slow down" } },
          429,
          { "request-id": "msg_retry_parent", "retry-after": "0" },
        );
      }
      return response({ id: "msg_retry_after_permit", ...message() });
    });
    const provider = new AnthropicProvider({
      client: new AnthropicFetchClient({
        apiKey: CANARY_KEY,
        fetch: fetchMock as typeof fetch,
      }),
      timeoutMs: 100,
    });
    const settleCallPermit = vi.fn(async (_report: AnthropicSettlementReport) => undefined);
    const parentPermit = vi.fn(async (request: AnthropicPermitRequest) => grantedPermit(request));

    await expect(provider.request(context, undefined, {
      acquireCallPermit: parentPermit,
      permitIdentity: () => ({
        request_id: "req_retry_parent",
        cause_id: TEST_CAUSE_ID,
        semantic_attempt: 1,
        transport_order: 1,
      }),
      settleCallPermit,
    })).resolves.toMatchObject({ kind: "provider_error", category: "rate_limited" });

    const refusedPermit = vi.fn(async (_request: AnthropicPermitRequest) => false as const);
    await expect(provider.request(context, undefined, {
      requestVariant: "provider_retry",
      retryOfRequestId: "req_retry_parent",
      requestChain: { truncationAlreadyUsed: false },
      acquireCallPermit: refusedPermit,
      permitIdentity: () => ({
        request_id: "req_retry_child",
        cause_id: TEST_CAUSE_ID,
        semantic_attempt: 1,
        transport_order: 2,
      }),
      settleCallPermit,
    })).resolves.toMatchObject({
      kind: "bad_output",
      permitRefusal: { kind: "permit_refusal", reason: "denied" },
    });

    const pendingPermit = vi.fn(async (_request: AnthropicPermitRequest) => {
      throw new Error("429 pending or insufficient_balance");
    });
    await expect(provider.request(context, undefined, {
      requestVariant: "provider_retry",
      retryOfRequestId: "req_retry_parent",
      requestChain: { truncationAlreadyUsed: false },
      acquireCallPermit: pendingPermit,
      permitIdentity: () => ({
        request_id: "req_retry_child",
        cause_id: TEST_CAUSE_ID,
        semantic_attempt: 1,
        transport_order: 2,
      }),
      settleCallPermit,
    })).resolves.toMatchObject({
      kind: "bad_output",
      permitRefusal: { kind: "permit_refusal", reason: "error" },
    });

    const grantedRetry = vi.fn(async (request: AnthropicPermitRequest) => grantedPermit(request));
    await expect(provider.request(context, undefined, {
      requestVariant: "provider_retry",
      retryOfRequestId: "req_retry_parent",
      requestChain: { truncationAlreadyUsed: false },
      acquireCallPermit: grantedRetry,
      permitIdentity: () => ({
        request_id: "req_retry_child",
        cause_id: TEST_CAUSE_ID,
        semantic_attempt: 1,
        transport_order: 2,
      }),
      settleCallPermit,
    })).resolves.toMatchObject({ kind: "success" });

    expect(refusedPermit).toHaveBeenCalledOnce();
    expect(pendingPermit).toHaveBeenCalledOnce();
    expect(grantedRetry).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBe(fetchMock.mock.calls[0]?.[1]?.body);
  });

  it("does not retry truncation after a valid modern provider-retry parent already used it", async () => {
    const context = await exampleContext();
    let responseIndex = 0;
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) => {
      const index = responseIndex++;
      if (index === 0) {
        return response({ id: "msg_truncation_first", ...message("max_tokens", "{") });
      }
      if (index === 1) {
        return response(
          { error: { type: "rate_limit_error", message: "slow down" } },
          429,
          { "request-id": "msg_truncation_parent", "retry-after": "0" },
        );
      }
      return response({ id: "msg_truncation_terminal", ...message("max_tokens", "{") });
    });
    const provider = new AnthropicProvider({
      client: new AnthropicFetchClient({
        apiKey: CANARY_KEY,
        fetch: fetchMock as typeof fetch,
      }),
      timeoutMs: 100,
    });
    const requests: AnthropicPermitRequest[] = [];
    const acquireCallPermit = vi.fn(async (request: AnthropicPermitRequest) => {
      requests.push(request);
      return grantedPermit(request);
    });
    const settleCallPermit = vi.fn(async (_report: AnthropicSettlementReport) => undefined);

    await expect(provider.request(context, undefined, {
      acquireCallPermit,
      permitIdentity: ({ attempt }) => permitIdentity(attempt),
      settleCallPermit,
    })).resolves.toMatchObject({ kind: "provider_error", category: "rate_limited" });
    const truncationParent = requests[1];
    if (truncationParent === undefined) throw new Error("Missing truncation parent permit.");

    await expect(provider.request(context, undefined, {
      requestVariant: "provider_retry",
      retryOfRequestId: truncationParent.request_id,
      requestChain: { truncationAlreadyUsed: true },
      acquireCallPermit,
      permitIdentity: () => ({
        request_id: "req_truncation_terminal",
        cause_id: TEST_CAUSE_ID,
        semantic_attempt: 1,
        transport_order: 3,
      }),
      settleCallPermit,
    })).resolves.toMatchObject({ kind: "bad_output" });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[2]?.[1]?.body).toBe(fetchMock.mock.calls[1]?.[1]?.body);
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toMatchObject({ max_tokens: 800 });
    expect(acquireCallPermit).toHaveBeenCalledTimes(3);
  });

  interface RefusalCase {
    readonly label: string;
    readonly reason: "denied" | "authorization_mismatch" | "insufficient_bound" | "error";
    readonly respond: (
      request: AnthropicPermitRequest,
    ) => BudgetPermitResponse | false | Promise<BudgetPermitResponse | false>;
  }
  const refusalCases: readonly RefusalCase[] = [
    {
      label: "callback returns false",
      reason: "denied",
      respond: () => false,
    },
    {
      label: "authorization has a different body digest",
      reason: "authorization_mismatch",
      respond: (request) => grantedPermit(request, {
        bodyDigest: `sha256:${"d".repeat(64)}`,
      }),
    },
    {
      label: "authorization belongs to another request id",
      reason: "authorization_mismatch",
      respond: (request) => grantedPermit(request, {
        requestId: "req_other_99",
      }),
    },
    {
      label: "authorization belongs to another cause",
      reason: "authorization_mismatch",
      respond: (request) => grantedPermit(request, {
        causeId: "sha256:" + "d".repeat(64),
      }),
    },
    {
      label: "response schema version differs",
      reason: "authorization_mismatch",
      respond: (request) => ({
        ...grantedPermit(request),
        schema_version: "cog.v0",
      }) as unknown as BudgetPermitResponse,
    },
    {
      label: "reserved call count differs",
      reason: "authorization_mismatch",
      respond: (request) => ({
        ...grantedPermit(request),
        reserved_calls: 2,
      }) as unknown as BudgetPermitResponse,
    },
    {
      label: "authorization input bound is above the exact request bound",
      reason: "authorization_mismatch",
      respond: (request) => grantedPermit(request, {
        inputTokensUpperBound: request.input_tokens_upper_bound + 1,
      }),
    },
    {
      label: "authorization input bound is below the necessary bound",
      reason: "insufficient_bound",
      respond: (request) => grantedPermit(request, {
        inputTokensUpperBound: request.input_tokens_upper_bound - 1,
      }),
    },
    {
      label: "reserved cost is below the necessary bound",
      reason: "insufficient_bound",
      respond: (request) => grantedPermit(request, {
        reservedUsd: request.cost_upper_bound_usd - 0.000000001,
      }),
    },
    {
      label: "callback throws",
      reason: "error",
      respond: () => {
        throw new Error("permit service unavailable");
      },
    },
  ];

  it.each(refusalCases)("makes zero POSTs when $label", async ({ reason, respond }) => {
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) =>
      response({ id: "must_not_send", ...message() }));
    const client = new AnthropicFetchClient({
      apiKey: CANARY_KEY,
      fetch: fetchMock as typeof fetch,
    });
    const acquireCallPermit = vi.fn(async (request: AnthropicPermitRequest) =>
      await respond(request));
    const provider = new AnthropicProvider({ client, timeoutMs: 100 });

    await expect(provider.request(await exampleContext(), undefined, {
      acquireCallPermit,
      permitIdentity: ({ attempt }) => permitIdentity(attempt),
      settleCallPermit: async () => undefined,
    })).resolves.toMatchObject({
      kind: "bad_output",
      permitRefusal: { kind: "permit_refusal", reason },
    });
    expect(acquireCallPermit).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects modern permit options that omit the mandatory settlement sink", async () => {
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) =>
      response({ id: "must_not_send", ...message() }));
    const acquireCallPermit = vi.fn(async (request: AnthropicPermitRequest) =>
      grantedPermit(request));
    const provider = new AnthropicProvider({
      client: new AnthropicFetchClient({
        apiKey: CANARY_KEY,
        fetch: fetchMock as typeof fetch,
      }),
      timeoutMs: 100,
    });
    const invalidOptions = {
      acquireCallPermit,
      permitIdentity: ({ attempt }: { readonly attempt: number }) => permitIdentity(attempt),
    } as unknown as RequestOptions;

    await expect(provider.request(
      await exampleContext(),
      undefined,
      invalidOptions,
    )).rejects.toMatchObject({
      name: "ProviderConfigurationError",
      code: "PROVIDER_CONFIGURATION_ERROR",
    });
    expect(acquireCallPermit).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails closed when a modern permit identity is incomplete at runtime", async () => {
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) =>
      response({ id: "must_not_send", ...message() }));
    const acquireCallPermit = vi.fn(async (request: AnthropicPermitRequest) =>
      grantedPermit(request));
    const provider = new AnthropicProvider({
      client: new AnthropicFetchClient({
        apiKey: CANARY_KEY,
        fetch: fetchMock as typeof fetch,
      }),
      timeoutMs: 100,
    });
    const invalidOptions = {
      acquireCallPermit,
      permitIdentity: () => ({ request_id: "req_provider_1" }),
      settleCallPermit: async () => undefined,
    } as unknown as RequestOptions;

    await expect(provider.request(
      await exampleContext(),
      undefined,
      invalidOptions,
    )).resolves.toMatchObject({
      kind: "bad_output",
      permitRefusal: { kind: "permit_refusal", reason: "invalid_identity" },
    });
    expect(acquireCallPermit).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("exposes the identical report when the settlement sink permanently fails", async () => {
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) =>
      response({ id: "msg_pending_settlement", ...message() }));
    const provider = new AnthropicProvider({
      client: new AnthropicFetchClient({
        apiKey: CANARY_KEY,
        fetch: fetchMock as typeof fetch,
      }),
      timeoutMs: 100,
    });
    const acquireCallPermit = vi.fn(async (request: AnthropicPermitRequest) =>
      grantedPermit(request));
    const settleCallPermit = vi.fn(async (_report: AnthropicSettlementReport) => false);

    const result = await provider.request(await exampleContext(), undefined, {
      acquireCallPermit,
      permitIdentity: ({ attempt }) => permitIdentity(attempt),
      settleCallPermit,
    });

    expect(result).toMatchObject({
      kind: "success",
      pending_settlement: {
        request_id: "req_provider_1",
        settlement: { status: "settled" },
      },
    });
    expect(settleCallPermit).toHaveBeenCalledTimes(2);
    expect(settleCallPermit.mock.calls[1]?.[0]).toBe(settleCallPermit.mock.calls[0]?.[0]);
    expect(result.pending_settlement).toBe(settleCallPermit.mock.calls[0]?.[0]);
    expect(result.pending_settlements).toEqual([result.pending_settlement]);
  });

  it("settles once before a throwing usage observer and preserves the success result", async () => {
    const order: string[] = [];
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) =>
      response({ id: "msg_observer_throw", ...message() }));
    const provider = new AnthropicProvider({
      client: new AnthropicFetchClient({
        apiKey: CANARY_KEY,
        fetch: fetchMock as typeof fetch,
      }),
      timeoutMs: 100,
    });
    const acquireCallPermit = vi.fn(async (request: AnthropicPermitRequest) =>
      grantedPermit(request));
    const settleCallPermit = vi.fn(async (_report: AnthropicSettlementReport) => {
      order.push("settlement");
    });
    const onUsage = vi.fn(() => {
      order.push("usage");
      throw new Error("observer failed");
    });

    await expect(provider.request(await exampleContext(), undefined, {
      acquireCallPermit,
      permitIdentity: ({ attempt }) => permitIdentity(attempt),
      settleCallPermit,
      onUsage,
    })).resolves.toMatchObject({ kind: "success" });

    expect(order).toEqual(["settlement", "usage"]);
    expect(settleCallPermit).toHaveBeenCalledOnce();
    expect(onUsage).toHaveBeenCalledOnce();
  });

  it("reports usage_unknown instead of zero when provider usage is missing", async () => {
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) => response({
      id: "msg_usage_unknown",
      stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify(validOutput) }],
    }));
    const client = new AnthropicFetchClient({
      apiKey: CANARY_KEY,
      fetch: fetchMock as typeof fetch,
    });
    const acquireCallPermit = vi.fn(async (request: AnthropicPermitRequest) =>
      grantedPermit(request));
    const settleCallPermit = vi.fn(async (_report: AnthropicSettlementReport) => undefined);
    const onUsage = vi.fn();
    const provider = new AnthropicProvider({ client, timeoutMs: 100 });

    await expect(provider.request(await exampleContext(), undefined, {
      acquireCallPermit,
      permitIdentity: ({ attempt }) => permitIdentity(attempt),
      settleCallPermit,
      onUsage,
    })).resolves.toMatchObject({ kind: "success", output: validOutput });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(settleCallPermit).toHaveBeenCalledOnce();
    expect(onUsage).not.toHaveBeenCalled();
    const report = settleCallPermit.mock.calls[0]?.[0];
    expect(report).toMatchObject({
      settlement: {
        status: "usage_unknown",
        receipt: {
          provider_response_id: "msg_usage_unknown",
          outcome: "complete",
        },
      },
    });
    expect(report?.settlement).not.toHaveProperty("input_tokens");
    expect(report?.settlement).not.toHaveProperty("output_tokens");
    expect(report?.settlement).not.toHaveProperty("cache_read_input_tokens");
    expect(report?.settlement).not.toHaveProperty("cache_write_input_tokens");
  });

  it("keeps refusal classification when usage is missing", async () => {
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) => response({
      id: "msg_refusal_usage_unknown",
      stop_reason: "refusal",
      content: [],
    }));
    const provider = new AnthropicProvider({
      client: new AnthropicFetchClient({
        apiKey: CANARY_KEY,
        fetch: fetchMock as typeof fetch,
      }),
      timeoutMs: 100,
    });
    const acquireCallPermit = vi.fn(async (request: AnthropicPermitRequest) =>
      grantedPermit(request));
    const settleCallPermit = vi.fn(async (_report: AnthropicSettlementReport) => undefined);
    const onUsage = vi.fn();

    await expect(provider.request(await exampleContext(), undefined, {
      acquireCallPermit,
      permitIdentity: ({ attempt }) => permitIdentity(attempt),
      settleCallPermit,
      onUsage,
    })).resolves.toMatchObject({ kind: "refusal" });

    expect(onUsage).not.toHaveBeenCalled();
    expect(settleCallPermit).toHaveBeenCalledOnce();
    expect(settleCallPermit.mock.calls[0]?.[0]).toMatchObject({
      settlement: {
        status: "usage_unknown",
        receipt: { outcome: "refused" },
      },
    });
  });

  it("keeps truncation handling when usage is missing", async () => {
    let responseIndex = 0;
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) => {
      const first = responseIndex++ === 0;
      return response({
        id: first ? "msg_truncated_usage_unknown" : "msg_complete_usage_unknown",
        stop_reason: first ? "max_tokens" : "end_turn",
        content: [{
          type: "text",
          text: first ? "{" : JSON.stringify(validOutput),
        }],
      });
    });
    const provider = new AnthropicProvider({
      client: new AnthropicFetchClient({
        apiKey: CANARY_KEY,
        fetch: fetchMock as typeof fetch,
      }),
      timeoutMs: 100,
    });
    const acquireCallPermit = vi.fn(async (request: AnthropicPermitRequest) =>
      grantedPermit(request));
    const settleCallPermit = vi.fn(async (_report: AnthropicSettlementReport) => undefined);
    const onUsage = vi.fn();

    await expect(provider.request(await exampleContext(), undefined, {
      acquireCallPermit,
      permitIdentity: ({ attempt }) => permitIdentity(attempt),
      settleCallPermit,
      onUsage,
    })).resolves.toMatchObject({ kind: "success", output: validOutput });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onUsage).not.toHaveBeenCalled();
    expect(settleCallPermit).toHaveBeenCalledTimes(2);
    expect(settleCallPermit.mock.calls[0]?.[0]).toMatchObject({
      settlement: {
        status: "usage_unknown",
        receipt: { outcome: "max_tokens" },
      },
    });
    expect(settleCallPermit.mock.calls[1]?.[0]).toMatchObject({
      settlement: {
        status: "usage_unknown",
        receipt: { outcome: "complete" },
      },
    });
  });

  it("retries a failed settlement with the identical frozen report", async () => {
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) =>
      response({ id: "msg_settle_retry", ...message() }));
    const client = new AnthropicFetchClient({
      apiKey: CANARY_KEY,
      fetch: fetchMock as typeof fetch,
    });
    const acquireCallPermit = vi.fn(async (request: AnthropicPermitRequest) =>
      grantedPermit(request));
    const settleCallPermit = vi.fn(async (_report: AnthropicSettlementReport) => undefined)
      .mockRejectedValueOnce(new Error("temporary settlement failure"))
      .mockResolvedValueOnce(undefined);
    const provider = new AnthropicProvider({ client, timeoutMs: 100 });

    await expect(provider.request(await exampleContext(), undefined, {
      acquireCallPermit,
      permitIdentity: ({ attempt }) => permitIdentity(attempt),
      settleCallPermit,
    })).resolves.toMatchObject({ kind: "success" });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(settleCallPermit).toHaveBeenCalledTimes(2);
    expect(settleCallPermit.mock.calls[1]?.[0]).toBe(settleCallPermit.mock.calls[0]?.[0]);
  });

  it.each([
    {
      label: "legacy request starting as truncation_retry",
      modern: false,
      requestVariant: "truncation_retry" as const,
      requestChain: { truncationAlreadyUsed: false },
    },
    {
      label: "modern request starting as truncation_retry",
      modern: true,
      requestVariant: "truncation_retry" as const,
      requestChain: { truncationAlreadyUsed: false },
    },
    {
      label: "legacy provider_retry descended from truncation",
      modern: false,
      requestVariant: "provider_retry" as const,
      requestChain: { truncationAlreadyUsed: true },
    },
    {
      label: "modern provider_retry descended from truncation",
      modern: true,
      requestVariant: "provider_retry" as const,
      requestChain: { truncationAlreadyUsed: true },
    },
  ])("does not double max_tokens again for $label", async ({
    modern,
    requestVariant,
    requestChain,
  }) => {
    const fake = fakeClient([message("max_tokens", "{")]);
    const provider = new AnthropicProvider({ client: fake.client, timeoutMs: 100 });
    const legacyPermit = vi.fn(async () => true);
    const modernPermit = vi.fn(async (request: AnthropicPermitRequest) =>
      grantedPermit(request));
    const options: RequestOptions = modern
      ? {
        acquireCallPermit: modernPermit,
        permitIdentity: ({ attempt }) => permitIdentity(attempt),
        settleCallPermit: async () => undefined,
        requestVariant,
        retryOfRequestId: "req_parent_1",
        requestChain,
      }
      : {
        acquireCallPermit: legacyPermit,
        requestVariant,
        retryOfRequestId: "req_parent_1",
        requestChain,
      };

    const result = await provider.request(
      await exampleContext(),
      undefined,
      options,
    );

    if (modern && requestVariant === "provider_retry") {
      expect(result).toMatchObject({
        kind: "bad_output",
        permitRefusal: { kind: "permit_refusal", reason: "invalid_identity" },
      });
      expect(fake.create).not.toHaveBeenCalled();
      expect(modernPermit).not.toHaveBeenCalled();
      return;
    }

    expect(result).toMatchObject({ kind: "bad_output" });
    expect(fake.create).toHaveBeenCalledOnce();
    expect(modern ? modernPermit : legacyPermit).toHaveBeenCalledOnce();
    expect(fake.create.mock.calls[0]?.[0]).toMatchObject({ max_tokens: 400 });
  });
});

describe("usage and fixtures", () => {
  it("calculates cost, cache hit rate, and warns after three misses for one actor", () => {
    const warning = vi.fn();
    const meter = new UsageMeter({ onWarning: warning });
    const usage: UsageEntry = {
      model: "claude-haiku-5-5",
      importance: "routine",
      actorId: "chr_one",
      latencyMs: 10,
      inputTokens: 100,
      cacheCreationInputTokens: 20,
      cacheReadInputTokens: 80,
      outputTokens: 10,
      estimatedUsd: estimateCost("claude-haiku-5-5", {
        inputTokens: 100,
        cacheCreationInputTokens: 20,
        cacheReadInputTokens: 80,
        outputTokens: 10,
      }),
    };
    meter.add(usage);
    expect(meter.totals.cacheHitRate).toBeCloseTo(0.4);
    expect(meter.totals.estimatedUsd).toBeCloseTo(0.0000183);
    const miss = { ...usage, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 };
    meter.add(miss);
    meter.add(miss);
    meter.add(miss);
    expect(warning).toHaveBeenCalledOnce();
    expect(warning).toHaveBeenCalledWith("cache_miss", expect.stringContaining("chr_one"));
  });

  it("records a successful output and replays it without another client call", async () => {
    const context = await exampleContext();
    const fake = fakeClient([message()]);
    const live = new AnthropicProvider({ client: fake.client, timeoutMs: 100 });
    const store = new MemoryFixtureStore();
    const recorder = new RecordingProvider(live, store);
    expect(recorder.rateLimits).toEqual(live.rateLimits);
    const first = await recorder.request(context);
    expect(first).toMatchObject({ kind: "success", output: validOutput });
    expect(fake.create).toHaveBeenCalledOnce();

    const replay = new ReplayProvider(store, { onMiss: "error" });
    expect("rateLimits" in replay).toBe(false);
    const second = await replay.request(context);
    expect(second).toMatchObject({ kind: "success", output: validOutput });
    expect(fake.create).toHaveBeenCalledOnce();
  });
});

describe("fetch client errors", () => {
  function jsonResponse(
    status: number,
    body: unknown,
    headers: Record<string, string> = {},
  ): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });
  }

  async function resultFor(
    status: number,
    body: unknown = { error: { type: "api_error", message: "request failed" } },
    headers: Record<string, string> = {},
  ) {
    const fetchMock = vi.fn(async () => jsonResponse(status, body, headers));
    const client = new AnthropicFetchClient({
      apiKey: CANARY_KEY,
      fetch: fetchMock as typeof fetch,
    });
    const provider = new AnthropicProvider({ client, timeoutMs: 100 });
    return { result: await provider.request(await exampleContext()), fetchMock };
  }

  it("calls the default fetch with the global object as this (browsers throw Illegal invocation otherwise)", async () => {
    const original = globalThis.fetch;
    const receivers: unknown[] = [];
    globalThis.fetch = function (this: unknown) {
      receivers.push(this);
      return Promise.resolve(jsonResponse(200, message()));
    } as typeof fetch;
    try {
      const client = new AnthropicFetchClient({ apiKey: CANARY_KEY });
      await client.messages.create({ model: "claude-haiku-5-5" });
    } finally {
      globalThis.fetch = original;
    }
    expect(receivers).toEqual([globalThis]);
  });

  it("sends the key only in the Anthropic header with the required browser headers", async () => {
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) =>
      jsonResponse(200, message()));
    const client = new AnthropicFetchClient({
      apiKey: CANARY_KEY,
      fetch: fetchMock as typeof fetch,
    });
    await client.messages.create({ model: "claude-haiku-5-5" });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(init).toMatchObject({
      method: "POST",
      headers: {
        "x-api-key": CANARY_KEY,
        "anthropic-version": ANTHROPIC_VERSION,
        "anthropic-dangerous-direct-browser-access": "true",
      },
    });
    expect((init as RequestInit).body).not.toContain(CANARY_KEY);
  });

  it.each([401, 403])("classifies HTTP %i as auth", async (status) => {
    const { result } = await resultFor(status, {
      error: { type: "authentication_error", message: `bad key ${CANARY_KEY}` },
    }, { "request-id": "req_auth" });
    expect(result).toMatchObject({
      kind: "provider_error",
      category: "auth",
      status,
      retryAfterMs: null,
      providerRequestId: "req_auth",
    });
    expect(JSON.stringify(result)).not.toContain(CANARY_KEY);
  });

  it.each([
    [402, { error: { type: "billing_error", message: "payment required" } }],
    [400, { error: { type: "invalid_request_error", message: "spending limit reached" } }],
    [429, { error: { type: "rate_limit_error", message: "monthly spend limit reached" } }],
  ])("classifies HTTP %i spend exhaustion as quota", async (status, body) => {
    const { result } = await resultFor(status, body);
    expect(result).toMatchObject({ kind: "provider_error", category: "quota", status });
  });

  it("classifies 429 as rate limited and parses retry-after", async () => {
    const withHeader = await resultFor(429, undefined, { "retry-after": "2.5" });
    expect(withHeader.result).toMatchObject({
      kind: "provider_error",
      category: "rate_limited",
      status: 429,
      retryAfterMs: 2500,
    });
    const withoutHeader = await resultFor(429);
    expect(withoutHeader.result).toMatchObject({
      kind: "provider_error",
      category: "rate_limited",
      retryAfterMs: null,
    });
  });

  it.each([500, 529])("classifies HTTP %i as overloaded", async (status) => {
    const { result } = await resultFor(status);
    expect(result).toMatchObject({ kind: "provider_error", category: "overloaded", status });
  });

  it("rebuilds thrown fetch errors as a key-free network error", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error(`network failed while using ${CANARY_KEY}`);
    });
    const client = new AnthropicFetchClient({
      apiKey: CANARY_KEY,
      fetch: fetchMock as typeof fetch,
    });
    let clientFailure: unknown;
    try {
      await client.messages.create({ model: "claude-haiku-5-5" });
    } catch (error) {
      clientFailure = error;
    }
    expect(clientFailure).toEqual({
      category: "network",
      status: 0,
      retryAfterMs: null,
      providerRequestId: null,
    });
    expect(Object.keys(clientFailure as object).sort()).toEqual([
      "category", "providerRequestId", "retryAfterMs", "status",
    ]);
    expect(JSON.stringify(clientFailure)).not.toContain(CANARY_KEY);

    const provider = new AnthropicProvider({ client, timeoutMs: 100 });
    const result = await provider.request(await exampleContext());
    expect(result).toMatchObject({ kind: "provider_error", category: "network", status: 0 });
    expect(JSON.stringify(result)).not.toContain(CANARY_KEY);
  });

  it("keeps unrelated HTTP 400 responses in the bad-output path", async () => {
    const { result } = await resultFor(400, {
      error: { type: "invalid_request_error", message: "schema is invalid" },
    });
    expect(result).toMatchObject({ kind: "bad_output" });
  });

  it.each([
    ["missing input_tokens", { output_tokens: 20 }],
    ["missing output_tokens", { input_tokens: 100 }],
    ["string input_tokens", { input_tokens: "100", output_tokens: 20 }],
    ["negative input_tokens", { input_tokens: -1, output_tokens: 20 }],
    ["fractional output_tokens", { input_tokens: 100, output_tokens: 1.5 }],
    ["null cache creation", {
      input_tokens: 100,
      output_tokens: 20,
      cache_creation_input_tokens: null,
    }],
    ["negative cache read", {
      input_tokens: 100,
      output_tokens: 20,
      cache_read_input_tokens: -1,
    }],
    ["fractional cache read", {
      input_tokens: 100,
      output_tokens: 20,
      cache_read_input_tokens: 0.5,
    }],
  ])("treats malformed usage as bad output: %s", async (_label, usage) => {
    const { result } = await resultFor(200, {
      stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify(validOutput) }],
      usage,
    });
    expect(result).toMatchObject({ kind: "bad_output" });
  });

  it.each([
    ["NaN input_tokens", { input_tokens: Number.NaN, output_tokens: 20 }],
    ["infinite output_tokens", { input_tokens: 100, output_tokens: Number.POSITIVE_INFINITY }],
    ["infinite cache usage", {
      input_tokens: 100,
      output_tokens: 20,
      cache_creation_input_tokens: Number.POSITIVE_INFINITY,
    }],
  ])("rejects non-finite usage before metering: %s", async (_label, usage) => {
    const response = new Response(null, { status: 200 });
    vi.spyOn(response, "json").mockResolvedValue({
      stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify(validOutput) }],
      usage,
    });
    const fetchMock = vi.fn(async () => response);
    const client = new AnthropicFetchClient({
      apiKey: CANARY_KEY,
      fetch: fetchMock as typeof fetch,
    });
    const provider = new AnthropicProvider({ client, timeoutMs: 100 });
    await expect(provider.request(await exampleContext())).resolves.toMatchObject({
      kind: "bad_output",
    });
  });

  it("defaults absent cache usage fields to zero", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {
      stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify(validOutput) }],
      usage: { input_tokens: 100, output_tokens: 20 },
    }));
    const client = new AnthropicFetchClient({
      apiKey: CANARY_KEY,
      fetch: fetchMock as typeof fetch,
    });
    await expect(client.messages.create({ model: "claude-haiku-5-5" })).resolves.toMatchObject({
      usage: {
        input_tokens: 100,
        output_tokens: 20,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
    });
  });

  it("uses 8 seconds for routine decisions and 20 seconds for key decisions", async () => {
    expect(DEFAULT_ROUTINE_TIMEOUT_MS).toBe(8000);
    expect(DEFAULT_KEY_TIMEOUT_MS).toBe(20_000);
    const context = await exampleContext();
    const fake = fakeClient([message(), message()]);
    const timer = vi.spyOn(globalThis, "setTimeout");
    try {
      const provider = new AnthropicProvider({ client: fake.client });
      await provider.request(context);
      await provider.request(context, undefined, { importance: "key" });
      const delays = timer.mock.calls.map((call) => call[1]);
      expect(delays).toContain(DEFAULT_ROUTINE_TIMEOUT_MS);
      expect(delays).toContain(DEFAULT_KEY_TIMEOUT_MS);
    } finally {
      timer.mockRestore();
    }
  });

  it("parses retry-after HTTP dates without producing negative delays", () => {
    const now = Date.parse("2026-12-05T00:00:00Z");
    expect(parseRetryAfter("Fri, 05 Dec 2026 00:00:03 GMT", now)).toBe(3000);
    expect(parseRetryAfter("Fri, 04 Dec 2026 23:59:59 GMT", now)).toBe(0);
    expect(parseRetryAfter("not-a-delay", now)).toBeNull();
  });
});

describe("eval-batch dry run", () => {
  it("loads the default SDK client without making a request", async () => {
    const moduleUrl = pathToFileURL(resolve(process.cwd(), "tools/eval-batch/src/cli.ts")).href;
    const { loadDefaultBatchClient } = await import(moduleUrl) as {
      loadDefaultBatchClient(): Promise<unknown>;
    };
    const previousApiKey = process.env["ANTHROPIC_API_KEY"];
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    process.env["ANTHROPIC_API_KEY"] = CANARY_KEY;
    try {
      await expect(loadDefaultBatchClient()).resolves.toMatchObject({
        messages: { batches: expect.any(Object) },
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      if (previousApiKey === undefined) delete process.env["ANTHROPIC_API_KEY"];
      else process.env["ANTHROPIC_API_KEY"] = previousApiKey;
    }
  });

  it("counts each example context across models and repetitions without an API call", async () => {
    const moduleUrl = pathToFileURL(resolve(
      process.cwd(),
      "tools/eval-batch/src/index.ts",
    )).href;
    const evaluation = await import(moduleUrl) as {
      runEvalBatch(
        argv: readonly string[],
        dependencies: { readonly log: (line: string) => void },
      ): Promise<{ readonly requestCount: number; readonly submitted: boolean }>;
    };
    const log = vi.fn();
    const result = await evaluation.runEvalBatch([
      "docs/contracts/examples",
      "--models",
      "claude-haiku-5-5,claude-sonnet-5-5",
      "--repeat",
      "3",
    ], { log });
    expect(result).toEqual(expect.objectContaining({ requestCount: 6, submitted: false }));
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Dry run: 6 requests"));
  });

  it("builds batch custom_ids that the Batches API accepts and that never collide", async () => {
    const moduleUrl = pathToFileURL(resolve(process.cwd(), "tools/eval-batch/src/cli.ts")).href;
    const { batchCustomId } = await import(moduleUrl) as {
      batchCustomId(source: string, model: string, repetition: number): string;
    };
    const valid = /^[a-zA-Z0-9_-]{1,64}$/;
    expect(batchCustomId("01-decision-context", "claude-haiku-5-5", 1))
      .toBe("01-decision-context-claude-haiku-5-5-1");
    const ids = [
      batchCustomId("a b", "claude-haiku-5-5", 1),
      batchCustomId("a_b", "claude-haiku-5-5", 1),
      batchCustomId("情境.v2", "claude-haiku-5-5", 1),
      batchCustomId("x".repeat(100), "claude-sonnet-5-5", 1),
      batchCustomId("x".repeat(100), "claude-sonnet-5-5", 2),
    ];
    for (const id of ids) expect(id).toMatch(valid);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("rate limit setting (spec 10.3)", () => {
  it("defaults to a 12-per-minute bucket with burst 2 and clamps the player's value to 6..12", () => {
    const provider = new AnthropicProvider({ client: { messages: { create: async () => { throw new Error("unused"); } } } });
    expect(provider.rateLimits).toEqual({ maxConcurrent: 2, maxCallsPerMinute: 12, minIntervalMs: 500, burst: 2 });
    provider.setCallsPerMinute(3);
    expect(provider.callsPerMinute).toBe(6);
    provider.setCallsPerMinute(30);
    expect(provider.callsPerMinute).toBe(12);
    provider.setCallsPerMinute(8.6);
    expect(provider.rateLimits.maxCallsPerMinute).toBe(9);
    provider.setCallsPerMinute(Number.NaN);
    expect(provider.callsPerMinute).toBe(12);
  });
});
