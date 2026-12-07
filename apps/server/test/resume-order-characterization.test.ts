import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type {
  ActionProposal,
  CommitResult,
  DecisionContext,
  ErrorResponse,
  ImportBody,
  ModelOutput,
  PendingDecision,
  SaveSnapshot,
} from "@cog/contracts";
import {
  BUILT_IN_PROFILES,
  BUILT_IN_WORLD_CONFIG,
  type EngineState,
} from "@cog/engine";
import {
  createServer,
  type CogServer,
  type ServerClock,
  type ServerOptions,
} from "../src/index.js";

interface JsonResponse<T> {
  readonly response: Response;
  readonly body: T;
}

class HttpClient {
  readonly baseUrl: string;
  private cookie: string | undefined;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  async raw(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.cookie !== undefined) headers.set("cookie", this.cookie);
    if (init.body !== undefined && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    const response = await fetch(this.baseUrl + path, { ...init, headers });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie !== null) this.cookie = setCookie.split(";", 1)[0];
    return response;
  }

  async json<T>(path: string, init: RequestInit = {}): Promise<JsonResponse<T>> {
    const response = await this.raw(path, init);
    const raw = await response.text();
    return { response, body: (raw === "" ? undefined : JSON.parse(raw)) as T };
  }

  post<T>(path: string, body: unknown, epoch?: number): Promise<JsonResponse<T>> {
    return this.json<T>(path, {
      method: "POST",
      body: JSON.stringify(body),
      headers: epoch === undefined ? {} : { "x-run-lock-epoch": String(epoch) },
    });
  }
}

interface ServerFixture {
  readonly app: CogServer;
  readonly client: HttpClient;
  readonly directory: string;
}

const fixtures: ServerFixture[] = [];

async function startServer(
  options: Omit<ServerOptions, "databasePath"> = {},
): Promise<ServerFixture> {
  const directory = await mkdtemp(join(tmpdir(), "cog-resume-order-"));
  const path = join(directory, "game.sqlite");
  const app = await createServer({ ...options, databasePath: path });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("Expected a TCP listener.");
  const fixture = {
    app,
    client: new HttpClient("http://127.0.0.1:" + address.port),
    directory,
  };
  fixtures.push(fixture);
  return fixture;
}

afterEach(async () => {
  const directories = new Set(fixtures.map((fixture) => fixture.directory));
  for (const fixture of fixtures.splice(0)) {
    if (fixture.app.server.listening) await fixture.app.close();
  }
  for (const directory of directories) {
    const path = resolve(directory);
    if (!path.startsWith(resolve(tmpdir()))) {
      throw new Error("Refusing to remove a non-temporary test directory.");
    }
    await rm(path, { recursive: true, force: true });
  }
});

function createBody(worldId: string): Record<string, unknown> {
  const world = structuredClone(BUILT_IN_WORLD_CONFIG);
  world.world_id = worldId;
  return {
    world_config: world,
    profiles: structuredClone(BUILT_IN_PROFILES),
    seed: "1111222233334444",
    scheduler_mode: "mock",
  };
}

async function createNaturalRun(
  fixture: ServerFixture,
  worldId: string,
  packageCooldownTicks: number,
  packageLocationId?: string,
): Promise<{ readonly runId: string; readonly epoch: number }> {
  const body = createBody(worldId);
  const world = body["world_config"] as typeof BUILT_IN_WORLD_CONFIG;
  for (const event of world.event_deck) {
    if (event.template_id !== "env_package_arrives") continue;
    event.cooldown_ticks = packageCooldownTicks;
    if (packageLocationId !== undefined) event.location_id = packageLocationId;
  }
  const created = await fixture.client.post<{ run_id: string }>("/v1/runs", body);
  expect(created.response.status).toBe(201);
  const claimed = await fixture.client.post<{ run_lock_epoch: number }>(
    "/v1/runs/" + created.body.run_id + "/claim",
    {},
  );
  expect(claimed.response.status).toBe(200);
  return { runId: created.body.run_id, epoch: claimed.body.run_lock_epoch };
}

async function claimRun(client: HttpClient, runId: string): Promise<number> {
  const claimed = await client.post<{ run_lock_epoch: number }>(
    "/v1/runs/" + runId + "/claim",
    {},
  );
  expect(claimed.response.status).toBe(200);
  return claimed.body.run_lock_epoch;
}

function storedState(app: CogServer, runId: string): EngineState {
  const row = app.gameDatabase.raw.prepare("SELECT state_json FROM runs WHERE run_id = ?")
    .get(runId) as { state_json: string } | undefined;
  if (row === undefined) throw new Error("Missing stored run.");
  return JSON.parse(row.state_json) as EngineState;
}

function runCount(app: CogServer): number {
  return (app.gameDatabase.raw.prepare("SELECT COUNT(*) AS count FROM runs").get() as { count: number }).count;
}

function saveCount(app: CogServer): number {
  return (app.gameDatabase.raw.prepare("SELECT COUNT(*) AS count FROM saves").get() as { count: number }).count;
}

function openDecision(
  client: HttpClient,
  runId: string,
  epoch: number,
  actorId: string,
): Promise<JsonResponse<DecisionContext>> {
  return client.post<DecisionContext>(
    "/v1/runs/" + runId + "/decisions",
    { schema_version: "cog.v1", actor_id: actorId, kind: "character_action" },
    epoch,
  );
}

function waitOutput(): ModelOutput {
  return {
    action_type: "wait",
    target_id: "none",
    affordance_id: "none",
    item_id: "none",
    item_mode: "none",
    utterance: "",
    tone: "none",
    share_fact_id: "none",
    wait_minutes: 1,
    intent: "",
    appraisal: { target_id: "none", feeling: "none" },
    desired_but_unavailable: "",
  };
}

function proposal(context: DecisionContext, proposalId: string): ActionProposal {
  return {
    schema_version: "cog.v1",
    run_id: context.run_id,
    decision_id: context.decision_id,
    proposal_id: proposalId,
    base_state_version: context.base_state_version,
    context_digest: context.context_digest,
    attempt: 1,
    output: waitOutput(),
    client_meta: {
      provider: "mock",
      model: "deterministic-fixture",
      latency_ms: 1,
      usage: { input_tokens: 10, output_tokens: 5 },
    },
  };
}

function submitDecision(
  client: HttpClient,
  runId: string,
  epoch: number,
  context: DecisionContext,
  proposalId: string,
): Promise<JsonResponse<CommitResult>> {
  return client.post<CommitResult>(
    "/v1/runs/" + runId + "/decisions/" + context.decision_id + "/proposals",
    proposal(context, proposalId),
    epoch,
  );
}

