import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

const chainHashStep = vi.hoisted(() => vi.fn());
const deterministicEntropy = vi.hoisted(() => ({ call: 0 }));

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return {
    ...actual,
    randomBytes: (size: number) => {
      const bytes = Buffer.alloc(size);
      for (let index = 0; index < size; index += 1) {
        bytes[index] = (deterministicEntropy.call * 31 + index) & 0xff;
      }
      deterministicEntropy.call += 1;
      return bytes;
    },
  };
});

vi.mock("@cog/engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@cog/engine")>();
  return {
    ...actual,
    nextEventChainHash: (...args: Parameters<typeof actual.nextEventChainHash>) => {
      chainHashStep(args[1]);
      return actual.nextEventChainHash(...args);
    },
  };
});

import type {
  AdvanceResponse,
  CommittedEvent,
  CreateRunResponse,
  ImportBody,
} from "@cog/contracts";
import {
  BUILT_IN_PROFILES,
  BUILT_IN_WORLD_CONFIG,
  EMPTY_EVENT_CHAIN_HASH,
  nextEventChainHash,
  withStateHash,
  type CanonicalJsonValue,
  type EngineState,
} from "@cog/engine";
import { createServer, type CogServer } from "../src/index.js";

interface JsonResponse<T> {
  readonly response: Response;
  readonly body: T;
  readonly raw: string;
}

class Client {
  readonly baseUrl: string;
  #cookie: string | undefined;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  async json<T>(path: string, init: RequestInit = {}): Promise<JsonResponse<T>> {
    const headers = new Headers(init.headers);
    if (this.#cookie !== undefined) headers.set("cookie", this.#cookie);
    if (init.body !== undefined && !headers.has("content-type")) headers.set("content-type", "application/json");
    const response = await fetch(this.baseUrl + path, { ...init, headers });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie !== null) this.#cookie = setCookie.split(";", 1)[0];
    const raw = await response.text();
    return { response, body: (raw === "" ? undefined : JSON.parse(raw)) as T, raw };
  }

  post<T>(path: string, value: unknown, epoch?: number): Promise<JsonResponse<T>> {
    return this.json<T>(path, {
      method: "POST",
      body: JSON.stringify(value),
      headers: epoch === undefined ? {} : { "x-run-lock-epoch": String(epoch) },
    });
  }
}

interface Fixture {
  readonly app: CogServer;
  readonly client: Client;
  readonly directory: string;
}

const fixtures: Fixture[] = [];
const FIXED_NOW = "2026-12-08T04:05:06.000Z";

async function startServer(options: { readonly forceFullEventChainHash?: boolean } = {}): Promise<Fixture> {
  const directory = await mkdtemp(join(tmpdir(), "cog-chain-hash-"));
  const app = await createServer({
    databasePath: join(directory, "game.sqlite"),
    clock: { now: () => new Date(FIXED_NOW) },
    databaseMigrationHooks: {
      forceFullEventChainHash: options.forceFullEventChainHash ?? false,
    },
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("Expected a TCP listener.");
  const fixture = {
    app,
    client: new Client("http://127.0.0.1:" + address.port),
    directory,
  };
  fixtures.push(fixture);
  return fixture;
}

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    if (fixture.app.server.listening) await fixture.app.close();
    const directory = resolve(fixture.directory);
    if (!directory.startsWith(resolve(tmpdir()))) throw new Error("Refusing to remove a non-temporary directory.");
    await rm(directory, { recursive: true, force: true });
  }
  chainHashStep.mockClear();
  deterministicEntropy.call = 0;
  vi.restoreAllMocks();
});

function mockCreateBody(worldId: string): Record<string, unknown> {
  return {
    world_config: {
      ...structuredClone(BUILT_IN_WORLD_CONFIG),
      world_id: worldId,
      event_deck: [],
    },
    profiles: structuredClone(BUILT_IN_PROFILES),
    seed: "1111222233334444",
    scheduler_mode: "mock",
  };
}

async function createMockRun(
  client: Client,
  worldId: string,
): Promise<{ readonly runId: string; readonly epoch: number }> {
  const created = await client.post<CreateRunResponse>("/v1/runs", mockCreateBody(worldId));
  expect(created.response.status).toBe(201);
  const claimed = await client.post<{ run_lock_epoch: number }>(
    "/v1/runs/" + created.body.run_id + "/claim",
    {},
  );
  expect(claimed.response.status).toBe(200);
  return { runId: created.body.run_id, epoch: claimed.body.run_lock_epoch };
}

function storedState(app: CogServer, runId: string): EngineState {
  const row = app.gameDatabase.raw.prepare("SELECT state_json FROM runs WHERE run_id = ?")
    .get(runId) as { state_json: string } | undefined;
  if (row === undefined) throw new Error("Expected stored run state.");
  return JSON.parse(row.state_json) as EngineState;
}

