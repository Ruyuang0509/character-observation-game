import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { expect, test, type BrowserContext, type Page, type Route } from "@playwright/test";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const DATABASE_FILES = [
  path.join(ROOT, "tests", "acceptance", ".playwright.sqlite"),
  path.join(ROOT, "tests", "acceptance", ".playwright.sqlite-wal"),
  path.join(ROOT, "tests", "acceptance", ".playwright.sqlite-shm"),
] as const;
const ACCESS_LOG = path.join(
  ROOT,
  "tests",
  "acceptance",
  "test-results",
  "playwright-access.log",
);
const APPLICATION_LOG = path.join(
  ROOT,
  "tests",
  "acceptance",
  "test-results",
  "playwright-application.log",
);

const WAIT_OUTPUT = {
  action_type: "wait",
  target_id: "none",
  affordance_id: "none",
  item_id: "none",
  item_mode: "none",
  utterance: "",
  tone: "none",
  share_fact_id: "none",
  wait_minutes: 5,
  intent: "先觀察一下周遭的情況",
  appraisal: { target_id: "none", feeling: "none" },
  desired_but_unavailable: "",
} as const;

async function readIfPresent(file: string): Promise<Buffer> {
  try {
    return await readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return Buffer.alloc(0);
    throw error;
  }
}

function canaryHits(haystack: string | Buffer, canary: string): number {
  const text = typeof haystack === "string" ? haystack : haystack.toString("latin1");
  let hits = 0;
  let offset = 0;
  while (true) {
    const found = text.indexOf(canary, offset);
    if (found < 0) return hits;
    hits += 1;
    offset = found + canary.length;
  }
}

async function fulfillProbe(route: Route, canary: string): Promise<boolean> {
  const request = route.request();
  if (request.method() === "OPTIONS") {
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
  const accepted = request.headers()["x-api-key"] === canary;
  await route.fulfill({
    status: accepted ? 200 : 401,
    contentType: "application/json",
    headers: {
      "access-control-allow-origin": "*",
      "access-control-expose-headers": "*",
      "request-id": "req_acceptance2probe",
    },
    body: JSON.stringify(accepted
      ? {
          stop_reason: "end_turn",
          content: [{ type: "text", text: JSON.stringify(WAIT_OUTPUT) }],
          usage: {
            input_tokens: 20,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            output_tokens: 10,
          },
        }
      : { error: { type: "authentication_error", message: "probe rejected" } }),
  });
  return accepted;
}

async function browserStorageDump(page: Page): Promise<string> {
  return await page.evaluate(async () => {
    const dump: unknown[] = [];
    for (const [name, storage] of [
      ["localStorage", localStorage],
      ["sessionStorage", sessionStorage],
    ] as const) {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        dump.push([name, key, key === null ? null : storage.getItem(key)]);
      }
    }

    const databases = await indexedDB.databases();
    for (const entry of databases) {
      if (entry.name === undefined) continue;
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(entry.name as string);
        request.onsuccess = () => { resolve(request.result); };
        request.onerror = () => { reject(request.error); };
      });
      const stores = [...database.objectStoreNames];
      if (stores.length > 0) {
        await new Promise<void>((resolve, reject) => {
          const transaction = database.transaction(stores, "readonly");
          transaction.oncomplete = () => { resolve(); };
          transaction.onerror = () => { reject(transaction.error); };
          for (const storeName of stores) {
            const cursorRequest = transaction.objectStore(storeName).openCursor();
            cursorRequest.onsuccess = () => {
              const cursor = cursorRequest.result;
              if (cursor === null) return;
              dump.push(["indexedDB", entry.name, storeName, cursor.key, cursor.value]);
              cursor.continue();
            };
          }
        });
      }
      database.close();
    }
    return JSON.stringify(dump);
  });
}

async function cookieDump(context: BrowserContext): Promise<string> {
  return JSON.stringify(await context.cookies());
}