function advanceRun(
  fixture: ServerFixture,
  runId: string,
  epoch: number,
  maxTicks: number,
): Promise<JsonResponse<unknown>> {
  return fixture.client.post(
    "/v1/runs/" + runId + "/advance",
    { schema_version: "cog.v1", max_ticks: maxTicks },
    epoch,
  );
}

interface NaturalBoundary {
  readonly runId: string;
  readonly epoch: number;
  readonly actorId: string;
  readonly lease: DecisionContext;
  readonly first: PendingDecision;
  readonly second: PendingDecision;
}

async function findNaturalBoundary(
  source: ServerFixture,
  worldId: string,
): Promise<NaturalBoundary> {
  const run = await createNaturalRun(source, worldId, 1);
  const opened = new Map<string, DecisionContext>();
  for (let attempt = 0; attempt < 35; attempt += 1) {
    const advanced = await advanceRun(source, run.runId, run.epoch, 30);
    expect(advanced.response.status).toBe(200);
    const state = storedState(source.app, run.runId);
    for (const active of Object.values(state.runtime.decisions)) {
      const second = state.pendingDecisions.find((pending) =>
        pending.actor_id === active.actorId &&
        pending.reason === active.trigger.reason &&
        pending.source_event_id !== active.trigger.source_event_id);
      if (second === undefined) continue;
      const lease = opened.get(active.actorId);
      if (lease === undefined) throw new Error("Missing naturally opened lease context.");
      const first: PendingDecision = {
        actor_id: active.actorId,
        reason: active.trigger.reason,
        source_event_id: active.trigger.source_event_id,
        not_before_tick: lease.sim_tick,
      };
      if (first.source_event_id === null || second.source_event_id === null) {
        throw new Error("Natural boundary must use two event-backed sources.");
      }
      return {
        runId: run.runId,
        epoch: run.epoch,
        actorId: active.actorId,
        lease,
        first,
        second,
      };
    }
    for (const pending of state.pendingDecisions) {
      if (opened.has(pending.actor_id)) continue;
      const lease = await openDecision(source.client, run.runId, run.epoch, pending.actor_id);
      if (lease.response.status === 201) opened.set(pending.actor_id, lease.body);
    }
  }
  throw new Error("Natural package events did not reach an open-lease boundary.");
}

let setupProposalNumber = 0;

interface SharedNaturalBoundary {
  readonly runId: string;
  readonly epoch: number;
  readonly actorIds: readonly [string, string];
  readonly leases: readonly [DecisionContext, DecisionContext];
}

async function findSharedNaturalBoundary(
  source: ServerFixture,
  worldId: string,
): Promise<SharedNaturalBoundary> {
  const run = await createNaturalRun(source, worldId, 3, "loc_kitchen");
  for (let attempt = 0; attempt < 90; attempt += 1) {
    const advanced = await advanceRun(source, run.runId, run.epoch, 30);
    expect(advanced.response.status).toBe(200);
    const state = storedState(source.app, run.runId);
    const shared = state.events.find((event) =>
      event.payload.kind === "env_package_arrives" && event.perceived_by.length >= 2);
    if (shared !== undefined) {
      const actorIds = shared.perceived_by.slice(0, 2) as [string, string];
      const first = await openDecision(source.client, run.runId, run.epoch, actorIds[0]);
      expect(first.response.status).toBe(201);
      expect((await advanceRun(source, run.runId, run.epoch, 1)).response.status).toBe(200);
      const second = await openDecision(source.client, run.runId, run.epoch, actorIds[1]);
      expect(second.response.status).toBe(201);
      expect(first.body.trigger.source_event_id).toBe(shared.event_id);
      expect(second.body.trigger.source_event_id).toBe(shared.event_id);
      expect((await advanceRun(source, run.runId, run.epoch, 5)).response.status).toBe(200);
      const boundary = storedState(source.app, run.runId);
      for (const actorId of actorIds) {
        expect(boundary.pendingDecisions).toContainEqual(expect.objectContaining({
          actor_id: actorId,
          reason: first.body.trigger.reason,
          source_event_id: expect.not.stringMatching("^" + shared.event_id + "$"),
        }));
      }
      return {
        runId: run.runId,
        epoch: run.epoch,
        actorIds,
        leases: [first.body, second.body],
      };
    }

    const handled = new Set<string>();
    for (const pending of state.pendingDecisions) {
      if (pending.not_before_tick > state.world.sim_tick || handled.has(pending.actor_id)) continue;
      handled.add(pending.actor_id);
      const opened = await openDecision(source.client, run.runId, run.epoch, pending.actor_id);
      if (opened.response.status !== 201) continue;
      setupProposalNumber += 1;
      const submitted = await submitDecision(
        source.client,
        run.runId,
        run.epoch,
        opened.body,
        "prp_seekshared" + String(setupProposalNumber).padStart(6, "0"),
      );
      expect(submitted.response.status).toBe(200);
    }
  }
  throw new Error("Natural package events did not produce a shared source.");
}

interface QueueEntry {
  readonly actor_id: string;
  readonly reason: PendingDecision["reason"];
  readonly source_event_id: string | null;
  readonly not_before_tick: number;
}

interface DispatchEntry {
  readonly actor_id: string;
  readonly status: 201 | 204;
  readonly reason: PendingDecision["reason"] | null;
  readonly source_event_id: string | null;
}

interface OpenLeaseEntry {
  readonly actor_id: string;
  readonly source_event_id: string | null;
  readonly issued_tick: number;
}

function pendingQueue(app: CogServer, runId: string): QueueEntry[] {
  return storedState(app, runId).pendingDecisions.map((pending) => ({
    actor_id: pending.actor_id,
    reason: pending.reason,
    source_event_id: pending.source_event_id,
    not_before_tick: pending.not_before_tick,
  }));
}

function openLeases(app: CogServer, runId: string): OpenLeaseEntry[] {
  return app.gameDatabase.openDecisions(runId).map((decision) => ({
    actor_id: decision.actorId,
    source_event_id: decision.sourceEventId,
    issued_tick: decision.issuedTick,
  }));
}

function decisionOutcome(app: CogServer, runId: string, decisionId: string): string | null {
  const row = app.gameDatabase.raw.prepare(
    "SELECT outcome FROM decisions WHERE run_id = ? AND decision_id = ?",
  ).get(runId, decisionId) as { outcome: string | null } | undefined;
  if (row === undefined) throw new Error("Missing stored decision.");
  return row.outcome;
}

