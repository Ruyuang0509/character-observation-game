import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import type {
  ErrorResponse,
  PendingDecision,
  SaveSnapshot,
} from "@cog/contracts";
import type { EngineState } from "@cog/engine";

import {
  createServer,
  reconstructLegacyPendingDecisions,
  type CogServer,
} from "../src/index.js";

/**
 * M7 #6: every legacy transaction tape must replay under its own writer's
 * ruleset. Generated run, decision and save ids are mapped; recorded model
 * output, transaction boundaries (including empty advances) and order are not.
 */

const LEGACY_DIR = resolve("tests/fixtures/legacy");
const PRIMARY_SEED = "5f2c9a7e13b40d68";

interface LegacyFixture {
  readonly writer: string;
  readonly ruleset: "rs_core.1" | "rs_m6.1" | "rs_m6.2";
  readonly seed: string;
  readonly expectedDigests: number;
}

const FIXTURES: readonly LegacyFixture[] = [
  { writer: "87c5eda", ruleset: "rs_core.1", seed: PRIMARY_SEED, expectedDigests: 801 },
  { writer: "87c5eda", ruleset: "rs_core.1", seed: "a17c0de5b1a5e001", expectedDigests: 801 },
  { writer: "42d04b5", ruleset: "rs_m6.1", seed: PRIMARY_SEED, expectedDigests: 1_725 },
  { writer: "42d04b5", ruleset: "rs_m6.1", seed: "a17c0de5b1a5e001", expectedDigests: 1_926 },
  { writer: "3927395", ruleset: "rs_m6.2", seed: PRIMARY_SEED, expectedDigests: 924 },
  { writer: "3927395", ruleset: "rs_m6.2", seed: "a17c0de5b1a5e001", expectedDigests: 198 },
];

interface TapeExchange {
  readonly index: number;
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly request_body: unknown;
  readonly status: number;
  readonly response_body: unknown;
}

interface TapeSegment {
  readonly writer_commit: string;
  readonly ruleset: string;
  readonly seed: string;
  readonly segment: { readonly index: number; readonly count: number };
  readonly exchanges: readonly TapeExchange[];
}

interface DigestEntry {
  readonly exchange_index: number;
  readonly source: string;
  readonly state_version: number;
  readonly state_hash: string;
  readonly sim_tick: number;
}

interface DigestFile {
  readonly writer_commit: string;
  readonly ruleset: string;
  readonly seed: string;
  readonly entries: readonly DigestEntry[];
}

interface Divergence {
  readonly kind: "decision_mapping_missing" | "save_mapping_missing" | "http_status" |
    "decision_context" | "digest" | "events" | "pending";
  readonly exchange_index: number;
  readonly last_matched_state_version: number | null;
  readonly expected_state_version?: number;
  readonly detail: string;
}

interface ReplayOptions {
  readonly throughExchange?: number;
  readonly transformRequest?: (exchange: TapeExchange, requestBody: unknown) => unknown;
}

interface ReplayResult {
  readonly firstDivergence: Divergence | null;
  readonly compared: number;
  readonly digestCount: number;
  readonly currentBodies: ReadonlyMap<number, unknown>;
  readonly app: CogServer;
  readonly client: TapeClient;
  readonly currentRunId: string;
  readonly currentSaveIds: ReadonlyMap<string, string>;
}

const servers: { app: CogServer; directory: string }[] = [];

afterEach(async () => {
  for (const entry of servers.splice(0)) {
    if (entry.app.server.listening) await entry.app.close();
    const resolved = resolve(entry.directory);
    if (!resolved.startsWith(resolve(tmpdir()))) throw new Error("Refusing to remove a non-temporary directory.");
    await rm(resolved, { recursive: true, force: true });
  }
});

async function readJson<T>(name: string): Promise<T> {
  return JSON.parse(await readFile(join(LEGACY_DIR, name), "utf8")) as T;
}

