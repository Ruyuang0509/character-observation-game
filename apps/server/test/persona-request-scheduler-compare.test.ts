import { Worker } from "node:worker_threads";

import { describe, expect, it } from "vitest";

import {
  topSchedulerCauses,
  type SchedulerComparisonRow,
} from "./persona-request-scheduler-harness.js";

declare const console: { table(rows: readonly unknown[]): void };

interface WorkerSuccess {
  readonly kind: "success";
  readonly rows: readonly SchedulerComparisonRow[];
}

interface WorkerFailure {
  readonly kind: "error";
  readonly message: string;
}

const ALL_START_TICKS = Array.from({ length: 24 }, (_, index) => index * 60);
const IS_SMOKE = process.env["PERSONA_SCHEDULER_COMPARE_SMOKE"] === "1";

async function workerRows(startTicks: readonly number[]): Promise<readonly SchedulerComparisonRow[]> {
  const workerUrl = new URL("./persona-request-scheduler-worker.ts", import.meta.url);
  const loaderUrl = new URL("./persona-scheduler-worker-loader.mjs", import.meta.url);
  const registerLoader = "data:text/javascript," + encodeURIComponent(
    `import { register } from "node:module"; register(${JSON.stringify(loaderUrl.href)}, import.meta.url);`,
  );
  return await new Promise<readonly SchedulerComparisonRow[]>((resolve, reject) => {
    const worker = new Worker(workerUrl, {
      workerData: { startTicks },
      execArgv: ["--import", registerLoader],
    });
    let settled = false;
    worker.on("message", (message: WorkerSuccess | WorkerFailure) => {
      settled = true;
      if (message.kind === "success") resolve(message.rows);
      else reject(new Error(message.message));
    });
    worker.on("error", (error) => {
      settled = true;
      reject(error);
    });
    worker.on("exit", (code) => {
      if (!settled && code !== 0) reject(new Error("Scheduler comparison worker exited " + String(code)));
      if (!settled) reject(new Error("Scheduler comparison worker exited without rows."));
    });
  });
}

async function comparisonRows(): Promise<readonly SchedulerComparisonRow[]> {
  if (IS_SMOKE) return await workerRows([0]);
  const shards = Array.from({ length: 6 }, (_, shard) =>
    ALL_START_TICKS.filter((_, index) => index % 6 === shard));
  return (await Promise.all(shards.map(workerRows)))
    .flat()
    .sort((left, right) => left.tick - right.tick);
}

describe("persona real SimulationScheduler comparison", () => {
  it("prints the informational 24-row legacy/persona table without gating it", async () => {
    const rows = await comparisonRows();
    const table = rows.map((row) => ({
      tick: row.tick,
      legacy: row.legacy.total,
      persona: row.persona.total,
      diff: row.persona.total - row.legacy.total,
      topCauses: "legacy[" + topSchedulerCauses(row.legacy) + "] persona[" +
        topSchedulerCauses(row.persona) + "]",
      observed: String(row.legacy.observedStart) + "→" + String(row.legacy.observedEnd) +
        " / " + String(row.persona.observedStart) + "→" + String(row.persona.observedEnd),
    }));
    console.table(table);

    const expectedTicks = IS_SMOKE ? [0] : ALL_START_TICKS;
    expect(rows.map((row) => row.tick)).toEqual(expectedTicks);
    expect(rows.every((row) =>
      row.legacy.observedStart === row.tick &&
      row.persona.observedStart === row.tick &&
      row.legacy.observedEnd === row.tick + 600 &&
      row.persona.observedEnd === row.tick + 600)).toBe(true);
    expect(rows.every((row) =>
      row.legacy.runId === "run_00000000000000000001" &&
      row.persona.runId === "run_00000000000000000001" &&
      row.legacy.stopReason === null &&
      row.persona.stopReason === null)).toBe(true);
  }, 900_000);
});
