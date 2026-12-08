import type {
  ActionProposal,
  AdvanceResponse,
  CommitResult,
  DecisionContext,
  PendingDecision,
} from "@cog/contracts";
import {
  BUILT_IN_PROFILES,
  BUILT_IN_WORLD_CONFIG,
  type EngineState,
  type RulesetVersion,
} from "@cog/engine";

import { createServer, type ServerOptions } from "../src/index.js";

interface SchedulerApi {
  runId: string | null;
  lockEpoch: number | null;
  advance(ticks: number): Promise<AdvanceResponse>;
  openDecision(pending: PendingDecision): Promise<DecisionContext | null>;
  submitProposal(context: DecisionContext, proposal: ActionProposal): Promise<CommitResult>;
  abandon(
    context: DecisionContext,
    reason: "aborted" | "timeout" | "refused" | "parse_failed" | "budget",
    attemptsUsed: number,
  ): Promise<CommitResult | null>;
}

interface SchedulerInstance {
  readonly idle: boolean;
  readonly stopState: { readonly reason: string; readonly message: string } | null;
  start(): void;
  stop(): void;
  tickNow(ticks: number): Promise<void>;
  flush(): Promise<void>;
}

interface ProviderResult {
  readonly kind: string;
}

interface MockProvider {
  readonly id: string;
  request(context: DecisionContext, repair?: object): Promise<ProviderResult>;
}

interface SchedulerCall {
  readonly actorId: string;
  readonly reason: PendingDecision["reason"];
  readonly sourceEventId: string | null;
  readonly repair: boolean;
}

export interface SchedulerMeasurement {
  readonly total: number;
  readonly byCause: Readonly<Record<string, number>>;
  readonly observedStart: number;
  readonly observedEnd: number;
  readonly runId: string;
  readonly stopReason: string | null;
}

export interface SchedulerComparisonRow {
  readonly tick: number;
  readonly legacy: SchedulerMeasurement;
  readonly persona: SchedulerMeasurement;
}

const SEED = "5f2c9a7e13b40d68";

