import { expect, test, type Page } from "@playwright/test";

interface EventShape {
  event_id: string;
  seq: number;
  state_version: number;
  tick: number;
  type: string;
  actor_id: string | null;
  payload: Record<string, unknown>;
  log_text: string;
}

interface DebugSurface {
  currentRunId: string | null;
  providerRequestCount: number;
  schedulerErrorResponseCount: number;
  displayedEvents: EventShape[];
  displayTick: number;
  idle: boolean;
  renderedPositions: Record<string, { x: number; y: number }>;
  replayHashMatches: boolean | null;
  replayComparisons: Array<{ stateVersion: number; expected: string; actual: string; matches: boolean }>;
  lastExport: { events: EventShape[] } | null;
  advanceForTest: (ticks: number) => Promise<void>;
  flushDecisions: () => Promise<void>;
}

declare global {
  interface Window {
    __cog?: DebugSurface;
  }
}

async function loadExample(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: "載入範例" }).click();
  await expect(page.getByText("範例已載入，可以開始觀察。")).toBeVisible();
}

async function events(page: Page): Promise<EventShape[]> {
  return await page.evaluate(async () => {
    const runId = window.__cog?.currentRunId;
    const committed: EventShape[] = [];
    let afterSeq = 0;
    while (true) {
      const response = await fetch(`/v1/runs/${runId}/events?after_seq=${afterSeq}&limit=500`);
      const body = await response.json() as { events: EventShape[]; next_after_seq: number };
      committed.push(...body.events);
      if (body.events.length < 500) return committed;
      if (body.next_after_seq <= afterSeq) throw new Error("事件分頁沒有向前推進。");
      afterSeq = body.next_after_seq;
    }
  });
}

async function accelerate(page: Page, ticks: number): Promise<void> {
  await page.getByRole("button", { name: "開始", exact: true }).click();
  await page.evaluate(async (amount) => {
    await window.__cog?.advanceForTest(amount);
    await window.__cog?.flushDecisions();
  }, ticks);
}

async function waitForDisplayedPrefix(page: Page): Promise<EventShape[]> {
  const committed = await events(page);
  await expect.poll(async () =>
    await page.evaluate(() => window.__cog?.displayedEvents.length ?? 0),
  { timeout: 30_000 }).toBeGreaterThanOrEqual(committed.length);
  return committed;
}

test("驗收 6：回放逐字一致、逐版雜湊一致且不呼叫供應商", async ({ page, context }) => {
  let nonLocalRequests = 0;
  await context.route("**/*", async (route) => {
    const host = new URL(route.request().url()).hostname;
    if (host !== "127.0.0.1" && host !== "localhost") nonLocalRequests += 1;
    await route.continue();
  });
  await loadExample(page);
  await accelerate(page, 1800);
  let committed = await waitForDisplayedPrefix(page);
  if (committed.length < 20 || !committed.some((event) => event.type === "utterance")) {
    await accelerate(page, 1800);
    committed = await waitForDisplayedPrefix(page);
  }
  expect(committed.length).toBeGreaterThanOrEqual(20);
  expect(committed.some((event) => event.type === "utterance")).toBe(true);
  await page.getByRole("button", { name: "暫停" }).click();
  await page.getByRole("button", { name: "儲存" }).click();
  await expect.poll(async () =>
    await page.evaluate(() => window.__cog?.lastExport?.events.length ?? 0),
  ).toBeGreaterThanOrEqual(20);
  const before = await page.evaluate(() => window.__cog?.providerRequestCount ?? -1);
  const snapshot = await page.evaluate(() => window.__cog?.lastExport ?? null);
  expect(snapshot).not.toBeNull();
  await page.getByRole("button", { name: "從頭回放" }).click();
  await expect(page.getByText("回放完成，所有狀態雜湊都一致。")).toBeVisible({ timeout: 30_000 });
  const after = await page.evaluate(() => window.__cog?.providerRequestCount ?? -2);
  expect(after).toBe(before);
  expect(nonLocalRequests).toBe(0);
  const replayCheck = await page.evaluate(() => ({
    matches: window.__cog?.replayHashMatches,
    comparisons: window.__cog?.replayComparisons ?? [],
  }));
  expect(replayCheck.matches).toBe(true);
  expect(replayCheck.comparisons.length).toBeGreaterThan(0);
  expect(replayCheck.comparisons.every((entry) => entry.matches)).toBe(true);

  const savedEventCount = (snapshot as { events: EventShape[] }).events.length;
  // The completion status can render a frame before the replayed log rows; wait for the full log, then compare text.
  await expect(page.locator(".event-log > li")).toHaveCount(savedEventCount, { timeout: 10_000 });
  const rows = await page.locator(".event-log > li").evaluateAll((elements) =>
    elements.map((element) => ({
      id: element.getAttribute("data-event-id"),
      text: element.querySelector(":scope > span:nth-of-type(2)")?.textContent ?? "",
      utterance: element.querySelector("blockquote")?.textContent?.trim() ?? null,
    })),
  );
  const savedEvents = (snapshot as { events: EventShape[] }).events;
  expect(rows.map((row) => row.text)).toEqual(savedEvents.map((event) => event.log_text));
  expect(rows.filter((row) => row.utterance !== null).map((row) => row.utterance)).toEqual(
    savedEvents
      .filter((event) => event.type === "utterance")
      .map((event) => event.payload["text"]),
  );
});

