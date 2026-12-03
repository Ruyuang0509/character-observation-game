// Local stand-in for api.anthropic.com, used only by selftest.mjs. Behaviour is chosen by the key:
//   sk-ant-mock-ok (default), sk-ant-mock-429, sk-ant-mock-refusal, sk-ant-mock-slow; anything else gets 401.
import http from "node:http";

const OUTPUT = {
  action_type: "talk_to", target_id: "chr_azhe", affordance_id: "none", item_id: "none", item_mode: "none",
  utterance: "……是我吃的。對不起，我明天去買兩個回來。", tone: "apologetic", share_fact_id: "sec_ate_pudding",
  wait_minutes: 0, intent: "明天買布丁還給文文", appraisal: { target_id: "none", feeling: "none" },
  desired_but_unavailable: "",
};

export function startMock(port = 0) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const cors = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-expose-headers": "*",
    };
    if (req.method === "OPTIONS") { res.writeHead(200, cors); res.end(); return; }
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const key = req.headers["x-api-key"];
      const body = JSON.parse(raw || "{}");
      seen.push({ key, version: req.headers["anthropic-version"], browser: req.headers["anthropic-dangerous-direct-browser-access"], body });
      const send = (status, obj, extra = {}) => {
        res.writeHead(status, { ...cors, "content-type": "application/json", "request-id": `req_mock_${seen.length}`, ...extra });
        res.end(JSON.stringify(obj));
      };
      const ok = (stop = "end_turn", content = [{ type: "text", text: JSON.stringify(OUTPUT) }]) =>
        send(200, { type: "message", role: "assistant", model: body.model, stop_reason: stop, content,
          usage: { input_tokens: 2100, output_tokens: 140, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
          { "anthropic-ratelimit-requests-remaining": "49", "anthropic-ratelimit-tokens-remaining": "39000" });
      if (!body.output_config?.format || body.output_config.format.type !== "json_schema") return send(400, { type: "error", error: { type: "invalid_request_error", message: "missing format" } });
      switch (key) {
        case "sk-ant-mock-ok": return setTimeout(() => ok(), 150);
        case "sk-ant-mock-slow": return setTimeout(() => ok(), 2000);
        case "sk-ant-mock-refusal": return ok("refusal", []);
        case "sk-ant-mock-429": return send(429, { type: "error", error: { type: "rate_limit_error", message: "slow down" } }, { "retry-after": "7" });
        default: return send(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } });
      }
    });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, port: server.address().port, seen })));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { port } = await startMock(Number(process.argv[2] ?? 8787));
  console.log(`mock listening on http://127.0.0.1:${port}`);
}
