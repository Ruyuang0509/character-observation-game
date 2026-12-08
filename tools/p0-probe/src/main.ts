import { callAnthropic, canDisableThinking, type ProbeResult, type ThinkingMode } from "./adapter";
import { buildPrompt, responseSchema, ruleChecks, validate } from "./decision";

// USD per million tokens, Claude API list prices as of 2026-11 (Haiku 5.5: prompts up to 100K tokens).
const PRICES: Record<string, { input: number; output: number; label: string }> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5, label: "Claude Haiku 5.5" },
  "claude-sonnet-5-5": { input: 2, output: 10, label: "Claude Sonnet 5.5" },
  "claude-opus-5-5": { input: 4, output: 20, label: "Claude Opus 5.5" },
};

const DEFAULT_ENDPOINT = "https://api.anthropic.com";
const BAD_KEY = "sk-ant-p0-probe-invalid-key";

interface Row {
  label: string;
  result: ProbeResult;
  schemaErrors: string[];
  ruleErrors: string[];
}

const rows: Row[] = [];
let running = false;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const keyInput = $<HTMLInputElement>("key");
const modelSel = $<HTMLSelectElement>("model");
const effortSel = $<HTMLSelectElement>("effort");
const thinkingSel = $<HTMLSelectElement>("thinking");
const countInput = $<HTMLInputElement>("count");
const timeoutInput = $<HTMLInputElement>("timeout");

const endpoint = resolveEndpoint();
if (endpoint !== DEFAULT_ENDPOINT) {
  const banner = $("mock-banner");
  banner.hidden = false;
  banner.textContent = `自我測試模式：請求送往 ${endpoint}，不是 Anthropic。`;
}
$("origin").textContent = location.origin;

function resolveEndpoint(): string {
  const local = ["localhost", "127.0.0.1"].includes(location.hostname);
  const override = new URLSearchParams(location.search).get("endpoint");
  if (local && override && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(override)) return override;
  return DEFAULT_ENDPOINT;
}

function syncThinking() {
  const allowed = canDisableThinking(modelSel.value);
  const off = thinkingSel.querySelector<HTMLOptionElement>('option[value="off"]')!;
  off.disabled = !allowed;
  if (!allowed) thinkingSel.value = "auto";
  $("thinking-note").textContent = allowed ? "" : "這個模型不能關閉思考。";
}
modelSel.addEventListener("change", syncThinking);
syncThinking();

async function run(kind: "normal" | "badkey" | "timeout") {
  if (running) return;
  const key = keyInput.value.trim();
  if (kind !== "badkey" && !key) {
    setStatus("請先貼上金鑰。");
    return;
  }
  running = true;
  setButtons(true);
  const { system, user } = buildPrompt();
  const count = kind === "normal" ? clamp(Number(countInput.value) || 1, 1, 20) : 1;
  try {
    for (let i = 0; i < count; i++) {
      setStatus(`${labelFor(kind)}：第 ${i + 1}／${count} 次…`);
      const result = await callAnthropic({
        endpoint,
        apiKey: kind === "badkey" ? BAD_KEY : key,
        model: modelSel.value,
        effort: effortSel.value as "low" | "medium" | "high",
        thinking: thinkingSel.value as ThinkingMode,
        system,
        user,
        schema: responseSchema,
        maxTokens: 4000,
        timeoutMs: kind === "timeout" ? 50 : clamp(Number(timeoutInput.value) || 30, 5, 120) * 1000,
      });
      const schemaErrors = result.kind === "success" ? validate(result.output) : [];
      const ruleErrors = result.kind === "success" ? ruleChecks(result.output) : [];
      rows.push({ label: labelFor(kind), result, schemaErrors, ruleErrors });
      render();
    }
    setStatus("完成。");
  } finally {
    running = false;
    setButtons(false);
  }
}

function labelFor(kind: "normal" | "badkey" | "timeout") {
  return kind === "normal" ? "正常呼叫" : kind === "badkey" ? "錯誤金鑰" : "逾時";
}

