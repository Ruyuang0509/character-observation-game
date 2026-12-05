import { expect, test, type Page } from "@playwright/test";

import type { EventShape, SnapshotShape } from "./debug-surface.js";

const DEFAULT_DURATION_MS = 600_000;
const durationValue = process.env["COG_ACCEPTANCE_1_DURATION_MS"];
const RUN_DURATION_MS = durationValue === undefined ? DEFAULT_DURATION_MS : Number(durationValue);

if (!Number.isSafeInteger(RUN_DURATION_MS) || RUN_DURATION_MS <= 0) {
  throw new Error("COG_ACCEPTANCE_1_DURATION_MS 必須是大於 0 的整數毫秒值。");
}

// The default run keeps the exact P1 non-vacuity thresholds. Shorter opt-in
// runs scale them only so reviewers can dry-run the complete workflow quickly.
const progressScale = Math.min(1, RUN_DURATION_MS / DEFAULT_DURATION_MS);
const MIN_TICK_ADVANCE = Math.max(1, Math.floor(1_500 * progressScale));
const MIN_COMMITTED_EVENTS = Math.max(1, Math.floor(100 * progressScale));
const MIN_PROVIDER_CALLS = Math.max(1, Math.floor(10 * progressScale));
const MIN_DRAMATIC_REQUESTS = Math.max(1, Math.floor(10 * progressScale));
const DRAMATIC_REASONS = new Set(["addressed", "interrupted", "perceived_event", "thread_beat", "plan_complete"]);
const DECISIONS_PATH = /^\/v1\/runs\/[^/]+\/decisions$/u;
const PROPOSAL_PATH = /^\/v1\/runs\/[^/]+\/decisions\/([^/]+)\/proposals$/u;

const APP_ERROR_STATUSES = [
  "伺服器暫時無法完成請求。",
  "回放偵測到狀態雜湊不一致。",
  "回放錯誤：狀態雜湊不一致。",
  "讀取失敗。",
  "儲存失敗。",
  "匯入失敗。",
  "載入範例失敗。",
  "另一個分頁已接手",
  "發生未知錯誤。",
  "HTTP 500",
] as const;

interface RunSummary {
  state_version: number;
  sim_tick: number;
  state_hash: string;
  event_count: number;
}

interface ConsoleError {
  readonly text: string;
  readonly url: string;
}

