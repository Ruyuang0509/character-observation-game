import { expect, test, type Locator } from "@playwright/test";

async function bottomDistance(log: Locator): Promise<number> {
  return await log.evaluate((element) =>
    element.scrollHeight - element.scrollTop - element.clientHeight);
}

async function waitForNewRow(log: Locator, previousCount: number): Promise<void> {
  await expect.poll(async () => await log.locator("li").count(), {
    timeout: 30_000,
  }).toBeGreaterThan(previousCount);
}

test("UI fixes：播放狀態、事件紀錄跟隨與場景對話泡泡", async ({ page }) => {
  test.setTimeout(210_000);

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
  await expect.poll(async () => await log.evaluate((element) =>
    element.scrollHeight - element.clientHeight), {
    timeout: 30_000,
  }).toBeGreaterThan(96);

  const heldScrollTop = await log.evaluate((element) => {
    const maximum = element.scrollHeight - element.clientHeight;
    element.scrollTop = Math.max(0, maximum - 96);
    element.dispatchEvent(new Event("scroll"));
    return element.scrollTop;
  });
  await expect(jumpToLatest).toBeVisible();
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
  await log.evaluate((element) => {
    const maximum = element.scrollHeight - element.clientHeight;
    element.scrollTop = Math.max(0, maximum - 96);
    element.dispatchEvent(new Event("scroll"));
  });
  await expect(jumpToLatest).toBeVisible();

  await log.evaluate((element) => {
    const maximum = element.scrollHeight - element.clientHeight;
    element.scrollTop = Math.max(0, maximum - 30);
    element.dispatchEvent(new Event("scroll"));
  });

  await expect.poll(async () => await bottomDistance(log)).toBeLessThanOrEqual(1);
  await expect(jumpToLatest).toBeHidden();
});
