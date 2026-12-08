import { parentPort, workerData } from "node:worker_threads";

interface WorkerInput {
  readonly startTicks: readonly number[];
}

try {
  const { collectSchedulerRows } = await import("./persona-request-scheduler-harness.js");
  const input = workerData as WorkerInput;
  const rows = await collectSchedulerRows(input.startTicks);
  parentPort?.postMessage({ kind: "success", rows });
} catch (error) {
  parentPort?.postMessage({
    kind: "error",
    message: error instanceof Error ? error.stack ?? error.message : String(error),
  });
}
