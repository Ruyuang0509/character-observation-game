import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type {
  SceneFixtureShape,
  SceneTraceHashShape,
  SnapshotShape,
} from "./debug-surface.js";
import {
  MAP_IMPL_DIR,
  analyzeMapLiveness,
  committedEvents,
  loadMapExample,
  observeApiErrors,
  runSummary,
  writeMapEvidence,
  type MapLivenessReport,
} from "./map-m5-helpers.js";

const TRACE_RUN_MINUTES = 180;

async function setSceneFixture(
  page: Page,
  fixture: SceneFixtureShape,
  expectedFocus: string,
): Promise<void> {
  await page.evaluate((value) => {
    if (window.__cog === undefined) throw new Error("缺少地圖測試介面。");
    window.__cog.setSceneFixtureForTest(value);
  }, fixture);
  const scene = page.locator(".scene-canvas");
  const expectedWeather = fixture.weather === "rain" || fixture.weather === "storm"
    ? "rain"
    : "clear";
  await expect(scene).toHaveAttribute("data-scene-weather", expectedWeather);
  await expect(scene).toHaveAttribute("data-scene-focus", expectedFocus);
  await page.waitForTimeout(80);
}

async function sceneShot(page: Page, fileName: string): Promise<string> {
  await mkdir(MAP_IMPL_DIR, { recursive: true });
  const target = path.join(MAP_IMPL_DIR, fileName);
  await page.locator(".scene-canvas").screenshot({
    path: target,
    animations: "disabled",
  });
  return target;
}

function hashesByPrefix(entries: readonly SceneTraceHashShape[]): ReadonlyMap<number, string> {
  return new Map(entries.map((entry) => [entry.prefixLength, entry.hash]));
}

test("地圖 M5 驗收 14：生活痕跡逐 prefix、seek 與重新載入雜湊一致且零模型呼叫", async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  let nonLocalRequests = 0;
  let decisionRequests = 0;
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
      nonLocalRequests += 1;
      await route.abort("blockedbyclient");
      return;
    }
    if (route.request().method() === "POST" && url.pathname.includes("/decisions")) {
      decisionRequests += 1;
    }
    await route.continue();
  });

  await loadMapExample(page);
  await page.evaluate(async (minutes) => {
    await window.__cog?.advanceForTest(minutes);
    await window.__cog?.flushDecisions();
  }, TRACE_RUN_MINUTES);
  await page.getByRole("button", { name: "儲存" }).click();
  await expect(page.getByText("已儲存目前進度。")).toBeVisible();
  const snapshot = await page.evaluate(() => window.__cog?.lastExport ?? null);
  expect(snapshot).not.toBeNull();
  const saved = snapshot as SnapshotShape;
  expect(saved.events.length).toBeGreaterThan(0);

  const forward = await page.evaluate((value) =>
    window.__cog?.traceHashesForTest(value) ?? [], saved);
  expect(forward).toHaveLength(saved.events.length + 1);
  const seekOrder = forward.map((entry) => entry.prefixLength).reverse();
  const seeked = await page.evaluate(({ value, prefixLengths }) =>
    window.__cog?.traceHashesForTest(value, prefixLengths) ?? [], {
    value: saved,
    prefixLengths: seekOrder,
  });
  const expected = hashesByPrefix(forward);
  expect(seeked.every((entry) => expected.get(entry.prefixLength) === entry.hash)).toBe(true);

  const providerCallsBeforeReplay = await page.evaluate(() =>
    window.__cog?.providerRequestCount ?? -1);
  const decisionRequestsBeforeReplay = decisionRequests;
  await page.getByRole("button", { name: "從頭回放" }).click();
  await expect.poll(async () =>
    await page.evaluate(() => window.__cog?.replayAnimationRunning ?? false),
  ).toBe(true);
  await page.getByRole("button", { name: "跳到結尾" }).click();
  await expect(page.getByText("回放完成，所有狀態雜湊都一致。"))
    .toBeVisible({ timeout: 30_000 });
  expect(await page.evaluate(() => window.__cog?.providerRequestCount ?? -2))
    .toBe(providerCallsBeforeReplay);
  expect(decisionRequests).toBe(decisionRequestsBeforeReplay);

  await page.reload();
  await expect(page.getByText("已接續上次的遊戲局。")).toBeVisible({ timeout: 30_000 });
  const reloaded = await page.evaluate((value) =>
    window.__cog?.traceHashesForTest(value) ?? [], saved);
  expect(reloaded).toEqual(forward);
  expect(await page.evaluate(() => window.__cog?.providerRequestCount ?? -1)).toBe(0);
  expect(decisionRequests).toBe(decisionRequestsBeforeReplay);
  expect(nonLocalRequests).toBe(0);

  await writeMapEvidence("14-replay-trace-hashes.json", {
    eventCount: saved.events.length,
    zeroModelCallsDuringReplayAndReload: true,
    hashes: forward,
  });
});

