import type { DecisionContext } from "@cog/contracts";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";

import {
  AnthropicProvider,
  MemoryFixtureStore,
  RecordingProvider,
  ReplayProvider,
  UsageMeter,
  buildAnthropicRequest,
  estimateCost,
  type AnthropicMessageLike,
  type AnthropicMessagesClient,
  type UsageEntry,
} from "../src/index.ts";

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
    await expect(provider.request(context)).resolves.toMatchObject({ kind: "success" });
    expect(fake.create).toHaveBeenCalledTimes(2);
    expect(fake.create.mock.calls[0]?.[0]).toMatchObject({ max_tokens: 400 });
    expect(fake.create.mock.calls[1]?.[0]).toMatchObject({ max_tokens: 800 });
    const firstCall = fake.create.mock.calls[0]?.[0] as typeof routine;
    const retryCall = fake.create.mock.calls[1]?.[0] as typeof routine;
    expect(retryCall.system).toEqual(firstCall.system);
    expect(retryCall.messages.slice(0, firstCall.messages.length)).toEqual(firstCall.messages);
    expect(retryCall.messages).toHaveLength(firstCall.messages.length + 1);
    expect(retryCall.messages.at(-1)?.content).toContain("cut off");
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
    const timeout = new AnthropicProvider({
      client: fakeClient([never]).client,
      timeoutMs: 5,
    });
    await expect(timeout.request(context)).resolves.toMatchObject({ kind: "timeout" });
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
    const first = await recorder.request(context);
    expect(first).toMatchObject({ kind: "success", output: validOutput });
    expect(fake.create).toHaveBeenCalledOnce();

    const replay = new ReplayProvider(store, { onMiss: "error" });
    const second = await replay.request(context);
    expect(second).toMatchObject({ kind: "success", output: validOutput });
    expect(fake.create).toHaveBeenCalledOnce();
  });
});

describe("eval-batch dry run", () => {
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
