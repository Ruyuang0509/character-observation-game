import Anthropic from "@anthropic-ai/sdk";
import type { DecisionContext } from "@cog/contracts";

import {
  buildAnthropicRequest,
  determineImportance,
  stableStringify,
  type BuildRequestConfig,
  type BuiltAnthropicRequest,
} from "./request.ts";
import type {
  AnthropicMessageLike,
  AnthropicMessagesClient,
  DetailedProviderResult,
  PriceTable,
  ProviderResult,
  RepairInstruction,
  RequestOptions,
  TokenUsage,
  UsageEntry,
} from "./types.ts";
import { DEFAULT_PRICES, estimateCost } from "./usage.ts";

export interface AnthropicProviderOptions extends BuildRequestConfig {
  readonly apiKey?: string;
  readonly client?: AnthropicMessagesClient;
  readonly timeoutMs?: number;
  readonly prices?: PriceTable;
  readonly onUsage?: (entry: UsageEntry) => void;
}

const TIMED_OUT = Symbol("timed-out");
export const TRUNCATION_REPAIR =
  "The previous output was cut off at the token limit and could not be parsed. Return only one complete JSON object matching the response format, keeping every text field short.";

export class AnthropicProvider {
  readonly id = "anthropic";
  readonly #client: AnthropicMessagesClient;
  readonly #config: Required<Omit<BuildRequestConfig, "keyReasons">> & {
    readonly keyReasons: ReadonlySet<string>;
  };
  readonly #timeoutMs: number;
  readonly #prices: PriceTable;
  readonly #onUsage: ((entry: UsageEntry) => void) | undefined;

  constructor(options: AnthropicProviderOptions) {
    if (options.client === undefined && options.apiKey === undefined) {
      throw new TypeError("apiKey is required when no client is injected");
    }
    this.#client = options.client ?? new Anthropic({
      apiKey: options.apiKey,
      dangerouslyAllowBrowser: true,
      maxRetries: 0,
    }) as unknown as AnthropicMessagesClient;
    this.#config = {
      routineModel: options.routineModel ?? "claude-haiku-5-5",
      keyModel: options.keyModel ?? "claude-haiku-5-5",
      routineMaxTokens: options.routineMaxTokens ?? 400,
      keyMaxTokens: options.keyMaxTokens ?? 1500,
      keyReasons: options.keyReasons instanceof Set
        ? options.keyReasons
        : new Set(options.keyReasons ?? ["thread_beat"]),
    };
    this.#timeoutMs = options.timeoutMs ?? 8000;
    this.#prices = options.prices ?? DEFAULT_PRICES;
    this.#onUsage = options.onUsage;
  }

  async request(
    context: DecisionContext,
    repair?: RepairInstruction,
    options?: RequestOptions,
  ): Promise<ProviderResult> {
    return (await this.requestDetailed(context, repair, options)).result;
  }

  async requestDetailed(
    context: DecisionContext,
    repair?: RepairInstruction,
    options?: RequestOptions,
  ): Promise<DetailedProviderResult> {
    const request = buildAnthropicRequest(context, repair, options, this.#config);
    const fixtureKey = await requestFixtureKey(request);
    const importance = determineImportance(context, options, this.#config.keyReasons);
    const startedAt = performance.now();
    const usageEntries: UsageEntry[] = [];
    let currentRequest = request;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const call = await this.#callOnce(currentRequest);
      if (call.kind === "timeout") {
        return {
          result: { kind: "timeout", latencyMs: performance.now() - startedAt },
          usage: usageEntries,
          fixtureKey,
        };
      }
      if (call.kind === "error") {
        return {
          result: { kind: "bad_output", latencyMs: performance.now() - startedAt },
          usage: usageEntries,
          fixtureKey,
        };
      }

      const entry = toUsageEntry(
        call.message,
        currentRequest.model,
        importance,
        call.latencyMs,
        context.actor_id,
        this.#prices,
      );
      usageEntries.push(entry);
      this.#onUsage?.(entry);

      if (call.message.stop_reason === "refusal") {
        return {
          result: { kind: "refusal", latencyMs: performance.now() - startedAt },
          usage: usageEntries,
          fixtureKey,
        };
      }
      if (call.message.stop_reason === "max_tokens" && attempt === 0) {
        // Spec section 9: truncation is a format repair with a doubled limit. Append only,
        // so the cached system blocks and earlier messages stay byte-identical.
        currentRequest = {
          ...currentRequest,
          max_tokens: currentRequest.max_tokens * 2,
          messages: [...currentRequest.messages, { role: "user", content: TRUNCATION_REPAIR }],
        };
        continue;
      }

      const output = parseMessageOutput(call.message);
      const latencyMs = performance.now() - startedAt;
      return {
        result: output === undefined
          ? { kind: "bad_output", latencyMs }
          : { kind: "success", output, latencyMs },
        usage: usageEntries,
        fixtureKey,
      };
    }

    return {
      result: { kind: "bad_output", latencyMs: performance.now() - startedAt },
      usage: usageEntries,
      fixtureKey,
    };
  }

  async #callOnce(request: BuiltAnthropicRequest): Promise<
    | { readonly kind: "message"; readonly message: AnthropicMessageLike; readonly latencyMs: number }
    | { readonly kind: "timeout" }
    | { readonly kind: "error" }
  > {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(TIMED_OUT);
      }, this.#timeoutMs);
    });
    const startedAt = performance.now();
    try {
      const message = await Promise.race([
        this.#client.messages.create(
          request as unknown as Record<string, unknown>,
          { signal: controller.signal },
        ),
        timeout,
      ]);
      return { kind: "message", message, latencyMs: performance.now() - startedAt };
    } catch (error) {
      return error === TIMED_OUT || controller.signal.aborted
        ? { kind: "timeout" }
        : { kind: "error" };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}

export async function requestFixtureKey(request: BuiltAnthropicRequest): Promise<string> {
  const bytes = new TextEncoder().encode(stableStringify(request));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function parseMessageOutput(message: AnthropicMessageLike): Record<string, unknown> | undefined {
  const text = message.content
    .filter(isTextBlock)
    .map((block) => block.text)
    .join("");
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function toUsageEntry(
  message: AnthropicMessageLike,
  model: string,
  importance: "routine" | "key",
  latencyMs: number,
  actorId: string,
  prices: PriceTable,
): UsageEntry {
  const usage: TokenUsage = {
    inputTokens: finiteNumber(message.usage.input_tokens),
    cacheCreationInputTokens: finiteNumber(message.usage.cache_creation_input_tokens),
    cacheReadInputTokens: finiteNumber(message.usage.cache_read_input_tokens),
    outputTokens: finiteNumber(message.usage.output_tokens),
  };
  return {
    ...usage,
    model,
    importance,
    latencyMs,
    actorId,
    estimatedUsd: estimateCost(model, usage, prices),
  };
}

function isTextBlock(value: unknown): value is { readonly type: "text"; readonly text: string } {
  return isRecord(value) && value["type"] === "text" && typeof value["text"] === "string";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