function chainRows(app: CogServer, runId: string): Array<{
  readonly event_json: string;
  readonly chain_hash: string;
}> {
  return app.gameDatabase.raw.prepare(
    "SELECT event_json, chain_hash FROM events WHERE run_id = ? ORDER BY seq",
  ).all(runId) as Array<{ event_json: string; chain_hash: string }>;
}

function fullChainHashes(events: EngineState["events"]): string[] {
  let chainHash = EMPTY_EVENT_CHAIN_HASH;
  return events.map((event) => {
    chainHash = nextEventChainHash(chainHash, event as unknown as CanonicalJsonValue);
    return chainHash;
  });
}

function expectStoredChainToMatchOracle(app: CogServer, runId: string): void {
  const state = storedState(app, runId);
  const rows = chainRows(app, runId);
  const oracle = fullChainHashes(state.events);
  expect(rows.map((row) => JSON.parse(row.event_json))).toEqual(state.events);
  expect(rows.map((row) => row.chain_hash)).toEqual(oracle);
  expect(state.eventChainHead).toBe(oracle.at(-1) ?? EMPTY_EVENT_CHAIN_HASH);
}

async function advance(
  client: Client,
  runId: string,
  epoch: number,
  ticks: number,
): Promise<JsonResponse<AdvanceResponse>> {
  const response = await client.post<AdvanceResponse>(
    "/v1/runs/" + runId + "/advance",
    { schema_version: "cog.v1", max_ticks: ticks },
    epoch,
  );
  expect(response.response.status).toBe(200);
  return response;
}

function appendSyntheticEvents(state: EngineState, count: number): EngineState {
  const events = [...state.events];
  let chainHash = state.eventChainHead;
  let stateVersion = state.world.state_version;
  let lastEventSeq = state.world.last_event_seq;
  for (let index = 0; index < count; index += 1) {
    stateVersion += 1;
    lastEventSeq += 1;
    const event: CommittedEvent = {
      event_id: "evt_perf_" + String(lastEventSeq).padStart(8, "0"),
      run_id: state.world.run_id,
      seq: lastEventSeq,
      state_version: stateVersion,
      tick: state.world.sim_tick,
      type: "environment_event",
      actor_id: null,
      payload: { kind: "chain_hash_probe", index },
      source: "rule",
      decision_id: null,
      proposal_id: null,
      cause_event_ids: [],
      perceived_by: [],
      log_text: "chain hash probe " + index,
    };
    events.push(event);
    chainHash = nextEventChainHash(chainHash, event as unknown as CanonicalJsonValue);
  }
  return withStateHash({
    ...state,
    world: { ...state.world, state_version: stateVersion, last_event_seq: lastEventSeq },
    events,
    eventChainHead: chainHash,
  });
}

function eventOrigins(app: CogServer, runId: string): unknown[] {
  return app.gameDatabase.raw.prepare(
    "SELECT run_id, event_id, source_timeline_id, source_event_chain_hash " +
    "FROM event_origins WHERE run_id = ? ORDER BY event_id, source_event_chain_hash",
  ).all(runId) as unknown[];
}

function resetDeterministicIds(): void {
  deterministicEntropy.call = 0;
}

async function changedPrefixScenario(forceFullEventChainHash: boolean): Promise<{
  readonly rows: ReturnType<typeof chainRows>;
  readonly origins: unknown[];
  readonly expectedHashes: string[];
}> {
  resetDeterministicIds();
  const { app, client } = await startServer({ forceFullEventChainHash });
  const run = await createMockRun(client, "wld_incremental_changed_prefix");
  const initial = storedState(app, run.runId);
  const committed = appendSyntheticEvents(initial, 3);
  app.gameDatabase.commitState(run.runId, committed, 0, initial.memories.length);

  const changedEvents = committed.events.map((event, index) => index === 1
    ? { ...event, payload: { ...event.payload, changed_prefix: true } }
    : event) as EngineState["events"];
  const changedHashes = fullChainHashes(changedEvents);
  const changedPrefix = withStateHash({
    ...committed,
    events: changedEvents,
    eventChainHead: changedHashes.at(-1) ?? EMPTY_EVENT_CHAIN_HASH,
  });
  const incoming = appendSyntheticEvents(changedPrefix, 1);
  app.gameDatabase.commitState(
    run.runId,
    incoming,
    committed.events.length,
    committed.memories.length,
  );
  return {
    rows: chainRows(app, run.runId),
    origins: eventOrigins(app, run.runId),
    expectedHashes: fullChainHashes(incoming.events),
  };
}