async function loadTape(fixture: LegacyFixture): Promise<TapeExchange[]> {
  const prefix = `${fixture.writer}-${fixture.seed}-tape-`;
  const names = (await readdir(LEGACY_DIR)).filter((name) => name.startsWith(prefix)).sort();
  const segments = await Promise.all(names.map((name) => readJson<TapeSegment>(name)));
  expect(segments.length).toBeGreaterThan(0);
  for (const [position, segment] of segments.entries()) {
    expect(segment.writer_commit).toBe(fixture.writer);
    expect(segment.ruleset).toBe(fixture.ruleset);
    expect(segment.seed).toBe(fixture.seed);
    expect(segment.segment).toMatchObject({ index: position + 1, count: segments.length });
  }
  const exchanges = segments.flatMap((segment) => segment.exchanges);
  expect(exchanges.map((exchange) => exchange.index)).toEqual(exchanges.map((_, index) => index));
  return exchanges;
}

function digestOf(body: unknown): { state_version: number; state_hash: string } | null {
  if (body === null || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  const nested = record["state"];
  const stateHash = typeof record["state_hash"] === "string"
    ? record["state_hash"]
    : nested !== null && typeof nested === "object" &&
        typeof (nested as Record<string, unknown>)["state_hash"] === "string"
      ? (nested as Record<string, unknown>)["state_hash"] as string
      : null;
  const stateVersion = record["state_version"];
  if (typeof stateVersion !== "number" || !Number.isInteger(stateVersion) || stateHash === null) return null;
  return { state_version: stateVersion, state_hash: stateHash };
}

function eventSummary(body: unknown): string {
  if (body === null || typeof body !== "object") return "[]";
  const events = (body as { events?: unknown }).events;
  if (!Array.isArray(events)) return "[]";
  return JSON.stringify(events.map((event: Record<string, unknown>) => ({
    seq: event["seq"],
    tick: event["tick"],
    type: event["type"],
    actor_id: event["actor_id"],
    source: event["source"],
    decision_id: event["decision_id"],
    cause_event_ids: event["cause_event_ids"],
    payload: event["payload"],
    log_text: event["log_text"],
  })));
}

function responseArray(body: unknown, key: "events" | "pending_decisions"): readonly unknown[] | undefined {
  if (body === null || typeof body !== "object") return undefined;
  const value = (body as Record<string, unknown>)[key];
  return Array.isArray(value) ? value : undefined;
}

function normalizeGeneratedIds(
  value: unknown,
  currentRunId: string,
  legacyRunId: string,
  currentDecisionIds: ReadonlyMap<string, string>,
): unknown {
  if (typeof value === "string") {
    if (value === currentRunId) return legacyRunId;
    return currentDecisionIds.get(value) ?? value;
  }
  if (Array.isArray(value)) {
    return value.map((entry) =>
      normalizeGeneratedIds(entry, currentRunId, legacyRunId, currentDecisionIds));
  }
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [
    key,
    normalizeGeneratedIds(entry, currentRunId, legacyRunId, currentDecisionIds),
  ]));
}

function transitionEvents(value: unknown): unknown {
  return value;
}

function firstDifference(expected: unknown, actual: unknown, path = "$"): string {
  if (Object.is(expected, actual)) return "no scalar difference";
  if (Array.isArray(expected) && Array.isArray(actual)) {
    if (expected.length !== actual.length) {
      return `${path}.length: expected ${expected.length}, current ${actual.length}`;
    }
    for (let index = 0; index < expected.length; index += 1) {
      if (!isDeepStrictEqual(expected[index], actual[index])) {
        return firstDifference(expected[index], actual[index], `${path}[${index}]`);
      }
    }
  }
  if (expected !== null && actual !== null &&
      typeof expected === "object" && typeof actual === "object") {
    const expectedRecord = expected as Record<string, unknown>;
    const actualRecord = actual as Record<string, unknown>;
    const keys = [...new Set([...Object.keys(expectedRecord), ...Object.keys(actualRecord)])].sort();
    for (const key of keys) {
      if (!isDeepStrictEqual(expectedRecord[key], actualRecord[key])) {
        return firstDifference(expectedRecord[key], actualRecord[key], `${path}.${key}`);
      }
    }
  }
  return `${path}: expected ${JSON.stringify(expected)}, current ${JSON.stringify(actual)}`;
}

