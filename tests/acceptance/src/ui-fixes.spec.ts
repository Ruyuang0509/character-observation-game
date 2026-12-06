import { expect, test, type Locator, type Page } from "@playwright/test";

async function bottomDistance(log: Locator): Promise<number> {
  return await log.evaluate((element) =>
    element.scrollHeight - element.scrollTop - element.clientHeight);
}

async function waitForNewRow(log: Locator, previousCount: number): Promise<void> {
  await expect.poll(async () => await log.locator("li").count(), {
    timeout: 30_000,
  }).toBeGreaterThan(previousCount);
}

async function wheelLog(page: Page, log: Locator, deltaY: number, steps: number): Promise<void> {
  await log.hover();
  for (let step = 0; step < steps; step += 1) {
    await page.mouse.wheel(0, deltaY);
  }
}

test("UI fixes：播放狀態、事件紀錄跟隨與場景對話泡泡", async ({ page }) => {
  test.setTimeout(360_000);

  await page.goto("/");
  await page.getByRole("button", { name: "載入範例" }).click();
  await expect(page.getByText("範例已載入，可以開始觀察。")).toBeVisible();
  await page.getByRole("button", { name: "速度 4×" }).click();
  await page.getByRole("button", { name: "開始", exact: true }).click();
  await expect(page.locator(".status")).toHaveText("觀察中…");

  await expect(page.locator(".scene-speech-bubble").first()).toBeVisible({
    timeout: 120_000,
  });

  const log = page.locator(".event-log");
  const jumpToLatest = page.getByRole("button", { name: "跳到最新" });
  const rowsBeforeInitialFollow = await log.locator("li").count();
  await waitForNewRow(log, rowsBeforeInitialFollow);
  await expect.poll(async () => await bottomDistance(log)).toBeLessThanOrEqual(1);
  await expect(jumpToLatest).toBeHidden();

  await expect.poll(async () => await log.evaluate((element) =>
    element.scrollHeight - element.clientHeight), {
    timeout: 30_000,
  }).toBeGreaterThan(96);

  await wheelLog(page, log, -20, 4);
  await expect.poll(async () => await bottomDistance(log)).toBeGreaterThan(48);
  await expect(jumpToLatest).toBeVisible();
  const heldScrollTop = await log.evaluate((element) => element.scrollTop);
  const rowsBeforeHold = await log.locator("li").count();

  await waitForNewRow(log, rowsBeforeHold);

  expect(await log.evaluate((element) => element.scrollTop)).toBe(heldScrollTop);
  await expect(jumpToLatest).toBeVisible();

  await jumpToLatest.click();
  await expect.poll(async () => await bottomDistance(log)).toBeLessThanOrEqual(1);
  await expect(jumpToLatest).toBeHidden();
  const rowsBeforeFollow = await log.locator("li").count();

  await waitForNewRow(log, rowsBeforeFollow);

  await expect.poll(async () => await bottomDistance(log)).toBeLessThanOrEqual(1);
  await expect(jumpToLatest).toBeHidden();

  await page.getByRole("button", { name: "暫停" }).click();
  await expect(page.locator(".status")).toHaveText("已暫停。");
  await wheelLog(page, log, -20, 4);
  await expect.poll(async () => await bottomDistance(log)).toBeGreaterThan(48);
  await expect(jumpToLatest).toBeVisible();

  await wheelLog(page, log, 20, 3);

  await expect.poll(async () => await bottomDistance(log)).toBeLessThanOrEqual(1);
  await expect(jumpToLatest).toBeHidden();
});