test("地圖 M5 驗收 19：固定 seed 在 0.5×、1×、4× 各跑 30 遊戲分鐘", async ({ page }) => {
  test.setTimeout(300_000);
  const probe = observeApiErrors(page);
  const reports: MapLivenessReport[] = [];
  try {
    for (const speed of [0.5, 1, 4] as const) {
      await loadMapExample(page);
      const initial = await runSummary(page);
      await page.getByRole("button", { name: `速度 ${speed}×` }).click();
      await expect(page.getByRole("button", { name: `速度 ${speed}×` }))
        .toHaveAttribute("aria-pressed", "true");
      await page.getByRole("button", { name: "開始", exact: true }).click();
      await expect.poll(async () => (await runSummary(page)).sim_tick, {
        timeout: Math.ceil((30 / speed) * 1_000) + 45_000,
        intervals: [250, 500, 1_000],
      }).toBeGreaterThanOrEqual(initial.sim_tick + 30);
      await page.getByRole("button", { name: "暫停" }).click();
      await expect.poll(async () =>
        await page.evaluate(() => window.__cog?.idle ?? false),
      { timeout: 30_000 }).toBe(true);
      const final = await runSummary(page);
      const events = await committedEvents(page);
      await probe.settle();
      const report = analyzeMapLiveness({
        speed,
        startTick: initial.sim_tick,
        endTick: final.sim_tick,
        activeActorIds: initial.state.characters
          .filter((character) => character.status === "active")
          .map((character) => character.character_id),
        events,
        rejectedNoPathCount: probe.noPathCount(initial.run_id),
      });
      reports.push(report);
      console.info(`[地圖 M5] ${speed}×：${JSON.stringify(report)}`);
    }
  } finally {
    probe.dispose();
  }

  await writeMapEvidence("19-deadlock-30m.json", { runs: reports });
  expect(reports).toHaveLength(3);
  for (const report of reports) {
    expect(report.simulatedMinutes).toBeGreaterThanOrEqual(30);
    expect(report.activityStalls).toEqual([]);
    expect(report.tripleSameDoorFailures).toEqual([]);
    expect(report.passed).toBe(true);
  }
});