async function dispatchActor(
  client: HttpClient,
  runId: string,
  epoch: number,
  actorId: string,
  proposalPrefix: string,
): Promise<DispatchEntry[]> {
  const entries: DispatchEntry[] = [];
  for (let index = 1; index <= 8; index += 1) {
    const opened = await openDecision(client, runId, epoch, actorId);
    if (opened.response.status === 204) {
      entries.push({ actor_id: actorId, status: 204, reason: null, source_event_id: null });
      return entries;
    }
    expect(opened.response.status).toBe(201);
    entries.push({
      actor_id: actorId,
      status: 201,
      reason: opened.body.trigger.reason,
      source_event_id: opened.body.trigger.source_event_id,
    });
    const submitted = await submitDecision(
      client,
      runId,
      epoch,
      opened.body,
      "prp_" + proposalPrefix + String(index).padStart(6, "0"),
    );
    expect(submitted.response.status).toBe(200);
  }
  throw new Error("Dispatch did not reach 204 for " + actorId + ".");
}

async function dispatchActors(
  client: HttpClient,
  runId: string,
  epoch: number,
  actorIds: readonly string[],
  proposalPrefix: string,
): Promise<Record<string, DispatchEntry[]>> {
  const result: Record<string, DispatchEntry[]> = {};
  for (const actorId of actorIds) {
    result[actorId] = await dispatchActor(
      client,
      runId,
      epoch,
      actorId,
      proposalPrefix + actorId.replace("chr_", ""),
    );
  }
  return result;
}

interface ExportedSavePoint {
  readonly runId: string;
  readonly saveId: string;
  readonly bare: SaveSnapshot;
  readonly portable: ImportBody;
}

async function saveAndExport(
  source: ServerFixture,
  runId: string,
  epoch: number,
  label: string,
): Promise<ExportedSavePoint> {
  const saved = await source.client.post<{ save_id: string }>(
    "/v1/runs/" + runId + "/saves",
    { label },
    epoch,
  );
  expect(saved.response.status).toBe(201);
  const bare = await source.client.json<SaveSnapshot>(
    "/v1/saves/" + saved.body.save_id + "/export",
  );
  expect(bare.response.status).toBe(200);
  const portable = await source.client.json<ImportBody>(
    "/v1/saves/" + saved.body.save_id + "/export?format=portable",
  );
  expect(portable.response.status).toBe(200);
  return {
    runId,
    saveId: saved.body.save_id,
    bare: bare.body,
    portable: portable.body,
  };
}

interface BareImportResult {
  readonly status: number;
  readonly error_code: string | null;
  readonly run_writes: number;
  readonly save_writes: number;
}

async function recordBareImport(body: SaveSnapshot): Promise<BareImportResult> {
  const target = await startServer();
  const beforeRuns = runCount(target.app);
  const beforeSaves = saveCount(target.app);
  const imported = await target.client.post<{ run_id: string } | ErrorResponse>(
    "/v1/saves/import",
    body,
  );
  return {
    status: imported.response.status,
    error_code: imported.response.status >= 400
      ? (imported.body as ErrorResponse).error.code
      : null,
    run_writes: runCount(target.app) - beforeRuns,
    save_writes: saveCount(target.app) - beforeSaves,
  };
}

async function importPortable(body: ImportBody): Promise<{
  readonly fixture: ServerFixture;
  readonly runId: string;
  readonly epoch: number;
  readonly status: number;
}> {
  const fixture = await startServer();
  const imported = await fixture.client.post<{ run_id: string } | ErrorResponse>(
    "/v1/saves/import",
    body,
  );
  if (imported.response.status !== 201) {
    throw new Error("Portable import returned " + imported.response.status + ": " +
      JSON.stringify(imported.body));
  }
  const importedBody = imported.body as { run_id: string };
  return {
    fixture,
    runId: importedBody.run_id,
    epoch: await claimRun(fixture.client, importedBody.run_id),
    status: imported.response.status,
  };
}

interface PathMeasurement {
  readonly pending_queue: readonly QueueEntry[];
  readonly open_leases: readonly OpenLeaseEntry[];
  readonly dispatch: readonly DispatchEntry[];
}

interface ThreePathMeasurement {
  readonly bare_import: BareImportResult;
  readonly uninterrupted: PathMeasurement;
  readonly same_run_load: PathMeasurement;
  readonly cold_portable_import: PathMeasurement & { readonly import_status: number };
  readonly drained_then_same_run_load?: PathMeasurement;
}

interface ScenarioDOrESavePoint {
  readonly source: ServerFixture;
  readonly boundary: NaturalBoundary;
  readonly savePoint: ExportedSavePoint;
}

async function prepareScenarioDOrE(kind: "D" | "E"): Promise<ScenarioDOrESavePoint> {
  const source = await startServer({ decisionGraceTicks: 50 });
  const boundary = await findNaturalBoundary(source, "wld_resume_order_" + kind.toLowerCase());
  if (kind === "E") {
    const committed = await submitDecision(
      source.client,
      boundary.runId,
      boundary.epoch,
      boundary.lease,
      "prp_resumeecommit001",
    );
    expect(committed.response.status).toBe(200);
  }
  return {
    source,
    boundary,
    savePoint: await saveAndExport(
      source,
      boundary.runId,
      boundary.epoch,
      "resume-order scenario " + kind,
    ),
  };
}

async function measureScenarioDOrE(kind: "D" | "E"): Promise<ThreePathMeasurement> {
  const live = await prepareScenarioDOrE(kind);
  const actorId = live.boundary.actorId;
  const bareImport = await recordBareImport(live.savePoint.bare);

  const uninterruptedQueue = pendingQueue(live.source.app, live.boundary.runId);
  const uninterruptedOpenLeases = openLeases(live.source.app, live.boundary.runId);
  const uninterruptedDispatch = await dispatchActor(
    live.source.client,
    live.boundary.runId,
    live.boundary.epoch,
    actorId,
    "resume" + kind.toLowerCase() + "live",
  );
  let drainedThenLoaded: PathMeasurement | undefined;
  if (kind === "D") {
    const loadedAfterDrain = await live.source.client.post(
      "/v1/saves/" + live.savePoint.saveId + "/load",
      {},
      live.boundary.epoch,
    );
    expect(loadedAfterDrain.response.status).toBe(200);
    drainedThenLoaded = {
      pending_queue: pendingQueue(live.source.app, live.boundary.runId),
      open_leases: openLeases(live.source.app, live.boundary.runId),
      dispatch: await dispatchActor(
        live.source.client,
        live.boundary.runId,
        live.boundary.epoch,
        actorId,
        "resumeddrainload",
      ),
    };
  }

  // The live run has been mutated by dispatch. Recreate the same deterministic
  // boundary through HTTP, then load immediately on that original server.
  const sameRun = await prepareScenarioDOrE(kind);
  const loaded = await sameRun.source.client.post(
    "/v1/saves/" + sameRun.savePoint.saveId + "/load",
    {},
    sameRun.boundary.epoch,
  );
  expect(loaded.response.status).toBe(200);
  const sameRunQueue = pendingQueue(sameRun.source.app, sameRun.boundary.runId);
  const sameRunOpenLeases = openLeases(sameRun.source.app, sameRun.boundary.runId);
  const sameRunDispatch = await dispatchActor(
    sameRun.source.client,
    sameRun.boundary.runId,
    sameRun.boundary.epoch,
    actorId,
    "resume" + kind.toLowerCase() + "load",
  );

  const cold = await importPortable(live.savePoint.portable);
  const coldQueue = pendingQueue(cold.fixture.app, cold.runId);
  const coldOpenLeases = openLeases(cold.fixture.app, cold.runId);
  const coldDispatch = await dispatchActor(
    cold.fixture.client,
    cold.runId,
    cold.epoch,
    actorId,
    "resume" + kind.toLowerCase() + "cold",
  );
  return {
    bare_import: bareImport,
    uninterrupted: {
      pending_queue: uninterruptedQueue,
      open_leases: uninterruptedOpenLeases,
      dispatch: uninterruptedDispatch,
    },
    same_run_load: {
      pending_queue: sameRunQueue,
      open_leases: sameRunOpenLeases,
      dispatch: sameRunDispatch,
    },
    cold_portable_import: {
      import_status: cold.status,
      pending_queue: coldQueue,
      open_leases: coldOpenLeases,
      dispatch: coldDispatch,
    },
    ...(drainedThenLoaded === undefined ? {} : { drained_then_same_run_load: drainedThenLoaded }),
  };
}

