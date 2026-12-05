import type { DecisionContext } from "@cog/contracts";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";

import {
  ANTHROPIC_VERSION,
  AnthropicFetchClient,
  AnthropicProvider,
  DEFAULT_KEY_TIMEOUT_MS,
  DEFAULT_ROUTINE_TIMEOUT_MS,
  MemoryFixtureStore,
  RecordingProvider,
  ReplayProvider,
  UsageMeter,
  buildAnthropicRequest,
  estimateCost,
  parseRetryAfter,
  type AnthropicMessageLike,
  type AnthropicMessagesClient,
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
