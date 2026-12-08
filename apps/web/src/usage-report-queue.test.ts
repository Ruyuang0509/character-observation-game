import { describe, expect, it, vi } from "vitest";

import { UsageReportQueue } from "./usage-report-queue.js";

class MemoryStorage {
  readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }
}

describe("UsageReportQueue", () => {
  it("退避期間有較新累積值時只保留並重送最新報告", async () => {
    let releaseBackoff = (): void => undefined;
    let markBackoffStarted = (): void => undefined;
    const backoffGate = new Promise<void>((resolve) => { releaseBackoff = resolve; });
    const backoffStarted = new Promise<void>((resolve) => { markBackoffStarted = resolve; });
    const sent: number[] = [];
    const queue = new UsageReportQueue({
      storage: new MemoryStorage(),
      send: async (report) => {
        sent.push(report.calls);
        if (sent.length === 1) throw new Error("offline");
      },
      delay: async () => {
        markBackoffStarted();
        await backoffGate;
      },
    });
    const target = { runId: "run_latest", lockEpoch: 2 };
    queue.queue({ calls: 1, input_tokens: 100, output_tokens: 20 }, target);
    await backoffStarted;

    queue.queue({ calls: 2, input_tokens: 220, output_tokens: 50 }, target);
    releaseBackoff();

    expect(await queue.flush(target.runId)).toBe(true);
    expect(sent).toEqual([1, 2]);
  });

  it("失敗時以退避重試，reload 後以未送達累積值覆蓋較低摘要再同步", async () => {
    const storage = new MemoryStorage();
    const waits: number[] = [];
    const failedSend = vi.fn(async () => { throw new Error("offline"); });
    const firstQueue = new UsageReportQueue({
      storage,
      send: failedSend,
      delay: async (milliseconds) => { waits.push(milliseconds); },
    });
    firstQueue.queue({ calls: 4, input_tokens: 400, output_tokens: 80 }, {
      runId: "run_reload",
      lockEpoch: 4,
    });

    expect(await firstQueue.flush("run_reload")).toBe(false);
    expect(failedSend).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([250, 500]);

    const restoredSends: unknown[] = [];
    const reloadedQueue = new UsageReportQueue({
      storage,
      send: async (report, target) => { restoredSends.push({ report, target }); },
      delay: async () => undefined,
    });
    const restored = reloadedQueue.restore(
      { runId: "run_reload", lockEpoch: 5 },
      {
        schema_version: "cog.v1",
        calls: 2,
        input_tokens: 200,
        output_tokens: 40,
      },
    );

    expect(restored).toMatchObject({ calls: 4, input_tokens: 400, output_tokens: 80 });
    expect(await reloadedQueue.flush("run_reload")).toBe(true);
    expect(restoredSends).toEqual([{
      report: { calls: 4, input_tokens: 400, output_tokens: 80 },
      target: { runId: "run_reload", lockEpoch: 5 },
    }]);
    expect(storage.values.size).toBe(0);
  });
});