interface SharedSourcePath {
  readonly pending_queue: readonly QueueEntry[];
  readonly open_leases: readonly OpenLeaseEntry[];
  readonly dispatch_by_actor: Readonly<Record<string, readonly DispatchEntry[]>>;
}

interface SharedSourceMeasurement {
  readonly bare_import: BareImportResult;
  readonly uninterrupted: SharedSourcePath;
  readonly same_run_load: SharedSourcePath;
  readonly cold_portable_import: SharedSourcePath & { readonly import_status: number };
}

interface DrainedSharedSourceMeasurement {
  readonly load_status: number;
  readonly pending_queue: readonly QueueEntry[];
  readonly open_leases: readonly OpenLeaseEntry[];
  readonly dispatch_by_actor: Readonly<Record<string, readonly DispatchEntry[]>>;
}

interface SharedSourceSavePoint {
  readonly source: ServerFixture;
  readonly boundary: SharedNaturalBoundary;
  readonly savePoint: ExportedSavePoint;
}

async function prepareSharedSource(): Promise<SharedSourceSavePoint> {
  const source = await startServer({ decisionGraceTicks: 50 });
  const boundary = await findSharedNaturalBoundary(source, "wld_resume_shared_source");
  return {
    source,
    boundary,
    savePoint: await saveAndExport(
      source,
      boundary.runId,
      boundary.epoch,
      "two witnesses with a shared open source",
    ),
  };
}

async function measureSharedSource(): Promise<SharedSourceMeasurement> {
  const live = await prepareSharedSource();
  const actors = live.boundary.actorIds;
  const bareImport = await recordBareImport(live.savePoint.bare);

  const uninterruptedQueue = pendingQueue(live.source.app, live.boundary.runId);
  const uninterruptedOpenLeases = openLeases(live.source.app, live.boundary.runId);
  const uninterruptedDispatch = await dispatchActors(
    live.source.client,
    live.boundary.runId,
    live.boundary.epoch,
    actors,
    "sharedlive",
  );

  const sameRun = await prepareSharedSource();
  expect(sameRun.boundary.actorIds).toEqual(actors);
  const loaded = await sameRun.source.client.post(
    "/v1/saves/" + sameRun.savePoint.saveId + "/load",
    {},
    sameRun.boundary.epoch,
  );
  expect(loaded.response.status).toBe(200);
  const sameRunQueue = pendingQueue(sameRun.source.app, sameRun.boundary.runId);
  const sameRunOpenLeases = openLeases(sameRun.source.app, sameRun.boundary.runId);
  const sameRunDispatch = await dispatchActors(
    sameRun.source.client,
    sameRun.boundary.runId,
    sameRun.boundary.epoch,
    actors,
    "sharedload",
  );

  const cold = await importPortable(live.savePoint.portable);
  const coldQueue = pendingQueue(cold.fixture.app, cold.runId);
  const coldOpenLeases = openLeases(cold.fixture.app, cold.runId);
  const coldDispatch = await dispatchActors(
    cold.fixture.client,
    cold.runId,
    cold.epoch,
    actors,
    "sharedcold",
  );
  return {
    bare_import: bareImport,
    uninterrupted: {
      pending_queue: uninterruptedQueue,
      open_leases: uninterruptedOpenLeases,
      dispatch_by_actor: uninterruptedDispatch,
    },
    same_run_load: {
      pending_queue: sameRunQueue,
      open_leases: sameRunOpenLeases,
      dispatch_by_actor: sameRunDispatch,
    },
    cold_portable_import: {
      import_status: cold.status,
      pending_queue: coldQueue,
      open_leases: coldOpenLeases,
      dispatch_by_actor: coldDispatch,
    },
  };
}

async function portableWithOnlyAzheLeasingSharedSource(): Promise<ImportBody> {
  const source = await startServer({ decisionGraceTicks: 50 });
  const run = await createNaturalRun(source, "wld_resume_single_shared_lease", 3, "loc_kitchen");
  for (let attempt = 0; attempt < 90; attempt += 1) {
    const advanced = await advanceRun(source, run.runId, run.epoch, 30);
    expect(advanced.response.status).toBe(200);
    const state = storedState(source.app, run.runId);
    const shared = state.events.find((event) =>
      event.payload.kind === "env_package_arrives" &&
      event.perceived_by.some((actorId) => actorId === azhe) &&
      event.perceived_by.some((actorId) => actorId === wenwen));
    if (shared !== undefined) {
      expect(shared.event_id).toBe(source109);
      const leased = await openDecision(source.client, run.runId, run.epoch, azhe);
      expect(leased.response.status).toBe(201);
      expect(leased.body.trigger.source_event_id).toBe(shared.event_id);
      expect((await advanceRun(source, run.runId, run.epoch, 1)).response.status).toBe(200);
      expect((await advanceRun(source, run.runId, run.epoch, 5)).response.status).toBe(200);
      const savePoint = await saveAndExport(
        source,
        run.runId,
        run.epoch,
        "only Azhe leased the shared source",
      );
      return savePoint.portable;
    }

    const handled = new Set<string>();
    for (const pending of state.pendingDecisions) {
      if (pending.not_before_tick > state.world.sim_tick || handled.has(pending.actor_id)) continue;
      handled.add(pending.actor_id);
      const opened = await openDecision(source.client, run.runId, run.epoch, pending.actor_id);
      if (opened.response.status !== 201) continue;
      setupProposalNumber += 1;
      const submitted = await submitDecision(
        source.client,
        run.runId,
        run.epoch,
        opened.body,
        "prp_seeksingleshared" + String(setupProposalNumber).padStart(6, "0"),
      );
      expect(submitted.response.status).toBe(200);
    }
  }
  throw new Error("Natural package events did not produce a shared source for Azhe and Wenwen.");
}