test("驗收 8：畫面事件只來自已提交前綴，暫停位置等於事件路徑", async ({ page }) => {
  await loadExample(page);
  await accelerate(page, 900);
  await page.getByLabel("模式").selectOption("chaotic");
  const requestsBeforeChaos = await page.evaluate(() => window.__cog?.providerRequestCount ?? 0);
  const rejectionsBeforeChaos = await page.evaluate(() => window.__cog?.schedulerErrorResponseCount ?? 0);
  await accelerate(page, 1200);
  await page.getByRole("button", { name: "暫停" }).click();
  await expect.poll(async () =>
    await page.evaluate(() => window.__cog?.idle ?? false),
  { timeout: 30_000 }).toBe(true);
  const committed = await events(page);
  const pausedDisplay = await page.evaluate(() => ({
    displayedEvents: window.__cog?.displayedEvents ?? [],
    displayTick: window.__cog?.displayTick ?? -1,
    renderedPositions: window.__cog?.renderedPositions ?? {},
  }));
  const requestsAfterChaos = await page.evaluate(() => window.__cog?.providerRequestCount ?? 0);
  const rejectionsAfterChaos = await page.evaluate(() => window.__cog?.schedulerErrorResponseCount ?? 0);
  expect(requestsAfterChaos).toBeGreaterThan(requestsBeforeChaos);
  expect(rejectionsAfterChaos).toBeGreaterThan(rejectionsBeforeChaos);

  expect(pausedDisplay.displayedEvents.length).toBeGreaterThanOrEqual(1);
  expect(pausedDisplay.displayedEvents.map((event) => event.event_id)).toEqual(
    committed
      .slice(0, pausedDisplay.displayedEvents.length)
      .map((event) => event.event_id),
  );

  const visibleIds = await page.locator("[data-event-id]").evaluateAll((elements) =>
    elements.map((element) => element.getAttribute("data-event-id")),
  );
  const seqById = new Map(pausedDisplay.displayedEvents.map((event) => [event.event_id, event.seq]));
  expect(visibleIds.every((id) => id !== null && seqById.has(id))).toBe(true);
  const visibleSeqs = visibleIds.map((id) => seqById.get(id ?? "") ?? -1);
  expect(visibleSeqs).toEqual([...visibleSeqs].sort((left, right) => left - right));

  const initial: Record<string, { x: number; y: number }> = {
    chr_xiaoqing: { x: 12, y: 2 },
    chr_azhe: { x: 4, y: 7 },
    chr_wenwen: { x: 12, y: 8 },
  };
  const latestMovement = new Map<string, {
    path: Array<{ x: number; y: number }>;
    startedTick: number;
    endTick: number;
  }>();
  for (const event of pausedDisplay.displayedEvents) {
    const path = event.payload["path"];
    const endTick = event.payload["end_tick"];
    if (
      event.actor_id === null ||
      !Array.isArray(path) ||
      path.length === 0 ||
      !Number.isInteger(endTick)
    ) continue;
    latestMovement.set(event.actor_id, {
      path: path as Array<{ x: number; y: number }>,
      startedTick: event.tick,
      endTick: endTick as number,
    });
  }
  // Non-vacuity: the position check must cover at least one character that actually walked.
  expect(latestMovement.size).toBeGreaterThanOrEqual(1);
  for (const [actorId, movement] of latestMovement) {
    const lastIndex = movement.path.length - 1;
    const duration = movement.endTick - movement.startedTick;
    const elapsed = duration <= 0
      ? duration
      : Math.max(0, Math.min(duration, pausedDisplay.displayTick - movement.startedTick));
    const index = duration <= 0
      ? (pausedDisplay.displayTick >= movement.endTick ? lastIndex : 0)
      : Math.min(lastIndex, Math.floor((elapsed * lastIndex) / duration));
    const position = movement.path[index];
    if (position !== undefined) initial[actorId] = { x: position.x, y: position.y };
  }
  expect(pausedDisplay.renderedPositions).toEqual(initial);
});