class TapeClient {
  private cookie: string | undefined;
  lockEpoch: number | undefined;
  private readonly baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  async send(method: string, path: string, body: unknown, lock: boolean): Promise<{ status: number; body: unknown }> {
    const headers = new Headers();
    if (this.cookie !== undefined) headers.set("cookie", this.cookie);
    if (body !== null && body !== undefined) headers.set("content-type", "application/json");
    if (lock && this.lockEpoch !== undefined) headers.set("x-run-lock-epoch", String(this.lockEpoch));
    const response = await fetch(this.baseUrl + path, {
      method,
      headers,
      ...(body === null || body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie !== null) this.cookie = setCookie.split(";", 1)[0];
    const text = await response.text();
    return { status: response.status, body: text === "" ? undefined : JSON.parse(text) };
  }
}

function createPointSnapshot(
  base: SaveSnapshot,
  fixture: LegacyFixture,
  create: TapeExchange,
): SaveSnapshot {
  const response = create.response_body as {
    run_id: string;
    state: SaveSnapshot["state"];
    events: SaveSnapshot["events"];
    event_chain_head: string;
  };
  expect(response.events).toEqual([]);
  expect(base.seed).toBe(PRIMARY_SEED);
  if (fixture.seed === PRIMARY_SEED) {
    expect(base.run_id).toBe(response.run_id);
    expect(base.state).toEqual(response.state);
    return structuredClone(base);
  }
  return {
    ...structuredClone(base),
    run_id: response.run_id,
    seed: fixture.seed,
    state: structuredClone(response.state),
    memories: [],
    events: [],
    event_chain_head: response.event_chain_head,
  };
}

async function replayFixture(
  fixture: LegacyFixture,
  options: ReplayOptions = {},
): Promise<ReplayResult> {
  const exchanges = await loadTape(fixture);
  const digests = await readJson<DigestFile>(`${fixture.writer}-${fixture.seed}-digests.json`);
  expect(digests).toMatchObject({
    writer_commit: fixture.writer,
    ruleset: fixture.ruleset,
    seed: fixture.seed,
  });
  expect(digests.entries).toHaveLength(fixture.expectedDigests);
  const baseSnapshot = await readJson<SaveSnapshot>(`${fixture.writer}-snapshot-a.json`);
  expect(baseSnapshot.versions.ruleset_version).toBe(fixture.ruleset);

  const create = exchanges[0];
  if (create === undefined || create.method !== "POST" || create.path !== "/v1/runs") {
    throw new Error("Tape does not start with create-run.");
  }
  const createDigest = digests.entries.find((entry) => entry.exchange_index === 0);
  expect(createDigest).toBeDefined();
  const snapshot = createPointSnapshot(baseSnapshot, fixture, create);
  expect(snapshot.state.state_version).toBe(0);
  expect(snapshot.state.state_hash).toBe(createDigest?.state_hash);
  expect(snapshot.events).toEqual([]);

  const directory = await mkdtemp(join(tmpdir(), "cog-legacy-replay-"));
  const app = await createServer({ databasePath: join(directory, "game.sqlite") });
  servers.push({ app, directory });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("Expected a TCP listener.");
  const client = new TapeClient("http://127.0.0.1:" + address.port);

  const imported = fixture.ruleset === "rs_core.1"
    ? await client.send("POST", "/v1/runs", create.request_body, false)
    : await client.send("POST", "/v1/saves/import", snapshot, false);
  expect(imported.status, JSON.stringify(imported.body)).toBe(201);
  const importedBody = imported.body as { run_id: string; state_hash: string };
  const currentRunId = importedBody.run_id;
  if (fixture.ruleset === "rs_core.1") {
    const row = app.gameDatabase.raw.prepare("SELECT state_json FROM runs WHERE run_id = ?")
      .get(currentRunId) as { state_json: string } | undefined;
    if (row === undefined) throw new Error("Created core replay run was not stored.");
    const current = JSON.parse(row.state_json) as EngineState;
    const state: EngineState = {
      ...current,
      profiles: structuredClone(snapshot.profiles),
      world: { ...structuredClone(snapshot.state), run_id: currentRunId },
      memories: structuredClone(snapshot.memories),
      events: structuredClone(snapshot.events),
      pendingDecisions: [],
      eventChainHead: snapshot.event_chain_head,
      runtime: {
        ...current.runtime,
        decisions: {},
        inFlight: {},
        lastModelDecisionTick: {},
        rulesetVersion: "rs_core.1",
      },
    };
    const versions = {
      engine_version: snapshot.versions.engine_version,
      ruleset_version: snapshot.versions.ruleset_version,
      content_version: snapshot.versions.content_version,
      scene_template_version: snapshot.versions.scene_template_version ?? snapshot.versions.content_version,
      profile_versions: Object.fromEntries(snapshot.profiles.map((profile) => [
        profile.character_id,
        profile.profile_version,
      ])),
      prompt_template_version: snapshot.versions.prompt_template_version,
      log_template_version: snapshot.versions.log_template_version,
    };
    app.gameDatabase.raw.prepare(
      "UPDATE runs SET seed = ?, state_json = ?, versions_json = ?, " +
      "writer_evidence_json = NULL, writer_started = 0, local_continuation_exception = 0 " +
      "WHERE run_id = ?",
    ).run(snapshot.seed, JSON.stringify(state), JSON.stringify(versions), currentRunId);
  } else {
    expect(importedBody.state_hash).toBe(createDigest?.state_hash);
  }
  expect(persistedState(app, currentRunId).world.state_hash).toBe(createDigest?.state_hash);
  const pinned = app.gameDatabase.raw
    .prepare("SELECT versions_json, state_json FROM runs WHERE run_id = ?")
    .get(currentRunId) as { versions_json: string; state_json: string } | undefined;
  if (pinned === undefined) throw new Error("Imported run was not stored.");
  expect((JSON.parse(pinned.versions_json) as { ruleset_version: string }).ruleset_version)
    .toBe(fixture.ruleset);
  expect((JSON.parse(pinned.state_json) as { runtime: { rulesetVersion: string } }).runtime.rulesetVersion)
    .toBe(fixture.ruleset);

  const legacyRunId = (create.response_body as { run_id: string }).run_id;
  const legacyDigestByExchange = new Map(digests.entries.map((entry) => [entry.exchange_index, entry]));
  const decisions = new Map<string, { decision_id: string; base_state_version: number; context_digest: string }>();
  const currentDecisionIds = new Map<string, string>();
  const saves = new Map<string, string>();
  const currentBodies = new Map<number, unknown>();
  let firstDivergence: Divergence | null = null;
  let lastMatched: number | null = 0;
  let compared = 1;

  for (const legacy of exchanges.slice(1)) {
    if (options.throughExchange !== undefined && legacy.index > options.throughExchange) break;
    let path = legacy.path.replace(`/v1/runs/${legacyRunId}`, `/v1/runs/${currentRunId}`);
    let body: unknown = structuredClone(legacy.request_body);
    const legacyDecisionId = legacy.path.match(/\/decisions\/(dec_[0-9a-z]+)\/(?:proposals|abandon)$/u)?.[1];
    if (legacyDecisionId !== undefined) {
      const mapped = decisions.get(legacyDecisionId);
      if (mapped === undefined) {
        firstDivergence = {
          kind: "decision_mapping_missing",
          exchange_index: legacy.index,
          last_matched_state_version: lastMatched,
          detail: `no current decision for ${legacyDecisionId}`,
        };
        break;
      }
      path = path.replace(legacyDecisionId, mapped.decision_id);
      if (legacy.path.endsWith("/proposals")) {
        body = {
          ...(body as Record<string, unknown>),
          run_id: currentRunId,
          decision_id: mapped.decision_id,
          base_state_version: mapped.base_state_version,
          context_digest: mapped.context_digest,
        };
      }
    }
    const legacySaveId = legacy.path.match(/^\/v1\/saves\/(sav_[0-9a-z]+)\/export$/u)?.[1];
    if (legacySaveId !== undefined) {
      const mappedSave = saves.get(legacySaveId);
      if (mappedSave === undefined) {
        firstDivergence = {
          kind: "save_mapping_missing",
          exchange_index: legacy.index,
          last_matched_state_version: lastMatched,
          detail: `no current save for ${legacySaveId}`,
        };
        break;
      }
      path = path.replace(legacySaveId, mappedSave);
    }
    body = options.transformRequest?.(legacy, body) ?? body;
    const lock = legacy.method === "POST" &&
      path.startsWith(`/v1/runs/${currentRunId}/`) &&
      !path.endsWith("/claim");
    const current = await client.send(legacy.method, path, body, lock);
    currentBodies.set(legacy.index, current.body);
    if (legacy.path.endsWith("/claim") && current.status === 200) {
      client.lockEpoch = (current.body as { run_lock_epoch: number }).run_lock_epoch;
    }
    if (current.status !== legacy.status) {
      firstDivergence = {
        kind: "http_status",
        exchange_index: legacy.index,
        last_matched_state_version: lastMatched,
        detail: `${legacy.method} ${legacy.path}: legacy ${legacy.status}, current ${current.status} ` +
          (JSON.stringify(current.body) ?? "undefined").slice(0, 400),
      };
      break;
    }
    if (legacy.path.endsWith("/decisions") && legacy.status === 201) {
      const legacyDecision = legacy.response_body as {
        decision_id: string;
        legal_actions: unknown;
        response_schema: unknown;
      };
      const currentDecision = current.body as {
        decision_id: string;
        base_state_version: number;
        context_digest: string;
        legal_actions: unknown;
        response_schema: unknown;
      };
      if (!isDeepStrictEqual(currentDecision.legal_actions, legacyDecision.legal_actions) ||
          !isDeepStrictEqual(currentDecision.response_schema, legacyDecision.response_schema)) {
        firstDivergence = {
          kind: "decision_context",
          exchange_index: legacy.index,
          last_matched_state_version: lastMatched,
          detail: firstDifference(
            {
              legal_actions: legacyDecision.legal_actions,
              response_schema: legacyDecision.response_schema,
            },
            {
              legal_actions: currentDecision.legal_actions,
              response_schema: currentDecision.response_schema,
            },
          ),
        };
        break;
      }
      decisions.set(legacyDecision.decision_id, currentDecision);
      currentDecisionIds.set(currentDecision.decision_id, legacyDecision.decision_id);
    }
    if (legacy.path.endsWith("/saves") && legacy.status === 201) {
      saves.set(
        (legacy.response_body as { save_id: string }).save_id,
        (current.body as { save_id: string }).save_id,
      );
    }
    const legacyDigest = legacyDigestByExchange.get(legacy.index);
    if (legacyDigest === undefined) continue;
    const currentDigest = digestOf(current.body);
    compared += 1;
    if (currentDigest === null ||
        currentDigest.state_version !== legacyDigest.state_version ||
        currentDigest.state_hash !== legacyDigest.state_hash) {
      firstDivergence = {
        kind: "digest",
        exchange_index: legacy.index,
        last_matched_state_version: lastMatched,
        expected_state_version: legacyDigest.state_version,
        detail: `${legacyDigest.source} at legacy state_version ${legacyDigest.state_version} ` +
          `${legacyDigest.state_hash}; current ${JSON.stringify(currentDigest)}; ` +
          `legacy events ${eventSummary(legacy.response_body)}; current events ${eventSummary(current.body)}`,
      };
      break;
    }
    const legacyResponseEvents = responseArray(legacy.response_body, "events");
    if (legacyResponseEvents !== undefined) {
      const legacyEvents = transitionEvents(legacyResponseEvents);
      const currentEvents = transitionEvents(normalizeGeneratedIds(
        responseArray(current.body, "events"),
        currentRunId,
        legacyRunId,
        currentDecisionIds,
      ));
      if (!isDeepStrictEqual(currentEvents, legacyEvents)) {
        firstDivergence = {
          kind: "events",
          exchange_index: legacy.index,
          last_matched_state_version: lastMatched,
          expected_state_version: legacyDigest.state_version,
          detail: `committed events differ at ${firstDifference(legacyEvents, currentEvents)}; ` +
            `legacy ${eventSummary(legacy.response_body)}; current ${eventSummary(current.body)}`,
        };
        break;
      }
    }
    const legacyPending = responseArray(legacy.response_body, "pending_decisions");
    if (legacyPending !== undefined) {
      const currentPending = responseArray(current.body, "pending_decisions");
      if (!isDeepStrictEqual(currentPending, legacyPending)) {
        firstDivergence = {
          kind: "pending",
          exchange_index: legacy.index,
          last_matched_state_version: lastMatched,
          expected_state_version: legacyDigest.state_version,
          detail: `pending decisions differ: legacy ${JSON.stringify(legacyPending)}; ` +
            `current ${JSON.stringify(currentPending)}`,
        };
        break;
      }
    }
    lastMatched = legacyDigest.state_version;
  }

  return {
    firstDivergence,
    compared,
    digestCount: digests.entries.length,
    currentBodies,
    app,
    client,
    currentRunId,
    currentSaveIds: saves,
  };
}

function persistedState(app: CogServer, runId: string): EngineState {
  const row = app.gameDatabase.raw.prepare("SELECT state_json FROM runs WHERE run_id = ?")
    .get(runId) as { state_json: string } | undefined;
  if (row === undefined) throw new Error("Replay run was not persisted.");
  return JSON.parse(row.state_json) as EngineState;
}

function coreIdleQueue(state: EngineState): PendingDecision[] {
  return state.pendingDecisions.filter((pending) => pending.reason === "idle");
}

describe("M7 #6 legacy tapes under their original rulesets", () => {
  it("discovers every recorded writer/seed digest fixture", async () => {
    const actual = (await readdir(LEGACY_DIR))
      .filter((name) => name.endsWith("-digests.json"))
      .sort();
    const expected = FIXTURES
      .map((fixture) => `${fixture.writer}-${fixture.seed}-digests.json`)
      .sort();
    expect(actual).toEqual(expected);
    expect(FIXTURES.reduce((sum, fixture) => sum + fixture.expectedDigests, 0)).toBe(6_375);
  });

  it("does not promote an untaped core.1 prefix into a portable resume start", async () => {
    const fixture = FIXTURES.find((entry) =>
      entry.writer === "87c5eda" && entry.seed === PRIMARY_SEED);
    if (fixture === undefined) throw new Error("Primary core.1 fixture is absent.");
    const replay = await replayFixture(fixture, { throughExchange: 9 });
    expect(replay.firstDivergence).toBeNull();
    const saveId = [...replay.currentSaveIds.values()].at(-1);
    if (saveId === undefined) throw new Error("Exchange 8 save was not mapped.");

    const portable = await replay.client.send(
      "GET",
      `/v1/saves/${saveId}/export?format=portable`,
      null,
      false,
    );
    expect(portable.status, JSON.stringify(portable.body)).toBe(422);
    expect((portable.body as ErrorResponse).error.restore_issues).toContainEqual(
      expect.objectContaining({ code: "REPLAY_EVIDENCE_MISSING" }),
    );

    const bare = await replay.client.send("GET", `/v1/saves/${saveId}/export`, null, false);
    expect(bare.status).toBe(200);
    const beforeRuns = (replay.app.gameDatabase.raw.prepare("SELECT COUNT(*) AS count FROM runs")
      .get() as { count: number }).count;
    const beforeSaves = (replay.app.gameDatabase.raw.prepare("SELECT COUNT(*) AS count FROM saves")
      .get() as { count: number }).count;
    const imported = await replay.client.send("POST", "/v1/saves/import", bare.body, false);
    expect(imported.status, JSON.stringify(imported.body)).toBe(422);
    expect((imported.body as ErrorResponse).error.restore_issues).not.toHaveLength(0);
    expect((replay.app.gameDatabase.raw.prepare("SELECT COUNT(*) AS count FROM runs")
      .get() as { count: number }).count).toBe(beforeRuns);
    expect((replay.app.gameDatabase.raw.prepare("SELECT COUNT(*) AS count FROM saves")
      .get() as { count: number }).count).toBe(beforeSaves);
  }, 120_000);

  it("preserves all three core.1 idle turns locally and rejects the ambiguous bare import", async () => {
    const fixture = FIXTURES.find((entry) =>
      entry.writer === "87c5eda" && entry.seed === PRIMARY_SEED);
    if (fixture === undefined) throw new Error("Primary core.1 fixture is absent.");
    const replay = await replayFixture(fixture, { throughExchange: 4 });
    expect(replay.firstDivergence).toBeNull();
    const expected = ["chr_azhe", "chr_wenwen", "chr_xiaoqing"].map((actorId) => ({
      actor_id: actorId,
      reason: "idle",
      source_event_id: null,
      not_before_tick: 1081,
    }));
    expect(coreIdleQueue(persistedState(replay.app, replay.currentRunId))).toEqual(expected);

    const saved = await replay.client.send(
      "POST",
      `/v1/runs/${replay.currentRunId}/saves`,
      { label: "core idle boundary" },
      true,
    );
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const saveId = (saved.body as { save_id: string }).save_id;
    const loaded = await replay.client.send("POST", `/v1/saves/${saveId}/load`, null, true);
    expect(loaded.status, JSON.stringify(loaded.body)).toBe(200);
    expect(coreIdleQueue(persistedState(replay.app, replay.currentRunId))).toEqual(expected);

    const bare = await replay.client.send("GET", `/v1/saves/${saveId}/export`, null, false);
    expect(bare.status).toBe(200);
    const beforeRuns = (replay.app.gameDatabase.raw.prepare("SELECT COUNT(*) AS count FROM runs")
      .get() as { count: number }).count;
    const beforeSaves = (replay.app.gameDatabase.raw.prepare("SELECT COUNT(*) AS count FROM saves")
      .get() as { count: number }).count;
    const imported = await replay.client.send("POST", "/v1/saves/import", bare.body, false);
    expect(imported.status, JSON.stringify(imported.body)).toBe(422);
    expect((imported.body as ErrorResponse).error.restore_issues).toContainEqual(expect.objectContaining({
      code: "PLAN_EVIDENCE_MISSING",
      actor_id: "chr_azhe",
    }));
    expect((replay.app.gameDatabase.raw.prepare("SELECT COUNT(*) AS count FROM runs")
      .get() as { count: number }).count).toBe(beforeRuns);
    expect((replay.app.gameDatabase.raw.prepare("SELECT COUNT(*) AS count FROM saves")
      .get() as { count: number }).count).toBe(beforeSaves);
  }, 120_000);

  it("cold-restores the rs_m6.1 continuation queued at exchange 230", async () => {
    const fixture = FIXTURES.find((entry) =>
      entry.writer === "42d04b5" && entry.seed === PRIMARY_SEED);
    if (fixture === undefined) throw new Error("Primary rs_m6.1 fixture is absent.");
    const replay = await replayFixture(fixture, { throughExchange: 230 });
    expect(replay.firstDivergence).toBeNull();
    const expectedPending = [{
      actor_id: "chr_wenwen",
      reason: "plan_complete" as const,
      source_event_id: "evt_000138",
      not_before_tick: 1326,
    }];
    expect(replay.currentBodies.get(230)).toMatchObject({
      sim_tick: 1326,
      pending_decisions: expectedPending,
    });

    const saved = await replay.client.send(
      "POST",
      `/v1/runs/${replay.currentRunId}/saves`,
      { label: "m6.1 continuation boundary" },
      true,
    );
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const saveId = (saved.body as { save_id: string }).save_id;
    const bare = await replay.client.send("GET", `/v1/saves/${saveId}/export`, null, false);
    expect(bare.status).toBe(200);
    const restored = reconstructLegacyPendingDecisions(bare.body as SaveSnapshot);
    expect(restored).toEqual(expectedPending);
  }, 180_000);

  it("preserves the rs_m6.1 pending trigger at the original first-divergence boundary", async () => {
    const fixture = FIXTURES.find((entry) =>
      entry.writer === "42d04b5" && entry.seed === PRIMARY_SEED);
    if (fixture === undefined) throw new Error("Primary rs_m6.1 fixture is absent.");
    const replay = await replayFixture(fixture, { throughExchange: 206 });
    expect(replay.firstDivergence).toBeNull();

    expect(replay.currentBodies.get(202)).toMatchObject({
      sim_tick: 1318,
      state_version: 180,
      pending_decisions: expect.arrayContaining([{
        actor_id: "chr_xiaoqing",
        reason: "plan_complete",
        source_event_id: "evt_000102",
        not_before_tick: 1318,
      }]),
    });
    expect(replay.currentBodies.get(205)).toMatchObject({
      sim_tick: 1318,
      state_version: 181,
      stopped_by: "decision_grace",
      events: [],
    });
    expect(replay.currentBodies.get(206)).toMatchObject({
      actor_id: "chr_xiaoqing",
      trigger: {
        reason: "plan_complete",
        source_event_id: "evt_000102",
      },
    });
  }, 120_000);

  it("reports the exact first divergence when a mid-tape model output is altered", async () => {
    const fixture = FIXTURES.find((entry) =>
      entry.writer === "42d04b5" && entry.seed === PRIMARY_SEED);
    if (fixture === undefined) throw new Error("Primary rs_m6.1 fixture is absent.");
    const replay = await replayFixture(fixture, {
      throughExchange: 201,
      transformRequest(exchange, requestBody) {
        if (exchange.index !== 201 || requestBody === null || typeof requestBody !== "object") {
          return requestBody;
        }
        const request = requestBody as { output: Record<string, unknown> };
        return {
          ...request,
          output: {
            ...request.output,
            appraisal: { target_id: "chr_xiaoqing", feeling: "cooler" },
          },
        };
      },
    });
    expect(replay.firstDivergence).toMatchObject({
      kind: "digest",
      exchange_index: 201,
      last_matched_state_version: 179,
      expected_state_version: 180,
    });
  }, 120_000);

  for (const fixture of FIXTURES) {
    it(
      `replays ${fixture.writer} ${fixture.ruleset} seed ${fixture.seed} with every digest equal`,
      async () => {
        const replay = await replayFixture(fixture);
        expect(replay.firstDivergence).toBeNull();
        expect(replay.compared).toBe(fixture.expectedDigests);
        expect(replay.compared).toBe(replay.digestCount);
      },
      600_000,
    );
  }
});
