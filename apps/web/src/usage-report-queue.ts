import type { UsageReport } from "@cog/contracts";

export type CumulativeUsageReport = Omit<UsageReport, "schema_version">;

export interface UsageReportTarget {
  readonly runId: string;
  readonly lockEpoch: number | null;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface PendingEntry {
  target: UsageReportTarget;
  report: CumulativeUsageReport;
  generation: number;
  flushPromise: Promise<boolean> | null;
}

export interface UsageReportQueueOptions {
  readonly storage: StorageLike;
  readonly send: (report: CumulativeUsageReport, target: UsageReportTarget) => Promise<void>;
  readonly delay?: (milliseconds: number) => Promise<void>;
  readonly maxAttempts?: number;
  readonly initialBackoffMs?: number;
  readonly onSyncFailure?: () => void;
}

const STORAGE_PREFIX = "cog.pending-usage.";

function storageKey(runId: string): string {
  return `${STORAGE_PREFIX}${runId}`;
}

function optionalMaximum(left: number | undefined, right: number | undefined): number | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  return Math.max(left, right);
}

export function mergeUsageReports(
  left: CumulativeUsageReport,
  right: CumulativeUsageReport,
): CumulativeUsageReport {
  const cacheRead = optionalMaximum(left.cache_read_input_tokens, right.cache_read_input_tokens);
  const cacheWrite = optionalMaximum(left.cache_write_input_tokens, right.cache_write_input_tokens);
  return {
    calls: Math.max(left.calls, right.calls),
    input_tokens: Math.max(left.input_tokens, right.input_tokens),
    output_tokens: Math.max(left.output_tokens, right.output_tokens),
    ...(cacheRead === undefined ? {} : { cache_read_input_tokens: cacheRead }),
    ...(cacheWrite === undefined ? {} : { cache_write_input_tokens: cacheWrite }),
  };
}

function sameUsage(left: CumulativeUsageReport, right: CumulativeUsageReport): boolean {
  return left.calls === right.calls &&
    left.input_tokens === right.input_tokens &&
    left.output_tokens === right.output_tokens &&
    (left.cache_read_input_tokens ?? 0) === (right.cache_read_input_tokens ?? 0) &&
    (left.cache_write_input_tokens ?? 0) === (right.cache_write_input_tokens ?? 0);
}

function validCounter(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function parseStoredReport(value: string | null): CumulativeUsageReport | null {
  if (value === null) return null;
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    if (
      !validCounter(parsed["calls"]) ||
      !validCounter(parsed["input_tokens"]) ||
      !validCounter(parsed["output_tokens"]) ||
      (parsed["cache_read_input_tokens"] !== undefined &&
        !validCounter(parsed["cache_read_input_tokens"])) ||
      (parsed["cache_write_input_tokens"] !== undefined &&
        !validCounter(parsed["cache_write_input_tokens"]))
    ) return null;
    return {
      calls: parsed["calls"],
      input_tokens: parsed["input_tokens"],
      output_tokens: parsed["output_tokens"],
      ...(parsed["cache_read_input_tokens"] === undefined
        ? {}
        : { cache_read_input_tokens: parsed["cache_read_input_tokens"] as number }),
      ...(parsed["cache_write_input_tokens"] === undefined
        ? {}
        : { cache_write_input_tokens: parsed["cache_write_input_tokens"] as number }),
    };
  } catch {
    return null;
  }
}

/** Persists and serialises cumulative usage so a failed report cannot lower restored budgets. */
export class UsageReportQueue {
  private readonly entries = new Map<string, PendingEntry>();
  private readonly delay: (milliseconds: number) => Promise<void>;
  private readonly maxAttempts: number;
  private readonly initialBackoffMs: number;

  constructor(private readonly options: UsageReportQueueOptions) {
    this.delay = options.delay ?? ((milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.maxAttempts = options.maxAttempts ?? 3;
    this.initialBackoffMs = options.initialBackoffMs ?? 250;
  }

  queue(report: CumulativeUsageReport, target: UsageReportTarget): void {
    const current = this.entries.get(target.runId);
    const next = current === undefined ? report : mergeUsageReports(current.report, report);
    const entry: PendingEntry = current ?? {
      target,
      report: next,
      generation: 0,
      flushPromise: null,
    };
    entry.target = target;
    entry.report = next;
    entry.generation += 1;
    this.entries.set(target.runId, entry);
    this.options.storage.setItem(storageKey(target.runId), JSON.stringify(next));
    void this.flush(target.runId);
  }

  restore(
    target: UsageReportTarget,
    authoritative: UsageReport,
  ): UsageReport {
    const stored = parseStoredReport(this.options.storage.getItem(storageKey(target.runId)));
    if (stored === null) return authoritative;
    const merged = mergeUsageReports(authoritative, stored);
    if (sameUsage(merged, authoritative)) {
      this.options.storage.removeItem(storageKey(target.runId));
      return authoritative;
    }
    this.queue(merged, target);
    return { schema_version: "cog.v1", ...merged };
  }

  discard(runId: string): void {
    this.entries.delete(runId);
    this.options.storage.removeItem(storageKey(runId));
  }

  async flush(runId: string): Promise<boolean> {
    const entry = this.entries.get(runId);
    if (entry === undefined) return true;
    if (entry.flushPromise !== null) return await entry.flushPromise;

    let task: Promise<boolean>;
    task = this.flushEntry(runId).finally(() => {
      const current = this.entries.get(runId);
      if (current?.flushPromise === task) current.flushPromise = null;
    });
    entry.flushPromise = task;
    return await task;
  }

  private async flushEntry(runId: string): Promise<boolean> {
    let failures = 0;
    while (true) {
      const entry = this.entries.get(runId);
      if (entry === undefined) return true;
      const generation = entry.generation;
      try {
        await this.options.send(entry.report, entry.target);
      } catch {
        failures += 1;
        if (failures >= this.maxAttempts) {
          this.options.onSyncFailure?.();
          return false;
        }
        await this.delay(this.initialBackoffMs * (2 ** (failures - 1)));
        continue;
      }

      const current = this.entries.get(runId);
      if (current === undefined) return true;
      if (current.generation === generation) {
        this.entries.delete(runId);
        this.options.storage.removeItem(storageKey(runId));
        return true;
      }
      failures = 0;
    }
  }
}
