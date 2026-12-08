import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { expect, type Page, type Response } from "@playwright/test";

import type { EventShape } from "./debug-surface.js";

const ROOT = path.resolve(import.meta.dirname, "../../..");
export const MAP_IMPL_DIR = path.join(ROOT, "docs", "ux", "map", "_check", "impl");

const DOORS: ReadonlyMap<string, string> = new Map([
  ["2,4", "d_xq"],
  ["7,4", "d_az"],
  ["12,4", "d_ww"],
  ["17,4", "d_bath"],
  ["2,7", "d_genkan"],
  ["7,7", "d_kitchen"],
  ["15,7", "d_living"],
  ["4,9", "d_gk"],
  ["11,9", "d_kl"],
  ["1,11", "d_front"],
] as const);

export interface RunSummaryShape {
  readonly run_id: string;
  readonly sim_tick: number;
  readonly event_count: number;
  readonly state: {
    readonly characters: readonly {
      readonly character_id: string;
      readonly status: string;
    }[];
  };
}

export interface ActivityStall {
  readonly actorId: string;
  readonly uncoveredFromTick: number;
  readonly nextProgressTick: number;
}

export interface DoorFailure {
  readonly actorId: string;
  readonly doorId: string;
  readonly seq: number;
  readonly tick: number;
  readonly streak: number;
}

export interface MapLivenessReport {
  readonly seed: "5f2c9a7e13b40d68";
  readonly speed: number;
  readonly startTick: number;
  readonly endTick: number;
  readonly simulatedMinutes: number;
  readonly eventCount: number;
  readonly noPath: {
    readonly rejectedProposals: number;
    readonly interruptedActions: number;
    readonly total: number;
  };
  readonly actionInterrupted: number;
  readonly activityStalls: readonly ActivityStall[];
  readonly tripleSameDoorFailures: readonly DoorFailure[];
  readonly passed: boolean;
}

export async function loadMapExample(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: "載入範例" }).click();
  await expect(page.getByText("範例已載入，可以開始觀察。")).toBeVisible();
  await expect.poll(async () =>
    await page.evaluate(() => window.__cog?.currentRunId ?? null),
  ).not.toBeNull();
}

export async function runSummary(page: Page): Promise<RunSummaryShape> {
  return await page.evaluate(async () => {
    const runId = window.__cog?.currentRunId;
    if (runId === undefined || runId === null) throw new Error("目前沒有遊戲局。");
    const response = await fetch(`/v1/runs/${runId}`);
    if (!response.ok) throw new Error(`讀取遊戲局摘要失敗：HTTP ${response.status}`);
    return await response.json() as RunSummaryShape;
  });
}

export async function committedEvents(page: Page): Promise<EventShape[]> {
  return await page.evaluate(async () => {
    const runId = window.__cog?.currentRunId;
    if (runId === undefined || runId === null) throw new Error("目前沒有遊戲局。");
    const events: EventShape[] = [];
    let afterSeq = 0;
    while (true) {
      const response = await fetch(`/v1/runs/${runId}/events?after_seq=${afterSeq}&limit=500`);
      if (!response.ok) throw new Error(`讀取事件失敗：HTTP ${response.status}`);
      const body = await response.json() as {
        events: EventShape[];
        next_after_seq: number;
      };
      events.push(...body.events);
      if (body.events.length < 500) return events;
      if (body.next_after_seq <= afterSeq) throw new Error("事件分頁沒有向前推進。");
      afterSeq = body.next_after_seq;
    }
  });
}

export interface ApiErrorProbe {
  readonly noPathCount: (runId: string) => number;
  readonly settle: () => Promise<void>;
  readonly dispose: () => void;
}

export function observeApiErrors(page: Page): ApiErrorProbe {
  const entries: Array<{ runId: string; code: string }> = [];
  const pending: Promise<void>[] = [];
  const listener = (response: Response): void => {
    if (response.status() < 400) return;
    const url = new URL(response.url());
    const match = /^\/v1\/runs\/([^/]+)/u.exec(url.pathname);
    if (match?.[1] === undefined) return;
    const runId = match[1];
    pending.push(response.json().then((body: unknown) => {
      if (typeof body !== "object" || body === null) return;
      const error = (body as Record<string, unknown>)["error"];
      if (typeof error !== "object" || error === null) return;
      const code = (error as Record<string, unknown>)["code"];
      if (typeof code === "string") entries.push({ runId, code });
    }).catch(() => undefined));
  };
  page.on("response", listener);
  return {
    noPathCount: (runId) => entries.filter((entry) =>
      entry.runId === runId && entry.code === "NO_PATH").length,
    settle: async () => { await Promise.all(pending); },
    dispose: () => { page.off("response", listener); },
  };
}

