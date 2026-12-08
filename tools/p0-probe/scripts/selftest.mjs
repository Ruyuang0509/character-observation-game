// Drives the probe page against the local mock in headless Chromium. Exit 0 = all checks pass.
// Usage: npm run selftest  (starts vite and the mock itself)
import { createServer } from "vite";
import { chromium } from "playwright";
import { startMock } from "./mock-anthropic.mjs";

const mock = await startMock();
const vite = await createServer({ root: new URL("..", import.meta.url).pathname, server: { port: 0, host: "127.0.0.1" }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.config.server.port ?? vite.httpServer.address().port}/?endpoint=http://127.0.0.1:${mock.port}`;

const browser = await chromium.launch();
const page = await browser.newPage();
const consoleErrors = [];
// The browser logs every 4xx response as "Failed to load resource"; those are expected here.
page.on("console", (m) => m.type() === "error" && !m.text().startsWith("Failed to load resource") && consoleErrors.push(m.text()));
const outbound = [];
page.on("request", (r) => outbound.push(r.url()));
await page.goto(url);

const failures = [];
const check = (cond, msg) => { if (!cond) failures.push(msg); console.log(`${cond ? "ok  " : "FAIL"} ${msg}`); };
const rowsText = () => page.$$eval("#rows tr", (trs) => trs.map((tr) => [...tr.children].map((td) => td.textContent)));
const waitDone = () => page.waitForFunction(() => document.querySelector("#status")?.textContent === "完成。", null, { timeout: 15000 });

check(await page.isVisible("#mock-banner"), "mock banner shows the request is not going to Anthropic");

// 1. No key -> asks for one, sends nothing.
await page.click("#run");
check((await page.textContent("#status")) === "請先貼上金鑰。", "empty key is refused before any request");

// 2. Normal calls.
await page.fill("#key", "sk-ant-mock-ok");
await page.fill("#count", "3");
await page.click("#run");
await waitDone();
let rows = await rowsText();
check(rows.length === 3 && rows.every((r) => r[2] === "200" && r[7] === "通過"), "3 normal calls succeed and pass schema + rule checks");
check((await page.textContent("#summary")).includes("成功 3 次，格式與規則都通過 3 次"), "summary counts successes");
check((await page.textContent("#headers")).includes("anthropic-ratelimit-requests-remaining"), "rate-limit headers are readable");

// 3. Bad key -> 401 with error type.
await page.click("#badkey");
await waitDone();
rows = await rowsText();
check(rows.at(-1)[2] === "401" && rows.at(-1)[8] === "authentication_error", "bad key shows 401 authentication_error");

// 4. 429 -> retry-after readable.
await page.fill("#key", "sk-ant-mock-429");
await page.fill("#count", "1");
await page.click("#run");
await waitDone();
check(rows.length + 1 === (await rowsText()).length && (await page.textContent("#headers")).includes("retry-after：7"), "429 exposes retry-after");

// 5. Refusal is reported, not parsed as output.
await page.fill("#key", "sk-ant-mock-refusal");
await page.click("#run");
await waitDone();
check((await rowsText()).at(-1)[6] === "refusal", "refusal stop reason is reported");

// 6. Timeout against a slow response.
await page.fill("#key", "sk-ant-mock-slow");
await page.click("#timeout-test");
await waitDone();
check((await rowsText()).at(-1)[8] === "timeout", "timeout is detected");

// 7. Opus cannot turn thinking off; Haiku sends thinking disabled.
await page.selectOption("#model", "claude-opus-5-5");
check(await page.$eval('#thinking option[value="off"]', (o) => o.disabled), "thinking-off is disabled for Opus 5.5");
await page.selectOption("#model", "claude-haiku-5-5");
await page.selectOption("#thinking", "off");
await page.fill("#key", "sk-ant-mock-ok");
await page.click("#run");
await waitDone();
const last = mock.seen.at(-1);
check(last.body.thinking?.type === "disabled" && last.version === "2026-10-21" && last.browser === "true", "Haiku thinking-off request shape and headers");
check(last.body.output_config.format.schema.properties.action_type.enum.includes("talk_to"), "request carries the contract's response_schema");

// 8. Export contains no key.
const [download] = await Promise.all([page.waitForEvent("download"), page.click("#export")]);
const exported = await (await download.createReadStream()).toArray();
const text = Buffer.concat(exported).toString("utf8");
check(!/sk-ant-/.test(text), "exported JSON contains no key");
check(JSON.parse(text).results.length === (await rowsText()).length, "export has every row");

// 9. Key never leaves for anything but the mock endpoint, and is not in storage.
const foreign = outbound.filter((u) => !u.startsWith(url.split("/?")[0]) && !u.startsWith(`http://127.0.0.1:${mock.port}`));
check(foreign.length === 0, `no requests to other hosts (${foreign.join(", ") || "none"})`);
const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + document.cookie);
check(!stored.includes("sk-ant"), "key not in localStorage, sessionStorage or cookies");
check(consoleErrors.length === 0, `no console errors (${consoleErrors.join(" | ") || "none"})`);

await browser.close();
await vite.close();
mock.server.close();
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nall checks passed");
process.exit(failures.length ? 1 : 0);
