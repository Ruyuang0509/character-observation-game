import { randomBytes } from "node:crypto";

import { expect, test, type Page, type Route } from "@playwright/test";

async function loadExample(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: "載入範例" }).click();
  await expect(page.getByText("範例已載入，可以開始觀察。")).toBeVisible();
}

async function advance(page: Page, ticks: number): Promise<void> {
  await page.evaluate(async (amount) => {
    await window.__cog?.advanceForTest(amount);
    await window.__cog?.flushDecisions();
  }, ticks);
}

async function mockRequestCount(page: Page): Promise<number> {
  return await page.evaluate(() => window.__cog?.providerRequestCount ?? -1);
}

async function fulfillQuotaError(route: Route): Promise<boolean> {
  if (route.request().method() === "OPTIONS") {
    await route.fulfill({
      status: 204,
      headers: {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "POST, OPTIONS",
        "access-control-allow-headers":
          "content-type,x-api-key,anthropic-version,anthropic-dangerous-direct-browser-access",
      },
    });
    return false;
  }
  await route.fulfill({
    status: 402,
    contentType: "application/json",
    headers: {
      "access-control-allow-origin": "*",
      "access-control-expose-headers": "*",
      "request-id": "req_acceptance9quota",
    },
    body: JSON.stringify({
      error: {
        type: "billing_error",
        message: "spending limit reached",
      },
    }),
  });
  return true;
}

test("驗收 9：五次呼叫預算會阻擋第六次", async ({ page }) => {
  await loadExample(page);
  await page.getByLabel("呼叫次數").fill("5");
  await advance(page, 3_600);

  await expect(page.getByRole("alert")).toContainText("呼叫次數預算已用完");
  expect(await mockRequestCount(page)).toBe(5);
  await advance(page, 3_600);
  expect(await mockRequestCount(page)).toBe(5);
});

test("驗收 9：模擬供應商額度錯誤立即停止，之後不再呼叫供應商", async ({ page }) => {
  await loadExample(page);
  await page.getByLabel("模擬模式").selectOption("quota");
  await page.waitForTimeout(50);
  await advance(page, 1_200);

  await expect(page.getByRole("alert")).toContainText("額度已用盡");
  const stoppedAt = await mockRequestCount(page);
  expect(stoppedAt).toBeGreaterThan(0);
  await advance(page, 2_400);
  expect(await mockRequestCount(page)).toBe(stoppedAt);
});

test("Anthropic fetch 轉接器：額度錯誤立即停止，之後不再呼叫供應商", async ({ page, context }) => {
  let providerRequests = 0;
  await context.route("https://api.anthropic.com/v1/messages", async (route) => {
    if (await fulfillQuotaError(route)) providerRequests += 1;
  });

  await page.goto("/");
  await page.getByLabel("供應商").selectOption("anthropic");
  await page.waitForTimeout(50);
  await page.getByLabel("Claude API 金鑰")
    .fill("sk-ant-CANARY-" + randomBytes(16).toString("hex"));
  await page.getByRole("button", { name: "載入範例" }).click();
  await expect(page.getByText("範例已載入，可以開始觀察。")).toBeVisible();
  await advance(page, 1_200);

  await expect(page.getByRole("alert")).toContainText("額度已用盡");
  expect(providerRequests).toBeGreaterThan(0);
  const stoppedAt = providerRequests;
  await advance(page, 2_400);
  expect(providerRequests).toBe(stoppedAt);
});

for (const scenario of [
  {
    mode: "timeout",
    message: "連續三個決策逾時",
    label: "連續逾時",
  },
  {
    mode: "refusal",
    message: "十分鐘內拒答三次",
    label: "連續拒答",
  },
] as const) {
  test(`驗收 9：${scenario.label}會暫停，之後不再呼叫供應商`, async ({ page }) => {
    await loadExample(page);
    await page.getByLabel("模擬模式").selectOption(scenario.mode);
    await page.waitForTimeout(50);
    await advance(page, 3_600);

    await expect(page.getByRole("alert")).toContainText(scenario.message);
    const stoppedAt = await mockRequestCount(page);
    expect(stoppedAt).toBeGreaterThanOrEqual(3);
    await advance(page, 3_600);
    expect(await mockRequestCount(page)).toBe(stoppedAt);
  });
}