function integerPayload(event: EventShape, key: string): number | undefined {
  const value = event.payload[key];
  return Number.isSafeInteger(value) ? value as number : undefined;
}

function positionKey(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const position = value as Record<string, unknown>;
  return Number.isInteger(position["x"]) && Number.isInteger(position["y"])
    ? String(position["x"]) + "," + String(position["y"])
    : undefined;
}

function doorForFailure(
  interrupted: EventShape,
  starts: ReadonlyMap<string, EventShape>,
): string | undefined {
  const causeIds = interrupted.cause_event_ids;
  const started = causeIds.map((id) => starts.get(id)).find((entry) => entry !== undefined);
  const pathValue = started?.payload["path"];
  if (!Array.isArray(pathValue)) return undefined;
  const path = pathValue.map(positionKey);
  const failureKey = positionKey(interrupted.payload["position"]);
  let failureIndex = failureKey === undefined ? 0 : path.lastIndexOf(failureKey);
  if (failureIndex < 0) failureIndex = 0;
  const candidates = path.flatMap((key, index) => {
    const doorId = key === undefined ? undefined : DOORS.get(key);
    return doorId === undefined ? [] : [{ doorId, distance: Math.abs(index - failureIndex) }];
  });
  candidates.sort((left, right) => left.distance - right.distance);
  return candidates[0]?.doorId;
}

function activityStalls(
  events: readonly EventShape[],
  actorIds: readonly string[],
  startTick: number,
  endTick: number,
): ActivityStall[] {
  const terminations = new Map<string, number>();
  for (const event of events) {
    if (event.type !== "action_completed" && event.type !== "action_interrupted") continue;
    const causeIds = event.cause_event_ids;
    for (const causeId of causeIds) {
      terminations.set(causeId, Math.min(terminations.get(causeId) ?? event.tick, event.tick));
    }
  }
  const stalls: ActivityStall[] = [];
  for (const actorId of actorIds) {
    const starts = events.filter((event) =>
      event.actor_id === actorId && event.type === "action_started" && event.tick <= endTick);
    let coveredUntil = startTick + 30;
    for (const started of starts) {
      if (started.tick > coveredUntil) {
        stalls.push({
          actorId,
          uncoveredFromTick: coveredUntil,
          nextProgressTick: started.tick,
        });
      }
      const scheduledEnd = integerPayload(started, "end_tick") ?? started.tick;
      const actualEnd = Math.min(
        endTick,
        scheduledEnd,
        terminations.get(started.event_id) ?? scheduledEnd,
      );
      coveredUntil = Math.max(coveredUntil, actualEnd + 30);
    }
    if (endTick > coveredUntil) {
      stalls.push({
        actorId,
        uncoveredFromTick: coveredUntil,
        nextProgressTick: endTick,
      });
    }
  }
  return stalls;
}

export function analyzeMapLiveness(options: {
  readonly speed: number;
  readonly startTick: number;
  readonly endTick: number;
  readonly activeActorIds: readonly string[];
  readonly events: readonly EventShape[];
  readonly rejectedNoPathCount: number;
}): MapLivenessReport {
  const starts = new Map(options.events
    .filter((event) => event.type === "action_started")
    .map((event) => [event.event_id, event]));
  const interrupted = options.events.filter((event) => event.type === "action_interrupted");
  const noPathInterrupted = interrupted.filter((event) => event.payload["reason"] === "NO_PATH");
  const streaks = new Map<string, { doorId: string; count: number }>();
  const triples: DoorFailure[] = [];
  for (const event of options.events) {
    if (event.actor_id === null
        || (event.type !== "action_completed" && event.type !== "action_interrupted")) continue;
    if (event.type !== "action_interrupted" || event.payload["reason"] !== "NO_PATH") {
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
  const stalls = activityStalls(
    options.events,
    options.activeActorIds,
    options.startTick,
    options.endTick,
  );
  return {
    seed: "5f2c9a7e13b40d68",
    speed: options.speed,
    startTick: options.startTick,
    endTick: options.endTick,
    simulatedMinutes: options.endTick - options.startTick,
    eventCount: options.events.length,
    noPath: {
      rejectedProposals: options.rejectedNoPathCount,
      interruptedActions: noPathInterrupted.length,
      total: options.rejectedNoPathCount + noPathInterrupted.length,
    },
    actionInterrupted: interrupted.length,
    activityStalls: stalls,
    tripleSameDoorFailures: triples,
    passed: stalls.length === 0 && triples.length === 0,
  };
}

export async function writeMapEvidence(fileName: string, value: unknown): Promise<string> {
  await mkdir(MAP_IMPL_DIR, { recursive: true });
  const target = path.join(MAP_IMPL_DIR, fileName);
  await writeFile(target, JSON.stringify(value, null, 2) + "\n", "utf8");
  return target;
}