async function measureDrainedSharedSource(
  firstActor: "chr_azhe" | "chr_wenwen",
): Promise<DrainedSharedSourceMeasurement> {
  const scenario = await prepareSharedSource();
  const actors = scenario.boundary.actorIds;
  expect(new Set(actors)).toEqual(new Set([azhe, wenwen]));
  const secondActor = actors.find((actorId) => actorId !== firstActor);
  if (secondActor === undefined) throw new Error("Shared-source boundary is missing the second actor.");
  const order = [firstActor, secondActor];
  const orderKey = firstActor === azhe ? "a" : "w";

  await dispatchActors(
    scenario.source.client,
    scenario.boundary.runId,
    scenario.boundary.epoch,
    order,
    "sd" + orderKey,
  );
  const loaded = await scenario.source.client.post(
    "/v1/saves/" + scenario.savePoint.saveId + "/load",
    {},
    scenario.boundary.epoch,
  );
  expect(loaded.response.status).toBe(200);

  return {
    load_status: loaded.response.status,
    pending_queue: pendingQueue(scenario.source.app, scenario.boundary.runId),
    open_leases: openLeases(scenario.source.app, scenario.boundary.runId),
    dispatch_by_actor: await dispatchActors(
      scenario.source.client,
      scenario.boundary.runId,
      scenario.boundary.epoch,
      order,
      "sdl" + orderKey,
    ),
  };
}

async function measurePostSaveLeaseIsolation(): Promise<PathMeasurement & {
  readonly load_status: number;
}> {
  const scenario = await prepareScenarioDOrE("E");
  expect(openLeases(scenario.source.app, scenario.boundary.runId)).toEqual([]);
  expect(Object.keys(storedState(scenario.source.app, scenario.boundary.runId).runtime.decisions))
    .toEqual([]);

  const issuedAfterSave = await openDecision(
    scenario.source.client,
    scenario.boundary.runId,
    scenario.boundary.epoch,
    scenario.boundary.actorId,
  );
  expect(issuedAfterSave.response.status).toBe(201);
  expect(issuedAfterSave.body.trigger.source_event_id).toBe(source061);

  const loaded = await scenario.source.client.post(
    "/v1/saves/" + scenario.savePoint.saveId + "/load",
    {},
    scenario.boundary.epoch,
  );
  expect(loaded.response.status).toBe(200);
  return {
    load_status: loaded.response.status,
    pending_queue: pendingQueue(scenario.source.app, scenario.boundary.runId),
    open_leases: openLeases(scenario.source.app, scenario.boundary.runId),
    dispatch: await dispatchActor(
      scenario.source.client,
      scenario.boundary.runId,
      scenario.boundary.epoch,
      scenario.boundary.actorId,
      "postsavelease",
    ),
  };
}

interface DoubleExpiryMeasurement {
  readonly statuses: {
    readonly advance: number;
    readonly first_save: number;
    readonly first_export: number;
    readonly first_import: number;
    readonly second_save: number;
    readonly second_export: number;
    readonly second_import: number;
  };
  readonly open_leases_before_advance: readonly OpenLeaseEntry[];
  readonly open_leases_after_advance: readonly OpenLeaseEntry[];
  readonly after_advance_queue: readonly QueueEntry[];
  readonly first_import_queue: readonly QueueEntry[];
  readonly first_import_open_leases: readonly OpenLeaseEntry[];
  readonly second_import_queue: readonly QueueEntry[];
  readonly second_import_open_leases: readonly OpenLeaseEntry[];
  readonly second_import_dispatch_by_actor: Readonly<Record<string, readonly DispatchEntry[]>>;
}

async function measureDoubleExpiry(): Promise<DoubleExpiryMeasurement> {
  let now = Date.parse("2026-12-07T00:00:00Z");
  const clock: ServerClock = { now: () => new Date(now) };
  const options = { clock, leaseSeconds: 60, decisionGraceTicks: 50 } as const;
  const source = await startServer(options);
  const boundary = await findSharedNaturalBoundary(source, "wld_resume_double_expiry");
  const beforeLeases = openLeases(source.app, boundary.runId);
  expect(beforeLeases).toHaveLength(2);
  now += 61_000;
  const advanced = await advanceRun(source, boundary.runId, boundary.epoch, 1);
  expect(advanced.response.status).toBe(200);
  const afterLeases = openLeases(source.app, boundary.runId);
  expect(afterLeases).toHaveLength(0);
  const afterAdvanceQueue = pendingQueue(source.app, boundary.runId);

  const firstSave = await source.client.post<{ save_id: string }>(
    "/v1/runs/" + boundary.runId + "/saves",
    { label: "two leases closed in one advance" },
    boundary.epoch,
  );
  expect(firstSave.response.status).toBe(201);
  const firstExport = await source.client.json<ImportBody>(
    "/v1/saves/" + firstSave.body.save_id + "/export?format=portable",
  );
  expect(firstExport.response.status).toBe(200);
  const firstTarget = await startServer(options);
  const firstImport = await firstTarget.client.post<{ run_id: string }>(
    "/v1/saves/import",
    firstExport.body,
  );
  expect(firstImport.response.status).toBe(201);
  const firstQueue = pendingQueue(firstTarget.app, firstImport.body.run_id);
  const firstOpenLeases = openLeases(firstTarget.app, firstImport.body.run_id);
  const firstEpoch = await claimRun(firstTarget.client, firstImport.body.run_id);
  const secondSave = await firstTarget.client.post<{ save_id: string }>(
    "/v1/runs/" + firstImport.body.run_id + "/saves",
    { label: "re-export after double expiry" },
    firstEpoch,
  );
  expect(secondSave.response.status).toBe(201);
  const secondExport = await firstTarget.client.json<ImportBody>(
    "/v1/saves/" + secondSave.body.save_id + "/export?format=portable",
  );
  expect(secondExport.response.status).toBe(200);
  const secondTarget = await startServer(options);
  const secondImport = await secondTarget.client.post<{ run_id: string }>(
    "/v1/saves/import",
    secondExport.body,
  );
  expect(secondImport.response.status).toBe(201);
  const secondQueue = pendingQueue(secondTarget.app, secondImport.body.run_id);
  const secondOpenLeases = openLeases(secondTarget.app, secondImport.body.run_id);
  const secondEpoch = await claimRun(secondTarget.client, secondImport.body.run_id);
  return {
    statuses: {
      advance: advanced.response.status,
      first_save: firstSave.response.status,
      first_export: firstExport.response.status,
      first_import: firstImport.response.status,
      second_save: secondSave.response.status,
      second_export: secondExport.response.status,
      second_import: secondImport.response.status,
    },
    open_leases_before_advance: beforeLeases,
    open_leases_after_advance: afterLeases,
    after_advance_queue: afterAdvanceQueue,
    first_import_queue: firstQueue,
    first_import_open_leases: firstOpenLeases,
    second_import_queue: secondQueue,
    second_import_open_leases: secondOpenLeases,
    second_import_dispatch_by_actor: await dispatchActors(
      secondTarget.client,
      secondImport.body.run_id,
      secondEpoch,
      boundary.actorIds,
      "doubleexpiry",
    ),
  };
}

