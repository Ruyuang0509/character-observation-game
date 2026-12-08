import type {
  AnthropicClientError,
  AnthropicMessageLike,
  AnthropicMessagesClient,
  ProviderErrorCategory,
} from "./types.ts";

export const ANTHROPIC_API_ENDPOINT = "https://api.anthropic.com";
export const ANTHROPIC_VERSION = "2026-10-21";

export interface AnthropicFetchClientOptions {
  /** A getter lets browser callers keep the key in a dedicated in-memory vault. */
  readonly apiKey: string | (() => string);
  readonly endpoint?: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => number;
}

/**
 * Minimal browser-safe Messages API client. Errors are rebuilt from a strict
 * allowlist and never retain the request, response, API key, or thrown cause.
 */
export class AnthropicFetchClient implements AnthropicMessagesClient {
  readonly #apiKey: () => string;
  readonly #endpoint: string;
  readonly #fetch: typeof globalThis.fetch;
  readonly #now: () => number;

  readonly messages = {
    create: (
      params: Record<string, unknown>,
      options?: { readonly signal?: AbortSignal; readonly frozenBody?: string },
    ): Promise<AnthropicMessageLike> =>
      this.#create(params, options?.signal, options?.frozenBody),
  };

  constructor(options: AnthropicFetchClientOptions) {
    this.#apiKey = typeof options.apiKey === "function" ? options.apiKey : () => options.apiKey as string;
    this.#endpoint = (options.endpoint ?? ANTHROPIC_API_ENDPOINT).replace(/\/$/, "");
    // Browsers throw "Illegal invocation" when fetch runs with a `this` other
    // than the global object, so never store it unbound on this instance.
    const fetchImpl = options.fetch ?? globalThis.fetch;
    this.#fetch = (input, init) => fetchImpl.call(globalThis, input, init);
    this.#now = options.now ?? Date.now;
  }

  async #create(
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    frozenBody: string | undefined,
  ): Promise<AnthropicMessageLike> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#endpoint}/v1/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": this.#apiKey(),
          "anthropic-version": ANTHROPIC_VERSION,
          "anthropic-dangerous-direct-browser-access": "true",
        },
        body: frozenBody ?? JSON.stringify(params),
        ...(signal === undefined ? {} : { signal }),
      });
    } catch {
      throw clientError("network", 0, null, null);
    }

    const status = response.status;
    const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"), this.#now());
    const providerRequestId = response.headers.get("request-id")
      ?? response.headers.get("anthropic-request-id");
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw clientError(
        response.ok ? null : classifyHttpError(status, retryAfterMs, undefined),
        status,
        retryAfterMs,
        providerRequestId,
      );
    }

    if (!response.ok) {
      throw clientError(
        classifyHttpError(status, retryAfterMs, body),
        status,
        retryAfterMs,
        providerRequestId,
      );
    }

    const message = sanitizeMessage(body, providerRequestId);
    if (message === undefined) {
      throw clientError(null, status, retryAfterMs, providerRequestId);
    }
    return message;
  }
}

export function parseRetryAfter(value: string | null, now = Date.now()): number | null {
  if (value === null || value.trim() === "") return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : null;
}

function classifyHttpError(
  status: number,
  retryAfterMs: number | null,
  body: unknown,
): ProviderErrorCategory | null {
  if (status === 401 || status === 403) return "auth";
  if (status === 402) return "quota";
  if (status === 400 && isSpendLimitError(body)) return "quota";
  if (status === 429) {
    return retryAfterMs === null && isSpendLimitError(body) ? "quota" : "rate_limited";
  }
  if (status === 529 || status >= 500) return "overloaded";
  return null;
}

function isSpendLimitError(value: unknown): boolean {
  const error = isRecord(value) && isRecord(value["error"]) ? value["error"] : undefined;
  const type = error === undefined ? "" : stringValue(error["type"]);
  const message = error === undefined ? "" : stringValue(error["message"]);
  return /(?:spend(?:ing)?|usage|monthly)[\s_-]*limit|credit[\s_-]*balance|billing|quota/i
    .test(`${type} ${message}`);
}

function clientError(
  category: ProviderErrorCategory | null,
  status: number,
  retryAfterMs: number | null,
  providerRequestId: string | null,
): AnthropicClientError {
  return Object.freeze({ category, status, retryAfterMs, providerRequestId });
}

function sanitizeMessage(
  value: unknown,
  providerRequestId: string | null,
): AnthropicMessageLike | undefined {
  if (!isRecord(value)) return undefined;
  const stopReason = value["stop_reason"];
  const content = value["content"];
  const usage = value["usage"];
  if ((typeof stopReason !== "string" && stopReason !== null)
    || !Array.isArray(content)) return undefined;

  const id = typeof value["id"] === "string" && value["id"].length > 0
    ? value["id"]
    : providerRequestId ?? undefined;
  const safeContent = content.flatMap((block): readonly unknown[] => {
    if (!isRecord(block) || block["type"] !== "text" || typeof block["text"] !== "string") {
      return [];
    }
    return [{ type: "text", text: block["text"] }];
  });
  if (usage === undefined) {
    return {
      ...(id === undefined ? {} : { id }),
      stop_reason: stopReason,
      content: safeContent,
      usageComplete: false,
      usage: {},
    };
  }
  if (!isRecord(usage)) return undefined;

  const inputTokens = nonNegativeInteger(usage["input_tokens"]);
  const outputTokens = nonNegativeInteger(usage["output_tokens"]);
  const cacheCreationInputTokens = optionalNonNegativeInteger(
    usage,
    "cache_creation_input_tokens",
  );
  const cacheReadInputTokens = optionalNonNegativeInteger(
    usage,
    "cache_read_input_tokens",
  );
  if (inputTokens === undefined
    || outputTokens === undefined
    || cacheCreationInputTokens === undefined
    || cacheReadInputTokens === undefined) return undefined;

  return {
    ...(id === undefined ? {} : { id }),
    stop_reason: stopReason,
    content: safeContent,
    usageComplete: Object.hasOwn(usage, "cache_creation_input_tokens")
      && Object.hasOwn(usage, "cache_read_input_tokens"),
    usage: {
      input_tokens: inputTokens,
      cache_creation_input_tokens: cacheCreationInputTokens,
      cache_read_input_tokens: cacheReadInputTokens,
      output_tokens: outputTokens,
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : undefined;
}

function optionalNonNegativeInteger(
  record: Record<string, unknown>,
  key: string,
): number | undefined {
  return Object.hasOwn(record, key) ? nonNegativeInteger(record[key]) : 0;
}