declare global {
  interface Window {
    __acceptance1ObservedErrorStatuses?: string[];
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isV1Url(url: URL): boolean {
  return url.pathname === "/v1" || url.pathname.startsWith("/v1/");
}

function responseKey(status: number, url: string): string {
  return `${status} ${new URL(url).href}`;
}

async function runSummary(page: Page): Promise<RunSummary> {
  return await page.evaluate(async () => {
    const runId = window.__cog?.currentRunId;
    if (runId === undefined || runId === null) throw new Error("目前沒有遊戲局。");
    const response = await fetch(`/v1/runs/${runId}`);
    if (!response.ok) throw new Error(`讀取遊戲局摘要失敗：HTTP ${response.status}`);
    return await response.json() as RunSummary;
  });
}

async function committedEvents(page: Page): Promise<EventShape[]> {
  return await page.evaluate(async () => {
    const runId = window.__cog?.currentRunId;
    if (runId === undefined || runId === null) throw new Error("目前沒有遊戲局。");
    const committed: EventShape[] = [];
    let afterSeq = 0;
    while (true) {
      const response = await fetch(`/v1/runs/${runId}/events?after_seq=${afterSeq}&limit=500`);
      if (!response.ok) throw new Error(`讀取事件失敗：HTTP ${response.status}`);
      const body = await response.json() as { events: EventShape[]; next_after_seq: number };
      committed.push(...body.events);
      if (body.events.length < 500) return committed;
      if (body.next_after_seq <= afterSeq) throw new Error("事件分頁沒有向前推進。");
      afterSeq = body.next_after_seq;
    }
  });
}

test("驗收 1：離線以真實排程器跑完整存讀檔與回放循環", async ({ page, context }) => {
  test.setTimeout(RUN_DURATION_MS + 300_000);

  let nonLocalRequestCount = 0;
  const pageErrors: string[] = [];
  const consoleErrors: ConsoleError[] = [];
  const serverErrors: string[] = [];
  const clientErrorCounts = new Map<string, number>();
  const handled4xxResponses = new Map<string, number>();
  const responseInspections: Array<Promise<void>> = [];
  // decision_id -> the trigger the server recorded when it issued the lease.
  const leaseTriggers = new Map<string, {
    actorId: string;
    reason: string;
    sourceEventId: string | null;
  }>();
  // One entry per proposal POST, i.e. per provider request whose output reached the server.
  const proposalDecisionIds: string[] = [];

  await context.route("**/*", async (route) => {
    const host = new URL(route.request().url()).hostname;
    if (host !== "127.0.0.1" && host !== "localhost") {
      nonLocalRequestCount += 1;
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  });

  page.on("pageerror", (error) => { pageErrors.push(error.message); });
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push({ text: message.text(), url: message.location().url });
    }
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    const proposal = PROPOSAL_PATH.exec(url.pathname);
    if (request.method() === "POST" && proposal !== null) {
      proposalDecisionIds.push(decodeURIComponent(proposal[1] ?? ""));
    }
  });
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (!isV1Url(url)) return;
    if (response.request().method() === "POST" && DECISIONS_PATH.test(url.pathname) && response.status() >= 200 && response.status() < 300 && response.status() !== 204) {
      responseInspections.push(response.json()
        .then((body: unknown) => {
          if (!isRecord(body) || typeof body["decision_id"] !== "string") return;
          const trigger = isRecord(body["trigger"]) ? body["trigger"] : null;
          leaseTriggers.set(body["decision_id"], {
            actorId: typeof body["actor_id"] === "string" ? body["actor_id"] : "(unknown)",
            reason: typeof trigger?.["reason"] === "string" ? trigger["reason"] : "(none)",
            sourceEventId: typeof trigger?.["source_event_id"] === "string" ? trigger["source_event_id"] : null,
          });
        })
        .catch(() => undefined));
    }
    if (response.status() >= 500) {
      serverErrors.push(`${response.status()} ${url.pathname}`);
      return;
    }
    if (response.status() < 400 || response.status() >= 500) return;
    const key = responseKey(response.status(), response.url());
    handled4xxResponses.set(key, (handled4xxResponses.get(key) ?? 0) + 1);
    responseInspections.push(response.json()
      .then((body: unknown) => {
        const error = isRecord(body) && isRecord(body["error"]) ? body["error"] : null;
        const rawCode = error?.["code"];
        const code = typeof rawCode === "string" ? rawCode : `HTTP_${response.status()}`;
        clientErrorCounts.set(code, (clientErrorCounts.get(code) ?? 0) + 1);
      })
      .catch(() => {
        const code = `HTTP_${response.status()}`;
        clientErrorCounts.set(code, (clientErrorCounts.get(code) ?? 0) + 1);
      }));
  });

  await page.addInitScript((errorStatuses) => {
    window.__acceptance1ObservedErrorStatuses = [];
    const inspect = (): void => {
      const visibleTexts = [...document.querySelectorAll<HTMLElement>(".status, .mismatch")]
        .filter((element) => element.offsetParent !== null)
        .map((element) => element.textContent?.trim() ?? "");
      for (const text of visibleTexts) {
        if (
          errorStatuses.some((status) => text.includes(status)) &&
          !window.__acceptance1ObservedErrorStatuses?.includes(text)
        ) {
          window.__acceptance1ObservedErrorStatuses?.push(text);
        }
      }
    };
    const install = (): void => {
      inspect();
      new MutationObserver(inspect).observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
      });
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", install, { once: true });
    } else {
      install();
    }
  }, [...APP_ERROR_STATUSES]);

  await page.goto("/");
  await page.getByRole("button", { name: "載入範例" }).click();
  await expect(page.getByText("範例已載入，可以開始觀察。")).toBeVisible();
  const initial = await runSummary(page);

  await page.getByRole("button", { name: "速度 4×" }).click();
  await expect(page.getByRole("button", { name: "速度 4×" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "開始", exact: true }).click();

  // This wait deliberately leaves the real 500 ms scheduler loop in control.
  // Do not replace it with the debug advance helper: that would invalidate acceptance 1.
  await page.waitForTimeout(RUN_DURATION_MS);

  await page.getByRole("button", { name: "暫停" }).click();
  await expect.poll(async () =>
    await page.evaluate(() => window.__cog?.idle ?? false),
  { timeout: 30_000 }).toBe(true);

  const progressed = await runSummary(page);
  const events = await committedEvents(page);
  const providerCalls = await page.evaluate(() => window.__cog?.providerRequestCount ?? 0);
  console.info(`[驗收 1] 推進 ${progressed.sim_tick - initial.sim_tick} 遊戲分鐘，已提交事件 ${events.length} 筆，供應商請求 ${providerCalls} 次`);
  expect(progressed.sim_tick - initial.sim_tick).toBeGreaterThanOrEqual(MIN_TICK_ADVANCE);
  expect(events.length).toBeGreaterThanOrEqual(MIN_COMMITTED_EVENTS);
  expect(events.some((event) => event.type === "utterance")).toBe(true);
  expect(events.some((event) =>
    event.type === "action_started" && event.payload["action_type"] === "move_to"),
  ).toBe(true);
  expect(providerCalls).toBeGreaterThanOrEqual(MIN_PROVIDER_CALLS);

  // Hard count of model requests with a real dramatic cause: every proposal is attributed to the
  // trigger the server recorded for its lease, and the cause must be an event the server committed.
  await Promise.all(responseInspections);
  const committedIds = new Set(events.map((event) => event.event_id));
  const byReason = new Map<string, number>();
  const planCompleteBySource = new Map<string, number>();
  let dramaticWithCommittedSource = 0;
  let unattributed = 0;
  const eventsById = new Map(events.map((event) => [event.event_id, event]));
  for (const decisionId of proposalDecisionIds) {
    const trigger = leaseTriggers.get(decisionId);
    if (trigger === undefined) {
      unattributed += 1;
      continue;
    }
    const committedSource = trigger.sourceEventId !== null && committedIds.has(trigger.sourceEventId);
    const key = `${trigger.reason}${committedSource ? "" : "（來源未提交）"}`;
    byReason.set(key, (byReason.get(key) ?? 0) + 1);
    if (DRAMATIC_REASONS.has(trigger.reason) && committedSource) dramaticWithCommittedSource += 1;
    if (trigger.reason === "plan_complete") {
      const source = trigger.sourceEventId === null ? undefined : eventsById.get(trigger.sourceEventId);
      const sourceKind = source?.type === "action_completed" && source.payload["action_type"] === "talk_to"
        ? "候答逾時"
        : source?.type === "action_completed" && source.payload["plan_completed"] === true
          ? "完成本次打算"
          : "無法分類";
      planCompleteBySource.set(sourceKind, (planCompleteBySource.get(sourceKind) ?? 0) + 1);
    }
  }
  const reasonCounts = Object.fromEntries([...byReason.entries()].sort(([left], [right]) => left.localeCompare(right)));
  console.info(`[驗收 1] 提案 ${proposalDecisionIds.length} 筆（供應商請求 ${providerCalls} 次），依租約起因：${JSON.stringify(reasonCounts)}，無法對應租約 ${unattributed} 筆`);
  console.info(`[驗收 1] plan_complete 依來源：${JSON.stringify(Object.fromEntries(
    [...planCompleteBySource.entries()].sort(([left], [right]) => left.localeCompare(right)),
  ))}`);
  const currentPlanChain = new Map<string, number>();
  const longestPlanChain = new Map<string, number>();
  const countedDecisions = new Set<string>();
  for (const decisionId of proposalDecisionIds) {
    if (countedDecisions.has(decisionId)) continue;
    countedDecisions.add(decisionId);
    const trigger = leaseTriggers.get(decisionId);
    if (trigger === undefined || trigger.actorId === "(unknown)") continue;
    if (["addressed", "interrupted", "perceived_event", "thread_beat"].includes(trigger.reason)) {
      currentPlanChain.set(trigger.actorId, 0);
      continue;
    }
    if (trigger.reason !== "plan_complete") continue;
    const next = (currentPlanChain.get(trigger.actorId) ?? 0) + 1;
    currentPlanChain.set(trigger.actorId, next);
    longestPlanChain.set(trigger.actorId, Math.max(longestPlanChain.get(trigger.actorId) ?? 0, next));
  }
  console.info(`[驗收 1] 每位角色最長 plan_complete 鏈：${JSON.stringify(Object.fromEntries(
    [...longestPlanChain.entries()].sort(([left], [right]) => left.localeCompare(right)),
  ))}`);
  const advancedGameHours = (progressed.sim_tick - initial.sim_tick) / 60;
  const requestsPerGameHour = advancedGameHours === 0 ? 0 : providerCalls / advancedGameHours;
  console.info(`[驗收 1] 每遊戲小時模型請求：${requestsPerGameHour.toFixed(2)}`);
  console.info(`[驗收 1] 有已提交來源事件的戲劇起因請求：${dramaticWithCommittedSource}`);
  expect(dramaticWithCommittedSource).toBeGreaterThanOrEqual(MIN_DRAMATIC_REQUESTS);

  await page.getByRole("button", { name: "儲存" }).click();
  await expect(page.getByText("已儲存目前進度。")).toBeVisible();
  const snapshot = await page.evaluate(() => window.__cog?.lastExport ?? null);
  expect(snapshot).not.toBeNull();

  await page.getByRole("button", { name: "讀檔" }).click();
  await expect(page.getByText("已讀取存檔。")).toBeVisible();
  const loaded = await runSummary(page);
  const saved = snapshot as SnapshotShape;
  expect(loaded.state_hash).toBe(saved.state.state_hash);
  expect(loaded.event_count).toBe(saved.events.length);

  await page.getByRole("button", { name: "從頭回放" }).click();
  await expect.poll(async () =>
    await page.evaluate(() => window.__cog?.replayAnimationRunning ?? false),
  ).toBe(true);
  // Ten minutes at 4x commit thousands of events; animating all of them one by one takes far longer than the run.
  // The hashes are verified before the animation starts, so after seeing the animation run, skip to the end.
  await page.waitForTimeout(3_000);
  await page.getByRole("button", { name: "跳到結尾" }).click();
  await expect(page.getByText("回放完成，所有狀態雜湊都一致。"))
    .toBeVisible({ timeout: 60_000 });

  const replay = await page.evaluate(() => ({
    matches: window.__cog?.replayHashMatches ?? null,
    comparisons: window.__cog?.replayComparisons ?? [],
  }));
  expect(replay.matches).toBe(true);
  expect(replay.comparisons.every((comparison) => comparison.matches)).toBe(true);
  const savedVersions = [...new Set([
    ...saved.events.map((event) => event.state_version),
    saved.state.state_version,
  ])].sort((left, right) => left - right);
  expect(replay.comparisons.map((comparison) => comparison.stateVersion)).toEqual(savedVersions);

  await Promise.all(responseInspections);
  const counts = Object.fromEntries([...clientErrorCounts.entries()].sort(([left], [right]) =>
    left.localeCompare(right)));
  console.info(`[驗收 1] /v1 已處理的 4xx 次數（依代碼）：${JSON.stringify(counts)}`);
  const unhandledConsoleErrors: ConsoleError[] = [];
  let handledConsoleErrorCount = 0;
  for (const error of consoleErrors) {
    const match = /^Failed to load resource: the server responded with a status of (4\d{2})(?: \([^)]*\))?$/u
      .exec(error.text);
    if (match === null || error.url === "") {
      unhandledConsoleErrors.push(error);
      continue;
    }
    const status = Number(match[1]);
    let location: URL;
    try {
      location = new URL(error.url);
    } catch {
      unhandledConsoleErrors.push(error);
      continue;
    }
    const key = responseKey(status, location.href);
    const matchingResponses = handled4xxResponses.get(key) ?? 0;
    if (!isV1Url(location) || matchingResponses < 1) {
      unhandledConsoleErrors.push(error);
      continue;
    }
    handled4xxResponses.set(key, matchingResponses - 1);
    handledConsoleErrorCount += 1;
  }
  const staleContextCount = clientErrorCounts.get("STALE_CONTEXT") ?? 0;
  console.info(`[驗收 1] 已配對並分類的 /v1 4xx console errors：${handledConsoleErrorCount}`);
  console.info(`[驗收 1] STALE_CONTEXT=${staleContextCount}，provider requests=${providerCalls}`);

  const visibleErrorStatuses = await page.evaluate(() =>
    window.__acceptance1ObservedErrorStatuses ?? []);
  expect(nonLocalRequestCount).toBe(0);
  expect(pageErrors).toEqual([]);
  expect(unhandledConsoleErrors).toEqual([]);
  expect(serverErrors).toEqual([]);
  expect(visibleErrorStatuses).toEqual([]);
  // Churn metric, reported but not asserted: spec acceptance 1 does not set a STALE_CONTEXT budget. Measured in P1
  // at about 30% of provider requests, almost all from two members of one conversation deciding at the same time.
  // Known issue for P2 (real calls cost money): enforce conversation turn-taking (spec 5.2) so only one member of a
  // conversation holds an open lease, then turn this back into an assertion (target: at most 10%).
  console.info(`[驗收 1] STALE_CONTEXT 比例：${providerCalls === 0 ? 0 : Math.round((staleContextCount / providerCalls) * 100)}%`);
});