function render() {
  const tbody = $("rows");
  tbody.replaceChildren(
    ...rows.map((row, i) => {
      const r = row.result;
      const o = (r.output ?? {}) as Record<string, unknown>;
      const summary =
        r.kind === "success"
          ? `${o.action_type} → ${o.target_id}${o.utterance ? `：「${String(o.utterance)}」` : ""}`
          : (r.errorType ?? "");
      const checks =
        r.kind !== "success"
          ? "—"
          : row.schemaErrors.length + row.ruleErrors.length === 0
            ? "通過"
            : [...row.schemaErrors, ...row.ruleErrors].join("；");
      return tr([
        String(i + 1),
        row.label,
        r.status ? String(r.status) : "—",
        ms(r.headersMs),
        ms(r.totalMs),
        r.usage ? `${r.usage.input} / ${r.usage.output}` : "—",
        r.stopReason ?? "—",
        checks,
        summary,
      ]);
    }),
  );

  const ok = rows.filter((r) => r.result.kind === "success");
  const times = ok.map((r) => r.result.totalMs).sort((a, b) => a - b);
  const price = PRICES[modelSel.value];
  const costs = ok.map((r) =>
    price && r.result.usage ? (r.result.usage.input * price.input + r.result.usage.output * price.output) / 1e6 : 0,
  );
  const avgIn = avg(ok.map((r) => r.result.usage?.input ?? 0));
  const avgOut = avg(ok.map((r) => r.result.usage?.output ?? 0));
  const passed = ok.filter((r) => r.schemaErrors.length + r.ruleErrors.length === 0).length;
  $("summary").textContent = ok.length
    ? [
        `成功 ${ok.length} 次，格式與規則都通過 ${passed} 次。`,
        `總時間中位數 ${ms(pct(times, 0.5))}，p95 ${ms(pct(times, 0.95))}。`,
        `平均每次輸入 ${Math.round(avgIn)}、輸出 ${Math.round(avgOut)} token，`,
        `估計每次約 US$${avg(costs).toFixed(5)}（依目前所選模型的牌價，未含快取折扣）。`,
      ].join("")
    : "還沒有成功的呼叫。";

  const last = rows[rows.length - 1]?.result;
  if (last) {
    $("headers").textContent = [
      `request-id：${last.requestId ?? "讀不到"}`,
      `retry-after：${last.retryAfter ?? "沒有或讀不到"}`,
      `限流標頭：${Object.keys(last.rateLimit).length ? JSON.stringify(last.rateLimit, null, 1) : "沒有或讀不到"}`,
      `瀏覽器讀得到的回應標頭（${last.readableHeaders.length} 個）：${last.readableHeaders.join(", ") || "無"}`,
    ].join("\n");
  }
}

function exportResults() {
  const report = {
    probe: "cog-p0-probe/1",
    created_at: new Date().toISOString(),
    origin: location.origin,
    endpoint,
    user_agent: navigator.userAgent,
    settings: {
      model: modelSel.value,
      effort: effortSel.value,
      thinking: thinkingSel.value,
    },
    results: rows.map((r) => ({ label: r.label, ...r.result, schema_errors: r.schemaErrors, rule_errors: r.ruleErrors })),
  };
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `p0-probe-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}

function tr(cells: string[]) {
  const row = document.createElement("tr");
  for (const c of cells) {
    const td = document.createElement("td");
    td.textContent = c;
    row.append(td);
  }
  return row;
}

function setStatus(text: string) {
  $("status").textContent = text;
}
function setButtons(disabled: boolean) {
  for (const id of ["run", "badkey", "timeout-test"]) $<HTMLButtonElement>(id).disabled = disabled;
}
const ms = (v: number | null) => (v === null || Number.isNaN(v) ? "—" : `${(v / 1000).toFixed(2)} 秒`);
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
function pct(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ?? null;
}

$("run").addEventListener("click", () => void run("normal"));
$("badkey").addEventListener("click", () => void run("badkey"));
$("timeout-test").addEventListener("click", () => void run("timeout"));
$("export").addEventListener("click", exportResults);
$("clear").addEventListener("click", () => {
  rows.length = 0;
  render();
  $("summary").textContent = "還沒有成功的呼叫。";
  $("headers").textContent = "";
});