async function rewindScenario(forceFullEventChainHash: boolean): Promise<{
  readonly savedState: EngineState;
  readonly firstBranch: EngineState;
  readonly replayedBranch: EngineState;
  readonly origins: unknown[];
}> {
  resetDeterministicIds();
  const { app, client } = await startServer({ forceFullEventChainHash });
  const run = await createMockRun(client, "wld_incremental_rewind");
  await advance(client, run.runId, run.epoch, 2);
  const savedState = storedState(app, run.runId);
  const saved = await client.post<{ save_id: string }>(
    "/v1/runs/" + run.runId + "/saves",
    { label: "incremental rewind" },
    run.epoch,
  );
  expect(saved.response.status).toBe(201);

  await advance(client, run.runId, run.epoch, 30);
  const firstBranch = storedState(app, run.runId);
  expectStoredChainToMatchOracle(app, run.runId);

  const loaded = await client.post(
    "/v1/saves/" + saved.body.save_id + "/load",
    {},
    run.epoch,
  );
  expect(loaded.response.status).toBe(200);
  expect(storedState(app, run.runId).eventChainHead).toBe(savedState.eventChainHead);

  await advance(client, run.runId, run.epoch, 30);
  const replayedBranch = storedState(app, run.runId);
  expectStoredChainToMatchOracle(app, run.runId);
  return {
    savedState,
    firstBranch,
    replayedBranch,
    origins: eventOrigins(app, run.runId),
  };
}

async function fixtureRoundTrip(
  path: string,
  portableExport: boolean,
  forceFullEventChainHash: boolean,
): Promise<string> {
  resetDeterministicIds();
  const body = JSON.parse(await readFile(resolve(path), "utf8")) as ImportBody;
  const first = await startServer({ forceFullEventChainHash });
  const imported = await first.client.post<{ run_id: string; save_id: string }>(
    "/v1/saves/import",
    body,
  );
  expect(imported.response.status, path).toBe(201);
  expectStoredChainToMatchOracle(first.app, imported.body.run_id);
  const firstExport = await first.client.json<ImportBody>(
    "/v1/saves/" + imported.body.save_id + "/export" +
      (portableExport ? "?format=portable" : ""),
  );
  expect(firstExport.response.status, path).toBe(200);

  const second = await startServer({ forceFullEventChainHash });
  const importedAgain = await second.client.post<{ run_id: string; save_id: string }>(
    "/v1/saves/import",
    firstExport.body,
  );
  expect(importedAgain.response.status, path).toBe(201);
  const claimed = await second.client.post<{ run_lock_epoch: number }>(
    "/v1/runs/" + importedAgain.body.run_id + "/claim",
    {},
  );
  expect(claimed.response.status, path).toBe(200);
  for (let step = 0; step < 3; step += 1) {
    await advance(
      second.client,
      importedAgain.body.run_id,
      claimed.body.run_lock_epoch,
      1,
    );
    expectStoredChainToMatchOracle(second.app, importedAgain.body.run_id);
  }
  const saved = await second.client.post<{ save_id: string }>(
    "/v1/runs/" + importedAgain.body.run_id + "/saves",
    { label: "incremental fixture continuation" },
    claimed.body.run_lock_epoch,
  );
  expect(saved.response.status, path).toBe(201);
  const finalExport = await second.client.json<ImportBody>(
    "/v1/saves/" + saved.body.save_id + "/export" +
      (portableExport ? "?format=portable" : ""),
  );
  expect(finalExport.response.status, path).toBe(200);
  return finalExport.raw;
}