const ARCHIVED_P11_FIXTURE = resolve(
  "apps/server/test/fixtures/076e4d8-p1-1-portable-export.json",
);

async function buildArchivedP11Export(): Promise<{
  readonly raw: string;
  readonly firstSource: string;
  readonly secondSource: string;
  readonly reissuedSource: string | null;
}> {
  let now = Date.parse("2026-12-07T00:00:00Z");
  const clock: ServerClock = { now: () => new Date(now) };
  const source = await startServer({ clock, leaseSeconds: 60, decisionGraceTicks: 50 });
  const boundary = await findNaturalBoundary(source, "wld_archived_p1_1");
  expect(boundary.actorId).toBe("chr_wenwen");
  expect(boundary.first.source_event_id).toBe("evt_000060");
  expect(boundary.second.source_event_id).toBe("evt_000061");
  now += 61_000;
  const reissued = await openDecision(
    source.client,
    boundary.runId,
    boundary.epoch,
    boundary.actorId,
  );
  expect(reissued.response.status).toBe(201);
  expect(reissued.body.trigger.source_event_id).toBe(boundary.second.source_event_id);
  const accepted = await submitDecision(
    source.client,
    boundary.runId,
    boundary.epoch,
    reissued.body,
    "prp_archivedp11001",
  );
  expect(accepted.response.status).toBe(200);
  const saved = await source.client.post<{ save_id: string }>(
    "/v1/runs/" + boundary.runId + "/saves",
    { label: "076e4d8 P1-1 archived portable export" },
    boundary.epoch,
  );
  expect(saved.response.status).toBe(201);
  const response = await source.client.raw(
    "/v1/saves/" + saved.body.save_id + "/export?format=portable",
  );
  const raw = await response.text();
  if (response.status !== 200) {
    throw new Error("Portable fixture export returned " + response.status + ": " + raw);
  }
  JSON.parse(raw) as ImportBody;
  return {
    raw,
    firstSource: boundary.first.source_event_id ?? "",
    secondSource: boundary.second.source_event_id ?? "",
    reissuedSource: reissued.body.trigger.source_event_id,
  };
}

interface ArchivedFixtureMeasurement {
  readonly sha256: string;
  readonly first_import_status: number;
  readonly first_import_queue: readonly QueueEntry[];
  readonly first_import_open_leases: readonly OpenLeaseEntry[];
  readonly first_import_dispatch: readonly DispatchEntry[];
  readonly second_import_status: number;
  readonly second_import_queue: readonly QueueEntry[];
  readonly second_import_open_leases: readonly OpenLeaseEntry[];
  readonly second_import_dispatch: readonly DispatchEntry[];
}

async function measureArchivedFixture(): Promise<ArchivedFixtureMeasurement> {
  const bytes = await readFile(ARCHIVED_P11_FIXTURE);
  const body = JSON.parse(bytes.toString("utf8")) as ImportBody;
  const first = await startServer();
  const firstImport = await first.client.post<{ run_id: string }>("/v1/saves/import", body);
  expect(firstImport.response.status).toBe(201);
  const firstQueue = pendingQueue(first.app, firstImport.body.run_id);
  const firstOpenLeases = openLeases(first.app, firstImport.body.run_id);
  const firstEpoch = await claimRun(first.client, firstImport.body.run_id);
  const resaved = await first.client.post<{ save_id: string }>(
    "/v1/runs/" + firstImport.body.run_id + "/saves",
    { label: "P1-1 first cold import re-export" },
    firstEpoch,
  );
  expect(resaved.response.status).toBe(201);
  const reexported = await first.client.json<ImportBody>(
    "/v1/saves/" + resaved.body.save_id + "/export?format=portable",
  );
  expect(reexported.response.status).toBe(200);
  const firstDispatch = await dispatchActor(
    first.client,
    firstImport.body.run_id,
    firstEpoch,
    "chr_wenwen",
    "archivedfirst",
  );
  const second = await startServer();
  const secondImport = await second.client.post<{ run_id: string }>(
    "/v1/saves/import",
    reexported.body,
  );
  expect(secondImport.response.status).toBe(201);
  const secondQueue = pendingQueue(second.app, secondImport.body.run_id);
  const secondOpenLeases = openLeases(second.app, secondImport.body.run_id);
  const secondEpoch = await claimRun(second.client, secondImport.body.run_id);
  const secondDispatch = await dispatchActor(
    second.client,
    secondImport.body.run_id,
    secondEpoch,
    "chr_wenwen",
    "archivedsecond",
  );
  return {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    first_import_status: firstImport.response.status,
    first_import_queue: firstQueue,
    first_import_open_leases: firstOpenLeases,
    first_import_dispatch: firstDispatch,
    second_import_status: secondImport.response.status,
    second_import_queue: secondQueue,
    second_import_open_leases: secondOpenLeases,
    second_import_dispatch: secondDispatch,
  };
}

function expectedQueue(
  actorId: string,
  sourceEventId: string,
  notBeforeTick: number,
): QueueEntry {
  return {
    actor_id: actorId,
    reason: "perceived_event",
    source_event_id: sourceEventId,
    not_before_tick: notBeforeTick,
  };
}

function expectedDispatch(actorId: string, ...sourceEventIds: string[]): DispatchEntry[] {
  return [
    ...sourceEventIds.map((sourceEventId): DispatchEntry => ({
      actor_id: actorId,
      status: 201,
      reason: "perceived_event",
      source_event_id: sourceEventId,
    })),
    { actor_id: actorId, status: 204, reason: null, source_event_id: null },
  ];
}

function expectedLease(
  actorId: string,
  sourceEventId: string,
  issuedTick: number,
): OpenLeaseEntry {
  return {
    actor_id: actorId,
    source_event_id: sourceEventId,
    issued_tick: issuedTick,
  };
}