async function usageQueueContainsOnlyNumbers(page: Page): Promise<boolean> {
  return await page.evaluate(() => {
    const allowed = new Set([
      "calls",
      "input_tokens",
      "output_tokens",
      "cache_read_input_tokens",
      "cache_write_input_tokens",
    ]);
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key === null || !key.startsWith("cog.pending-usage.")) continue;
      const raw = localStorage.getItem(key);
      if (raw === null) return false;
      const value = JSON.parse(raw) as Record<string, unknown>;
      if (Object.keys(value).some((field) => !allowed.has(field))) return false;
      if (Object.values(value).some((field) =>
        typeof field !== "number" || !Number.isFinite(field) || field < 0
      )) return false;
    }
    return true;
  });
}

test("驗收 2：金鑰探針只送往模擬 Anthropic 端點", async ({ page, context }) => {
  const canary = "sk-ant-CANARY-" + randomBytes(16).toString("hex");
  let acceptedProbeRequests = 0;
  let rejectedProbeRequests = 0;
  let gameBackendCanaryHits = 0;

  await context.route("https://api.anthropic.com/v1/messages", async (route) => {
    const accepted = await fulfillProbe(route, canary);
    if (route.request().method() !== "POST") return;
    if (accepted) acceptedProbeRequests += 1;
    else rejectedProbeRequests += 1;
  });
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      (url.hostname === "127.0.0.1" || url.hostname === "localhost") &&
      (url.pathname === "/v1" || url.pathname.startsWith("/v1/"))
    ) {
      gameBackendCanaryHits += canaryHits(JSON.stringify(request.headers()), canary);
      gameBackendCanaryHits += canaryHits(request.postData() ?? "", canary);
    }
    await route.fallback();
  });

  await page.goto("/");
  await page.getByLabel("供應商").selectOption("anthropic");
  await page.waitForTimeout(50);
  await page.getByLabel("Claude API 金鑰").fill(canary);
  await page.getByRole("button", { name: "載入範例" }).click();
  await expect(page.getByText("範例已載入，可以開始觀察。")).toBeVisible();
  await page.evaluate(async () => {
    await window.__cog?.advanceForTest(1_200);
    await window.__cog?.flushDecisions();
  });
  await expect.poll(() => acceptedProbeRequests).toBeGreaterThan(0);
  expect(rejectedProbeRequests).toBe(0);

  await page.getByRole("button", { name: "暫停" }).click();
  await page.getByRole("button", { name: "儲存" }).click();
  await expect(page.getByText("已儲存目前進度。")).toBeVisible();
  const exportedSave = JSON.stringify(await page.evaluate(() => window.__cog?.lastExport ?? null));
  expect(exportedSave).not.toBe("null");
  expect(await usageQueueContainsOnlyNumbers(page)).toBe(true);

  const originalApplicationLog = await readIfPresent(APPLICATION_LOG);
  await writeFile(
    APPLICATION_LOG,
    Buffer.concat([originalApplicationLog, Buffer.from(JSON.stringify({ positive_control: canary }) + "\n")]),
  );
  expect(canaryHits(await readIfPresent(APPLICATION_LOG), canary)).toBeGreaterThan(0);
  await writeFile(APPLICATION_LOG, originalApplicationLog);

  const scans = {
    gameBackendRequests: gameBackendCanaryHits,
    backendAccessLog: canaryHits(await readIfPresent(ACCESS_LOG), canary),
    applicationLog: canaryHits(await readIfPresent(APPLICATION_LOG), canary),
    sqlite: (await Promise.all(DATABASE_FILES.map(async (file) =>
      canaryHits(await readIfPresent(file), canary)))).reduce((sum, hits) => sum + hits, 0),
    exportedSave: canaryHits(exportedSave, canary),
    webStorageAndIndexedDb: canaryHits(await browserStorageDump(page), canary),
    cookies: canaryHits(await cookieDump(context), canary),
  };
  expect(scans).toEqual({
    gameBackendRequests: 0,
    backendAccessLog: 0,
    applicationLog: 0,
    sqlite: 0,
    exportedSave: 0,
    webStorageAndIndexedDb: 0,
    cookies: 0,
  });
});
