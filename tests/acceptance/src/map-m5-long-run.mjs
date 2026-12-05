import { spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { chromium } from "@playwright/test";
import { createServer as createViteServer } from "vite";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const ARTIFACT_DIR = path.join(ROOT, "docs", "ux", "map", "_check", "impl");
const DATABASE = path.join(ROOT, "tests", "acceptance", ".map-m5-long-run.sqlite");
const DATABASE_FILES = [DATABASE, DATABASE + "-wal", DATABASE + "-shm"];
const GAME_PORT = Number(process.env.COG_MAP_LONG_RUN_GAME_PORT ?? 8_792);
const WEB_PORT = Number(process.env.COG_MAP_LONG_RUN_WEB_PORT ?? 5_176);
const TYPESCRIPT_LOADER = pathToFileURL(
  path.join(ROOT, "apps", "server", "scripts", "typescript-loader.mjs"),
).href;
const LOADER_READY_ENV = "COG_MAP_LONG_RUN_TYPESCRIPT_LOADER_READY";
const SEED = "5f2c9a7e13b40d68";
const DOORS = new Map([
  ["2,4", "d_xq"], ["7,4", "d_az"], ["12,4", "d_ww"], ["17,4", "d_bath"],
  ["2,7", "d_genkan"], ["7,7", "d_kitchen"], ["15,7", "d_living"],
  ["4,9", "d_gk"], ["11,9", "d_kl"], ["1,11", "d_front"],
]);

function argumentValue(name) {
  const inline = process.argv.find((entry) => entry.startsWith(name + "="));
  if (inline !== undefined) return inline.slice(name.length + 1);
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

function positiveNumber(name, value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} 必須是大於 0 的數字。`);
  }
  return parsed;
}

function durationMilliseconds() {
  const minutes = argumentValue("--duration-minutes");
  const hours = argumentValue("--duration-hours");
  if (minutes !== undefined && hours !== undefined) {
    throw new Error("--duration-minutes 與 --duration-hours 只能擇一。");
  }
  if (minutes !== undefined) return positiveNumber("--duration-minutes", minutes) * 60_000;
  return positiveNumber("--duration-hours", hours ?? "8") * 3_600_000;
}

async function relaunchWithTypescriptLoader() {
  const child = spawn(process.execPath, [
    "--experimental-strip-types",
    "--experimental-loader",
    TYPESCRIPT_LOADER,
    fileURLToPath(import.meta.url),
    ...process.argv.slice(2),
  ], {
    cwd: ROOT,
    env: {
      ...process.env,
      [LOADER_READY_ENV]: "1",
    },
    stdio: "inherit",
  });
  const exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      resolve(code ?? (signal === null ? 0 : 1));
    });
  });
  if (exitCode !== 0) process.exitCode = exitCode;
}

function positionKey(value) {
  return value !== null && typeof value === "object"
    && Number.isInteger(value.x) && Number.isInteger(value.y)
    ? `${value.x},${value.y}`
    : undefined;
}

function doorForFailure(interrupted, starts) {
  const started = (interrupted.cause_event_ids ?? [])
    .map((id) => starts.get(id))
    .find((entry) => entry !== undefined);
  if (!Array.isArray(started?.payload?.path)) return undefined;
  const path = started.payload.path.map(positionKey);
  const failure = positionKey(interrupted.payload?.position);
  let failureIndex = failure === undefined ? 0 : path.lastIndexOf(failure);
  if (failureIndex < 0) failureIndex = 0;
  return path.flatMap((key, index) => {
    const doorId = DOORS.get(key);
    return doorId === undefined ? [] : [{ doorId, distance: Math.abs(index - failureIndex) }];
  }).sort((left, right) => left.distance - right.distance)[0]?.doorId;
}

function activityStalls(events, actorIds, startTick, endTick) {
  const terminations = new Map();
  for (const event of events) {
    if (event.type !== "action_completed" && event.type !== "action_interrupted") continue;
    for (const causeId of event.cause_event_ids ?? []) {
      terminations.set(causeId, Math.min(terminations.get(causeId) ?? event.tick, event.tick));
    }
  }
  const stalls = [];
  for (const actorId of actorIds) {
    const starts = events.filter((event) =>
      event.actor_id === actorId && event.type === "action_started" && event.tick <= endTick);
    let coveredUntil = startTick + 30;
    for (const started of starts) {
      if (started.tick > coveredUntil) {
        stalls.push({ actorId, uncoveredFromTick: coveredUntil, nextProgressTick: started.tick });
      }
      const scheduledEnd = Number.isSafeInteger(started.payload?.end_tick)
        ? started.payload.end_tick
        : started.tick;
      const actualEnd = Math.min(
        endTick,
        scheduledEnd,
        terminations.get(started.event_id) ?? scheduledEnd,
      );
      coveredUntil = Math.max(coveredUntil, actualEnd + 30);
    }
    if (endTick > coveredUntil) {
      stalls.push({ actorId, uncoveredFromTick: coveredUntil, nextProgressTick: endTick });
    }
  }
  return stalls;
}

function analyze({ events, startTick, endTick, actorIds, rejectedNoPathCount, speed }) {
  const starts = new Map(events
    .filter((event) => event.type === "action_started")
    .map((event) => [event.event_id, event]));
  const interrupted = events.filter((event) => event.type === "action_interrupted");
  const interruptedNoPath = interrupted.filter((event) => event.payload?.reason === "NO_PATH");
  const streaks = new Map();
  const triples = [];
  for (const event of events) {
    if (event.actor_id === null
        || (event.type !== "action_completed" && event.type !== "action_interrupted")) continue;
    if (event.type !== "action_interrupted" || event.payload?.reason !== "NO_PATH") {
      streaks.delete(event.actor_id);
      continue;
    }
    const doorId = doorForFailure(event, starts);
    if (doorId === undefined) {
      streaks.delete(event.actor_id);
      continue;
    }
    const previous = streaks.get(event.actor_id);
    const count = previous?.doorId === doorId ? previous.count + 1 : 1;
    streaks.set(event.actor_id, { doorId, count });
    if (count === 3) {
      triples.push({
        actorId: event.actor_id,
        doorId,
        seq: event.seq,
        tick: event.tick,
        streak: count,
      });
    }
  }
  const stalls = activityStalls(events, actorIds, startTick, endTick);
  return {
    seed: SEED,
    speed,
    startTick,
    endTick,
    simulatedMinutes: endTick - startTick,
    eventCount: events.length,
    noPath: {
      rejectedProposals: rejectedNoPathCount,
      interruptedActions: interruptedNoPath.length,
      total: rejectedNoPathCount + interruptedNoPath.length,
    },
    actionInterrupted: interrupted.length,
    activityStalls: stalls,
    tripleSameDoorFailures: triples,
    passed: stalls.length === 0 && triples.length === 0,
  };
}

async function summary(page) {
  return await page.evaluate(async () => {
    const runId = window.__cog?.currentRunId;
    if (runId === undefined || runId === null) throw new Error("目前沒有遊戲局。");
    const response = await fetch(`/v1/runs/${runId}`);
    if (!response.ok) throw new Error(`讀取遊戲局摘要失敗：HTTP ${response.status}`);
    return await response.json();
  });
}

async function allEvents(page) {
  return await page.evaluate(async () => {
    const runId = window.__cog?.currentRunId;
    if (runId === undefined || runId === null) throw new Error("目前沒有遊戲局。");
    const events = [];
    let afterSeq = 0;
    while (true) {
      const response = await fetch(`/v1/runs/${runId}/events?after_seq=${afterSeq}&limit=500`);
      if (!response.ok) throw new Error(`讀取事件失敗：HTTP ${response.status}`);
      const body = await response.json();
      events.push(...body.events);
      if (body.events.length < 500) return events;
      if (body.next_after_seq <= afterSeq) throw new Error("事件分頁沒有向前推進。");
      afterSeq = body.next_after_seq;
    }
  });
}

if (process.env[LOADER_READY_ENV] !== "1") {
  await relaunchWithTypescriptLoader();
} else {
  const { createServer: createGameServer } = await import("@cog/server");
  const durationMs = durationMilliseconds();
  const speed = positiveNumber("--speed", argumentValue("--speed") ?? "4");
  if (![0.5, 1, 2, 4].includes(speed)) throw new Error("--speed 必須是 0.5、1、2 或 4。");

  await mkdir(ARTIFACT_DIR, { recursive: true });
  await Promise.all(DATABASE_FILES.map(async (file) => { await rm(file, { force: true }); }));

  let game;
  let web;
  let browser;
  const startedAt = new Date();
  try {
    game = await createGameServer({ databasePath: DATABASE });
    await game.listen({ host: "127.0.0.1", port: GAME_PORT });
    web = await createViteServer({
    root: path.join(ROOT, "apps", "web"),
    configFile: false,
    server: {
      host: "127.0.0.1",
      port: WEB_PORT,
      strictPort: true,
      proxy: {
        "/v1": { target: `http://127.0.0.1:${GAME_PORT}`, changeOrigin: true },
      },
    },
  });
    await web.listen();
    const channel = process.env.COG_PLAYWRIGHT_CHANNEL ?? "chrome";
    browser = await chromium.launch({
    headless: true,
    ...(channel === "bundled" ? {} : { channel }),
  });
    const context = await browser.newContext({ viewport: { width: 1_440, height: 900 } });
    let nonLocalRequests = 0;
    await context.route("**/*", async (route) => {
    const host = new URL(route.request().url()).hostname;
    if (host !== "127.0.0.1" && host !== "localhost") {
      nonLocalRequests += 1;
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
    });
    const page = await context.newPage();
    const pageErrors = [];
    const consoleErrors = [];
    const rejectedCodes = [];
    const responseReads = [];
    page.on("pageerror", (error) => { pageErrors.push(error.message); });
    page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("response", (response) => {
    if (response.status() < 400 || !new URL(response.url()).pathname.startsWith("/v1/")) return;
    responseReads.push(response.json().then((body) => {
      if (typeof body?.error?.code === "string") rejectedCodes.push(body.error.code);
    }).catch(() => undefined));
    });

    await page.goto(`http://127.0.0.1:${WEB_PORT}/`);
    await page.getByRole("button", { name: "載入範例" }).click();
    await page.getByText("範例已載入，可以開始觀察。").waitFor();
    const initial = await summary(page);
    await page.getByRole("button", { name: `速度 ${speed}×` }).click();
    await page.getByRole("button", { name: "開始", exact: true }).click();
    const deadline = Date.now() + durationMs;
    while (Date.now() < deadline) {
      await page.waitForTimeout(Math.min(30_000, deadline - Date.now()));
      const progress = await summary(page);
      const elapsedMinutes = (Date.now() - startedAt.getTime()) / 60_000;
      console.info(`[M5 long-run] wall=${elapsedMinutes.toFixed(1)}m sim=${progress.sim_tick - initial.sim_tick}m events=${progress.event_count}`);
    }
    await page.getByRole("button", { name: "暫停" }).click();
    await page.waitForFunction(() => window.__cog?.idle === true, undefined, { timeout: 30_000 });
    const final = await summary(page);
    const events = await allEvents(page);
    await Promise.all(responseReads);
    const report = analyze({
    events,
    startTick: initial.sim_tick,
    endTick: final.sim_tick,
    actorIds: initial.state.characters
      .filter((character) => character.status === "active")
      .map((character) => character.character_id),
    rejectedNoPathCount: rejectedCodes.filter((code) => code === "NO_PATH").length,
    speed,
    });
    const finishedAt = new Date();
    const evidence = {
    requestedWallDurationMs: durationMs,
    actualWallDurationMs: finishedAt.getTime() - startedAt.getTime(),
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    nonLocalRequests,
    pageErrors,
    consoleErrors,
    ...report,
    };
    await page.locator(".scene-canvas").screenshot({
    path: path.join(ARTIFACT_DIR, "19-deadlock-long-run-final.png"),
    animations: "disabled",
    });
    await writeFile(
    path.join(ARTIFACT_DIR, "19-deadlock-long-run.json"),
    JSON.stringify(evidence, null, 2) + "\n",
    "utf8",
    );
    console.info(JSON.stringify(evidence, null, 2));
    if (!report.passed || nonLocalRequests !== 0 || pageErrors.length > 0) process.exitCode = 1;
    await context.close();
  } finally {
    if (browser !== undefined) await browser.close();
    if (web !== undefined) await web.close();
    if (game !== undefined) await game.close();
    await Promise.all(DATABASE_FILES.map(async (file) => { await rm(file, { force: true }); }));
  }
}