test("地圖 M5 視覺證據：驗收 11、15、17、20、21、22", async ({ page }) => {
  test.setTimeout(180_000);
  await mkdir(MAP_IMPL_DIR, { recursive: true });
  await page.setViewportSize({ width: 1440, height: 1_000 });
  await loadMapExample(page);
  const artifacts: string[] = [];

  await setSceneFixture(page, {
    simTick: 1_200,
    weather: "rain",
    renderedPositions: {
      chr_xiaoqing: { x: 15, y: 11 },
      chr_azhe: { x: 16, y: 10 },
      chr_wenwen: { x: 17, y: 11 },
    },
    focusTargetId: "obj_tv",
    focusActorId: "chr_xiaoqing",
  }, "loc_living");
  artifacts.push(await sceneShot(page, "11-tv-sightlines-1440.png"));
  await page.locator(".scene-canvas").evaluate((element) => {
    element.style.width = "720px";
  });
  expect((await page.locator(".scene-canvas").boundingBox())?.width).toBeCloseTo(720, 0);
  artifacts.push(await sceneShot(page, "11-tv-sightlines-720-stage.png"));
  await page.locator(".scene-canvas").evaluate((element) => {
    element.style.removeProperty("width");
  });

  await page.waitForTimeout(1_050);
  const lightingMatrix = [
    ["day", 600, "clear"],
    ["day", 600, "rain"],
    ["dusk", 1_080, "clear"],
    ["dusk", 1_080, "rain"],
    ["night", 1_200, "clear"],
    ["night", 1_200, "rain"],
    ["late-night", 1_420, "clear"],
    ["late-night", 1_420, "rain"],
  ] as const;
  for (const [label, simTick, weather] of lightingMatrix) {
    await setSceneFixture(page, {
      simTick,
      weather,
      focusTargetId: "obj_stove",
      focusActorId: "chr_xiaoqing",
    }, "loc_kitchen");
    artifacts.push(await sceneShot(page, `15-lighting-${label}-${weather}.png`));
  }

  await page.waitForTimeout(1_050);
  await setSceneFixture(page, {
    simTick: 600,
    weather: "clear",
    renderedPositions: {
      chr_xiaoqing: { x: 3, y: 2 },
      chr_azhe: { x: 8, y: 2 },
      chr_wenwen: { x: 14, y: 2 },
    },
    focusTargetId: "obj_desk_xiaoqing",
    focusActorId: "chr_xiaoqing",
  }, "loc_room_xiaoqing");
  artifacts.push(await sceneShot(page, "17-character-contrast-and-name-tag.png"));

  const scene = page.locator(".scene-canvas");
  const graphicsCount = Number(await scene.getAttribute("data-scene-dynamic-graphics"));
  const graphicsLimit = Number(await scene.getAttribute("data-scene-dynamic-graphics-limit"));
  expect(graphicsCount).toBeLessThanOrEqual(graphicsLimit);
  await expect(scene).toHaveAttribute("data-scene-static-cache-textures", "1");
  artifacts.push(await sceneShot(page, "20-performance-budget-smoke.png"));

  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(scene).toHaveAttribute("data-scene-reduced-motion", "true");
  artifacts.push(await sceneShot(page, "21-reduced-motion.png"));

  const layout = await page.evaluate(() => {
    const sceneElement = document.querySelector<HTMLElement>(".scene-canvas");
    const sideElement = document.querySelector<HTMLElement>(".side-panel");
    return {
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      sceneArea: sceneElement === null
        ? 0
        : sceneElement.getBoundingClientRect().width * sceneElement.getBoundingClientRect().height,
      sideArea: sideElement === null
        ? 0
        : sideElement.getBoundingClientRect().width * sideElement.getBoundingClientRect().height,
    };
  });
  expect(layout.documentWidth).toBeLessThanOrEqual(layout.viewportWidth);
  expect(layout.sceneArea).toBeGreaterThan(layout.sideArea);
  const implementationLayout = path.join(MAP_IMPL_DIR, "22-layout-implementation-1440.png");
  await page.screenshot({ path: implementationLayout, fullPage: true, animations: "disabled" });
  artifacts.push(implementationLayout);

  const root = path.resolve(import.meta.dirname, "../../..");
  const mockup = await readFile(path.join(root, "docs", "ux", "map", "map-mockup.html"), "utf8");
  await page.setContent(mockup, { waitUntil: "load" });
  for (const label of ["白天", "傍晚", "雨夜"]) {
    await expect(page.getByRole("button", { name: label, exact: true })).toBeVisible();
  }
  const controls = path.join(MAP_IMPL_DIR, "22-reference-lighting-controls.png");
  await page.screenshot({ path: controls, fullPage: true, animations: "disabled" });
  artifacts.push(controls);

  await writeMapEvidence("m5-visual-manifest.json", {
    generatedAt: new Date().toISOString(),
    checks: [11, 15, 17, 20, 21, 22],
    artifacts: artifacts.map((artifact) => path.basename(artifact)),
    automated: {
      lightingMatrix: 8,
      dynamicGraphics: { count: graphicsCount, limit: graphicsLimit },
      staticCacheTextures: 1,
      horizontalOverflowAt1440: false,
      referenceLightingLabels: ["白天", "傍晚", "雨夜"],
    },
    manualRemainders: [
      "驗收 11 的實際視線判讀仍需人工看圖。",
      "驗收 20 的中階筆電 30 分鐘、draw calls 與背景分頁需協調者實機量測。",
      "驗收 21 的資訊完整性需搭配作業系統 reduced-motion 實機確認。",
      "驗收 22 的最亮元素判讀需人工看圖。",
    ],
  });
});