describe("incremental event chain hashing", () => {
  it("matches the full oracle for empty, zero-event, multi-event, and sequential HTTP commits", async () => {
    const { app, client } = await startServer();
    const run = await createMockRun(client, "wld_incremental_oracle");
    const initial = storedState(app, run.runId);
    expect(initial.events).toHaveLength(0);
    expectStoredChainToMatchOracle(app, run.runId);

    app.gameDatabase.commitState(run.runId, initial, 0, initial.memories.length);
    expectStoredChainToMatchOracle(app, run.runId);

    const first = await advance(client, run.runId, run.epoch, 1);
    expect(first.body.events.length).toBeGreaterThan(1);
    expectStoredChainToMatchOracle(app, run.runId);

    for (let commit = 0; commit < 12; commit += 1) {
      await advance(client, run.runId, run.epoch, 1);
      expectStoredChainToMatchOracle(app, run.runId);
    }
  });

  it("falls back to full hashing when the incoming prefix differs from the committed prefix", async () => {
    const candidate = await changedPrefixScenario(false);
    const base = await changedPrefixScenario(true);
    expect(base.rows.at(-1)?.chain_hash).toBe(base.expectedHashes.at(-1));
    expect(candidate.rows).toEqual(base.rows);
    expect(candidate.origins).toEqual(base.origins);
  });

  it("restarts from the loaded timeline head and preserves event origins on a replayed branch", async () => {
    const candidate = await rewindScenario(false);
    const base = await rewindScenario(true);
    expect(candidate.firstBranch.events.length).toBeGreaterThan(candidate.savedState.events.length);
    expect(candidate.replayedBranch.events).toEqual(candidate.firstBranch.events);
    expect(candidate.replayedBranch.eventChainHead).toBe(candidate.firstBranch.eventChainHead);

    let wrongPreLoadContinuation = candidate.firstBranch.eventChainHead;
    for (const event of candidate.replayedBranch.events.slice(candidate.savedState.events.length)) {
      wrongPreLoadContinuation = nextEventChainHash(
        wrongPreLoadContinuation,
        event as unknown as CanonicalJsonValue,
      );
    }
    expect(candidate.replayedBranch.eventChainHead).not.toBe(wrongPreLoadContinuation);
    expect(candidate.origins).toEqual(base.origins);
  });

  it("rolls back a failed commit transaction and safely retries the same state", async () => {
    const { app, client } = await startServer();
    const run = await createMockRun(client, "wld_incremental_retry");
    const initial = storedState(app, run.runId);
    const candidate = appendSyntheticEvents(initial, 3);
    app.gameDatabase.raw.exec(`
      CREATE TRIGGER fail_incremental_event_insert
      BEFORE INSERT ON events WHEN NEW.seq = 2
      BEGIN SELECT RAISE(ABORT, 'forced incremental commit failure'); END;
    `);

    expect(() => app.gameDatabase.commitState(
      run.runId,
      candidate,
      initial.events.length,
      initial.memories.length,
    )).toThrow(/forced incremental commit failure/u);
    expect(storedState(app, run.runId)).toEqual(initial);
    expect(chainRows(app, run.runId)).toHaveLength(0);
    expect(eventOrigins(app, run.runId)).toHaveLength(0);

    app.gameDatabase.raw.exec("DROP TRIGGER fail_incremental_event_insert");
    app.gameDatabase.commitState(
      run.runId,
      candidate,
      initial.events.length,
      initial.memories.length,
    );
    expect(chainRows(app, run.runId)).toHaveLength(3);
    expect(eventOrigins(app, run.runId)).toHaveLength(3);
    expectStoredChainToMatchOracle(app, run.runId);
  });

  it.each([
    ["tests/fixtures/legacy/42d04b5-snapshot-a.json", false],
    ["tests/fixtures/legacy/3927395-snapshot-a.json", false],
    ["apps/server/test/fixtures/076e4d8-p1-1-portable-export.json", true],
  ] as const)("matches base export bytes after round-trip continuation: %s", async (path, portable) => {
    const candidate = await fixtureRoundTrip(path, portable, false);
    const base = await fixtureRoundTrip(path, portable, true);
    expect(candidate).toBe(base);
  }, 120_000);

  it("hashes only appended events and uses the full oracle when the stored prefix is incomplete", async () => {
    const { app, client } = await startServer();
    const run = await createMockRun(client, "wld_incremental_perf_guard");
    const initial = storedState(app, run.runId);
    const first = appendSyntheticEvents(initial, 100);

    chainHashStep.mockClear();
    app.gameDatabase.commitState(run.runId, first, 0, initial.memories.length);
    expect(chainHashStep).toHaveBeenCalledTimes(100);

    const second = appendSyntheticEvents(first, 2);
    chainHashStep.mockClear();
    app.gameDatabase.commitState(run.runId, second, first.events.length, first.memories.length);
    expect(chainHashStep).toHaveBeenCalledTimes(2);

    chainHashStep.mockClear();
    app.gameDatabase.commitState(run.runId, second, second.events.length, second.memories.length);
    expect(chainHashStep).not.toHaveBeenCalled();

    const prepare = vi.spyOn(app.gameDatabase.raw, "prepare");
    app.gameDatabase.commitState(run.runId, second, second.events.length, second.memories.length);
    const preparedSql = prepare.mock.calls.map(([sql]) => String(sql)).join("\n");
    expect(preparedSql).not.toMatch(/\bCOUNT\s*\(\s*\*\s*\)/iu);
    expect(preparedSql).toMatch(/FROM events WHERE run_id = \?\s+ORDER BY seq DESC LIMIT 1/iu);
    prepare.mockRestore();

    app.gameDatabase.raw.prepare("DELETE FROM events WHERE run_id = ? AND seq = ?")
      .run(run.runId, second.events[49]?.seq);
    const third = appendSyntheticEvents(second, 1);
    chainHashStep.mockClear();
    app.gameDatabase.commitState(run.runId, third, second.events.length, second.memories.length);
    expect(chainHashStep).toHaveBeenCalledTimes(third.events.length);
  });
});