const acceptedBareImport: BareImportResult = {
  status: 201,
  error_code: null,
  run_writes: 1,
  save_writes: 1,
};
const wenwen = "chr_wenwen";
const azhe = "chr_azhe";
const source060 = "evt_000060";
const source061 = "evt_000061";
const source109 = "evt_000109";
const source113 = "evt_000113";
const dQueue = [
  expectedQueue(wenwen, source060, 1276),
  expectedQueue(wenwen, source061, 1277),
];
const eQueue = [expectedQueue(wenwen, source061, 1277)];
const sharedQueue = [
  expectedQueue(azhe, source109, 1300),
  expectedQueue(wenwen, source109, 1301),
  expectedQueue(azhe, source113, 1303),
  expectedQueue(wenwen, source113, 1304),
];
const sharedSecondQueue = [
  expectedQueue(azhe, source113, 1303),
  expectedQueue(wenwen, source113, 1304),
];
const noOpenLeases: readonly OpenLeaseEntry[] = [];
const dOpenLeases = [expectedLease(wenwen, source060, 1276)];
const sharedOpenLeases = [
  expectedLease(azhe, source109, 1300),
  expectedLease(wenwen, source109, 1301),
];

// Captured through the real HTTP routes on the ticket's 076e4d8 baseline.
// Every path is kept in one exported table so intentional differences are reviewable.
export const RESUME_ORDER_076E4D8 = {
  three_path: {
    D: {
      bare_import: acceptedBareImport,
      uninterrupted: {
        pending_queue: eQueue,
        open_leases: dOpenLeases,
        dispatch: expectedDispatch(wenwen, source060, source061),
      },
      same_run_load: {
        pending_queue: dQueue,
        open_leases: noOpenLeases,
        dispatch: expectedDispatch(wenwen, source060, source061),
      },
      cold_portable_import: {
        import_status: 201,
        pending_queue: eQueue,
        open_leases: noOpenLeases,
        dispatch: expectedDispatch(wenwen, source061),
      },
      drained_then_same_run_load: {
        pending_queue: dQueue,
        open_leases: noOpenLeases,
        dispatch: expectedDispatch(wenwen, source060),
      },
    },
    E: {
      bare_import: acceptedBareImport,
      uninterrupted: {
        pending_queue: eQueue,
        open_leases: noOpenLeases,
        dispatch: expectedDispatch(wenwen, source061),
      },
      same_run_load: {
        pending_queue: eQueue,
        open_leases: noOpenLeases,
        dispatch: expectedDispatch(wenwen, source061),
      },
      cold_portable_import: {
        import_status: 201,
        pending_queue: eQueue,
        open_leases: noOpenLeases,
        dispatch: expectedDispatch(wenwen, source061),
      },
    },
  },
  shared_source: {
    bare_import: acceptedBareImport,
    uninterrupted: {
      pending_queue: sharedSecondQueue,
      open_leases: sharedOpenLeases,
      dispatch_by_actor: {
        [azhe]: expectedDispatch(azhe, source109, source113),
        [wenwen]: expectedDispatch(wenwen, source109, source113),
      },
    },
    same_run_load: {
      pending_queue: sharedQueue,
      open_leases: noOpenLeases,
      dispatch_by_actor: {
        [azhe]: expectedDispatch(azhe, source109, source113),
        [wenwen]: expectedDispatch(wenwen, source109, source113),
      },
    },
    cold_portable_import: {
      import_status: 201,
      pending_queue: sharedSecondQueue,
      open_leases: noOpenLeases,
      dispatch_by_actor: {
        [azhe]: expectedDispatch(azhe, source113),
        [wenwen]: expectedDispatch(wenwen, source113),
      },
    },
  },
  double_expiry: {
    statuses: {
      advance: 200,
      first_save: 201,
      first_export: 200,
      first_import: 201,
      second_save: 201,
      second_export: 200,
      second_import: 201,
    },
    open_leases_before_advance: sharedOpenLeases,
    open_leases_after_advance: noOpenLeases,
    after_advance_queue: sharedSecondQueue,
    first_import_queue: sharedSecondQueue,
    first_import_open_leases: noOpenLeases,
    second_import_queue: sharedSecondQueue,
    second_import_open_leases: noOpenLeases,
    second_import_dispatch_by_actor: {
      [azhe]: expectedDispatch(azhe, source113),
      [wenwen]: expectedDispatch(wenwen, source113),
    },
  },
  archived_p1_1: {
    sha256: "1219290cb2c5c7f7af1bd7f8bf92321df315cc68d7aeda490ea07a517ce393b0",
    first_import_status: 201,
    first_import_queue: [],
    first_import_open_leases: noOpenLeases,
    first_import_dispatch: expectedDispatch(wenwen),
    second_import_status: 201,
    second_import_queue: [],
    second_import_open_leases: noOpenLeases,
    second_import_dispatch: expectedDispatch(wenwen),
  },
} as const;

// The historical table above stays byte-for-byte reviewable. The fixed
// candidate changes only D': draining the later branch must not erase 061
// from the selected save point.
export const RESUME_ORDER_DPRIME = {
  ...RESUME_ORDER_076E4D8,
  three_path: {
    ...RESUME_ORDER_076E4D8.three_path,
    D: {
      ...RESUME_ORDER_076E4D8.three_path.D,
      drained_then_same_run_load: {
        ...RESUME_ORDER_076E4D8.three_path.D.drained_then_same_run_load,
        dispatch: expectedDispatch(wenwen, source060, source061),
      },
    },
  },
} as const;

const expectedDrainedSharedSource: DrainedSharedSourceMeasurement = {
  load_status: 200,
  pending_queue: sharedQueue,
  open_leases: noOpenLeases,
  dispatch_by_actor: {
    [azhe]: expectedDispatch(azhe, source109, source113),
    [wenwen]: expectedDispatch(wenwen, source109, source113),
  },
};

const expectedPostSaveLeaseIsolation = {
  load_status: 200,
  pending_queue: eQueue,
  open_leases: noOpenLeases,
  dispatch: expectedDispatch(wenwen, source061),
} as const;

const capture = process.env["COG_CAPTURE_RESUME_ORDER"] === "1";

function assertOrCapture(name: string, actual: unknown, expected: unknown): void {
  if (capture) {
    console.log("RESUME_ORDER_CAPTURE " + name + " " + JSON.stringify(actual, null, 2));
  }
  expect(actual).toEqual(expected);
}

