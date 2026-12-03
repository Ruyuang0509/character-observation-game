// P0 probe: hand-written fetch adapter for the Anthropic Messages API (spec §7.2).
// The key lives only in memory. Results keep whitelisted fields only (spec §8):
// never the request body, the key, or the raw response text of an error.

export const ANTHROPIC_VERSION = "2026-10-21";

export type ThinkingMode = "auto" | "off";

export interface ProbeRequest {
  endpoint: string; // https://api.anthropic.com unless a localhost mock is used for self-tests
  apiKey: string;
  model: string;
  effort: "low" | "medium" | "high";
  thinking: ThinkingMode;
  system: string;
  user: string;
  schema: Record<string, unknown>;
  maxTokens: number;
  timeoutMs: number;
}

export interface ProbeResult {
  ok: boolean;
  kind: "success" | "refusal" | "http_error" | "network_error" | "timeout" | "bad_output";
  status: number; // 0 when no HTTP response
  headersMs: number | null; // time until response headers arrived
  totalMs: number; // time until the body was fully read (or failure)
  requestId: string | null;
  stopReason: string | null;
  errorType: string | null; // API error.type, or a local label
  retryAfter: string | null;
  readableHeaders: string[]; // names the browser lets the page read
  rateLimit: Record<string, string>;
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number } | null;
  output: unknown; // parsed JSON from the model, when there is one
}

// Thinking-off has a different wire form per model family (thinking cannot be disabled on Opus 5.5).
export function thinkingParam(model: string, mode: ThinkingMode): Record<string, unknown> | undefined {
  if (mode === "auto") return undefined; // omitted = adaptive on every current model
  if (model.startsWith("claude-haiku-5-5")) return { type: "disabled" };
  if (model.startsWith("claude-sonnet-5-5")) return { type: "between_tools" };
  return undefined;
}

export function canDisableThinking(model: string): boolean {
  return model.startsWith("claude-haiku-5-5") || model.startsWith("claude-sonnet-5-5");
}

const RATE_LIMIT_PREFIX = "anthropic-ratelimit-";

export async function callAnthropic(req: ProbeRequest): Promise<ProbeResult> {
  const body: Record<string, unknown> = {
    model: req.model,
    max_tokens: req.maxTokens,
    system: req.system,
    messages: [{ role: "user", content: req.user }],
    output_config: { effort: req.effort, format: { type: "json_schema", schema: req.schema } },
  };
  const thinking = thinkingParam(req.model, req.thinking);
  if (thinking) body.thinking = thinking;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), req.timeoutMs);
  const t0 = performance.now();
  const base: ProbeResult = {
    ok: false,
    kind: "network_error",
    status: 0,
    headersMs: null,
    totalMs: 0,
    requestId: null,
    stopReason: null,
    errorType: null,
    retryAfter: null,
    readableHeaders: [],
    rateLimit: {},
    usage: null,
    output: null,
  };

  let res: Response;
  try {
    res = await fetch(`${req.endpoint.replace(/\/$/, "")}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": req.apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    const aborted = err instanceof DOMException && err.name === "AbortError";
    return {
      ...base,
      kind: aborted ? "timeout" : "network_error",
      errorType: aborted ? "timeout" : "network_error",
      totalMs: performance.now() - t0,
    };
  }

  const headersMs = performance.now() - t0;
  const readableHeaders: string[] = [];
  const rateLimit: Record<string, string> = {};
  res.headers.forEach((value, name) => {
    readableHeaders.push(name);
    if (name.startsWith(RATE_LIMIT_PREFIX)) rateLimit[name] = value;
  });
  readableHeaders.sort();
  const common = {
    ...base,
    status: res.status,
    headersMs,
    requestId: res.headers.get("request-id"),
    retryAfter: res.headers.get("retry-after"),
    readableHeaders,
    rateLimit,
  };

  let json: unknown;
  try {
    json = await res.json();
  } catch (err) {
    clearTimeout(timer);
    const aborted = err instanceof DOMException && err.name === "AbortError";
    return {
      ...common,
      kind: aborted ? "timeout" : "bad_output",
      errorType: aborted ? "timeout" : "unreadable_body",
      totalMs: performance.now() - t0,
    };
  }
  clearTimeout(timer);
  const totalMs = performance.now() - t0;

  if (!res.ok) {
    const errorType = pickString(json, ["error", "type"]) ?? "unknown_error";
    return { ...common, kind: "http_error", errorType, totalMs };
  }

  const stopReason = pickString(json, ["stop_reason"]);
  const u = (json as { usage?: Record<string, unknown> }).usage ?? {};
  const usage = {
    input: num(u.input_tokens),
    output: num(u.output_tokens),
    cacheRead: num(u.cache_read_input_tokens),
    cacheWrite: num(u.cache_creation_input_tokens),
  };
  if (stopReason === "refusal") {
    return { ...common, kind: "refusal", stopReason, usage, totalMs, errorType: "refusal" };
  }

  const content = (json as { content?: unknown[] }).content ?? [];
  const text = content
    .filter((b): b is { type: "text"; text: string } => isObj(b) && b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("");
  try {
    const output = JSON.parse(text);
    return { ...common, ok: true, kind: "success", stopReason, usage, output, totalMs };
  } catch {
    return { ...common, kind: "bad_output", stopReason, usage, errorType: "invalid_json", totalMs };
  }
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function pickString(v: unknown, path: string[]): string | null {
  let cur: unknown = v;
  for (const k of path) {
    if (!isObj(cur)) return null;
    cur = cur[k];
  }
  return typeof cur === "string" ? cur : null;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}