function cookieFrom(response: {
  readonly headers: Readonly<Record<string, string | string[] | number | undefined>>;
}): string {
  const raw = response.headers["set-cookie"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") throw new Error("Missing scheduler comparison session cookie.");
  return value.split(";", 1)[0] ?? "";
}

function deterministicIdFactory(): NonNullable<ServerOptions["idFactory"]> {
  const counters = new Map<string, number>();
  return (prefix) => {
    const next = (counters.get(prefix) ?? 0) + 1;
    counters.set(prefix, next);
    return prefix + "_" + String(next).padStart(20, "0");
  };
}

function stateForRun(app: Awaited<ReturnType<typeof createServer>>, runId: string): EngineState {
  const row = app.gameDatabase.raw.prepare("SELECT state_json FROM runs WHERE run_id = ?")
    .get(runId) as { state_json: string } | undefined;
  if (row === undefined) throw new Error("Missing scheduler comparison run.");
  return JSON.parse(row.state_json) as EngineState;
}

function labelForSource(state: EngineState, sourceEventId: string | null): string {
  const source = sourceEventId === null
    ? undefined
    : state.events.find((event) => event.event_id === sourceEventId);
  return source === undefined
    ? "missing"
    : String(source.payload["template_id"] ?? source.payload["kind"] ?? source.type);
}

async function measureWithRealScheduler(
  rulesetVersion: RulesetVersion,
  startTick: number,
): Promise<SchedulerMeasurement> {
  const apiSpecifier: string = "../../web/src/api.ts";
  const schedulerSpecifier: string = "../../web/src/scheduler.ts";
  const providerSpecifier: string = "../../web/src/mock-provider.ts";
  const [{ ApiClient }, { SimulationScheduler }, { MockProvider }] = await Promise.all([
    import(apiSpecifier) as Promise<{ ApiClient: new () => SchedulerApi }>,
    import(schedulerSpecifier) as Promise<{
      SimulationScheduler: new (
        backend: object,
        provider: object,
        callbacks: object,
        options: object,
      ) => SchedulerInstance;
    }>,
    import(providerSpecifier) as Promise<{ MockProvider: new (mode: "normal") => MockProvider }>,
  ]);

  let clockNow = Date.parse("2030-01-01T00:00:00.000Z");
  const app = await createServer({
    databasePath: ":memory:",
    clock: { now: () => new Date(clockNow) },
    idFactory: deterministicIdFactory(),
  });
  const originalFetch = globalThis.fetch;
  let cookie = "";
  globalThis.fetch = async (input, init) => {
    if (typeof input !== "string" && !(input instanceof URL)) {
      throw new Error("Scheduler comparison received an unsupported Request object.");
    }
    const url = new URL(String(input), "http://cog.test");
    const headers = new Headers(init?.headers);
    if (cookie !== "") headers.set("cookie", cookie);
    const payload = typeof init?.body === "string" ? init.body : undefined;
    const injected = await app.inject({
      method: (init?.method ?? "GET") as "GET" | "POST" | "PUT",
      url: url.pathname + url.search,
      headers: Object.fromEntries(headers.entries()),
      ...(payload === undefined ? {} : { payload }),
    });
    const responseHeaders = new Headers();
    for (const [key, value] of Object.entries(injected.headers)) {
      if (value !== undefined) {
        responseHeaders.set(key, Array.isArray(value) ? value.join(", ") : String(value));
      }
    }
    return new Response(injected.body === "" ? null : injected.body, {
      status: injected.statusCode,
      headers: responseHeaders,
    });
  };

  let scheduler: SchedulerInstance | undefined;
  try {
    const world = structuredClone(BUILT_IN_WORLD_CONFIG);
    world.time.start_tick = startTick;
    const created = await app.inject({
      method: "POST",
      url: "/v1/runs",
      payload: {
        world_config: world,
        profiles: structuredClone(BUILT_IN_PROFILES),
        seed: SEED,
        scheduler_mode: "mock",
        ruleset_version: rulesetVersion,
      },
    });
    if (created.statusCode !== 201) {
      throw new Error("Scheduler comparison run creation failed: " + created.body);
    }
    cookie = cookieFrom(created);
    const runId = (created.json() as { run_id: string }).run_id;
    const claimed = await app.inject({
      method: "POST",
      url: "/v1/runs/" + runId + "/claim",
      headers: { cookie },
      payload: {},
    });
    if (claimed.statusCode !== 200) throw new Error("Scheduler comparison claim failed.");
    const epoch = (claimed.json() as { run_lock_epoch: number }).run_lock_epoch;

    const calls: SchedulerCall[] = [];
    const delegate = new MockProvider("normal");
    const provider = {
      id: delegate.id,
      request: async (context: DecisionContext, repair?: object) => {
        calls.push({
          actorId: context.actor_id,
          reason: context.trigger.reason,
          sourceEventId: context.trigger.source_event_id,
          repair: repair !== undefined,
        });
        return await delegate.request(context, repair);
      },
    };
    const api = new ApiClient();
    api.runId = runId;
    api.lockEpoch = epoch;
    let observedTick = (created.json() as { sim_tick: number }).sim_tick;
    const backend = {
      advance: async (ticks: number) => {
        const response = await api.advance(ticks);
        observedTick = response.sim_tick;
        return response;
      },
      openDecision: (pending: PendingDecision) => api.openDecision(pending),
      submitProposal: (context: DecisionContext, proposal: ActionProposal) =>
        api.submitProposal(context, proposal),
      abandon: (
        context: DecisionContext,
        reason: "aborted" | "timeout" | "refused" | "parse_failed" | "budget",
        attemptsUsed: number,
      ) => api.abandon(context, reason, attemptsUsed),
    };
    let schedulerNow = 0;
    scheduler = new SimulationScheduler(backend, provider, {}, {
      intervalMs: 2_000_000_000,
      delay: async (milliseconds: number) => {
        schedulerNow += milliseconds;
        clockNow += milliseconds;
      },
      now: () => schedulerNow,
    });
    scheduler.start();
    let advanceGuard = 0;
    while (observedTick < startTick + 600) {
      advanceGuard += 1;
      if (advanceGuard > 5_000) throw new Error("Real scheduler did not advance 600 simulation ticks.");
      await scheduler.tickNow(1);
      for (let guard = 0; guard < 100; guard += 1) {
        const before = calls.length;
        await scheduler.flush();
        if (calls.length === before && scheduler.idle) break;
        if (guard === 99) throw new Error("Real scheduler did not drain within 100 flushes.");
      }
    }
    const state = stateForRun(app, runId);
    const byCause: Record<string, number> = {};
    for (const call of calls) {
      const key = call.reason + ":" + labelForSource(state, call.sourceEventId);
      byCause[key] = (byCause[key] ?? 0) + 1;
    }
    return {
      total: calls.length,
      byCause,
      observedStart: (created.json() as { sim_tick: number }).sim_tick,
      observedEnd: state.world.sim_tick,
      runId,
      stopReason: scheduler.stopState?.reason ?? null,
    };
  } finally {
    scheduler?.stop();
    globalThis.fetch = originalFetch;
    await app.close();
  }
}

export async function collectSchedulerRows(
  startTicks: readonly number[],
): Promise<SchedulerComparisonRow[]> {
  const rows: SchedulerComparisonRow[] = [];
  for (const tick of startTicks) {
    rows.push({
      tick,
      legacy: await measureWithRealScheduler("rs_m6.3", tick),
      persona: await measureWithRealScheduler("rs_m7.1", tick),
    });
  }
  return rows;
}

export function topSchedulerCauses(measurement: SchedulerMeasurement): string {
  return Object.entries(measurement.byCause)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 3)
    .map(([cause, count]) => cause + "=" + String(count))
    .join(", ");
}