// Regression baselines checked through the real HTTP routes: both tests below
// pass on 6535d69 and fail on 3eba460.
describe("same-run saves made after a load", () => {
  it("keeps D's 060 and 061 after loading, resaving, leasing 060, and loading again", async () => {
    const scenario = await prepareScenarioDOrE("D");
    const firstLoad = await scenario.source.client.post(
      "/v1/saves/" + scenario.savePoint.saveId + "/load",
      {},
      scenario.boundary.epoch,
    );
    expect(firstLoad.response.status).toBe(200);

    const secondSave = await scenario.source.client.post<{ save_id: string }>(
      "/v1/runs/" + scenario.boundary.runId + "/saves",
      { label: "D after first same-run load" },
      scenario.boundary.epoch,
    );
    expect(secondSave.response.status).toBe(201);

    const leased = await openDecision(
      scenario.source.client,
      scenario.boundary.runId,
      scenario.boundary.epoch,
      wenwen,
    );
    expect(leased.response.status).toBe(201);
    expect(leased.body.trigger.source_event_id).toBe(source060);

    const secondLoad = await scenario.source.client.post(
      "/v1/saves/" + secondSave.body.save_id + "/load",
      {},
      scenario.boundary.epoch,
    );
    expect(secondLoad.response.status).toBe(200);
    expect(await dispatchActor(
      scenario.source.client,
      scenario.boundary.runId,
      scenario.boundary.epoch,
      wenwen,
      "secondsaved",
    )).toEqual(expectedDispatch(wenwen, source060, source061));
  });

  it("keeps Wenwen's shared 109 and 113 after Azhe commits 109 and the loaded run is resaved", async () => {
    const scenario = await prepareSharedSource();
    const firstLoad = await scenario.source.client.post(
      "/v1/saves/" + scenario.savePoint.saveId + "/load",
      {},
      scenario.boundary.epoch,
    );
    expect(firstLoad.response.status).toBe(200);

    const azhe109 = await openDecision(
      scenario.source.client,
      scenario.boundary.runId,
      scenario.boundary.epoch,
      azhe,
    );
    expect(azhe109.response.status).toBe(201);
    expect(azhe109.body.trigger.source_event_id).toBe(source109);
    const committed = await submitDecision(
      scenario.source.client,
      scenario.boundary.runId,
      scenario.boundary.epoch,
      azhe109.body,
      "prp_secondsaveaz109001",
    );
    expect(committed.response.status).toBe(200);

    const secondSave = await scenario.source.client.post<{ save_id: string }>(
      "/v1/runs/" + scenario.boundary.runId + "/saves",
      { label: "shared sources after Azhe commits 109" },
      scenario.boundary.epoch,
    );
    expect(secondSave.response.status).toBe(201);
    const secondLoad = await scenario.source.client.post(
      "/v1/saves/" + secondSave.body.save_id + "/load",
      {},
      scenario.boundary.epoch,
    );
    expect(secondLoad.response.status).toBe(200);

    expect(await dispatchActor(
      scenario.source.client,
      scenario.boundary.runId,
      scenario.boundary.epoch,
      azhe,
      "secondsharedazhe",
    )).toEqual(expectedDispatch(azhe, source113));
    expect(await dispatchActor(
      scenario.source.client,
      scenario.boundary.runId,
      scenario.boundary.epoch,
      wenwen,
      "secondsharedwenwen",
    )).toEqual(expectedDispatch(wenwen, source109, source113));
  });

  // Checked test-first on d934228: before the server fix this received
  // load_invalidated instead of load_discarded.
  it("discards Wenwen's post-save lease when imported evidence only records Azhe's shared lease", async () => {
    const imported = await importPortable(await portableWithOnlyAzheLeasingSharedSource());
    const localSave = await imported.fixture.client.post<{ save_id: string }>(
      "/v1/runs/" + imported.runId + "/saves",
      { label: "before Wenwen leases the imported shared source" },
      imported.epoch,
    );
    expect(localSave.response.status).toBe(201);

    const wenwen109 = await openDecision(
      imported.fixture.client,
      imported.runId,
      imported.epoch,
      wenwen,
    );
    expect(wenwen109.response.status).toBe(201);
    expect(wenwen109.body.trigger.source_event_id).toBe(source109);

    const loaded = await imported.fixture.client.post(
      "/v1/saves/" + localSave.body.save_id + "/load",
      {},
      imported.epoch,
    );
    expect(loaded.response.status).toBe(200);
    expect(decisionOutcome(imported.fixture.app, imported.runId, wenwen109.body.decision_id))
      .toBe("load_discarded");
    expect(await dispatchActors(
      imported.fixture.client,
      imported.runId,
      imported.epoch,
      [azhe, wenwen],
      "importedpostsave",
    )).toEqual({
      [azhe]: expectedDispatch(azhe, source109),
      [wenwen]: expectedDispatch(wenwen, source109),
    });
  });
});

describe("076e4d8 resume-order characterization", () => {
  it("records scenarios D and E across uninterrupted, same-run load, and cold portable import", async () => {
    assertOrCapture(
      "three_path",
      { D: await measureScenarioDOrE("D"), E: await measureScenarioDOrE("E") },
      RESUME_ORDER_DPRIME.three_path,
    );
  });

  it("records two witnesses that lease one shared source before the next source arrives", async () => {
    assertOrCapture(
      "shared_source",
      await measureSharedSource(),
      RESUME_ORDER_076E4D8.shared_source,
    );
  });

  it("keeps both cold imports readable after two leases close in one advance", async () => {
    assertOrCapture(
      "double_expiry",
      await measureDoubleExpiry(),
      RESUME_ORDER_076E4D8.double_expiry,
    );
  });

  it("cold-imports the archived P1-1 export twice with identical queue and dispatch", async () => {
    const actual = await measureArchivedFixture();
    expect(actual.first_import_queue).toEqual(actual.second_import_queue);
    expect(actual.first_import_dispatch).toEqual(actual.second_import_dispatch);
    assertOrCapture("archived_p1_1", actual, RESUME_ORDER_076E4D8.archived_p1_1);
  });

  it("ignores a lease issued after a save that had no lease evidence", async () => {
    assertOrCapture(
      "post_save_lease_isolation",
      await measurePostSaveLeaseIsolation(),
      expectedPostSaveLeaseIsolation,
    );
  });

  it.each([azhe, wenwen] as const)(
    "keeps each shared-source actor's 109 and 113 when %s drains first",
    async (firstActor) => {
      assertOrCapture(
        "drained_shared_source_" + firstActor,
        await measureDrainedSharedSource(firstActor),
        expectedDrainedSharedSource,
      );
    },
  );
});

if (process.env["COG_WRITE_RESUME_ORDER_FIXTURE"] === "1") {
  describe("resume-order fixture generator", () => {
    it("writes the unmodified P1-1 portable HTTP response", async () => {
      const generated = await buildArchivedP11Export();
      expect(generated).toMatchObject({
        firstSource: "evt_000060",
        secondSource: "evt_000061",
      });
      await writeFile(ARCHIVED_P11_FIXTURE, generated.raw, { encoding: "utf8", flag: "wx" });
      console.log("WROTE_RESUME_ORDER_FIXTURE " + ARCHIVED_P11_FIXTURE);
    });
  });
}
