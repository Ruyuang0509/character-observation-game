import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";

import { validateContract } from "@cog/contracts";
import type {
  ActionProposal,
  AdvanceResponse,
  BudgetLimitsResponse,
  BudgetPermitRequest,
  BudgetPermitResponse,
  BudgetReport,
  BudgetSettlementResponse,
  CommittedEvent,
  CommitResult,
  CreateRunRequest,
  CreateRunResponse,
  DecisionContext,
  DramaticDecisionRecord,
  ErrorCode,
  ErrorResponse,
  ImportBody,
  ModelOutput,
  PendingDecision,
  ResolvedStart,
  ResumedLegacyEnvelope,
  RestoreWithEvidence,
  RunSummary,
  SaveSnapshot,
  WorldConfig,
} from "@cog/contracts";
import {
  BUILT_IN_PROFILES,
  BUILT_IN_WORLD_CONFIG,
  EMPTY_EVENT_CHAIN_HASH,
  SeededRng,
  advance,
  appendReplayDecisionRecord,
  appendReplayStep,
  apply,
  canonicalJson,
  createBuiltInSample,
  createReplayTrace,
  enqueuePendingDecision,
  issueDecision,
  nextEventChainHash,
  resumeEvidenceFromState,
  runtimeWithPlanCompleteReset,
  sha256,
  stateHash,
  utf8Bytes,
  withStateHash,
  type CanonicalJsonValue,
  type EngineState,
  type WorldState,
} from "@cog/engine";
import { createServer, type CogServer, type ServerClock, type ServerOptions } from "../src/index.js";

interface ProviderRequestFixtureModule {
  readonly ANTHROPIC_REPAIR_BOUND_VERSION: string;
  readonly ANTHROPIC_REPAIR_BYTE_CAP: number;
  readonly buildAnthropicRequest: (
    context: DecisionContext,
    repair?: { readonly kind: string; readonly details: readonly string[] },
  ) => {
    readonly max_tokens: number;
    readonly messages: readonly { readonly role: "user"; readonly content: string }[];
    readonly [key: string]: unknown;
  };
  readonly freezeAnthropicRequest: (request: {
    readonly [key: string]: unknown;
  }) => Promise<{
    readonly body_digest: string;
    readonly body_byte_length: number;
  }>;
  readonly computeAnthropicRepairPermitBounds: (input: {
    readonly verified_base_body_byte_length: number;
    readonly max_output_tokens: number;
    readonly rates: {
      readonly input: number;
      readonly output: number;
      readonly cacheRead: number;
      readonly cacheWrite: number;
    };
  }) => {
    readonly input_tokens_upper_bound: number;
  };
}

const providerRequestFixtureSpecifier: string = "@cog/provider-anthropic";
const {
  ANTHROPIC_REPAIR_BOUND_VERSION,
  ANTHROPIC_REPAIR_BYTE_CAP,
  buildAnthropicRequest,
  computeAnthropicRepairPermitBounds,
  freezeAnthropicRequest,
} = await import(providerRequestFixtureSpecifier) as ProviderRequestFixtureModule;

interface JsonResponse<T> {
  readonly response: Response;
  readonly body: T;
}

class Client {
  private cookie: string | undefined;

  readonly baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  sessionCookie(): string | undefined {
    return this.cookie;
  }

  useSessionCookie(value: string): void {
    this.cookie = value;
  }

  async json<T>(path: string, init: RequestInit = {}): Promise<JsonResponse<T>> {
    const headers = new Headers(init.headers);
    if (this.cookie !== undefined) headers.set("cookie", this.cookie);
    if (init.body !== undefined && !headers.has("content-type")) headers.set("content-type", "application/json");
    const response = await fetch(this.baseUrl + path, { ...init, headers });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie !== null) this.cookie = setCookie.split(";", 1)[0];
    const text = await response.text();
    return { response, body: (text === "" ? undefined : JSON.parse(text)) as T };
  }

  post<T>(path: string, value: unknown, epoch?: number): Promise<JsonResponse<T>> {
    return this.json<T>(path, {
      method: "POST",
      body: JSON.stringify(value),
      headers: epoch === undefined ? {} : { "x-run-lock-epoch": String(epoch) },
    });
  }

  put<T>(path: string, value: unknown, epoch?: number): Promise<JsonResponse<T>> {
    const paidPermitPath = /^\/v1\/runs\/[^/]+\/budget\/requests\/[^/]+$/u.test(path);
    return this.json<T>(path, {
      method: "PUT",
      body: JSON.stringify(value),
      headers: {
        ...(epoch === undefined ? {} : { "x-run-lock-epoch": String(epoch) }),
        ...(paidPermitPath
          ? { "x-cog-paid-dispatch": ANTHROPIC_REPAIR_BOUND_VERSION }
          : {}),
      },
    });
  }
}

interface Fixture {
  readonly app: CogServer;
  readonly client: Client;
  readonly databasePath: string;
  readonly directory: string;
}

const fixtures: Fixture[] = [];

async function startServer(options: Omit<ServerOptions, "databasePath"> = {}, databasePath?: string): Promise<Fixture> {
  const directory = databasePath === undefined
    ? await mkdtemp(join(tmpdir(), "cog-server-"))
    : resolve(databasePath, "..");
  const path = databasePath ?? join(directory, "game.sqlite");
  const app = await createServer({ ...options, databasePath: path });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("Expected a TCP listener.");
  const fixture = { app, client: new Client("http://127.0.0.1:" + address.port), databasePath: path, directory };
  fixtures.push(fixture);
  return fixture;
}

afterEach(async () => {
  const uniqueDirectories = new Set(fixtures.map((fixture) => fixture.directory));
  for (const fixture of fixtures.splice(0)) {
    if (fixture.app.server.listening) await fixture.app.close();
  }
  for (const directory of uniqueDirectories) {
    const resolved = resolve(directory);
    if (!resolved.startsWith(resolve(tmpdir()))) throw new Error("Refusing to remove a non-temporary test directory.");
    await rm(resolved, { recursive: true, force: true });
  }
});

function createBody(worldId = BUILT_IN_WORLD_CONFIG.world_id): Record<string, unknown> {
  return {
    world_config: { ...structuredClone(BUILT_IN_WORLD_CONFIG), world_id: worldId },
    profiles: structuredClone(BUILT_IN_PROFILES),
    seed: "1111222233334444",
  };
}

async function createRun(client: Client, worldId?: string): Promise<{ runId: string; epoch: number }> {
  const created = await client.post<{ run_id: string }>("/v1/runs", createBody(worldId));
  expect(created.response.status).toBe(201);
  const claimed = await client.post<{ run_lock_epoch: number }>("/v1/runs/" + created.body.run_id + "/claim", {});
  expect(claimed.response.status).toBe(200);
  return { runId: created.body.run_id, epoch: claimed.body.run_lock_epoch };
}

function fixtureFor(client: Client): Fixture {
  const fixture = fixtures.find((entry) => entry.client.baseUrl === client.baseUrl);
  if (fixture === undefined) throw new Error("No server fixture for client.");
  return fixture;
}

async function decision(client: Client, runId: string, epoch: number, actorId: string): Promise<DecisionContext> {
  const app = fixtureFor(client).app;
  if (app.gameDatabase.getOpenDecision(runId, actorId) === undefined) {
    const state = storedState(app, runId);
    const hasDueTrigger = state.pendingDecisions.some((pending) =>
      pending.actor_id === actorId &&
      pending.not_before_tick <= state.world.sim_tick &&
      pending.source_event_id !== null &&
      state.events.some((event) => event.event_id === pending.source_event_id));
    if (!hasDueTrigger) queueDramatic(app, runId, actorId);
  }
  const opened = await client.post<DecisionContext>("/v1/runs/" + runId + "/decisions", {
    schema_version: "cog.v1",
    actor_id: actorId,
    kind: "character_action",
  }, epoch);
  expect(opened.response.status).toBe(201);
  return opened.body;
}

class MemoryStorage implements Storage {
  readonly #values = new Map<string, string>();

  get length(): number {
    return this.#values.size;
  }

  clear(): void {
    this.#values.clear();
  }

  getItem(key: string): string | null {
    return this.#values.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.#values.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.#values.delete(key);
  }

  setItem(key: string, value: string): void {
    this.#values.set(key, value);
  }
}

/** Frozen copy of b72f972 ApiClient.acquireBudgetPermit's wire path. */
interface B72AnthropicPermitRequest {
  readonly schema_version: "cog.v1";
  readonly request_id: string;
  readonly decision_id: string;
  readonly request_variant: "initial" | "truncation_retry" | "provider_retry";
  readonly retry_of_request_id: string | null;
  readonly cause_id: string;
  readonly semantic_attempt: number;
  readonly transport_order: number;
  readonly template_id: string;
  readonly model: string;
  readonly body_digest: string;
  readonly body_byte_length: number;
  readonly max_tokens: number;
  readonly input_tokens_upper_bound: number;
  readonly output_tokens_upper_bound: number;
  readonly total_tokens_upper_bound: number;
  readonly cost_upper_bound_usd: number;
  readonly cost_upper_bound_nanos: number;
  readonly price_table_version: string;
  readonly rates: {
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
  };
}

class B72ApiClientPath {
  private readonly client: Client;
  private readonly runId: string;
  private readonly lockEpoch: number;
  private readonly repairBoundVersion: string | undefined;

  constructor(
    client: Client,
    runId: string,
    lockEpoch: number,
    repairBoundVersion?: string,
  ) {
    this.client = client;
    this.runId = runId;
    this.lockEpoch = lockEpoch;
    this.repairBoundVersion = repairBoundVersion;
  }

  acquireBudgetPermit<T = BudgetPermitResponse>(
    request: B72AnthropicPermitRequest,
  ): Promise<JsonResponse<T>> {
    const body: BudgetPermitRequest = {
      schema_version: request.schema_version,
      dispatch: {
        cause_id: request.cause_id,
        semantic_attempt: request.semantic_attempt,
        transport_order: request.transport_order,
        body_digest: request.body_digest,
      },
      decision_id: request.decision_id,
      model: request.model,
      price_table_version: request.price_table_version,
      request_variant: request.request_variant,
      retry_of_request_id: request.retry_of_request_id,
      input_tokens_upper_bound: request.input_tokens_upper_bound,
      max_output_tokens: request.max_tokens,
    };
    if (!validateContract("BudgetPermitRequest", body)) {
      throw new Error("b72f972 permit envelope failed its contract.");
    }
    const bodyBytes = JSON.stringify(body);
    return this.client.json<T>(
      "/v1/runs/" + this.runId + "/budget/requests/" + encodeURIComponent(request.request_id),
      {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-run-lock-epoch": String(this.lockEpoch),
          ...(this.repairBoundVersion === undefined
            ? {}
            : { "x-cog-paid-dispatch": this.repairBoundVersion }),
        },
        body: bodyBytes,
      },
    );
  }
}

function b72PermitRequest(
  requestId: string,
  decisionContext: DecisionContext,
  negotiatedCauseId: string,
  bodyDigest: string,
  bodyByteLength: number,
  inputTokensUpperBound: number,
  maxTokens: number,
  semanticAttempt = 2,
): B72AnthropicPermitRequest {
  return {
    schema_version: "cog.v1",
    request_id: requestId,
    decision_id: decisionContext.decision_id,
    request_variant: "initial",
    retry_of_request_id: null,
    cause_id: negotiatedCauseId,
    semantic_attempt: semanticAttempt,
    transport_order: 1,
    template_id: decisionContext.prompt_template_version,
    model: "claude-haiku-5-5",
    body_digest: bodyDigest,
    body_byte_length: bodyByteLength,
    max_tokens: maxTokens,
    input_tokens_upper_bound: inputTokensUpperBound,
    output_tokens_upper_bound: maxTokens,
    total_tokens_upper_bound: inputTokensUpperBound + maxTokens,
    cost_upper_bound_usd: 0,
    cost_upper_bound_nanos: 0,
    price_table_version: "anthropic-2026-12-05",
    rates: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

async function paidDecision(
  client: Client,
  runId: string,
  epoch: number,
  actorId: string,
): Promise<{ readonly context: DecisionContext; readonly causeId: string }> {
  const app = fixtureFor(client).app;
  if (app.gameDatabase.getOpenDecision(runId, actorId) === undefined) {
    const state = storedState(app, runId);
    const hasDueTrigger = state.pendingDecisions.some((pending) =>
      pending.actor_id === actorId &&
      pending.not_before_tick <= state.world.sim_tick &&
      pending.source_event_id !== null &&
      state.events.some((event) => event.event_id === pending.source_event_id));
    if (!hasDueTrigger) queueDramatic(app, runId, actorId);
  }
  const opened = await client.json<DecisionContext>("/v1/runs/" + runId + "/decisions", {
    method: "POST",
    body: JSON.stringify({
      schema_version: "cog.v1",
      actor_id: actorId,
      kind: "character_action",
    }),
    headers: {
      "content-type": "application/json",
      "x-run-lock-epoch": String(epoch),
      "x-cog-paid-dispatch": "1",
    },
  });
  expect(opened.response.status).toBe(201);
  expect(opened.response.headers.get("x-cog-paid-dispatch")).toBe("1");
  const causeId = opened.response.headers.get("x-cog-cause-id");
  if (causeId === null) throw new Error("Expected a negotiated cause id.");
  return { context: opened.body, causeId };
}

function waitOutput(minutes = 1): ModelOutput {
  return {
    action_type: "wait",
    target_id: "none",
    affordance_id: "none",
    item_id: "none",
    item_mode: "none",
    utterance: "",
    tone: "none",
    share_fact_id: "none",
    wait_minutes: minutes,
    intent: "",
    appraisal: { target_id: "none", feeling: "none" },
    desired_but_unavailable: "",
  };
}

function proposal(context: DecisionContext, proposalId: string, output: ModelOutput = waitOutput(), attempt = 1): ActionProposal {
  return {
    schema_version: "cog.v1",
    run_id: context.run_id,
    decision_id: context.decision_id,
    proposal_id: proposalId,
    base_state_version: context.base_state_version,
    context_digest: context.context_digest,
    attempt,
    output,
    client_meta: {
      provider: "mock",
      model: "deterministic-fixture",
      latency_ms: 1,
      usage: { input_tokens: 10, output_tokens: 5 },
    },
  };
}

async function submit(
  client: Client,
  runId: string,
  epoch: number,
  context: DecisionContext,
  body: ActionProposal,
): Promise<JsonResponse<CommitResult>> {
  return client.post<CommitResult>(
    "/v1/runs/" + runId + "/decisions/" + context.decision_id + "/proposals",
    body,
    epoch,
  );
}

function expectError(result: JsonResponse<ErrorResponse>, code: ErrorCode, status: number): void {
  expect(result.response.status).toBe(status);
  expect(result.body.error.code).toBe(code);
  expect(result.body.error.http_status).toBe(status);
}

function storedState(app: CogServer, runId: string): EngineState {
  const row = app.gameDatabase.raw.prepare("SELECT state_json FROM runs WHERE run_id = ?")
    .get(runId) as { state_json: string } | undefined;
  if (row === undefined) throw new Error("Missing stored run.");
  return JSON.parse(row.state_json) as EngineState;
}

function startExampleBody(): Record<string, unknown> {
  const profiles = structuredClone(BUILT_IN_PROFILES.slice(0, 2));
  const first = profiles[0];
  const second = profiles[1];
  if (first === undefined || second === undefined) throw new Error("Expected two profiles.");
  first.character_id = "chr_a";
  first.name = "A";
  first.backstory_facts = [];
  first.secrets = [];
  second.character_id = "chr_b";
  second.name = "B";
  second.backstory_facts = [];
  second.secrets = [];
  const world = structuredClone(BUILT_IN_WORLD_CONFIG);
  world.world_id = "wld_start_example";
  world.content_version = "custom.1";
  world.scene_template_version = "scene.2";
  world.scene = {
    scene_id: "scn_start_example",
    grid: { width: 6, height: 4, blocked_tiles: [] },
    locations: [
      {
        location_id: "loc_bedroom",
        name: "Bedroom",
        bounds: { x: 1, y: 1, w: 1, h: 1 },
        connects_to: ["loc_shared"],
        room_kind: "bedroom",
      },
      {
        location_id: "loc_shared",
        name: "Shared",
        bounds: { x: 3, y: 1, w: 2, h: 1 },
        connects_to: ["loc_bedroom"],
        room_kind: "shared",
      },
    ],
    objects: [],
  };
  world.items = [];
  world.initial_relationships = [];
  world.event_deck = [];
  return {
    world_config: world,
    profiles,
    seed: "1111222233334444",
  };
}

function characterStarts(response: CreateRunResponse): ResolvedStart[] {
  return response.state.characters.map((character) => ({
    character_id: character.character_id,
    location_id: character.location_id,
    position: character.position,
  }));
}

function asUnmarkedSnapshot(source: SaveSnapshot): SaveSnapshot {
  const snapshot = structuredClone(source) as SaveSnapshot & Record<string, unknown>;
  delete snapshot.initial_starts;
  delete snapshot.resume_evidence;
  delete snapshot.decision_records;
  delete snapshot.replay_trace;
  delete snapshot.replay_segments;
  const versions = snapshot.versions as SaveSnapshot["versions"] & Record<string, unknown>;
  delete versions.contract_revision;
  delete versions.scene_template_version;
  delete versions.profile_versions;
  const worldConfig = snapshot.world_config as WorldConfig & Record<string, unknown>;
  delete worldConfig.scene_template_version;
  for (const location of worldConfig.scene.locations as unknown as Array<Record<string, unknown>>) {
    delete location["room_kind"];
  }
  return snapshot;
}

function normalizedDecisionRecords(
  records: readonly DramaticDecisionRecord[],
): DramaticDecisionRecord[] {
  return records.map((record) => ({
    ...structuredClone(record),
    result: {
      ...structuredClone(record.result),
      run_id: "run_normalized",
      events: record.result.events.map((event) => ({ ...event, run_id: "run_normalized" })),
    },
  })) as DramaticDecisionRecord[];
}

function rawJsonAtByteLength(value: unknown, byteLength: number): string {
  const json = JSON.stringify(value);
  const bytes = utf8Bytes(json).length;
  if (bytes > byteLength) throw new Error("Fixture is already larger than its requested byte length.");
  return json + " ".repeat(byteLength - bytes);
}

function runCount(app: CogServer): number {
  return (app.gameDatabase.raw.prepare("SELECT COUNT(*) AS count FROM runs").get() as { count: number }).count;
}

function saveCount(app: CogServer): number {
  return (app.gameDatabase.raw.prepare("SELECT COUNT(*) AS count FROM saves").get() as { count: number }).count;
}

async function jsonFixture<T>(relativePath: string): Promise<T> {
  return JSON.parse(await readFile(resolve(relativePath), "utf8")) as T;
}

interface CapturedCoreLoadScenario {
  readonly status: number;
  readonly sim_tick: number;
  readonly state_version: number;
  readonly event_count: number;
  readonly pending_decisions: readonly PendingDecision[];
  readonly open_decisions: readonly unknown[];
}

interface CapturedCoreLoadBaseline {
  readonly source_commit: "bec591a";
  readonly scenarios: Readonly<Record<string, CapturedCoreLoadScenario>>;
}

async function capturedCoreLoadScenario(name: string): Promise<CapturedCoreLoadScenario> {
  const baseline = await jsonFixture<CapturedCoreLoadBaseline>(
    "apps/server/test/fixtures/bec591a-core-load-baseline.json",
  );
  const scenario = baseline.scenarios[name];
  if (scenario === undefined) throw new Error("Missing captured bec591a scenario: " + name);
  return scenario;
}

function expectCapturedCoreLoad(
  loaded: JsonResponse<{
    readonly state_version: number;
    readonly sim_tick: number;
    readonly state_hash: string;
    readonly event_count: number;
  }>,
  state: EngineState,
  snapshot: SaveSnapshot,
  baseline: CapturedCoreLoadScenario,
): void {
  expect(loaded.response.status).toBe(baseline.status);
  expect(loaded.body).toMatchObject({
    state_version: baseline.state_version,
    sim_tick: baseline.sim_tick,
    event_count: baseline.event_count,
  });
  expect(state.world.state_version).toBe(baseline.state_version);
  expect(state.world.sim_tick).toBe(baseline.sim_tick);
  expect(state.world).toEqual(snapshot.state);
  expect(state.events).toEqual(snapshot.events);
  expect(loaded.body.state_hash).toBe(snapshot.state.state_hash);
  expect(coreIdleQueue(state)).toEqual(baseline.pending_decisions);
  expect(Object.values(state.runtime.decisions)).toEqual(baseline.open_decisions);
}

type CoreImportEntryPoint = "bare" | "restore" | "versioned_1_1" | "resume_start";

function markCoreRuleset(snapshot: SaveSnapshot): SaveSnapshot {
  const marked = structuredClone(snapshot);
  marked.versions.ruleset_version = "rs_core.1";
  return marked;
}

async function untapedCoreImportBody(
  entryPoint: CoreImportEntryPoint,
  client: Client,
): Promise<ImportBody> {
  const { runId, epoch } = await createRun(client, "wld_untaped_core_import");
  const saved = await client.post<{ save_id: string }>(
    "/v1/runs/" + runId + "/saves",
    { label: "untaped core import source" },
    epoch,
  );
  expect(saved.response.status).toBe(201);
  const exported = await client.json<SaveSnapshot>(
    "/v1/saves/" + saved.body.save_id + "/export",
  );
  expect(exported.response.status).toBe(200);
  const versioned = markCoreRuleset(exported.body);
  if (entryPoint === "versioned_1_1") return versioned;
  const bare = asUnmarkedSnapshot(versioned);
  if (entryPoint === "bare") return bare;
  const replayTrace = versioned.replay_trace;
  if (versioned.initial_starts === undefined || replayTrace === undefined) {
    throw new Error("Versioned save fixture is missing restore evidence.");
  }
  if (entryPoint === "resume_start") {
    const firstVersion = bare.events[0]?.state_version ?? bare.state.state_version;
    const resumed: ResumedLegacyEnvelope = {
      snapshot: bare as ResumedLegacyEnvelope["snapshot"],
      prefix_snapshot: {
        ...structuredClone(bare),
        events: [],
      } as ResumedLegacyEnvelope["prefix_snapshot"],
      resume_start: {
        contract_revision: "1.1",
        prefix_through_seq: bare.state.last_event_seq,
        prefix_state_version: bare.state.state_version,
        prefix_sim_tick: bare.state.sim_tick,
        prefix_state_hash: bare.state.state_hash,
        prefix_event_chain_head: bare.event_chain_head,
        prefix_ruleset_version: "rs_core.1",
        unverified_state_versions: { from: firstVersion, to: bare.state.state_version },
      },
      replay_segments: [{
        ...replayTrace,
        decision_records: [],
        steps: [],
        checks: [replayTrace.checks[0]],
      }],
    };
    return resumed;
  }
  const restore: RestoreWithEvidence = {
    snapshot: bare,
    initial_starts: versioned.initial_starts,
    replay_trace: replayTrace,
    ...(versioned.replay_segments === undefined
      ? {}
      : { replay_segments: versioned.replay_segments }),
  };
  return restore;
}

async function importCoreWriterCreatePoint(
  client: Client,
): Promise<{ readonly runId: string; readonly epoch: number }> {
  const snapshot = await jsonFixture<SaveSnapshot>(
    "tests/fixtures/legacy/87c5eda-snapshot-a.json",
  );
  expect(snapshot.versions.ruleset_version).toBe("rs_core.1");
  const imported = await client.post<{ run_id: string }>("/v1/runs", {
    world_config: snapshot.world_config,
    profiles: snapshot.profiles,
    seed: snapshot.seed,
  });
  expect(imported.response.status, JSON.stringify(imported.body)).toBe(201);
  const app = fixtureFor(client).app;
  const current = storedState(app, imported.body.run_id);
  const state: EngineState = {
    ...current,
    profiles: structuredClone(snapshot.profiles),
    world: { ...structuredClone(snapshot.state), run_id: imported.body.run_id },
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
    "writer_evidence_json = NULL, writer_started = 0 " +
    "WHERE run_id = ?",
  ).run(snapshot.seed, JSON.stringify(state), JSON.stringify(versions), imported.body.run_id);
  const claimed = await client.post<{ run_lock_epoch: number }>(
    "/v1/runs/" + imported.body.run_id + "/claim",
    {},
  );
  expect(claimed.response.status).toBe(200);
  return { runId: imported.body.run_id, epoch: claimed.body.run_lock_epoch };
}

function coreIdleQueue(state: EngineState): PendingDecision[] {
  return state.pendingDecisions.filter((pending) => pending.reason === "idle");
}

const TRUNCATION_REPAIR =
  "The previous output was cut off at the token limit and could not be parsed. " +
  "Return only one complete JSON object matching the response format, keeping every text field short.";

function authoritativeReservation(
  context: DecisionContext,
  requestVariant: "initial" | "truncation_retry" = "initial",
): {
  readonly inputTokensUpperBound: number;
  readonly maxOutputTokens: number;
  readonly reservedUsdNanos: number;
} {
  const initialInputTokensUpperBound = utf8Bytes(canonicalJson(
    context as unknown as CanonicalJsonValue,
  )).length + 4_096;
  const inputTokensUpperBound = initialInputTokensUpperBound +
    (requestVariant === "truncation_retry" ? utf8Bytes(TRUNCATION_REPAIR).length : 0);
  const initialMaxOutputTokens = context.trigger.reason === "thread_beat" ? 1_500 : 400;
  const maxOutputTokens = requestVariant === "truncation_retry"
    ? initialMaxOutputTokens * 2
    : initialMaxOutputTokens;
  return {
    inputTokensUpperBound,
    maxOutputTokens,
    // Reservation uses the most expensive possible input path (cache write).
    reservedUsdNanos: inputTokensUpperBound * 125 + maxOutputTokens * 500,
  };
}

function resizeStoredDecisionContext(
  app: CogServer,
  runId: string,
  decisionId: string,
  inputTokensUpperBound: number,
): DecisionContext {
  const row = app.gameDatabase.raw.prepare(
    "SELECT context_json FROM decisions WHERE run_id = ? AND decision_id = ?",
  ).get(runId, decisionId) as { context_json: string } | undefined;
  if (row === undefined) throw new Error("Missing decision context to resize.");
  const context = JSON.parse(row.context_json) as DecisionContext;
  const mutable = context as unknown as { persona: { summary: string } };
  const targetBodyBytes = inputTokensUpperBound - 4_096;
  const before = utf8Bytes(canonicalJson(context as unknown as CanonicalJsonValue)).length;
  if (before > targetBodyBytes) throw new Error("Requested decision bound is too small.");
  mutable.persona.summary += "x".repeat(targetBodyBytes - before);
  const serialized = canonicalJson(context as unknown as CanonicalJsonValue);
  expect(utf8Bytes(serialized).length).toBe(targetBodyBytes);
  app.gameDatabase.raw.prepare(
    "UPDATE decisions SET context_json = ?, context_digest = ? " +
    "WHERE run_id = ? AND decision_id = ?",
  ).run("" + serialized, "sha256:" + sha256(serialized), runId, decisionId);
  return context;
}

async function negotiatedPermitBody(
  context: DecisionContext,
  causeId: string,
): Promise<Record<string, unknown>> {
  const frozen = await freezeAnthropicRequest(buildAnthropicRequest(context));
  return {
    schema_version: "cog.v1",
    dispatch: {
      cause_id: causeId,
      semantic_attempt: 1,
      transport_order: 1,
      body_digest: frozen.body_digest,
    },
    decision_id: context.decision_id,
    model: "claude-haiku-5-5",
    price_table_version: "anthropic-2026-12-05",
    request_variant: "initial",
    retry_of_request_id: null,
    input_tokens_upper_bound: frozen.body_byte_length + 4_096,
    max_output_tokens: context.trigger.reason === "thread_beat" ? 1_500 : 400,
  };
}

async function negotiatedTruncationPermitBody(
  context: DecisionContext,
  causeId: string,
  parentRequestId: string,
): Promise<Record<string, unknown>> {
  const initial = buildAnthropicRequest(context);
  const truncation = {
    ...initial,
    max_tokens: initial.max_tokens * 2,
    messages: [
      ...initial.messages,
      { role: "user" as const, content: TRUNCATION_REPAIR },
    ],
  };
  const frozen = await freezeAnthropicRequest(truncation);
  return {
    schema_version: "cog.v1",
    dispatch: {
      cause_id: causeId,
      semantic_attempt: 1,
      transport_order: 2,
      body_digest: frozen.body_digest,
    },
    decision_id: context.decision_id,
    model: "claude-haiku-5-5",
    price_table_version: "anthropic-2026-12-05",
    request_variant: "truncation_retry",
    retry_of_request_id: parentRequestId,
    input_tokens_upper_bound: frozen.body_byte_length + 4_096,
    max_output_tokens: truncation.max_tokens,
  };
}

async function repairPermitBound(
  context: DecisionContext,
  requestVariant: "initial" | "truncation_retry" = "initial",
): Promise<{
  readonly inputTokensUpperBound: number;
  readonly maxOutputTokens: number;
  readonly baseBodyByteLength: number;
}> {
  const initial = buildAnthropicRequest(context);
  const verifiedBase = requestVariant === "truncation_retry"
    ? {
        ...initial,
        max_tokens: initial.max_tokens * 2,
        messages: [
          ...initial.messages,
          { role: "user" as const, content: TRUNCATION_REPAIR },
        ],
      }
    : initial;
  const frozen = await freezeAnthropicRequest(verifiedBase);
  const bounds = computeAnthropicRepairPermitBounds({
    verified_base_body_byte_length: frozen.body_byte_length,
    max_output_tokens: verifiedBase.max_tokens,
    rates: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  });
  expect(bounds.input_tokens_upper_bound).toBe(
    frozen.body_byte_length + ANTHROPIC_REPAIR_BYTE_CAP + 4_096,
  );
  return {
    inputTokensUpperBound: bounds.input_tokens_upper_bound,
    maxOutputTokens: verifiedBase.max_tokens,
    baseBodyByteLength: frozen.body_byte_length,
  };
}

function queueDramatic(
  app: CogServer,
  runId: string,
  actorId: string,
  reason: PendingDecision["reason"] = "perceived_event",
  notBeforeTick?: number,
  sourceActorId?: string,
): PendingDecision {
  const base = storedState(app, runId);
  const seq = base.world.last_event_seq + 1;
  const eventId = "evt_" + String(seq).padStart(6, "0");
  const stateVersion = base.world.state_version + 1;
  const speakerId = sourceActorId ?? base.world.characters.find((character) =>
    character.character_id !== actorId)?.character_id ?? actorId;
  const event: CommittedEvent = {
    event_id: eventId,
    run_id: runId,
    seq,
    state_version: stateVersion,
    tick: reason === "addressed" ? Math.max(0, base.world.sim_tick - 1) : base.world.sim_tick,
    type: reason === "addressed"
      ? "utterance"
      : reason === "interrupted"
        ? "action_interrupted"
        : reason === "thread_beat"
          ? "thread_progressed"
          : reason === "plan_complete"
            ? "action_completed"
            : "environment_event",
    actor_id: reason === "addressed" ? speakerId : reason === "perceived_event" ? null : actorId,
    payload: reason === "addressed"
      ? {
          conversation_id: "cnv_fixture" + String(seq).padStart(6, "0"),
          addressee_ids: [actorId],
          text: "請回應這個已提交的測試事件。",
          tone: "neutral",
          shared_fact_id: null,
        }
      : reason === "thread_beat"
        ? { thread_id: "thr_fixture", status: "escalating" }
        : { kind: "fixture_dramatic_trigger", action_type: "wait", target_id: "none" },
    source: reason === "perceived_event" ? "director" : "system",
    decision_id: null,
    proposal_id: null,
    cause_event_ids: [],
    perceived_by: reason === "addressed" ? [speakerId, actorId] : [actorId],
    log_text: "測試用的戲劇事件已提交。",
  };
  const trigger: PendingDecision = {
    actor_id: actorId,
    reason,
    source_event_id: eventId,
    not_before_tick: notBeforeTick ?? base.world.sim_tick,
  };
  const starterPending = base.pendingDecisions.find((pending) =>
    pending.actor_id === actorId &&
    pending.reason === "addressed" &&
    pending.source_event_id !== null) ?? base.pendingDecisions.find((pending) =>
    pending.actor_id === actorId &&
    (pending.reason === "interrupted" ||
      pending.reason === "perceived_event" ||
      pending.reason === "thread_beat") &&
    pending.source_event_id !== null);
  const starterEvent = starterPending?.source_event_id === undefined
    ? undefined
    : base.events.find((committed) => committed.event_id === starterPending.source_event_id);
  const runtime = reason !== "plan_complete" || starterPending?.source_event_id === null ||
      starterPending?.source_event_id === undefined
    ? base.runtime
    : {
        ...base.runtime,
        planCompleteChains: {
          ...(base.runtime.planCompleteChains ?? {}),
          [actorId]: {
            count: 0,
            deadlineUsed: false,
            lastResetEventSeq: starterEvent?.seq ?? 0,
            starterEventId: starterPending.source_event_id,
            threadResetCauseEventIds: [],
          },
        },
        planCompleteSourceOwners: {
          ...(base.runtime.planCompleteSourceOwners ?? {}),
          [eventId]: starterPending.source_event_id,
        },
      };
  const queued = withStateHash({
    ...base,
    world: { ...base.world, state_version: stateVersion, last_event_seq: seq },
    events: [...base.events, event],
    eventChainHead: nextEventChainHash(base.eventChainHead, event as unknown as CanonicalJsonValue),
    pendingDecisions: [...base.pendingDecisions, trigger],
    runtime,
  });
  app.gameDatabase.commitState(
    runId,
    queued,
    base.events.length,
    base.memories.length,
  );
  return trigger;
}

function queueAddressed(app: CogServer, runId: string, actorId = "chr_xiaoqing"): PendingDecision {
  return queueDramatic(app, runId, actorId, "addressed");
}

function enqueuePowerFlickerForWitnesses(
  app: CogServer,
  runId: string,
  actorIds: CommittedEvent["perceived_by"],
): readonly PendingDecision[] {
  if (actorIds.length === 0) throw new Error("A power flicker needs at least one witness.");
  const base = storedState(app, runId);
  const seq = base.world.last_event_seq + 1;
  const event: CommittedEvent = {
    event_id: "evt_" + String(seq).padStart(6, "0"),
    run_id: runId,
    seq,
    state_version: base.world.state_version + 1,
    tick: base.world.sim_tick,
    type: "environment_event",
    actor_id: null,
    payload: { kind: "env_power_flicker", template_id: "env_power_flicker" },
    source: "director",
    decision_id: null,
    proposal_id: null,
    cause_event_ids: [],
    perceived_by: actorIds,
    log_text: "燈光忽然閃爍。",
  };
  const pending = actorIds.map((actorId): PendingDecision => ({
    actor_id: actorId,
    reason: "perceived_event",
    source_event_id: event.event_id,
    not_before_tick: event.tick,
  }));
  let enqueued: EngineState = {
    ...base,
    world: {
      ...base.world,
      state_version: event.state_version,
      last_event_seq: event.seq,
    },
    events: [...base.events, event],
    eventChainHead: nextEventChainHash(
      base.eventChainHead,
      event as unknown as CanonicalJsonValue,
    ),
  };
  for (const trigger of pending) enqueued = enqueuePendingDecision(enqueued, trigger);
  enqueued = withStateHash(enqueued);
  app.gameDatabase.commitState(
    runId,
    enqueued,
    base.events.length,
    base.memories.length,
  );
  return pending;
}

function enqueuePowerFlicker(
  app: CogServer,
  runId: string,
  actorId = "chr_xiaoqing",
): PendingDecision {
  const pending = enqueuePowerFlickerForWitnesses(app, runId, [actorId])[0];
  if (pending === undefined) throw new Error("Missing power-flicker trigger.");
  return pending;
}

interface OrderedPendingView {
  readonly actor_id: string;
  readonly reason: PendingDecision["reason"];
  readonly source_event_id: string | null;
  readonly not_before_tick: number;
}

function fullOrderedPending(app: CogServer, runId: string): OrderedPendingView[] {
  return resumeEvidenceFromState(storedState(app, runId)).pending_decisions.map((pending) => ({
    actor_id: pending.actor_id,
    reason: pending.reason,
    source_event_id: pending.source_event_id,
    not_before_tick: pending.not_before_tick,
  }));
}

interface DecisionDispatchView {
  readonly status: 201 | 204;
  readonly actor_id: string;
  readonly reason: PendingDecision["reason"] | null;
  readonly source_event_id: string | null;
}

async function drainActorDecisions(
  fixture: Fixture,
  runId: string,
  epoch: number,
  actorId: string,
  proposalPrefix: string,
): Promise<DecisionDispatchView[]> {
  const sequence: DecisionDispatchView[] = [];
  for (let index = 1; index <= 8; index += 1) {
    const queueBeforeDispatch = fullOrderedPending(fixture.app, runId);
    const opened = await fixture.client.post<DecisionContext>(
      "/v1/runs/" + runId + "/decisions",
      { schema_version: "cog.v1", actor_id: actorId, kind: "character_action" },
      epoch,
    );
    if (opened.response.status === 204) {
      expect(
        fullOrderedPending(fixture.app, runId),
        "204 must coincide with the full pending queue becoming empty",
      ).toEqual([]);
      sequence.push({
        status: 204,
        actor_id: actorId,
        reason: null,
        source_event_id: null,
      });
      return sequence;
    }
    expect(opened.response.status).toBe(201);
    sequence.push({
      status: 201,
      actor_id: opened.body.actor_id,
      reason: opened.body.trigger.reason,
      source_event_id: opened.body.trigger.source_event_id,
    });
    const committed = await submit(
      fixture.client,
      runId,
      epoch,
      opened.body,
      proposal(opened.body, proposalPrefix + String(index).padStart(2, "0")),
    );
    expect(committed.response.status, JSON.stringify(committed.body)).toBe(200);
    expect(fullOrderedPending(fixture.app, runId)).toEqual(
      queueBeforeDispatch.filter((pending) =>
        pending.actor_id !== opened.body.actor_id ||
        pending.reason !== opened.body.trigger.reason ||
        pending.source_event_id !== opened.body.trigger.source_event_id),
    );
  }
  throw new Error("Decision queue did not terminate with 204.");
}

function resumedFlickerEvidence(
  app: CogServer,
  runId: string,
  prefixSnapshot: SaveSnapshot,
  boundaryState: EngineState,
  first: PendingDecision,
  context: DecisionContext,
  committed?: {
    readonly proposal: ActionProposal;
    readonly record: DramaticDecisionRecord;
  },
): {
  readonly kind: "resumed";
  readonly prefixSnapshot: SaveSnapshot;
  readonly resumeStart: ResumedLegacyEnvelope["resume_start"];
  readonly replaySegments: ResumedLegacyEnvelope["replay_segments"];
} {
  const stored = app.gameDatabase.getDecision(runId, context.decision_id);
  if (stored === undefined) throw new Error("Missing flicker decision row.");
  const { [context.decision_id]: _open, ...otherDecisions } = boundaryState.runtime.decisions;
  const initial: EngineState = {
    ...boundaryState,
    pendingDecisions: [
      first,
      ...boundaryState.pendingDecisions.filter((pending) =>
        pending.actor_id !== first.actor_id ||
        pending.reason !== first.reason ||
        pending.source_event_id !== first.source_event_id),
    ],
    runtime: { ...boundaryState.runtime, decisions: otherDecisions },
  };
  const issued = issueDecision(initial, {
    actorId: first.actor_id,
    decisionId: context.decision_id,
    turnId: stored.order,
    leaseExpiresAt: new Date(stored.expiresAtMs).toISOString(),
    trigger: first,
    maxModelCalls: stored.maxModelCalls,
    issueProfile: "dramatic",
    ...(context.semantic_attempt_limit === undefined
      ? {}
      : { semanticAttemptLimit: context.semantic_attempt_limit }),
  });
  let trace = appendReplayStep(
    createReplayTrace(initial),
    {
      op: "issue",
      decision_id: context.decision_id,
      trigger: first,
      issue_profile: "dramatic",
      ...(issued.context.semantic_attempt_limit === undefined
        ? {}
        : { semantic_attempt_limit: issued.context.semantic_attempt_limit }),
      order: stored.order,
      lease_expires_at: new Date(stored.expiresAtMs).toISOString(),
      max_model_calls: stored.maxModelCalls,
    },
    initial,
    issued.newState,
  );
  if (committed !== undefined) {
    const replayProposal: ActionProposal = {
      ...structuredClone(committed.proposal),
      base_state_version: issued.context.base_state_version,
      context_digest: issued.context.context_digest,
    };
    const applied = apply(
      issued.newState,
      replayProposal,
      new SeededRng(issued.newState.world.rng_state),
    );
    if (!applied.ok) throw new Error("Flicker replay proposal failed: " + applied.error.code);
    trace = appendReplayStep(
      trace,
      { op: "model", proposal: replayProposal },
      issued.newState,
      applied.newState,
    );
    trace = appendReplayDecisionRecord(trace, committed.record);
  }
  const firstVersion = prefixSnapshot.events[0]?.state_version ??
    prefixSnapshot.state.state_version;
  return {
    kind: "resumed",
    prefixSnapshot: { ...structuredClone(prefixSnapshot), events: [] },
    resumeStart: {
      contract_revision: "1.1",
      prefix_through_seq: prefixSnapshot.state.last_event_seq,
      prefix_state_version: prefixSnapshot.state.state_version,
      prefix_sim_tick: prefixSnapshot.state.sim_tick,
      prefix_state_hash: prefixSnapshot.state.state_hash,
      prefix_event_chain_head: prefixSnapshot.event_chain_head,
      prefix_ruleset_version: prefixSnapshot.versions.ruleset_version,
      unverified_state_versions: {
        from: firstVersion,
        to: prefixSnapshot.state.state_version,
      },
    },
    replaySegments: [trace],
  };
}

function installSaveWriterEvidence(
  app: CogServer,
  saveId: string,
  evidence: ReturnType<typeof resumedFlickerEvidence>,
): void {
  app.gameDatabase.raw.prepare(
    "UPDATE saves SET writer_evidence_json = ? WHERE save_id = ?",
  ).run(JSON.stringify(evidence), saveId);
}

function seedHistoricalPermits(
  app: CogServer,
  runId: string,
  baseDecisionId: string,
  baseRequestId: string,
  count: number,
  createdAt: string,
  tag: string,
): void {
  const base = app.gameDatabase.getBudgetRequest(runId, baseRequestId);
  if (base === undefined) throw new Error("Missing base permit for rate-cap fixture.");
  const copyDecision = app.gameDatabase.raw.prepare(`
    INSERT INTO decisions(
      decision_id, run_id, actor_id, issued_tick, expires_at_ms, max_model_calls,
      attempts_used, context_digest, read_set_json, context_json, status, reason,
      source_event_id, decision_order, outcome, outcome_json, timeline_id, source_event_json
    )
    SELECT ?, run_id, ?, issued_tick, expires_at_ms, max_model_calls,
      attempts_used, context_digest, read_set_json, context_json, 'resolved', reason,
      source_event_id, COALESCE(decision_order, 0) + ?, 'seeded', 'null',
      timeline_id, source_event_json
    FROM decisions WHERE decision_id = ?
  `);

  for (let index = 1; index <= count; index += 1) {
    const suffix = tag + String(index).padStart(5, "0");
    const decisionId = "dec_seed" + suffix;
    copyDecision.run(
      decisionId,
      "chr_seed" + suffix,
      10_000 + index,
      baseDecisionId,
    );
    const result = app.gameDatabase.reserveBudget({
      runId,
      requestId: "req_seed" + suffix,
      decisionId,
      requestHash: "sha256:" + String(index).padStart(64, "0"),
      requestJson: base.requestJson,
      model: base.model,
      priceTableVersion: base.priceTableVersion,
      inputTokensUpperBound: base.inputTokensUpperBound,
      maxOutputTokens: base.maxOutputTokens,
      reservedUsdNanos: base.reservedUsdNanos,
      reservedTokens: base.inputTokensUpperBound + base.maxOutputTokens,
      inputPriceNanos: base.inputPriceNanos,
      outputPriceNanos: base.outputPriceNanos,
      cacheReadPriceNanos: base.cacheReadPriceNanos,
      cacheWritePriceNanos: base.cacheWritePriceNanos,
      requestVariant: "initial",
      retryOfRequestId: null,
      promptTemplateVersion: base.promptTemplateVersion,
      boundVersion: base.boundVersion,
      createdAt,
    }, 1, () => "{}");
    expect(result.kind).toBe("created");
  }
}

function downgradeBudgetSchemaTo6465577(app: CogServer): void {
  app.gameDatabase.raw.pragma("foreign_keys = OFF");
  app.gameDatabase.raw.exec(`
    DROP INDEX IF EXISTS budget_requests_one_truncation_retry;
    CREATE TABLE budget_requests_6465577 (
      run_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      decision_id TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      request_json TEXT NOT NULL,
      model TEXT NOT NULL,
      price_table_version TEXT NOT NULL,
      input_tokens_upper_bound INTEGER NOT NULL,
      max_output_tokens INTEGER NOT NULL,
      reserved_usd_nanos INTEGER NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('reserved', 'usage_unknown', 'settled')),
      actual_usd_nanos INTEGER,
      reservation_response_json TEXT NOT NULL,
      settlement_hash TEXT,
      settlement_response_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (run_id, request_id),
      FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE,
      FOREIGN KEY (decision_id) REFERENCES decisions(decision_id)
    );
    INSERT INTO budget_requests_6465577(
      run_id, request_id, decision_id, request_hash, request_json, model,
      price_table_version, input_tokens_upper_bound, max_output_tokens,
      reserved_usd_nanos, state, actual_usd_nanos, reservation_response_json,
      settlement_hash, settlement_response_json, created_at, updated_at
    )
    SELECT
      run_id, request_id, decision_id, request_hash, request_json, model,
      price_table_version, input_tokens_upper_bound, max_output_tokens,
      reserved_usd_nanos, state, actual_usd_nanos, reservation_response_json,
      settlement_hash, settlement_response_json, created_at, updated_at
    FROM budget_requests;
    DROP TABLE budget_requests;
    ALTER TABLE budget_requests_6465577 RENAME TO budget_requests;

    CREATE TABLE run_budgets_6465577 (
      run_id TEXT PRIMARY KEY,
      max_calls INTEGER NOT NULL,
      max_usd_nanos INTEGER NOT NULL,
      FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE
    );
    INSERT INTO run_budgets_6465577(run_id, max_calls, max_usd_nanos)
    SELECT run_id, max_calls, max_usd_nanos FROM run_budgets;
    DROP TABLE run_budgets;
    ALTER TABLE run_budgets_6465577 RENAME TO run_budgets;
  `);
  app.gameDatabase.raw.pragma("foreign_keys = ON");
}

describe("Milestone 3 HTTP API", () => {
  it("allocates specified and partial starts in profile order and persists scheduler/version metadata", async () => {
    const { app, client } = await startServer();
    const partial = startExampleBody();
    partial["starts"] = [{ character_id: "chr_b", location_id: "loc_bedroom" }];
    partial["scheduler_mode"] = "mock";
    const first = await client.post<CreateRunResponse>("/v1/runs", partial);
    expect(first.response.status).toBe(201);
    const expectedPartial = [
      { character_id: "chr_a", location_id: "loc_shared", position: { x: 3, y: 1 } },
      { character_id: "chr_b", location_id: "loc_bedroom", position: { x: 1, y: 1 } },
    ];
    expect(characterStarts(first.body)).toEqual(expectedPartial);
    expect(app.gameDatabase.initialStarts(first.body.run_id)).toEqual(expectedPartial);
    expect(app.gameDatabase.runVersions(first.body.run_id)).toEqual({
      engine_version: "0.1.0",
      ruleset_version: "rs_m6.3",
      content_version: "custom.1",
      scene_template_version: "scene.2",
      profile_versions: { chr_a: 2, chr_b: 1 },
      prompt_template_version: "pt_char_action.1",
      log_template_version: "lt_zh_tw.1",
    });
    const summary = await client.json<{ scheduler_mode?: string }>("/v1/runs/" + first.body.run_id);
    expect(summary.body.scheduler_mode).toBe("mock");

    const shared = startExampleBody();
    shared["starts"] = [
      { character_id: "chr_b", location_id: "loc_shared" },
      { character_id: "chr_a", location_id: "loc_shared" },
    ];
    const second = await client.post<CreateRunResponse>("/v1/runs", shared);
    expect(second.response.status).toBe(201);
    expect(characterStarts(second.body)).toEqual([
      { character_id: "chr_a", location_id: "loc_shared", position: { x: 3, y: 1 } },
      { character_id: "chr_b", location_id: "loc_shared", position: { x: 4, y: 1 } },
    ]);
  });

  it("defaults an omitted scheduler mode to paid before and after restart", async () => {
    const first = await startServer();
    const created = await first.client.post<{ run_id: string }>("/v1/runs", createBody("wld_scheduler_default"));
    expect(created.response.status).toBe(201);
    const beforeRestart = await first.client.json<{ scheduler_mode: string }>(
      "/v1/runs/" + created.body.run_id,
    );
    expect(beforeRestart.body.scheduler_mode).toBe("paid");
    expect(first.app.gameDatabase.raw.prepare(
      "SELECT scheduler_mode FROM runs WHERE run_id = ?",
    ).get(created.body.run_id)).toEqual({ scheduler_mode: "paid" });

    const cookie = first.client.sessionCookie();
    if (cookie === undefined) throw new Error("Expected the owning session cookie.");
    await first.app.close();
    const reopened = await startServer({}, first.databasePath);
    reopened.client.useSessionCookie(cookie);
    const afterRestart = await reopened.client.json<{ scheduler_mode: string }>(
      "/v1/runs/" + created.body.run_id,
    );
    expect(afterRestart.response.status).toBe(200);
    expect(afterRestart.body.scheduler_mode).toBe("paid");
  });

  it("rejects paid permits for mock runs without creating a ledger row", async () => {
    const { app, client } = await startServer({ leaseSeconds: 3_600 });
    const body = createBody("wld_mock_permit");
    body["scheduler_mode"] = "mock";
    const created = await client.post<{ run_id: string }>("/v1/runs", body);
    expect(created.response.status).toBe(201);
    const claimed = await client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + created.body.run_id + "/claim",
      {},
    );
    const context = await decision(
      client,
      created.body.run_id,
      claimed.body.run_lock_epoch,
      "chr_xiaoqing",
    );
    const permit = await client.put<ErrorResponse>(
      "/v1/runs/" + created.body.run_id + "/budget/requests/req-mock-no-paid",
      {
        schema_version: "cog.v1",
        decision_id: context.decision_id,
        model: "claude-haiku-5-5",
        price_table_version: "anthropic-2026-12-05",
        input_tokens_upper_bound: 1,
        max_output_tokens: 1,
      },
      claimed.body.run_lock_epoch,
    );
    expectError(permit, "IDEMPOTENCY_CONFLICT", 409);
    expect((app.gameDatabase.raw.prepare(
      "SELECT COUNT(*) AS count FROM budget_requests WHERE run_id = ?",
    ).get(created.body.run_id) as { count: number }).count).toBe(0);
  });

  it("keeps the legacy initializer bit-for-bit when starts is omitted", async () => {
    const { app, client } = await startServer();
    const body = startExampleBody();
    const world = body["world_config"] as WorldConfig;
    const firstRoom = world.scene.locations[0];
    if (firstRoom === undefined) throw new Error("Expected first room.");
    firstRoom.bounds = { x: 1, y: 1, w: 2, h: 1 };

    const first = await client.post<CreateRunResponse>("/v1/runs", body);
    const second = await client.post<CreateRunResponse>("/v1/runs", body);
    expect(first.response.status).toBe(201);
    expect(second.response.status).toBe(201);
    const expected = [
      { character_id: "chr_a", location_id: "loc_bedroom", position: { x: 1, y: 1 } },
      { character_id: "chr_b", location_id: "loc_bedroom", position: { x: 2, y: 1 } },
    ];
    expect(characterStarts(first.body)).toEqual(expected);
    expect(characterStarts(second.body)).toEqual(expected);
    expect(first.body.state.state_hash).toBe(second.body.state.state_hash);
    expect(app.gameDatabase.initialStarts(first.body.run_id)).toEqual(expected);
  });

  it("rejects every start-allocation failure with its input-row pointer and no run write", async () => {
    const { app, client } = await startServer();
    const attempts: Array<{
      readonly pointer: string;
      readonly change: (body: Record<string, unknown>) => void;
    }> = [
      {
        pointer: "/starts/0",
        change: (body) => { body["starts"] = [{ character_id: "chr_a", location_id: "loc_missing" }]; },
      },
      {
        pointer: "/starts/0",
        change: (body) => { body["starts"] = [{ character_id: "chr_missing", location_id: "loc_shared" }]; },
      },
      {
        pointer: "/starts/1",
        change: (body) => {
          body["starts"] = [
            { character_id: "chr_a", location_id: "loc_bedroom" },
            { character_id: "chr_a", location_id: "loc_shared" },
          ];
        },
      },
      {
        pointer: "/starts/1",
        change: (body) => {
          body["starts"] = [
            { character_id: "chr_a", location_id: "loc_bedroom" },
            { character_id: "chr_b", location_id: "loc_bedroom" },
          ];
        },
      },
      {
        pointer: "/profiles/1",
        change: (body) => {
          const world = body["world_config"] as WorldConfig;
          world.scene.locations = [{
            location_id: "loc_only",
            name: "Only room",
            bounds: { x: 1, y: 1, w: 1, h: 1 },
            connects_to: [],
          }];
          body["starts"] = [{ character_id: "chr_a", location_id: "loc_only" }];
        },
      },
    ];

    for (const attempt of attempts) {
      const body = startExampleBody();
      attempt.change(body);
      const before = runCount(app);
      const result = await client.post<ErrorResponse>("/v1/runs", body);
      expectError(result, "SCHEMA_INVALID", 422);
      expect(result.body.error.request_issue).toEqual({
        code: "FIELD_COMBINATION",
        request_pointer: attempt.pointer,
      });
      expect(runCount(app)).toBe(before);
    }

    const unknownField = startExampleBody();
    unknownField["starts"] = [{
      character_id: "chr_a",
      location_id: "loc_shared",
      unexpected: true,
    }];
    const beforeUnknown = runCount(app);
    const rejected = await client.post<ErrorResponse>("/v1/runs", unknownField);
    expectError(rejected, "UNKNOWN_FIELD", 422);
    expect(runCount(app)).toBe(beforeUnknown);
  });

  it("excludes furniture anchors and rejects a room whose bounds leave the grid", async () => {
    const { app, client } = await startServer();
    const furnitureBody = startExampleBody();
    const furnitureWorld = furnitureBody["world_config"] as WorldConfig;
    furnitureWorld.scene.locations = [{
      location_id: "loc_shared",
      name: "Shared",
      bounds: { x: 1, y: 1, w: 3, h: 1 },
      connects_to: [],
      room_kind: "shared",
    }];
    const furniture = structuredClone(BUILT_IN_WORLD_CONFIG.scene.objects[0]);
    if (furniture === undefined) throw new Error("Expected furniture.");
    furniture.object_id = "obj_furniture";
    furniture.location_id = "loc_shared";
    furniture.tile = { x: 1, y: 1 };
    furnitureWorld.scene.objects = [furniture];
    furnitureBody["starts"] = [
      { character_id: "chr_a", location_id: "loc_shared" },
      { character_id: "chr_b", location_id: "loc_shared" },
    ];
    const created = await client.post<CreateRunResponse>("/v1/runs", furnitureBody);
    expect(created.response.status).toBe(201);
    expect(characterStarts(created.body)).toEqual([
      { character_id: "chr_a", location_id: "loc_shared", position: { x: 2, y: 1 } },
      { character_id: "chr_b", location_id: "loc_shared", position: { x: 3, y: 1 } },
    ]);

    const outside = startExampleBody();
    const outsideWorld = outside["world_config"] as WorldConfig;
    const sharedRoom = outsideWorld.scene.locations[1];
    if (sharedRoom === undefined) throw new Error("Expected shared room.");
    sharedRoom.bounds = { x: 5, y: 1, w: 2, h: 1 };
    outside["starts"] = [{ character_id: "chr_a", location_id: "loc_shared" }];
    const before = runCount(app);
    const rejected = await client.post<ErrorResponse>("/v1/runs", outside);
    expectError(rejected, "SCHEMA_INVALID", 422);
    expect(rejected.body.error.request_issue?.request_pointer).toBe("/world_config/scene/locations/1");
    expect(runCount(app)).toBe(before);
  });

  it("keeps private starts on same-run load but makes an unmarked import depend only on its body", async () => {
    const { app, client } = await startServer();
    const body = startExampleBody();
    body["starts"] = [
      { character_id: "chr_a", location_id: "loc_shared" },
      { character_id: "chr_b", location_id: "loc_shared" },
    ];
    const created = await client.post<CreateRunResponse>("/v1/runs", body);
    expect(created.response.status).toBe(201);
    const claimed = await client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + created.body.run_id + "/claim",
      {},
    );
    const originalStarts = app.gameDatabase.initialStarts(created.body.run_id);
    expect(originalStarts).toEqual(characterStarts(created.body));

    const base = storedState(app, created.body.run_id);
    const moved = withStateHash({
      ...base,
      world: {
        ...base.world,
        characters: base.world.characters.map((character) =>
          character.character_id === "chr_a"
            ? { ...character, location_id: "loc_bedroom", position: { x: 1, y: 1 } }
            : character) as WorldState["characters"],
      },
    });
    app.gameDatabase.commitState(
      created.body.run_id,
      moved,
      base.events.length,
      base.memories.length,
    );
    const saved = await client.post<{ save_id: string }>(
      "/v1/runs/" + created.body.run_id + "/saves",
      { label: "moved" },
      claimed.body.run_lock_epoch,
    );
    expect(saved.response.status).toBe(201);
    const exported = await client.json<SaveSnapshot>("/v1/saves/" + saved.body.save_id + "/export");
    expect(exported.body.initial_starts).toBeUndefined();
    expect(exported.body.versions.contract_revision).toBeUndefined();

    const loaded = await client.post(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      claimed.body.run_lock_epoch,
    );
    expect(loaded.response.status).toBe(200);
    expect(app.gameDatabase.initialStarts(created.body.run_id)).toEqual(originalStarts);
    expect(storedState(app, created.body.run_id).worldConfig.scene_template_version).toBe("scene.2");

    const imported = await client.post<{ run_id: string }>("/v1/saves/import", exported.body);
    expect(imported.response.status).toBe(201);
    expect(app.gameDatabase.initialStarts(imported.body.run_id)).toBeUndefined();
    expect(storedState(app, imported.body.run_id).worldConfig.scene_template_version).toBe("custom.1");
  });

  it("preserves initial starts and the scene key through a 1.1 cold import", async () => {
    const source = await startServer();
    const body = startExampleBody();
    body["starts"] = [
      { character_id: "chr_a", location_id: "loc_shared" },
      { character_id: "chr_b", location_id: "loc_shared" },
    ];
    const created = await source.client.post<CreateRunResponse>("/v1/runs", body);
    const claimed = await source.client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + created.body.run_id + "/claim",
      {},
    );
    const saved = await source.client.post<{ save_id: string }>(
      "/v1/runs/" + created.body.run_id + "/saves",
      { label: "cold-unmarked" },
      claimed.body.run_lock_epoch,
    );
    const exported = await source.client.json<SaveSnapshot>(
      "/v1/saves/" + saved.body.save_id + "/export?format=portable",
    );
    const expectedStarts = source.app.gameDatabase.initialStarts(created.body.run_id);
    expect(exported.body.versions.contract_revision).toBe("1.1");
    expect(exported.body.initial_starts).toEqual(expectedStarts);
    expect(exported.body.world_config.scene_template_version).toBe("scene.2");

    const cold = await startServer();
    const imported = await cold.client.post<{ run_id: string }>("/v1/saves/import", exported.body);
    expect(imported.response.status).toBe(201);
    expect(cold.app.gameDatabase.initialStarts(imported.body.run_id)).toEqual(expectedStarts);
    expect(cold.app.gameDatabase.runVersions(imported.body.run_id)?.scene_template_version).toBe("scene.2");
    expect(storedState(cold.app, imported.body.run_id).worldConfig.scene_template_version).toBe("scene.2");
    const summary = await cold.client.json<{ scheduler_mode: string }>(
      "/v1/runs/" + imported.body.run_id,
    );
    expect(summary.body.scheduler_mode).toBe("paid");

    const coldClaim = await cold.client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + imported.body.run_id + "/claim",
      {},
    );
    const continued = await cold.client.post<{ save_id: string }>(
      "/v1/runs/" + imported.body.run_id + "/saves",
      { label: "still-versioned" },
      coldClaim.body.run_lock_epoch,
    );
    const continuedExport = await cold.client.json<SaveSnapshot>(
      "/v1/saves/" + continued.body.save_id + "/export",
    );
    expect(continuedExport.body.versions.contract_revision).toBe("1.1");
    expect(continuedExport.body.initial_starts).toEqual(expectedStarts);
    expect(continuedExport.body.world_config.scene_template_version).toBe("scene.2");
  });

  it("pins supported save versions across import, load, continued save, and another import", async () => {
    const { app, client } = await startServer();
    const { runId, epoch } = await createRun(client, "wld_version_pin_source");
    const sourceSave = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "version source" },
      epoch,
    );
    const exported = await client.json<SaveSnapshot>("/v1/saves/" + sourceSave.body.save_id + "/export");
    const legacy = asUnmarkedSnapshot(exported.body);
    legacy.versions = {
      ...legacy.versions,
      engine_version: "0.0.7",
      ruleset_version: "rs_m6.1",
      prompt_template_version: "pt_legacy.7",
      log_template_version: "lt_legacy.7",
    };
    const expectedVersions = structuredClone(legacy.versions);

    const imported = await client.post<{ run_id: string }>("/v1/saves/import", legacy);
    expect(imported.response.status).toBe(201);
    expect(app.gameDatabase.runVersions(imported.body.run_id)).toMatchObject(expectedVersions);
    const claimed = await client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + imported.body.run_id + "/claim",
      {},
    );
    const firstSave = await client.post<{ save_id: string }>(
      "/v1/runs/" + imported.body.run_id + "/saves",
      { label: "continued" },
      claimed.body.run_lock_epoch,
    );
    const firstExport = await client.json<SaveSnapshot>("/v1/saves/" + firstSave.body.save_id + "/export");
    expect(firstExport.body.versions).toEqual(expectedVersions);

    const loaded = await client.post(
      "/v1/saves/" + firstSave.body.save_id + "/load",
      {},
      claimed.body.run_lock_epoch,
    );
    expect(loaded.response.status).toBe(200);
    const secondSave = await client.post<{ save_id: string }>(
      "/v1/runs/" + imported.body.run_id + "/saves",
      { label: "loaded" },
      claimed.body.run_lock_epoch,
    );
    const secondExport = await client.json<SaveSnapshot>("/v1/saves/" + secondSave.body.save_id + "/export");
    expect(secondExport.body.versions).toEqual(expectedVersions);

    const importedAgain = await client.post<{ run_id: string }>("/v1/saves/import", secondExport.body);
    expect(importedAgain.response.status).toBe(201);
    const claimedAgain = await client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + importedAgain.body.run_id + "/claim",
      {},
    );
    const finalSave = await client.post<{ save_id: string }>(
      "/v1/runs/" + importedAgain.body.run_id + "/saves",
      { label: "imported again" },
      claimedAgain.body.run_lock_epoch,
    );
    const finalExport = await client.json<SaveSnapshot>("/v1/saves/" + finalSave.body.save_id + "/export");
    expect(finalExport.body.versions).toEqual(expectedVersions);
  });

  it("rejects unsupported rulesets and contradictory version pairs without changing runs or the source save", async () => {
    const { app, client } = await startServer();
    const { runId, epoch } = await createRun(client, "wld_version_rejections");
    const saved = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "version rejection source" },
      epoch,
    );
    const original = await client.json<SaveSnapshot>("/v1/saves/" + saved.body.save_id + "/export");
    const before = runCount(app);

    const unsupported = structuredClone(original.body);
    unsupported.versions.ruleset_version = "rs_future.1";
    const unsupportedResult = await client.post<ErrorResponse>("/v1/saves/import", unsupported);
    expectError(unsupportedResult, "VERSION_UNSUPPORTED", 400);
    expect(runCount(app)).toBe(before);

    const contradictory = structuredClone(original.body);
    contradictory.versions.content_version = "other.1";
    const contradictionResult = await client.post<ErrorResponse>("/v1/saves/import", contradictory);
    expectError(contradictionResult, "SCHEMA_INVALID", 422);
    expect(contradictionResult.body.error.violations).toContainEqual(expect.objectContaining({
      code: "FIELD_COMBINATION",
      path: "/versions/content_version",
    }));
    expect(runCount(app)).toBe(before);
    const stillOriginal = await client.json<SaveSnapshot>("/v1/saves/" + saved.body.save_id + "/export");
    expect(stillOriginal.body).toEqual(original.body);
  });

  it("refuses ambiguous genuine legacy fixtures without consulting exporter-private state", async () => {
    interface DigestEntry {
      readonly state_version: number;
      readonly state_hash: string;
      readonly sim_tick: number;
    }
    interface DigestFile { readonly entries: DigestEntry[] }

    const refusedFixtures = [
      {
        fixtureName: "87c5eda-snapshot-b.json",
        digestName: "87c5eda-5f2c9a7e13b40d68-digests.json",
        issue: { code: "PATH_EVIDENCE_MISSING", actor_id: "chr_azhe", event_id: "evt_000001" },
      },
      {
        fixtureName: "42d04b5-snapshot-c.json",
        digestName: "42d04b5-5f2c9a7e13b40d68-digests.json",
        issue: { code: "PATH_EVIDENCE_MISSING", actor_id: "chr_xiaoqing", event_id: "evt_000241" },
      },
      {
        fixtureName: "42d04b5-snapshot-d.json",
        digestName: "42d04b5-a17c0de5b1a5e001-digests.json",
        issue: { code: "PATH_EVIDENCE_MISSING", actor_id: "chr_xiaoqing", event_id: "evt_000065" },
      },
      {
        fixtureName: "87c5eda-snapshot-d.json",
        digestName: "87c5eda-5f2c9a7e13b40d68-digests.json",
        issue: { code: "PLAN_EVIDENCE_MISSING", actor_id: "chr_xiaoqing", event_id: "evt_000031" },
      },
    ] as const;
    for (const fixture of refusedFixtures) {
      const snapshot = await jsonFixture<SaveSnapshot>(
        "tests/fixtures/legacy/" + fixture.fixtureName,
      );
      const digests = await jsonFixture<DigestFile>(
        "tests/fixtures/legacy/" + fixture.digestName,
      );
      expect(digests.entries).toContainEqual(expect.objectContaining({
        state_version: snapshot.state.state_version,
        state_hash: snapshot.state.state_hash,
        sim_tick: snapshot.state.sim_tick,
      }));
      const target = await startServer();
      const beforeRuns = runCount(target.app);
      const beforeSaves = saveCount(target.app);
      const imported = await target.client.post<ErrorResponse>(
        "/v1/saves/import",
        snapshot,
      );
      expectError(imported, "SCHEMA_INVALID", 422);
      expect(imported.body.error.retryable).toBe(false);
      expect(imported.body.error.retry_hint).toEqual({ kind: "stop", attempts_left: 0 });
      expect(imported.body.error.violations).toEqual([]);
      expect(imported.body.error.restore_issues).toContainEqual(expect.objectContaining(fixture.issue));
      expect(runCount(target.app)).toBe(beforeRuns);
      expect(saveCount(target.app)).toBe(beforeSaves);
    }
  });

  it("refuses an unflagged legacy model completion when the cleared final intent cannot prove there was no plan", async () => {
    const source = await startServer();
    const { runId, epoch } = await createRun(source.client, "wld_legacy_ambiguous_completion");
    const base = storedState(source.app, runId);
    const actorId = "chr_xiaoqing";
    const actor = base.world.characters.find((character) => character.character_id === actorId);
    if (actor === undefined) throw new Error("Missing ambiguous-completion actor.");
    const started: CommittedEvent = {
      event_id: "evt_000001",
      run_id: runId,
      seq: 1,
      state_version: base.world.state_version + 1,
      tick: base.world.sim_tick,
      type: "action_started",
      actor_id: actorId,
      payload: {
        action_type: "wait",
        target_id: "none",
        end_tick: base.world.sim_tick + 1,
        path: [actor.position],
        reserved_object_ids: [],
        wait_minutes: 1,
      },
      source: "model",
      decision_id: "dec_legacyplan01",
      proposal_id: "prp_legacyplan01",
      cause_event_ids: [],
      perceived_by: [actorId],
      log_text: "小晴開始執行舊版模型行動。",
    };
    const completed: CommittedEvent = {
      event_id: "evt_000002",
      run_id: runId,
      seq: 2,
      state_version: base.world.state_version + 2,
      tick: base.world.sim_tick + 1,
      type: "action_completed",
      actor_id: actorId,
      payload: {
        payload_version: "action_completed.m6e.v1",
        action_type: "wait",
        target_id: "none",
      },
      source: "model",
      decision_id: started.decision_id,
      proposal_id: started.proposal_id,
      cause_event_ids: [started.event_id],
      perceived_by: [actorId],
      log_text: "小晴完成了舊版模型行動。",
    };
    let chainHead = EMPTY_EVENT_CHAIN_HASH;
    for (const event of [started, completed]) {
      chainHead = nextEventChainHash(chainHead, event as unknown as CanonicalJsonValue);
    }
    const legacy = withStateHash({
      ...base,
      world: {
        ...base.world,
        sim_tick: completed.tick,
        state_version: completed.state_version,
        last_event_seq: completed.seq,
      },
      events: [started, completed],
      eventChainHead: chainHead,
      pendingDecisions: [],
      runtime: {
        ...base.runtime,
        decisions: {},
        inFlight: {},
        lastModelDecisionTick: {
          ...base.runtime.lastModelDecisionTick,
          [actorId]: completed.tick,
        },
      },
    });
    expect(legacy.world.characters.find((character) =>
      character.character_id === actorId)?.short_term_intent).toBeNull();
    source.app.gameDatabase.commitState(
      runId,
      legacy,
      base.events.length,
      base.memories.length,
    );
    const saved = await source.client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "ambiguous legacy completion" },
      epoch,
    );
    expect(saved.response.status).toBe(201);
    const exported = await source.client.json<SaveSnapshot>(
      "/v1/saves/" + saved.body.save_id + "/export",
    );

    const target = await startServer();
    const beforeRuns = runCount(target.app);
    const beforeSaves = saveCount(target.app);
    const imported = await target.client.post<ErrorResponse>("/v1/saves/import", exported.body);
    expectError(imported, "SCHEMA_INVALID", 422);
    expect(imported.body.error.retryable).toBe(false);
    expect(imported.body.error.retry_hint).toEqual({ kind: "stop", attempts_left: 0 });
    expect(imported.body.error.violations).toEqual([]);
    expect(imported.body.error.restore_issues).toContainEqual(expect.objectContaining({
      code: "PLAN_EVIDENCE_MISSING",
      actor_id: actorId,
      event_id: completed.event_id,
    }));
    expect(runCount(target.app)).toBe(beforeRuns);
    expect(saveCount(target.app)).toBe(beforeSaves);
  });

  it("private_only_save_export preserves the bare snapshot and refuses portable export", async () => {
    const source = await startServer();
    const { runId, epoch } = await createRun(source.client, "wld_slice_c_active_export_gap");
    const context = await decision(source.client, runId, epoch, "chr_xiaoqing");
    const started = await submit(
      source.client,
      runId,
      epoch,
      context,
      proposal(context, "prp_slicecgap001", waitOutput(1)),
    );
    expect(started.response.status).toBe(200);
    const active = storedState(source.app, runId).world.characters.find((character) =>
      character.character_id === "chr_xiaoqing")?.current_action;
    expect(active).not.toBeNull();
    expect(active).toBeDefined();
    source.app.gameDatabase.raw.prepare(
      "UPDATE runs SET writer_evidence_json = NULL WHERE run_id = ?",
    ).run(runId);
    const saved = await source.client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "active unmarked slice-C gap" },
      epoch,
    );
    expect(saved.response.status).toBe(201);
    const exported = await source.client.json<SaveSnapshot>(
      "/v1/saves/" + saved.body.save_id + "/export",
    );
    expect(exported.body.resume_evidence).toBeUndefined();
    const portable = await source.client.json<ErrorResponse>(
      "/v1/saves/" + saved.body.save_id + "/export?format=portable",
    );
    expectError(portable, "SCHEMA_INVALID", 422);
    expect(portable.body.error.retryable).toBe(false);
    expect(portable.body.error.restore_issues).toEqual([expect.objectContaining({
      code: "REPLAY_EVIDENCE_MISSING",
    })]);
    const unchanged = await source.client.json<SaveSnapshot>(
      "/v1/saves/" + saved.body.save_id + "/export",
    );
    expect(unchanged.body).toEqual(exported.body);

    const target = await startServer();
    const beforeRuns = runCount(target.app);
    const beforeSaves = saveCount(target.app);
    const imported = await target.client.post<ErrorResponse>("/v1/saves/import", exported.body);
    expectError(imported, "SCHEMA_INVALID", 422);
    expect(imported.body.error.retryable).toBe(false);
    expect(imported.body.error.retry_hint).toEqual({ kind: "stop", attempts_left: 0 });
    expect(imported.body.error.violations).toEqual([]);
    expect(imported.body.error.restore_issues).toContainEqual(expect.objectContaining({
      code: "PATH_EVIDENCE_MISSING",
      actor_id: "chr_xiaoqing",
      event_id: active?.started_event_id,
    }));
    expect(runCount(target.app)).toBe(beforeRuns);
    expect(saveCount(target.app)).toBe(beforeSaves);
  });

  it("rebuilds a pinned legacy item owner independently of its current holder", async () => {
    const snapshot = await jsonFixture<SaveSnapshot>(
      "tests/fixtures/legacy/42d04b5-snapshot-a.json",
    );
    const holderId = "chr_xiaoqing";
    snapshot.state.characters = snapshot.state.characters.map((character) => ({
      ...character,
      inventory: character.character_id === holderId
        ? [...new Set([...character.inventory, "itm_umbrella"])]
        : character.inventory.filter((itemId) => itemId !== "itm_umbrella"),
    })) as SaveSnapshot["state"]["characters"];
    snapshot.state.items = snapshot.state.items.map((item) => item.item_id === "itm_umbrella"
      ? { ...item, holder: { kind: "character" as const, id: holderId } }
      : item);
    snapshot.state.state_hash = stateHash(snapshot.state);

    const target = await startServer();
    const imported = await target.client.post<{ run_id: string }>("/v1/saves/import", snapshot);
    expect(imported.response.status).toBe(201);
    const restored = storedState(target.app, imported.body.run_id);
    expect(restored.world.items.find((item) => item.item_id === "itm_umbrella")?.holder)
      .toEqual({ kind: "character", id: holderId });
    expect(restored.runtime.items["itm_umbrella"]?.ownerId).toBe("chr_azhe");
  });

  it("drives semantic version fixtures through import before rejecting non-executable 1.1 evidence", async () => {
    const { app, client } = await startServer();
    const versionCases = [
      ["08-profile-mismatch.json", "/versions/profile_versions"],
      ["08-scene-version-mismatch.json", "/versions/scene_template_version"],
      ["08-content-version-mismatch.json", "/versions/content_version"],
    ] as const;
    for (const [name, expectedPath] of versionCases) {
      const snapshot = await jsonFixture<SaveSnapshot>(
        "docs/contracts/examples/negative/" + name,
      );
      const before = runCount(app);
      const rejected = await client.post<ErrorResponse>("/v1/saves/import", snapshot);
      expectError(rejected, "SCHEMA_INVALID", 422);
      expect(rejected.body.error.violations).toContainEqual(expect.objectContaining({
        code: "FIELD_COMBINATION",
        path: expectedPath,
      }));
      expect(runCount(app)).toBe(before);
    }

    for (const path of [
      "docs/contracts/examples/08-versioned-save.json",
      "docs/contracts/examples/08-two-segment-save.json",
    ]) {
      const snapshot = await jsonFixture<SaveSnapshot>(path);
      const before = runCount(app);
      const unsupported = await client.post<ErrorResponse>("/v1/saves/import", snapshot);
      expectError(unsupported, "SCHEMA_INVALID", 422);
      expect(unsupported.body.error.retryable).toBe(false);
      expect(unsupported.body.error.retry_hint.kind).toBe("stop");
      expect(unsupported.body.error.restore_issues).toEqual([{
        code: "REPLAY_EVIDENCE_MISSING",
        detail: "snapshot event or chain history mismatch",
      }]);
      expect(runCount(app)).toBe(before);
    }
  });

  it("drives the contract's semantic start fixtures through import with no partial run writes", async () => {
    const { app, client } = await startServer();
    const base = await jsonFixture<SaveSnapshot>("docs/contracts/examples/08-versioned-save.json");
    const cases = [
      {
        name: "09-out-of-grid-bounds.json",
        pointer: "/world_config/scene/locations/0",
        starts: [
          { character_id: "chr_alice", location_id: "loc_shared", position: { x: 3, y: 0 } },
          { character_id: "chr_bob", location_id: "loc_bed_a", position: { x: 7, y: 0 } },
        ],
      },
      {
        name: "09-unknown-room.json",
        pointer: "/initial_starts/0",
        starts: [
          { character_id: "chr_bob", location_id: "loc_missing", position: { x: 0, y: 0 } },
          { character_id: "chr_alice", location_id: "loc_shared", position: { x: 3, y: 0 } },
        ],
      },
      {
        name: "09-outsider.json",
        pointer: "/initial_starts/0",
        starts: [
          { character_id: "chr_outsider", location_id: "loc_bed_a", position: { x: 0, y: 0 } },
          { character_id: "chr_alice", location_id: "loc_shared", position: { x: 3, y: 0 } },
          { character_id: "chr_bob", location_id: "loc_shared", position: { x: 4, y: 0 } },
        ],
      },
      {
        name: "09-duplicate-character.json",
        pointer: "/initial_starts/1",
        starts: [
          { character_id: "chr_bob", location_id: "loc_bed_a", position: { x: 0, y: 0 } },
          { character_id: "chr_bob", location_id: "loc_bed_a", position: { x: 1, y: 0 } },
        ],
      },
      {
        name: "09-bedroom-conflict.json",
        pointer: "/initial_starts/1",
        starts: [
          { character_id: "chr_bob", location_id: "loc_bed_a", position: { x: 0, y: 0 } },
          { character_id: "chr_alice", location_id: "loc_bed_a", position: { x: 1, y: 0 } },
        ],
      },
      {
        name: "09-no-space.json",
        pointer: "/initial_starts/1",
        starts: [
          { character_id: "chr_bob", location_id: "loc_bed_a", position: { x: 0, y: 0 } },
          { character_id: "chr_alice", location_id: "loc_shared", position: { x: 3, y: 0 } },
        ],
      },
    ] as const;

    for (const fixtureCase of cases) {
      const requestFixture = await jsonFixture<CreateRunRequest>(
        "docs/contracts/examples/negative/" + fixtureCase.name,
      );
      const snapshot = structuredClone(base);
      snapshot.world_config = requestFixture.world_config;
      snapshot.profiles = requestFixture.profiles;
      snapshot.initial_starts = structuredClone(
        fixtureCase.starts,
      ) as NonNullable<SaveSnapshot["initial_starts"]>;
      snapshot.versions.content_version = requestFixture.world_config.content_version;
      snapshot.versions.scene_template_version =
        requestFixture.world_config.scene_template_version ??
        requestFixture.world_config.content_version;
      snapshot.versions.profile_versions = Object.fromEntries(requestFixture.profiles.map((profile) => [
        profile.character_id,
        profile.profile_version,
      ]));

      const before = runCount(app);
      const rejected = await client.post<ErrorResponse>("/v1/saves/import", snapshot);
      expectError(rejected, "SCHEMA_INVALID", 422);
      expect(rejected.body.error.request_issue).toEqual({
        code: "FIELD_COMBINATION",
        request_pointer: fixtureCase.pointer,
      });
      expect(runCount(app)).toBe(before);
    }
  });

  it("migrates pre-upgrade run versions from writer evidence and preserves unknown keys", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cog-server-legacy-versions-"));
    const databasePath = join(directory, "game.sqlite");
    const old = new Database(databasePath);
    old.exec(
      "CREATE TABLE sessions (" +
      "session_token TEXT PRIMARY KEY, player_id TEXT NOT NULL, created_at TEXT NOT NULL);" +
      "CREATE TABLE runs (" +
      "run_id TEXT PRIMARY KEY, player_id TEXT NOT NULL, seed TEXT NOT NULL, " +
      "lock_epoch INTEGER NOT NULL DEFAULT 0, state_json TEXT NOT NULL, " +
      "usage_json TEXT NOT NULL, created_at TEXT NOT NULL, timeline_id TEXT NOT NULL, " +
      "timeline_generation INTEGER NOT NULL DEFAULT 0);",
    );
    const playerId = "ply_legacyversions01";
    const sessionToken = "ses_legacyversions01";
    old.prepare(
      "INSERT INTO sessions(session_token, player_id, created_at) VALUES (?, ?, ?)",
    ).run(sessionToken, playerId, "2026-12-06T00:00:00.000Z");

    type LegacyMarker = "rs_core.1" | "rs_m6.1" | "absent" | "rs_future.1" | null;
    const stateFor = (runId: string, marker: LegacyMarker): EngineState => {
      const writerRuleset = marker === "rs_core.1" || marker === "rs_m6.1"
        ? marker
        : "rs_m6.2";
      const base = createBuiltInSample("5f2c9a7e13b40d68", writerRuleset);
      const withRunId = withStateHash({
        ...base,
        world: { ...base.world, run_id: runId },
      });
      const {
        scene_template_version: _sceneTemplateVersion,
        ...legacyWorldConfig
      } = withRunId.worldConfig;
      const {
        rulesetVersion: _rulesetVersion,
        ...legacyRuntime
      } = withRunId.runtime;
      return {
        ...withRunId,
        worldConfig: {
          ...legacyWorldConfig,
          content_version: marker === "rs_core.1" ? "apt3.1" : "apt4.0",
        },
        runtime: marker === "absent"
          ? legacyRuntime
          : { ...legacyRuntime, rulesetVersion: marker },
      } as EngineState;
    };
    const rows = [
      ["run_legacycore0001", "rs_core.1"],
      ["run_legacym610001", "rs_m6.1"],
      ["run_legacym620001", "absent"],
      ["run_legacyfuture01", "rs_future.1"],
      ["run_legacymissing1", null],
    ] as const satisfies readonly (readonly [string, LegacyMarker])[];
    const insert = old.prepare(
      "INSERT INTO runs(" +
      "run_id, player_id, seed, state_json, usage_json, created_at, " +
      "timeline_id, timeline_generation" +
      ") VALUES (?, ?, ?, ?, ?, ?, ?, 0)",
    );
    for (const [runId, marker] of rows) {
      insert.run(
        runId,
        playerId,
        "5f2c9a7e13b40d68",
        JSON.stringify(stateFor(runId, marker)),
        JSON.stringify({ schema_version: "cog.v1", calls: 0, input_tokens: 0, output_tokens: 0 }),
        "2026-12-06T00:00:00.000Z",
        "timeline_" + runId,
      );
    }
    old.close();

    const fixture = await startServer({}, databasePath);
    fixture.client.useSessionCookie("cog_session=" + sessionToken);
    const profileVersions = Object.fromEntries(BUILT_IN_PROFILES.map((profile) => [
      profile.character_id,
      profile.profile_version,
    ]));
    expect(fixture.app.gameDatabase.runVersions("run_legacycore0001")).toEqual({
      engine_version: "0.1.0",
      ruleset_version: "rs_core.1",
      content_version: "apt3.1",
      scene_template_version: "apt3.1",
      profile_versions: profileVersions,
      prompt_template_version: "pt_char_action.1",
      log_template_version: "lt_zh_tw.1",
    });
    expect(fixture.app.gameDatabase.runVersions("run_legacym610001")).toMatchObject({
      engine_version: "0.1.0",
      ruleset_version: "rs_m6.1",
      content_version: "apt4.0",
      scene_template_version: "apt4.0",
      prompt_template_version: "pt_char_action.1",
      log_template_version: "lt_zh_tw.1",
    });
    expect(fixture.app.gameDatabase.runVersions("run_legacym620001")).toMatchObject({
      engine_version: "0.1.0",
      ruleset_version: "rs_m6.2",
      content_version: "apt4.0",
      scene_template_version: "apt4.0",
      prompt_template_version: "pt_char_action.1",
      log_template_version: "lt_zh_tw.1",
    });
    expect(fixture.app.gameDatabase.runVersions("run_legacyfuture01")).toMatchObject({
      engine_version: null,
      ruleset_version: "rs_future.1",
      prompt_template_version: null,
      log_template_version: null,
    });
    expect(fixture.app.gameDatabase.runVersions("run_legacymissing1")).toMatchObject({
      engine_version: null,
      ruleset_version: null,
      prompt_template_version: null,
      log_template_version: null,
    });
    expect(fixture.app.gameDatabase.raw.prepare(
      "SELECT COUNT(*) AS count FROM runs WHERE scheduler_mode = 'paid'",
    ).get()).toEqual({ count: rows.length });
    const persistedUnknown = fixture.app.gameDatabase.raw.prepare(
      "SELECT versions_json FROM runs WHERE run_id = ?",
    ).get("run_legacymissing1") as { versions_json: string };
    expect(JSON.parse(persistedUnknown.versions_json)).toMatchObject({
      engine_version: null,
      ruleset_version: null,
      prompt_template_version: null,
      log_template_version: null,
    });

    const knownClaim = await fixture.client.post<{ run_lock_epoch: number }>(
      "/v1/runs/run_legacym610001/claim",
      {},
    );
    const recoveredSave = await fixture.client.post<{ save_id: string }>(
      "/v1/runs/run_legacym610001/saves",
      { label: "recovered" },
      knownClaim.body.run_lock_epoch,
    );
    expect(recoveredSave.response.status).toBe(201);

    const futureClaim = await fixture.client.post<{ run_lock_epoch: number }>(
      "/v1/runs/run_legacyfuture01/claim",
      {},
    );
    const unsupported = await fixture.client.post<ErrorResponse>(
      "/v1/runs/run_legacyfuture01/saves",
      { label: "unsupported" },
      futureClaim.body.run_lock_epoch,
    );
    expectError(unsupported, "VERSION_UNSUPPORTED", 400);

    const missingClaim = await fixture.client.post<{ run_lock_epoch: number }>(
      "/v1/runs/run_legacymissing1/claim",
      {},
    );
    const beforeStateVersion = storedState(fixture.app, "run_legacymissing1").world.state_version;
    const missingContinuation = await fixture.client.post<ErrorResponse>(
      "/v1/runs/run_legacymissing1/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      missingClaim.body.run_lock_epoch,
    );
    expectError(missingContinuation, "SCHEMA_INVALID", 422);
    expect(missingContinuation.body.error.retryable).toBe(false);
    expect(missingContinuation.body.error.restore_issues).toEqual(expect.arrayContaining([
      { code: "VERSION_EVIDENCE_MISSING", detail: "missing version evidence: engine_version" },
      { code: "VERSION_EVIDENCE_MISSING", detail: "missing version evidence: ruleset_version" },
    ]));
    expect(storedState(fixture.app, "run_legacymissing1").world.state_version).toBe(beforeStateVersion);
    const missingExport = await fixture.client.post<ErrorResponse>(
      "/v1/runs/run_legacymissing1/saves",
      { label: "missing-evidence" },
      missingClaim.body.run_lock_epoch,
    );
    expectError(missingExport, "SCHEMA_INVALID", 422);
    expect(missingExport.body.error.restore_issues).toEqual(expect.arrayContaining([
      { code: "VERSION_EVIDENCE_MISSING", detail: "missing version evidence: ruleset_version" },
    ]));
    expect(runCount(fixture.app)).toBe(rows.length);
  });

  it("prints chain-end diagnostics once per advance only when enabled", async () => {
    const previousDebugValue = process.env["COG_DEBUG_CHAIN"];
    const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      delete process.env["COG_DEBUG_CHAIN"];
      const { app, client } = await startServer();
      const { runId, epoch } = await createRun(client, "wld_chain_end_debug");

      const quiet = await client.post(
        "/v1/runs/" + runId + "/advance",
        { schema_version: "cog.v1", max_ticks: 1 },
        epoch,
      );
      expect(quiet.response.status).toBe(200);
      expect(output).not.toHaveBeenCalled();

      const state = storedState(app, runId);
      app.gameDatabase.commitState(
        runId,
        {
          ...state,
          runtime: {
            ...state.runtime,
            chainEndReasonCounts: { queued: 2, no_intent: 1 },
          },
        },
        state.events.length,
        state.memories.length,
      );
      process.env["COG_DEBUG_CHAIN"] = "1";

      const advanced = await client.post(
        "/v1/runs/" + runId + "/advance",
        { schema_version: "cog.v1", max_ticks: 1 },
        epoch,
      );
      expect(advanced.response.status).toBe(200);
      queueDramatic(app, runId, "chr_xiaoqing");
      const stopped = await client.post(
        "/v1/runs/" + runId + "/advance",
        { schema_version: "cog.v1", max_ticks: 1 },
        epoch,
      );
      expect(stopped.response.status).toBe(200);
      expect(output.mock.calls).toEqual([
        ['[chain-end] {"no_intent":1,"queued":2}'],
        ['[chain-end] {"no_intent":1,"queued":2}'],
      ]);
    } finally {
      if (previousDebugValue === undefined) delete process.env["COG_DEBUG_CHAIN"];
      else process.env["COG_DEBUG_CHAIN"] = previousDebugValue;
      output.mockRestore();
    }
  });

  it("serves every endpoint on its happy path with contract-valid payloads", async () => {
    const { app, client } = await startServer();
    const { runId, epoch } = await createRun(client);
    const noDramaticWork = await client.post<unknown>("/v1/runs/" + runId + "/decisions", {
      schema_version: "cog.v1",
      actor_id: "chr_xiaoqing",
      kind: "character_action",
    }, epoch);
    expect(noDramaticWork.response.status).toBe(204);
    expect(app.gameDatabase.openDecisions(runId)).toHaveLength(0);
    expect(app.gameDatabase.budgetStatus(runId).usedCalls).toBe(0);
    const otherDevice = new Client(client.baseUrl);
    expect((await otherDevice.json<ErrorResponse>("/v1/runs/" + runId)).body.error.code).toBe("RUN_NOT_FOUND");

    const summary = await client.json<{ world_config: WorldConfig }>("/v1/runs/" + runId);
    expect(summary.response.status).toBe(200);
    expect(summary.body.world_config).toEqual(BUILT_IN_WORLD_CONFIG);
    expect((await client.json("/v1/runs/" + runId + "/state")).response.status).toBe(200);
    const advanced = await client.post("/v1/runs/" + runId + "/advance", { schema_version: "cog.v1", max_ticks: 2 }, epoch);
    expect(advanced.response.status).toBe(200);

    const first = await decision(client, runId, epoch, "chr_xiaoqing");
    const committed = await submit(client, runId, epoch, first, proposal(first, "prp_happy000001"));
    expect(committed.response.status).toBe(200);
    expect(committed.body.replayed).toBe(false);

    const second = await decision(client, runId, epoch, "chr_azhe");
    const abandoned = await client.post<CommitResult>(
      "/v1/runs/" + runId + "/decisions/" + second.decision_id + "/abandon",
      { schema_version: "cog.v1", reason: "refused", attempts_used: 1 },
      epoch,
    );
    expect(abandoned.response.status).toBe(200);
    expect(app.gameDatabase.getDecision(runId, second.decision_id)).toMatchObject({
      actorId: "chr_azhe",
      outcome: "fallback",
      outcomeJson: {
        actor_id: "chr_azhe",
        reason: second.trigger.reason,
        source_event_id: second.trigger.source_event_id,
        issued_tick: second.sim_tick,
        order: second.turn_id,
        abandon_reason: "refused",
        attempts_used: 1,
        result: { decision_id: second.decision_id, status: "committed" },
      },
    });
    const [interrupted, fallbackStarted, fallbackTiming] = abandoned.body.events;
    expect(abandoned.body.events.map((event) => [event.type, event.source])).toEqual([
      ["action_interrupted", "rule"],
      ["action_started", "fallback"],
      ["environment_event", "rule"],
    ]);
    expect(abandoned.body.events.every((event) => event.decision_id === second.decision_id)).toBe(true);
    expect(interrupted?.cause_event_ids).toEqual([]);
    expect(fallbackStarted?.cause_event_ids).toEqual([second.trigger.source_event_id]);
    expect(fallbackTiming?.payload["kind"]).toBe("movement_timing");
    expect(fallbackTiming?.cause_event_ids).toEqual([fallbackStarted?.event_id]);

    const pure = await createRun(client, "wld_pure_fallback");
    const pureContext = await decision(client, pure.runId, pure.epoch, "chr_wenwen");
    const pureFallback = await client.post<CommitResult>(
      "/v1/runs/" + pure.runId + "/decisions/" + pureContext.decision_id + "/abandon",
      { schema_version: "cog.v1", reason: "refused", attempts_used: 1 },
      pure.epoch,
    );
    expect(pureFallback.response.status).toBe(200);
    expect(pureFallback.body.events.some((event) => event.type === "action_interrupted")).toBe(false);
    expect(pureFallback.body.events.map((event) => [event.type, event.source])).toEqual([
      ["action_started", "fallback"],
      ["environment_event", "rule"],
    ]);
    expect(pureFallback.body.events[0]).toMatchObject({
      type: "action_started",
      source: "fallback",
      decision_id: pureContext.decision_id,
      cause_event_ids: [pureContext.trigger.source_event_id],
    });
    expect(pureFallback.body.events[1]).toMatchObject({
      type: "environment_event",
      source: "rule",
      decision_id: pureContext.decision_id,
      cause_event_ids: [pureFallback.body.events[0]?.event_id],
      payload: { kind: "movement_timing" },
    });

    const stationary = await createRun(client, "wld_stationary_fallback");
    const stationaryBase = storedState(app, stationary.runId);
    const stationaryActor = stationaryBase.world.characters.find((character) =>
      character.character_id === "chr_xiaoqing");
    const stationaryLocation = stationaryBase.worldConfig.scene.locations.find((location) =>
      location.location_id === stationaryActor?.location_id);
    if (stationaryLocation === undefined) throw new Error("Expected the stationary actor's location.");
    const stationaryState = withStateHash({
      ...stationaryBase,
      worldConfig: {
        ...stationaryBase.worldConfig,
        scene: {
          ...stationaryBase.worldConfig.scene,
          locations: [stationaryLocation],
          objects: [],
        },
      },
      world: { ...stationaryBase.world, objects: [] },
    });
    app.gameDatabase.commitState(
      stationary.runId,
      stationaryState,
      stationaryBase.events.length,
      stationaryBase.memories.length,
    );
    const stationaryContext = await decision(
      client,
      stationary.runId,
      stationary.epoch,
      "chr_xiaoqing",
    );
    const stationaryFallback = await client.post<CommitResult>(
      "/v1/runs/" + stationary.runId + "/decisions/" + stationaryContext.decision_id + "/abandon",
      { schema_version: "cog.v1", reason: "refused", attempts_used: 1 },
      stationary.epoch,
    );
    expect(stationaryFallback.response.status).toBe(200);
    expect(stationaryFallback.body.events).toHaveLength(1);
    expect(stationaryFallback.body.events.every((event) => event.source === "fallback")).toBe(true);
    expect(stationaryFallback.body.events[0]).toMatchObject({
      type: "action_started",
      source: "fallback",
      decision_id: stationaryContext.decision_id,
      cause_event_ids: [stationaryContext.trigger.source_event_id],
      payload: { action_type: "wait", target_id: "none" },
    });

    const events = await client.json<{ events: CommitResult["events"] }>("/v1/runs/" + runId + "/events?after_seq=0&limit=50");
    expect(events.response.status).toBe(200);
    expect(events.body.events.length).toBe(app.gameDatabase.eventCount(runId));

    const usage = await client.post("/v1/runs/" + runId + "/usage", {
      schema_version: "cog.v1",
      calls: 2,
      input_tokens: 20,
      output_tokens: 10,
    }, epoch);
    expect(usage.response.status).toBe(204);

    const saved = await client.post<{ save_id: string }>("/v1/runs/" + runId + "/saves", { label: "完整端點測試" }, epoch);
    expect(saved.response.status).toBe(201);
    const exported = await client.json<SaveSnapshot>("/v1/saves/" + saved.body.save_id + "/export");
    expect(exported.response.status).toBe(200);
    const beforeRejectedRuns = runCount(app);
    const beforeRejectedSaves = saveCount(app);
    const refusedLossy = await client.post<ErrorResponse>("/v1/saves/import", exported.body);
    expectError(refusedLossy, "SCHEMA_INVALID", 422);
    expect(refusedLossy.body.error.retryable).toBe(false);
    expect(refusedLossy.body.error.retry_hint).toEqual({ kind: "stop", attempts_left: 0 });
    expect(refusedLossy.body.error.restore_issues).not.toHaveLength(0);
    expect(runCount(app)).toBe(beforeRejectedRuns);
    expect(saveCount(app)).toBe(beforeRejectedSaves);

    const portableSource = await createRun(client, "wld_clean_portable_happy_path");
    const portableSave = await client.post<{ save_id: string }>(
      "/v1/runs/" + portableSource.runId + "/saves",
      { label: "clean portable import" },
      portableSource.epoch,
    );
    const portableExport = await client.json<SaveSnapshot>(
      "/v1/saves/" + portableSave.body.save_id + "/export",
    );
    const cleanTarget = await startServer();
    const imported = await cleanTarget.client.post<{
      run_id: string;
      save_id: string;
      state_hash: string;
    }>("/v1/saves/import", portableExport.body);
    expect(imported.response.status).toBe(201);
    expect(imported.body.run_id).not.toBe(portableSource.runId);
    expect(imported.body.state_hash).toBe(portableExport.body.state.state_hash);
    const importedClaim = await cleanTarget.client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + imported.body.run_id + "/claim",
      {},
    );
    const importedContext = await decision(
      cleanTarget.client,
      imported.body.run_id,
      importedClaim.body.run_lock_epoch,
      "chr_azhe",
    );
    expect(importedContext.run_id).toBe(imported.body.run_id);
    const importedEvents = await cleanTarget.client.json<{ events: Array<{ run_id: string }> }>(
      "/v1/runs/" + imported.body.run_id + "/events?after_seq=0&limit=50",
    );
    expect(importedEvents.body.events.every((event) => event.run_id === imported.body.run_id)).toBe(true);
    const loadedImport = await cleanTarget.client.post(
      "/v1/saves/" + imported.body.save_id + "/load",
      {},
      importedClaim.body.run_lock_epoch,
    );
    expect(loadedImport.response.status).toBe(200);
  });

  it("leases only the highest-priority due dramatic cause, deduplicates it, and records its outcome", async () => {
    const { app, client } = await startServer();
    const { runId, epoch } = await createRun(client, "wld_m6_priority");
    const perceived = queueDramatic(app, runId, "chr_xiaoqing", "perceived_event");
    const addressed = queueDramatic(app, runId, "chr_xiaoqing", "addressed");
    queueDramatic(app, runId, "chr_xiaoqing", "addressed");
    const complete = queueDramatic(app, runId, "chr_xiaoqing", "plan_complete");

    const versionBeforeLease = storedState(app, runId).world.state_version;
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    expect(storedState(app, runId).world.state_version).toBe(versionBeforeLease);
    expect(context.trigger).toEqual({
      reason: "addressed",
      source_event_id: addressed.source_event_id,
    });
    const repeated = await decision(client, runId, epoch, "chr_xiaoqing");
    expect(repeated).toEqual(context);
    expect(app.gameDatabase.openDecisions(runId)).toHaveLength(1);
    expect(storedState(app, runId).pendingDecisions).toEqual(expect.arrayContaining([
      perceived,
      complete,
    ]));
    expect(storedState(app, runId).pendingDecisions.filter((pending) =>
      pending.actor_id === "chr_xiaoqing" && pending.reason === "addressed")).toHaveLength(0);

    const before = app.gameDatabase.getDecision(runId, context.decision_id);
    expect(before).toMatchObject({
      actorId: "chr_xiaoqing",
      reason: "addressed",
      sourceEventId: addressed.source_event_id,
      issuedTick: context.sim_tick,
      order: 1,
      outcome: null,
      outcomeJson: null,
    });
    const committed = await submit(client, runId, epoch, context, proposal(context, "prp_m6trace00001"));
    expect(committed.response.status).toBe(200);
    const after = app.gameDatabase.getDecision(runId, context.decision_id);
    expect(after?.outcome).toBe("model");
    expect(after?.outcomeJson).toMatchObject({
      actor_id: "chr_xiaoqing",
      reason: "addressed",
      source_event_id: addressed.source_event_id,
      issued_tick: context.sim_tick,
      order: 1,
      result: { decision_id: context.decision_id, status: "committed" },
    });

    const second = await createRun(client, "wld_m6_due_before_priority");
    const secondState = storedState(app, second.runId);
    queueDramatic(
      app,
      second.runId,
      "chr_azhe",
      "addressed",
      secondState.world.sim_tick + 10,
    );
    const duePerceived = queueDramatic(app, second.runId, "chr_azhe", "perceived_event");
    const dueContext = await decision(client, second.runId, second.epoch, "chr_azhe");
    expect(dueContext.trigger).toEqual({
      reason: "perceived_event",
      source_event_id: duePerceived.source_event_id,
    });
  });

  it("enforces ownership, run epochs, and request schemas with specified statuses", async () => {
    const { app, client } = await startServer();
    const missing = await client.json<ErrorResponse>("/v1/runs/run_missing0000");
    expectError(missing, "RUN_NOT_FOUND", 404);
    const { runId, epoch } = await createRun(client);

    const locked = await client.post<ErrorResponse>("/v1/runs/" + runId + "/advance", {
      schema_version: "cog.v1",
      max_ticks: 1,
    });
    expectError(locked, "RUN_LOCKED", 423);

    const invalid = await client.post<ErrorResponse>("/v1/runs/" + runId + "/advance", {
      schema_version: "cog.v1",
      max_ticks: "one",
    }, epoch);
    expectError(invalid, "SCHEMA_INVALID", 422);

    const unknown = await client.post<ErrorResponse>("/v1/runs/" + runId + "/advance", {
      schema_version: "cog.v1",
      max_ticks: 1,
      extra: true,
    }, epoch);
    expectError(unknown, "UNKNOWN_FIELD", 422);

    const reclaimed = await client.post<{ run_lock_epoch: number }>("/v1/runs/" + runId + "/claim", {});
    expect(reclaimed.body.run_lock_epoch).toBe(epoch + 1);
    const oldWriter = await client.post<ErrorResponse>("/v1/runs/" + runId + "/advance", {
      schema_version: "cog.v1",
      max_ticks: 1,
    }, epoch);
    expectError(oldWriter, "RUN_LOCKED", 423);
  });

  it("returns decision lookup, digest, resolution, and attempts errors", async () => {
    const { client } = await startServer({ maxModelCalls: 1 });
    const { runId, epoch } = await createRun(client);
    const context = await decision(client, runId, epoch, "chr_xiaoqing");

    const missingContext = { ...proposal(context, "prp_missingdec01"), decision_id: "dec_missing00000" };
    const missing = await client.post<ErrorResponse>(
      "/v1/runs/" + runId + "/decisions/dec_missing00000/proposals",
      missingContext,
      epoch,
    );
    expectError(missing, "DECISION_NOT_FOUND", 404);

    const badDigest = { ...proposal(context, "prp_digest000001"), context_digest: "sha256:" + "1".repeat(64) };
    const digest = await submit(client, runId, epoch, context, badDigest);
    expectError(digest as unknown as JsonResponse<ErrorResponse>, "CONTEXT_DIGEST_MISMATCH", 409);

    const exhausted = await submit(client, runId, epoch, context, proposal(context, "prp_attempt00001", waitOutput(), 2));
    expectError(exhausted as unknown as JsonResponse<ErrorResponse>, "ATTEMPTS_EXHAUSTED", 409);

    const success = await submit(client, runId, epoch, context, proposal(context, "prp_resolved0001"));
    expect(success.response.status).toBe(200);
    const resolved = await submit(client, runId, epoch, context, proposal(context, "prp_resolved0002"));
    expectError(resolved as unknown as JsonResponse<ErrorResponse>, "DECISION_ALREADY_RESOLVED", 409);

    const cappedRun = await createRun(client);
    const cappedContext = await decision(client, cappedRun.runId, cappedRun.epoch, "chr_xiaoqing");
    const invalidWait = await submit(
      client,
      cappedRun.runId,
      cappedRun.epoch,
      cappedContext,
      proposal(cappedContext, "prp_capped000001", waitOutput(0)),
    );
    expectError(invalidWait as unknown as JsonResponse<ErrorResponse>, "ILLEGAL_ACTION", 422);
    const capReached = await submit(
      client,
      cappedRun.runId,
      cappedRun.epoch,
      cappedContext,
      proposal(cappedContext, "prp_capped000002"),
    );
    expectError(capReached as unknown as JsonResponse<ErrorResponse>, "ATTEMPTS_EXHAUSTED", 409);
  });

  it("expires leases using the injected clock", async () => {
    let now = Date.parse("2026-12-04T00:00:00Z");
    const clock: ServerClock = { now: () => new Date(now) };
    const { client } = await startServer({ clock, leaseSeconds: 2 });
    const { runId, epoch } = await createRun(client);
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    now += 3_000;
    const expired = await submit(client, runId, epoch, context, proposal(context, "prp_expired00001"));
    expectError(expired as unknown as JsonResponse<ErrorResponse>, "DECISION_EXPIRED", 410);
  });

  it("requeues an expired addressed lease with its source event before advancing", async () => {
    let now = Date.parse("2026-12-04T00:00:00Z");
    const clock: ServerClock = { now: () => new Date(now) };
    const { app, client } = await startServer({ clock, leaseSeconds: 2 });
    const { runId, epoch } = await createRun(client, "wld_expired_addressed");
    const trigger = queueAddressed(app, runId);
    const original = await decision(client, runId, epoch, trigger.actor_id);
    expect(original.trigger).toEqual({
      reason: trigger.reason,
      source_event_id: trigger.source_event_id,
    });

    now += 3_000;
    const advanced = await client.post<{ pending_decisions: PendingDecision[] }>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expect(advanced.response.status).toBe(200);
    expect(advanced.body.pending_decisions).toContainEqual(trigger);

    const refreshed = await decision(client, runId, epoch, trigger.actor_id);
    expect(refreshed.decision_id).not.toBe(original.decision_id);
    expect(refreshed.trigger).toEqual({
      reason: trigger.reason,
      source_event_id: trigger.source_event_id,
    });
  });

  it("requeues a stale addressed lease before replacing it", async () => {
    const { app, client } = await startServer();
    const { runId, epoch } = await createRun(client, "wld_stale_addressed");
    const trigger = queueAddressed(app, runId);
    const original = await decision(client, runId, epoch, trigger.actor_id);
    const leased = storedState(app, runId);
    const changed = withStateHash({
      ...leased,
      world: {
        ...leased.world,
        characters: leased.world.characters.map((character) =>
          character.character_id === trigger.actor_id
            ? { ...character, entity_version: character.entity_version + 1 }
            : character) as WorldState["characters"],
      },
    });
    app.gameDatabase.commitState(
      runId,
      changed,
      leased.events.length,
      leased.memories.length,
    );

    const refreshed = await decision(client, runId, epoch, trigger.actor_id);
    expect(refreshed.decision_id).not.toBe(original.decision_id);
    expect(refreshed.trigger).toEqual({
      reason: trigger.reason,
      source_event_id: trigger.source_event_id,
    });
    expect(app.gameDatabase.getDecision(runId, original.decision_id)?.status).toBe("expired");
  });

  it("rolls back lease expiry when the atomic advance commit fails", async () => {
    let now = Date.parse("2026-12-04T00:00:00Z");
    const clock: ServerClock = { now: () => new Date(now) };
    const { app, client } = await startServer({ clock, leaseSeconds: 2 });
    const { runId, epoch } = await createRun(client, "wld_expiry_rollback");
    const trigger = queueAddressed(app, runId);
    const original = await decision(client, runId, epoch, trigger.actor_id);
    now += 3_000;
    app.gameDatabase.raw.exec(`
      CREATE TRIGGER fail_state_commit
      BEFORE UPDATE OF state_json ON runs
      BEGIN
        SELECT RAISE(FAIL, 'forced state commit failure');
      END;
    `);

    const failed = await client.post<ErrorResponse>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expectError(failed, "INTERNAL", 500);
    expect(app.gameDatabase.getDecision(runId, original.decision_id)?.status).toBe("open");
    expect(storedState(app, runId).runtime.decisions[original.decision_id]?.trigger).toEqual(trigger);

    app.gameDatabase.raw.exec("DROP TRIGGER fail_state_commit");
    const recovered = await client.post<{ pending_decisions: PendingDecision[] }>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expect(recovered.response.status).toBe(200);
    expect(recovered.body.pending_decisions).toContainEqual(trigger);
    const refreshed = await decision(client, runId, epoch, trigger.actor_id);
    expect(refreshed.trigger).toEqual({
      reason: trigger.reason,
      source_event_id: trigger.source_event_id,
    });
  });

  it("allows unrelated leases to commit while a shared object makes the later context stale", async () => {
    const { client } = await startServer();
    const unrelated = await createRun(client);
    const xq = await decision(client, unrelated.runId, unrelated.epoch, "chr_xiaoqing");
    const az = await decision(client, unrelated.runId, unrelated.epoch, "chr_azhe");
    const [xqResult, azResult] = await Promise.all([
      submit(client, unrelated.runId, unrelated.epoch, xq, proposal(xq, "prp_unrelated001")),
      submit(client, unrelated.runId, unrelated.epoch, az, proposal(az, "prp_unrelated002")),
    ]);
    expect(xqResult.response.status).toBe(200);
    expect(azResult.response.status).toBe(200);

    const shared = await createRun(client, "wld_shared_kitchen");
    const first = await decision(client, shared.runId, shared.epoch, "chr_xiaoqing");
    const later = await decision(client, shared.runId, shared.epoch, "chr_azhe");
    const interact = (context: DecisionContext): ModelOutput => ({
      ...waitOutput(0),
      action_type: "interact_with",
      target_id: "obj_desk_xiaoqing",
      affordance_id: "aff_work_xiaoqing",
    });
    const firstResult = await submit(client, shared.runId, shared.epoch, first, proposal(first, "prp_reserve00001", interact(first)));
    expect(firstResult.response.status).toBe(200);
    const stale = await submit(client, shared.runId, shared.epoch, later, proposal(later, "prp_reserve00002", interact(later)));
    expectError(stale as unknown as JsonResponse<ErrorResponse>, "STALE_CONTEXT", 409);
    const refreshed = await decision(client, shared.runId, shared.epoch, "chr_azhe");
    expect(refreshed.decision_id).not.toBe(later.decision_id);
    expect(refreshed.context_digest).not.toBe(later.context_digest);
  });

  it("does not stale an open decision when a present bystander walks away", async () => {
    const { client } = await startServer({ decisionGraceTicks: 20 });
    const { runId, epoch } = await createRun(client, "wld_bystander_walk");
    const observer = await decision(client, runId, epoch, "chr_xiaoqing");
    expect(observer.read_set).not.toHaveProperty("chr_azhe");

    const before = await client.json<{ characters: Array<{
      character_id: string;
      position: { x: number; y: number };
    }> }>("/v1/runs/" + runId + "/state");
    const walker = await decision(client, runId, epoch, "chr_azhe");
    const walking = await submit(
      client,
      runId,
      epoch,
      walker,
      proposal(walker, "prp_walkaway0001", {
        ...waitOutput(0),
        action_type: "move_to",
        target_id: "loc_living",
      }),
    );
    expect(walking.response.status).toBe(200);
    const advanced = await client.post(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expect(advanced.response.status).toBe(200);
    const after = await client.json<{ characters: Array<{
      character_id: string;
      position: { x: number; y: number };
    }> }>("/v1/runs/" + runId + "/state");
    const positionFor = (characters: Array<{
      character_id: string;
      position: { x: number; y: number };
    }>, actorId: string): { x: number; y: number } | undefined =>
      characters.find((character) => character.character_id === actorId)?.position;
    expect(positionFor(after.body.characters, "chr_azhe"))
      .not.toEqual(positionFor(before.body.characters, "chr_azhe"));

    const committed = await submit(
      client,
      runId,
      epoch,
      observer,
      proposal(observer, "prp_afterwalk001"),
    );
    expect(committed.response.status).toBe(200);
  });

  it("does not stale an actor's context for passive need drift", async () => {
    const { client } = await startServer({ decisionGraceTicks: 20 });
    const { runId, epoch } = await createRun(client, "wld_actor_drift");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const before = await client.json<{ characters: Array<{
      character_id: string;
      entity_version: number;
      needs: Record<string, number>;
    }> }>("/v1/runs/" + runId + "/state");
    const advanced = await client.post(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 10 },
      epoch,
    );
    expect(advanced.response.status).toBe(200);
    const after = await client.json<{ characters: Array<{
      character_id: string;
      entity_version: number;
      needs: Record<string, number>;
    }> }>("/v1/runs/" + runId + "/state");
    const beforeActor = before.body.characters.find((character) =>
      character.character_id === "chr_xiaoqing");
    const afterActor = after.body.characters.find((character) =>
      character.character_id === "chr_xiaoqing");
    expect(afterActor?.needs).not.toEqual(beforeActor?.needs);
    expect(afterActor?.entity_version).toBe(beforeActor?.entity_version);

    const committed = await submit(
      client,
      runId,
      epoch,
      context,
      proposal(context, "prp_afterdrift01"),
    );
    expect(committed.response.status).toBe(200);
  });

  it("scopes idempotency keys to the run so another player cannot replay a foreign result", async () => {
    const { client } = await startServer();
    const other = new Client(client.baseUrl);
    const mine = await createRun(client);
    const theirs = await createRun(other);
    const myContext = await decision(client, mine.runId, mine.epoch, "chr_xiaoqing");
    const theirContext = await decision(other, theirs.runId, theirs.epoch, "chr_xiaoqing");
    const shared = "prp_sharedkey001";
    const first = await submit(client, mine.runId, mine.epoch, myContext, proposal(myContext, shared));
    expect(first.response.status).toBe(200);
    const second = await submit(other, theirs.runId, theirs.epoch, theirContext, proposal(theirContext, shared));
    expect(second.response.status).toBe(200);
    expect(second.body.replayed).toBe(false);
    expect(second.body.run_id).toBe(theirs.runId);
    expect(second.body.run_id).not.toBe(first.body.run_id);
  });

  it("counts failed attempts on the server even when the client keeps reporting attempt 1", async () => {
    const { client } = await startServer({ maxModelCalls: 3 });
    const { runId, epoch } = await createRun(client);
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    for (let index = 0; index < 3; index += 1) {
      const invalid = await submit(
        client,
        runId,
        epoch,
        context,
        proposal(context, "prp_selfreport0" + index, waitOutput(0), 1),
      );
      expectError(invalid as unknown as JsonResponse<ErrorResponse>, "ILLEGAL_ACTION", 422);
    }
    const capped = await submit(client, runId, epoch, context, proposal(context, "prp_selfreport09", waitOutput(), 1));
    expectError(capped as unknown as JsonResponse<ErrorResponse>, "ATTEMPTS_EXHAUSTED", 409);
  });

  it("commits one event set for ten duplicate submissions and rejects changed content", async () => {
    const { app, client } = await startServer();
    const { runId, epoch } = await createRun(client);
    expect(app.gameDatabase.eventCount(runId)).toBe(0);
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    expect(app.gameDatabase.eventCount(runId)).toBe(1);
    const eventCountBefore = app.gameDatabase.eventCount(runId);
    const body = proposal(context, "prp_idempotent01");
    const concurrent = await Promise.all(Array.from({ length: 5 }, () => submit(client, runId, epoch, context, body)));
    const sequential: Array<JsonResponse<CommitResult>> = [];
    for (let index = 0; index < 5; index += 1) sequential.push(await submit(client, runId, epoch, context, body));
    const responses = [...concurrent, ...sequential];
    expect(responses.every((result) => result.response.status === 200)).toBe(true);
    expect(responses.filter((result) => !result.body.replayed)).toHaveLength(1);
    expect(responses.filter((result) => result.body.replayed)).toHaveLength(9);
    const normalized = responses.map((result) => ({ ...result.body, replayed: false }));
    expect(normalized.every((result) => JSON.stringify(result) === JSON.stringify(normalized[0]))).toBe(true);
    expect(app.gameDatabase.eventCount(runId)).toBe(eventCountBefore + (responses[0]?.body.events.length ?? 0));
    const events = await client.json<{ events: unknown[] }>("/v1/runs/" + runId + "/events?after_seq=0&limit=50");
    expect(events.body.events).toHaveLength(eventCountBefore + (responses[0]?.body.events.length ?? 0));

    const changed = structuredClone(body);
    changed.output.intent = "改成另一個內容";
    const conflict = await submit(client, runId, epoch, context, changed);
    expectError(conflict as unknown as JsonResponse<ErrorResponse>, "IDEMPOTENCY_CONFLICT", 409);
  });

  it("guards load ownership and epoch while invalidating post-save leases and proposal replays", async () => {
    const { app, client } = await startServer();
    const { runId, epoch } = await createRun(client);
    const saved = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "載入安全性" },
      epoch,
    );
    expect(saved.response.status).toBe(201);

    const openAfterSave = await decision(client, runId, epoch, "chr_xiaoqing");
    const committedAfterSave = await decision(client, runId, epoch, "chr_azhe");
    const committedBody = proposal(committedAfterSave, "prp_postsave0001");
    const committed = await submit(client, runId, epoch, committedAfterSave, committedBody);
    expect(committed.response.status).toBe(200);
    const archivedBeforeLoad = app.gameDatabase.getDecision(runId, committedAfterSave.decision_id);
    expect(archivedBeforeLoad?.sourceEvent).not.toBeNull();

    const wrongEpoch = await client.post<ErrorResponse>(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      epoch + 1,
    );
    expectError(wrongEpoch, "RUN_LOCKED", 423);

    const otherSession = new Client(client.baseUrl);
    const refused = await otherSession.post<ErrorResponse>(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      epoch,
    );
    expectError(refused, "RUN_NOT_FOUND", 404);

    const loaded = await client.post<{ event_count: number }>(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      epoch,
    );
    expect(loaded.response.status).toBe(200);
    const runTimeline = app.gameDatabase.raw.prepare(
      "SELECT timeline_id FROM runs WHERE run_id = ?",
    ).get(runId) as { timeline_id: string };
    const archivedAfterLoad = app.gameDatabase.getDecision(runId, committedAfterSave.decision_id);
    expect(archivedAfterLoad?.timelineId).toBe(archivedBeforeLoad?.timelineId);
    expect(archivedAfterLoad?.timelineId).not.toBe(runTimeline.timeline_id);
    expect(archivedAfterLoad?.sourceEvent).toEqual(archivedBeforeLoad?.sourceEvent);
    expect(storedState(app, runId).events.some((event) =>
      event.event_id === archivedAfterLoad?.sourceEventId)).toBe(false);

    const cancelledLease = await submit(
      client,
      runId,
      epoch,
      openAfterSave,
      proposal(openAfterSave, "prp_cancelled001"),
    );
    expectError(cancelledLease as unknown as JsonResponse<ErrorResponse>, "DECISION_ALREADY_RESOLVED", 409);

    const staleReplay = await submit(client, runId, epoch, committedAfterSave, committedBody);
    expectError(staleReplay as unknown as JsonResponse<ErrorResponse>, "DECISION_ALREADY_RESOLVED", 409);
    expect("replayed" in (staleReplay.body as unknown as Record<string, unknown>)).toBe(false);
    const currentTimelineDecision = await decision(client, runId, epoch, "chr_wenwen");
    expect(app.gameDatabase.getDecision(runId, currentTimelineDecision.decision_id)?.timelineId)
      .toBe(runTimeline.timeline_id);
  });

  it("does not replay a proposal cached on a discarded branch at the same event sequence", async () => {
    const { app, client } = await startServer();
    const { runId, epoch } = await createRun(client, "wld_m6_proposal_ancestry");
    const fork = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "proposal fork" },
      epoch,
    );
    expect(fork.response.status).toBe(201);

    const firstContext = await decision(client, runId, epoch, "chr_xiaoqing");
    const firstBody = proposal(firstContext, "prp_branchfirst01", waitOutput(1));
    const firstCommit = await submit(client, runId, epoch, firstContext, firstBody);
    expect(firstCommit.response.status).toBe(200);
    const firstBranch = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "first branch" },
      epoch,
    );
    expect(firstBranch.response.status).toBe(201);

    const rewound = await client.post(
      "/v1/saves/" + fork.body.save_id + "/load",
      {},
      epoch,
    );
    expect(rewound.response.status).toBe(200);
    const otherContext = await decision(client, runId, epoch, "chr_xiaoqing");
    const otherBody = proposal(otherContext, "prp_branchother01", {
      ...waitOutput(2),
      intent: "take the other branch",
    });
    const otherCommit = await submit(client, runId, epoch, otherContext, otherBody);
    expect(otherCommit.response.status).toBe(200);
    expect(otherCommit.body.events.map((event) => event.seq))
      .toEqual(firstCommit.body.events.map((event) => event.seq));
    expect(otherCommit.body.events).not.toEqual(firstCommit.body.events);
    expect(app.gameDatabase.getProposal(runId, otherBody.proposal_id)).toBeDefined();

    const loadedFirstBranch = await client.post(
      "/v1/saves/" + firstBranch.body.save_id + "/load",
      {},
      epoch,
    );
    expect(loadedFirstBranch.response.status).toBe(200);
    expect(app.gameDatabase.getProposal(runId, otherBody.proposal_id)).toBeUndefined();
    const countBeforeRetry = app.gameDatabase.eventCount(runId);
    const retriedOtherBranch = await submit(client, runId, epoch, otherContext, otherBody);
    expectError(
      retriedOtherBranch as unknown as JsonResponse<ErrorResponse>,
      "DECISION_ALREADY_RESOLVED",
      409,
    );
    expect("replayed" in (retriedOtherBranch.body as unknown as Record<string, unknown>)).toBe(false);
    expect(app.gameDatabase.eventCount(runId)).toBe(countBeforeRetry);
  });

  it("restores in-flight reservations and dramatic work without reviving saved requests or legacy idle", async () => {
    const { app, client } = await startServer();
    const { runId, epoch } = await createRun(client, "wld_m6_restore_private_runtime");
    const worker = await decision(client, runId, epoch, "chr_xiaoqing");
    const started = await submit(
      client,
      runId,
      epoch,
      worker,
      proposal(worker, "prp_m6restore001", {
        ...waitOutput(0),
        action_type: "interact_with",
        target_id: "obj_desk_xiaoqing",
        affordance_id: "aff_work_xiaoqing",
      }),
    );
    expect(started.response.status).toBe(200);
    const azheTrigger = queueDramatic(app, runId, "chr_azhe", "addressed");
    const savedLease = await decision(client, runId, epoch, "chr_azhe");

    const current = storedState(app, runId);
    const legacyIdle: PendingDecision = {
      actor_id: "chr_xiaoqing",
      reason: "idle",
      source_event_id: null,
      not_before_tick: current.world.sim_tick,
    };
    const withLegacyIdle = withStateHash({
      ...current,
      pendingDecisions: [...current.pendingDecisions, legacyIdle],
    });
    app.gameDatabase.commitState(
      runId,
      withLegacyIdle,
      current.events.length,
      current.memories.length,
    );
    const beforeSave = storedState(app, runId);
    const reservedBefore = beforeSave.runtime.inFlight["chr_xiaoqing"];
    expect(reservedBefore).toMatchObject({
      reservedObjectIds: ["obj_desk_xiaoqing"],
      reservedTile: expect.any(Object),
    });
    expect(beforeSave.world.objects.find((object) =>
      object.object_id === "obj_desk_xiaoqing")?.occupied_by).toContain("chr_xiaoqing");

    const saved = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "M6 私有執行狀態" },
      epoch,
    );
    expect(saved.response.status).toBe(201);
    const loaded = await client.post(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      epoch,
    );
    expect(loaded.response.status).toBe(200);

    const restored = storedState(app, runId);
    expect(restored.runtime.inFlight["chr_xiaoqing"]).toEqual(reservedBefore);
    expect(restored.events.map((event) => ({
      event_id: event.event_id,
      state_version: event.state_version,
    }))).toEqual(beforeSave.events.map((event) => ({
      event_id: event.event_id,
      state_version: event.state_version,
    })));
    expect(restored.world.objects.find((object) =>
      object.object_id === "obj_desk_xiaoqing")?.occupied_by).toContain("chr_xiaoqing");
    expect(restored.runtime.decisions).toEqual({});
    expect(restored.pendingDecisions.some((pending) => pending.reason === "idle")).toBe(false);
    expect(restored.pendingDecisions).toContainEqual(azheTrigger);
    expect(app.gameDatabase.openDecisions(runId)).toHaveLength(0);
    expect(app.gameDatabase.getDecision(runId, savedLease.decision_id)).toMatchObject({
      status: "resolved",
      outcome: "load_invalidated",
    });

    const exported = await client.json<SaveSnapshot>("/v1/saves/" + saved.body.save_id + "/export");
    const cold = await startServer();
    const imported = await cold.client.post<ErrorResponse>("/v1/saves/import", exported.body);
    expectError(imported, "SCHEMA_INVALID", 422);
    expect(imported.body.error.restore_issues).toContainEqual(expect.objectContaining({
      code: "PATH_EVIDENCE_MISSING",
      actor_id: "chr_xiaoqing",
      event_id: beforeSave.world.characters.find((character) =>
        character.character_id === "chr_xiaoqing")?.current_action?.started_event_id,
    }));
    expect(runCount(cold.app)).toBe(0);
    expect(saveCount(cold.app)).toBe(0);

    const resumed = await decision(client, runId, epoch, "chr_azhe");
    expect(resumed.decision_id).not.toBe(savedLease.decision_id);
    expect(resumed.trigger).toEqual({
      reason: azheTrigger.reason,
      source_event_id: azheTrigger.source_event_id,
    });
  });

  it("loads pre-evidence same-run saves with each older in-flight field absent and never returns INTERNAL", async () => {
    const { app, client } = await startServer();
    const { runId, epoch } = await createRun(client, "wld_pre_evidence_private_restore");
    const actorId = "chr_xiaoqing";
    const context = await decision(client, runId, epoch, actorId);
    const started = await submit(
      client,
      runId,
      epoch,
      context,
      proposal(context, "prp_preevidence01", {
        ...waitOutput(0),
        action_type: "interact_with",
        target_id: "obj_desk_xiaoqing",
        affordance_id: "aff_work_xiaoqing",
      }),
    );
    expect(started.response.status).toBe(200);
    const saved = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "pre-evidence private state" },
      epoch,
    );
    expect(saved.response.status).toBe(201);
    const exported = await client.json<SaveSnapshot>("/v1/saves/" + saved.body.save_id + "/export");
    const saveRow = app.gameDatabase.raw.prepare(`
      SELECT engine_state_json, resume_evidence_json, versions_json, initial_starts_json
      FROM saves WHERE save_id = ?
    `).get(saved.body.save_id) as {
      engine_state_json: string;
      resume_evidence_json: string | null;
      versions_json: string;
      initial_starts_json: string | null;
    } | undefined;
    if (saveRow === undefined) throw new Error("Missing pre-evidence source row.");
    expect(saveRow.resume_evidence_json).not.toBeNull();
    const privateState = JSON.parse(saveRow.engine_state_json) as EngineState;
    const originalAction = privateState.runtime.inFlight[actorId];
    const startedEventId = privateState.world.characters.find((character) =>
      character.character_id === actorId)?.current_action?.started_event_id;
    if (originalAction === undefined || startedEventId === undefined) {
      throw new Error("Expected an in-flight pre-evidence action.");
    }
    const versions = JSON.parse(saveRow.versions_json) as Parameters<
      typeof app.gameDatabase.loadSave
    >[3];
    const initialStarts = saveRow.initial_starts_json === null
      ? undefined
      : JSON.parse(saveRow.initial_starts_json) as NonNullable<Parameters<
          typeof app.gameDatabase.loadSave
        >[4]>;
    const variants = [
      { field: "originalDestination", issue: "PATH_EVIDENCE_MISSING" },
      { field: "reservedTile", issue: "PATH_EVIDENCE_MISSING" },
      { field: "reservationStartedTick", issue: "PATH_EVIDENCE_MISSING" },
      { field: "occupiedTilesAtCommit", issue: "PATH_EVIDENCE_MISSING" },
      { field: "rerouteAttempted", issue: "PATH_EVIDENCE_MISSING" },
      { field: "destinationWaitTicks", issue: "PATH_EVIDENCE_MISSING" },
      { field: "lastExclusivePosition", issue: "PATH_EVIDENCE_MISSING" },
      { field: "targetLocationId", issue: "PATH_EVIDENCE_MISSING" },
      { field: "itemOwnerAtStart", issue: "OWNER_EVIDENCE_MISSING" },
    ] as const;

    for (const variant of variants) {
      const olderState = structuredClone(privateState);
      const olderAction = olderState.runtime.inFlight[actorId];
      if (olderAction === undefined) throw new Error("Missing older private action.");
      const actionRecord = olderAction as unknown as Record<string, unknown>;
      expect(Object.prototype.hasOwnProperty.call(actionRecord, variant.field)).toBe(true);
      delete actionRecord[variant.field];
      app.gameDatabase.raw.prepare(`
        UPDATE saves SET engine_state_json = ?, resume_evidence_json = NULL
        WHERE save_id = ?
      `).run(JSON.stringify(olderState), saved.body.save_id);

      app.gameDatabase.loadSave(
        runId,
        olderState,
        exported.body,
        versions,
        initialStarts,
      );
      const savesBeforeRefusal = saveCount(app);
      const refusedSave = await client.post<ErrorResponse>(
        "/v1/runs/" + runId + "/saves",
        { label: "missing " + variant.field },
        epoch,
      );
      expectError(refusedSave, "SCHEMA_INVALID", 422);
      expect(refusedSave.body.error.retryable).toBe(false);
      expect(refusedSave.body.error.retry_hint).toEqual({ kind: "stop", attempts_left: 0 });
      expect(refusedSave.body.error.restore_issues).toContainEqual(expect.objectContaining({
        code: variant.issue,
        actor_id: actorId,
        event_id: startedEventId,
      }));
      expect(saveCount(app)).toBe(savesBeforeRefusal);

      const liveAdvance = await client.post<{
        schema_version: string;
        state_version: number;
        sim_tick: number;
        state_hash: string;
        events: CommittedEvent[];
      }>(
        "/v1/runs/" + runId + "/advance",
        { schema_version: "cog.v1", max_ticks: 2 },
        epoch,
      );
      expect(liveAdvance.response.status).toBe(200);
      const liveState = storedState(app, runId);

      const loaded = await client.post<{ state_hash: string }>(
        "/v1/saves/" + saved.body.save_id + "/load",
        {},
        epoch,
      );
      expect(loaded.response.status).toBe(200);
      expect(loaded.body.state_hash).toBe(exported.body.state.state_hash);
      const restoredBoundary = storedState(app, runId);
      const restoredAction = restoredBoundary.runtime.inFlight[actorId];
      if (restoredAction === undefined) throw new Error("Missing restored private action.");
      expect(Object.prototype.hasOwnProperty.call(restoredAction, variant.field)).toBe(false);

      const restoredAdvance = await client.post<typeof liveAdvance.body>(
        "/v1/runs/" + runId + "/advance",
        { schema_version: "cog.v1", max_ticks: 2 },
        epoch,
      );
      expect(restoredAdvance.response.status).toBe(200);
      expect(restoredAdvance.body).toEqual(liveAdvance.body);
      const restoredState = storedState(app, runId);
      expect(restoredState.world).toEqual(liveState.world);
      expect(restoredState.events).toEqual(liveState.events);
      expect(restoredState.pendingDecisions).toEqual(liveState.pendingDecisions);
      expect(restoredState.runtime.inFlight).toEqual(liveState.runtime.inFlight);
      expect(restoredState.runtime.items).toEqual(liveState.runtime.items);
      expect(restoredState.runtime.factTexts).toEqual(liveState.runtime.factTexts);
    }
  });

  it("keeps leased and queued addressed turns in source order across same-run load", async () => {
    const { app, client } = await startServer();
    const { runId, epoch } = await createRun(client, "wld_m6_same_run_addressed_queue");
    const actorId = "chr_wenwen";
    const initialTick = storedState(app, runId).world.sim_tick;
    const first = queueDramatic(app, runId, actorId, "addressed", initialTick - 1);
    const leased = await decision(client, runId, epoch, actorId);
    expect(leased.trigger.source_event_id).toBe(first.source_event_id);
    const second = queueDramatic(app, runId, actorId, "addressed", initialTick);
    expect(storedState(app, runId).pendingDecisions).toContainEqual(second);

    const saved = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "two addressed turns" },
      epoch,
    );
    expect(saved.response.status).toBe(201);
    const loaded = await client.post(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      epoch,
    );
    expect(loaded.response.status).toBe(200);

    const restoredSources = storedState(app, runId).pendingDecisions
      .filter((pending) => pending.actor_id === actorId && pending.reason === "addressed")
      .map((pending) => pending.source_event_id);
    expect(restoredSources).toEqual([first.source_event_id, second.source_event_id]);
    expect(app.gameDatabase.openDecisions(runId)).toHaveLength(0);

    const restoredFirst = await decision(client, runId, epoch, actorId);
    expect(restoredFirst.trigger.source_event_id).toBe(first.source_event_id);
    const firstResolved = await submit(
      client,
      runId,
      epoch,
      restoredFirst,
      proposal(restoredFirst, "prp_firstaddress01", waitOutput(1)),
    );
    expect(firstResolved.response.status).toBe(200);
    const restoredSecond = await decision(client, runId, epoch, actorId);
    expect(restoredSecond.trigger.source_event_id).toBe(second.source_event_id);
  });

  it("keeps a character-held unowned item ownerless across same-run load", async () => {
    const { app, client } = await startServer();
    const { runId, epoch } = await createRun(client);
    const base = storedState(app, runId);
    const umbrella = base.runtime.items["itm_umbrella"];
    if (umbrella === undefined) throw new Error("Expected the built-in umbrella runtime.");
    expect(base.world.items.find((item) => item.item_id === "itm_umbrella")?.holder)
      .toEqual({ kind: "character", id: "chr_azhe" });
    const unowned = {
      ...base,
      runtime: {
        ...base.runtime,
        items: {
          ...base.runtime.items,
          itm_umbrella: { ...umbrella, ownerId: null },
        },
      },
    };
    app.gameDatabase.commitState(
      runId,
      unowned,
      base.events.length,
      base.memories.length,
    );
    const saved = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "unowned held umbrella" },
      epoch,
    );
    expect(saved.response.status).toBe(201);
    const loaded = await client.post(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      epoch,
    );
    expect(loaded.response.status).toBe(200);

    const restored = storedState(app, runId);
    expect(restored.world.items.find((item) => item.item_id === "itm_umbrella")?.holder)
      .toEqual({ kind: "character", id: "chr_azhe" });
    expect(restored.runtime.items["itm_umbrella"]?.ownerId).toBeNull();
  });

  it("restores a non-owner pudding consume and its exact HTTP continuation", async () => {
    const { app, client } = await startServer();
    const { runId, epoch } = await createRun(client);
    const base = storedState(app, runId);
    const heldByXiaoqing = withStateHash({
      ...base,
      world: {
        ...base.world,
        characters: base.world.characters.map((character) =>
          character.character_id === "chr_xiaoqing"
            ? {
                ...character,
                inventory: [...new Set([...character.inventory, "itm_pudding"])] as typeof character.inventory,
              }
            : character) as WorldState["characters"],
        items: base.world.items.map((item) => item.item_id === "itm_pudding"
          ? { ...item, holder: { kind: "character" as const, id: "chr_xiaoqing" } }
          : item),
      },
    });
    app.gameDatabase.commitState(
      runId,
      heldByXiaoqing,
      base.events.length,
      base.memories.length,
    );

    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const started = await submit(
      client,
      runId,
      epoch,
      context,
      proposal(context, "prp_consumeevid01", {
        ...waitOutput(0),
        action_type: "use_item",
        item_id: "itm_pudding",
        item_mode: "consume",
      }),
    );
    expect(started.response.status).toBe(200);
    const boundary = storedState(app, runId);
    expect(boundary.runtime.items["itm_pudding"]?.ownerId).toBe("chr_wenwen");
    expect(boundary.runtime.inFlight["chr_xiaoqing"]?.itemOwnerAtStart).toBe("chr_wenwen");

    const saved = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "mid consume evidence" },
      epoch,
    );
    expect(saved.response.status).toBe(201);
    const liveAdvance = await client.post<{ events: CommittedEvent[]; state_hash: string }>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expect(liveAdvance.response.status).toBe(200);
    const liveState = storedState(app, runId);

    const loaded = await client.post(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      epoch,
    );
    expect(loaded.response.status).toBe(200);
    const restoredBoundary = storedState(app, runId);
    expect(restoredBoundary.runtime.items["itm_pudding"]?.ownerId).toBe("chr_wenwen");
    expect(restoredBoundary.runtime.inFlight["chr_xiaoqing"]?.itemOwnerAtStart).toBe("chr_wenwen");

    const restoredAdvance = await client.post<{ events: CommittedEvent[]; state_hash: string }>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expect(restoredAdvance.response.status).toBe(200);
    expect(restoredAdvance.body.events).toEqual(liveAdvance.body.events);
    expect(restoredAdvance.body.state_hash).toBe(liveAdvance.body.state_hash);
    const restoredState = storedState(app, runId);
    expect(restoredState.world).toEqual(liveState.world);
    expect(restoredState.pendingDecisions).toEqual(liveState.pendingDecisions);
    expect(restoredState.runtime.items).toEqual(liveState.runtime.items);
    expect(restoredState.runtime.factTexts).toEqual(liveState.runtime.factTexts);
  });

  it("expires an actual legacy idle lease without requeueing or holding advance", async () => {
    const { app, client } = await startServer({ decisionGraceTicks: 20 });
    const { runId, epoch } = await createRun(client, "wld_m6_legacy_idle_lease");
    const leased = await decision(client, runId, epoch, "chr_xiaoqing");
    const stored = app.gameDatabase.getDecision(runId, leased.decision_id);
    if (stored === undefined) throw new Error("Expected a stored decision.");
    const legacyContext = {
      ...stored.context,
      trigger: { reason: "idle" as const, source_event_id: null },
    };
    app.gameDatabase.raw.prepare(`
      UPDATE decisions SET reason = 'idle', source_event_id = NULL, context_json = ?
      WHERE decision_id = ?
    `).run(JSON.stringify(legacyContext), leased.decision_id);
    const before = storedState(app, runId);
    const record = before.runtime.decisions[leased.decision_id];
    if (record === undefined) throw new Error("Expected a runtime decision.");
    const legacyState = withStateHash({
      ...before,
      runtime: {
        ...before.runtime,
        decisions: {
          ...before.runtime.decisions,
          [leased.decision_id]: {
            ...record,
            trigger: {
              actor_id: "chr_xiaoqing",
              reason: "idle",
              source_event_id: null,
              not_before_tick: before.world.sim_tick,
            },
          },
        },
      },
    });
    app.gameDatabase.commitState(runId, legacyState, before.events.length, before.memories.length);

    const advanced = await client.post<{ sim_tick: number }>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expect(advanced.response.status).toBe(200);
    expect(advanced.body.sim_tick).toBe(before.world.sim_tick + 1);
    expect(app.gameDatabase.getDecision(runId, leased.decision_id)).toMatchObject({
      status: "expired",
      outcome: "expired",
    });
    expect(app.gameDatabase.openDecisions(runId)).toHaveLength(0);
    expect(storedState(app, runId).pendingDecisions.some((pending) => pending.reason === "idle")).toBe(false);
    expect(storedState(app, runId).runtime.decisions).not.toHaveProperty(leased.decision_id);

    const submissionRun = await createRun(client, "wld_m6_legacy_idle_submission");
    const submissionLease = await decision(
      client,
      submissionRun.runId,
      submissionRun.epoch,
      "chr_xiaoqing",
    );
    const submissionStored = app.gameDatabase.getDecision(
      submissionRun.runId,
      submissionLease.decision_id,
    );
    if (submissionStored === undefined) throw new Error("Expected a stored legacy submission lease.");
    app.gameDatabase.raw.prepare(`
      UPDATE decisions SET reason = 'idle', source_event_id = NULL, context_json = ?
      WHERE decision_id = ?
    `).run(JSON.stringify({
      ...submissionStored.context,
      trigger: { reason: "idle", source_event_id: null },
    }), submissionLease.decision_id);
    const submissionState = storedState(app, submissionRun.runId);
    const submissionRecord = submissionState.runtime.decisions[submissionLease.decision_id];
    if (submissionRecord === undefined) throw new Error("Expected a runtime legacy submission lease.");
    const submissionLegacy = withStateHash({
      ...submissionState,
      runtime: {
        ...submissionState.runtime,
        decisions: {
          ...submissionState.runtime.decisions,
          [submissionLease.decision_id]: {
            ...submissionRecord,
            trigger: {
              actor_id: "chr_xiaoqing",
              reason: "idle",
              source_event_id: null,
              not_before_tick: submissionState.world.sim_tick,
            },
          },
        },
      },
    });
    app.gameDatabase.commitState(
      submissionRun.runId,
      submissionLegacy,
      submissionState.events.length,
      submissionState.memories.length,
    );
    const rejectedSubmission = await submit(
      client,
      submissionRun.runId,
      submissionRun.epoch,
      submissionLease,
      proposal(submissionLease, "prp_legacyidle01"),
    );
    expectError(
      rejectedSubmission as unknown as JsonResponse<ErrorResponse>,
      "DECISION_EXPIRED",
      410,
    );
    expect(app.gameDatabase.getDecision(submissionRun.runId, submissionLease.decision_id))
      .toMatchObject({ status: "expired", outcome: "expired" });
    expect(storedState(app, submissionRun.runId).pendingDecisions.some((pending) =>
      pending.reason === "idle")).toBe(false);
  });

  it("rebuilds the exact portable dramatic queue without treating movement telemetry as work", async () => {
    const { app, client } = await startServer();
    const quietBody = createBody("wld_m6_quiet_portable");
    const quietConfig = quietBody["world_config"] as WorldConfig;
    quietBody["world_config"] = { ...quietConfig, event_deck: [] };
    const quietCreated = await client.post<{ run_id: string }>("/v1/runs", quietBody);
    const quietClaim = await client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + quietCreated.body.run_id + "/claim",
      {},
    );
    const quietAdvance = await client.post(
      "/v1/runs/" + quietCreated.body.run_id + "/advance",
      { schema_version: "cog.v1", max_ticks: 20 },
      quietClaim.body.run_lock_epoch,
    );
    expect(quietAdvance.response.status).toBe(200);
    const quietState = storedState(app, quietCreated.body.run_id);
    expect(quietState.events.some((event) => event.payload["kind"] === "movement_timing")).toBe(true);
    expect(quietState.pendingDecisions).toEqual([]);
    const quietSave = await client.post<{ save_id: string }>(
      "/v1/runs/" + quietCreated.body.run_id + "/saves",
      { label: "quiet portable" },
      quietClaim.body.run_lock_epoch,
    );
    const quietExport = await client.json<SaveSnapshot>("/v1/saves/" + quietSave.body.save_id + "/export");
    expect(quietExport.body.versions.ruleset_version).toBe("rs_m6.3");
    const quietTarget = await startServer();
    const quietImport = await quietTarget.client.post<{ run_id: string }>("/v1/saves/import", quietExport.body);
    expect(quietImport.response.status).toBe(201);
    expect(storedState(quietTarget.app, quietImport.body.run_id).pendingDecisions).toEqual([]);
    expect(runCount(quietTarget.app)).toBe(1);
    expect(saveCount(quietTarget.app)).toBe(1);

    const packageBody = createBody("wld_m6_partial_witness_portable");
    packageBody["seed"] = "5f2c9a7e13b40d68";
    const packageCreated = await client.post<{ run_id: string }>("/v1/runs", packageBody);
    expect(packageCreated.response.status).toBe(201);
    const packageClaim = await client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + packageCreated.body.run_id + "/claim",
      {},
    );
    const packageRun = {
      runId: packageCreated.body.run_id,
      epoch: packageClaim.body.run_lock_epoch,
    };
    let packageAdvance: JsonResponse<{ pending_decisions: PendingDecision[] }> | undefined;
    for (let batch = 0; batch < 3; batch += 1) {
      const advanced = await client.post<{ pending_decisions: PendingDecision[] }>(
        "/v1/runs/" + packageRun.runId + "/advance",
        { schema_version: "cog.v1", max_ticks: 240 },
        packageRun.epoch,
      );
      expect(advanced.response.status).toBe(200);
      if (advanced.body.pending_decisions.length > 0) {
        packageAdvance = advanced;
        break;
      }
    }
    const originalReady = packageAdvance?.body.pending_decisions[0];
    if (originalReady === undefined || originalReady.source_event_id === null) {
      throw new Error("Expected a witnessed package cause.");
    }
    const packageState = storedState(app, packageRun.runId);
    const packageEvent = packageState.events.find((event) =>
      event.event_id === originalReady.source_event_id);
    const secondWitnessId = packageState.world.characters
      .map((character) => character.character_id)
      .filter((actorId) => actorId > originalReady.actor_id)
      .sort()[0];
    if (packageEvent === undefined || secondWitnessId === undefined) {
      throw new Error("Expected a later co-witness for the package fixture.");
    }
    const witnesses = [originalReady.actor_id, secondWitnessId].sort();
    const updatedEvents = packageState.events.map((event) => event.event_id === packageEvent.event_id
      ? { ...event, perceived_by: witnesses }
      : event) as EngineState["events"];
    let updatedChain = EMPTY_EVENT_CHAIN_HASH;
    for (const event of updatedEvents) {
      updatedChain = nextEventChainHash(updatedChain, event as unknown as CanonicalJsonValue);
    }
    const witnessPending = witnesses.map((actorId, index): PendingDecision => ({
      actor_id: actorId,
      reason: "perceived_event",
      source_event_id: packageEvent.event_id,
      not_before_tick: packageEvent.tick + index,
    }));
    const packageFixture = {
      ...packageState,
      events: updatedEvents,
      eventChainHead: updatedChain,
      pendingDecisions: [
        ...packageState.pendingDecisions.filter((pending) =>
          pending.source_event_id !== packageEvent.event_id),
        ...witnessPending,
      ],
    };
    app.gameDatabase.commitState(
      packageRun.runId,
      packageFixture,
      packageState.events.length,
      packageState.memories.length,
    );
    const firstReady = witnessPending[0];
    if (firstReady === undefined) throw new Error("Expected the first co-witness.");
    const firstWitness = await client.post<DecisionContext>(
      "/v1/runs/" + packageRun.runId + "/decisions",
      { schema_version: "cog.v1", actor_id: firstReady.actor_id, kind: "character_action" },
      packageRun.epoch,
    );
    expect(firstWitness.response.status).toBe(201);
    expect((await submit(
      client,
      packageRun.runId,
      packageRun.epoch,
      firstWitness.body,
      proposal(firstWitness.body, "prp_partialwit001", waitOutput(1)),
    )).response.status).toBe(200);
    const queueBefore = storedState(app, packageRun.runId).pendingDecisions;
    expect(queueBefore.some((pending) =>
      pending.reason === "perceived_event" &&
      pending.source_event_id === firstReady.source_event_id &&
      pending.actor_id !== firstReady.actor_id)).toBe(true);
    const packageSave = await client.post<{ save_id: string }>(
      "/v1/runs/" + packageRun.runId + "/saves",
      { label: "partial witness" },
      packageRun.epoch,
    );
    const packageExport = await client.json<SaveSnapshot>("/v1/saves/" + packageSave.body.save_id + "/export");
    const packageLoad = await client.post(
      "/v1/saves/" + packageSave.body.save_id + "/load",
      {},
      packageRun.epoch,
    );
    expect(packageLoad.response.status).toBe(200);
    expect(storedState(app, packageRun.runId).pendingDecisions).toEqual(queueBefore);
    const packageTarget = await startServer();
    const packageImport = await packageTarget.client.post<ErrorResponse>(
      "/v1/saves/import",
      packageExport.body,
    );
    expectError(packageImport, "SCHEMA_INVALID", 422);
    expect(packageImport.body.error.restore_issues).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: "PATH_EVIDENCE_MISSING",
        actor_id: expect.any(String),
        event_id: expect.any(String),
      }),
    ]));
    expect(runCount(packageTarget.app)).toBe(0);
    expect(saveCount(packageTarget.app)).toBe(0);

    const planRun = await createRun(client, "wld_m6_plan_complete_portable");
    const planContext = await decision(client, planRun.runId, planRun.epoch, "chr_xiaoqing");
    const planStarted = await submit(
      client,
      planRun.runId,
      planRun.epoch,
      planContext,
      proposal(planContext, "prp_planportable1", { ...waitOutput(1), intent: "完成這個短期安排" }),
    );
    expect(planStarted.response.status).toBe(200);
    const planAdvance = await client.post(
      "/v1/runs/" + planRun.runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      planRun.epoch,
    );
    expect(planAdvance.response.status).toBe(200);
    const planQueue = storedState(app, planRun.runId).pendingDecisions;
    expect(planQueue).toEqual([expect.objectContaining({
      actor_id: "chr_xiaoqing",
      reason: "plan_complete",
    })]);
    const planSave = await client.post<{ save_id: string }>(
      "/v1/runs/" + planRun.runId + "/saves",
      { label: "plan complete portable" },
      planRun.epoch,
    );
    const planExport = await client.json<SaveSnapshot>("/v1/saves/" + planSave.body.save_id + "/export");
    const planTarget = await startServer();
    const planImport = await planTarget.client.post<ErrorResponse>("/v1/saves/import", planExport.body);
    expectError(planImport, "SCHEMA_INVALID", 422);
    expect(planImport.body.error.restore_issues).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: "PATH_EVIDENCE_MISSING",
        actor_id: expect.any(String),
        event_id: expect.any(String),
      }),
    ]));
    expect(runCount(planTarget.app)).toBe(0);
    expect(saveCount(planTarget.app)).toBe(0);
  });

  it("preserves a later addressed source when a leased earlier source commits before portable import", async () => {
    const { app, client } = await startServer();
    const { runId, epoch } = await createRun(client, "wld_three_person_portable_queue");
    const actorId = "chr_azhe";
    const first = queueDramatic(
      app,
      runId,
      actorId,
      "addressed",
      undefined,
      "chr_xiaoqing",
    );
    const leased = await decision(client, runId, epoch, actorId);
    expect(leased.trigger).toEqual({
      reason: "addressed",
      source_event_id: first.source_event_id,
    });
    const second = queueDramatic(
      app,
      runId,
      actorId,
      "addressed",
      undefined,
      "chr_wenwen",
    );
    const committed = await submit(
      client,
      runId,
      epoch,
      leased,
      proposal(leased, "prp_threeperson01", waitOutput(1)),
    );
    expect(committed.response.status).toBe(200);
    const livePending = storedState(app, runId).pendingDecisions.filter((pending) =>
      pending.actor_id === actorId && pending.reason === "addressed");
    expect(livePending).toEqual([second]);

    const saved = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "three-person addressed interleaving" },
      epoch,
    );
    expect(saved.response.status).toBe(201);
    const exported = await client.json<SaveSnapshot>("/v1/saves/" + saved.body.save_id + "/export");

    const loaded = await client.post(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      epoch,
    );
    expect(loaded.response.status).toBe(200);
    expect(storedState(app, runId).pendingDecisions.filter((pending) =>
      pending.actor_id === actorId && pending.reason === "addressed")).toEqual([second]);

    const cold = await startServer();
    const imported = await cold.client.post<ErrorResponse>("/v1/saves/import", exported.body);
    expectError(imported, "SCHEMA_INVALID", 422);
    expect(imported.body.error.restore_issues).toContainEqual(expect.objectContaining({
      code: "PLAN_EVIDENCE_MISSING",
      actor_id: actorId,
      event_id: second.source_event_id,
    }));
    expect(runCount(cold.app)).toBe(0);
    expect(saveCount(cold.app)).toBe(0);

    const liveNext = await client.post<DecisionContext>(
      "/v1/runs/" + runId + "/decisions",
      { schema_version: "cog.v1", actor_id: actorId, kind: "character_action" },
      epoch,
    );
    expect(liveNext.response.status).toBe(201);
    expect(liveNext.body.trigger).toEqual({
      reason: "addressed",
      source_event_id: second.source_event_id,
    });
  });

  it("rejects both indistinguishable 87c5eda tick-1081 bare files before writing", async () => {
    const source = await startServer();
    const { client } = source;
    const { runId, epoch } = await importCoreWriterCreatePoint(client);
    const leased = await client.post<DecisionContext>(
      "/v1/runs/" + runId + "/decisions",
      { schema_version: "cog.v1", actor_id: "chr_wenwen", kind: "character_action" },
      epoch,
    );
    expect(leased.response.status).toBe(201);
    expect(leased.body.sim_tick).toBe(1080);
    const advanced = await client.post<AdvanceResponse>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expect(advanced.response.status).toBe(200);
    expect(advanced.body.sim_tick).toBe(1081);
    const saved = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "87c5eda reviewer lease vector" },
      epoch,
    );
    expect(saved.response.status).toBe(201);
    const exported = await client.json<SaveSnapshot>(
      "/v1/saves/" + saved.body.save_id + "/export",
    );
    expect(exported.response.status).toBe(200);

    // The real writer's leased and unleased files were byte-identical apart
    // from this opaque id. Keep both reviewer vectors observable here.
    const alternateId = exported.body.save_id.endsWith("0")
      ? exported.body.save_id.slice(0, -1) + "1"
      : exported.body.save_id.slice(0, -1) + "0";
    const withoutVisibleLease = { ...structuredClone(exported.body), save_id: alternateId };
    const normalizeSaveId = (snapshot: SaveSnapshot): string => JSON.stringify({
      ...structuredClone(snapshot),
      save_id: "sav_review_vector",
    });
    expect(normalizeSaveId(exported.body)).toBe(normalizeSaveId(withoutVisibleLease));

    for (const candidate of [exported.body, withoutVisibleLease]) {
      const target = await startServer();
      const beforeRuns = runCount(target.app);
      const beforeSaves = saveCount(target.app);
      const imported = await target.client.post<ErrorResponse>("/v1/saves/import", candidate);
      expectError(imported, "SCHEMA_INVALID", 422);
      expect(imported.body.error.restore_issues).toContainEqual(expect.objectContaining({
        code: "PLAN_EVIDENCE_MISSING",
        actor_id: "chr_wenwen",
      }));
      expect(runCount(target.app)).toBe(beforeRuns);
      expect(saveCount(target.app)).toBe(beforeSaves);
    }
  });

  it("matches captured bec591a output for an expired 87c5eda save before and after later advance", async () => {
    const source = await startServer();
    const { app, client } = source;
    const { runId, epoch } = await importCoreWriterCreatePoint(client);
    const leased = await client.post<DecisionContext>(
      "/v1/runs/" + runId + "/decisions",
      { schema_version: "cog.v1", actor_id: "chr_azhe", kind: "character_action" },
      epoch,
    );
    expect(leased.response.status).toBe(201);
    expect(leased.body.trigger).toEqual({ reason: "idle", source_event_id: null });

    const firstTick = await client.post<AdvanceResponse>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expect(firstTick.response.status).toBe(200);
    expect(firstTick.body.sim_tick).toBe(1081);

    // 87c5eda expired the lease row without requeueing it. Its next tick then
    // issued Azhe a fresh idle slot at 1082, after the two 1081 slots.
    const leasedState = storedState(app, runId);
    app.gameDatabase.commitState(
      runId,
      {
        ...leasedState,
        runtime: { ...leasedState.runtime, decisions: {} },
      },
      leasedState.events.length,
      leasedState.memories.length,
    );
    app.gameDatabase.raw.prepare(
      "UPDATE decisions SET status = 'expired', outcome = 'expired', outcome_json = 'null' " +
      "WHERE decision_id = ?",
    ).run(leased.body.decision_id);
    const secondTick = await client.post<AdvanceResponse>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expect(secondTick.response.status).toBe(200);
    expect(secondTick.body.pending_decisions).toEqual([
      { actor_id: "chr_wenwen", reason: "idle", source_event_id: null, not_before_tick: 1081 },
      { actor_id: "chr_xiaoqing", reason: "idle", source_event_id: null, not_before_tick: 1081 },
      { actor_id: "chr_azhe", reason: "idle", source_event_id: null, not_before_tick: 1082 },
    ]);

    // This boundary predates transaction-tape evidence; keep it local-only.
    app.gameDatabase.raw.prepare(
      "UPDATE runs SET writer_evidence_json = NULL, writer_started = 1 WHERE run_id = ?",
    ).run(runId);
    const saved = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "87c5eda expired idle lease" },
      epoch,
    );
    expect(saved.response.status).toBe(201);
    app.gameDatabase.raw.prepare(
      "UPDATE saves SET engine_state_json = NULL, resume_evidence_json = NULL, " +
      "writer_evidence_json = NULL WHERE save_id = ?",
    ).run(saved.body.save_id);
    const privateBytesBefore = app.gameDatabase.raw.prepare(
      "SELECT snapshot_json, engine_state_json, resume_evidence_json, versions_json, " +
      "initial_starts_json, writer_evidence_json, timeline_id FROM saves WHERE save_id = ?",
    ).get(saved.body.save_id);
    const selectedSnapshot = await client.json<SaveSnapshot>(
      "/v1/saves/" + saved.body.save_id + "/export",
    );
    expect(selectedSnapshot.response.status).toBe(200);

    const expiredBaseline = await capturedCoreLoadScenario("expired_lease_at_1082");
    const loaded = await client.post<{
      state_version: number;
      sim_tick: number;
      state_hash: string;
      event_count: number;
    }>(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      epoch,
    );
    expectCapturedCoreLoad(loaded, storedState(app, runId), selectedSnapshot.body, expiredBaseline);
    expect(app.gameDatabase.raw.prepare(
      "SELECT snapshot_json, engine_state_json, resume_evidence_json, versions_json, " +
      "initial_starts_json, writer_evidence_json, timeline_id FROM saves WHERE save_id = ?",
    ).get(saved.body.save_id)).toEqual(privateBytesBefore);

    for (const actorId of ["chr_azhe", "chr_wenwen", "chr_xiaoqing"]) {
      const decision = await client.post<DecisionContext>(
        "/v1/runs/" + runId + "/decisions",
        { schema_version: "cog.v1", actor_id: actorId, kind: "character_action" },
        epoch,
      );
      expect(decision.response.status).toBe(201);
    }
    const advancedPastSave = await client.post<AdvanceResponse>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expect(advancedPastSave.response.status).toBe(200);
    expect(advancedPastSave.body.sim_tick).toBe(1083);
    const rewindBaseline = await capturedCoreLoadScenario("rewind_to_1082_after_advance_to_1083");
    const rewound = await client.post<{
      state_version: number;
      sim_tick: number;
      state_hash: string;
      event_count: number;
    }>(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      epoch,
    );
    expectCapturedCoreLoad(rewound, storedState(app, runId), selectedSnapshot.body, rewindBaseline);

    const bare = selectedSnapshot;
    const cold = await startServer();
    const beforeRuns = runCount(cold.app);
    const beforeSaves = saveCount(cold.app);
    const imported = await cold.client.post<ErrorResponse>("/v1/saves/import", bare.body);
    expectError(imported, "SCHEMA_INVALID", 422);
    expect(imported.body.error.restore_issues).toContainEqual(expect.objectContaining({
      code: "PLAN_EVIDENCE_MISSING",
      actor_id: "chr_azhe",
    }));
    expect(runCount(cold.app)).toBe(beforeRuns);
    expect(saveCount(cold.app)).toBe(beforeSaves);
  });

  it("matches captured bec591a output for an open 87c5eda lease", async () => {
    const source = await startServer();
    const { app, client } = source;
    const { runId, epoch } = await importCoreWriterCreatePoint(client);
    const leased = await client.post<DecisionContext>(
      "/v1/runs/" + runId + "/decisions",
      { schema_version: "cog.v1", actor_id: "chr_azhe", kind: "character_action" },
      epoch,
    );
    expect(leased.response.status).toBe(201);
    const advanced = await client.post<AdvanceResponse>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expect(advanced.response.status).toBe(200);
    expect(advanced.body.sim_tick).toBe(1081);
    app.gameDatabase.raw.prepare(
      "UPDATE runs SET writer_evidence_json = NULL, writer_started = 1 WHERE run_id = ?",
    ).run(runId);
    const saved = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "87c5eda open idle lease" },
      epoch,
    );
    expect(saved.response.status).toBe(201);
    app.gameDatabase.raw.prepare(
      "UPDATE saves SET engine_state_json = NULL, resume_evidence_json = NULL, " +
      "writer_evidence_json = NULL WHERE save_id = ?",
    ).run(saved.body.save_id);
    const selectedSnapshot = await client.json<SaveSnapshot>(
      "/v1/saves/" + saved.body.save_id + "/export",
    );
    expect(selectedSnapshot.response.status).toBe(200);

    const openBaseline = await capturedCoreLoadScenario("open_lease_at_1081");
    const loaded = await client.post<{
      state_version: number;
      sim_tick: number;
      state_hash: string;
      event_count: number;
    }>(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      epoch,
    );
    expectCapturedCoreLoad(loaded, storedState(app, runId), selectedSnapshot.body, openBaseline);
    const continued = await client.post<AdvanceResponse>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expect(continued.response.status).toBe(200);
    expect(continued.body.pending_decisions).toEqual(openBaseline.pending_decisions);

    const portable = await client.json<ImportBody>(
      "/v1/saves/" + saved.body.save_id + "/export?format=portable",
    );
    expect(portable.response.status).toBe(200);
    expect("resume_start" in portable.body).toBe(false);
    const cold = await startServer();
    const beforeRuns = runCount(cold.app);
    const beforeSaves = saveCount(cold.app);
    const imported = await cold.client.post<ErrorResponse>("/v1/saves/import", portable.body);
    expectError(imported, "SCHEMA_INVALID", 422);
    expect(imported.body.error.restore_issues).toContainEqual(expect.objectContaining({
      code: "PLAN_EVIDENCE_MISSING",
      actor_id: "chr_azhe",
    }));
    expect(runCount(cold.app)).toBe(beforeRuns);
    expect(saveCount(cold.app)).toBe(beforeSaves);
  });

  it.each([
    ["bare snapshot", "bare"],
    ["restore-with-evidence", "restore"],
    ["versioned 1.1", "versioned_1_1"],
    ["resume_start", "resume_start"],
  ] as const)("refuses an untaped core prefix through the %s import entry before writes", async (
    _label,
    entryPoint,
  ) => {
    const target = await startServer();
    const body = await untapedCoreImportBody(entryPoint, target.client);
    const envelope = body as unknown as {
      readonly snapshot?: SaveSnapshot;
      readonly prefix_snapshot?: SaveSnapshot;
    };
    const prefix = envelope.prefix_snapshot ?? envelope.snapshot ?? body as SaveSnapshot;
    const locatableActors = prefix.state.characters
      .filter((character) => character.status === "active")
      .map((character) => character.character_id);
    const beforeRuns = runCount(target.app);
    const beforeSaves = saveCount(target.app);

    const imported = await target.client.post<ErrorResponse>("/v1/saves/import", body);

    expectError(imported, "SCHEMA_INVALID", 422);
    expect(imported.body.error.restore_issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: expect.stringMatching(/_EVIDENCE_MISSING$/u) }),
    ]));
    for (const actorId of locatableActors) {
      expect(imported.body.error.restore_issues).toContainEqual(expect.objectContaining({
        code: "PLAN_EVIDENCE_MISSING",
        actor_id: actorId,
      }));
    }
    expect(runCount(target.app)).toBe(beforeRuns);
    expect(saveCount(target.app)).toBe(beforeSaves);
  });

  it("does not propagate an old 07 resume marker when an untaped core prefix continues", async () => {
    const source = await startServer();
    const { app, client } = source;
    const { runId, epoch } = await importCoreWriterCreatePoint(client);
    const oldEnvelope = await jsonFixture<ResumedLegacyEnvelope>(
      "docs/contracts/examples/20-resumed-legacy.json",
    );
    const oldEvidence = {
      kind: "resumed",
      prefixSnapshot: oldEnvelope.prefix_snapshot,
      resumeStart: {
        ...oldEnvelope.resume_start,
        prefix_ruleset_version: "rs_core.1",
      },
      replaySegments: oldEnvelope.replay_segments,
    };
    app.gameDatabase.raw.prepare(
      "UPDATE runs SET writer_evidence_json = ?, writer_started = 1 WHERE run_id = ?",
    ).run(JSON.stringify(oldEvidence), runId);

    const advanced = await client.post<AdvanceResponse>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expect(advanced.response.status).toBe(200);
    const saved = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "continued untaped core prefix" },
      epoch,
    );
    expect(saved.response.status).toBe(201);
    const saveRow = app.gameDatabase.raw.prepare(
      "SELECT writer_evidence_json FROM saves WHERE save_id = ?",
    ).get(saved.body.save_id) as { writer_evidence_json: string | null };
    expect(saveRow.writer_evidence_json).toBeNull();

    const portable = await client.json<ImportBody>(
      "/v1/saves/" + saved.body.save_id + "/export?format=portable",
    );
    expect(portable.response.status).toBe(200);
    expect("resume_start" in portable.body).toBe(false);
  });

  it("refuses an ambiguous rs_core.1 idle-only history instead of inventing pending slots", async () => {
    const { app, client } = await startServer();
    const { runId, epoch } = await createRun(client, "wld_legacy_idle_without_starter");
    const base = storedState(app, runId);
    expect(base.events).toEqual([]);
    const speakerId = "chr_xiaoqing";
    const targetId = "chr_azhe";
    const speaker = base.world.characters.find((character) =>
      character.character_id === speakerId);
    if (speaker === undefined) throw new Error("Missing legacy idle speaker.");
    const started: CommittedEvent = {
      event_id: "evt_000001",
      run_id: runId,
      seq: 1,
      state_version: base.world.state_version + 1,
      tick: base.world.sim_tick,
      type: "action_started",
      actor_id: speakerId,
      payload: {
        action_type: "talk_to",
        target_id: targetId,
        end_tick: base.world.sim_tick + 1,
        path: [speaker.position],
        reserved_object_ids: [],
      },
      source: "model",
      decision_id: "dec_legacyidle01",
      proposal_id: "prp_legacyidle01",
      cause_event_ids: [],
      perceived_by: [speakerId, targetId],
      log_text: "小晴從舊版 idle 決策開始說話。",
    };
    const utterance: CommittedEvent = {
      event_id: "evt_000002",
      run_id: runId,
      seq: 2,
      state_version: base.world.state_version + 1,
      tick: base.world.sim_tick,
      type: "utterance",
      actor_id: speakerId,
      payload: {
        conversation_id: "cnv_legacyidle01",
        addressee_ids: [targetId],
        text: "這是舊版 idle 產生的話。",
        tone: "neutral",
        shared_fact_id: null,
      },
      source: "model",
      decision_id: started.decision_id,
      proposal_id: started.proposal_id,
      cause_event_ids: [started.event_id],
      perceived_by: [speakerId, targetId],
      log_text: "小晴說了一句話。",
    };
    const completionTick = base.world.sim_tick + 1;
    const completed: CommittedEvent = {
      event_id: "evt_000003",
      run_id: runId,
      seq: 3,
      state_version: base.world.state_version + 2,
      tick: completionTick,
      type: "action_completed",
      actor_id: speakerId,
      payload: {
        payload_version: "action_completed.m6e.v1",
        action_type: "talk_to",
        target_id: targetId,
        plan_completed: true,
      },
      source: "model",
      decision_id: started.decision_id,
      proposal_id: started.proposal_id,
      cause_event_ids: [started.event_id],
      perceived_by: [speakerId, targetId],
      log_text: "小晴說完了。",
    };
    const events = [started, utterance, completed];
    let eventChainHead = EMPTY_EVENT_CHAIN_HASH;
    for (const committedEvent of events) {
      eventChainHead = nextEventChainHash(
        eventChainHead,
        committedEvent as unknown as CanonicalJsonValue,
      );
    }
    const legacy = withStateHash({
      ...base,
      world: {
        ...base.world,
        sim_tick: completionTick + 8,
        state_version: completed.state_version,
        last_event_seq: completed.seq,
      },
      events,
      eventChainHead,
      pendingDecisions: [],
      runtime: {
        ...base.runtime,
        decisions: {},
        inFlight: {},
        awaitingReply: {},
      },
    });
    app.gameDatabase.commitState(runId, legacy, base.events.length, base.memories.length);
    const saved = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "rs_core.1 idle-only speaker" },
      epoch,
    );
    expect(saved.response.status).toBe(201);
    const exported = await client.json<SaveSnapshot>("/v1/saves/" + saved.body.save_id + "/export");
    exported.body.versions.ruleset_version = "rs_core.1";
    const beforeRuns = runCount(app);
    const beforeSaves = saveCount(app);
    const imported = await client.post<ErrorResponse>("/v1/saves/import", exported.body);
    expectError(imported, "SCHEMA_INVALID", 422);
    expect(imported.body.error.restore_issues).toContainEqual(expect.objectContaining({
      code: "PLAN_EVIDENCE_MISSING",
    }));
    expect(runCount(app)).toBe(beforeRuns);
    expect(saveCount(app)).toBe(beforeSaves);
  });

  it("replays env_power_flicker as a reset and pending perception on load and portable import", async () => {
    const { app, client } = await startServer();
    const actorId = "chr_xiaoqing";
    const { runId, epoch } = await createRun(client, "wld_power_flicker_restore");

    const finishUntilPlanComplete = async (): Promise<void> => {
      for (let tick = 0; tick < 30; tick += 1) {
        const progressed = await client.post(
          "/v1/runs/" + runId + "/advance",
          { schema_version: "cog.v1", max_ticks: 1 },
          epoch,
        );
        expect(progressed.response.status).toBe(200);
        if (storedState(app, runId).pendingDecisions.some((pending) =>
          pending.actor_id === actorId && pending.reason === "plan_complete")) return;
      }
      throw new Error("Expected the next plan_complete continuation.");
    };

    const starter = await decision(client, runId, epoch, actorId);
    expect((await submit(
      client,
      runId,
      epoch,
      starter,
      proposal(starter, "prp_flickerstarter", { ...waitOutput(1), intent: "處理停電前的安排" }),
    )).response.status).toBe(200);
    await finishUntilPlanComplete();

    const first = await decision(client, runId, epoch, actorId);
    expect(first.trigger.reason).toBe("plan_complete");
    expect((await submit(
      client,
      runId,
      epoch,
      first,
      proposal(first, "prp_flickerfirst01", { ...waitOutput(1), intent: "再處理一步" }),
    )).response.status).toBe(200);
    await finishUntilPlanComplete();

    const second = await decision(client, runId, epoch, actorId);
    expect(second.trigger.reason).toBe("plan_complete");
    expect((await submit(
      client,
      runId,
      epoch,
      second,
      proposal(second, "prp_flickersecond1", { ...waitOutput(1), intent: "最後一步" }),
    )).response.status).toBe(200);
    const capped = storedState(app, runId);
    expect(capped.runtime.planCompleteChains?.[actorId]?.count).toBe(2);

    const seq = capped.world.last_event_seq + 1;
    const flicker: CommittedEvent = {
      event_id: "evt_" + String(seq).padStart(6, "0"),
      run_id: runId,
      seq,
      state_version: capped.world.state_version + 1,
      tick: capped.world.sim_tick,
      type: "environment_event",
      actor_id: null,
      payload: { kind: "env_power_flicker", template_id: "env_power_flicker" },
      source: "director",
      decision_id: null,
      proposal_id: null,
      cause_event_ids: [],
      perceived_by: [actorId],
      log_text: "燈光忽然閃爍。",
    };
    const perception: PendingDecision = {
      actor_id: actorId,
      reason: "perceived_event",
      source_event_id: flicker.event_id,
      not_before_tick: flicker.tick,
    };
    const withFlicker: EngineState = {
      ...capped,
      world: {
        ...capped.world,
        state_version: flicker.state_version,
        last_event_seq: flicker.seq,
      },
      events: [...capped.events, flicker],
      eventChainHead: nextEventChainHash(
        capped.eventChainHead,
        flicker as unknown as CanonicalJsonValue,
      ),
      pendingDecisions: [...capped.pendingDecisions, perception],
    };
    const reset = withStateHash({
      ...withFlicker,
      runtime: runtimeWithPlanCompleteReset(withFlicker, perception),
    });
    expect(reset.runtime.planCompleteChains?.[actorId]).toMatchObject({
      count: 0,
      deadlineUsed: false,
      starterEventId: flicker.event_id,
    });
    app.gameDatabase.commitState(
      runId,
      reset,
      capped.events.length,
      capped.memories.length,
    );

    const saved = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "power flicker reset" },
      epoch,
    );
    expect(saved.response.status).toBe(201);
    const exported = await client.json<SaveSnapshot>("/v1/saves/" + saved.body.save_id + "/export");
    const loaded = await client.post(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      epoch,
    );
    expect(loaded.response.status).toBe(200);
    const loadedState = storedState(app, runId);
    expect(loadedState.runtime.planCompleteChains?.[actorId]).toMatchObject({
      count: 0,
      starterEventId: flicker.event_id,
    });
    expect(loadedState.pendingDecisions).toContainEqual(perception);

    const cold = await startServer();
    const imported = await cold.client.post<ErrorResponse>("/v1/saves/import", exported.body);
    expectError(imported, "SCHEMA_INVALID", 422);
    expect(imported.body.error.restore_issues).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: "PATH_EVIDENCE_MISSING",
        actor_id: expect.any(String),
        event_id: expect.any(String),
      }),
    ]));
    expect(runCount(cold.app)).toBe(0);
    expect(saveCount(cold.app)).toBe(0);
  });

  it("keeps rs_m6.3 chain and bucket state exact on load and refuses lossy imports", async () => {
    const { app, client } = await startServer();
    const actorId = "chr_xiaoqing";
    const created = await createRun(client, "wld_plan_chain_restore");

    const finishCurrentAction = async (runId: string, epoch: number): Promise<void> => {
      const startedEventId = storedState(app, runId).world.characters.find((actor) =>
        actor.character_id === actorId)?.current_action?.started_event_id;
      expect(startedEventId).toBeDefined();
      for (let tick = 0; tick < 30; tick += 1) {
        const progressed = await client.post(
          "/v1/runs/" + runId + "/advance",
          { schema_version: "cog.v1", max_ticks: 1 },
          epoch,
        );
        expect(progressed.response.status).toBe(200);
        const current = storedState(app, runId).world.characters.find((actor) =>
          actor.character_id === actorId)?.current_action?.started_event_id;
        if (current !== startedEventId) return;
      }
      throw new Error("Model action did not finish within 30 ticks.");
    };

    const starter = await decision(client, created.runId, created.epoch, actorId);
    expect((await submit(
      client,
      created.runId,
      created.epoch,
      starter,
      proposal(starter, "prp_chainstarter01", { ...waitOutput(1), intent: "開始這段安排" }),
    )).response.status).toBe(200);
    await finishCurrentAction(created.runId, created.epoch);

    const firstContinuation = await decision(client, created.runId, created.epoch, actorId);
    expect(firstContinuation.trigger.reason).toBe("plan_complete");
    expect((await submit(
      client,
      created.runId,
      created.epoch,
      firstContinuation,
      proposal(firstContinuation, "prp_chaincontinue1", { ...waitOutput(1), intent: "再繼續一次" }),
    )).response.status).toBe(200);
    await finishCurrentAction(created.runId, created.epoch);

    const beforeSave = storedState(app, created.runId);
    expect(beforeSave.runtime.planCompleteChains?.[actorId]).toMatchObject({
      count: 1,
      deadlineUsed: false,
    });
    const expectedPending = beforeSave.pendingDecisions.find((pending) =>
      pending.actor_id === actorId && pending.reason === "plan_complete");
    expect(expectedPending).toBeDefined();
    const expectedCompletion = beforeSave.events.find((event) =>
      event.event_id === expectedPending?.source_event_id);
    expect(expectedCompletion?.type).toBe("action_completed");
    expect(expectedPending?.not_before_tick).toBe(expectedCompletion?.tick);

    const saved = await client.post<{ save_id: string }>(
      "/v1/runs/" + created.runId + "/saves",
      { label: "mid plan chain" },
      created.epoch,
    );
    expect(saved.response.status).toBe(201);
    const exported = await client.json<SaveSnapshot>("/v1/saves/" + saved.body.save_id + "/export");
    expect(exported.body.versions.ruleset_version).toBe("rs_m6.3");
    expect(beforeSave.runtime.rulesetVersion).toBe("rs_m6.3");
    expect(beforeSave.runtime.planCompleteBudget).toBeDefined();

    const cold = await startServer();
    const imported = await cold.client.post<ErrorResponse>("/v1/saves/import", exported.body);
    expectError(imported, "SCHEMA_INVALID", 422);
    expect(imported.body.error.retryable).toBe(false);
    expect(imported.body.error.retry_hint).toEqual({ kind: "stop", attempts_left: 0 });
    expect(imported.body.error.violations).toEqual([]);
    expect(imported.body.error.restore_issues).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: "PATH_EVIDENCE_MISSING",
        actor_id: expect.any(String),
        event_id: expect.any(String),
      }),
    ]));
    expect(runCount(cold.app)).toBe(0);
    expect(saveCount(cold.app)).toBe(0);

    const resolveRemainingContinuations = async (
      runId: string,
      epoch: number,
      proposalPrefix: string,
    ): Promise<{ readonly events: CommittedEvent[]; readonly state: EngineState }> => {
      const baseEventCount = storedState(app, runId).events.length;
      for (let continuation = 2; continuation <= 12; continuation += 1) {
        const current = storedState(app, runId);
        const queued = current.pendingDecisions.find((pending) =>
          pending.actor_id === actorId && pending.reason === "plan_complete");
        expect(queued).toBeDefined();
        if (queued !== undefined && queued.not_before_tick > current.world.sim_tick) {
          const madeDue = await client.post(
            "/v1/runs/" + runId + "/advance",
            { schema_version: "cog.v1", max_ticks: queued.not_before_tick - current.world.sim_tick },
            epoch,
          );
          expect(madeDue.response.status).toBe(200);
        }
        const context = await decision(client, runId, epoch, actorId);
        if (continuation === 2) {
          expect(context.trigger).toEqual({
            reason: expectedPending?.reason,
            source_event_id: expectedPending?.source_event_id,
          });
        } else {
          expect(context.trigger.reason).toBe("plan_complete");
          expect(context.trigger.source_event_id).not.toBeNull();
        }
        expect((await submit(
          client,
          runId,
          epoch,
          context,
          proposal(
            context,
            proposalPrefix + String(continuation).padStart(2, "0"),
            {
              ...waitOutput(1),
              intent: continuation === 12
                ? "這次是最後一步"
                : "繼續這段安排",
            },
          ),
        )).response.status).toBe(200);
        await finishCurrentAction(runId, epoch);
        const progressed = storedState(app, runId);
        expect(progressed.runtime.planCompleteChains?.[actorId])
          .toMatchObject({ count: continuation });
        expect(progressed.pendingDecisions.some((pending) =>
          pending.actor_id === actorId && pending.reason === "plan_complete"))
          .toBe(continuation < 12);
      }
      const completed = storedState(app, runId);
      expect(completed.runtime.planCompleteChains?.[actorId])
        .toMatchObject({ count: 12 });
      expect(completed.pendingDecisions.some((pending) =>
        pending.actor_id === actorId && pending.reason === "plan_complete")).toBe(false);
      const noNextLease = await client.post<DecisionContext>(
        "/v1/runs/" + runId + "/decisions",
        { schema_version: "cog.v1", actor_id: actorId, kind: "character_action" },
        epoch,
      );
      expect(noNextLease.response.status).toBe(204);
      return { events: completed.events.slice(baseEventCount), state: completed };
    };

    const unbroken = await resolveRemainingContinuations(
      created.runId,
      created.epoch,
      "prp_chainlive",
    );

    const privateSave = app.gameDatabase.raw.prepare(
      "SELECT engine_state_json FROM saves WHERE save_id = ?",
    ).get(saved.body.save_id) as { engine_state_json: string } | undefined;
    if (privateSave === undefined) throw new Error("Missing private save cache.");
    const poisonedCache = JSON.parse(privateSave.engine_state_json) as EngineState;
    app.gameDatabase.raw.prepare(
      "UPDATE saves SET engine_state_json = ? WHERE save_id = ?",
    ).run(JSON.stringify({
      ...poisonedCache,
      runtime: {
        ...poisonedCache.runtime,
        planCompleteBudget: { tokensFixed: 1, updatedTick: -999 },
      },
    }), saved.body.save_id);

    const loaded = await client.post(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      created.epoch,
    );
    expect(loaded.response.status).toBe(200);
    const loadedState = storedState(app, created.runId);
    expect(loadedState.runtime.planCompleteChains?.[actorId]).toEqual(
      beforeSave.runtime.planCompleteChains?.[actorId],
    );
    expect(loadedState.runtime.planCompleteBudget).toEqual(
      beforeSave.runtime.planCompleteBudget,
    );
    expect(loadedState.pendingDecisions.find((pending) =>
      pending.actor_id === actorId && pending.reason === "plan_complete")).toEqual(expectedPending);
    const loadedSegment = await resolveRemainingContinuations(
      created.runId,
      created.epoch,
      "prp_chainload",
    );
    const normalized = (events: readonly CommittedEvent[]) => events.map((event) => ({
      event_id: event.event_id,
      tick: event.tick,
      type: event.type,
      actor_id: event.actor_id,
      payload: event.payload,
      source: event.source,
      cause_event_ids: event.cause_event_ids,
      perceived_by: event.perceived_by,
      log_text: event.log_text,
    }));
    const actorPending = (state: EngineState, pendingActorId: string): PendingDecision[] =>
      state.pendingDecisions.filter((pending) => pending.actor_id === pendingActorId);
    const dispatchSequence = async (
      runId: string,
      epoch: number,
      actorIds: readonly string[],
      proposalPrefix: string,
    ): Promise<Array<{
      readonly actor_id: string;
      readonly status: 201 | 204;
      readonly reason: PendingDecision["reason"] | null;
      readonly source_event_id: string | null;
    }>> => {
      const steps: Array<{
        readonly actor_id: string;
        readonly status: 201 | 204;
        readonly reason: PendingDecision["reason"] | null;
        readonly source_event_id: string | null;
      }> = [];
      let proposalNumber = 0;
      for (const pendingActorId of actorIds) {
        let reachedNoContent = false;
        for (let guard = 0; guard < 4; guard += 1) {
          const opened = await client.post<DecisionContext>(
            "/v1/runs/" + runId + "/decisions",
            { schema_version: "cog.v1", actor_id: pendingActorId, kind: "character_action" },
            epoch,
          );
          if (opened.response.status === 204) {
            steps.push({
              actor_id: pendingActorId,
              status: 204,
              reason: null,
              source_event_id: null,
            });
            reachedNoContent = true;
            break;
          }
          expect(opened.response.status).toBe(201);
          steps.push({
            actor_id: pendingActorId,
            status: 201,
            reason: opened.body.trigger.reason,
            source_event_id: opened.body.trigger.source_event_id,
          });
          proposalNumber += 1;
          expect((await submit(
            client,
            runId,
            epoch,
            opened.body,
            proposal(
              opened.body,
              "prp_" + proposalPrefix + String(proposalNumber).padStart(4, "0"),
              waitOutput(1),
            ),
          )).response.status).toBe(200);
        }
        expect(reachedNoContent, `dispatch did not reach 204 for ${pendingActorId}`).toBe(true);
      }
      return steps;
    };
    expect(normalized(loadedSegment.events)).toEqual(normalized(unbroken.events));
    expect(loadedSegment.state.runtime.planCompleteBudget)
      .toEqual(unbroken.state.runtime.planCompleteBudget);
    expect(loadedSegment.state.pendingDecisions).toEqual(unbroken.state.pendingDecisions);

    // Reviewer regression: seed 5f2c9a7e13b40d68 reached tick 1453 with
    // Xiaoqing busy while addressed sources evt_000181 and evt_000190 arrived.
    // Live enqueue kept evt_000181, then its committed action consumed it; a
    // portable replay must not revive evt_000190.
    const seedBody = createBody("wld_seed_5f2c9a7e13b40d68_queue");
    seedBody["seed"] = "5f2c9a7e13b40d68";
    const seedCreated = await client.post<{ run_id: string }>("/v1/runs", seedBody);
    expect(seedCreated.response.status).toBe(201);
    const seedClaim = await client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + seedCreated.body.run_id + "/claim",
      {},
    );
    expect(seedClaim.response.status).toBe(200);
    const seedRunId = seedCreated.body.run_id;
    const seedEpoch = seedClaim.body.run_lock_epoch;
    const seedBase = storedState(app, seedRunId);
    const seedActorId = "chr_xiaoqing";
    const seedActor = seedBase.world.characters.find((character) =>
      character.character_id === seedActorId);
    if (seedActor === undefined) throw new Error("Missing Xiaoqing in seed regression fixture.");
    const seedEvent = (
      seq: number,
      type: CommittedEvent["type"],
      overrides: Partial<CommittedEvent> = {},
    ): CommittedEvent => ({
      event_id: "evt_" + String(seq).padStart(6, "0"),
      run_id: seedRunId,
      seq,
      state_version: seedBase.world.state_version + 1,
      tick: 1_440,
      type,
      actor_id: null,
      payload: { kind: "movement_timing" },
      source: "system",
      decision_id: null,
      proposal_id: null,
      cause_event_ids: [],
      perceived_by: [],
      log_text: "固定種子回歸夾具事件。",
      ...overrides,
    });
    const seedEvents: CommittedEvent[] = [];
    for (let seq = 1; seq <= 179; seq += 1) seedEvents.push(seedEvent(seq, "environment_event"));
    seedEvents.push(seedEvent(180, "action_started", {
      tick: 1_444,
      actor_id: seedActorId,
      payload: {
        action_type: "interact_with",
        target_id: "obj_bed_xiaoqing",
        affordance_id: "aff_sleep_xiaoqing",
        end_tick: 1_453,
        path: [seedActor.position],
        reserved_object_ids: ["obj_bed_xiaoqing"],
      },
      source: "rule",
      log_text: "小晴正在不可中斷的工作中。",
    }));
    const firstAddressed = seedEvent(181, "utterance", {
      tick: 1_445,
      actor_id: "chr_azhe",
      payload: {
        conversation_id: "cnv_seed_queue_181",
        addressee_ids: [seedActorId],
        text: "小晴，等你忙完請回我。",
        tone: "neutral",
        shared_fact_id: null,
      },
      perceived_by: ["chr_azhe", seedActorId],
      log_text: "阿哲請小晴忙完後回應。",
    });
    seedEvents.push(firstAddressed);
    for (let seq = 182; seq <= 189; seq += 1) {
      seedEvents.push(seedEvent(seq, "environment_event", { tick: 1_450 }));
    }
    const secondAddressed = seedEvent(190, "utterance", {
      tick: 1_452,
      actor_id: "chr_wenwen",
      payload: {
        conversation_id: "cnv_seed_queue_190",
        addressee_ids: [seedActorId],
        text: "小晴，我也有事想問你。",
        tone: "neutral",
        shared_fact_id: null,
      },
      perceived_by: ["chr_wenwen", seedActorId],
      log_text: "文文也請小晴回應。",
    });
    seedEvents.push(secondAddressed);
    seedEvents.push(seedEvent(191, "action_completed", {
      tick: 1_453,
      actor_id: seedActorId,
      payload: {
        payload_version: "action_completed.m6e.v1",
        action_type: "interact_with",
        target_id: "obj_bed_xiaoqing",
      },
      source: "rule",
      cause_event_ids: ["evt_000180"],
      perceived_by: [seedActorId],
      log_text: "小晴忙完了。",
    }));
    let seedChainHead = EMPTY_EVENT_CHAIN_HASH;
    for (const committed of seedEvents) {
      seedChainHead = nextEventChainHash(
        seedChainHead,
        committed as unknown as CanonicalJsonValue,
      );
    }
    const firstPending: PendingDecision = {
      actor_id: seedActorId,
      reason: "addressed",
      source_event_id: firstAddressed.event_id,
      not_before_tick: 1_453,
    };
    const secondPending: PendingDecision = {
      actor_id: seedActorId,
      reason: "addressed",
      source_event_id: secondAddressed.event_id,
      not_before_tick: 1_453,
    };
    let seedFixture = withStateHash({
      ...seedBase,
      world: {
        ...seedBase.world,
        sim_tick: 1_453,
        state_version: seedBase.world.state_version + 2,
        last_event_seq: 191,
        environment: { ...seedBase.world.environment, next_director_tick: 10_000 },
      },
      events: seedEvents,
      eventChainHead: seedChainHead,
      // Live addPending coalesced the second addressed source while the first
      // remained queued behind the non-interruptible action.
      pendingDecisions: [firstPending],
    });
    seedFixture = {
      ...seedFixture,
      runtime: runtimeWithPlanCompleteReset(seedFixture, firstPending),
    };
    seedFixture = {
      ...seedFixture,
      runtime: runtimeWithPlanCompleteReset(seedFixture, secondPending),
    };
    app.gameDatabase.commitState(
      seedRunId,
      seedFixture,
      seedBase.events.length,
      seedBase.memories.length,
    );

    const seedLease = await decision(client, seedRunId, seedEpoch, seedActorId);
    expect(seedLease.trigger).toEqual({
      reason: "addressed",
      source_event_id: "evt_000181",
    });
    expect((await submit(
      client,
      seedRunId,
      seedEpoch,
      seedLease,
      proposal(seedLease, "prp_seedqueue1453", waitOutput(1)),
    )).response.status).toBe(200);
    const seedBoundary = storedState(app, seedRunId);
    expect(seedBoundary.world.sim_tick).toBe(1_453);
    expect(seedBoundary.pendingDecisions.filter((pending) =>
      pending.actor_id === seedActorId && pending.reason === "addressed")).toEqual([]);

    const seedSave = await client.post<{ save_id: string }>(
      "/v1/runs/" + seedRunId + "/saves",
      { label: "seed 5f2c9a7e13b40d68 tick 1453" },
      seedEpoch,
    );
    expect(seedSave.response.status).toBe(201);
    const seedExport = await client.json<SaveSnapshot>(
      "/v1/saves/" + seedSave.body.save_id + "/export",
    );
    const seedTarget = await startServer();
    const seedImport = await seedTarget.client.post<ErrorResponse>("/v1/saves/import", seedExport.body);
    expectError(seedImport, "SCHEMA_INVALID", 422);
    expect(seedImport.body.error.restore_issues).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: "PATH_EVIDENCE_MISSING",
        actor_id: expect.any(String),
        event_id: expect.any(String),
      }),
    ]));
    expect(runCount(seedTarget.app)).toBe(0);
    expect(saveCount(seedTarget.app)).toBe(0);

    const continueSeed = async (
      runId: string,
      epoch: number,
    ): Promise<{ readonly events: CommittedEvent[]; readonly state: EngineState }> => {
      const beforeCount = storedState(app, runId).events.length;
      const progressed = await client.post(
        "/v1/runs/" + runId + "/advance",
        { schema_version: "cog.v1", max_ticks: 5 },
        epoch,
      );
      expect(progressed.response.status).toBe(200);
      const state = storedState(app, runId);
      return { events: state.events.slice(beforeCount), state };
    };
    const seedUnbroken = await continueSeed(seedRunId, seedEpoch);
    const seedLoaded = await client.post(
      "/v1/saves/" + seedSave.body.save_id + "/load",
      {},
      seedEpoch,
    );
    expect(seedLoaded.response.status).toBe(200);
    expect(storedState(app, seedRunId).pendingDecisions).toEqual(seedBoundary.pendingDecisions);
    const seedLoadedSegment = await continueSeed(seedRunId, seedEpoch);
    expect(normalized(seedLoadedSegment.events)).toEqual(normalized(seedUnbroken.events));
    expect(seedLoadedSegment.state.pendingDecisions).toEqual(seedUnbroken.state.pendingDecisions);

    // Replacement-chain regression: the old continuation is queued first,
    // then a real enqueue resets the chain and the replacement action supplies
    // the only continuation that may survive replay.
    const replacementRun = await createRun(client, "wld_replacement_chain_queue");
    const replacementBase = storedState(app, replacementRun.runId);
    const kitchenPositions: Readonly<Record<string, { readonly x: number; readonly y: number }>> = {
      chr_xiaoqing: { x: 7, y: 9 },
      chr_azhe: { x: 9, y: 9 },
      chr_wenwen: { x: 5, y: 8 },
    };
    const replacementKitchen = withStateHash({
      ...replacementBase,
      world: {
        ...replacementBase.world,
        characters: replacementBase.world.characters.map((character) => ({
          ...character,
          status: "active",
          location_id: "loc_kitchen",
          position: kitchenPositions[character.character_id] ?? character.position,
          current_action: null,
          conversation_id: null,
        })) as WorldState["characters"],
      },
      runtime: { ...replacementBase.runtime, inFlight: {} },
    });
    app.gameDatabase.commitState(
      replacementRun.runId,
      replacementKitchen,
      replacementBase.events.length,
      replacementBase.memories.length,
    );
    const replacementStarter = enqueuePowerFlicker(app, replacementRun.runId, actorId);
    const replacementStarterDecision = await decision(
      client,
      replacementRun.runId,
      replacementRun.epoch,
      actorId,
    );
    expect(replacementStarterDecision.trigger.source_event_id)
      .toBe(replacementStarter.source_event_id);
    expect((await submit(
      client,
      replacementRun.runId,
      replacementRun.epoch,
      replacementStarterDecision,
      proposal(replacementStarterDecision, "prp_replstarter01", {
        ...waitOutput(1),
        intent: "先完成舊鏈的等待",
      }),
    )).response.status).toBe(200);
    await finishCurrentAction(replacementRun.runId, replacementRun.epoch);
    const obsoleteContinuation = storedState(app, replacementRun.runId).pendingDecisions.find(
      (pending) => pending.actor_id === actorId && pending.reason === "plan_complete",
    );
    expect(obsoleteContinuation).toBeDefined();
    expect(obsoleteContinuation?.source_event_id).toBe("evt_000003");

    const replacementFlicker = enqueuePowerFlicker(app, replacementRun.runId, actorId);
    expect(replacementFlicker.source_event_id).toBe("evt_000008");
    expect(storedState(app, replacementRun.runId).pendingDecisions)
      .not.toContainEqual(obsoleteContinuation);
    const replacementDecision = await decision(
      client,
      replacementRun.runId,
      replacementRun.epoch,
      actorId,
    );
    expect(replacementDecision.trigger.source_event_id).toBe(replacementFlicker.source_event_id);
    expect((await submit(
      client,
      replacementRun.runId,
      replacementRun.epoch,
      replacementDecision,
      proposal(replacementDecision, "prp_replacement01", {
        ...waitOutput(1),
        intent: "完成替代鏈的等待",
      }),
    )).response.status).toBe(200);
    await finishCurrentAction(replacementRun.runId, replacementRun.epoch);
    const replacementBoundary = storedState(app, replacementRun.runId);
    const validContinuation = replacementBoundary.pendingDecisions.find((pending) =>
      pending.actor_id === actorId && pending.reason === "plan_complete");
    expect(validContinuation).toBeDefined();
    expect(replacementBoundary.world.sim_tick).toBe(1_083);
    expect(validContinuation).toMatchObject({
      source_event_id: "evt_000011",
      not_before_tick: 1_083,
    });
    expect(replacementBoundary.runtime.planCompleteSourceOwners?.[
      validContinuation?.source_event_id ?? ""
    ]).toBe("evt_000008");

    const replacementSave = await client.post<{ save_id: string }>(
      "/v1/runs/" + replacementRun.runId + "/saves",
      { label: "replacement chain first continuation" },
      replacementRun.epoch,
    );
    expect(replacementSave.response.status).toBe(201);
    const replacementExport = await client.json<SaveSnapshot>(
      "/v1/saves/" + replacementSave.body.save_id + "/export",
    );
    const replacementTarget = await startServer();
    const replacementImport = await replacementTarget.client.post<ErrorResponse>(
      "/v1/saves/import",
      replacementExport.body,
    );
    expectError(replacementImport, "SCHEMA_INVALID", 422);
    expect(replacementImport.body.error.restore_issues).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: "PLAN_EVIDENCE_MISSING",
        actor_id: actorId,
        event_id: expect.any(String),
      }),
    ]));
    expect(runCount(replacementTarget.app)).toBe(0);
    expect(saveCount(replacementTarget.app)).toBe(0);

    const resolveReplacementContinuation = async (
      runId: string,
      epoch: number,
      proposalId: string,
    ): Promise<{ readonly events: CommittedEvent[]; readonly state: EngineState }> => {
      const baseEventCount = storedState(app, runId).events.length;
      const context = await decision(client, runId, epoch, actorId);
      expect(context.trigger).toEqual({
        reason: "plan_complete",
        source_event_id: validContinuation?.source_event_id,
      });
      expect((await submit(
        client,
        runId,
        epoch,
        context,
        proposal(context, proposalId, waitOutput(1)),
      )).response.status).toBe(200);
      await finishCurrentAction(runId, epoch);
      const state = storedState(app, runId);
      return { events: state.events.slice(baseEventCount), state };
    };
    const replacementUnbroken = await resolveReplacementContinuation(
      replacementRun.runId,
      replacementRun.epoch,
      "prp_repllive0001",
    );
    const replacementLoaded = await client.post(
      "/v1/saves/" + replacementSave.body.save_id + "/load",
      {},
      replacementRun.epoch,
    );
    expect(replacementLoaded.response.status).toBe(200);
    expect(storedState(app, replacementRun.runId).pendingDecisions)
      .toContainEqual(validContinuation);
    const replacementLoadedSegment = await resolveReplacementContinuation(
      replacementRun.runId,
      replacementRun.epoch,
      "prp_replload0001",
    );
    expect(normalized(replacementLoadedSegment.events))
      .toEqual(normalized(replacementUnbroken.events));
    expect(replacementLoadedSegment.state.pendingDecisions)
      .toEqual(replacementUnbroken.state.pendingDecisions);

    // If two power flickers enqueue before either is leased, live enqueue
    // coalesces the second. Committing the first must not let import revive it.
    const coalescedRun = await createRun(client, "wld_unleased_flicker_coalescing");
    const coalescedFirst = enqueuePowerFlicker(app, coalescedRun.runId, actorId);
    enqueuePowerFlicker(app, coalescedRun.runId, actorId);
    expect(storedState(app, coalescedRun.runId).pendingDecisions.filter((pending) =>
      pending.actor_id === actorId && pending.reason === "perceived_event"))
      .toEqual([coalescedFirst]);
    const coalescedLease = await decision(
      client,
      coalescedRun.runId,
      coalescedRun.epoch,
      actorId,
    );
    expect(coalescedLease.trigger.source_event_id).toBe(coalescedFirst.source_event_id);
    expect((await submit(
      client,
      coalescedRun.runId,
      coalescedRun.epoch,
      coalescedLease,
      proposal(coalescedLease, "prp_unleasedflick1", waitOutput(1)),
    )).response.status).toBe(200);
    const coalescedBoundary = storedState(app, coalescedRun.runId);
    expect(coalescedBoundary.pendingDecisions.filter((pending) =>
      pending.actor_id === actorId && pending.reason === "perceived_event")).toEqual([]);
    const coalescedSave = await client.post<{ save_id: string }>(
      "/v1/runs/" + coalescedRun.runId + "/saves",
      { label: "unleased flickers coalesced" },
      coalescedRun.epoch,
    );
    expect(coalescedSave.response.status).toBe(201);
    const coalescedExport = await client.json<SaveSnapshot>(
      "/v1/saves/" + coalescedSave.body.save_id + "/export",
    );
    const coalescedTarget = await startServer();
    const coalescedImport = await coalescedTarget.client.post<ErrorResponse>(
      "/v1/saves/import",
      coalescedExport.body,
    );
    expectError(coalescedImport, "SCHEMA_INVALID", 422);
    expect(coalescedImport.body.error.restore_issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "PATH_EVIDENCE_MISSING", event_id: expect.any(String) }),
    ]));
    expect(runCount(coalescedTarget.app)).toBe(0);
    expect(saveCount(coalescedTarget.app)).toBe(0);
    const coalescedUnbroken = await continueSeed(coalescedRun.runId, coalescedRun.epoch);
    const coalescedLoaded = await client.post(
      "/v1/saves/" + coalescedSave.body.save_id + "/load",
      {},
      coalescedRun.epoch,
    );
    expect(coalescedLoaded.response.status).toBe(200);
    expect(storedState(app, coalescedRun.runId).pendingDecisions.filter((pending) =>
      pending.actor_id === actorId && pending.reason === "perceived_event")).toEqual([]);
    const coalescedLoadedSegment = await continueSeed(
      coalescedRun.runId,
      coalescedRun.epoch,
    );
    expect(normalized(coalescedLoadedSegment.events))
      .toEqual(normalized(coalescedUnbroken.events));
    expect(coalescedLoadedSegment.state.pendingDecisions)
      .toEqual(coalescedUnbroken.state.pendingDecisions);

    // A single witness saved before either flicker is leased keeps only the
    // first real enqueue. Replay must preserve the complete per-actor order,
    // then HTTP must dispatch that source once and finish with 204.
    const preLeaseRun = await createRun(client, "wld_prelease_flicker_coalescing");
    const preLeaseFirst = enqueuePowerFlicker(app, preLeaseRun.runId, actorId);
    enqueuePowerFlicker(app, preLeaseRun.runId, actorId);
    const preLeaseBoundary = storedState(app, preLeaseRun.runId);
    expect(actorPending(preLeaseBoundary, actorId)).toEqual([preLeaseFirst]);
    const preLeaseSave = await client.post<{ save_id: string }>(
      "/v1/runs/" + preLeaseRun.runId + "/saves",
      { label: "single witness before flicker lease" },
      preLeaseRun.epoch,
    );
    expect(preLeaseSave.response.status).toBe(201);
    const preLeaseExport = await client.json<SaveSnapshot>(
      "/v1/saves/" + preLeaseSave.body.save_id + "/export",
    );
    const preLeaseTarget = await startServer();
    const preLeaseImport = await preLeaseTarget.client.post<ErrorResponse>(
      "/v1/saves/import",
      preLeaseExport.body,
    );
    expectError(preLeaseImport, "SCHEMA_INVALID", 422);
    expect(preLeaseImport.body.error.restore_issues).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: "PLAN_EVIDENCE_MISSING",
        actor_id: actorId,
        event_id: expect.any(String),
      }),
    ]));
    expect(runCount(preLeaseTarget.app)).toBe(0);
    expect(saveCount(preLeaseTarget.app)).toBe(0);
    const preLeaseUnbrokenSequence = await dispatchSequence(
      preLeaseRun.runId,
      preLeaseRun.epoch,
      [actorId],
      "prelive",
    );
    const preLeaseLoaded = await client.post(
      "/v1/saves/" + preLeaseSave.body.save_id + "/load",
      {},
      preLeaseRun.epoch,
    );
    expect(preLeaseLoaded.response.status).toBe(200);
    expect(storedState(app, preLeaseRun.runId).pendingDecisions)
      .toEqual(preLeaseBoundary.pendingDecisions);
    const preLeaseLoadedSequence = await dispatchSequence(
      preLeaseRun.runId,
      preLeaseRun.epoch,
      [actorId],
      "preload",
    );
    expect(preLeaseUnbrokenSequence).toEqual([
      {
        actor_id: actorId,
        status: 201,
        reason: "perceived_event",
        source_event_id: preLeaseFirst.source_event_id,
      },
      { actor_id: actorId, status: 204, reason: null, source_event_id: null },
    ]);
    expect(preLeaseLoadedSequence).toEqual(preLeaseUnbrokenSequence);

    // Both witnesses see both flickers before any lease. After Xiaoqing
    // commits source 001, Azhe still owns a queued copy of 001; that copy must
    // not act as Xiaoqing's blocker and revive her discarded source 002.
    const witnessRun = await createRun(client, "wld_cross_witness_flicker_coalescing");
    const witnessActorId = "chr_azhe";
    const witnessFirst = enqueuePowerFlickerForWitnesses(
      app,
      witnessRun.runId,
      [actorId, witnessActorId],
    );
    enqueuePowerFlickerForWitnesses(app, witnessRun.runId, [actorId, witnessActorId]);
    const firstForActor = witnessFirst.find((pending) => pending.actor_id === actorId);
    const firstForWitness = witnessFirst.find((pending) => pending.actor_id === witnessActorId);
    expect(firstForActor).toBeDefined();
    expect(firstForWitness).toBeDefined();
    expect(actorPending(storedState(app, witnessRun.runId), actorId)).toEqual([firstForActor]);
    expect(actorPending(storedState(app, witnessRun.runId), witnessActorId)).toEqual([firstForWitness]);
    const witnessLease = await decision(
      client,
      witnessRun.runId,
      witnessRun.epoch,
      actorId,
    );
    expect(witnessLease.trigger.source_event_id).toBe(firstForActor?.source_event_id);
    expect((await submit(
      client,
      witnessRun.runId,
      witnessRun.epoch,
      witnessLease,
      proposal(witnessLease, "prp_witnessfirst1", waitOutput(1)),
    )).response.status).toBe(200);
    const witnessBoundary = storedState(app, witnessRun.runId);
    expect(actorPending(witnessBoundary, actorId)).toEqual([]);
    expect(actorPending(witnessBoundary, witnessActorId)).toContainEqual(firstForWitness);
    const witnessSave = await client.post<{ save_id: string }>(
      "/v1/runs/" + witnessRun.runId + "/saves",
      { label: "cross-witness coalesced flickers" },
      witnessRun.epoch,
    );
    expect(witnessSave.response.status).toBe(201);
    const witnessExport = await client.json<SaveSnapshot>(
      "/v1/saves/" + witnessSave.body.save_id + "/export",
    );
    const witnessTarget = await startServer();
    const witnessImport = await witnessTarget.client.post<ErrorResponse>(
      "/v1/saves/import",
      witnessExport.body,
    );
    expectError(witnessImport, "SCHEMA_INVALID", 422);
    expect(witnessImport.body.error.restore_issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "PATH_EVIDENCE_MISSING", event_id: expect.any(String) }),
    ]));
    expect(runCount(witnessTarget.app)).toBe(0);
    expect(saveCount(witnessTarget.app)).toBe(0);
    const witnessUnbrokenSequence = await dispatchSequence(
      witnessRun.runId,
      witnessRun.epoch,
      [actorId, witnessActorId],
      "witlive",
    );
    const witnessLoaded = await client.post(
      "/v1/saves/" + witnessSave.body.save_id + "/load",
      {},
      witnessRun.epoch,
    );
    expect(witnessLoaded.response.status).toBe(200);
    expect(storedState(app, witnessRun.runId).pendingDecisions)
      .toEqual(witnessBoundary.pendingDecisions);
    const witnessLoadedSequence = await dispatchSequence(
      witnessRun.runId,
      witnessRun.epoch,
      [actorId, witnessActorId],
      "witload",
    );
    expect(witnessUnbrokenSequence).toEqual([
      { actor_id: actorId, status: 204, reason: null, source_event_id: null },
      {
        actor_id: witnessActorId,
        status: 201,
        reason: "perceived_event",
        source_event_id: firstForWitness?.source_event_id ?? null,
      },
      { actor_id: witnessActorId, status: 204, reason: null, source_event_id: null },
    ]);
    expect(witnessLoadedSequence).toEqual(witnessUnbrokenSequence);

    // If the first flicker is already leased, the later source is genuinely
    // queued. Losing that lease at either restore boundary must retain both.
    const openLeaseRun = await createRun(client, "wld_open_flicker_lease");
    const openLeaseFirst = enqueuePowerFlicker(app, openLeaseRun.runId, actorId);
    const openLease = await decision(
      client,
      openLeaseRun.runId,
      openLeaseRun.epoch,
      actorId,
    );
    expect(openLease.trigger.source_event_id).toBe(openLeaseFirst.source_event_id);
    const openLeaseSecond = enqueuePowerFlicker(app, openLeaseRun.runId, actorId);
    expect(storedState(app, openLeaseRun.runId).pendingDecisions)
      .toContainEqual(openLeaseSecond);
    const openLeaseSave = await client.post<{ save_id: string }>(
      "/v1/runs/" + openLeaseRun.runId + "/saves",
      { label: "open flicker lease" },
      openLeaseRun.epoch,
    );
    expect(openLeaseSave.response.status).toBe(201);
    const openLeaseExport = await client.json<SaveSnapshot>(
      "/v1/saves/" + openLeaseSave.body.save_id + "/export",
    );
    const openLeaseTarget = await startServer();
    const openLeaseImport = await openLeaseTarget.client.post<ErrorResponse>(
      "/v1/saves/import",
      openLeaseExport.body,
    );
    expectError(openLeaseImport, "SCHEMA_INVALID", 422);
    expect(openLeaseImport.body.error.restore_issues).toContainEqual(expect.objectContaining({
      code: "PLAN_EVIDENCE_MISSING",
      actor_id: actorId,
      event_id: openLeaseSecond.source_event_id,
    }));
    expect(runCount(openLeaseTarget.app)).toBe(0);
    expect(saveCount(openLeaseTarget.app)).toBe(0);
    const dramaticSources = (state: EngineState): Array<string | null> => [
      ...state.pendingDecisions.filter((pending) =>
        pending.actor_id === actorId && pending.reason === "perceived_event"),
      ...Object.values(state.runtime.decisions).map((record) => record.trigger).filter((trigger) =>
        trigger.actor_id === actorId && trigger.reason === "perceived_event"),
    ]
      .map((pending) => pending.source_event_id)
      .filter((sourceEventId, index, sources) => sources.indexOf(sourceEventId) === index)
      .sort((left, right) => {
        const leftSeq = state.events.find((event) => event.event_id === left)?.seq ?? 0;
        const rightSeq = state.events.find((event) => event.event_id === right)?.seq ?? 0;
        return leftSeq - rightSeq;
      });
    const expectedOpenLeaseSources = [
      openLeaseFirst.source_event_id,
      openLeaseSecond.source_event_id,
    ];
    expect(dramaticSources(storedState(app, openLeaseRun.runId)))
      .toEqual(expectedOpenLeaseSources);
    const openLeaseLoaded = await client.post(
      "/v1/saves/" + openLeaseSave.body.save_id + "/load",
      {},
      openLeaseRun.epoch,
    );
    expect(openLeaseLoaded.response.status).toBe(200);
    expect(dramaticSources(storedState(app, openLeaseRun.runId)))
      .toEqual(expectedOpenLeaseSources);
  });

  it("replays rs_m6.2 saves with the old two-action rule and restores its evidence", async () => {
    const source = await startServer();
    const sourceRun = await createRun(source.client, "wld_plan_chain_legacy_source");
    const sourceSave = await source.client.post<{ save_id: string }>(
      "/v1/runs/" + sourceRun.runId + "/saves",
      { label: "clean legacy ruleset boundary" },
      sourceRun.epoch,
    );
    expect(sourceSave.response.status).toBe(201);
    const cleanExport = await source.client.json<SaveSnapshot>(
      "/v1/saves/" + sourceSave.body.save_id + "/export",
    );
    cleanExport.body.versions.ruleset_version = "rs_m6.2";

    const { app, client } = await startServer();
    const imported = await client.post<{ run_id: string }>("/v1/saves/import", cleanExport.body);
    expect(imported.response.status).toBe(201);
    const claimed = await client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + imported.body.run_id + "/claim",
      {},
    );
    expect(claimed.response.status).toBe(200);

    const actorId = "chr_xiaoqing";
    const finishCurrentAction = async (): Promise<void> => {
      const startedEventId = storedState(app, imported.body.run_id).world.characters.find((actor) =>
        actor.character_id === actorId)?.current_action?.started_event_id;
      expect(startedEventId).toBeDefined();
      for (let tick = 0; tick < 30; tick += 1) {
        const progressed = await client.post(
          "/v1/runs/" + imported.body.run_id + "/advance",
          { schema_version: "cog.v1", max_ticks: 1 },
          claimed.body.run_lock_epoch,
        );
        expect(progressed.response.status).toBe(200);
        const current = storedState(app, imported.body.run_id).world.characters.find((actor) =>
          actor.character_id === actorId)?.current_action?.started_event_id;
        if (current !== startedEventId) return;
      }
      throw new Error("Legacy model action did not finish within 30 ticks.");
    };

    const starter = await decision(client, imported.body.run_id, claimed.body.run_lock_epoch, actorId);
    expect((await submit(
      client,
      imported.body.run_id,
      claimed.body.run_lock_epoch,
      starter,
      proposal(starter, "prp_legacystarter1", { ...waitOutput(1), intent: "舊鏈開始" }),
    )).response.status).toBe(200);
    await finishCurrentAction();
    const first = await decision(client, imported.body.run_id, claimed.body.run_lock_epoch, actorId);
    expect(first.trigger.reason).toBe("plan_complete");
    expect((await submit(
      client,
      imported.body.run_id,
      claimed.body.run_lock_epoch,
      first,
      proposal(first, "prp_legacycontinue1", { ...waitOutput(1), intent: "舊鏈第一步" }),
    )).response.status).toBe(200);
    await finishCurrentAction();

    const boundary = storedState(app, imported.body.run_id);
    expect(boundary.runtime.rulesetVersion).toBe("rs_m6.2");
    expect(boundary.runtime.planCompleteBudget).toBeUndefined();
    expect(boundary.runtime.planCompleteChains?.[actorId]).toMatchObject({
      count: 1,
      deadlineUsed: false,
    });
    const expectedPending = boundary.pendingDecisions.find((pending) =>
      pending.actor_id === actorId && pending.reason === "plan_complete");
    expect(expectedPending).toBeDefined();

    const segmentSave = await client.post<{ save_id: string }>(
      "/v1/runs/" + imported.body.run_id + "/saves",
      { label: "legacy mid-chain evidence" },
      claimed.body.run_lock_epoch,
    );
    expect(segmentSave.response.status).toBe(201);
    const segmentExport = await client.json<SaveSnapshot>(
      "/v1/saves/" + segmentSave.body.save_id + "/export",
    );
    expect(segmentExport.body.versions.ruleset_version).toBe("rs_m6.2");

    const privateSave = app.gameDatabase.raw.prepare(
      "SELECT engine_state_json FROM saves WHERE save_id = ?",
    ).get(segmentSave.body.save_id) as { engine_state_json: string } | undefined;
    if (privateSave === undefined) throw new Error("Missing legacy private save cache.");
    const poisonedCache = JSON.parse(privateSave.engine_state_json) as EngineState;
    app.gameDatabase.raw.prepare(
      "UPDATE saves SET engine_state_json = ? WHERE save_id = ?",
    ).run(JSON.stringify({
      ...poisonedCache,
      runtime: {
        ...poisonedCache.runtime,
        rulesetVersion: "rs_m6.3",
        planCompleteChains: {},
        planCompleteBudget: { tokensFixed: 1, updatedTick: -999 },
      },
      pendingDecisions: [],
    }), segmentSave.body.save_id);

    const resolveLegacyFinal = async (
      proposalId: string,
    ): Promise<{ readonly events: CommittedEvent[]; readonly state: EngineState }> => {
      const baseEventCount = storedState(app, imported.body.run_id).events.length;
      const second = await decision(client, imported.body.run_id, claimed.body.run_lock_epoch, actorId);
      expect(second.trigger).toEqual({
        reason: expectedPending?.reason,
        source_event_id: expectedPending?.source_event_id,
      });
      expect((await submit(
        client,
        imported.body.run_id,
        claimed.body.run_lock_epoch,
        second,
        proposal(second, proposalId, { ...waitOutput(1), intent: "舊鏈最後一步" }),
      )).response.status).toBe(200);
      await finishCurrentAction();
      const completed = storedState(app, imported.body.run_id);
      expect(completed.runtime.planCompleteChains?.[actorId]).toMatchObject({ count: 2 });
      expect(completed.runtime.planCompleteBudget).toBeUndefined();
      expect(completed.pendingDecisions.some((pending) =>
        pending.actor_id === actorId && pending.reason === "plan_complete")).toBe(false);
      const noThirdLease = await client.post<DecisionContext>(
        "/v1/runs/" + imported.body.run_id + "/decisions",
        { schema_version: "cog.v1", actor_id: actorId, kind: "character_action" },
        claimed.body.run_lock_epoch,
      );
      expect(noThirdLease.response.status).toBe(204);
      return { events: completed.events.slice(baseEventCount), state: completed };
    };

    const unbroken = await resolveLegacyFinal("prp_legacylive02");
    const loaded = await client.post(
      "/v1/saves/" + segmentSave.body.save_id + "/load",
      {},
      claimed.body.run_lock_epoch,
    );
    expect(loaded.response.status).toBe(200);
    const restored = storedState(app, imported.body.run_id);
    expect(restored.runtime.rulesetVersion).toBe("rs_m6.2");
    expect(restored.runtime.planCompleteBudget).toBeUndefined();
    expect(restored.runtime.planCompleteChains).toEqual(boundary.runtime.planCompleteChains);
    expect(restored.pendingDecisions.find((pending) =>
      pending.actor_id === actorId && pending.reason === "plan_complete")).toEqual(expectedPending);
    const loadedSegment = await resolveLegacyFinal("prp_legacyload02");
    const normalizedLegacy = (events: readonly CommittedEvent[]) => events.map((event) => ({
      event_id: event.event_id,
      tick: event.tick,
      type: event.type,
      actor_id: event.actor_id,
      payload: event.payload,
      source: event.source,
      cause_event_ids: event.cause_event_ids,
      perceived_by: event.perceived_by,
      log_text: event.log_text,
    }));
    expect(normalizedLegacy(loadedSegment.events)).toEqual(normalizedLegacy(unbroken.events));
    expect(loadedSegment.state.pendingDecisions).toEqual(unbroken.state.pendingDecisions);

    const cold = await startServer();
    const rejected = await cold.client.post<ErrorResponse>("/v1/saves/import", segmentExport.body);
    expectError(rejected, "SCHEMA_INVALID", 422);
    expect(rejected.body.error.restore_issues).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: "PATH_EVIDENCE_MISSING",
        actor_id: expect.any(String),
        event_id: expect.any(String),
      }),
    ]));
    expect(runCount(cold.app)).toBe(0);
    expect(saveCount(cold.app)).toBe(0);
  });

  it("restores lost-claim and mid-reroute evidence but refuses a lossy portable rebuild", async () => {
    const { app, client } = await startServer();
    const { runId, epoch } = await createRun(client, "wld_m6_portable_claims");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const started = await submit(
      client,
      runId,
      epoch,
      context,
      proposal(context, "prp_portclaim001", {
        ...waitOutput(0),
        action_type: "interact_with",
        target_id: "obj_desk_xiaoqing",
        affordance_id: "aff_work_xiaoqing",
      }),
    );
    expect(started.response.status).toBe(200);
    const base = storedState(app, runId);
    const xiaoqing = base.world.characters.find((character) => character.character_id === "chr_xiaoqing");
    const azhe = base.world.characters.find((character) => character.character_id === "chr_azhe");
    const xiaoqingRuntime = base.runtime.inFlight["chr_xiaoqing"];
    const xiaoqingStart = base.events.find((event) =>
      event.event_id === xiaoqing?.current_action?.started_event_id);
    const originalPath = xiaoqing?.current_action?.path;
    if (xiaoqing?.current_action === null || xiaoqing?.current_action === undefined ||
        azhe === undefined || xiaoqingRuntime === undefined || xiaoqingStart === undefined ||
        originalPath === undefined || originalPath.length < 2) {
      throw new Error("Expected an in-flight desk path.");
    }
    const loserSeq = base.world.last_event_seq + 1;
    const loserTick = base.world.sim_tick + 1;
    const loserEvent: CommittedEvent = {
      ...xiaoqingStart,
      event_id: "evt_" + String(loserSeq).padStart(6, "0"),
      seq: loserSeq,
      state_version: base.world.state_version + 1,
      tick: loserTick,
      actor_id: "chr_azhe",
      source: "rule",
      decision_id: null,
      proposal_id: null,
      cause_event_ids: [],
      perceived_by: ["chr_azhe"],
      log_text: "阿哲開始競逐同一個位置。",
    };
    const reroutePath = originalPath.slice(0, -1);
    const rerouteDestination = reroutePath.at(-1);
    if (rerouteDestination === undefined) throw new Error("Expected a reroute destination.");
    const rerouteSeq = loserSeq + 1;
    const rerouteTick = loserTick + 1;
    const rerouteEvent: CommittedEvent = {
      event_id: "evt_" + String(rerouteSeq).padStart(6, "0"),
      run_id: runId,
      seq: rerouteSeq,
      state_version: base.world.state_version + 2,
      tick: rerouteTick,
      type: "environment_event",
      actor_id: "chr_xiaoqing",
      payload: {
        kind: "path_rerouted",
        path: reroutePath,
        destination: rerouteDestination,
        end_tick: rerouteTick + 5,
        position: xiaoqing.position,
        ticks_per_tile: base.worldConfig.time.ticks_per_tile,
      },
      source: "rule",
      decision_id: xiaoqingStart.decision_id,
      proposal_id: xiaoqingStart.proposal_id,
      cause_event_ids: [xiaoqingStart.event_id],
      perceived_by: ["chr_xiaoqing"],
      log_text: "小晴調整了前進路線。",
    };
    const loserAction = {
      ...xiaoqing.current_action,
      started_tick: loserTick,
      end_tick: loserTick + 20,
      started_event_id: loserEvent.event_id,
    };
    const reroutedAction = {
      ...xiaoqing.current_action,
      path: reroutePath,
      started_tick: rerouteTick,
      end_tick: rerouteTick + 5,
    };
    const eventChainAfterLoser = nextEventChainHash(
      base.eventChainHead,
      loserEvent as unknown as CanonicalJsonValue,
    );
    const synthetic = withStateHash({
      ...base,
      world: {
        ...base.world,
        sim_tick: rerouteTick,
        state_version: base.world.state_version + 2,
        last_event_seq: rerouteSeq,
        characters: base.world.characters.map((character) =>
          character.character_id === "chr_xiaoqing"
            ? { ...character, current_action: reroutedAction }
            : character.character_id === "chr_azhe"
              ? { ...character, current_action: loserAction }
              : character) as WorldState["characters"],
      },
      events: [...base.events, loserEvent, rerouteEvent],
      eventChainHead: nextEventChainHash(
        eventChainAfterLoser,
        rerouteEvent as unknown as CanonicalJsonValue,
      ),
      runtime: {
        ...base.runtime,
        inFlight: {
          ...base.runtime.inFlight,
          chr_xiaoqing: {
            ...xiaoqingRuntime,
            destination: rerouteDestination,
            reservedTile: rerouteDestination,
            pathIndex: 0,
            rerouteAttempted: true,
          },
          chr_azhe: {
            ...xiaoqingRuntime,
            proposalId: null,
            decisionId: null,
            source: "rule",
            reservedObjectIds: [],
            reservedTile: null,
            reservationStartedTick: loserTick,
            pathIndex: 0,
          },
        },
      },
    });
    app.gameDatabase.commitState(runId, synthetic, base.events.length, base.memories.length);
    const save = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "portable claim history" },
      epoch,
    );
    expect(save.response.status).toBe(201);
    const exported = await client.json<SaveSnapshot>("/v1/saves/" + save.body.save_id + "/export");
    expect(exported.body.versions.ruleset_version).toBe("rs_m6.3");
    const loaded = await client.post(
      "/v1/saves/" + save.body.save_id + "/load",
      {},
      epoch,
    );
    expect(loaded.response.status).toBe(200);
    const restored = storedState(app, runId);
    expect(restored.runtime.inFlight["chr_azhe"]).toMatchObject({
      reservedObjectIds: [],
      reservedTile: null,
      reservationStartedTick: loserTick,
      pathIndex: 0,
    });
    expect(restored.runtime.inFlight["chr_xiaoqing"]).toMatchObject({
      destination: rerouteDestination,
      originalDestination: originalPath.at(-1),
      rerouteAttempted: true,
      reservationStartedTick: xiaoqingStart.tick,
      pathIndex: 0,
    });

    const cold = await startServer();
    const rejected = await cold.client.post<ErrorResponse>("/v1/saves/import", exported.body);
    expectError(rejected, "SCHEMA_INVALID", 422);
    expect(rejected.body.error.retryable).toBe(false);
    expect(rejected.body.error.restore_issues).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: "PATH_EVIDENCE_MISSING",
        actor_id: "chr_xiaoqing",
        event_id: xiaoqingStart.event_id,
      }),
    ]));
    expect(runCount(cold.app)).toBe(0);
    expect(saveCount(cold.app)).toBe(0);
  });

  it("loads acceptance 5's saved story after divergence and a full restart", async () => {
    const firstServer = await startServer();
    const { client } = firstServer;
    const { runId, epoch } = await createRun(client, "wld_memory_kitchen");
    const advanced = await client.post(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 2 },
      epoch,
    );
    expect(advanced.response.status).toBe(200);
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const talk: ModelOutput = {
      ...waitOutput(0),
      action_type: "talk_to",
      target_id: "chr_azhe",
      utterance: "我看到外面正在下雨。",
      tone: "warm",
    };
    const committed = await submit(client, runId, epoch, context, proposal(context, "prp_memory000001", talk));
    expect(committed.response.status).toBe(200);
    const azContext = await decision(client, runId, epoch, "chr_azhe");
    const azTalk: ModelOutput = {
      ...talk,
      target_id: "chr_xiaoqing",
      utterance: "我也注意到了，等等記得把窗戶關好。",
      tone: "neutral",
    };
    expect((await submit(client, runId, epoch, azContext, proposal(azContext, "prp_memory000002", azTalk))).response.status).toBe(200);
    const wenContext = await decision(client, runId, epoch, "chr_wenwen");
    const wenTalk: ModelOutput = {
      ...talk,
      target_id: "chr_azhe",
      utterance: "好，我晚一點會再檢查一次欸。",
      tone: "warm",
    };
    expect((await submit(client, runId, epoch, wenContext, proposal(wenContext, "prp_memory000003", wenTalk))).response.status).toBe(200);
    const settled = await client.post<{ events: CommitResult["events"] }>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 5 },
      epoch,
    );
    expect(settled.response.status).toBe(200);
    const stateAtSave = storedState(firstServer.app, runId);
    const expectedContinuation = stateAtSave.pendingDecisions.find((pending) =>
      pending.not_before_tick <= stateAtSave.world.sim_tick &&
      pending.source_event_id !== null &&
      stateAtSave.world.characters.some((character) =>
        character.character_id === pending.actor_id &&
        character.status === "active" &&
        character.current_action?.interruptible !== false));
    expect(expectedContinuation).toBeDefined();
    const saved = await client.post<{ save_id: string }>("/v1/runs/" + runId + "/saves", { label: "重啟前" }, epoch);
    const exportedBefore = await client.json<SaveSnapshot>("/v1/saves/" + saved.body.save_id + "/export");
    expect(exportedBefore.body.memories.some((memory) => memory.epistemic === "witnessed")).toBe(true);
    expect(exportedBefore.body.memories.some((memory) => memory.epistemic === "hearsay")).toBe(true);
    const hashBefore = exportedBefore.body.state.state_hash;
    const countsBefore = Object.fromEntries(exportedBefore.body.profiles.map((profile) => [
      profile.character_id,
      exportedBefore.body.memories.filter((memory) => memory.owner_id === profile.character_id).length,
    ]));
    const eventCountBefore = exportedBefore.body.events.length;
    const priorMemoryId = exportedBefore.body.memories.find((memory) => memory.owner_id === "chr_azhe")?.memory_id;
    expect(priorMemoryId).toBeDefined();

    const divergeAdvance = await client.post(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expect(divergeAdvance.response.status).toBe(200);
    const divergedXiaoqing = await decision(client, runId, epoch, "chr_xiaoqing");
    const laterXiaoqingTalk: ModelOutput = {
      ...talk,
      utterance: "雨好像變小了，我等等去看看陽台。",
    };
    expect((await submit(
      client,
      runId,
      epoch,
      divergedXiaoqing,
      proposal(divergedXiaoqing, "prp_diverged0001", laterXiaoqingTalk),
    )).response.status).toBe(200);
    const divergedAzhe = await decision(client, runId, epoch, "chr_azhe");
    const laterAzheTalk: ModelOutput = {
      ...azTalk,
      utterance: "好，我先去確認廚房那邊的窗戶。",
    };
    expect((await submit(
      client,
      runId,
      epoch,
      divergedAzhe,
      proposal(divergedAzhe, "prp_diverged0002", laterAzheTalk),
    )).response.status).toBe(200);
    const diverged = await client.json<{
      state_hash: string;
      event_count: number;
      memory_counts: Record<string, number>;
    }>("/v1/runs/" + runId);
    expect(diverged.body.state_hash).not.toBe(hashBefore);
    expect(diverged.body.event_count).toBeGreaterThan(eventCountBefore);
    expect(diverged.body.memory_counts).not.toEqual(countsBefore);
    expect(Object.keys(countsBefore).some((characterId) =>
      (diverged.body.memory_counts[characterId] ?? 0) > (countsBefore[characterId] ?? 0))).toBe(true);

    await firstServer.app.close();
    const secondServer = await startServer({}, firstServer.databasePath);
    const restartedClient = secondServer.client;
    const sessionCookie = client.sessionCookie();
    if (sessionCookie === undefined) throw new Error("Expected an anonymous session cookie.");
    restartedClient.useSessionCookie(sessionCookie);
    const beforeLoad = await restartedClient.json<{
      state_hash: string;
      event_count: number;
      memory_counts: Record<string, number>;
    }>("/v1/runs/" + runId);
    expect(beforeLoad.body).toEqual(diverged.body);

    const claimed = await restartedClient.post<{ run_lock_epoch: number }>("/v1/runs/" + runId + "/claim", {});
    const loaded = await restartedClient.post<{
      run_id: string;
      state_version: number;
      sim_tick: number;
      state_hash: string;
      event_count: number;
    }>("/v1/saves/" + saved.body.save_id + "/load", {}, claimed.body.run_lock_epoch);
    expect(loaded.response.status).toBe(200);
    expect(loaded.body).toMatchObject({
      run_id: runId,
      state_version: exportedBefore.body.state.state_version,
      sim_tick: exportedBefore.body.state.sim_tick,
      state_hash: hashBefore,
      event_count: eventCountBefore,
    });
    const restored = await restartedClient.json<{
      state_hash: string;
      event_count: number;
      memory_counts: Record<string, number>;
    }>("/v1/runs/" + runId);
    expect(restored.body.state_hash).toBe(hashBefore);
    expect(restored.body.event_count).toBe(eventCountBefore);
    expect(restored.body.memory_counts).toEqual(countsBefore);
    expect(restored.body.state_hash).not.toBe(diverged.body.state_hash);
    expect(restored.body.event_count).not.toBe(diverged.body.event_count);
    expect(restored.body.memory_counts).not.toEqual(diverged.body.memory_counts);

    if (expectedContinuation === undefined || expectedContinuation.source_event_id === null) {
      throw new Error("Expected a committed continuation cause at the save boundary.");
    }
    const restoredEngine = storedState(secondServer.app, runId);
    expect(restoredEngine.pendingDecisions).toContainEqual(expectedContinuation);
    const actorBeforeContinue = restoredEngine.world.characters.find((character) =>
      character.character_id === expectedContinuation.actor_id);
    const opened = await restartedClient.post<DecisionContext>(
      "/v1/runs/" + runId + "/decisions",
      {
        schema_version: "cog.v1",
        actor_id: expectedContinuation.actor_id,
        kind: "character_action",
      },
      claimed.body.run_lock_epoch,
    );
    expect(opened.response.status).toBe(201);
    expect(opened.body.trigger).toEqual({
      reason: expectedContinuation.reason,
      source_event_id: expectedContinuation.source_event_id,
    });
    expect(opened.body.memories.map((memory) => memory.memory_id)).toContain(priorMemoryId);

    const eventCountBeforeContinue = secondServer.app.gameDatabase.eventCount(runId);
    expect(eventCountBeforeContinue).toBe(eventCountBefore);
    const continued = await submit(
      restartedClient,
      runId,
      claimed.body.run_lock_epoch,
      opened.body,
      proposal(opened.body, "prp_afterrestart1", waitOutput(1)),
    );
    expect(continued.response.status).toBe(200);
    expect(continued.body.run_id).toBe(runId);
    const expectedEventKinds = actorBeforeContinue?.current_action === null
      ? [["action_started", "model"]]
      : [["action_interrupted", "rule"], ["action_started", "model"]];
    expect(continued.body.events.map((event) => [event.type, event.source])).toEqual(expectedEventKinds);
    expect(continued.body.events[0]?.seq).toBe(eventCountBefore + 1);
    const continuedStart = continued.body.events.find((event) => event.type === "action_started");
    expect(continuedStart).toMatchObject({
      actor_id: expectedContinuation.actor_id,
      decision_id: opened.body.decision_id,
      cause_event_ids: [expectedContinuation.source_event_id],
      payload: { action_type: "wait", target_id: "none" },
    });
    expect(secondServer.app.gameDatabase.eventCount(runId)).toBe(
      eventCountBefore + continued.body.events.length,
    );
  });

  it("restores a reply wait across restart, protects it through its deadline, then resumes rules", async () => {
    const firstServer = await startServer();
    const { runId, epoch } = await createRun(firstServer.client, "wld_m6_restart_reply_wait");
    const positioned = await firstServer.client.post(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 2 },
      epoch,
    );
    expect(positioned.response.status).toBe(200);
    const speakerId = "chr_xiaoqing";
    const starter = queueDramatic(firstServer.app, runId, speakerId);
    const triggered = storedState(firstServer.app, runId);
    const issued = issueDecision(triggered, {
      actorId: speakerId,
      decisionId: "dec_replywait001",
      turnId: 1,
      leaseExpiresAt: "2030-01-01T00:00:00Z",
      trigger: starter,
    });
    const started = apply(
      issued.newState,
      proposal(issued.context, "prp_replywaitstart", {
        ...waitOutput(0),
        action_type: "talk_to",
        target_id: "chr_azhe",
        utterance: "你等一下會回答嗎？",
        tone: "warm",
        intent: "等待回答",
      }),
      new SeededRng("restart-reply-wait-start"),
    );
    expect(started.ok, JSON.stringify(started.ok ? null : started.error)).toBe(true);
    if (!started.ok) return;
    const completed = advance(
      started.newState,
      30,
      new SeededRng(started.newState.world.rng_state),
      { stopWhen: (state) => state.runtime.awaitingReply?.[speakerId] !== undefined },
    ).newState;
    const causeEventId = completed.runtime.awaitingReply?.[speakerId]?.sourceEventId;
    if (causeEventId === undefined) throw new Error("Expected a committed reply-wait completion.");
    firstServer.app.gameDatabase.commitState(
      runId,
      completed,
      triggered.events.length,
      triggered.memories.length,
    );
    const base = storedState(firstServer.app, runId);
    const untilTick = base.world.sim_tick + 3;
    const waiting = withStateHash({
      ...base,
      world: {
        ...base.world,
        characters: base.world.characters.map((character) =>
          character.character_id === speakerId
            ? character
            : { ...character, status: "asleep" as const }) as WorldState["characters"],
      },
      pendingDecisions: base.pendingDecisions.filter((pending) =>
        pending.source_event_id !== causeEventId),
      runtime: {
        ...base.runtime,
        awaitingReply: {
          [speakerId]: { untilTick, sourceEventId: causeEventId },
        },
      },
    });
    firstServer.app.gameDatabase.commitState(
      runId,
      waiting,
      base.events.length,
      base.memories.length,
    );
    const saved = await firstServer.client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "restart reply deadline" },
      epoch,
    );
    expect(saved.response.status).toBe(201);

    const sessionCookie = firstServer.client.sessionCookie();
    if (sessionCookie === undefined) throw new Error("Expected an anonymous session cookie.");
    await firstServer.app.close();
    const restarted = await startServer({}, firstServer.databasePath);
    restarted.client.useSessionCookie(sessionCookie);
    const claimed = await restarted.client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + runId + "/claim",
      {},
    );
    expect(claimed.response.status).toBe(200);
    const loaded = await restarted.client.post(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      claimed.body.run_lock_epoch,
    );
    expect(loaded.response.status).toBe(200);

    const restored = storedState(restarted.app, runId);
    expect(restored.runtime.awaitingReply?.[speakerId]).toEqual({
      untilTick,
      sourceEventId: causeEventId,
    });
    expect(Object.values(restored.runtime.awaitingReply ?? {})).not.toHaveLength(0);

    const protectedAdvance = await restarted.client.post<{
      events: CommitResult["events"];
      sim_tick: number;
    }>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      claimed.body.run_lock_epoch,
    );
    expect(protectedAdvance.response.status).toBe(200);
    expect(protectedAdvance.body.events).toHaveLength(0);
    expect(protectedAdvance.body.sim_tick).toBe(restored.world.sim_tick + 1);
    expect(storedState(restarted.app, runId).runtime.awaitingReply?.[speakerId])
      .toEqual({ untilTick, sourceEventId: causeEventId });

    const reachedDeadline = await restarted.client.post<{
      pending_decisions: PendingDecision[];
      sim_tick: number;
    }>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: untilTick - protectedAdvance.body.sim_tick },
      claimed.body.run_lock_epoch,
    );
    expect(reachedDeadline.response.status).toBe(200);
    expect(reachedDeadline.body.sim_tick).toBe(untilTick);
    expect(reachedDeadline.body.pending_decisions).toContainEqual({
      actor_id: speakerId,
      reason: "plan_complete",
      source_event_id: causeEventId,
      not_before_tick: untilTick,
    });
    expect(storedState(restarted.app, runId).runtime.awaitingReply?.[speakerId]).toBeUndefined();

    const resumed = await decision(
      restarted.client,
      runId,
      claimed.body.run_lock_epoch,
      speakerId,
    );
    expect(resumed.trigger).toEqual({
      reason: "plan_complete",
      source_event_id: causeEventId,
    });
    const resolved = await submit(
      restarted.client,
      runId,
      claimed.body.run_lock_epoch,
      resumed,
      proposal(resumed, "prp_replyresume01", waitOutput(1)),
    );
    expect(resolved.response.status).toBe(200);

    const afterDeadline = await restarted.client.post<{ events: CommitResult["events"] }>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      claimed.body.run_lock_epoch,
    );
    expect(afterDeadline.response.status).toBe(200);
    expect(afterDeadline.body.events.length).toBeGreaterThan(0);
    const ruleStarts = new Set(afterDeadline.body.events
      .filter((event) => event.type === "action_started" && event.source === "rule")
      .map((event) => event.event_id));
    expect(ruleStarts.size).toBeGreaterThan(0);
    expect(afterDeadline.body.events.every((event) =>
      (event.type === "action_started" && event.source === "rule") ||
      (event.type === "environment_event" &&
        event.payload["kind"] === "movement_timing" &&
        event.cause_event_ids.some((eventId) => ruleStarts.has(eventId))) ||
      event.decision_id === resumed.decision_id)).toBe(true);
  });

  it("rejects tampered and lossy saves without writes, and verifies every event hash", async () => {
    const { app, client } = await startServer();
    const { runId, epoch } = await createRun(client);
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    await submit(client, runId, epoch, context, proposal(context, "prp_chain0000001"));
    const saved = await client.post<{ save_id: string }>("/v1/runs/" + runId + "/saves", { label: "雜湊鏈" }, epoch);
    const exported = await client.json<SaveSnapshot>("/v1/saves/" + saved.body.save_id + "/export");
    let head = EMPTY_EVENT_CHAIN_HASH;
    for (const event of exported.body.events) {
      head = nextEventChainHash(head, event as unknown as CanonicalJsonValue);
    }
    expect(head).toBe(exported.body.event_chain_head);

    const unsupportedRules = structuredClone(exported.body);
    unsupportedRules.versions.ruleset_version = "rs_future.99";
    const unsupportedTarget = await startServer();
    const unsupported = await unsupportedTarget.client.post<ErrorResponse>("/v1/saves/import", unsupportedRules);
    expectError(unsupported, "VERSION_UNSUPPORTED", 400);
    expect(runCount(unsupportedTarget.app)).toBe(0);
    expect(saveCount(unsupportedTarget.app)).toBe(0);

    const tampered = structuredClone(exported.body);
    const firstEvent = tampered.events[0];
    if (firstEvent === undefined) throw new Error("Expected a committed event.");
    firstEvent.log_text += "內容已改";
    const tamperedTarget = await startServer();
    const rejected = await tamperedTarget.client.post<ErrorResponse>("/v1/saves/import", tampered);
    expectError(rejected, "SCHEMA_INVALID", 422);
    expect(runCount(tamperedTarget.app)).toBe(0);
    expect(saveCount(tamperedTarget.app)).toBe(0);

    app.gameDatabase.raw.prepare("UPDATE saves SET snapshot_json = ? WHERE save_id = ?")
      .run(JSON.stringify(tampered), saved.body.save_id);
    const rejectedLoad = await client.post<ErrorResponse>(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      epoch,
    );
    expectError(rejectedLoad, "SCHEMA_INVALID", 422);

    const cold = await startServer();
    const imported = await cold.client.post<ErrorResponse>("/v1/saves/import", exported.body);
    expectError(imported, "SCHEMA_INVALID", 422);
    expect(imported.body.error.restore_issues).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: "PATH_EVIDENCE_MISSING",
        actor_id: "chr_xiaoqing",
        event_id: exported.body.state.characters.find((character) =>
          character.character_id === "chr_xiaoqing")?.current_action?.started_event_id,
      }),
    ]));
    expect(runCount(cold.app)).toBe(0);
    expect(saveCount(cold.app)).toBe(0);
  });

  it("keeps an addressed trigger queued through sleep, opens no busy lease or fallback, then issues it once", async () => {
    const { app, client } = await startServer({ decisionGraceTicks: 5 });
    const { runId, epoch } = await createRun(client, "wld_m2e_sleep_queue");
    const addressed = queueAddressed(app, runId);
    const sleepTrigger = queueDramatic(app, runId, "chr_xiaoqing", "perceived_event");
    const base = storedState(app, runId);
    const isolated = withStateHash({
      ...base,
      world: {
        ...base.world,
        characters: base.world.characters.map((character) =>
          character.character_id === "chr_xiaoqing"
            ? character
            : { ...character, status: "away" as const }) as WorldState["characters"],
      },
    });
    const sleepLease = issueDecision(isolated, {
      actorId: "chr_xiaoqing",
      decisionId: "dec_m2esleep001",
      turnId: 1,
      leaseExpiresAt: "2030-01-01T00:00:00.000Z",
      trigger: sleepTrigger,
    });
    const slept = apply(
      sleepLease.newState,
      proposal(sleepLease.context, "prp_m2esleep001", {
        ...waitOutput(0),
        action_type: "interact_with",
        target_id: "obj_bed_xiaoqing",
        affordance_id: "aff_sleep_xiaoqing",
      }),
      new SeededRng("m2e-server-sleep"),
    );
    expect(slept.ok).toBe(true);
    if (!slept.ok) return;
    const endTick = slept.newState.world.characters.find((character) =>
      character.character_id === "chr_xiaoqing")?.current_action?.end_tick;
    expect(slept.newState.pendingDecisions).toEqual([{
      ...addressed,
      not_before_tick: endTick,
    }]);
    app.gameDatabase.commitState(
      runId,
      slept.newState,
      base.events.length,
      base.memories.length,
    );

    const busy = await client.post<unknown>("/v1/runs/" + runId + "/decisions", {
      schema_version: "cog.v1",
      actor_id: "chr_xiaoqing",
      kind: "character_action",
    }, epoch);
    expect(busy.response.status).toBe(204);
    const busyLeaseCount = app.gameDatabase.raw.prepare(
      "SELECT COUNT(*) AS count FROM decisions WHERE run_id = ? AND actor_id = ? AND status = 'open'",
    ).get(runId, "chr_xiaoqing") as { count: number };
    expect(busyLeaseCount.count).toBe(0);

    const beforeWake = await client.post<{
      sim_tick: number;
      pending_decisions: PendingDecision[];
    }>("/v1/runs/" + runId + "/advance", {
      schema_version: "cog.v1",
      max_ticks: 119,
    }, epoch);
    expect(beforeWake.response.status).toBe(200);
    expect(beforeWake.body.pending_decisions.some((pending) =>
      pending.actor_id === "chr_xiaoqing")).toBe(false);
    expect(storedState(app, runId).events.some((event) =>
      event.actor_id === "chr_xiaoqing" && event.source === "fallback")).toBe(false);

    const woke = await client.post<{
      sim_tick: number;
      pending_decisions: PendingDecision[];
    }>("/v1/runs/" + runId + "/advance", {
      schema_version: "cog.v1",
      max_ticks: 1,
    }, epoch);
    expect(woke.response.status, JSON.stringify(woke.body)).toBe(200);
    expect(woke.body.sim_tick).toBe(endTick);
    expect(woke.body.pending_decisions).toContainEqual({
      ...addressed,
      not_before_tick: endTick,
    });

    const afterWake = await decision(client, runId, epoch, "chr_xiaoqing");
    expect(afterWake.trigger).toEqual({
      reason: "addressed",
      source_event_id: addressed.source_event_id,
    });
    const sameLease = await decision(client, runId, epoch, "chr_xiaoqing");
    expect(sameLease.decision_id).toBe(afterWake.decision_id);
    const leaseCount = app.gameDatabase.raw.prepare(
      "SELECT COUNT(*) AS count FROM decisions WHERE run_id = ? AND actor_id = ? AND status = 'open'",
    ).get(runId, "chr_xiaoqing") as { count: number };
    expect(leaseCount.count).toBe(1);
    expect(storedState(app, runId).pendingDecisions.some((pending) =>
      pending.actor_id === "chr_xiaoqing" && pending.reason === "addressed")).toBe(false);

    const committed = await submit(
      client,
      runId,
      epoch,
      afterWake,
      proposal(afterWake, "prp_m2eafterwake", waitOutput(1)),
    );
    expect(committed.response.status).toBe(200);
    const continued = await client.post<{ sim_tick: number }>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 2 },
      epoch,
    );
    expect(continued.response.status).toBe(200);
    expect(continued.body.sim_tick).toBe(woke.body.sim_tick + 2);
  });

  it.each(["asleep", "away"] as const)(
    "does not issue a lease or fallback for a %s actor without a current action",
    async (status) => {
      const { app, client } = await startServer();
      const { runId, epoch } = await createRun(client, "wld_m2e_" + status);
      const cause = queueAddressed(app, runId, "chr_xiaoqing");
      const base = storedState(app, runId);
      const unavailable = withStateHash({
        ...base,
        world: {
          ...base.world,
          characters: base.world.characters.map((character) =>
            character.character_id === "chr_xiaoqing"
              ? { ...character, status, current_action: null }
              : character) as WorldState["characters"],
        },
      });
      app.gameDatabase.commitState(
        runId,
        unavailable,
        base.events.length,
        base.memories.length,
      );

      const opened = await client.post<unknown>("/v1/runs/" + runId + "/decisions", {
        schema_version: "cog.v1",
        actor_id: "chr_xiaoqing",
        kind: "character_action",
      }, epoch);
      expect(opened.response.status).toBe(204);
      expect(storedState(app, runId).events.some((event) =>
        event.event_id === cause.source_event_id)).toBe(true);
      expect(storedState(app, runId).pendingDecisions).toContainEqual(cause);
      const rows = app.gameDatabase.raw.prepare(
        "SELECT COUNT(*) AS count FROM decisions WHERE run_id = ? AND actor_id = ?",
      ).get(runId, "chr_xiaoqing") as { count: number };
      expect(rows.count).toBe(0);
      expect(storedState(app, runId).events.some((event) =>
        event.actor_id === "chr_xiaoqing" && event.source === "fallback")).toBe(false);
    },
  );

  it("validates the paid decision negotiation request and response with generated contracts", async () => {
    const { app, client } = await startServer({ semanticAttemptLimit: 3 });
    const { runId, epoch } = await createRun(client, "wld_contract_decision");
    queueDramatic(app, runId, "chr_xiaoqing");
    const request = {
      schema_version: "cog.v1",
      actor_id: "chr_xiaoqing",
      kind: "character_action",
    };
    expect(validateContract("DecisionRequest", request)).toBe(true);
    const opened = await client.json<DecisionContext>("/v1/runs/" + runId + "/decisions", {
      method: "POST",
      body: JSON.stringify(request),
      headers: {
        "content-type": "application/json",
        "x-run-lock-epoch": String(epoch),
        "x-cog-paid-dispatch": "1",
      },
    });
    expect(opened.response.status).toBe(201);
    expect(opened.response.headers.get("x-cog-paid-dispatch")).toBe("1");
    let sourceEventChainHash = EMPTY_EVENT_CHAIN_HASH;
    for (const event of storedState(app, runId).events) {
      sourceEventChainHash = nextEventChainHash(
        sourceEventChainHash,
        event as unknown as CanonicalJsonValue,
      );
      if (event.event_id === opened.body.trigger.source_event_id) break;
    }
    const timeline = app.gameDatabase.raw.prepare(
      "SELECT timeline_id FROM runs WHERE run_id = ?",
    ).get(runId) as { timeline_id: string };
    expect(opened.response.headers.get("x-cog-cause-id")).toBe(
      "sha256:" + sha256(canonicalJson({
        original_run_id: runId,
        source_timeline_id: timeline.timeline_id,
        source_event_chain_hash: sourceEventChainHash,
        actor_id: opened.body.actor_id,
        reason: opened.body.trigger.reason,
      })),
    );
    expect(validateContract("DecisionContext", opened.body)).toBe(true);
  });

  it("validates GET budget as a generated BudgetReport", async () => {
    const { client } = await startServer();
    const { runId } = await createRun(client, "wld_contract_budget_get");
    const report = await client.json<BudgetReport>("/v1/runs/" + runId + "/budget");
    expect(report.response.status).toBe(200);
    expect(validateContract("BudgetReport", report.body)).toBe(true);
    expect(report.body.thresholds).toEqual({
      warning_limits: [],
      exhausted_limits: [],
      hard_stopped: false,
      awaiting_resume: false,
      waiting_for_settlement: false,
    });
  });

  it("validates budget limits PUT request and response with generated contracts", async () => {
    const { client } = await startServer();
    const { runId, epoch } = await createRun(client, "wld_contract_budget_limits");
    const request = {
      schema_version: "cog.v1",
      max_calls: 5,
      max_usd: 0.5,
      max_tokens: 2_000_000,
    };
    expect(validateContract("BudgetLimitsRequest", request)).toBe(true);
    const response = await client.put<BudgetLimitsResponse>(
      "/v1/runs/" + runId + "/budget/limits",
      request,
      epoch,
    );
    expect(response.response.status).toBe(200);
    expect(validateContract("BudgetLimitsResponse", response.body)).toBe(true);
  });

  it("validates paid permit PUT request and response with generated contracts", async () => {
    const { client } = await startServer({
      semanticAttemptLimit: 3,
      leaseSeconds: 3_600,
    });
    const { runId, epoch } = await createRun(client, "wld_contract_budget_permit");
    const { context, causeId } = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const request = await negotiatedPermitBody(context, causeId);
    expect(validateContract("BudgetPermitRequest", request)).toBe(true);
    const response = await client.put<BudgetPermitResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-contract-permit",
      request,
      epoch,
    );
    expect(response.response.status).toBe(200);
    expect(response.body.dispatch_authorized).toBe(true);
    expect(validateContract("BudgetPermitResponse", response.body)).toBe(true);
  });

  it("validates owner-only settlement PUT request and response with generated contracts", async () => {
    const { client } = await startServer({
      semanticAttemptLimit: 3,
      leaseSeconds: 3_600,
    });
    const { runId, epoch } = await createRun(client, "wld_contract_budget_settlement");
    const { context, causeId } = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const permitRequest = await negotiatedPermitBody(context, causeId);
    const permitDispatch = permitRequest["dispatch"] as Record<string, unknown>;
    const digest = permitDispatch["body_digest"] as string;
    const permit = await client.put<BudgetPermitResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-contract-settle",
      permitRequest,
      epoch,
    );
    expect(permit.response.status).toBe(200);
    const request = {
      schema_version: "cog.v1",
      status: "settled",
      receipt: {
        body_digest: digest,
        provider_response_id: "msg_contract_settle",
        outcome: "complete",
      },
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
    };
    expect(validateContract("BudgetSettlementRequest", request)).toBe(true);
    const takeover = await client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + runId + "/claim",
      {},
    );
    expect(takeover.response.status).toBe(200);
    const response = await client.put<BudgetSettlementResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-contract-settle/settlement",
      request,
    );
    expect(response.response.status).toBe(200);
    expect(validateContract("BudgetSettlementResponse", response.body)).toBe(true);
  });

  it("validates budget resume response with the generated BudgetLimitsResponse", async () => {
    const { client } = await startServer();
    const { runId, epoch } = await createRun(client, "wld_contract_budget_resume");
    const zero = await client.put<BudgetLimitsResponse>(
      "/v1/runs/" + runId + "/budget/limits",
      {
        schema_version: "cog.v1",
        max_calls: 0,
        max_usd: 0.5,
        max_tokens: 2_000_000,
      },
      epoch,
    );
    expect(zero.body.thresholds?.hard_stopped).toBe(true);
    const raised = await client.put<BudgetLimitsResponse>(
      "/v1/runs/" + runId + "/budget/limits",
      {
        schema_version: "cog.v1",
        max_calls: 5,
        max_usd: 0.5,
        max_tokens: 2_000_000,
      },
      epoch,
    );
    expect(raised.body.thresholds).toMatchObject({
      hard_stopped: false,
      awaiting_resume: true,
    });
    const resumed = await client.post<BudgetLimitsResponse>(
      "/v1/runs/" + runId + "/budget/resume",
      {},
      epoch,
    );
    expect(resumed.response.status).toBe(200);
    expect(validateContract("BudgetLimitsResponse", resumed.body)).toBe(true);
    expect(resumed.body.thresholds).toMatchObject({
      hard_stopped: false,
      awaiting_resume: false,
      waiting_for_settlement: false,
    });
  });

  it("warns on the fourth of five calls, sends the fifth, and refuses the sixth", async () => {
    const { app, client } = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 5, maxUsd: 10, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_budget_five_calls");
    const contexts = [
      await decision(client, runId, epoch, "chr_xiaoqing"),
      await decision(client, runId, epoch, "chr_azhe"),
    ];
    const requestFor = (call: number) => ({
      schema_version: "cog.v1" as const,
      decision_id: contexts[call <= 3 ? 0 : 1]!.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
    });
    let fourth: BudgetPermitResponse | undefined;
    let fifth: BudgetPermitResponse | undefined;
    for (let call = 1; call <= 5; call += 1) {
      const response = await client.put<BudgetPermitResponse>(
        "/v1/runs/" + runId + "/budget/requests/req-five-" + String(call).padStart(3, "0"),
        requestFor(call),
        epoch,
      );
      expect(response.response.status).toBe(200);
      expect(response.body.dispatch_authorized).toBe(true);
      if (call === 4) fourth = response.body;
      if (call === 5) fifth = response.body;
    }
    expect(fourth?.budget.thresholds?.warning_limits).toContain("calls");
    expect(fourth?.budget.thresholds?.hard_stopped).toBe(false);
    expect(fifth?.budget.thresholds).toMatchObject({
      exhausted_limits: ["calls"],
      hard_stopped: true,
      awaiting_resume: true,
    });
    const sixth = await client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-five-006",
      requestFor(6),
      epoch,
    );
    expectError(sixth, "RUN_BUDGET_EXHAUSTED", 429);
    expect(sixth.body.error.budget_failure).toEqual({
      reason: "exhausted",
      blocked_by: ["calls"],
    });
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(5);
  });

  it("warns at 80% USD using settled plus reserved spend", async () => {
    const { app, client } = await startServer({ leaseSeconds: 3_600 });
    const { runId, epoch } = await createRun(client, "wld_budget_usd_warning");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const authorization = authoritativeReservation(context);
    app.gameDatabase.raw.prepare(
      "UPDATE run_budgets SET max_usd_nanos = ? WHERE run_id = ?",
    ).run(Math.floor(authorization.reservedUsdNanos * 5 / 4), runId);
    const permit = await client.put<BudgetPermitResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-usd-warning",
      {
        schema_version: "cog.v1",
        decision_id: context.decision_id,
        model: "claude-haiku-5-5",
        price_table_version: "anthropic-2026-12-05",
        input_tokens_upper_bound: 1,
        max_output_tokens: 1,
      },
      epoch,
    );
    expect(permit.response.status).toBe(200);
    expect(permit.body.budget.used).toMatchObject({
      settled_usd: 0,
      reserved_usd: authorization.reservedUsdNanos / 1_000_000_000,
    });
    expect(permit.body.budget.thresholds?.warning_limits).toContain("usd");
    expect(permit.body.budget.thresholds?.hard_stopped).toBe(false);
  });

  it.each([
    {
      label: "USD",
      dimension: "usd" as const,
      limits: { maxUsdNanos: 20_000, maxTokens: 1_000_000 },
    },
    {
      label: "token",
      dimension: "tokens" as const,
      limits: { maxUsdNanos: 1_000_000_000, maxTokens: 120 },
    },
  ])("hard-stops with the named $label dimension before other limits", async ({ dimension, limits }) => {
    const { app, client } = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 10, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_budget_first_" + dimension);
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const permitBody = {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
    };
    const path = "/v1/runs/" + runId + "/budget/requests/req-first-" + dimension;
    expect((await client.put(path, permitBody, epoch)).response.status).toBe(200);
    app.gameDatabase.raw.prepare(
      "UPDATE run_budgets SET max_usd_nanos = ?, max_tokens = ? WHERE run_id = ?",
    ).run(limits.maxUsdNanos, limits.maxTokens, runId);
    const settled = await client.put<BudgetSettlementResponse>(
      path + "/settlement",
      {
        schema_version: "cog.v1",
        status: "settled",
        input_tokens: 100,
        output_tokens: 20,
        cache_read_input_tokens: 0,
        cache_write_input_tokens: 0,
      },
    );
    expect(settled.response.status).toBe(200);
    expect(settled.body.budget.thresholds).toMatchObject({
      exhausted_limits: [dimension],
      hard_stopped: true,
      awaiting_resume: true,
    });
    const refused = await client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-after-" + dimension,
      permitBody,
      epoch,
    );
    expectError(refused, "RUN_BUDGET_EXHAUSTED", 429);
    expect(refused.body.error.budget_failure).toEqual({
      reason: "exhausted",
      blocked_by: [dimension],
    });
  });

  it("freezes a hard-stopped run while save/export work, then resumes only after an explicit resume", async () => {
    const { client } = await startServer();
    const { runId, epoch } = await createRun(client, "wld_budget_hard_stop_resume");
    const before = await client.json<{ sim_tick: number; state_version: number; state_hash: string }>(
      "/v1/runs/" + runId,
    );
    const zero = await client.put<BudgetLimitsResponse>(
      "/v1/runs/" + runId + "/budget/limits",
      {
        schema_version: "cog.v1",
        max_calls: 0,
        max_usd: 0.5,
        max_tokens: 2_000_000,
      },
      epoch,
    );
    expect(zero.body.thresholds).toMatchObject({
      exhausted_limits: ["calls"],
      hard_stopped: true,
      awaiting_resume: true,
    });
    const stopped = await client.post<AdvanceResponse>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expect(stopped.body).toMatchObject({
      stopped_by: "budget",
      sim_tick: before.body.sim_tick,
      state_version: before.body.state_version,
      state_hash: before.body.state_hash,
      events: [],
    });
    const save = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "hard stop remains saveable" },
      epoch,
    );
    expect(save.response.status).toBe(201);
    const exported = await client.json<SaveSnapshot>(
      "/v1/saves/" + save.body.save_id + "/export?format=portable",
    );
    expect(exported.response.status).toBe(200);
    expect(exported.body.run_id).toBe(runId);

    const raised = await client.put<BudgetLimitsResponse>(
      "/v1/runs/" + runId + "/budget/limits",
      {
        schema_version: "cog.v1",
        max_calls: 5,
        max_usd: 0.5,
        max_tokens: 2_000_000,
      },
      epoch,
    );
    expect(raised.body.thresholds).toMatchObject({
      hard_stopped: false,
      awaiting_resume: true,
    });
    const stillStopped = await client.post<AdvanceResponse>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expect(stillStopped.body.stopped_by).toBe("budget");
    const resumed = await client.post<BudgetLimitsResponse>(
      "/v1/runs/" + runId + "/budget/resume",
      {},
      epoch,
    );
    expect(resumed.body.thresholds?.awaiting_resume).toBe(false);
    const advanced = await client.post<AdvanceResponse>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expect(advanced.response.status).toBe(200);
    expect(advanced.body.stopped_by).not.toBe("budget");
    expect(advanced.body.sim_tick).toBeGreaterThan(before.body.sim_tick);
  });

  it("revokes an existing paid lease with 204 when the budget becomes zero", async () => {
    const { app, client } = await startServer({ leaseSeconds: 3_600 });
    const { runId, epoch } = await createRun(client, "wld_budget_zero_revokes");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    expect(app.gameDatabase.getOpenDecision(runId, context.actor_id)).toBeDefined();
    await client.put(
      "/v1/runs/" + runId + "/budget/limits",
      {
        schema_version: "cog.v1",
        max_calls: 0,
        max_usd: 0.5,
        max_tokens: 2_000_000,
      },
      epoch,
    );
    const revoked = await client.post(
      "/v1/runs/" + runId + "/decisions",
      {
        schema_version: "cog.v1",
        actor_id: context.actor_id,
        kind: "character_action",
      },
      epoch,
    );
    expect(revoked.response.status).toBe(204);
    expect(app.gameDatabase.getOpenDecision(runId, context.actor_id)).toBeUndefined();
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(0);
  });

  it("atomically caps a run at 400 permits per rolling 30 minutes", async () => {
    let now = Date.parse("2026-12-06T00:00:00.000Z");
    const clock: ServerClock = { now: () => new Date(now) };
    const { app, client } = await startServer({
      clock,
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 600, maxUsd: 1_000, maxTokens: 100_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_rate_cap_atomic");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const body = {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
      request_variant: "initial",
      retry_of_request_id: null,
    };
    const basePath = "/v1/runs/" + runId + "/budget/requests/req-rate-cap-base";
    const basePermit = await client.put<Record<string, unknown>>(basePath, body, epoch);
    expect(basePermit.response.status).toBe(200);
    seedHistoricalPermits(
      app,
      runId,
      context.decision_id,
      "req-rate-cap-base",
      398,
      new Date(now).toISOString(),
      "cap",
    );
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(399);
    const beforeRace = app.gameDatabase.budgetStatus(runId);
    const authorization = authoritativeReservation(context);

    const [left, right] = await Promise.all([
      client.put<Record<string, unknown> | ErrorResponse>(
        "/v1/runs/" + runId + "/budget/requests/req-rate-cap-left",
        body,
        epoch,
      ),
      client.put<Record<string, unknown> | ErrorResponse>(
        "/v1/runs/" + runId + "/budget/requests/req-rate-cap-right",
        body,
        epoch,
      ),
    ]);
    expect([left.response.status, right.response.status].sort()).toEqual([200, 429]);
    const winner = left.response.status === 200 ? left : right;
    const refused = left.response.status === 429 ? left : right;
    const winnerId = left.response.status === 200 ? "req-rate-cap-left" : "req-rate-cap-right";
    const refusedId = left.response.status === 429 ? "req-rate-cap-left" : "req-rate-cap-right";
    expect((winner.body as Record<string, unknown>)["dispatch_authorized"]).toBe(true);
    expect((refused.body as ErrorResponse).error).toMatchObject({
      code: "RATE_LIMITED",
      http_status: 429,
      retryable: true,
      retry_hint: {
        kind: "wait_and_retry",
        retry_after_ms: 30 * 60 * 1_000,
      },
    });
    expect((refused.body as ErrorResponse).error.violations).toContainEqual(
      expect.objectContaining({ detail: "model_call_rate_cap_400_per_30_minutes" }),
    );
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(400);
    const afterRace = app.gameDatabase.budgetStatus(runId);
    expect(afterRace.usedCalls).toBe(400);
    expect(afterRace.usedCalls - beforeRace.usedCalls).toBe(1);
    expect(afterRace.reservedUsdNanos - beforeRace.reservedUsdNanos)
      .toBe(authorization.reservedUsdNanos);

    const replay = await client.put<Record<string, unknown>>(
      "/v1/runs/" + runId + "/budget/requests/" + winnerId,
      body,
      epoch,
    );
    expect(replay.response.status).toBe(200);
    expect(replay.body).toMatchObject({
      status: "dispatch_claimed",
      dispatch_authorized: false,
    });
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(400);
    expect(app.gameDatabase.budgetStatus(runId)).toEqual(afterRace);

    now += 30 * 60 * 1_000;
    const afterBoundary = await client.put<Record<string, unknown>>(
      "/v1/runs/" + runId + "/budget/requests/" + refusedId,
      body,
      epoch,
    );
    expect(afterBoundary.response.status).toBe(200);
    expect(afterBoundary.body["dispatch_authorized"]).toBe(true);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(401);
  });

  it("applies the rolling 400-permit cap across runs owned by the same player", async () => {
    let now = Date.parse("2026-12-06T00:00:00.000Z");
    const clock: ServerClock = { now: () => new Date(now) };
    const { app, client } = await startServer({
      clock,
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 600, maxUsd: 1_000, maxTokens: 100_000_000 },
    });
    const firstRun = await createRun(client, "wld_household_cap_first");
    const firstContext = await decision(
      client,
      firstRun.runId,
      firstRun.epoch,
      "chr_xiaoqing",
    );
    const bodyFor = (decisionId: string) => ({
      schema_version: "cog.v1",
      decision_id: decisionId,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
    });
    const firstRequestId = "req-household-cap-base";
    expect((await client.put(
      "/v1/runs/" + firstRun.runId + "/budget/requests/" + firstRequestId,
      bodyFor(firstContext.decision_id),
      firstRun.epoch,
    )).response.status).toBe(200);
    seedHistoricalPermits(
      app,
      firstRun.runId,
      firstContext.decision_id,
      firstRequestId,
      399,
      new Date(now).toISOString(),
      "household",
    );

    const secondRun = await createRun(client, "wld_household_cap_second");
    const secondContext = await decision(
      client,
      secondRun.runId,
      secondRun.epoch,
      "chr_azhe",
    );
    const secondPath =
      "/v1/runs/" + secondRun.runId + "/budget/requests/req-household-cap-second";
    const capped = await client.put<ErrorResponse>(
      secondPath,
      bodyFor(secondContext.decision_id),
      secondRun.epoch,
    );
    expectError(capped, "RATE_LIMITED", 429);
    expect(capped.body.error.retry_hint).toEqual({
      kind: "wait_and_retry",
      retry_after_ms: 30 * 60 * 1_000,
      attempts_left: 0,
    });
    expect(app.gameDatabase.budgetRequests(secondRun.runId)).toHaveLength(0);

    now += 30 * 60 * 1_000;
    const admitted = await client.put<BudgetPermitResponse>(
      secondPath,
      bodyFor(secondContext.decision_id),
      secondRun.epoch,
    );
    expect(admitted.response.status).toBe(200);
    expect(admitted.body.dispatch_authorized).toBe(true);
    expect(app.gameDatabase.budgetRequests(secondRun.runId)).toHaveLength(1);
  });

  it("computes retry_after_ms from the 400th newest permit in an overfull ledger", async () => {
    let now = Date.parse("2026-12-06T00:00:00.000Z");
    const clock: ServerClock = { now: () => new Date(now) };
    const { app, client } = await startServer({
      clock,
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 600, maxUsd: 1_000, maxTokens: 100_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_rate_cap_staggered");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const body = {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
      request_variant: "initial",
      retry_of_request_id: null,
    };
    const baseRequestId = "req-rate-stagger-base";
    expect((await client.put(
      "/v1/runs/" + runId + "/budget/requests/" + baseRequestId,
      body,
      epoch,
    )).response.status).toBe(200);

    // Model a pre-upgrade ledger: create 401 permits while the base row is
    // exactly outside each historical reservation's rolling window, then age
    // them into one staggered in-window fixture.
    app.gameDatabase.raw.prepare(
      "UPDATE budget_requests SET created_at = ? WHERE run_id = ? AND request_id = ?",
    ).run(new Date(now - 60 * 60 * 1_000).toISOString(), runId, baseRequestId);
    seedHistoricalPermits(
      app,
      runId,
      context.decision_id,
      baseRequestId,
      400,
      new Date(now - 30 * 60 * 1_000).toISOString(),
      "stagger",
    );
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(401);

    const youngCreatedAt = new Date(now - 60 * 1_000).toISOString();
    const oldestCreatedAt = new Date(now - 29 * 60 * 1_000).toISOString();
    app.gameDatabase.raw.prepare(
      "UPDATE budget_requests SET created_at = ? WHERE run_id = ?",
    ).run(youngCreatedAt, runId);
    app.gameDatabase.raw.prepare(
      "UPDATE budget_requests SET created_at = ? WHERE run_id = ? AND request_id = ?",
    ).run(oldestCreatedAt, runId, baseRequestId);

    const requestPath = "/v1/runs/" + runId + "/budget/requests/req-rate-stagger-next";
    const refused = await client.put<ErrorResponse>(requestPath, body, epoch);
    expectError(refused, "RATE_LIMITED", 429);
    expect(refused.body.error.retry_hint).toEqual({
      kind: "wait_and_retry",
      retry_after_ms: 29 * 60 * 1_000,
      attempts_left: 0,
    });
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(401);

    now += 29 * 60 * 1_000 - 1;
    const stillEarly = await client.put<ErrorResponse>(requestPath, body, epoch);
    expectError(stillEarly, "RATE_LIMITED", 429);
    expect(stillEarly.body.error.retry_hint).toEqual({
      kind: "wait_and_retry",
      retry_after_ms: 1,
      attempts_left: 0,
    });

    now += 1;
    const admitted = await client.put<Record<string, unknown>>(requestPath, body, epoch);
    expect(admitted.response.status).toBe(200);
    expect(admitted.body["dispatch_authorized"]).toBe(true);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(402);
  });

  it("counts retries and usage-unknown permits in the rolling cap without double-counting replays", async () => {
    const now = Date.parse("2026-12-06T01:00:00.000Z");
    const clock: ServerClock = { now: () => new Date(now) };
    const { app, client } = await startServer({
      clock,
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 600, maxUsd: 1_000, maxTokens: 100_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_rate_cap_retry");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const initialBody = {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
      request_variant: "initial",
      retry_of_request_id: null,
    };
    const initialPath = "/v1/runs/" + runId + "/budget/requests/req-rate-retry-initial";
    expect((await client.put(initialPath, initialBody, epoch)).response.status).toBe(200);
    expect((await client.put(
      initialPath + "/settlement",
      {
        schema_version: "cog.v1",
        status: "usage_unknown",
      },
      epoch,
    )).response.status).toBe(200);
    app.gameDatabase.raw.prepare(
      "UPDATE budget_requests SET receipt_outcome = 'max_tokens' " +
      "WHERE run_id = ? AND request_id = ?",
    ).run(runId, "req-rate-retry-initial");
    seedHistoricalPermits(
      app,
      runId,
      context.decision_id,
      "req-rate-retry-initial",
      398,
      new Date(now).toISOString(),
      "retry",
    );

    const retry = await client.put<Record<string, unknown>>(
      "/v1/runs/" + runId + "/budget/requests/req-rate-retry-transport",
      {
        ...initialBody,
        request_variant: "truncation_retry",
        retry_of_request_id: "req-rate-retry-initial",
      },
      epoch,
    );
    expect(retry.response.status).toBe(200);
    expect(retry.body).toMatchObject({
      dispatch_authorized: true,
      authorization: { request_variant: "truncation_retry" },
    });
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(400);

    const capped = await client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-rate-after-retry",
      initialBody,
      epoch,
    );
    expectError(capped, "RATE_LIMITED", 429);
    const replay = await client.put<Record<string, unknown>>(
      "/v1/runs/" + runId + "/budget/requests/req-rate-retry-transport",
      {
        ...initialBody,
        request_variant: "truncation_retry",
        retry_of_request_id: "req-rate-retry-initial",
      },
      epoch,
    );
    expect(replay.response.status).toBe(200);
    expect(replay.body["dispatch_authorized"]).toBe(false);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(400);
  });

  it("keeps budget permits idempotent across takeover, restart, unknown usage, and reconciliation", async () => {
    const firstServer = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 2, maxUsd: 0.01, maxTokens: 100_000 },
    });
    const { app, client, databasePath } = firstServer;
    const { runId, epoch } = await createRun(client, "wld_m6_budget_reload");
    const budgetSave = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "budget survives rewind" },
      epoch,
    );
    expect(budgetSave.response.status).toBe(201);
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const authorization = authoritativeReservation(context);
    const reservedUsd = authorization.reservedUsdNanos / 1_000_000_000;
    const permitBody = {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1_000,
      max_output_tokens: 400,
    };
    const permitPath = "/v1/runs/" + runId + "/budget/requests/req-m6-0001";
    const first = await client.put<Record<string, unknown>>(permitPath, permitBody, epoch);
    expect(first.response.status).toBe(200);
    const immutableClaim = {
      schema_version: "cog.v1",
      request_id: "req-m6-0001",
      decision_id: context.decision_id,
      reserved_calls: 1,
      reserved_usd: reservedUsd,
      reserved_tokens: authorization.inputTokensUpperBound + authorization.maxOutputTokens,
      authorization: {
        model: "claude-haiku-5-5",
        price_table_version: "anthropic-2026-12-05",
        request_variant: "initial",
        retry_of_request_id: null,
        input_tokens_upper_bound: authorization.inputTokensUpperBound,
        max_output_tokens: authorization.maxOutputTokens,
      },
    };
    expect(first.body).toMatchObject({
      ...immutableClaim,
      status: "reserved",
      dispatch_authorized: true,
      remaining_calls: 1,
    });
    const replay = await client.put<Record<string, unknown>>(permitPath, permitBody, epoch);
    expect(replay.response.status).toBe(200);
    expect(replay.body).toMatchObject({
      ...immutableClaim,
      status: "dispatch_claimed",
      dispatch_authorized: false,
    });
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(1);
    expect(app.gameDatabase.budgetStatus(runId)).toMatchObject({
      usedCalls: 1,
      reservedUsdNanos: authorization.reservedUsdNanos,
      reservedTokens: authorization.inputTokensUpperBound + authorization.maxOutputTokens,
      availableCalls: 1,
    });

    const changedKey = await client.put<ErrorResponse>(
      permitPath,
      { ...permitBody, max_output_tokens: 399 },
      epoch,
    );
    expectError(changedKey, "IDEMPOTENCY_CONFLICT", 409);

    const takeover = await client.post<{ run_lock_epoch: number }>("/v1/runs/" + runId + "/claim", {});
    expect(takeover.response.status).toBe(200);
    const staleTab = await client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-m6-stale",
      permitBody,
      epoch,
    );
    expectError(staleTab, "RUN_LOCKED", 423);
    const afterTakeover = await client.put<Record<string, unknown>>(
      permitPath,
      permitBody,
      takeover.body.run_lock_epoch,
    );
    expect(afterTakeover.body).toMatchObject({
      ...immutableClaim,
      status: "dispatch_claimed",
      dispatch_authorized: false,
    });
    expect(app.gameDatabase.budgetStatus(runId)).toMatchObject({
      usedCalls: 1,
      reservedUsdNanos: authorization.reservedUsdNanos,
      reservedTokens: authorization.inputTokensUpperBound + authorization.maxOutputTokens,
      availableCalls: 1,
    });

    const unknownBody = { schema_version: "cog.v1", status: "usage_unknown" };
    const unknown = await client.put<Record<string, unknown>>(
      permitPath + "/settlement",
      unknownBody,
      epoch,
    );
    expect(unknown.response.status).toBe(200);
    expect(unknown.body).toMatchObject({
      status: "usage_unknown",
      reserved_usd: reservedUsd,
      actual_usd: null,
      released_usd: 0,
    });
    expect(app.gameDatabase.budgetStatus(runId)).toMatchObject({
      usedCalls: 1,
      settledUsdNanos: 0,
      reservedUsdNanos: authorization.reservedUsdNanos,
      reservedTokens: authorization.inputTokensUpperBound + authorization.maxOutputTokens,
    });
    const replayAfterUnknown = await client.put<Record<string, unknown>>(
      permitPath,
      permitBody,
      takeover.body.run_lock_epoch,
    );
    expect(replayAfterUnknown.body).toMatchObject({
      status: "usage_unknown",
      dispatch_authorized: false,
    });

    const session = client.sessionCookie();
    if (session === undefined) throw new Error("Expected the player session cookie.");
    await firstServer.app.close();
    const restarted = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 99, maxUsd: 0.99, maxTokens: 999_999 },
    }, databasePath);
    restarted.client.useSessionCookie(session);
    const claimed = await restarted.client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + runId + "/claim",
      {},
    );
    expect(claimed.response.status).toBe(200);
    const budgetAfterRestart = await restarted.client.json<{
      limits: { calls: number; usd: number; tokens: number };
      used: { calls: number; settled_usd: number; reserved_usd: number; settled_tokens: number; reserved_tokens: number };
      requests: Array<{ request_id: string; state: string }>;
    }>("/v1/runs/" + runId + "/budget");
    expect(budgetAfterRestart.response.status).toBe(200);
    expect(budgetAfterRestart.body.limits).toEqual({ calls: 2, usd: 0.01, tokens: 100_000 });
    expect(budgetAfterRestart.body.used).toEqual({
      calls: 1,
      settled_usd: 0,
      reserved_usd: reservedUsd,
      settled_tokens: 0,
      reserved_tokens: authorization.inputTokensUpperBound + authorization.maxOutputTokens,
    });
    expect(budgetAfterRestart.body.requests).toEqual([
      {
        request_id: "req-m6-0001",
        decision_id: context.decision_id,
        request_variant: "initial",
        retry_of_request_id: null,
        state: "usage_unknown",
        reserved_usd: reservedUsd,
        reserved_tokens: authorization.inputTokensUpperBound + authorization.maxOutputTokens,
        pricing_evidence: {
          price_table_version: "anthropic-2026-12-05",
          rate_source: "pinned",
          token_source: "unknown",
        },
        actual_usd: null,
      },
    ]);

    const knownUsage = {
      schema_version: "cog.v1",
      status: "settled",
      input_tokens: 500,
      output_tokens: 100,
      cache_read_input_tokens: 200,
      cache_write_input_tokens: 100,
    };
    const settled = await restarted.client.put<Record<string, unknown>>(
      permitPath + "/settlement",
      knownUsage,
      claimed.body.run_lock_epoch,
    );
    expect(settled.response.status).toBe(200);
    expect(settled.body).toMatchObject({
      status: "settled",
      actual_usd: 0.0001145,
      released_usd: (authorization.reservedUsdNanos - 114_500) / 1_000_000_000,
    });
    const settledReplay = await restarted.client.put<Record<string, unknown>>(
      permitPath + "/settlement",
      knownUsage,
      claimed.body.run_lock_epoch,
    );
    expect(settledReplay.body).toEqual(settled.body);
    const settlementConflict = await restarted.client.put<ErrorResponse>(
      permitPath + "/settlement",
      { ...knownUsage, input_tokens: 499 },
      claimed.body.run_lock_epoch,
    );
    expectError(settlementConflict, "IDEMPOTENCY_CONFLICT", 409);

    const second = await restarted.client.put<Record<string, unknown>>(
      "/v1/runs/" + runId + "/budget/requests/req-m6-0002",
      permitBody,
      claimed.body.run_lock_epoch,
    );
    expect(second.response.status).toBe(200);
    const overCalls = await restarted.client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-m6-0003",
      permitBody,
      claimed.body.run_lock_epoch,
    );
    expectError(overCalls, "RUN_BUDGET_EXHAUSTED", 429);
    expect(restarted.app.gameDatabase.budgetRequests(runId)).toHaveLength(2);
    expect(restarted.app.gameDatabase.budgetStatus(runId)).toMatchObject({
      usedCalls: 2,
      settledUsdNanos: 114_500,
      reservedUsdNanos: authorization.reservedUsdNanos,
      settledTokens: 900,
      availableCalls: 0,
    });
    const beforeRewindBudget = restarted.app.gameDatabase.budgetStatus(runId);
    const rewind = await restarted.client.post(
      "/v1/saves/" + budgetSave.body.save_id + "/load",
      {},
      claimed.body.run_lock_epoch,
    );
    expect(rewind.response.status).toBe(200);
    expect(restarted.app.gameDatabase.budgetStatus(runId)).toEqual(beforeRewindBudget);
  });

  it("authorizes each provider send variant and carries semantic allowance across replacement leases", async () => {
    let now = Date.parse("2026-12-05T00:00:00Z");
    const clock: ServerClock = { now: () => new Date(now) };
    const { app, client } = await startServer({
      clock,
      leaseSeconds: 2,
      maxModelCalls: 1,
      budgetLimits: { maxCalls: 10, maxUsd: 0.1, maxTokens: 1_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_m6_send_variants");
    const trigger = queueAddressed(app, runId);
    const context = await decision(client, runId, epoch, trigger.actor_id);
    const initialBody = {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
      request_variant: "initial",
    };
    const initialPath = "/v1/runs/" + runId + "/budget/requests/req-m6-send-initial";
    const initial = await client.put<Record<string, unknown>>(initialPath, initialBody, epoch);
    const initialAuthorization = authoritativeReservation(context);
    expect(initial.response.status).toBe(200);
    expect(initial.body).toMatchObject({
      dispatch_authorized: true,
      reserved_tokens: initialAuthorization.inputTokensUpperBound + initialAuthorization.maxOutputTokens,
      authorization: {
        request_variant: "initial",
        retry_of_request_id: null,
        input_tokens_upper_bound: initialAuthorization.inputTokensUpperBound,
        max_output_tokens: 400,
      },
    });
    app.gameDatabase.raw.prepare(
      "UPDATE budget_requests SET receipt_outcome = 'max_tokens' " +
      "WHERE run_id = ? AND request_id = ?",
    ).run(runId, "req-m6-send-initial");

    const retryBody = {
      ...initialBody,
      request_variant: "truncation_retry",
      retry_of_request_id: "req-m6-send-initial",
    };
    const retry = await client.put<Record<string, unknown>>(
      "/v1/runs/" + runId + "/budget/requests/req-m6-send-retry",
      retryBody,
      epoch,
    );
    const retryAuthorization = authoritativeReservation(context, "truncation_retry");
    expect(retry.response.status).toBe(200);
    expect(retry.body).toMatchObject({
      dispatch_authorized: true,
      reserved_tokens: retryAuthorization.inputTokensUpperBound + retryAuthorization.maxOutputTokens,
      authorization: {
        request_variant: "truncation_retry",
        retry_of_request_id: "req-m6-send-initial",
        input_tokens_upper_bound: retryAuthorization.inputTokensUpperBound,
        max_output_tokens: 800,
      },
    });
    expect(retryAuthorization.inputTokensUpperBound - initialAuthorization.inputTokensUpperBound)
      .toBe(utf8Bytes(TRUNCATION_REPAIR).length);
    expect(app.gameDatabase.budgetStatus(runId).usedCalls).toBe(2);

    const duplicateRetry = await client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-m6-send-retry-2",
      retryBody,
      epoch,
    );
    expectError(duplicateRetry, "ATTEMPTS_EXHAUSTED", 409);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(2);

    now += 3_000;
    const advanced = await client.post(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expect(advanced.response.status).toBe(200);
    const replacement = await decision(client, runId, epoch, trigger.actor_id);
    expect(replacement.decision_id).not.toBe(context.decision_id);
    expect(replacement.trigger).toEqual(context.trigger);
    const replacementInitial = await client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-m6-replacement",
      { ...initialBody, decision_id: replacement.decision_id },
      epoch,
    );
    expectError(replacementInitial, "ATTEMPTS_EXHAUSTED", 409);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(2);

    const keyRun = await createRun(client, "wld_m6_key_send_variants");
    queueDramatic(app, keyRun.runId, "chr_azhe", "thread_beat");
    const keyContext = await decision(client, keyRun.runId, keyRun.epoch, "chr_azhe");
    const keyInitialBody = { ...initialBody, decision_id: keyContext.decision_id };
    const keyInitial = await client.put<Record<string, unknown>>(
      "/v1/runs/" + keyRun.runId + "/budget/requests/req-m6-key-initial",
      keyInitialBody,
      keyRun.epoch,
    );
    expect(keyInitial.response.status).toBe(200);
    expect(keyInitial.body).toMatchObject({
      authorization: { request_variant: "initial", max_output_tokens: 1_500 },
    });
    app.gameDatabase.raw.prepare(
      "UPDATE budget_requests SET receipt_outcome = 'max_tokens' " +
      "WHERE run_id = ? AND request_id = ?",
    ).run(keyRun.runId, "req-m6-key-initial");
    const keyRetry = await client.put<Record<string, unknown>>(
      "/v1/runs/" + keyRun.runId + "/budget/requests/req-m6-key-retry",
      {
        ...keyInitialBody,
        request_variant: "truncation_retry",
        retry_of_request_id: "req-m6-key-initial",
      },
      keyRun.epoch,
    );
    expect(keyRetry.response.status).toBe(200);
    expect(keyRetry.body).toMatchObject({
      authorization: {
        request_variant: "truncation_retry",
        retry_of_request_id: "req-m6-key-initial",
        max_output_tokens: 3_000,
      },
    });
    expect(app.gameDatabase.budgetStatus(keyRun.runId).usedCalls).toBe(2);
  });

  it("requires a separate chained permit for a provider transport retry", async () => {
    const { app, client } = await startServer({
      semanticAttemptLimit: 3,
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 1_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_provider_retry_chain");
    const { context, causeId } = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const initialBody = await negotiatedPermitBody(context, causeId);
    const initialDispatchBody = initialBody["dispatch"] as Record<string, unknown>;
    const bodyDigest = initialDispatchBody["body_digest"] as string;
    const initialRequestId = "req-provider-retry-initial";
    const initialPath = "/v1/runs/" + runId + "/budget/requests/" + initialRequestId;
    const initial = await client.put<BudgetPermitResponse>(initialPath, initialBody, epoch);
    expect(initial.response.status).toBe(200);
    expect(initial.body.dispatch_authorized).toBe(true);

    const limited = await client.put<BudgetSettlementResponse>(
      initialPath + "/settlement",
      {
        schema_version: "cog.v1",
        status: "usage_unknown",
        receipt: {
          body_digest: bodyDigest,
          provider_response_id: "msg_provider_retry_limited",
          outcome: "rate_limited",
        },
      },
    );
    expect(limited.response.status).toBe(200);
    expect(limited.body.status).toBe("usage_unknown");

    const initialDispatch = initialBody["dispatch"] as Record<string, unknown>;
    const retryBody = {
      ...initialBody,
      dispatch: { ...initialDispatch, transport_order: 2 },
      request_variant: "provider_retry",
      retry_of_request_id: initialRequestId,
    };
    expect(validateContract("BudgetPermitRequest", retryBody)).toBe(true);
    const retryPath =
      "/v1/runs/" + runId + "/budget/requests/req-provider-retry-transport";
    const retry = await client.put<BudgetPermitResponse>(retryPath, retryBody, epoch);
    expect(retry.response.status).toBe(200);
    expect(retry.body).toMatchObject({
      dispatch_authorized: true,
      authorization: {
        request_variant: "provider_retry",
        retry_of_request_id: initialRequestId,
        dispatch: {
          semantic_attempt: 1,
          transport_order: 2,
          body_digest: bodyDigest,
        },
      },
    });
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(2);

    const replay = await client.put<BudgetPermitResponse>(retryPath, retryBody, epoch);
    expect(replay.response.status).toBe(200);
    expect(replay.body.dispatch_authorized).toBe(false);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(2);

    const sibling = await client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-provider-retry-sibling",
      retryBody,
      epoch,
    );
    expectError(sibling, "ATTEMPTS_EXHAUSTED", 409);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(2);
  });

  it("atomically distinguishes a pending last-dollar hold from exhausted spend", async () => {
    const { app, client } = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 0.1, maxTokens: 1_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_m6_budget_race");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const authorization = authoritativeReservation(context);
    app.gameDatabase.raw.prepare(`
      UPDATE run_budgets SET max_usd_nanos = ?, max_tokens = ? WHERE run_id = ?
    `).run(
      authorization.reservedUsdNanos,
      (authorization.inputTokensUpperBound + authorization.maxOutputTokens) * 10,
      runId,
    );
    const body = {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1_000,
      max_output_tokens: 400,
    };
    const [left, right] = await Promise.all([
      client.put<Record<string, unknown> | ErrorResponse>(
        "/v1/runs/" + runId + "/budget/requests/req-m6-race-a",
        body,
        epoch,
      ),
      client.put<Record<string, unknown> | ErrorResponse>(
        "/v1/runs/" + runId + "/budget/requests/req-m6-race-b",
        body,
        epoch,
      ),
    ]);
    expect([left.response.status, right.response.status].sort()).toEqual([200, 429]);
    const refused = left.response.status === 429 ? left : right;
    expect((refused.body as ErrorResponse).error.code).toBe("RATE_LIMITED");
    expect((refused.body as ErrorResponse).error.budget_failure).toEqual({
      reason: "pending",
      blocked_by: ["usd"],
    });
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(1);
    const status = app.gameDatabase.budgetStatus(runId);
    expect(status.usedCalls).toBe(1);
    expect(status.settledUsdNanos + status.reservedUsdNanos).toBe(authorization.reservedUsdNanos);
    expect(status.settledUsdNanos + status.reservedUsdNanos).toBeLessThanOrEqual(status.maxUsdNanos);
    expect(status.waitingForSettlement).toBe(true);
    const winningRequest = left.response.status === 200 ? "req-m6-race-a" : "req-m6-race-b";
    const refusedRequest = left.response.status === 429 ? "req-m6-race-a" : "req-m6-race-b";
    const settlement = await client.put<Record<string, unknown>>(
      "/v1/runs/" + runId + "/budget/requests/" + winningRequest + "/settlement",
      {
        schema_version: "cog.v1",
        status: "settled",
        input_tokens: 0,
        output_tokens: authorization.maxOutputTokens,
        cache_read_input_tokens: 0,
        cache_write_input_tokens: authorization.inputTokensUpperBound,
      },
      epoch,
    );
    expect(settlement.response.status).toBe(200);
    const exhausted = await client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/" + refusedRequest,
      body,
      epoch,
    );
    expectError(exhausted, "RUN_BUDGET_EXHAUSTED", 429);
    expect(exhausted.body.error.violations).toContainEqual(expect.objectContaining({ detail: "exhausted" }));
    expect(exhausted.body.error.budget_failure).toEqual({
      reason: "exhausted",
      blocked_by: ["usd"],
    });

    const tokenOnly = await createRun(client, "wld_m6_budget_token_race");
    const tokenContext = await decision(client, tokenOnly.runId, tokenOnly.epoch, "chr_xiaoqing");
    const tokenAuthorization = authoritativeReservation(tokenContext);
    app.gameDatabase.raw.prepare(
      "UPDATE run_budgets SET max_usd_nanos = ?, max_tokens = ? WHERE run_id = ?",
    ).run(
      tokenAuthorization.reservedUsdNanos * 10,
      tokenAuthorization.inputTokensUpperBound + tokenAuthorization.maxOutputTokens,
      tokenOnly.runId,
    );
    const tokenBody = { ...body, decision_id: tokenContext.decision_id };
    const [tokenLeft, tokenRight] = await Promise.all([
      client.put<Record<string, unknown> | ErrorResponse>(
        "/v1/runs/" + tokenOnly.runId + "/budget/requests/req-m6-token-race-a",
        tokenBody,
        tokenOnly.epoch,
      ),
      client.put<Record<string, unknown> | ErrorResponse>(
        "/v1/runs/" + tokenOnly.runId + "/budget/requests/req-m6-token-race-b",
        tokenBody,
        tokenOnly.epoch,
      ),
    ]);
    expect([tokenLeft.response.status, tokenRight.response.status].sort()).toEqual([200, 429]);
    const tokenRefused = tokenLeft.response.status === 429 ? tokenLeft : tokenRight;
    expect((tokenRefused.body as ErrorResponse).error.code).toBe("RATE_LIMITED");
    expect((tokenRefused.body as ErrorResponse).error.budget_failure).toEqual({
      reason: "pending",
      blocked_by: ["tokens"],
    });
    expect(app.gameDatabase.budgetRequests(tokenOnly.runId)).toHaveLength(1);
    const tokenStatus = app.gameDatabase.budgetStatus(tokenOnly.runId);
    expect(tokenStatus.usedCalls).toBe(1);
    expect(tokenStatus.settledTokens + tokenStatus.reservedTokens).toBe(
      tokenAuthorization.inputTokensUpperBound + tokenAuthorization.maxOutputTokens,
    );
    expect(tokenStatus.settledTokens + tokenStatus.reservedTokens).toBeLessThanOrEqual(tokenStatus.maxTokens);
    expect(tokenStatus.settledUsdNanos + tokenStatus.reservedUsdNanos).toBeLessThan(tokenStatus.maxUsdNanos);
    const tokenWinner = tokenLeft.response.status === 200
      ? "req-m6-token-race-a"
      : "req-m6-token-race-b";
    const tokenLoser = tokenLeft.response.status === 429
      ? "req-m6-token-race-a"
      : "req-m6-token-race-b";
    const tokenSettlement = await client.put<Record<string, unknown>>(
      "/v1/runs/" + tokenOnly.runId + "/budget/requests/" + tokenWinner + "/settlement",
      {
        schema_version: "cog.v1",
        status: "settled",
        input_tokens: tokenAuthorization.inputTokensUpperBound,
        output_tokens: tokenAuthorization.maxOutputTokens,
        cache_read_input_tokens: 0,
        cache_write_input_tokens: 0,
      },
      tokenOnly.epoch,
    );
    expect(tokenSettlement.response.status).toBe(200);
    const tokenExhausted = await client.put<ErrorResponse>(
      "/v1/runs/" + tokenOnly.runId + "/budget/requests/" + tokenLoser,
      tokenBody,
      tokenOnly.epoch,
    );
    expectError(tokenExhausted, "RUN_BUDGET_EXHAUSTED", 429);
    expect(tokenExhausted.body.error.violations).toContainEqual(
      expect.objectContaining({ detail: "exhausted" }),
    );
  });

  it("settles the 0.50 / 0.30 / 0.10 worked example to 0.34 / 0 / 0.16 once", async () => {
    const { app, client } = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 0.5, maxTokens: 1_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_budget_worked_example");
    const issued = await decision(client, runId, epoch, "chr_xiaoqing");
    const context = resizeStoredDecisionContext(app, runId, issued.decision_id, 158_400);
    const permitBody = {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
    };
    const path = "/v1/runs/" + runId + "/budget/requests/req-worked-example";
    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 10,
      maxUsdNanos: 500_000_000,
      maxTokens: 1_000_000,
    });
    app.gameDatabase.raw.prepare(
      "UPDATE run_budgets SET baseline_usd_nanos = 300000000 WHERE run_id = ?",
    ).run(runId);
    const permitted = await client.put<BudgetPermitResponse>(path, permitBody, epoch);
    expect(permitted.response.status).toBe(200);
    expect(permitted.body.reserved_usd).toBe(0.1);
    expect(app.gameDatabase.getBudgetRequest(runId, "req-worked-example")).toMatchObject({
      inputTokensUpperBound: 158_400,
      inputPriceNanos: 500,
      outputPriceNanos: 2_500,
      cacheWritePriceNanos: 625,
      reservedUsdNanos: 100_000_000,
    });
    const authorized = await client.json<BudgetReport>("/v1/runs/" + runId + "/budget");
    expect(authorized.body.used).toMatchObject({
      settled_usd: 0.3,
      reserved_usd: 0.1,
    });
    expect(authorized.body.available.usd).toBe(0.1);

    const settlementBody = {
      schema_version: "cog.v1",
      status: "settled",
      input_tokens: 80_000,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
    };
    const first = await client.put<BudgetSettlementResponse>(
      path + "/settlement",
      settlementBody,
    );
    expect(first.response.status).toBe(200);
    expect(first.body).toMatchObject({
      reserved_usd: 0.1,
      actual_usd: 0.04,
      released_usd: 0.06,
      overrun_usd: 0,
      budget: {
        used: {
          calls: 1,
          settled_usd: 0.34,
          reserved_usd: 0,
        },
        available: { usd: 0.16 },
      },
    });
    const duplicate = await client.put<BudgetSettlementResponse>(
      path + "/settlement",
      settlementBody,
    );
    expect(duplicate.response.status).toBe(200);
    expect(duplicate.body).toEqual(first.body);
    expect(app.gameDatabase.budgetStatus(runId)).toMatchObject({
      usedCalls: 1,
      settledUsdNanos: 340_000_000,
      reservedUsdNanos: 0,
      availableUsdNanos: 160_000_000,
    });
  });

  it("uses server-computed ceilings, books overruns, and enforces dispatch eligibility", async () => {
    const { app, client } = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 0.01, maxTokens: 1_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_m6_budget_authority");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const authorization = authoritativeReservation(context);
    const deliberatelySmall = {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
    };
    const path = "/v1/runs/" + runId + "/budget/requests/req-m6-overrun";
    const permit = await client.put<Record<string, unknown>>(path, deliberatelySmall, epoch);
    expect(permit.response.status).toBe(200);
    expect(permit.body).toMatchObject({
      dispatch_authorized: true,
      reserved_usd: authorization.reservedUsdNanos / 1_000_000_000,
      authorization: {
        input_tokens_upper_bound: authorization.inputTokensUpperBound,
        max_output_tokens: authorization.maxOutputTokens,
      },
    });
    const overrun = await client.put<Record<string, unknown>>(
      path + "/settlement",
      {
        schema_version: "cog.v1",
        status: "settled",
        input_tokens: 100_000,
        output_tokens: 100_000,
        cache_read_input_tokens: 0,
        cache_write_input_tokens: 0,
      },
      epoch,
    );
    expect(overrun.response.status).toBe(200);
    expect(overrun.body).toMatchObject({
      status: "settled",
      actual_usd: 0.06,
      overrun_usd: (60_000_000 - authorization.reservedUsdNanos) / 1_000_000_000,
      remaining_usd: 0,
    });
    expect(app.gameDatabase.getBudgetRequest(runId, "req-m6-overrun")).toMatchObject({
      state: "settled",
      actualUsdNanos: 60_000_000,
      actualInputTokens: 100_000,
      actualOutputTokens: 100_000,
    });
    const afterOverrun = await client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-m6-after-overrun",
      deliberatelySmall,
      epoch,
    );
    expectError(afterOverrun, "RUN_BUDGET_EXHAUSTED", 429);
    expect(afterOverrun.body.error.violations).toContainEqual(expect.objectContaining({ detail: "exhausted" }));

    const allowanceRun = await createRun(client, "wld_m6_decision_allowance");
    const allowance = await decision(client, allowanceRun.runId, allowanceRun.epoch, "chr_xiaoqing");
    const allowanceBody = { ...deliberatelySmall, decision_id: allowance.decision_id };
    for (let index = 0; index < allowance.max_model_calls; index += 1) {
      const issued = await client.put<Record<string, unknown>>(
        "/v1/runs/" + allowanceRun.runId + "/budget/requests/req-allow-" + String(index).padStart(3, "0"),
        allowanceBody,
        allowanceRun.epoch,
      );
      expect(issued.response.status).toBe(200);
    }
    const beyondAllowance = await client.put<ErrorResponse>(
      "/v1/runs/" + allowanceRun.runId + "/budget/requests/req-allow-over",
      allowanceBody,
      allowanceRun.epoch,
    );
    expectError(beyondAllowance, "ATTEMPTS_EXHAUSTED", 409);
    expect(app.gameDatabase.budgetRequests(allowanceRun.runId)).toHaveLength(allowance.max_model_calls);

    const ineligibleRun = await createRun(client, "wld_m6_budget_ineligible");
    const ineligible = await decision(client, ineligibleRun.runId, ineligibleRun.epoch, "chr_xiaoqing");
    const beforeAway = storedState(app, ineligibleRun.runId);
    const away = withStateHash({
      ...beforeAway,
      world: {
        ...beforeAway.world,
        characters: beforeAway.world.characters.map((character) =>
          character.character_id === "chr_xiaoqing"
            ? { ...character, status: "away" as const, current_action: null }
            : character) as WorldState["characters"],
      },
    });
    app.gameDatabase.commitState(
      ineligibleRun.runId,
      away,
      beforeAway.events.length,
      beforeAway.memories.length,
    );
    const ineligiblePermit = await client.put<ErrorResponse>(
      "/v1/runs/" + ineligibleRun.runId + "/budget/requests/req-ineligible",
      { ...deliberatelySmall, decision_id: ineligible.decision_id },
      ineligibleRun.epoch,
    );
    expectError(ineligiblePermit, "DECISION_EXPIRED", 410);
    expect(app.gameDatabase.budgetRequests(ineligibleRun.runId)).toHaveLength(0);

    const staleRun = await createRun(client, "wld_m6_budget_stale");
    const staleContext = await decision(client, staleRun.runId, staleRun.epoch, "chr_xiaoqing");
    const beforeStale = storedState(app, staleRun.runId);
    const staleState = withStateHash({
      ...beforeStale,
      world: {
        ...beforeStale.world,
        characters: beforeStale.world.characters.map((character) =>
          character.character_id === "chr_xiaoqing"
            ? { ...character, entity_version: character.entity_version + 1 }
            : character) as WorldState["characters"],
      },
    });
    app.gameDatabase.commitState(
      staleRun.runId,
      staleState,
      beforeStale.events.length,
      beforeStale.memories.length,
    );
    const stalePermit = await client.put<ErrorResponse>(
      "/v1/runs/" + staleRun.runId + "/budget/requests/req-stale-context",
      { ...deliberatelySmall, decision_id: staleContext.decision_id },
      staleRun.epoch,
    );
    expectError(stalePermit, "DECISION_EXPIRED", 410);
    expect(app.gameDatabase.budgetRequests(staleRun.runId)).toHaveLength(0);

    const wrongTariffRun = await createRun(client, "wld_m6_budget_tariff");
    const wrongTariff = await decision(client, wrongTariffRun.runId, wrongTariffRun.epoch, "chr_xiaoqing");
    const unsupported = await client.put<ErrorResponse>(
      "/v1/runs/" + wrongTariffRun.runId + "/budget/requests/req-wrong-tariff",
      {
        ...deliberatelySmall,
        decision_id: wrongTariff.decision_id,
        price_table_version: "caller-chosen-tariff",
      },
      wrongTariffRun.epoch,
    );
    expectError(unsupported, "VERSION_UNSUPPORTED", 400);
  });

  it("reports an unfunded request as insufficient without creating a claim", async () => {
    const { app, client } = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 0.000001, maxTokens: 1 },
    });
    const { runId, epoch } = await createRun(client, "wld_m6_budget_insufficient");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const refused = await client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-insufficient",
      {
        schema_version: "cog.v1",
        decision_id: context.decision_id,
        model: "claude-haiku-5-5",
        price_table_version: "anthropic-2026-12-05",
        input_tokens_upper_bound: 0,
        max_output_tokens: 1,
      },
      epoch,
    );
    expectError(refused, "RUN_BUDGET_EXHAUSTED", 429);
    expect(refused.body.error.violations).toContainEqual(expect.objectContaining({
      detail: "insufficient_balance",
    }));
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(0);
  });

  it("reconciles cumulative usage monotonically and persists player-selected run limits", async () => {
    const first = await startServer();
    const { runId, epoch } = await createRun(first.client, "wld_m6_monotonic_usage");
    const high = {
      schema_version: "cog.v1",
      calls: 17,
      input_tokens: 100,
      output_tokens: 50,
      cache_read_input_tokens: 20,
      cache_write_input_tokens: 5,
    };
    expect((await first.client.post("/v1/runs/" + runId + "/usage", high, epoch)).response.status).toBe(204);
    expect(first.app.gameDatabase.budgetStatus(runId)).toMatchObject({
      usedCalls: 17,
      settledUsdNanos: 35_825,
      settledTokens: 175,
    });

    const stale = await first.client.post(
      "/v1/runs/" + runId + "/usage",
      {
        schema_version: "cog.v1",
        calls: 2,
        input_tokens: 5,
        output_tokens: 3,
      },
      epoch,
    );
    expect(stale.response.status).toBe(204);
    expect(first.app.gameDatabase.budgetStatus(runId)).toMatchObject({
      usedCalls: 17,
      settledUsdNanos: 35_825,
      settledTokens: 175,
    });

    const fresh = await first.client.post(
      "/v1/runs/" + runId + "/usage",
      {
        schema_version: "cog.v1",
        calls: 18,
        input_tokens: 110,
        output_tokens: 55,
        cache_read_input_tokens: 22,
        cache_write_input_tokens: 6,
      },
      epoch,
    );
    expect(fresh.response.status).toBe(204);
    expect(first.app.gameDatabase.budgetStatus(runId)).toMatchObject({
      usedCalls: 18,
      settledUsdNanos: 39_470,
      settledTokens: 193,
    });

    const limits = await first.client.put<{
      limits: { calls: number; usd: number; tokens: number };
      used: { calls: number; settled_usd: number; settled_tokens: number };
    }>(
      "/v1/runs/" + runId + "/budget/limits",
      {
        schema_version: "cog.v1",
        max_calls: 25,
        max_usd: 0.25,
        max_tokens: 2_500,
      },
      epoch,
    );
    expect(limits.response.status).toBe(200);
    expect(limits.body.limits).toEqual({ calls: 25, usd: 0.25, tokens: 2_500 });
    expect(limits.body.used).toMatchObject({
      calls: 18,
      settled_usd: 0.00003947,
      settled_tokens: 193,
    });

    const session = first.client.sessionCookie();
    if (session === undefined) throw new Error("Expected the player session cookie.");
    const path = first.databasePath;
    await first.app.close();
    const reopened = await startServer({
      budgetLimits: { maxCalls: 99, maxUsd: 99, maxTokens: 99_999 },
    }, path);
    reopened.client.useSessionCookie(session);
    const persisted = await reopened.client.json<{
      limits: { calls: number; usd: number; tokens: number };
      used: { calls: number; settled_usd: number; settled_tokens: number };
    }>("/v1/runs/" + runId + "/budget");
    expect(persisted.response.status).toBe(200);
    expect(persisted.body.limits).toEqual({ calls: 25, usd: 0.25, tokens: 2_500 });
    expect(persisted.body.used).toMatchObject({
      calls: 18,
      settled_usd: 0.00003947,
      settled_tokens: 193,
    });
  });

  it("pauses new permits when legacy cumulative usage overlaps the ledger ambiguously", async () => {
    const { app, client } = await startServer({ leaseSeconds: 3_600 });
    const { runId, epoch } = await createRun(client, "wld_legacy_usage_overlap");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const permitBody = {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
    };
    const firstPath = "/v1/runs/" + runId + "/budget/requests/req-legacy-overlap-first";
    expect((await client.put(firstPath, permitBody, epoch)).response.status).toBe(200);

    const usage = {
      schema_version: "cog.v1",
      calls: 2,
      input_tokens: 1,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
    };
    expect(validateContract("UsageReport", usage)).toBe(true);
    const mirrored = await client.post(
      "/v1/runs/" + runId + "/usage",
      usage,
      epoch,
    );
    expect(mirrored.response.status).toBe(204);

    const paused = await client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-legacy-overlap-second",
      permitBody,
      epoch,
    );
    expectError(paused, "RATE_LIMITED", 429);
    expect(paused.body.error.budget_failure).toEqual({
      reason: "pending",
      blocked_by: ["calls", "usd", "tokens"],
    });
    expect(paused.body.error.violations).toContainEqual(expect.objectContaining({
      path: "/budget/status",
      detail: "pending_reconciliation",
    }));
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(1);

    const visible = await client.json<BudgetReport>("/v1/runs/" + runId + "/budget");
    expect(visible.response.status).toBe(200);
    expect(validateContract("BudgetReport", visible.body)).toBe(true);
    expect(visible.body.available).toEqual({ calls: 0, usd: 0, tokens: 0 });
    const lateSettlement = await client.put<BudgetSettlementResponse>(
      firstPath + "/settlement",
      {
        schema_version: "cog.v1",
        status: "settled",
        input_tokens: 1,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_write_input_tokens: 0,
      },
    );
    expect(lateSettlement.response.status).toBe(200);
    expect(lateSettlement.body.status).toBe("settled");

    expect((await client.put(
      "/v1/runs/" + runId + "/budget/limits",
      {
        schema_version: "cog.v1",
        max_calls: 4,
        max_usd: 1,
        max_tokens: 1_000_000,
      },
      epoch,
    )).response.status).toBe(200);
    const resumed = await client.post<BudgetLimitsResponse>(
      "/v1/runs/" + runId + "/budget/resume",
      {},
      epoch,
    );
    expect(resumed.response.status).toBe(200);
    expect(app.gameDatabase.budgetStatus(runId)).toMatchObject({
      usedCalls: 3,
      settledUsdNanos: 200,
      settledTokens: 2,
      legacyOverlapUnresolved: false,
    });
    expect((app.gameDatabase.raw.prepare(
      "SELECT COUNT(*) AS count FROM budget_reconciliations WHERE run_id = ?",
    ).get(runId) as { count: number }).count).toBe(1);

    expect((await client.put(
      "/v1/runs/" + runId + "/budget/requests/req-legacy-overlap-after-resume",
      permitBody,
      epoch,
    )).response.status).toBe(200);
    const beyond = await client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-legacy-overlap-beyond",
      permitBody,
      epoch,
    );
    expectError(beyond, "RUN_BUDGET_EXHAUSTED", 429);
  });

  it("keeps watching, rule advancement, save, rewind, and replay available while reconciliation is pending", async () => {
    const { app, client } = await startServer({ leaseSeconds: 3_600 });
    const { runId, epoch } = await createRun(client, "wld_fix4_pending_operations");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const requestPath = "/v1/runs/" + runId + "/budget/requests/req-fix4-pending-ops";
    expect((await client.put(requestPath, {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
    }, epoch)).response.status).toBe(200);
    expect((await client.put(requestPath + "/settlement", {
      schema_version: "cog.v1",
      status: "settled",
      input_tokens: 0,
      output_tokens: 10,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
    })).response.status).toBe(200);
    expect((await submit(
      client,
      runId,
      epoch,
      context,
      proposal(context, "prp_fix4pendingops"),
    )).response.status).toBe(200);
    expect((await client.post(
      "/v1/runs/" + runId + "/usage",
      {
        schema_version: "cog.v1",
        calls: 1,
        input_tokens: 10,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_write_input_tokens: 0,
      },
      epoch,
    )).response.status).toBe(204);
    expect(app.gameDatabase.budgetStatus(runId).legacyOverlapUnresolved).toBe(true);

    const pendingLimits = await client.put<BudgetLimitsResponse>(
      "/v1/runs/" + runId + "/budget/limits",
      {
        schema_version: "cog.v1",
        max_calls: 10,
        max_usd: 1,
        max_tokens: 20,
      },
      epoch,
    );
    expect(pendingLimits.response.status).toBe(200);
    expect(pendingLimits.body.used.settled_tokens).toBe(10);
    expect(pendingLimits.body.available).toEqual({ calls: 0, usd: 0, tokens: 0 });
    expect(pendingLimits.body.thresholds).toMatchObject({
      hard_stopped: false,
      awaiting_resume: false,
      waiting_for_settlement: false,
    });

    expect((await client.json("/v1/runs/" + runId + "/state")).response.status).toBe(200);
    expect((await client.json("/v1/runs/" + runId)).response.status).toBe(200);
    const visible = await client.json<BudgetReport>("/v1/runs/" + runId + "/budget");
    expect(visible.response.status).toBe(200);
    expect(visible.body.available).toEqual({ calls: 0, usd: 0, tokens: 0 });
    const beforeAdvanceTick = storedState(app, runId).world.sim_tick;
    const advanced = await client.post<AdvanceResponse>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expect(advanced.response.status).toBe(200);
    expect(advanced.body.stopped_by).not.toBe("budget");
    expect(advanced.body.sim_tick).toBeGreaterThan(beforeAdvanceTick);

    const saved = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "pending reconciliation remains operable" },
      epoch,
    );
    expect(saved.response.status).toBe(201);
    const exported = await client.json<ImportBody>(
      "/v1/saves/" + saved.body.save_id + "/export?format=portable",
    );
    expect(exported.response.status).toBe(200);
    expect((await client.post(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      epoch,
    )).response.status).toBe(200);
    expect(app.gameDatabase.budgetStatus(runId).legacyOverlapUnresolved).toBe(true);
    const replayTarget = await startServer();
    const replayed = await replayTarget.client.post<{ run_id: string }>(
      "/v1/saves/import",
      exported.body,
    );
    expect(replayed.response.status).toBe(201);
    expect((await replayTarget.client.json(
      "/v1/runs/" + replayed.body.run_id,
    )).response.status).toBe(200);
  });

  it("migrates historical usage into the ledger exactly once", async () => {
    const first = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 20, maxUsd: 1, maxTokens: 1_000_000 },
    });
    const overlap = await createRun(first.client, "wld_m6_budget_migration_overlap");
    const overlapContext = await decision(
      first.client,
      overlap.runId,
      overlap.epoch,
      "chr_xiaoqing",
    );
    const permitBodyFor = (decisionId: string): Record<string, unknown> => ({
      schema_version: "cog.v1",
      decision_id: decisionId,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1_000,
      max_output_tokens: 400,
    });
    const overlapPath = "/v1/runs/" + overlap.runId + "/budget/requests/req-m6-legacy-overlap";
    expect((await first.client.put(
      overlapPath,
      permitBodyFor(overlapContext.decision_id),
      overlap.epoch,
    )).response.status).toBe(200);
    const knownUsage = {
      schema_version: "cog.v1",
      status: "settled",
      input_tokens: 100,
      output_tokens: 20,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
    };
    expect((await first.client.put(
      overlapPath + "/settlement",
      knownUsage,
      overlap.epoch,
    )).response.status).toBe(200);
    const usage = await first.client.post(
      "/v1/runs/" + overlap.runId + "/usage",
      {
        schema_version: "cog.v1",
        calls: 1,
        input_tokens: 100,
        output_tokens: 20,
      },
      overlap.epoch,
    );
    expect(usage.response.status).toBe(204);

    const unrecoverable = await createRun(first.client, "wld_m6_budget_migration_unknown_tokens");
    const unrecoverableContext = await decision(
      first.client,
      unrecoverable.runId,
      unrecoverable.epoch,
      "chr_azhe",
    );
    const unrecoverablePath =
      "/v1/runs/" + unrecoverable.runId + "/budget/requests/req-m6-legacy-unrecoverable";
    expect((await first.client.put(
      unrecoverablePath,
      permitBodyFor(unrecoverableContext.decision_id),
      unrecoverable.epoch,
    )).response.status).toBe(200);
    expect((await first.client.put(
      unrecoverablePath + "/settlement",
      knownUsage,
      unrecoverable.epoch,
    )).response.status).toBe(200);

    const legacyPermit = await createRun(first.client, "wld_m6_budget_migration_tariff");
    const legacyContext = await decision(
      first.client,
      legacyPermit.runId,
      legacyPermit.epoch,
      "chr_wenwen",
    );
    const legacyPath =
      "/v1/runs/" + legacyPermit.runId + "/budget/requests/req-m6-legacy-tariff";
    expect((await first.client.put(
      legacyPath,
      permitBodyFor(legacyContext.decision_id),
      legacyPermit.epoch,
    )).response.status).toBe(200);
    first.app.gameDatabase.raw.prepare(
      "UPDATE budget_requests SET price_table_version = ? WHERE run_id = ? AND request_id = ?",
    ).run("legacy-private-table", legacyPermit.runId, "req-m6-legacy-tariff");

    downgradeBudgetSchemaTo6465577(first.app);
    const session = first.client.sessionCookie();
    if (session === undefined) throw new Error("Expected the player session cookie.");
    const path = first.databasePath;
    await first.app.close();

    const upgraded = await startServer({
      budgetLimits: { maxCalls: 99, maxUsd: 99, maxTokens: 1_000 },
    }, path);
    upgraded.client.useSessionCookie(session);
    const overlapAuthorization = authoritativeReservation(overlapContext);
    expect(upgraded.app.gameDatabase.budgetStatus(overlap.runId)).toMatchObject({
      maxCalls: 20,
      maxUsdNanos: 1_000_000_000,
      maxTokens: 1_000,
      usedCalls: 1,
      settledUsdNanos: 20_000,
      settledTokens: 0,
      reservedTokens: overlapAuthorization.inputTokensUpperBound +
        overlapAuthorization.maxOutputTokens,
      availableCalls: 0,
      availableUsdNanos: 0,
      availableTokens: 0,
      legacyOverlapUnresolved: true,
    });
    const unrecoverableAuthorization = authoritativeReservation(unrecoverableContext);
    expect(upgraded.app.gameDatabase.budgetStatus(unrecoverable.runId)).toMatchObject({
      maxTokens: 1_000,
      usedCalls: 1,
      settledUsdNanos: 20_000,
      settledTokens: 0,
      reservedTokens: unrecoverableAuthorization.inputTokensUpperBound +
        unrecoverableAuthorization.maxOutputTokens,
    });
    expect(upgraded.app.gameDatabase.getBudgetRequest(
      legacyPermit.runId,
      "req-m6-legacy-tariff",
    )).toMatchObject({
      priceTableVersion: "legacy-private-table",
      inputPriceNanos: 0,
      outputPriceNanos: 0,
      cacheReadPriceNanos: 0,
      cacheWritePriceNanos: 0,
      pricingRateSource: "unverified",
    });
    const claimed = await upgraded.client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + legacyPermit.runId + "/claim",
      {},
    );
    expect(claimed.response.status).toBe(200);
    const legacySettlement = await upgraded.client.put<Record<string, unknown>>(
      legacyPath + "/settlement",
      knownUsage,
      claimed.body.run_lock_epoch,
    );
    expect(legacySettlement.response.status).toBe(200);
    expect(legacySettlement.body).toMatchObject({
      status: "usage_unknown",
      actual_usd: null,
      released_usd: 0,
      overrun_usd: 0,
      pricing_evidence: {
        price_table_version: "legacy-private-table",
        rate_source: "unverified",
        token_source: "reported",
      },
    });

    await upgraded.app.close();
    const reopened = await startServer({
      budgetLimits: { maxCalls: 99, maxUsd: 99, maxTokens: 99_999 },
    }, path);
    expect(reopened.app.gameDatabase.budgetStatus(overlap.runId)).toMatchObject({
      maxCalls: 20,
      maxUsdNanos: 1_000_000_000,
      maxTokens: 1_000,
      usedCalls: 1,
      settledUsdNanos: 20_000,
      settledTokens: 0,
      reservedTokens: overlapAuthorization.inputTokensUpperBound +
        overlapAuthorization.maxOutputTokens,
      availableCalls: 0,
      availableUsdNanos: 0,
      availableTokens: 0,
      legacyOverlapUnresolved: true,
    });
    const legacyAuthorization = authoritativeReservation(legacyContext);
    expect(reopened.app.gameDatabase.budgetStatus(legacyPermit.runId)).toMatchObject({
      maxTokens: 1_000,
      usedCalls: 1,
      settledUsdNanos: 0,
      reservedUsdNanos: legacyAuthorization.reservedUsdNanos,
      settledTokens: 0,
      reservedTokens: legacyAuthorization.inputTokensUpperBound +
        legacyAuthorization.maxOutputTokens,
    });
    expect(reopened.app.gameDatabase.getBudgetRequest(
      legacyPermit.runId,
      "req-m6-legacy-tariff",
    )).toMatchObject({
      state: "usage_unknown",
      actualUsdNanos: null,
      pricingRateSource: "unverified",
    });
  });

  it("fix5 finding 4: migration preserves unknown token evidence through reconciliation", async () => {
    const first = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 1_000_000 },
    });
    const { runId, epoch } = await createRun(first.client, "wld_fix5_unknown_token_migration");
    const context = await decision(first.client, runId, epoch, "chr_xiaoqing");
    const requestId = "req-fix5-unknown-token-migration";
    const path = "/v1/runs/" + runId + "/budget/requests/" + requestId;
    const permit = await first.client.put<BudgetPermitResponse>(path, {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
    }, epoch);
    expect(permit.response.status).toBe(200);
    const authorization = permit.body.authorization;
    expect((await first.client.put(path + "/settlement", {
      schema_version: "cog.v1",
      status: "settled",
      input_tokens: 0,
      output_tokens: 10,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
    })).response.status).toBe(200);
    expect((await first.client.post(
      "/v1/runs/" + runId + "/usage",
      {
        schema_version: "cog.v1",
        calls: 1,
        input_tokens: 10,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_write_input_tokens: 0,
      },
      epoch,
    )).response.status).toBe(204);

    downgradeBudgetSchemaTo6465577(first.app);
    const session = first.client.sessionCookie();
    if (session === undefined) throw new Error("Expected owning session.");
    const databasePath = first.databasePath;
    await first.app.close();
    const upgraded = await startServer({}, databasePath);
    upgraded.client.useSessionCookie(session);

    expect(upgraded.app.gameDatabase.getBudgetRequest(runId, requestId)).toMatchObject({
      state: "settled",
      actualUsdNanos: 5_000,
      actualInputTokens: null,
      actualOutputTokens: null,
      actualCacheReadInputTokens: null,
      actualCacheWriteInputTokens: null,
      pricingTokenSource: "unknown",
    });
    expect(upgraded.app.gameDatabase.budgetStatus(runId)).toMatchObject({
      availableCalls: 0,
      availableUsdNanos: 0,
      availableTokens: 0,
      legacyOverlapUnresolved: true,
    });
    const resumed = await upgraded.client.post<BudgetLimitsResponse>(
      "/v1/runs/" + runId + "/budget/resume",
      {},
      epoch,
    );
    expect(resumed.response.status).toBe(200);
    const audit = upgraded.app.gameDatabase.raw.prepare(
      "SELECT legacy_usage_json, ledger_usage_json, chosen_usage_json, " +
      "legacy_usd_nanos, ledger_usd_nanos, chosen_usd_nanos " +
      "FROM budget_reconciliations WHERE run_id = ?",
    ).get(runId) as {
      legacy_usage_json: string;
      ledger_usage_json: string;
      chosen_usage_json: string;
      legacy_usd_nanos: number;
      ledger_usd_nanos: number;
      chosen_usd_nanos: number;
    };
    expect(JSON.parse(audit.legacy_usage_json)).toMatchObject({
      calls: 1,
      input_tokens: 10,
      output_tokens: 0,
    });
    expect(JSON.parse(audit.ledger_usage_json)).toMatchObject({
      calls: 1,
      input_tokens: authorization.input_tokens_upper_bound,
      output_tokens: authorization.max_output_tokens,
    });
    expect(JSON.parse(audit.chosen_usage_json)).toMatchObject({
      calls: 2,
      input_tokens: 10 + authorization.input_tokens_upper_bound,
      output_tokens: authorization.max_output_tokens,
    });
    expect(audit).toMatchObject({
      legacy_usd_nanos: 1_000,
      ledger_usd_nanos: 5_000,
      chosen_usd_nanos: 6_000,
    });
    expect(upgraded.app.gameDatabase.budgetStatus(runId)).toMatchObject({
      usedCalls: 2,
      settledUsdNanos: 6_000,
      settledTokens: 10,
      reservedTokens: authorization.input_tokens_upper_bound + authorization.max_output_tokens,
      legacyOverlapUnresolved: false,
    });
  });

  it("backfills independently archived rates and settles with that historical table", async () => {
    const first = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 1_000_000 },
    });
    const { runId, epoch } = await createRun(first.client, "wld_historical_rate_backfill");
    const context = await decision(first.client, runId, epoch, "chr_xiaoqing");
    const requestId = "req-historical-rate-backfill";
    const requestPath = "/v1/runs/" + runId + "/budget/requests/" + requestId;
    expect((await first.client.put(
      requestPath,
      {
        schema_version: "cog.v1",
        decision_id: context.decision_id,
        model: "claude-haiku-5-5",
        price_table_version: "anthropic-2026-12-05",
        input_tokens_upper_bound: 1,
        max_output_tokens: 1,
      },
      epoch,
    )).response.status).toBe(200);
    downgradeBudgetSchemaTo6465577(first.app);

    const session = first.client.sessionCookie();
    if (session === undefined) throw new Error("Expected the player session cookie.");
    const databasePath = first.databasePath;
    await first.app.close();
    const upgraded = await startServer({}, databasePath);
    upgraded.client.useSessionCookie(session);

    expect(upgraded.app.gameDatabase.getBudgetRequest(runId, requestId)).toMatchObject({
      priceTableVersion: "anthropic-2026-12-05",
      inputPriceNanos: 100,
      outputPriceNanos: 500,
      cacheReadPriceNanos: 10,
      cacheWritePriceNanos: 125,
      pricingRateSource: "historical_table",
    });
    const claimed = await upgraded.client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + runId + "/claim",
      {},
    );
    expect(claimed.response.status).toBe(200);
    const settled = await upgraded.client.put<BudgetSettlementResponse>(
      requestPath + "/settlement",
      {
        schema_version: "cog.v1",
        status: "settled",
        input_tokens: 100,
        output_tokens: 20,
        cache_read_input_tokens: 10,
        cache_write_input_tokens: 5,
      },
    );
    expect(settled.response.status).toBe(200);
    expect(settled.body).toMatchObject({
      status: "settled",
      actual_usd: 0.000020725,
      pricing_evidence: {
        price_table_version: "anthropic-2026-12-05",
        rate_source: "historical_table",
        token_source: "reported",
      },
    });
    expect(upgraded.app.gameDatabase.getBudgetRequest(runId, requestId)).toMatchObject({
      state: "settled",
      actualUsdNanos: 20_725,
      pricingRateSource: "historical_table",
    });
  });

  it("stops HTTP batches at the same first actionable dramatic tick as single stepping", async () => {
    const { app, client } = await startServer();
    const batched = await createRun(client, "wld_m6_http_batch_boundary");
    const singles = await createRun(client, "wld_m6_http_single_boundary");
    const batchResult = await client.post<{
      sim_tick: number;
      stopped_by: string;
      pending_decisions: PendingDecision[];
    }>(
      "/v1/runs/" + batched.runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 240 },
      batched.epoch,
    );
    expect(batchResult.response.status).toBe(200);
    expect(batchResult.body.stopped_by).toBe("decision_grace");
    expect(batchResult.body.pending_decisions.length).toBeGreaterThan(0);

    let singleBoundary: typeof batchResult.body | undefined;
    for (let index = 0; index < 240; index += 1) {
      const step = await client.post<typeof batchResult.body>(
        "/v1/runs/" + singles.runId + "/advance",
        { schema_version: "cog.v1", max_ticks: 1 },
        singles.epoch,
      );
      expect(step.response.status).toBe(200);
      if (step.body.pending_decisions.length > 0) {
        singleBoundary = step.body;
        break;
      }
    }
    expect(singleBoundary).toBeDefined();
    expect(batchResult.body.sim_tick).toBe(singleBoundary?.sim_tick);
    expect(batchResult.body.pending_decisions.map((pending) => ({
      actor_id: pending.actor_id,
      reason: pending.reason,
      not_before_tick: pending.not_before_tick,
    }))).toEqual(singleBoundary?.pending_decisions.map((pending) => ({
      actor_id: pending.actor_id,
      reason: pending.reason,
      not_before_tick: pending.not_before_tick,
    })));
    const batchCause = storedState(app, batched.runId).events.find((event) =>
      event.event_id === batchResult.body.pending_decisions[0]?.source_event_id);
    const singleCause = storedState(app, singles.runId).events.find((event) =>
      event.event_id === singleBoundary?.pending_decisions[0]?.source_event_id);
    expect(batchCause?.tick).toBe(singleCause?.tick);
    expect(batchCause?.tick).toBe(batchResult.body.sim_tick);
    const leasable = await client.post<DecisionContext>(
      "/v1/runs/" + batched.runId + "/decisions",
      {
        schema_version: "cog.v1",
        actor_id: batchResult.body.pending_decisions[0]?.actor_id,
        kind: "character_action",
      },
      batched.epoch,
    );
    expect(leasable.response.status).toBe(201);
    expect(leasable.body.sim_tick).toBe(batchResult.body.sim_tick);
  });

  it("advances past queued work owned by an actor who already has a valid lease", async () => {
    const { app, client } = await startServer({ decisionGraceTicks: 5 });
    const { runId, epoch } = await createRun(client, "wld_m6_leased_actor_queue");
    const base = storedState(app, runId);
    const atReviewTick = withStateHash({
      ...base,
      world: { ...base.world, sim_tick: 1303 },
    });
    app.gameDatabase.commitState(
      runId,
      atReviewTick,
      base.events.length,
      base.memories.length,
    );
    const addressed = queueDramatic(app, runId, "chr_wenwen", "addressed", 1303);
    const leased = await decision(client, runId, epoch, "chr_wenwen");
    expect(leased.sim_tick).toBe(1303);
    expect(leased.trigger.source_event_id).toBe(addressed.source_event_id);
    const queued = queueDramatic(app, runId, "chr_wenwen", "perceived_event", 1303);

    const advanced = await client.post<{
      sim_tick: number;
      stopped_by: string;
      pending_decisions: PendingDecision[];
    }>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expect(advanced.response.status).toBe(200);
    expect(advanced.body.sim_tick).toBe(1304);
    expect(advanced.body.stopped_by).toBe("max_ticks");
    expect(advanced.body.pending_decisions).toContainEqual(queued);
    expect(app.gameDatabase.getOpenDecision(runId, "chr_wenwen")?.decisionId)
      .toBe(leased.decision_id);

    const repeated = await client.post<DecisionContext>(
      "/v1/runs/" + runId + "/decisions",
      { schema_version: "cog.v1", actor_id: "chr_wenwen", kind: "character_action" },
      epoch,
    );
    expect(repeated.response.status).toBe(201);
    expect(repeated.body.decision_id).toBe(leased.decision_id);
    expect(storedState(app, runId).pendingDecisions).toContainEqual(queued);
  });

  it("stops advance at the decision grace barrier", async () => {
    const { client } = await startServer({ decisionGraceTicks: 5 });
    const { runId, epoch } = await createRun(client);
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const advanced = await client.post<{ sim_tick: number; stopped_by: string }>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 20 },
      epoch,
    );
    expect(advanced.response.status).toBe(200);
    expect(advanced.body.sim_tick).toBe(context.sim_tick + 5);
    expect(advanced.body.stopped_by).toBe("decision_grace");
  });

  it("replay_preserves_negotiated_limit across omitted, three, and two-attempt leases", async () => {
    const first = await startServer();
    const created = await createRun(first.client, "wld_replay_semantic_limits");
    for (const actorId of ["chr_xiaoqing", "chr_azhe", "chr_wenwen"]) {
      queueDramatic(first.app, created.runId, actorId);
    }
    const cookieValue = first.client.sessionCookie();
    if (cookieValue === undefined) throw new Error("Expected the source session cookie.");
    const omitted = await first.client.post<DecisionContext>(
      "/v1/runs/" + created.runId + "/decisions",
      { schema_version: "cog.v1", actor_id: "chr_xiaoqing", kind: "character_action" },
      created.epoch,
    );
    expect(omitted.response.status).toBe(201);
    expect(omitted.body.semantic_attempt_limit).toBeUndefined();
    expect(omitted.response.headers.get("x-cog-paid-dispatch")).toBeNull();
    expect((await submit(
      first.client,
      created.runId,
      created.epoch,
      omitted.body,
      proposal(omitted.body, "prp_limitomitted1"),
    )).response.status).toBe(200);

    await first.app.close();
    const second = await startServer({ semanticAttemptLimit: 3 }, first.databasePath);
    second.client.useSessionCookie(cookieValue);
    const three = await second.client.json<DecisionContext>(
      "/v1/runs/" + created.runId + "/decisions",
      {
        method: "POST",
        body: JSON.stringify({
          schema_version: "cog.v1",
          actor_id: "chr_azhe",
          kind: "character_action",
        }),
        headers: {
          "content-type": "application/json",
          "x-run-lock-epoch": String(created.epoch),
          "x-cog-paid-dispatch": "1",
        },
      },
    );
    expect(three.response.status).toBe(201);
    expect(three.body.semantic_attempt_limit).toBe(3);
    expect(three.response.headers.get("x-cog-paid-dispatch")).toBe("1");
    expect(three.response.headers.get("x-cog-cause-id")).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect((await submit(
      second.client,
      created.runId,
      created.epoch,
      three.body,
      proposal(three.body, "prp_limitthree001"),
    )).response.status).toBe(200);

    await second.app.close();
    const third = await startServer({ semanticAttemptLimit: 2 }, first.databasePath);
    third.client.useSessionCookie(cookieValue);
    const two = await third.client.json<DecisionContext>(
      "/v1/runs/" + created.runId + "/decisions",
      {
        method: "POST",
        body: JSON.stringify({
          schema_version: "cog.v1",
          actor_id: "chr_wenwen",
          kind: "character_action",
        }),
        headers: {
          "content-type": "application/json",
          "x-run-lock-epoch": String(created.epoch),
          "x-cog-paid-dispatch": "1",
        },
      },
    );
    expect(two.response.status).toBe(201);
    expect(two.body.semantic_attempt_limit).toBe(2);
    expect((await submit(
      third.client,
      created.runId,
      created.epoch,
      two.body,
      proposal(two.body, "prp_limittwo00001"),
    )).response.status).toBe(200);

    const saved = await third.client.post<{ save_id: string }>(
      "/v1/runs/" + created.runId + "/saves",
      { label: "negotiated limits" },
      created.epoch,
    );
    expect(saved.response.status).toBe(201);
    const portable = await third.client.json<ImportBody>(
      "/v1/saves/" + saved.body.save_id + "/export?format=portable",
    );
    expect(portable.response.status).toBe(200);
    expect("resume_start" in portable.body).toBe(true);
    const envelope = portable.body as ResumedLegacyEnvelope;
    const issueSteps = envelope.replay_segments.flatMap((trace) =>
      trace.steps.filter((step) => step.op === "issue"));
    expect(issueSteps.map((step) => step.op === "issue" ? step.semantic_attempt_limit : null))
      .toEqual([undefined, 3, 2]);

    const target = await startServer();
    const imported = await target.client.post<{ run_id: string }>("/v1/saves/import", portable.body);
    expect(imported.response.status).toBe(201);
    expect(target.app.gameDatabase.runVersions(imported.body.run_id)?.ruleset_version)
      .toBe(envelope.snapshot.versions.ruleset_version);

    const rejectDigestTampering = async (
      decisionId: string,
      mutate: (step: Extract<(typeof issueSteps)[number], { op: "issue" }>) => void,
    ): Promise<void> => {
      const candidate = structuredClone(envelope) as ResumedLegacyEnvelope;
      const candidateStep = candidate.replay_segments
        .flatMap((trace) => trace.steps)
        .find((step) => step.op === "issue" && step.decision_id === decisionId);
      if (candidateStep === undefined || candidateStep.op !== "issue") {
        throw new Error("Expected the model-backed issue step.");
      }
      mutate(candidateStep);
      const rejectedTarget = await startServer();
      const rejected = await rejectedTarget.client.post<ErrorResponse>("/v1/saves/import", candidate);
      expectError(rejected, "SCHEMA_INVALID", 422);
      expect(rejected.body.error.restore_issues).toEqual([expect.objectContaining({
        code: "REPLAY_EVIDENCE_MISSING",
        detail: expect.stringContaining("CONTEXT_DIGEST_MISMATCH"),
      })]);
      expect(runCount(rejectedTarget.app)).toBe(0);
      expect(saveCount(rejectedTarget.app)).toBe(0);
    };
    await rejectDigestTampering(omitted.body.decision_id, (step) => {
      (step as typeof step & { semantic_attempt_limit?: number }).semantic_attempt_limit = 3;
    });
    await rejectDigestTampering(three.body.decision_id, (step) => {
      delete (step as typeof step & { semantic_attempt_limit?: number }).semantic_attempt_limit;
    });
    await rejectDigestTampering(two.body.decision_id, (step) => {
      (step as typeof step & { semantic_attempt_limit?: number }).semantic_attempt_limit = 3;
    });
  });

  it("documents the 1.1 digest-evidence limit for fallback and still-open leases", async () => {
    const source = await startServer({ semanticAttemptLimit: 2 });
    const created = await createRun(source.client, "wld_replay_digest_limit");
    queueDramatic(source.app, created.runId, "chr_xiaoqing");
    queueDramatic(source.app, created.runId, "chr_azhe");
    const negotiatedLease = (actorId: string): Promise<JsonResponse<DecisionContext>> =>
      source.client.json<DecisionContext>("/v1/runs/" + created.runId + "/decisions", {
        method: "POST",
        body: JSON.stringify({
          schema_version: "cog.v1",
          actor_id: actorId,
          kind: "character_action",
        }),
        headers: {
          "content-type": "application/json",
          "x-run-lock-epoch": String(created.epoch),
          "x-cog-paid-dispatch": "1",
        },
      });
    const fallbackLease = await negotiatedLease("chr_xiaoqing");
    const openLease = await negotiatedLease("chr_azhe");
    expect(fallbackLease.response.status).toBe(201);
    expect(openLease.response.status).toBe(201);
    expect(fallbackLease.body.semantic_attempt_limit).toBe(2);
    expect(openLease.body.semantic_attempt_limit).toBe(2);
    const fallback = await source.client.post<CommitResult>(
      "/v1/runs/" + created.runId + "/decisions/" + fallbackLease.body.decision_id + "/abandon",
      { schema_version: "cog.v1", reason: "timeout", attempts_used: 1 },
      created.epoch,
    );
    expect(fallback.response.status).toBe(200);
    const saved = await source.client.post<{ save_id: string }>(
      "/v1/runs/" + created.runId + "/saves",
      { label: "fallback and open digest limit" },
      created.epoch,
    );
    const portable = await source.client.json<ResumedLegacyEnvelope>(
      "/v1/saves/" + saved.body.save_id + "/export?format=portable",
    );
    expect(portable.response.status).toBe(200);
    const candidate = structuredClone(portable.body);
    const issueSteps = candidate.replay_segments.flatMap((trace) => trace.steps)
      .filter((step) => step.op === "issue" &&
        (step.decision_id === fallbackLease.body.decision_id || step.decision_id === openLease.body.decision_id));
    expect(issueSteps).toHaveLength(2);
    for (const step of issueSteps) {
      if (step.op === "issue") {
        (step as typeof step & { semantic_attempt_limit?: number }).semantic_attempt_limit = 3;
      }
    }
    const target = await startServer();
    const imported = await target.client.post<{ run_id: string }>("/v1/saves/import", candidate);
    expect(imported.response.status).toBe(201);
    expect(runCount(target.app)).toBe(1);
    expect(saveCount(target.app)).toBe(1);
  });

  it("enforces the portable upload limit at 1,048,575, 1,048,576, and 1,048,577 bytes", async () => {
    const source = await startServer();
    const created = await createRun(source.client, "wld_portable_size_boundary");
    const saved = await source.client.post<{ save_id: string }>(
      "/v1/runs/" + created.runId + "/saves",
      { label: "size boundary" },
      created.epoch,
    );
    const portable = await source.client.json<ImportBody>(
      "/v1/saves/" + saved.body.save_id + "/export?format=portable",
    );
    expect(portable.response.status).toBe(200);
    expect(portable.response.headers.get("x-cog-portable-limit")).toBe("1048576");
    expect(Number(portable.response.headers.get("x-cog-portable-bytes"))).toBe(
      utf8Bytes(JSON.stringify(portable.body)).length,
    );

    for (const size of [1_048_575, 1_048_576, 1_048_577]) {
      const target = await startServer();
      const injected = await target.app.inject({
        method: "POST",
        url: "/v1/saves/import",
        headers: { "content-type": "application/json" },
        payload: rawJsonAtByteLength(portable.body, size),
      });
      const result: JsonResponse<{ run_id: string } | ErrorResponse> = {
        response: new Response(injected.body, {
          status: injected.statusCode,
        }),
        body: JSON.parse(injected.body) as { run_id: string } | ErrorResponse,
      };
      if (size <= 1_048_576) {
        expect(result.response.status).toBe(201);
        expect(runCount(target.app)).toBe(1);
        expect(saveCount(target.app)).toBe(1);
      } else {
        expectError(result as JsonResponse<ErrorResponse>, "SCHEMA_INVALID", 413);
        expect(runCount(target.app)).toBe(0);
        expect(saveCount(target.app)).toBe(0);
      }
    }

    const missingTarget = await startServer();
    const missing = await missingTarget.client.json<ErrorResponse>("/v1/saves/import", { method: "POST" });
    expectError(missing, "SCHEMA_INVALID", 422);
    expect(runCount(missingTarget.app)).toBe(0);
    expect(saveCount(missingTarget.app)).toBe(0);
  });

  it("rejects an oversized portable upload over the live chunked transport", async () => {
    const source = await startServer();
    const created = await createRun(source.client, "wld_portable_live_chunked_boundary");
    const saved = await source.client.post<{ save_id: string }>(
      "/v1/runs/" + created.runId + "/saves",
      { label: "live chunked boundary" },
      created.epoch,
    );
    const portable = await source.client.json<ImportBody>(
      "/v1/saves/" + saved.body.save_id + "/export?format=portable",
    );
    expect(portable.response.status).toBe(200);
    const chunkedTarget = await startServer();
    const chunkedBytes = new TextEncoder().encode(rawJsonAtByteLength(portable.body, 1_048_577));
    const chunkedBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunkedBytes);
        controller.close();
      },
    });
    const chunked = await chunkedTarget.client.json<ErrorResponse>("/v1/saves/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: chunkedBody as unknown as RequestInit["body"],
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    expectError(chunked, "SCHEMA_INVALID", 413);
    expect(runCount(chunkedTarget.app)).toBe(0);
    expect(saveCount(chunkedTarget.app)).toBe(0);
  });

  it("portable_preserves_resumed_decision_records through two cold legacy imports and two envelope imports", async () => {
    const original = await startServer();
    const sourceRun = await createRun(original.client);
    const sourceSave = await original.client.post<{ save_id: string }>(
      "/v1/runs/" + sourceRun.runId + "/saves",
      { label: "legacy seed" },
      sourceRun.epoch,
    );
    const sourceExport = await original.client.json<SaveSnapshot>(
      "/v1/saves/" + sourceSave.body.save_id + "/export",
    );
    const legacyBody = asUnmarkedSnapshot(sourceExport.body);

    const firstLegacyServer = await startServer();
    const firstLegacyImport = await firstLegacyServer.client.post<{ save_id: string }>(
      "/v1/saves/import",
      legacyBody,
    );
    expect(firstLegacyImport.response.status).toBe(201);
    const onceImported = await firstLegacyServer.client.json<SaveSnapshot>(
      "/v1/saves/" + firstLegacyImport.body.save_id + "/export",
    );
    expect(onceImported.body.versions.contract_revision).toBeUndefined();

    const continuedServer = await startServer({ leaseSeconds: 60 });
    const secondLegacyImport = await continuedServer.client.post<{ run_id: string; save_id: string }>(
      "/v1/saves/import",
      onceImported.body,
    );
    expect(secondLegacyImport.response.status).toBe(201);
    const continuedRunId = secondLegacyImport.body.run_id;
    const claim = await continuedServer.client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + continuedRunId + "/claim",
      {},
    );
    expect(claim.response.status).toBe(200);

    let pending: PendingDecision | undefined;
    for (let batch = 0; batch < 12 && pending === undefined; batch += 1) {
      const advanced = await continuedServer.client.post<{ pending_decisions: PendingDecision[] }>(
        "/v1/runs/" + continuedRunId + "/advance",
        { schema_version: "cog.v1", max_ticks: 240 },
        claim.body.run_lock_epoch,
      );
      expect(advanced.response.status).toBe(200);
      pending = advanced.body.pending_decisions[0];
    }
    if (pending === undefined) throw new Error("Expected natural dramatic work after legacy continuation.");
    const leased = await continuedServer.client.post<DecisionContext>(
      "/v1/runs/" + continuedRunId + "/decisions",
      { schema_version: "cog.v1", actor_id: pending.actor_id, kind: "character_action" },
      claim.body.run_lock_epoch,
    );
    expect(leased.response.status).toBe(201);
    const fallback = await continuedServer.client.post<CommitResult>(
      "/v1/runs/" + continuedRunId + "/decisions/" + leased.body.decision_id + "/abandon",
      { schema_version: "cog.v1", reason: "timeout", attempts_used: 1 },
      claim.body.run_lock_epoch,
    );
    expect(fallback.response.status).toBe(200);
    expect(fallback.body.proposal_id).toBeNull();

    const afterFallback = await continuedServer.client.post(
      "/v1/runs/" + continuedRunId + "/advance",
      { schema_version: "cog.v1", max_ticks: 240 },
      claim.body.run_lock_epoch,
    );
    expect(afterFallback.response.status).toBe(200);
    const resumedSave = await continuedServer.client.post<{ save_id: string }>(
      "/v1/runs/" + continuedRunId + "/saves",
      { label: "resumed fallback" },
      claim.body.run_lock_epoch,
    );
    const portable = await continuedServer.client.json<ResumedLegacyEnvelope>(
      "/v1/saves/" + resumedSave.body.save_id + "/export?format=portable",
    );
    expect(portable.response.status).toBe(200);
    expect(portable.body.resume_start.contract_revision).toBe("1.1");
    expect(portable.body.snapshot.versions.contract_revision).toBeUndefined();
    expect(portable.body.prefix_snapshot.events).toEqual([]);
    expect(portable.body.replay_segments).toHaveLength(1);
    const sourceRecords = continuedServer.app.gameDatabase.decisionRecords(continuedRunId);
    expect(sourceRecords).toHaveLength(1);
    expect(sourceRecords[0]).toMatchObject({
      outcome: "fallback",
      abandon_reason: "timeout",
      attempts_used: 1,
      dispatch_kind: "none",
      dispatch_ids: [],
    });
    expect(portable.body.replay_segments[0]?.decision_records).toHaveLength(1);

    const firstEnvelopeTarget = await startServer();
    const firstEnvelopeImport = await firstEnvelopeTarget.client.post<{ run_id: string; save_id: string }>(
      "/v1/saves/import",
      portable.body,
    );
    expect(firstEnvelopeImport.response.status).toBe(201);
    const firstImportedRecords = firstEnvelopeTarget.app.gameDatabase.decisionRecords(
      firstEnvelopeImport.body.run_id,
    );
    expect(normalizedDecisionRecords(firstImportedRecords)).toEqual(normalizedDecisionRecords(sourceRecords));
    expect(firstImportedRecords.map((record) => record.result.run_id))
      .toEqual([firstEnvelopeImport.body.run_id]);
    expect(firstImportedRecords.flatMap((record) => record.result.events.map((event) => event.run_id)))
      .toEqual(firstImportedRecords.flatMap((record) => record.result.events.map(() =>
        firstEnvelopeImport.body.run_id)));
    const firstStoredEvidence = firstEnvelopeTarget.app.gameDatabase
      .getRun(firstEnvelopeImport.body.run_id, firstEnvelopeTarget.app.gameDatabase.playerForSession(
        firstEnvelopeTarget.client.sessionCookie()?.split("=", 2)[1] ?? "",
      ) ?? "")?.writerEvidence;
    if (firstStoredEvidence?.kind !== "resumed") throw new Error("Expected resumed writer evidence.");
    expect(firstStoredEvidence.replaySegments.flatMap((trace) => trace.decision_records ?? [])
      .map((record) => record.result.run_id)).toEqual([continuedRunId]);
    const reexported = await firstEnvelopeTarget.client.json<ResumedLegacyEnvelope>(
      "/v1/saves/" + firstEnvelopeImport.body.save_id + "/export?format=portable",
    );
    expect(reexported.response.status).toBe(200);
    expect(reexported.body.replay_segments).toHaveLength(2);

    const secondEnvelopeTarget = await startServer();
    const secondEnvelopeImport = await secondEnvelopeTarget.client.post<{ run_id: string }>(
      "/v1/saves/import",
      reexported.body,
    );
    expect(secondEnvelopeImport.response.status).toBe(201);
    const secondImportedRecords = secondEnvelopeTarget.app.gameDatabase.decisionRecords(
      secondEnvelopeImport.body.run_id,
    );
    expect(normalizedDecisionRecords(secondImportedRecords)).toEqual(normalizedDecisionRecords(sourceRecords));
    expect(secondImportedRecords.map((record) => record.result.run_id))
      .toEqual([secondEnvelopeImport.body.run_id]);
    expect(secondImportedRecords.flatMap((record) => record.result.events.map((event) => event.run_id)))
      .toEqual(secondImportedRecords.flatMap((record) => record.result.events.map(() =>
        secondEnvelopeImport.body.run_id)));

    const rejectMutation = async (
      mutate: (candidate: any) => void,
      expectedDetail?: string,
      expectedCode: ErrorCode = "SCHEMA_INVALID",
    ): Promise<void> => {
      const candidate = structuredClone(portable.body) as any;
      mutate(candidate);
      const target = await startServer();
      const rejected = await target.client.post<ErrorResponse>("/v1/saves/import", candidate);
      expectError(rejected, expectedCode, 422);
      if (expectedDetail !== undefined) {
        expect(rejected.body.error.restore_issues).toEqual([expect.objectContaining({
          code: "REPLAY_EVIDENCE_MISSING",
          detail: expect.stringContaining(expectedDetail),
        })]);
      }
      expect(runCount(target.app)).toBe(0);
      expect(saveCount(target.app)).toBe(0);
    };
    await rejectMutation((candidate) => {
      candidate.snapshot.versions.contract_revision = "1.1";
    }, undefined, "UNKNOWN_FIELD");
    await rejectMutation((candidate) => {
      candidate.resume_start.prefix_event_chain_head = "sha256:" + "f".repeat(64);
    }, "resumed prefix marker mismatch");
    await rejectMutation((candidate) => {
      candidate.replay_segments[0].initial_state_hash = "sha256:" + "f".repeat(64);
    }, "segment initial_state_hash mismatch");
    await rejectMutation((candidate) => {
      const completion = candidate.snapshot.events.find((event: CommittedEvent) =>
        event.seq > candidate.resume_start.prefix_through_seq && event.type === "action_completed");
      if (completion === undefined) throw new Error("Expected a post-resume completion event.");
      delete completion.payload.payload_version;
      let chain = EMPTY_EVENT_CHAIN_HASH;
      for (const event of candidate.snapshot.events as CommittedEvent[]) {
        chain = nextEventChainHash(chain, event as unknown as CanonicalJsonValue);
      }
      candidate.snapshot.event_chain_head = chain;
    }, "post-resume event is not WriterEvent11");
    await rejectMutation((candidate) => {
      const segment = candidate.replay_segments.find((trace: { decision_records?: unknown[] }) =>
        (trace.decision_records?.length ?? 0) > 0);
      if (segment === undefined) throw new Error("Expected a segment decision record.");
      segment.decision_records = [];
    }, "decision record count mismatch");
    await rejectMutation((candidate) => {
      candidate.resume_start.unverified_state_versions.to += 1;
    }, "resumed unverified_state_versions mismatch");
    await rejectMutation((candidate) => {
      candidate.prefix_snapshot.profiles[0].summary += " altered prefix";
    }, "resumed prefix immutable fields mismatch");
    await rejectMutation((candidate) => {
      const segment = candidate.replay_segments.find((trace: { decision_records?: DramaticDecisionRecord[] }) =>
        (trace.decision_records?.length ?? 0) > 0);
      const existing = segment?.decision_records?.[0];
      if (segment === undefined || existing === undefined) throw new Error("Expected a segment decision record.");
      segment.decision_records?.push({
        ...structuredClone(existing),
        decision_id: "dec_surplusrecord01",
        order: existing.order + 100,
        result: {
          ...structuredClone(existing.result),
          decision_id: "dec_surplusrecord01",
        },
      });
    }, "decision records do not match committed steps");
  });

  it("invalidates and requeues pre-upgrade leases before proposal or abandon completion", async () => {
    for (const completionKind of ["proposal", "abandon"] as const) {
      const source = await startServer();
      const run = await createRun(source.client, "wld_preupgrade_" + completionKind);
      const trigger = queueDramatic(source.app, run.runId, "chr_xiaoqing");
      const legacyLease = await source.client.post<DecisionContext>(
        "/v1/runs/" + run.runId + "/decisions",
        { schema_version: "cog.v1", actor_id: trigger.actor_id, kind: "character_action" },
        run.epoch,
      );
      expect(legacyLease.response.status).toBe(201);
      source.app.gameDatabase.raw.prepare(
        "UPDATE runs SET writer_evidence_json = NULL, writer_started = 0 WHERE run_id = ?",
      ).run(run.runId);

      const stale = completionKind === "proposal"
        ? await submit(
            source.client,
            run.runId,
            run.epoch,
            legacyLease.body,
            proposal(legacyLease.body, "prp_preupgradeold1"),
          ) as unknown as JsonResponse<ErrorResponse>
        : await source.client.post<ErrorResponse>(
            "/v1/runs/" + run.runId + "/decisions/" + legacyLease.body.decision_id + "/abandon",
            { schema_version: "cog.v1", reason: "timeout", attempts_used: 1 },
            run.epoch,
          );
      expectError(stale, "DECISION_ALREADY_RESOLVED", 409);
      expect(storedState(source.app, run.runId).pendingDecisions).toContainEqual(trigger);

      const reissued = await source.client.post<DecisionContext>(
        "/v1/runs/" + run.runId + "/decisions",
        { schema_version: "cog.v1", actor_id: trigger.actor_id, kind: "character_action" },
        run.epoch,
      );
      expect(reissued.response.status).toBe(201);
      expect(reissued.body.decision_id).not.toBe(legacyLease.body.decision_id);
      expect(reissued.body.turn_id).toBeGreaterThan(legacyLease.body.turn_id);
      expect(reissued.body.trigger).toEqual({
        reason: trigger.reason,
        source_event_id: trigger.source_event_id,
      });
      if (completionKind === "proposal") {
        const committed = await submit(
          source.client,
          run.runId,
          run.epoch,
          reissued.body,
          proposal(reissued.body, "prp_preupgradenew1"),
        );
        expect(committed.response.status).toBe(200);
      } else {
        const committed = await source.client.post<CommitResult>(
          "/v1/runs/" + run.runId + "/decisions/" + reissued.body.decision_id + "/abandon",
          { schema_version: "cog.v1", reason: "timeout", attempts_used: 1 },
          run.epoch,
        );
        expect(committed.response.status).toBe(200);
      }

      const sourceRecords = source.app.gameDatabase.decisionRecords(run.runId);
      expect(sourceRecords).toHaveLength(1);
      expect(sourceRecords[0]).toMatchObject({
        decision_id: reissued.body.decision_id,
        outcome: completionKind === "proposal" ? "model" : "fallback",
      });
      expect(sourceRecords[0]?.result.run_id).toBe(run.runId);
      const saved = await source.client.post<{ save_id: string }>(
        "/v1/runs/" + run.runId + "/saves",
        { label: "pre-upgrade " + completionKind },
        run.epoch,
      );
      const portable = await source.client.json<ResumedLegacyEnvelope>(
        "/v1/saves/" + saved.body.save_id + "/export?format=portable",
      );
      expect(portable.response.status).toBe(200);
      const steps = portable.body.replay_segments.flatMap((trace) => trace.steps);
      expect(steps).toContainEqual({
        op: "close_lease",
        decision_id: legacyLease.body.decision_id,
        requeue: true,
      });
      expect(steps.some((step) => step.op === "issue" &&
        step.decision_id === reissued.body.decision_id)).toBe(true);
      expect(steps.some((step) => step.op === "model"
        ? step.proposal.decision_id === reissued.body.decision_id
        : step.op === "fallback" && step.decision_id === reissued.body.decision_id)).toBe(true);
      expect(steps.some((step) => step.op === "model"
        ? step.proposal.decision_id === legacyLease.body.decision_id
        : step.op === "fallback" && step.decision_id === legacyLease.body.decision_id)).toBe(false);

      const target = await startServer();
      const imported = await target.client.post<{ run_id: string }>("/v1/saves/import", portable.body);
      expect(imported.response.status).toBe(201);
      const importedRecords = target.app.gameDatabase.decisionRecords(imported.body.run_id);
      expect(importedRecords).toHaveLength(1);
      expect(importedRecords[0]).toMatchObject({
        decision_id: reissued.body.decision_id,
        outcome: completionKind === "proposal" ? "model" : "fallback",
        result: { run_id: imported.body.run_id },
      });
      expect(importedRecords[0]?.result.events.every((event) =>
        event.run_id === imported.body.run_id)).toBe(true);
    }
  });

  it("preserves lease cut points, reverse completion, and order high-water through load and portable import", async () => {
    const source = await startServer();
    const run = await createRun(source.client, "wld_lease_cut_points");
    const actors = ["chr_xiaoqing", "chr_azhe"] as const;
    const triggers = actors.map((actorId) => queueDramatic(source.app, run.runId, actorId));
    const originalContexts: DecisionContext[] = [];
    for (const actorId of actors) {
      const opened = await source.client.post<DecisionContext>(
        "/v1/runs/" + run.runId + "/decisions",
        { schema_version: "cog.v1", actor_id: actorId, kind: "character_action" },
        run.epoch,
      );
      expect(opened.response.status).toBe(201);
      originalContexts.push(opened.body);
    }
    expect(originalContexts.map((context) => context.turn_id)).toEqual([1, 2]);

    const openSave = await source.client.post<{ save_id: string }>(
      "/v1/runs/" + run.runId + "/saves",
      { label: "two open leases" },
      run.epoch,
    );
    const openPortable = await source.client.json<ResumedLegacyEnvelope>(
      "/v1/saves/" + openSave.body.save_id + "/export?format=portable",
    );
    expect(openPortable.response.status).toBe(200);
    expect(openPortable.body.replay_segments.flatMap((trace) => trace.steps)
      .filter((step) => step.op === "issue")).toHaveLength(2);

    const importedOpen = await startServer();
    const openImport = await importedOpen.client.post<{ run_id: string }>(
      "/v1/saves/import",
      openPortable.body,
    );
    expect(openImport.response.status).toBe(201);
    const importedPending = storedState(importedOpen.app, openImport.body.run_id).pendingDecisions;

    const loaded = await source.client.post(
      "/v1/saves/" + openSave.body.save_id + "/load",
      {},
      run.epoch,
    );
    expect(loaded.response.status).toBe(200);
    const loadedState = storedState(source.app, run.runId);
    expect(Object.keys(loadedState.runtime.decisions)).toEqual([]);
    expect(loadedState.pendingDecisions).toEqual(importedPending);
    expect(loadedState.pendingDecisions).toEqual(expect.arrayContaining(triggers));
    const staleLease = await submit(
      source.client,
      run.runId,
      run.epoch,
      originalContexts[0] as DecisionContext,
      proposal(originalContexts[0] as DecisionContext, "prp_loadedold001"),
    );
    expectError(staleLease as unknown as JsonResponse<ErrorResponse>, "DECISION_ALREADY_RESOLVED", 409);

    const importedClaim = await importedOpen.client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + openImport.body.run_id + "/claim",
      {},
    );
    const sourceReissued: DecisionContext[] = [];
    const importedReissued: DecisionContext[] = [];
    for (const actorId of actors) {
      const sourceContext = await source.client.post<DecisionContext>(
        "/v1/runs/" + run.runId + "/decisions",
        { schema_version: "cog.v1", actor_id: actorId, kind: "character_action" },
        run.epoch,
      );
      const importedContext = await importedOpen.client.post<DecisionContext>(
        "/v1/runs/" + openImport.body.run_id + "/decisions",
        { schema_version: "cog.v1", actor_id: actorId, kind: "character_action" },
        importedClaim.body.run_lock_epoch,
      );
      expect(sourceContext.response.status).toBe(201);
      expect(importedContext.response.status).toBe(201);
      sourceReissued.push(sourceContext.body);
      importedReissued.push(importedContext.body);
    }
    expect(sourceReissued.map((context) => [context.actor_id, context.trigger, context.turn_id]))
      .toEqual(importedReissued.map((context) => [context.actor_id, context.trigger, context.turn_id]));
    expect(sourceReissued.map((context) => context.turn_id)).toEqual([3, 4]);

    const later = sourceReissued[1] as DecisionContext;
    const earlier = sourceReissued[0] as DecisionContext;
    expect((await submit(source.client, run.runId, run.epoch, later, proposal(later, "prp_reverse00002")))
      .response.status).toBe(200);
    expect((await submit(source.client, run.runId, run.epoch, earlier, proposal(earlier, "prp_reverse00001")))
      .response.status).toBe(200);
    const records = source.app.gameDatabase.decisionRecords(run.runId);
    expect(records.map((record) => record.order)).toEqual([3, 4]);
    expect(records[0]?.result.state_version).toBeGreaterThan(records[1]?.result.state_version ?? 0);

    const resolvedSave = await source.client.post<{ save_id: string }>(
      "/v1/runs/" + run.runId + "/saves",
      { label: "reverse completion" },
      run.epoch,
    );
    const resolvedPortable = await source.client.json<ResumedLegacyEnvelope>(
      "/v1/saves/" + resolvedSave.body.save_id + "/export?format=portable",
    );
    const resolvedTarget = await startServer();
    const resolvedImport = await resolvedTarget.client.post<{ run_id: string }>(
      "/v1/saves/import",
      resolvedPortable.body,
    );
    expect(resolvedImport.response.status).toBe(201);
    expect(normalizedDecisionRecords(resolvedTarget.app.gameDatabase.decisionRecords(
      resolvedImport.body.run_id,
    ))).toEqual(normalizedDecisionRecords(records));
    expect(resolvedTarget.app.gameDatabase.nextDecisionOrder(resolvedImport.body.run_id)).toBe(5);
  });

  it("keeps the section-4 four-way world result equivalent through HTTP save and load", async () => {
    const fixture = await startServer();
    const runs: Array<{ runId: string; epoch: number }> = [];
    for (let index = 0; index < 4; index += 1) {
      const body = createBody("wld_four_way_equivalence");
      const world = body["world_config"] as WorldConfig;
      body["world_config"] = { ...world, event_deck: [] };
      const created = await fixture.client.post<{ run_id: string }>("/v1/runs", body);
      expect(created.response.status).toBe(201);
      const claimed = await fixture.client.post<{ run_lock_epoch: number }>(
        "/v1/runs/" + created.body.run_id + "/claim",
        {},
      );
      runs.push({ runId: created.body.run_id, epoch: claimed.body.run_lock_epoch });
    }
    const advanceBy = async (run: { runId: string; epoch: number }, ticks: number): Promise<void> => {
      const result = await fixture.client.post(
        "/v1/runs/" + run.runId + "/advance",
        { schema_version: "cog.v1", max_ticks: ticks },
        run.epoch,
      );
      expect(result.response.status).toBe(200);
    };

    await advanceBy(runs[0] as { runId: string; epoch: number }, 240);
    for (let tick = 0; tick < 240; tick += 1) {
      await advanceBy(runs[1] as { runId: string; epoch: number }, 1);
    }
    for (const ticks of [37, 5, 80, 1, 117]) {
      await advanceBy(runs[2] as { runId: string; epoch: number }, ticks);
    }
    await advanceBy(runs[3] as { runId: string; epoch: number }, 100);
    const midpoint = await fixture.client.post<{ save_id: string }>(
      "/v1/runs/" + runs[3]?.runId + "/saves",
      { label: "four-way midpoint" },
      runs[3]?.epoch,
    );
    expect(midpoint.response.status).toBe(201);
    expect((await fixture.client.post(
      "/v1/saves/" + midpoint.body.save_id + "/load",
      {},
      runs[3]?.epoch,
    )).response.status).toBe(200);
    await advanceBy(runs[3] as { runId: string; epoch: number }, 140);

    const states = runs.map((run) => storedState(fixture.app, run.runId));
    const comparableWorld = (state: EngineState): unknown => {
      const { run_id: _runId, state_hash: _stateHash, state_version: _stateVersion, ...world } = state.world;
      return world;
    };
    const comparableEvents = (state: EngineState): unknown => state.events.map((event) => {
      const { run_id: _runId, state_version: _stateVersion, ...rest } = event;
      return rest;
    });
    for (const state of states.slice(1)) {
      expect(comparableWorld(state)).toEqual(comparableWorld(states[0] as EngineState));
      expect(comparableEvents(state)).toEqual(comparableEvents(states[0] as EngineState));
      expect(state.pendingDecisions).toEqual((states[0] as EngineState).pendingDecisions);
      expect(state.runtime.inFlight).toEqual((states[0] as EngineState).runtime.inFlight);
      expect(state.runtime.items).toEqual((states[0] as EngineState).runtime.items);
      expect(state.runtime.entertainmentTolerance)
        .toEqual((states[0] as EngineState).runtime.entertainmentTolerance);
    }

    const expectedTraceShapes = [
      [240],
      Array.from({ length: 240 }, () => 1),
      [37, 5, 80, 1, 117],
      [100, 140],
    ];
    for (let index = 0; index < runs.length; index += 1) {
      const run = runs[index] as { runId: string; epoch: number };
      const saved = await fixture.client.post<{ save_id: string }>(
        "/v1/runs/" + run.runId + "/saves",
        { label: "four-way final " + index },
        run.epoch,
      );
      const exported = await fixture.client.json<SaveSnapshot>(
        "/v1/saves/" + saved.body.save_id + "/export",
      );
      expect(exported.body.versions.contract_revision).toBe("1.1");
      expect(exported.body.replay_trace?.steps.map((step) =>
        step.op === "advance" ? step.ticks : null)).toEqual(expectedTraceShapes[index]);
      expect(exported.body.replay_trace?.checks).toHaveLength((expectedTraceShapes[index]?.length ?? 0) + 1);
    }
  });

  it("preserves commit-then-flicker pending and dispatch order across live, load, and fresh import", async () => {
    const source = await startServer();
    const created = await source.client.post<{ run_id: string }>(
      "/v1/runs",
      createBody("wld_commit_then_flicker"),
    );
    const claimed = await source.client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + created.body.run_id + "/claim",
      {},
    );
    const initial = storedState(source.app, created.body.run_id);
    const committedEvent: CommittedEvent = {
      event_id: "evt_" + String(initial.world.last_event_seq + 1).padStart(6, "0"),
      run_id: created.body.run_id,
      seq: initial.world.last_event_seq + 1,
      state_version: initial.world.state_version + 1,
      tick: initial.world.sim_tick,
      type: "environment_event",
      actor_id: null,
      payload: { kind: "commit_marker" },
      source: "director",
      decision_id: null,
      proposal_id: null,
      cause_event_ids: [],
      perceived_by: [],
      log_text: "前一批狀態已提交。",
    };
    const committed = withStateHash({
      ...initial,
      world: {
        ...initial.world,
        state_version: committedEvent.state_version,
        last_event_seq: committedEvent.seq,
      },
      events: [...initial.events, committedEvent],
      eventChainHead: nextEventChainHash(
        initial.eventChainHead,
        committedEvent as unknown as CanonicalJsonValue,
      ),
    });
    source.app.gameDatabase.commitState(
      created.body.run_id,
      committed,
      initial.events.length,
      initial.memories.length,
    );

    const seq = committedEvent.seq + 1;
    const flicker: CommittedEvent = {
      event_id: "evt_" + String(seq).padStart(6, "0"),
      run_id: created.body.run_id,
      seq,
      state_version: committed.world.state_version + 1,
      tick: committed.world.sim_tick,
      type: "environment_event",
      actor_id: null,
      payload: { kind: "env_power_flicker", template_id: "env_power_flicker" },
      source: "director",
      decision_id: null,
      proposal_id: null,
      cause_event_ids: [],
      perceived_by: ["chr_xiaoqing"],
      log_text: "燈光忽然閃爍。",
    };
    const perception: PendingDecision = {
      actor_id: "chr_xiaoqing",
      reason: "perceived_event",
      source_event_id: flicker.event_id,
      not_before_tick: flicker.tick,
    };
    const withFlicker: EngineState = {
      ...committed,
      world: {
        ...committed.world,
        state_version: flicker.state_version,
        last_event_seq: flicker.seq,
      },
      events: [...committed.events, flicker],
      eventChainHead: nextEventChainHash(
        committed.eventChainHead,
        flicker as unknown as CanonicalJsonValue,
      ),
      pendingDecisions: [...committed.pendingDecisions, perception],
    };
    const reset = withStateHash(enqueuePendingDecision(withFlicker, perception));
    source.app.gameDatabase.commitState(
      created.body.run_id,
      reset,
      committed.events.length,
      committed.memories.length,
    );
    const flickerLease = await source.client.post<DecisionContext>(
      "/v1/runs/" + created.body.run_id + "/decisions",
      { schema_version: "cog.v1", actor_id: perception.actor_id, kind: "character_action" },
      claimed.body.run_lock_epoch,
    );
    expect(flickerLease.response.status).toBe(201);
    expect(flickerLease.body.trigger).toEqual({
      reason: perception.reason,
      source_event_id: perception.source_event_id,
    });
    const livePending = [perception];
    const saved = await source.client.post<{ save_id: string }>(
      "/v1/runs/" + created.body.run_id + "/saves",
      { label: "commit then flicker" },
      claimed.body.run_lock_epoch,
    );
    const portable = await source.client.json<ResumedLegacyEnvelope>(
      "/v1/saves/" + saved.body.save_id + "/export?format=portable",
    );
    expect(portable.response.status).toBe(200);
    expect((await source.client.post(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      claimed.body.run_lock_epoch,
    )).response.status).toBe(200);
    expect(storedState(source.app, created.body.run_id).pendingDecisions).toEqual(livePending);

    const target = await startServer();
    const imported = await target.client.post<{ run_id: string }>("/v1/saves/import", portable.body);
    expect(imported.response.status).toBe(201);
    expect(storedState(target.app, imported.body.run_id).pendingDecisions).toEqual(livePending);
    const targetClaim = await target.client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + imported.body.run_id + "/claim",
      {},
    );
    const sourceSequence: Array<[string, DecisionContext["trigger"], number]> = [];
    const targetSequence: Array<[string, DecisionContext["trigger"], number]> = [];
    for (const pending of livePending) {
      const sourceLease = await source.client.post<DecisionContext>(
        "/v1/runs/" + created.body.run_id + "/decisions",
        { schema_version: "cog.v1", actor_id: pending.actor_id, kind: "character_action" },
        claimed.body.run_lock_epoch,
      );
      const targetLease = await target.client.post<DecisionContext>(
        "/v1/runs/" + imported.body.run_id + "/decisions",
        { schema_version: "cog.v1", actor_id: pending.actor_id, kind: "character_action" },
        targetClaim.body.run_lock_epoch,
      );
      expect(sourceLease.response.status).toBe(201);
      expect(targetLease.response.status).toBe(201);
      sourceSequence.push([sourceLease.body.actor_id, sourceLease.body.trigger, sourceLease.body.turn_id]);
      targetSequence.push([targetLease.body.actor_id, targetLease.body.trigger, targetLease.body.turn_id]);
    }
    expect(targetSequence).toEqual(sourceSequence);
  });

  it("preserves scenario D open-lease flickers in 001-002 order across live, load, and portable import", async () => {
    const source = await startServer();
    const actorId = "chr_xiaoqing";
    const run = await createRun(source.client, "wld_resume_order_open_lease");
    const first = enqueuePowerFlicker(source.app, run.runId, actorId);
    const opened = await source.client.post<DecisionContext>(
      "/v1/runs/" + run.runId + "/decisions",
      { schema_version: "cog.v1", actor_id: actorId, kind: "character_action" },
      run.epoch,
    );
    expect(opened.response.status).toBe(201);
    expect(opened.body.trigger).toEqual({
      reason: first.reason,
      source_event_id: first.source_event_id,
    });
    const second = enqueuePowerFlicker(source.app, run.runId, actorId);
    const boundary = storedState(source.app, run.runId);
    const pendingView = (pending: PendingDecision): OrderedPendingView => ({
      actor_id: pending.actor_id,
      reason: pending.reason,
      source_event_id: pending.source_event_id,
      not_before_tick: pending.not_before_tick,
    });
    const expectedQueue = [pendingView(first), pendingView(second)];
    expect(fullOrderedPending(source.app, run.runId)).toEqual(expectedQueue);

    const saved = await source.client.post<{ save_id: string }>(
      "/v1/runs/" + run.runId + "/saves",
      { label: "scenario D open flicker lease" },
      run.epoch,
    );
    expect(saved.response.status).toBe(201);
    const bare = await source.client.json<SaveSnapshot>(
      "/v1/saves/" + saved.body.save_id + "/export",
    );
    const evidence = resumedFlickerEvidence(
      source.app,
      run.runId,
      bare.body,
      boundary,
      first,
      opened.body,
    );
    installSaveWriterEvidence(source.app, saved.body.save_id, evidence);
    const portable = await source.client.json<ResumedLegacyEnvelope>(
      "/v1/saves/" + saved.body.save_id + "/export?format=portable",
    );
    expect(portable.response.status).toBe(200);

    const bareTarget = await startServer();
    const bareImport = await bareTarget.client.post<ErrorResponse>(
      "/v1/saves/import",
      bare.body,
    );
    expectError(bareImport, "SCHEMA_INVALID", 422);
    expect(runCount(bareTarget.app)).toBe(0);
    expect(saveCount(bareTarget.app)).toBe(0);

    const liveSequence = await drainActorDecisions(
      source,
      run.runId,
      run.epoch,
      actorId,
      "prp_dlivecase",
    );
    const loaded = await source.client.post(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      run.epoch,
    );
    expect(loaded.response.status).toBe(200);
    expect(fullOrderedPending(source.app, run.runId)).toEqual(expectedQueue);
    const loadedSequence = await drainActorDecisions(
      source,
      run.runId,
      run.epoch,
      actorId,
      "prp_dloadcase",
    );

    const target = await startServer();
    const imported = await target.client.post<{ run_id: string }>(
      "/v1/saves/import",
      portable.body,
    );
    expect(imported.response.status, JSON.stringify(imported.body)).toBe(201);
    const targetClaim = await target.client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + imported.body.run_id + "/claim",
      {},
    );
    expect(fullOrderedPending(target.app, imported.body.run_id)).toEqual(expectedQueue);
    const importedSequence = await drainActorDecisions(
      target,
      imported.body.run_id,
      targetClaim.body.run_lock_epoch,
      actorId,
      "prp_dimportcase",
    );
    const expectedSequence: DecisionDispatchView[] = [
      { status: 201, actor_id: actorId, reason: "perceived_event", source_event_id: first.source_event_id },
      { status: 201, actor_id: actorId, reason: "perceived_event", source_event_id: second.source_event_id },
      { status: 204, actor_id: actorId, reason: null, source_event_id: null },
    ];
    expect(liveSequence).toEqual(expectedSequence);
    expect(loadedSequence).toEqual(expectedSequence);
    expect(importedSequence).toEqual(expectedSequence);
  });

  it("preserves scenario E post-commit flicker queue across live, load, and portable import", async () => {
    const source = await startServer();
    const actorId = "chr_xiaoqing";
    const run = await createRun(source.client, "wld_resume_order_committed_lease");
    const first = enqueuePowerFlicker(source.app, run.runId, actorId);
    const opened = await source.client.post<DecisionContext>(
      "/v1/runs/" + run.runId + "/decisions",
      { schema_version: "cog.v1", actor_id: actorId, kind: "character_action" },
      run.epoch,
    );
    expect(opened.response.status).toBe(201);
    const second = enqueuePowerFlicker(source.app, run.runId, actorId);
    const prefixBoundary = storedState(source.app, run.runId);
    const prefixSave = await source.client.post<{ save_id: string }>(
      "/v1/runs/" + run.runId + "/saves",
      { label: "scenario E replay prefix" },
      run.epoch,
    );
    const prefix = await source.client.json<SaveSnapshot>(
      "/v1/saves/" + prefixSave.body.save_id + "/export",
    );

    const firstProposal = proposal(opened.body, "prp_ecommitcase01");
    const firstCommit = await submit(
      source.client,
      run.runId,
      run.epoch,
      opened.body,
      firstProposal,
    );
    expect(firstCommit.response.status, JSON.stringify(firstCommit.body)).toBe(200);
    const resolved = source.app.gameDatabase.getDecision(run.runId, opened.body.decision_id);
    if (resolved?.outcome !== "model" || resolved.outcomeJson === null) {
      throw new Error("Missing committed flicker decision record.");
    }
    const record = resolved.outcomeJson as DramaticDecisionRecord;
    const expectedQueue: OrderedPendingView[] = [{
      actor_id: second.actor_id,
      reason: second.reason,
      source_event_id: second.source_event_id,
      not_before_tick: second.not_before_tick,
    }];
    expect(fullOrderedPending(source.app, run.runId)).toEqual(expectedQueue);

    const saved = await source.client.post<{ save_id: string }>(
      "/v1/runs/" + run.runId + "/saves",
      { label: "scenario E committed first flicker" },
      run.epoch,
    );
    const bare = await source.client.json<SaveSnapshot>(
      "/v1/saves/" + saved.body.save_id + "/export",
    );
    const evidence = resumedFlickerEvidence(
      source.app,
      run.runId,
      prefix.body,
      prefixBoundary,
      first,
      opened.body,
      { proposal: firstProposal, record },
    );
    installSaveWriterEvidence(source.app, saved.body.save_id, evidence);
    const portable = await source.client.json<ResumedLegacyEnvelope>(
      "/v1/saves/" + saved.body.save_id + "/export?format=portable",
    );
    expect(portable.response.status).toBe(200);

    const liveSequence = await drainActorDecisions(
      source,
      run.runId,
      run.epoch,
      actorId,
      "prp_elivecase",
    );
    const loaded = await source.client.post(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      run.epoch,
    );
    expect(loaded.response.status).toBe(200);
    expect(fullOrderedPending(source.app, run.runId)).toEqual(expectedQueue);
    const loadedSequence = await drainActorDecisions(
      source,
      run.runId,
      run.epoch,
      actorId,
      "prp_eloadcase",
    );

    const target = await startServer();
    const imported = await target.client.post<{ run_id: string }>(
      "/v1/saves/import",
      portable.body,
    );
    expect(imported.response.status, JSON.stringify(imported.body)).toBe(201);
    const targetClaim = await target.client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + imported.body.run_id + "/claim",
      {},
    );
    expect(fullOrderedPending(target.app, imported.body.run_id)).toEqual(expectedQueue);
    const importedSequence = await drainActorDecisions(
      target,
      imported.body.run_id,
      targetClaim.body.run_lock_epoch,
      actorId,
      "prp_eimportcase",
    );
    const expectedSequence: DecisionDispatchView[] = [
      { status: 201, actor_id: actorId, reason: "perceived_event", source_event_id: second.source_event_id },
      { status: 204, actor_id: actorId, reason: null, source_event_id: null },
    ];
    expect(liveSequence).toEqual(expectedSequence);
    expect(loadedSequence).toEqual(expectedSequence);
    expect(importedSequence).toEqual(expectedSequence);
    expect(bare.body.versions.contract_revision).toBeUndefined();
  });

  it("cross-review finding 1: production negotiates paid dispatch only for the requesting upgraded tab", async () => {
    const { app, client } = await startServer({ leaseSeconds: 3_600 });
    const legacy = await createRun(client, "wld_cross_review_legacy_tab");
    queueDramatic(app, legacy.runId, "chr_xiaoqing");
    const unnegotiated = await client.post<DecisionContext>(
      "/v1/runs/" + legacy.runId + "/decisions",
      {
        schema_version: "cog.v1",
        actor_id: "chr_xiaoqing",
        kind: "character_action",
      },
      legacy.epoch,
    );
    expect(unnegotiated.response.status).toBe(201);
    expect(unnegotiated.response.headers.get("x-cog-paid-dispatch")).toBeNull();
    expect(unnegotiated.response.headers.get("x-cog-cause-id")).toBeNull();
    expect(unnegotiated.body.semantic_attempt_limit).toBeUndefined();

    const upgraded = await createRun(client, "wld_cross_review_upgraded_tab");
    const negotiated = await paidDecision(
      client,
      upgraded.runId,
      upgraded.epoch,
      "chr_xiaoqing",
    );
    expect(negotiated.context.semantic_attempt_limit).toBe(3);
    const oldTab = await client.post<unknown>(
      "/v1/runs/" + upgraded.runId + "/decisions",
      {
        schema_version: "cog.v1",
        actor_id: "chr_xiaoqing",
        kind: "character_action",
      },
      upgraded.epoch,
    );
    expect(oldTab.response.status).toBe(204);
    expect(oldTab.response.headers.get("x-cog-paid-dispatch")).toBeNull();
  });

  it("cross-review finding 2: rejects a client digest that is not the frozen provider body", async () => {
    const { app, client } = await startServer({
      semanticAttemptLimit: 3,
      leaseSeconds: 3_600,
    });
    const { runId, epoch } = await createRun(client, "wld_cross_review_frozen_body");
    const { context, causeId } = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const valid = await negotiatedPermitBody(context, causeId);
    const dispatch = valid["dispatch"] as Record<string, unknown>;
    const tampered = {
      ...valid,
      dispatch: {
        ...dispatch,
        body_digest: "sha256:" + "f".repeat(64),
      },
    };
    const denied = await client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-cross-digest-bad",
      tampered,
      epoch,
    );
    expectError(denied, "IDEMPOTENCY_CONFLICT", 409);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(0);

    const permitted = await client.put<BudgetPermitResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-cross-digest-good",
      valid,
      epoch,
    );
    expect(permitted.response.status).toBe(200);
    expect(permitted.body.dispatch_authorized).toBe(true);
    expect(permitted.body.authorization.dispatch?.body_digest).toBe(dispatch["body_digest"]);
  });

  it("fix5 finding 5: negotiated permits name pending reconciliation after replays", async () => {
    const { app, client } = await startServer({
      semanticAttemptLimit: 3,
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_fix5_pending_negotiated");
    const { context, causeId } = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const initialBody = await negotiatedPermitBody(context, causeId);
    const initialDispatch = initialBody["dispatch"] as Record<string, unknown>;
    const initialId = "req-fix5-pending-negotiated-initial";
    const initialPath = "/v1/runs/" + runId + "/budget/requests/" + initialId;
    expect((await client.put(initialPath, initialBody, epoch)).response.status).toBe(200);
    expect((await client.put(initialPath + "/settlement", {
      schema_version: "cog.v1",
      status: "usage_unknown",
      receipt: {
        body_digest: initialDispatch["body_digest"],
        provider_response_id: "msg_fix5_pending_invalid_output",
        outcome: "invalid_output",
      },
    })).response.status).toBe(200);
    expect((await client.post(
      "/v1/runs/" + runId + "/usage",
      {
        schema_version: "cog.v1",
        calls: 1,
        input_tokens: 0,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_write_input_tokens: 0,
      },
      epoch,
    )).response.status).toBe(204);
    expect(app.gameDatabase.budgetStatus(runId).legacyOverlapUnresolved).toBe(true);

    const replay = await client.put<BudgetPermitResponse>(initialPath, initialBody, epoch);
    expect(replay.response.status).toBe(200);
    expect(replay.body.dispatch_authorized).toBe(false);

    const repairRequest = buildAnthropicRequest(context, {
      kind: "format",
      details: ["上次輸出未能完整解析，請只回傳符合格式的內容。"],
    });
    const frozenRepair = await freezeAnthropicRequest(repairRequest);
    const refused = await new B72ApiClientPath(
      client,
      runId,
      epoch,
      ANTHROPIC_REPAIR_BOUND_VERSION,
    )
      .acquireBudgetPermit<ErrorResponse>(b72PermitRequest(
        "req-fix5-pending-negotiated-repair",
        context,
        causeId,
        frozenRepair.body_digest,
        frozenRepair.body_byte_length,
        frozenRepair.body_byte_length + 4_096,
        repairRequest.max_tokens,
      ));
    expectError(refused, "RATE_LIMITED", 429);
    expect(refused.body.error.budget_failure).toEqual({
      reason: "pending",
      blocked_by: ["calls", "usd", "tokens"],
    });
    expect(refused.body.error.violations).toContainEqual(expect.objectContaining({
      path: "/budget/status",
      detail: "pending_reconciliation",
    }));
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(1);
  });

  it("repair cap: reserves C for format repair and rejects a declaration one byte over", async () => {
    const { app, client } = await startServer({
      semanticAttemptLimit: 3,
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_fix2_semantic_repair_bound");
    const { context, causeId } = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const initialBody = await negotiatedPermitBody(context, causeId);
    const initialDispatch = initialBody["dispatch"] as Record<string, unknown>;
    const initialPath = "/v1/runs/" + runId + "/budget/requests/req-fix2-repair-initial";
    expect((await client.put(initialPath, initialBody, epoch)).response.status).toBe(200);
    expect((await client.put(
      initialPath + "/settlement",
      {
        schema_version: "cog.v1",
        status: "usage_unknown",
        receipt: {
          body_digest: initialDispatch["body_digest"],
          provider_response_id: "msg_fix2_invalid_output",
          outcome: "invalid_output",
        },
      },
    )).response.status).toBe(200);

    const repairRequest = buildAnthropicRequest(context, {
      kind: "format",
      details: ["上次輸出未能完整解析，請只回傳符合格式的內容。"],
    });
    const frozenRepair = await freezeAnthropicRequest(repairRequest);
    const repairBound = await repairPermitBound(context);
    expect(repairBound.inputTokensUpperBound).toBeGreaterThan(4_096);
    expect(repairBound.inputTokensUpperBound).toBeLessThan(200_000);
    const realClientPath = new B72ApiClientPath(
      client,
      runId,
      epoch,
      ANTHROPIC_REPAIR_BOUND_VERSION,
    );
    const repaired = await realClientPath.acquireBudgetPermit(b72PermitRequest(
      "req-fix2-repair-second",
      context,
      causeId,
      frozenRepair.body_digest,
      frozenRepair.body_byte_length,
      repairBound.inputTokensUpperBound,
      repairRequest.max_tokens,
    ));
    expect(repaired.response.status).toBe(200);
    expect(repaired.body.dispatch_authorized).toBe(true);
    expect(repaired.body.authorization.input_tokens_upper_bound)
      .toBe(repairBound.inputTokensUpperBound);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(2);

    const lower = await createRun(client, "wld_fix3_semantic_repair_lower_bound");
    const lowerDecision = await paidDecision(client, lower.runId, lower.epoch, "chr_xiaoqing");
    const lowerInitial = await negotiatedPermitBody(lowerDecision.context, lowerDecision.causeId);
    const lowerDispatch = lowerInitial["dispatch"] as Record<string, unknown>;
    const lowerPath = "/v1/runs/" + lower.runId +
      "/budget/requests/req-fix3-repair-lower-initial";
    expect((await client.put(lowerPath, lowerInitial, lower.epoch)).response.status).toBe(200);
    expect((await client.put(lowerPath + "/settlement", {
      schema_version: "cog.v1",
      status: "usage_unknown",
      receipt: {
        body_digest: lowerDispatch["body_digest"],
        provider_response_id: "msg_fix3_invalid_output",
        outcome: "invalid_output",
      },
    })).response.status).toBe(200);
    const lowerRepairRequest = buildAnthropicRequest(lowerDecision.context, {
      kind: "format",
      details: ["上次輸出未能完整解析，請只回傳符合格式的內容。"],
    });
    const lowerFrozen = await freezeAnthropicRequest(lowerRepairRequest);
    const lowerRepairBound = await repairPermitBound(lowerDecision.context);
    const lowerRealClientPath = new B72ApiClientPath(
      client,
      lower.runId,
      lower.epoch,
      ANTHROPIC_REPAIR_BOUND_VERSION,
    );
    const refusedLower = await lowerRealClientPath.acquireBudgetPermit<ErrorResponse>(
      b72PermitRequest(
        "req-fix3-repair-lower-second",
        lowerDecision.context,
        lowerDecision.causeId,
        lowerFrozen.body_digest,
        lowerFrozen.body_byte_length,
        lowerRepairBound.inputTokensUpperBound + 1,
        lowerRepairRequest.max_tokens,
      ),
    );
    // A declared repair bound above the shared base + C + framing ceiling fails
    // before a second permit or ledger row can be created.
    expectError(refusedLower, "SCHEMA_INVALID", 422);
    expect(app.gameDatabase.budgetRequests(lower.runId)).toHaveLength(1);
  });

  it("repair cap: admits format repair after a semantic attempt exhausts its truncation retry", async () => {
    const { app, client } = await startServer({
      semanticAttemptLimit: 3,
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_repair_cap_double_truncation");
    const { context, causeId } = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const initialId = "req-repair-cap-double-initial";
    const initialPath = "/v1/runs/" + runId + "/budget/requests/" + initialId;
    const initial = await negotiatedPermitBody(context, causeId);
    const initialDispatch = initial["dispatch"] as Record<string, unknown>;
    expect((await client.put(initialPath, initial, epoch)).response.status).toBe(200);
    expect((await client.put(initialPath + "/settlement", {
      schema_version: "cog.v1",
      status: "usage_unknown",
      receipt: {
        body_digest: initialDispatch["body_digest"],
        provider_response_id: "msg_repair_cap_double_initial",
        outcome: "max_tokens",
      },
    })).response.status).toBe(200);

    const truncationId = "req-repair-cap-double-truncation";
    const truncationPath = "/v1/runs/" + runId + "/budget/requests/" + truncationId;
    const truncation = await negotiatedTruncationPermitBody(context, causeId, initialId);
    const truncationDispatch = truncation["dispatch"] as Record<string, unknown>;
    expect((await client.put(truncationPath, truncation, epoch)).response.status).toBe(200);
    expect((await client.put(truncationPath + "/settlement", {
      schema_version: "cog.v1",
      status: "usage_unknown",
      receipt: {
        body_digest: truncationDispatch["body_digest"],
        provider_response_id: "msg_repair_cap_double_terminal",
        outcome: "max_tokens",
      },
    })).response.status).toBe(200);

    const repairRequest = buildAnthropicRequest(context, {
      kind: "format",
      details: ["上次輸出未能完整解析，請只回傳符合格式的內容。"],
    });
    const frozenRepair = await freezeAnthropicRequest(repairRequest);
    const repairBound = await repairPermitBound(context);
    const repaired = await new B72ApiClientPath(
      client,
      runId,
      epoch,
      ANTHROPIC_REPAIR_BOUND_VERSION,
    ).acquireBudgetPermit(b72PermitRequest(
      "req-repair-cap-double-format",
      context,
      causeId,
      frozenRepair.body_digest,
      frozenRepair.body_byte_length,
      repairBound.inputTokensUpperBound,
      repairRequest.max_tokens,
    ));
    expect(repaired.response.status).toBe(200);
    expect(repaired.body.dispatch_authorized).toBe(true);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(3);
  });

  it("repair cap matrix: real scheduler, adapter, ApiClient, and server enforce literal byte boundaries", async () => {
    type MatrixPath = "parse" | "double_truncation" | "stale" | "rules";
    interface MatrixRepair {
      readonly kind: "format" | "rules" | "stale";
      readonly details: readonly string[];
    }
    interface MatrixProvider {
      readonly id: string;
      readonly rateLimits?: {
        readonly maxConcurrent: number;
        readonly maxCallsPerMinute: number;
        readonly minIntervalMs: number;
        readonly burst?: number;
      };
      request(context: DecisionContext, repair?: MatrixRepair, options?: object): Promise<unknown>;
    }
    interface MatrixApiClient {
      runId: string | null;
      lockEpoch: number | null;
      enablePaidDispatch(): void;
    }
    interface MatrixScheduler {
      readonly stopState: { readonly reason: string; readonly message: string } | null;
      enqueuePending(pending: readonly PendingDecision[]): void;
      start(): void;
      flush(): Promise<void>;
      stop(): void;
    }
    const apiSpecifier: string = "../../web/src/api.ts";
    const schedulerSpecifier: string = "../../web/src/scheduler.ts";
    const storeSpecifier: string = "../../web/src/paid-dispatch-store.ts";
    const providerSpecifier: string = "@cog/provider-anthropic";
    const [{ ApiClient }, { SimulationScheduler }, { PaidDispatchStore }, providerModule] =
      await Promise.all([
        import(apiSpecifier) as Promise<{ ApiClient: new () => MatrixApiClient }>,
        import(schedulerSpecifier) as Promise<{
          SimulationScheduler: new (
            backend: object,
            provider: MatrixProvider,
            callbacks: object,
            options: object,
          ) => MatrixScheduler;
        }>,
        import(storeSpecifier) as Promise<{
          PaidDispatchStore: new (storage: Storage, options: object) => object;
        }>,
        import(providerSpecifier) as Promise<{
          AnthropicProvider: new (options: object) => MatrixProvider;
        }>,
      ]);

    const paths: readonly MatrixPath[] = ["parse", "double_truncation", "stale", "rules"];
    for (const targetIncrement of [1_023, 1_024, 1_025]) {
      for (const path of paths) {
        let serverNow = Date.parse("2026-12-07T04:00:00.000Z");
        const clock: ServerClock = { now: () => new Date(serverNow) };
        const fixture = await startServer({
          clock,
          semanticAttemptLimit: 3,
          leaseSeconds: path === "stale" ? 1 : 3_600,
          budgetLimits: { maxCalls: 20, maxUsd: 2, maxTokens: 20_000_000 },
        });
        const created = await createRun(
          fixture.client,
          `wld_repair_matrix_${path}_${targetIncrement}`,
        );
        const pending = queueDramatic(fixture.app, created.runId, "chr_xiaoqing");
        const session = fixture.client.sessionCookie();
        if (session === undefined) throw new Error("Missing matrix owner session.");

        const permits = new Map<string, {
          readonly request: Record<string, unknown>;
          readonly response: Record<string, unknown>;
        }>();
        const settlements = new Map<string, {
          readonly request: Record<string, unknown>;
          readonly response: Record<string, unknown>;
          readonly status: number;
        }>();
        const permitPuts: Array<{
          readonly request: Record<string, unknown>;
          readonly response: Record<string, unknown>;
          readonly status: number;
        }> = [];
        let permitPutCount = 0;
        const providerPosts: Array<{
          readonly repair: boolean;
          readonly body: Record<string, unknown>;
        }> = [];
        let activeRepair = false;
        let responseIndex = 0;
        let repairBaseByteLength: number | undefined;
        const repairBaseByteLengths: number[] = [];
        const repairKinds: string[] = [];
        const repairMarkers: string[] = [];
        let rulesRepairDetailCount = 0;
        const valid = JSON.stringify(waitOutput(1));
        const invalidRules = JSON.stringify({
          ...waitOutput(1),
          item_mode: "give",
          utterance: "不該出現在等待動作裡",
          tone: "neutral",
        });
        const providerResponses = path === "parse"
          ? [
              { stopReason: "end_turn", text: "{" },
              { stopReason: "end_turn", text: "{" },
              { stopReason: "end_turn", text: valid },
            ]
          : path === "double_truncation"
            ? [
                { stopReason: "max_tokens", text: "{" },
                { stopReason: "max_tokens", text: "{" },
                { stopReason: "end_turn", text: "{" },
                { stopReason: "end_turn", text: valid },
              ]
            : path === "rules"
              ? [
                  { stopReason: "end_turn", text: invalidRules },
                  { stopReason: "end_turn", text: invalidRules },
                  { stopReason: "end_turn", text: valid },
                ]
              : [
                  { stopReason: "end_turn", text: valid },
                  { stopReason: "end_turn", text: valid },
                  { stopReason: "end_turn", text: valid },
                ];
        const createMessage = vi.fn(async (body: Record<string, unknown>) => {
          const index = responseIndex++;
          const queued = providerResponses[index];
          if (queued === undefined) throw new Error(`No matrix response for ${path} ${targetIncrement}.`);
          providerPosts.push({ repair: activeRepair, body: structuredClone(body) });
          if (path === "stale" && index <= 1) serverNow += 1_001;
          return {
            id: `msg_matrix_${path}_${targetIncrement}_${index}`,
            stop_reason: queued.stopReason,
            content: [{ type: "text", text: queued.text }],
            usage: {
              input_tokens: 10,
              output_tokens: 5,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
            },
          };
        });
        const actualProvider = new providerModule.AnthropicProvider({
          client: { messages: { create: createMessage } },
          timeoutMs: 1_000,
        });
        const provider: MatrixProvider = {
          id: actualProvider.id,
          ...(actualProvider.rateLimits === undefined
            ? {}
            : { rateLimits: actualProvider.rateLimits }),
          request: async (context, repair, options) => {
            let padded = repair;
            if (repair !== undefined) {
              repairKinds.push(repair.kind);
              const marker = `[matrix-current-repair-${repairKinds.length}]`;
              repairMarkers.push(marker);
              if (repair.kind === "rules") rulesRepairDetailCount = repair.details.length;
              const base = await freezeAnthropicRequest(buildAnthropicRequest(context));
              const current = await freezeAnthropicRequest(buildAnthropicRequest(context, repair));
              const currentIncrement = current.body_byte_length - base.body_byte_length;
              const padding = targetIncrement - currentIncrement;
              if (padding < marker.length) {
                throw new Error("Matrix repair text already exceeds its marked target.");
              }
              const firstDetail = repair.details[0] ?? "";
              padded = {
                ...repair,
                details: [
                  firstDetail + marker + "x".repeat(padding - marker.length),
                  ...repair.details.slice(1),
                ],
              };
              const frozenPadded = await freezeAnthropicRequest(buildAnthropicRequest(context, padded));
              expect(frozenPadded.body_byte_length - base.body_byte_length).toBe(targetIncrement);
              repairBaseByteLength = base.body_byte_length;
              repairBaseByteLengths.push(base.body_byte_length);
            }
            activeRepair = repair !== undefined;
            try {
              return await actualProvider.request(context, padded, options);
            } finally {
              activeRepair = false;
            }
          },
        };

        const originalFetch = globalThis.fetch;
        const matrixFetch: typeof fetch = async (input, init) => {
          if (typeof input !== "string" && !(input instanceof URL)) {
            throw new Error("Matrix ApiClient unexpectedly used a Request object.");
          }
          const url = new URL(String(input), "http://cog.test");
          const headers = new Headers(init?.headers);
          headers.set("cookie", session);
          const method = (init?.method ?? "GET") as "GET" | "POST" | "PUT";
          const payload = typeof init?.body === "string" ? init.body : undefined;
          const injected = await fixture.app.inject({
            method,
            url: url.pathname + url.search,
            headers: Object.fromEntries(headers.entries()),
            ...(payload === undefined ? {} : { payload }),
          });
          const permitMatch = method === "PUT"
            ? /^\/v1\/runs\/[^/]+\/budget\/requests\/([^/]+)$/u.exec(url.pathname)
            : null;
          if (permitMatch !== null) permitPutCount += 1;
          if (permitMatch?.[1] !== undefined && payload !== undefined) {
            const attempt = {
              request: JSON.parse(payload) as Record<string, unknown>,
              response: JSON.parse(injected.body) as Record<string, unknown>,
              status: injected.statusCode,
            };
            permitPuts.push(attempt);
            if (injected.statusCode === 200) {
              permits.set(decodeURIComponent(permitMatch[1]), attempt);
            }
          }
          const settlementMatch = method === "PUT"
            ? /^\/v1\/runs\/[^/]+\/budget\/requests\/([^/]+)\/settlement$/u.exec(url.pathname)
            : null;
          if (settlementMatch?.[1] !== undefined && payload !== undefined) {
            settlements.set(
              decodeURIComponent(settlementMatch[1]),
              {
                request: JSON.parse(payload) as Record<string, unknown>,
                response: JSON.parse(injected.body) as Record<string, unknown>,
                status: injected.statusCode,
              },
            );
          }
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
        globalThis.fetch = matrixFetch;

        let requestCounter = 0;
        let schedulerNow = 0;
        const api = new ApiClient();
        api.runId = created.runId;
        api.lockEpoch = created.epoch;
        api.enablePaidDispatch();
        const store = new PaidDispatchStore(new MemoryStorage(), {
          storageKey: `matrix.${path}.${targetIncrement}`,
          createRequestId: () =>
            `req_matrix_${path}_${targetIncrement}_${String(++requestCounter).padStart(2, "0")}`,
        });
        const scheduler = new SimulationScheduler(api, provider, {}, {
          intervalMs: 60_000,
          paidDispatchStore: store,
          delay: async (milliseconds: number) => { schedulerNow += milliseconds; },
          now: () => schedulerNow,
        });
        try {
          scheduler.enqueuePending([pending]);
          scheduler.start();
          await scheduler.flush();
        } finally {
          scheduler.stop();
          globalThis.fetch = originalFetch;
        }

        const repairPosts = providerPosts.filter((entry) => entry.repair);
        const repairPermits = [...permits.entries()].filter(([, entry]) => {
          const dispatch = entry.request["dispatch"] as Record<string, unknown> | undefined;
          return (dispatch?.["semantic_attempt"] as number | undefined) !== undefined &&
            (dispatch?.["semantic_attempt"] as number) > 1;
        });
        const repairPermitPuts = permitPuts.filter((entry) => {
          const dispatch = entry.request["dispatch"] as Record<string, unknown> | undefined;
          return (dispatch?.["semantic_attempt"] as number | undefined) !== undefined &&
            (dispatch?.["semantic_attempt"] as number) > 1;
        });
        const expectedInitialPosts = path === "double_truncation" ? 2 : 1;
        const expectedRepairKind =
          path === "stale" ? "stale" : path === "rules" ? "rules" : "format";
        expect(repairKinds).toEqual(targetIncrement <= 1_024
          ? [expectedRepairKind, expectedRepairKind]
          : [expectedRepairKind]);
        if (path === "rules") expect(rulesRepairDetailCount).toBeGreaterThanOrEqual(3);
        if (targetIncrement <= 1_024) {
          expect(repairPosts).toHaveLength(2);
          expect(providerPosts).toHaveLength(expectedInitialPosts + 2);
          expect(permitPutCount).toBe(expectedInitialPosts + 2);
          expect(repairPermits).toHaveLength(2);
          expect(repairPermitPuts).toHaveLength(2);
          expect(repairPermitPuts.every((attempt) => attempt.status === 200)).toBe(true);
          expect(repairBaseByteLength).toBeDefined();
          expect(repairBaseByteLengths).toHaveLength(2);
          expect(repairMarkers).toHaveLength(2);
          for (const [index, repairPost] of repairPosts.entries()) {
            const currentMarker = repairMarkers[index] as string;
            const otherMarker = repairMarkers[index === 0 ? 1 : 0] as string;
            const sentBody = JSON.stringify(repairPost.body);
            expect(sentBody).toContain(currentMarker);
            expect(sentBody).not.toContain(otherMarker);
            const messages = repairPost.body["messages"] as readonly Record<string, unknown>[];
            expect(messages).toHaveLength(2);
            expect(messages.filter((message) =>
              typeof message["content"] === "string" &&
              message["content"].includes("The previous proposal was rejected."))).toHaveLength(1);
          }
          for (const [index, [repairRequestId, repairPermit]] of repairPermits.entries()) {
            const authorization =
              repairPermit.response["authorization"] as Record<string, unknown>;
            expect(authorization["input_tokens_upper_bound"]).toBe(
              (repairBaseByteLengths[index] as number) + 1_024 + 4_096,
            );
            const dispatch = repairPermit.request["dispatch"] as Record<string, unknown>;
            const settlement = settlements.get(repairRequestId);
            expect(settlement).toBeDefined();
            expect(settlement?.status).toBe(200);
            expect(settlement?.response["status"]).toBe("settled");
            const receipt =
              settlement?.request["receipt"] as Record<string, unknown> | undefined;
            expect(receipt?.["body_digest"]).toBe(dispatch["body_digest"]);
            const sent = await freezeAnthropicRequest(repairPosts[index]?.body ?? {});
            expect(receipt?.["body_digest"]).toBe(sent.body_digest);
            const accepted = fixture.app.gameDatabase.getBudgetRequest(
              created.runId,
              repairRequestId,
            );
            expect(accepted).toBeDefined();
            expect(accepted?.settlementRequestJson).not.toBeNull();
            const acceptedSettlement = JSON.parse(
              accepted?.settlementRequestJson ?? "{}",
            ) as Record<string, unknown>;
            const acceptedReceipt = acceptedSettlement["receipt"] as
              Record<string, unknown> | undefined;
            expect(acceptedReceipt?.["body_digest"]).toBe(sent.body_digest);
          }
          // Mutation-checked: rejecting every third semantic attempt and returning
          // 409 for every repair settlement each make this matrix fail.
          // Mutation-checked: persisting an all-zero digest for every repair also
          // makes the accepted-ledger comparison above fail.
          expect(scheduler.stopState).toBeNull();
          expect(storedState(fixture.app, created.runId).events.some((event) =>
            event.proposal_id !== null)).toBe(true);
        } else {
          expect(repairPosts).toHaveLength(0);
          expect(providerPosts).toHaveLength(expectedInitialPosts);
          // Mutation-checked: an extra permit PUT with {} in every 1,025-byte
          // case is counted by URL and method before its body and fails here.
          expect(permitPutCount).toBe(expectedInitialPosts);
          expect(repairPermits).toHaveLength(0);
          expect(repairPermitPuts).toHaveLength(0);
          expect(scheduler.stopState).toMatchObject({
            reason: "paid_dispatch",
            message: "修復內容超過上限，已停止送出。",
          });
        }
      }
    }
  });

  it("repair cap version: rejects an unmodified b72f972 tab before debit", async () => {
    const { app, client } = await startServer({
      semanticAttemptLimit: 3,
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_repair_cap_old_tab");
    const pending = queueDramatic(app, runId, "chr_xiaoqing");
    const { context, causeId } = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const initial = await negotiatedPermitBody(context, causeId);
    const initialDispatch = initial["dispatch"] as Record<string, unknown>;
    const initialPath = "/v1/runs/" + runId + "/budget/requests/req-repair-cap-old-parent";
    app.gameDatabase.raw.prepare(
      "UPDATE run_budgets SET legacy_overlap_unresolved = 1 WHERE run_id = ?",
    ).run(runId);

    const oldApiSpecifier: string = "./fixtures/b72f972/api.ts";
    const schedulerSpecifier: string = "../../web/src/scheduler.ts";
    const storeSpecifier: string = "../../web/src/paid-dispatch-store.ts";
    const providerSpecifier: string = "@cog/provider-anthropic";
    interface OldApiClient {
      runId: string | null;
      lockEpoch: number | null;
      enablePaidDispatch(): void;
    }
    interface OldTabScheduler {
      readonly stopState: { readonly reason: string; readonly message: string } | null;
      enqueuePending(pendingDecisions: readonly PendingDecision[]): void;
      start(): void;
      flush(): Promise<void>;
      stop(): void;
    }
    const [{ ApiClient: OldApiClient }, { SimulationScheduler }, { PaidDispatchStore }, oldProviderModule] =
      await Promise.all([
        import(oldApiSpecifier) as Promise<{ ApiClient: new () => OldApiClient }>,
        import(schedulerSpecifier) as Promise<{
          SimulationScheduler: new (
            backend: object,
            provider: object,
            callbacks: object,
            options: object,
          ) => OldTabScheduler;
        }>,
        import(storeSpecifier) as Promise<{
          PaidDispatchStore: new (storage: Storage, options: object) => object;
        }>,
        import(providerSpecifier) as Promise<{
          AnthropicProvider: new (options: object) => object;
        }>,
      ]);
    const providerPost = vi.fn(async () => ({
      id: "msg_old_tab_must_not_post",
      stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify(waitOutput(1)) }],
      usage: {
        input_tokens: 10,
        output_tokens: 5,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
    }));
    const oldProvider = new oldProviderModule.AnthropicProvider({
      client: { messages: { create: providerPost } },
      timeoutMs: 1_000,
    });
    const session = client.sessionCookie();
    if (session === undefined) throw new Error("Missing old-tab owner session.");
    const originalFetch = globalThis.fetch;
    const oldTabPermitAttempts: JsonResponse<ErrorResponse>[] = [];
    const oldTabFetch: typeof fetch = async (input, init) => {
      if (typeof input !== "string" && !(input instanceof URL)) {
        throw new Error("Old ApiClient unexpectedly used a Request object.");
      }
      const url = new URL(String(input), "http://cog.test");
      const headers = new Headers(init?.headers);
      headers.set("cookie", session);
      const method = (init?.method ?? "GET") as "GET" | "POST" | "PUT";
      const payload = typeof init?.body === "string" ? init.body : undefined;
      const injected = await app.inject({
        method,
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
      const response = new Response(injected.body === "" ? null : injected.body, {
        status: injected.statusCode,
        headers: responseHeaders,
      });
      if (method === "PUT" &&
          /^\/v1\/runs\/[^/]+\/budget\/requests\/[^/]+$/u.test(url.pathname)) {
        oldTabPermitAttempts.push({
          response: response.clone(),
          body: JSON.parse(injected.body) as ErrorResponse,
        });
      }
      return response;
    };
    globalThis.fetch = oldTabFetch;
    const oldApi = new OldApiClient();
    oldApi.runId = runId;
    oldApi.lockEpoch = epoch;
    oldApi.enablePaidDispatch();
    let oldRequestId = 0;
    let oldSchedulerNow = 0;
    const oldStore = new PaidDispatchStore(new MemoryStorage(), {
      storageKey: "old-tab-b72f972",
      createRequestId: () => `req_old_tab_real_${++oldRequestId}`,
    });
    const oldScheduler = new SimulationScheduler(oldApi, oldProvider, {}, {
      intervalMs: 60_000,
      paidDispatchStore: oldStore,
      delay: async (milliseconds: number) => { oldSchedulerNow += milliseconds; },
      now: () => oldSchedulerNow,
    });
    try {
      oldScheduler.enqueuePending([pending]);
      oldScheduler.start();
      await oldScheduler.flush();
    } finally {
      oldScheduler.stop();
      globalThis.fetch = originalFetch;
    }
    expect(oldScheduler.stopState).toMatchObject({ reason: "paid_dispatch" });
    expect(oldScheduler.stopState?.message).toBe("無法取得可驗證的付費送件許可，未向供應商送出請求。");
    expect(oldTabPermitAttempts).toHaveLength(1);
    const oldInitial = oldTabPermitAttempts[0] as JsonResponse<ErrorResponse>;
    expectError(oldInitial, "VERSION_UNSUPPORTED", 400);
    expect(oldInitial.body.error.violations).toContainEqual(expect.objectContaining({
      path: "/headers/x-cog-paid-dispatch",
      detail: "repair_bound_version_mismatch_reload_required",
    }));
    expect(providerPost).not.toHaveBeenCalled();
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(0);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(0);
    app.gameDatabase.raw.prepare(
      "UPDATE run_budgets SET legacy_overlap_unresolved = 0 WHERE run_id = ?",
    ).run(runId);
    expect((await client.put(initialPath, initial, epoch)).response.status).toBe(200);
    expect((await client.put(initialPath + "/settlement", {
      schema_version: "cog.v1",
      status: "usage_unknown",
      receipt: {
        body_digest: initialDispatch["body_digest"],
        provider_response_id: "msg_repair_cap_old_invalid",
        outcome: "invalid_output",
      },
    })).response.status).toBe(200);

    const repairRequest = buildAnthropicRequest(context, {
      kind: "format",
      details: ["上次輸出未能完整解析，請只回傳符合格式的內容。"],
    });
    const frozen = await freezeAnthropicRequest(repairRequest);
    const oldTab = await new B72ApiClientPath(client, runId, epoch)
      .acquireBudgetPermit<ErrorResponse>(b72PermitRequest(
        "req-repair-cap-old-repair",
        context,
        causeId,
        frozen.body_digest,
        frozen.body_byte_length,
        frozen.body_byte_length + 4_096,
        repairRequest.max_tokens,
      ));
    expectError(oldTab, "VERSION_UNSUPPORTED", 400);
    expect(oldTab.body.error.violations).toContainEqual(expect.objectContaining({
      path: "/headers/x-cog-paid-dispatch",
      detail: "repair_bound_version_mismatch_reload_required",
    }));
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(1);
  });

  it("repair cap: authorizes format, rules, and stale repairs without rebuilding private text", async () => {
    const { app, client } = await startServer({
      semanticAttemptLimit: 3,
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 20, maxUsd: 2, maxTokens: 20_000_000 },
    });
    const prepareCompleteParent = async (
      worldId: string,
      requestId: string,
      responseId: string,
    ): Promise<{
      readonly runId: string;
      readonly epoch: number;
      readonly context: DecisionContext;
      readonly causeId: string;
    }> => {
      const created = await createRun(client, worldId);
      const opened = await paidDecision(client, created.runId, created.epoch, "chr_xiaoqing");
      const initial = await negotiatedPermitBody(opened.context, opened.causeId);
      const dispatch = initial["dispatch"] as Record<string, unknown>;
      const path = "/v1/runs/" + created.runId + "/budget/requests/" + requestId;
      expect((await client.put(path, initial, created.epoch)).response.status).toBe(200);
      expect((await client.put(path + "/settlement", {
        schema_version: "cog.v1",
        status: "settled",
        input_tokens: 0,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_write_input_tokens: 0,
        receipt: {
          body_digest: dispatch["body_digest"],
          provider_response_id: responseId,
          outcome: "complete",
        },
      })).response.status).toBe(200);
      return { ...created, ...opened };
    };
    const acquireRepair = async (
      prepared: Awaited<ReturnType<typeof prepareCompleteParent>>,
      requestId: string,
      repair: { readonly kind: string; readonly details: readonly string[] },
    ): Promise<JsonResponse<BudgetPermitResponse>> => {
      const providerRequest = buildAnthropicRequest(prepared.context, repair);
      const frozen = await freezeAnthropicRequest(providerRequest);
      const bound = await repairPermitBound(prepared.context);
      return await new B72ApiClientPath(
        client,
        prepared.runId,
        prepared.epoch,
        ANTHROPIC_REPAIR_BOUND_VERSION,
      )
        .acquireBudgetPermit(b72PermitRequest(
          requestId,
          prepared.context,
          prepared.causeId,
          frozen.body_digest,
          frozen.body_byte_length,
          bound.inputTokensUpperBound,
          providerRequest.max_tokens,
        ));
    };

    const missing = await prepareCompleteParent(
      "wld_fix4_missing_fields_repair",
      "req-fix4-missing-parent",
      "msg_fix4_missing_complete",
    );
    const missingPermit = await acquireRepair(missing, "req-fix4-missing-repair", {
      kind: "format",
      details: ["上次輸出缺少必要欄位或欄位型別錯誤。"],
    });
    expect(missingPermit.response.status).toBe(200);
    expect(missingPermit.body.dispatch_authorized).toBe(true);

    const rules = await prepareCompleteParent(
      "wld_fix4_rules_repair",
      "req-fix4-rules-parent",
      "msg_fix4_rules_complete",
    );
    const invalidRules = await submit(
      client,
      rules.runId,
      rules.epoch,
      rules.context,
      proposal(rules.context, "prp_fix4rules0001", waitOutput(0)),
    ) as unknown as JsonResponse<ErrorResponse>;
    expectError(invalidRules, "ILLEGAL_ACTION", 422);
    const ruleDetails = invalidRules.body.error.violations.map((violation) => violation.detail);
    expect(ruleDetails.length).toBeGreaterThan(0);
    expect(app.gameDatabase.semanticRepair(rules.runId, rules.causeId, 2)).toEqual({
      kind: "rules",
      details: ruleDetails,
    });
    expect((await acquireRepair(rules, "req-fix4-rules-repair", {
      kind: "rules",
      details: ruleDetails,
    })).response.status).toBe(200);

    const stale = await prepareCompleteParent(
      "wld_fix4_stale_repair",
      "req-fix4-stale-parent",
      "msg_fix4_stale_complete",
    );
    const invalidContext = await submit(
      client,
      stale.runId,
      stale.epoch,
      stale.context,
      {
        ...proposal(stale.context, "prp_fix4stale0001"),
        context_digest: "sha256:" + "1".repeat(64),
      },
    ) as unknown as JsonResponse<ErrorResponse>;
    expectError(invalidContext, "CONTEXT_DIGEST_MISMATCH", 409);
    const staleDetails = [invalidContext.body.error.message];
    expect(app.gameDatabase.semanticRepair(stale.runId, stale.causeId, 2)).toEqual({
      kind: "stale",
      details: staleDetails,
    });
    expect((await acquireRepair(stale, "req-fix4-stale-repair", {
      kind: "stale",
      details: staleDetails,
    })).response.status).toBe(200);
  });

  it("cross-review finding 3: gives two witnesses of one event distinct durable causes", async () => {
    const { app, client } = await startServer({
      semanticAttemptLimit: 3,
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_cross_review_cause_identity");
    enqueuePowerFlickerForWitnesses(app, runId, ["chr_xiaoqing", "chr_azhe"]);
    const first = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const second = await paidDecision(client, runId, epoch, "chr_azhe");
    expect(first.context.trigger).toEqual(second.context.trigger);
    expect(first.causeId).not.toBe(second.causeId);

    const firstPermit = await client.put<BudgetPermitResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-cross-cause-first",
      await negotiatedPermitBody(first.context, first.causeId),
      epoch,
    );
    const secondPermit = await client.put<BudgetPermitResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-cross-cause-second",
      await negotiatedPermitBody(second.context, second.causeId),
      epoch,
    );
    expect(firstPermit.response.status).toBe(200);
    expect(secondPermit.response.status).toBe(200);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(2);
  });

  it("cross-review finding 4: preserves a claimed lease through a budget stop", async () => {
    const { app, client } = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 5, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_cross_review_claimed_lease");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const permit = await client.put<BudgetPermitResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-cross-claimed-lease",
      {
        schema_version: "cog.v1",
        decision_id: context.decision_id,
        model: "claude-haiku-5-5",
        price_table_version: "anthropic-2026-12-05",
        input_tokens_upper_bound: 1,
        max_output_tokens: 1,
      },
      epoch,
    );
    expect(permit.response.status).toBe(200);
    const stopped = await client.put<BudgetLimitsResponse>(
      "/v1/runs/" + runId + "/budget/limits",
      {
        schema_version: "cog.v1",
        max_calls: 1,
        max_usd: 1,
        max_tokens: 10_000_000,
      },
      epoch,
    );
    expect(stopped.body.thresholds?.hard_stopped).toBe(true);

    const polled = await client.post<DecisionContext>(
      "/v1/runs/" + runId + "/decisions",
      {
        schema_version: "cog.v1",
        actor_id: context.actor_id,
        kind: "character_action",
      },
      epoch,
    );
    expect(polled.response.status).toBe(201);
    expect(polled.body.decision_id).toBe(context.decision_id);
    expect(app.gameDatabase.getOpenDecision(runId, context.actor_id)?.decisionId)
      .toBe(context.decision_id);
    const committed = await submit(
      client,
      runId,
      epoch,
      context,
      proposal(context, "prp_crossclaim001"),
    );
    expect(committed.body.events.length).toBeGreaterThan(0);
  });

  it("cross-review finding 4: budget abandonment without a dispatch requeues without fallback", async () => {
    const { app, client } = await startServer({ leaseSeconds: 3_600 });
    const { runId, epoch } = await createRun(client, "wld_cross_review_empty_abandon");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const before = storedState(app, runId);
    const abandoned = await client.post<unknown>(
      "/v1/runs/" + runId + "/decisions/" + context.decision_id + "/abandon",
      {
        schema_version: "cog.v1",
        reason: "budget",
        attempts_used: 0,
      },
      epoch,
    );
    expect(abandoned.response.status).toBe(204);
    const after = storedState(app, runId);
    expect(after.events).toEqual(before.events);
    expect(after.world.sim_tick).toBe(before.world.sim_tick);
    expect(after.pendingDecisions).toContainEqual(expect.objectContaining({
      actor_id: context.actor_id,
      reason: context.trigger.reason,
      source_event_id: context.trigger.source_event_id,
    }));
    expect(after.events.some((event) => event.source === "fallback")).toBe(false);
  });

  it("cross-review finding 5: field-specific mirror and settlement order sum conservatively", async () => {
    const { app, client } = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 20, maxUsd: 1, maxTokens: 1_000_000 },
    });
    const runScenario = async (
      worldId: string,
      mirrorFirst: boolean,
    ): Promise<{ readonly runId: string; readonly epoch: number }> => {
      const created = await createRun(client, worldId);
      const context = await decision(client, created.runId, created.epoch, "chr_xiaoqing");
      const requestPath = "/v1/runs/" + created.runId +
        "/budget/requests/req-cross-mirror-" + (mirrorFirst ? "first" : "last");
      const permitted = await client.put<BudgetPermitResponse>(
        requestPath,
        {
          schema_version: "cog.v1",
          decision_id: context.decision_id,
          model: "claude-haiku-5-5",
          price_table_version: "anthropic-2026-12-05",
          input_tokens_upper_bound: 1,
          max_output_tokens: 1,
        },
        created.epoch,
      );
      expect(permitted.response.status).toBe(200);
      const mirror = async (): Promise<void> => {
        const response = await client.post(
          "/v1/runs/" + created.runId + "/usage",
          {
            schema_version: "cog.v1",
            calls: 1,
            input_tokens: 0,
            output_tokens: 10,
            cache_read_input_tokens: 0,
            cache_write_input_tokens: 0,
          },
          created.epoch,
        );
        expect(response.response.status).toBe(204);
      };
      const settle = async (): Promise<void> => {
        const response = await client.put<BudgetSettlementResponse>(
          requestPath + "/settlement",
          {
            schema_version: "cog.v1",
            status: "settled",
            input_tokens: 10,
            output_tokens: 0,
            cache_read_input_tokens: 0,
            cache_write_input_tokens: 0,
          },
        );
        expect(response.response.status).toBe(200);
      };
      if (mirrorFirst) {
        await mirror();
        await settle();
      } else {
        await settle();
        await mirror();
      }
      return created;
    };

    const first = await runScenario("wld_cross_mirror_first", true);
    const second = await runScenario("wld_cross_settlement_first", false);
    for (const run of [first, second]) {
      expect(app.gameDatabase.budgetStatus(run.runId).legacyOverlapUnresolved).toBe(true);
      const resumed = await client.post<BudgetLimitsResponse>(
        "/v1/runs/" + run.runId + "/budget/resume",
        {},
        run.epoch,
      );
      expect(resumed.response.status).toBe(200);
      // Confirmation treats the mirror and ledger as distinct sends and sums
      // every field, including calls and independently priced token kinds.
      expect(app.gameDatabase.budgetStatus(run.runId)).toMatchObject({
        usedCalls: 2,
        settledUsdNanos: 6_000,
        settledTokens: 20,
        reservedUsdNanos: 0,
        reservedTokens: 0,
        legacyOverlapUnresolved: false,
      });
      expect(app.gameDatabase.raw.prepare(
        "SELECT baseline_calls, baseline_usd_nanos, baseline_input_tokens, " +
        "baseline_output_tokens FROM run_budgets WHERE run_id = ?",
      ).get(run.runId)).toEqual({
        baseline_calls: 1,
        baseline_usd_nanos: 5_000,
        baseline_input_tokens: 0,
        baseline_output_tokens: 10,
      });
    }
  });

  it("fix5 reconciliation: resume sums both posting orders field by field", async () => {
    const { app, client } = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 20, maxUsd: 1, maxTokens: 1_000_000 },
    });
    const vectors = [
      {
        label: "baseline-increment",
        initial: { calls: 1, input_tokens: 70, output_tokens: 0 },
        mirror: { calls: 2, input_tokens: 100, output_tokens: 0 },
        settlement: { input_tokens: 30, output_tokens: 0 },
        baseline: { calls: 2, usd: 10_000, input: 100, output: 0 },
        totals: { calls: 3, usd: 13_000, tokens: 130 },
      },
      {
        label: "same-field-overlap",
        initial: null,
        mirror: { calls: 1, input_tokens: 15, output_tokens: 0 },
        settlement: { input_tokens: 10, output_tokens: 0 },
        baseline: { calls: 1, usd: 1_500, input: 15, output: 0 },
        totals: { calls: 2, usd: 2_500, tokens: 25 },
      },
    ] as const;

    for (const vector of vectors) {
      const results: Array<{ calls: number; usd: number; tokens: number }> = [];
      for (const mirrorFirst of [true, false]) {
        const suffix = vector.label + (mirrorFirst ? "-mirror-first" : "-settlement-first");
        const created = await createRun(client, "wld_fix4_" + suffix.replaceAll("-", "_"));
        if (vector.initial !== null) {
          expect((await client.post(
            "/v1/runs/" + created.runId + "/usage",
            { schema_version: "cog.v1", ...vector.initial },
            created.epoch,
          )).response.status).toBe(204);
        }
        const context = await decision(client, created.runId, created.epoch, "chr_xiaoqing");
        const requestId = "req-fix4-" + suffix;
        const path = "/v1/runs/" + created.runId + "/budget/requests/" + requestId;
        expect((await client.put(path, {
          schema_version: "cog.v1",
          decision_id: context.decision_id,
          model: "claude-haiku-5-5",
          price_table_version: "anthropic-2026-12-05",
          input_tokens_upper_bound: 1,
          max_output_tokens: 1,
        }, created.epoch)).response.status).toBe(200);
        const mirror = async (): Promise<void> => {
          expect((await client.post(
            "/v1/runs/" + created.runId + "/usage",
            { schema_version: "cog.v1", ...vector.mirror },
            created.epoch,
          )).response.status).toBe(204);
        };
        const settle = async (): Promise<void> => {
          expect((await client.put(path + "/settlement", {
            schema_version: "cog.v1",
            status: "settled",
            ...vector.settlement,
            cache_read_input_tokens: 0,
            cache_write_input_tokens: 0,
          })).response.status).toBe(200);
        };
        if (mirrorFirst) {
          await mirror();
          await settle();
        } else {
          await settle();
          await mirror();
        }
        expect(app.gameDatabase.budgetStatus(created.runId).legacyOverlapUnresolved).toBe(true);
        expect((await client.post<BudgetLimitsResponse>(
          "/v1/runs/" + created.runId + "/budget/resume",
          {},
          created.epoch,
        )).response.status).toBe(200);
        const status = app.gameDatabase.budgetStatus(created.runId);
        expect(status).toMatchObject({
          usedCalls: vector.totals.calls,
          settledUsdNanos: vector.totals.usd,
          settledTokens: vector.totals.tokens,
          legacyOverlapUnresolved: false,
        });
        expect(app.gameDatabase.raw.prepare(
          "SELECT baseline_calls, baseline_usd_nanos, baseline_input_tokens, " +
          "baseline_output_tokens FROM run_budgets WHERE run_id = ?",
        ).get(created.runId)).toEqual({
          baseline_calls: vector.baseline.calls,
          baseline_usd_nanos: vector.baseline.usd,
          baseline_input_tokens: vector.baseline.input,
          baseline_output_tokens: vector.baseline.output,
        });
        results.push({
          calls: status.usedCalls,
          usd: status.settledUsdNanos,
          tokens: status.settledTokens,
        });
      }
      expect(results[1]).toEqual(results[0]);
    }
  });

  it("fix5 finding 2: pending reconciliation preserves proven spend and publishes zero balance", async () => {
    const { app, client } = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 1_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_fix5_pending_proven_spend");
    expect((await client.post(
      "/v1/runs/" + runId + "/usage",
      {
        schema_version: "cog.v1",
        calls: 1,
        input_tokens: 70,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_write_input_tokens: 0,
      },
      epoch,
    )).response.status).toBe(204);
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const path = "/v1/runs/" + runId + "/budget/requests/req-fix5-proven-spend";
    expect((await client.put(path, {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
    }, epoch)).response.status).toBe(200);
    expect((await client.put(path + "/settlement", {
      schema_version: "cog.v1",
      status: "settled",
      input_tokens: 30,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
    })).response.status).toBe(200);
    expect((await client.put(
      "/v1/runs/" + runId + "/budget/limits",
      {
        schema_version: "cog.v1",
        max_calls: 10,
        max_usd: 1,
        max_tokens: 200,
      },
      epoch,
    )).response.status).toBe(200);
    expect((await client.post(
      "/v1/runs/" + runId + "/usage",
      {
        schema_version: "cog.v1",
        calls: 2,
        input_tokens: 71,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_write_input_tokens: 0,
      },
      epoch,
    )).response.status).toBe(204);

    expect(app.gameDatabase.budgetStatus(runId)).toMatchObject({
      usedCalls: 2,
      settledUsdNanos: 10_000,
      settledTokens: 100,
      availableCalls: 0,
      availableUsdNanos: 0,
      availableTokens: 0,
      hardStopped: false,
      awaitingResume: false,
      waitingForSettlement: false,
      legacyOverlapUnresolved: true,
    });
    const report = await client.json<BudgetReport>("/v1/runs/" + runId + "/budget");
    expect(report.response.status).toBe(200);
    expect(report.body.used).toMatchObject({
      calls: 2,
      settled_usd: 0.00001,
      settled_tokens: 100,
    });
    expect(report.body.available).toEqual({ calls: 0, usd: 0, tokens: 0 });
  });

  it("fix5 finding 1: confirmation and an output-only settlement converge in both orders", async () => {
    const { app, client } = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 1_000_000 },
    });
    for (const confirmFirst of [true, false]) {
      const suffix = confirmFirst ? "confirm-first" : "settle-first";
      const { runId, epoch } = await createRun(
        client,
        "wld_fix5_" + suffix.replaceAll("-", "_"),
      );
      const context = await decision(client, runId, epoch, "chr_xiaoqing");
      const requestId = "req-fix5-" + suffix;
      const path = "/v1/runs/" + runId + "/budget/requests/" + requestId;
      const permit = await client.put<BudgetPermitResponse>(path, {
        schema_version: "cog.v1",
        decision_id: context.decision_id,
        model: "claude-haiku-5-5",
        price_table_version: "anthropic-2026-12-05",
        input_tokens_upper_bound: 1,
        max_output_tokens: 1,
      }, epoch);
      expect(permit.response.status).toBe(200);
      const reservation = app.gameDatabase.getBudgetRequest(runId, requestId);
      if (reservation === undefined) throw new Error("Missing reconciliation reservation.");
      const mirror = async (): Promise<void> => {
        expect((await client.post(
          "/v1/runs/" + runId + "/usage",
          {
            schema_version: "cog.v1",
            calls: 1,
            input_tokens: 10,
            output_tokens: 0,
            cache_read_input_tokens: 0,
            cache_write_input_tokens: 0,
          },
          epoch,
        )).response.status).toBe(204);
      };
      const settle = async (): Promise<void> => {
        expect((await client.put(path + "/settlement", {
          schema_version: "cog.v1",
          status: "settled",
          input_tokens: 0,
          output_tokens: 10,
          cache_read_input_tokens: 0,
          cache_write_input_tokens: 0,
        })).response.status).toBe(200);
      };
      let committedBeforeLateSettlement: { readonly usd: number; readonly tokens: number } | undefined;
      if (confirmFirst) {
        await mirror();
        const resumed = await client.post<BudgetLimitsResponse>(
          "/v1/runs/" + runId + "/budget/resume",
          {},
          epoch,
        );
        expect(resumed.response.status).toBe(200);
        const confirmed = app.gameDatabase.budgetStatus(runId);
        committedBeforeLateSettlement = {
          usd: confirmed.settledUsdNanos + confirmed.reservedUsdNanos,
          tokens: confirmed.settledTokens + confirmed.reservedTokens,
        };
        expect(confirmed).toMatchObject({
          usedCalls: 2,
          settledUsdNanos: 1_000,
          settledTokens: 10,
          reservedUsdNanos: reservation.reservedUsdNanos,
          reservedTokens: reservation.inputTokensUpperBound + reservation.maxOutputTokens,
        });
        await settle();
      } else {
        await settle();
        await mirror();
        expect((await client.post(
          "/v1/runs/" + runId + "/budget/resume",
          {},
          epoch,
        )).response.status).toBe(200);
      }

      const final = app.gameDatabase.budgetStatus(runId);
      expect(final).toMatchObject({
        usedCalls: 2,
        settledUsdNanos: 6_000,
        reservedUsdNanos: 0,
        settledTokens: 20,
        reservedTokens: 0,
        legacyOverlapUnresolved: false,
      });
      if (committedBeforeLateSettlement !== undefined) {
        expect(committedBeforeLateSettlement.usd -
          (final.settledUsdNanos + final.reservedUsdNanos))
          .toBe(reservation.reservedUsdNanos - 5_000);
        expect(committedBeforeLateSettlement.tokens -
          (final.settledTokens + final.reservedTokens))
          .toBe(reservation.inputTokensUpperBound + reservation.maxOutputTokens - 10);
      }
      expect(app.gameDatabase.raw.prepare(
        "SELECT baseline_calls, baseline_usd_nanos, baseline_input_tokens, " +
        "baseline_output_tokens FROM run_budgets WHERE run_id = ?",
      ).get(runId)).toEqual({
        baseline_calls: 1,
        baseline_usd_nanos: 1_000,
        baseline_input_tokens: 10,
        baseline_output_tokens: 0,
      });
      expect((app.gameDatabase.raw.prepare(
        "SELECT COUNT(*) AS count FROM budget_reconciliations WHERE run_id = ?",
      ).get(runId) as { count: number }).count).toBe(1);
    }
  });

  it("fix2 finding 5: an exactly ambiguous mirror remains blocked after matching settlement", async () => {
    const { app, client } = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 20, maxUsd: 1, maxTokens: 1_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_fix2_exact_ambiguous_mirror");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const path = "/v1/runs/" + runId + "/budget/requests/req-fix2-ambiguous";
    expect((await client.put(path, {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
    }, epoch)).response.status).toBe(200);
    expect((await client.post(
      "/v1/runs/" + runId + "/usage",
      {
        schema_version: "cog.v1",
        calls: 1,
        input_tokens: 10,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_write_input_tokens: 0,
      },
      epoch,
    )).response.status).toBe(204);
    expect((await client.put(path + "/settlement", {
      schema_version: "cog.v1",
      status: "settled",
      input_tokens: 10,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
    })).response.status).toBe(200);
    expect(app.gameDatabase.budgetStatus(runId).legacyOverlapUnresolved).toBe(true);
    const blocked = await client.json<unknown>("/v1/runs/" + runId + "/decisions", {
      method: "POST",
      body: JSON.stringify({
        schema_version: "cog.v1",
        actor_id: "chr_xiaoqing",
        kind: "character_action",
      }),
      headers: {
        "content-type": "application/json",
        "x-run-lock-epoch": String(epoch),
        "x-cog-paid-dispatch": "1",
      },
    });
    expect(blocked.response.status).toBe(204);
    expect((app.gameDatabase.raw.prepare(
      "SELECT paid_dispatch_state FROM runs WHERE run_id = ?",
    ).get(runId) as { paid_dispatch_state: string }).paid_dispatch_state).toBe("blocked");
    const resumed = await client.post<BudgetLimitsResponse>(
      "/v1/runs/" + runId + "/budget/resume",
      {},
      epoch,
    );
    expect(resumed.response.status).toBe(200);
    expect(app.gameDatabase.budgetStatus(runId)).toMatchObject({
      usedCalls: 2,
      settledUsdNanos: 2_000,
      settledTokens: 20,
      legacyOverlapUnresolved: false,
    });
    expect((app.gameDatabase.raw.prepare(
      "SELECT paid_dispatch_state FROM runs WHERE run_id = ?",
    ).get(runId) as { paid_dispatch_state: string }).paid_dispatch_state).toBe("enabled");
  });

  it("fix2 finding 1: a larger same-field mirror does not prove request coverage", async () => {
    const { app, client } = await startServer({ leaseSeconds: 3_600 });
    const { runId, epoch } = await createRun(client, "wld_fix2_cutover_recheck");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const path = "/v1/runs/" + runId + "/budget/requests/req-fix2-cutover-recheck";
    expect((await client.put(path, {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
    }, epoch)).response.status).toBe(200);
    expect((await client.post(
      "/v1/runs/" + runId + "/usage",
      {
        schema_version: "cog.v1",
        calls: 2,
        input_tokens: 15,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_write_input_tokens: 0,
      },
      epoch,
    )).response.status).toBe(204);
    const poll = (): Promise<JsonResponse<unknown>> => client.json(
      "/v1/runs/" + runId + "/decisions",
      {
        method: "POST",
        body: JSON.stringify({
          schema_version: "cog.v1",
          actor_id: "chr_xiaoqing",
          kind: "character_action",
        }),
        headers: {
          "content-type": "application/json",
          "x-run-lock-epoch": String(epoch),
          "x-cog-paid-dispatch": "1",
        },
      },
    );
    expect((await poll()).response.status).toBe(204);
    expect((await client.put(path + "/settlement", {
      schema_version: "cog.v1",
      status: "settled",
      input_tokens: 10,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
    })).response.status).toBe(200);
    expect(app.gameDatabase.budgetStatus(runId).legacyOverlapUnresolved).toBe(true);
    expect((await poll()).response.status).toBe(204);
    expect((app.gameDatabase.raw.prepare(
      "SELECT paid_dispatch_state FROM runs WHERE run_id = ?",
    ).get(runId) as { paid_dispatch_state: string }).paid_dispatch_state).toBe("blocked");
    expect((await client.post<BudgetLimitsResponse>(
      "/v1/runs/" + runId + "/budget/resume",
      {},
      epoch,
    )).response.status).toBe(200);
    expect(app.gameDatabase.budgetStatus(runId)).toMatchObject({
      usedCalls: 3,
      settledUsdNanos: 2_500,
      settledTokens: 25,
      legacyOverlapUnresolved: false,
    });
    expect((app.gameDatabase.raw.prepare(
      "SELECT paid_dispatch_state FROM runs WHERE run_id = ?",
    ).get(runId) as { paid_dispatch_state: string }).paid_dispatch_state).toBe("enabled");
  });

  it("fix2 finding 1: cutover-marked unknown usage accepts its first settlement", async () => {
    const { app, client } = await startServer({ leaseSeconds: 3_600 });
    const { runId, epoch } = await createRun(client, "wld_fix2_cutover_unknown_settlement");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const path = "/v1/runs/" + runId + "/budget/requests/req-fix2-cutover-unknown";
    expect((await client.put(path, {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
    }, epoch)).response.status).toBe(200);
    expect((await client.json("/v1/runs/" + runId + "/decisions", {
      method: "POST",
      body: JSON.stringify({
        schema_version: "cog.v1",
        actor_id: "chr_xiaoqing",
        kind: "character_action",
      }),
      headers: {
        "content-type": "application/json",
        "x-run-lock-epoch": String(epoch),
        "x-cog-paid-dispatch": "1",
      },
    })).response.status).toBe(204);
    expect(app.gameDatabase.getBudgetRequest(runId, "req-fix2-cutover-unknown")?.state)
      .toBe("usage_unknown");
    const settled = await client.put<BudgetSettlementResponse>(
      path + "/settlement",
      { schema_version: "cog.v1", status: "usage_unknown" },
    );
    expect(settled.response.status).toBe(200);
    expect(settled.body.status).toBe("usage_unknown");
    expect(app.gameDatabase.getBudgetRequest(
      runId,
      "req-fix2-cutover-unknown",
    )?.settlementResponseJson).not.toBeNull();
  });

  it("cross-review finding 6: replays an original-writer permit whose hash omitted dispatch", async () => {
    const { app, client } = await startServer({ leaseSeconds: 3_600 });
    const { runId, epoch } = await createRun(client, "wld_cross_old_permit_hash");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const wireBody = {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
    };
    const requestPath = "/v1/runs/" + runId + "/budget/requests/req-cross-old-hash";
    const created = await client.put<BudgetPermitResponse>(requestPath, wireBody, epoch);
    expect(created.response.status).toBe(200);
    const originalWriterBody = {
      ...wireBody,
      request_variant: "initial",
      retry_of_request_id: null,
    };
    app.gameDatabase.raw.prepare(
      "UPDATE budget_requests SET request_hash = ?, request_json = ? " +
      "WHERE run_id = ? AND request_id = ?",
    ).run(
      "sha256:" + sha256(canonicalJson(originalWriterBody as unknown as CanonicalJsonValue)),
      canonicalJson(originalWriterBody as unknown as CanonicalJsonValue),
      runId,
      "req-cross-old-hash",
    );

    const replayed = await client.put<BudgetPermitResponse>(requestPath, wireBody, epoch);
    expect(replayed.response.status).toBe(200);
    expect(replayed.body.dispatch_authorized).toBe(false);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(1);
  });

  it("cross-review finding 6: replays an original-writer unknown settlement hash", async () => {
    const { app, client } = await startServer({ leaseSeconds: 3_600 });
    const { runId, epoch } = await createRun(client, "wld_cross_old_settlement_hash");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const requestPath = "/v1/runs/" + runId + "/budget/requests/req-cross-old-settlement";
    expect((await client.put(
      requestPath,
      {
        schema_version: "cog.v1",
        decision_id: context.decision_id,
        model: "claude-haiku-5-5",
        price_table_version: "anthropic-2026-12-05",
        input_tokens_upper_bound: 1,
        max_output_tokens: 1,
      },
      epoch,
    )).response.status).toBe(200);
    const unknownBody = { schema_version: "cog.v1" as const, status: "usage_unknown" as const };
    const first = await client.put<BudgetSettlementResponse>(
      requestPath + "/settlement",
      unknownBody,
    );
    expect(first.response.status).toBe(200);
    const oldNormalized = {
      ...unknownBody,
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
    };
    app.gameDatabase.raw.prepare(
      "UPDATE budget_requests SET settlement_hash = ?, settlement_request_json = NULL " +
      "WHERE run_id = ? AND request_id = ?",
    ).run(
      "sha256:" + sha256(canonicalJson(oldNormalized as unknown as CanonicalJsonValue)),
      runId,
      "req-cross-old-settlement",
    );
    const replayed = await client.put<BudgetSettlementResponse>(
      requestPath + "/settlement",
      unknownBody,
    );
    expect(replayed.response.status).toBe(200);
    expect(replayed.body).toEqual(first.body);
  });

  it("cross-review finding 7: does not invent the undocumented November tariff", async () => {
    const first = await startServer({ leaseSeconds: 3_600 });
    const { runId, epoch } = await createRun(first.client, "wld_cross_unknown_november_tariff");
    const context = await decision(first.client, runId, epoch, "chr_xiaoqing");
    const requestId = "req-cross-unknown-november";
    expect((await first.client.put(
      "/v1/runs/" + runId + "/budget/requests/" + requestId,
      {
        schema_version: "cog.v1",
        decision_id: context.decision_id,
        model: "claude-haiku-5-5",
        price_table_version: "anthropic-2026-12-05",
        input_tokens_upper_bound: 1,
        max_output_tokens: 1,
      },
      epoch,
    )).response.status).toBe(200);
    first.app.gameDatabase.raw.prepare(
      "UPDATE budget_requests SET price_table_version = ? WHERE run_id = ? AND request_id = ?",
    ).run("anthropic-2026-11-01", runId, requestId);
    downgradeBudgetSchemaTo6465577(first.app);
    const databasePath = first.databasePath;
    await first.app.close();

    const upgraded = await startServer({}, databasePath);
    expect(upgraded.app.gameDatabase.getBudgetRequest(runId, requestId)).toMatchObject({
      priceTableVersion: "anthropic-2026-11-01",
      inputPriceNanos: 0,
      outputPriceNanos: 0,
      cacheReadPriceNanos: 0,
      cacheWritePriceNanos: 0,
      pricingRateSource: "unverified",
    });
  });

  it("cross-review finding 7: settles saved unknown usage once recovered rates become provable", async () => {
    const first = await startServer({ leaseSeconds: 3_600 });
    const { runId, epoch } = await createRun(first.client, "wld_cross_recovered_tariff");
    const context = await decision(first.client, runId, epoch, "chr_xiaoqing");
    const requestId = "req-cross-recovered-tariff";
    const requestPath = "/v1/runs/" + runId + "/budget/requests/" + requestId;
    expect((await first.client.put(
      requestPath,
      {
        schema_version: "cog.v1",
        decision_id: context.decision_id,
        model: "claude-haiku-5-5",
        price_table_version: "anthropic-2026-12-05",
        input_tokens_upper_bound: 1,
        max_output_tokens: 1,
      },
      epoch,
    )).response.status).toBe(200);
    first.app.gameDatabase.raw.prepare(
      "UPDATE budget_requests SET price_table_version = 'legacy-recovered', " +
      "input_price_nanos = 0, output_price_nanos = 0, cache_read_price_nanos = 0, " +
      "cache_write_price_nanos = 0, pricing_rate_source = 'unverified' " +
      "WHERE run_id = ? AND request_id = ?",
    ).run(runId, requestId);
    const settlementBody = {
      schema_version: "cog.v1" as const,
      status: "settled" as const,
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 2,
      cache_write_input_tokens: 1,
    };
    const unknown = await first.client.put<BudgetSettlementResponse>(
      requestPath + "/settlement",
      settlementBody,
    );
    expect(unknown.response.status).toBe(200);
    expect(unknown.body.status).toBe("usage_unknown");
    first.app.gameDatabase.raw.prepare(
      "UPDATE budget_requests SET input_price_nanos = 100, output_price_nanos = 500, " +
      "cache_read_price_nanos = 10, cache_write_price_nanos = 125, " +
      "pricing_rate_source = 'historical_table' WHERE run_id = ? AND request_id = ?",
    ).run(runId, requestId);
    const session = first.client.sessionCookie();
    if (session === undefined) throw new Error("Expected session.");
    const databasePath = first.databasePath;
    await first.app.close();
    const reopened = await startServer({}, databasePath);
    reopened.client.useSessionCookie(session);

    const settled = await reopened.client.put<BudgetSettlementResponse>(
      requestPath + "/settlement",
      settlementBody,
    );
    expect(settled.response.status).toBe(200);
    expect(settled.body).toMatchObject({
      status: "settled",
      actual_usd: 0.000003645,
      pricing_evidence: {
        price_table_version: "legacy-recovered",
        rate_source: "historical_table",
        token_source: "reported",
      },
    });
    expect(reopened.app.gameDatabase.getBudgetRequest(runId, requestId)).toMatchObject({
      state: "settled",
      actualUsdNanos: 3_645,
    });
  });

  it("cross-review finding 8: migration preserves all four cumulative token fields", async () => {
    const first = await startServer();
    const { runId, epoch } = await createRun(first.client, "wld_cross_token_migration");
    const usage = {
      schema_version: "cog.v1" as const,
      calls: 1,
      input_tokens: 10,
      output_tokens: 20,
      cache_read_input_tokens: 3,
      cache_write_input_tokens: 4,
    };
    expect((await first.client.post(
      "/v1/runs/" + runId + "/usage",
      usage,
      epoch,
    )).response.status).toBe(204);
    downgradeBudgetSchemaTo6465577(first.app);
    const session = first.client.sessionCookie();
    if (session === undefined) throw new Error("Expected session.");
    const databasePath = first.databasePath;
    await first.app.close();
    const upgraded = await startServer({}, databasePath);
    upgraded.client.useSessionCookie(session);

    expect(upgraded.app.gameDatabase.raw.prepare(
      "SELECT baseline_input_tokens, baseline_output_tokens, " +
      "baseline_cache_read_input_tokens, baseline_cache_write_input_tokens " +
      "FROM run_budgets WHERE run_id = ?",
    ).get(runId)).toEqual({
      baseline_input_tokens: 10,
      baseline_output_tokens: 20,
      baseline_cache_read_input_tokens: 3,
      baseline_cache_write_input_tokens: 4,
    });
    const claimed = await upgraded.client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + runId + "/claim",
      {},
    );
    expect((await upgraded.client.post(
      "/v1/runs/" + runId + "/usage",
      usage,
      claimed.body.run_lock_epoch,
    )).response.status).toBe(204);
    expect(upgraded.app.gameDatabase.budgetStatus(runId)).toMatchObject({
      usedCalls: 1,
      settledTokens: 37,
    });
  });

  it("cross-review finding 9: semantic attempt two requires confirmed attempt one", async () => {
    const { app, client } = await startServer({
      semanticAttemptLimit: 3,
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_cross_semantic_history");
    const { context, causeId } = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const body = await negotiatedPermitBody(context, causeId);
    const dispatch = body["dispatch"] as Record<string, unknown>;
    const skipped = await client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-cross-semantic-two",
      {
        ...body,
        dispatch: { ...dispatch, semantic_attempt: 2 },
        input_tokens_upper_bound: 200_000,
      },
      epoch,
    );
    expectError(skipped, "ATTEMPTS_EXHAUSTED", 409);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(0);
  });

  it("cross-review finding 9: permits at most two provider retries in a complete chain", async () => {
    const { app, client } = await startServer({
      semanticAttemptLimit: 3,
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_cross_provider_retry_limit");
    const { context, causeId } = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const initialBody = await negotiatedPermitBody(context, causeId);
    const initialDispatch = initialBody["dispatch"] as Record<string, unknown>;
    const bodyDigest = initialDispatch["body_digest"] as string;
    let parentId = "req-cross-provider-initial";
    let parentPath = "/v1/runs/" + runId + "/budget/requests/" + parentId;
    expect((await client.put(parentPath, initialBody, epoch)).response.status).toBe(200);
    const recordRateLimit = async (path: string, suffix: string): Promise<void> => {
      const response = await client.put<BudgetSettlementResponse>(
        path + "/settlement",
        {
          schema_version: "cog.v1",
          status: "usage_unknown",
          receipt: {
            body_digest: bodyDigest,
            provider_response_id: "msg_cross_provider_" + suffix,
            outcome: "rate_limited",
          },
        },
      );
      expect(response.response.status).toBe(200);
    };
    await recordRateLimit(parentPath, "initial");
    for (let order = 2; order <= 3; order += 1) {
      const requestId = "req-cross-provider-retry-" + String(order);
      const requestPath = "/v1/runs/" + runId + "/budget/requests/" + requestId;
      const response = await client.put<BudgetPermitResponse>(
        requestPath,
        {
          ...initialBody,
          dispatch: { ...initialDispatch, transport_order: order },
          request_variant: "provider_retry",
          retry_of_request_id: parentId,
        },
        epoch,
      );
      expect(response.response.status).toBe(200);
      await recordRateLimit(requestPath, String(order));
      parentId = requestId;
      parentPath = requestPath;
    }
    const thirdRetry = await client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-cross-provider-retry-4",
      {
        ...initialBody,
        dispatch: { ...initialDispatch, transport_order: 4 },
        request_variant: "provider_retry",
        retry_of_request_id: parentId,
      },
      epoch,
    );
    expectError(thirdRetry, "ATTEMPTS_EXHAUSTED", 409);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(3);
  });

  it("cross-review finding 9: permits only one truncation retry per semantic attempt", async () => {
    const { app, client } = await startServer({
      semanticAttemptLimit: 3,
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_cross_truncation_limit");
    const { context, causeId } = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const initialBody = await negotiatedPermitBody(context, causeId);
    const initialDispatch = initialBody["dispatch"] as Record<string, unknown>;
    const initialPath = "/v1/runs/" + runId + "/budget/requests/req-cross-trunc-initial";
    expect((await client.put(initialPath, initialBody, epoch)).response.status).toBe(200);
    expect((await client.put(
      initialPath + "/settlement",
      {
        schema_version: "cog.v1",
        status: "usage_unknown",
        receipt: {
          body_digest: initialDispatch["body_digest"],
          provider_response_id: "msg_cross_trunc_initial",
          outcome: "max_tokens",
        },
      },
    )).response.status).toBe(200);

    const built = buildAnthropicRequest(context) as {
      readonly max_tokens: number;
      readonly messages: readonly { readonly role: "user"; readonly content: string }[];
      readonly [key: string]: unknown;
    };
    const frozenRetry = await freezeAnthropicRequest({
      ...built,
      max_tokens: built.max_tokens * 2,
      messages: [...built.messages, { role: "user", content: TRUNCATION_REPAIR }],
    });
    const firstRetryId = "req-cross-trunc-first";
    const firstRetryPath = "/v1/runs/" + runId + "/budget/requests/" + firstRetryId;
    const firstRetryBody = {
      ...initialBody,
      dispatch: {
        ...initialDispatch,
        transport_order: 2,
        body_digest: frozenRetry.body_digest,
      },
      request_variant: "truncation_retry",
      retry_of_request_id: "req-cross-trunc-initial",
      input_tokens_upper_bound: frozenRetry.body_byte_length + 4_096,
      max_output_tokens: built.max_tokens * 2,
    };
    expect((await client.put(firstRetryPath, firstRetryBody, epoch)).response.status).toBe(200);
    expect((await client.put(
      firstRetryPath + "/settlement",
      {
        schema_version: "cog.v1",
        status: "usage_unknown",
        receipt: {
          body_digest: frozenRetry.body_digest,
          provider_response_id: "msg_cross_trunc_first",
          outcome: "max_tokens",
        },
      },
    )).response.status).toBe(200);
    const secondRetry = await client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-cross-trunc-second",
      {
        ...firstRetryBody,
        dispatch: {
          ...(firstRetryBody.dispatch as Record<string, unknown>),
          transport_order: 3,
        },
        retry_of_request_id: firstRetryId,
      },
      epoch,
    );
    expectError(secondRetry, "ATTEMPTS_EXHAUSTED", 409);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(2);
  });

  it("cross-review finding 9: legacy retry still requires a qualifying parent receipt", async () => {
    const { app, client } = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_cross_legacy_retry_receipt");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const initialPath = "/v1/runs/" + runId + "/budget/requests/req-cross-legacy-parent";
    const baseBody = {
      schema_version: "cog.v1" as const,
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
    };
    expect((await client.put(initialPath, baseBody, epoch)).response.status).toBe(200);
    expect((await client.put(
      initialPath + "/settlement",
      {
        schema_version: "cog.v1",
        status: "settled",
        input_tokens: 1,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_write_input_tokens: 0,
      },
    )).response.status).toBe(200);
    const retry = await client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-cross-legacy-child",
      {
        ...baseBody,
        request_variant: "truncation_retry",
        retry_of_request_id: "req-cross-legacy-parent",
      },
      epoch,
    );
    expectError(retry, "ATTEMPTS_EXHAUSTED", 409);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(1);
  });

  it("cross-review finding 10: rechecks epoch on the same write transaction across two connections", async () => {
    const first = await startServer({ leaseSeconds: 3_600 });
    const { runId, epoch } = await createRun(first.client, "wld_cross_epoch_interleave");
    const context = await decision(first.client, runId, epoch, "chr_xiaoqing");
    const second = await startServer({}, first.databasePath);
    const owner = first.app.gameDatabase.raw.prepare(
      "SELECT player_id FROM runs WHERE run_id = ?",
    ).get(runId) as { player_id: string };
    const original = first.app.gameDatabase.reserveBudget.bind(first.app.gameDatabase);
    let interleaved = false;
    Object.defineProperty(first.app.gameDatabase, "reserveBudget", {
      configurable: true,
      value: (...args: Parameters<typeof original>): ReturnType<typeof original> => {
        if (!interleaved) {
          interleaved = true;
          expect(second.app.gameDatabase.claimRun(runId, owner.player_id)).toBe(epoch + 1);
        }
        return original(...args);
      },
    });
    const refused = await first.client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-cross-epoch-interleave",
      {
        schema_version: "cog.v1",
        decision_id: context.decision_id,
        model: "claude-haiku-5-5",
        price_table_version: "anthropic-2026-12-05",
        input_tokens_upper_bound: 1,
        max_output_tokens: 1,
      },
      epoch,
    );
    expectError(refused, "RUN_LOCKED", 423);
    expect(first.app.gameDatabase.budgetRequests(runId)).toHaveLength(0);
  });

  it("cross-review finding 10: a pre-commit SQLite failure rolls back the row and all balances", async () => {
    const { app, client } = await startServer({ leaseSeconds: 3_600 });
    const { runId, epoch } = await createRun(client, "wld_cross_precommit_rollback");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const before = app.gameDatabase.budgetStatus(runId);
    app.gameDatabase.raw.exec(
      "CREATE TRIGGER fail_cross_budget_insert AFTER INSERT ON budget_requests " +
      "BEGIN SELECT RAISE(ABORT, 'injected pre-commit failure'); END",
    );
    const path = "/v1/runs/" + runId + "/budget/requests/req-cross-rollback";
    const body = {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
    };
    const failed = await client.put<ErrorResponse>(path, body, epoch);
    expectError(failed, "INTERNAL", 500);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(0);
    expect(app.gameDatabase.budgetStatus(runId)).toMatchObject({
      usedCalls: before.usedCalls,
      settledUsdNanos: before.settledUsdNanos,
      reservedUsdNanos: before.reservedUsdNanos,
      settledTokens: before.settledTokens,
      reservedTokens: before.reservedTokens,
    });
    app.gameDatabase.raw.exec("DROP TRIGGER fail_cross_budget_insert");
    expect((await client.put(path, body, epoch)).response.status).toBe(200);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(1);
  });

  it("cross-review finding 11: cumulative exhaustion latches before a later limit increase", async () => {
    const { client } = await startServer({ budgetLimits: { maxCalls: 5 } });
    const { runId, epoch } = await createRun(client, "wld_cross_usage_latch");
    const before = await client.json<{
      sim_tick: number;
      state_version: number;
      state_hash: string;
    }>("/v1/runs/" + runId);
    expect((await client.post(
      "/v1/runs/" + runId + "/usage",
      {
        schema_version: "cog.v1",
        calls: 5,
        input_tokens: 0,
        output_tokens: 0,
      },
      epoch,
    )).response.status).toBe(204);
    const raised = await client.put<BudgetLimitsResponse>(
      "/v1/runs/" + runId + "/budget/limits",
      {
        schema_version: "cog.v1",
        max_calls: 6,
        max_usd: 0.5,
        max_tokens: 2_000_000,
      },
      epoch,
    );
    expect(raised.body.thresholds).toMatchObject({
      hard_stopped: false,
      awaiting_resume: true,
    });
    const stopped = await client.post<AdvanceResponse>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      epoch,
    );
    expect(stopped.body).toMatchObject({
      stopped_by: "budget",
      sim_tick: before.body.sim_tick,
      state_version: before.body.state_version,
      state_hash: before.body.state_hash,
      events: [],
    });
  });

  it("cross-review finding 11: resume requires room for the known next lease bound", async () => {
    const { client } = await startServer({ leaseSeconds: 3_600 });
    const { runId, epoch } = await createRun(client, "wld_cross_resume_bound");
    await decision(client, runId, epoch, "chr_xiaoqing");
    expect((await client.put(
      "/v1/runs/" + runId + "/budget/limits",
      {
        schema_version: "cog.v1",
        max_calls: 0,
        max_usd: 0,
        max_tokens: 0,
      },
      epoch,
    )).response.status).toBe(200);
    expect((await client.put(
      "/v1/runs/" + runId + "/budget/limits",
      {
        schema_version: "cog.v1",
        max_calls: 5,
        max_usd: 0.000000001,
        max_tokens: 2_000_000,
      },
      epoch,
    )).response.status).toBe(200);
    const refused = await client.post<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/resume",
      {},
      epoch,
    );
    expectError(refused, "RUN_BUDGET_EXHAUSTED", 429);
    expect(refused.body.error.budget_failure).toEqual({
      reason: "exhausted",
      blocked_by: ["usd"],
    });
  });

  it("cross-review finding 11: exhaustion errors name current dimensions, not stale latched ones", async () => {
    const { app, client } = await startServer({ leaseSeconds: 3_600 });
    const { runId, epoch } = await createRun(client, "wld_cross_current_exhaustion");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    app.gameDatabase.raw.prepare(
      "UPDATE run_budgets SET max_calls = 5, max_usd_nanos = 1000, " +
      "baseline_calls = 5, baseline_usd_nanos = 1000 WHERE run_id = ?",
    ).run(runId);
    expect(app.gameDatabase.budgetStatus(runId).exhaustedLimits).toEqual(["calls", "usd"]);
    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 6,
      maxUsdNanos: 1_000,
      maxTokens: 2_000_000,
    });
    const refused = await client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-cross-current-dimensions",
      {
        schema_version: "cog.v1",
        decision_id: context.decision_id,
        model: "claude-haiku-5-5",
        price_table_version: "anthropic-2026-12-05",
        input_tokens_upper_bound: 1,
        max_output_tokens: 1,
      },
      epoch,
    );
    expectError(refused, "RUN_BUDGET_EXHAUSTED", 429);
    expect(refused.body.error.budget_failure).toEqual({
      reason: "exhausted",
      blocked_by: ["usd"],
    });
  });

  it("cross-review finding 12: rounds the original decimal USD literal half up to nanos", async () => {
    const { client } = await startServer();
    const { runId, epoch } = await createRun(client, "wld_cross_decimal_half_up");
    const response = await client.json<BudgetLimitsResponse>(
      "/v1/runs/" + runId + "/budget/limits",
      {
        method: "PUT",
        body: '{"schema_version":"cog.v1","max_calls":5,"max_usd":0.0000000075,"max_tokens":2000000}',
        headers: {
          "content-type": "application/json",
          "x-run-lock-epoch": String(epoch),
        },
      },
    );
    expect(response.response.status).toBe(200);
    expect(response.body.limits.usd).toBe(0.000000008);
    expect(response.body.available.usd).toBe(0.000000008);
  });

  it("cross-review finding 12: rejects an unsafe merged cumulative total inside the transaction", async () => {
    const { app, client } = await startServer();
    const { runId, epoch } = await createRun(client, "wld_cross_unsafe_merge");
    const first = {
      schema_version: "cog.v1",
      calls: 0,
      input_tokens: 90_000_000_000_000,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
    };
    const second = {
      schema_version: "cog.v1",
      calls: 0,
      input_tokens: 0,
      output_tokens: 18_000_000_000_000,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
    };
    expect((await client.post(
      "/v1/runs/" + runId + "/usage",
      first,
      epoch,
    )).response.status).toBe(204);
    const rejected = await client.post<ErrorResponse>(
      "/v1/runs/" + runId + "/usage",
      second,
      epoch,
    );
    expectError(rejected, "SCHEMA_INVALID", 422);
    expect(app.gameDatabase.getRun(
      runId,
      (app.gameDatabase.raw.prepare(
        "SELECT player_id FROM runs WHERE run_id = ?",
      ).get(runId) as { player_id: string }).player_id,
    )?.usage).toEqual(first);
  });

  it("fix3 security: client-reported overruns cannot trip any dispatch-bound breaker", async () => {
    const { app, client } = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 10, maxTokens: 20_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_cross_overrun_disables_bound");
    const first = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const firstBody = await negotiatedPermitBody(first.context, first.causeId);
    const firstPath = "/v1/runs/" + runId + "/budget/requests/req-cross-overrun-first";
    expect((await client.put(firstPath, firstBody, epoch)).response.status).toBe(200);
    const firstDigest = (firstBody["dispatch"] as Record<string, unknown>)["body_digest"];
    expect((await client.put(
      firstPath + "/settlement",
      {
        schema_version: "cog.v1",
        status: "settled",
        input_tokens: 0,
        output_tokens: 1_000_000,
        cache_read_input_tokens: 0,
        cache_write_input_tokens: 0,
        receipt: {
          body_digest: firstDigest,
          provider_response_id: "msg_cross_overrun_first",
          outcome: "complete",
        },
      },
    )).response.status).toBe(200);
    expect(app.gameDatabase.budgetStatus(runId).hardStopped).toBe(false);

    const second = await paidDecision(client, runId, epoch, "chr_azhe");
    const secondBody = await negotiatedPermitBody(second.context, second.causeId);
    const sameRun = await client.put<BudgetPermitResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-cross-overrun-second",
      secondBody,
      epoch,
    );
    expect(sameRun.response.status).toBe(200);
    expect(sameRun.body.dispatch_authorized).toBe(true);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(2);

    const other = await createRun(client, "wld_cross_overrun_global_fuse");
    const otherDecision = await paidDecision(
      client,
      other.runId,
      other.epoch,
      "chr_xiaoqing",
    );
    const sameOwner = await client.put<BudgetPermitResponse>(
      "/v1/runs/" + other.runId + "/budget/requests/req-cross-overrun-other-run",
      await negotiatedPermitBody(otherDecision.context, otherDecision.causeId),
      other.epoch,
    );
    expect(sameOwner.response.status).toBe(200);
    expect(sameOwner.body.dispatch_authorized).toBe(true);
    expect(app.gameDatabase.budgetRequests(other.runId)).toHaveLength(1);

    const otherPlayerClient = new Client(client.baseUrl);
    const otherPlayer = await createRun(otherPlayerClient, "wld_cross_overrun_other_player");
    const otherPlayerDecision = await paidDecision(
      otherPlayerClient,
      otherPlayer.runId,
      otherPlayer.epoch,
      "chr_xiaoqing",
    );
    const foreign = await otherPlayerClient.put<BudgetPermitResponse>(
      "/v1/runs/" + otherPlayer.runId + "/budget/requests/req-cross-overrun-foreign",
      await negotiatedPermitBody(otherPlayerDecision.context, otherPlayerDecision.causeId),
      otherPlayer.epoch,
    );
    expect(foreign.response.status).toBe(200);
    expect(foreign.body.dispatch_authorized).toBe(true);
  });

  it("repair cap security: an over-cap declaration neither debits nor trips the run breaker", async () => {
    const { app, client } = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 20, maxUsd: 10, maxTokens: 20_000_000 },
    });
    const runA = await createRun(client, "wld_fix3_bound_breaker_a");
    const runB = await createRun(client, "wld_fix3_bound_breaker_b");
    const otherPlayerClient = new Client(client.baseUrl);
    const runC = await createRun(otherPlayerClient, "wld_fix3_bound_breaker_c");

    const first = await paidDecision(client, runA.runId, runA.epoch, "chr_xiaoqing");
    const initial = await negotiatedPermitBody(first.context, first.causeId);
    const initialDispatch = initial["dispatch"] as Record<string, unknown>;
    const initialPath = "/v1/runs/" + runA.runId +
      "/budget/requests/req-fix3-breaker-initial";
    expect((await client.put(initialPath, initial, runA.epoch)).response.status).toBe(200);
    expect((await client.put(initialPath + "/settlement", {
      schema_version: "cog.v1",
      status: "usage_unknown",
      receipt: {
        body_digest: initialDispatch["body_digest"],
        provider_response_id: "msg_fix3_breaker_invalid",
        outcome: "invalid_output",
      },
    })).response.status).toBe(200);
    const repairRequest = buildAnthropicRequest(first.context, {
      kind: "format",
      details: ["上次輸出未能完整解析，請只回傳符合格式的內容。"],
    });
    const repairFrozen = await freezeAnthropicRequest(repairRequest);
    const repairBound = await repairPermitBound(first.context);
    const verifiedMismatch = await new B72ApiClientPath(
      client,
      runA.runId,
      runA.epoch,
      ANTHROPIC_REPAIR_BOUND_VERSION,
    ).acquireBudgetPermit<ErrorResponse>(b72PermitRequest(
      "req-fix3-breaker-mismatch",
      first.context,
      first.causeId,
      repairFrozen.body_digest,
      repairFrozen.body_byte_length,
      repairBound.inputTokensUpperBound + 1,
      repairRequest.max_tokens,
    ));
    expectError(verifiedMismatch, "SCHEMA_INVALID", 422);
    expect(app.gameDatabase.budgetRequests(runA.runId)).toHaveLength(1);
    expect((app.gameDatabase.raw.prepare(
      "SELECT dispatch_bound_disabled FROM run_budgets WHERE run_id = ?",
    ).get(runA.runId) as { dispatch_bound_disabled: number }).dispatch_bound_disabled).toBe(0);

    const sameRunDecision = await paidDecision(client, runA.runId, runA.epoch, "chr_azhe");
    const sameRunPath = "/v1/runs/" + runA.runId +
      "/budget/requests/req-fix3-breaker-same-run";
    const sameRun = await client.put<BudgetPermitResponse>(
      sameRunPath,
      await negotiatedPermitBody(sameRunDecision.context, sameRunDecision.causeId),
      runA.epoch,
    );
    expect(sameRun.response.status).toBe(200);
    expect(sameRun.body.dispatch_authorized).toBe(true);
    expect(app.gameDatabase.budgetRequests(runA.runId)).toHaveLength(2);

    expect(app.gameDatabase.markVerifiedDispatchBoundFailure(
      runA.runId,
      "2026-12-07T00:00:00.000Z",
    )).toBe(true);
    expect((app.gameDatabase.raw.prepare(
      "SELECT dispatch_bound_disabled FROM run_budgets WHERE run_id = ?",
    ).get(runA.runId) as { dispatch_bound_disabled: number }).dispatch_bound_disabled).toBe(1);

    const blockedDecision = await paidDecision(client, runA.runId, runA.epoch, "chr_wenwen");
    const blockedPath = "/v1/runs/" + runA.runId +
      "/budget/requests/req-fix3-breaker-blocked";
    const blockedBody = await negotiatedPermitBody(
      blockedDecision.context,
      blockedDecision.causeId,
    );
    const blocked = await client.put<ErrorResponse>(blockedPath, blockedBody, runA.epoch);
    expectError(blocked, "VERSION_UNSUPPORTED", 400);
    expect(app.gameDatabase.budgetRequests(runA.runId)).toHaveLength(2);

    const decisionB = await paidDecision(client, runB.runId, runB.epoch, "chr_xiaoqing");
    const allowedB = await client.put<BudgetPermitResponse>(
      "/v1/runs/" + runB.runId + "/budget/requests/req-fix3-breaker-b",
      await negotiatedPermitBody(decisionB.context, decisionB.causeId),
      runB.epoch,
    );
    expect(allowedB.response.status).toBe(200);
    expect(allowedB.body.dispatch_authorized).toBe(true);

    const decisionC = await paidDecision(
      otherPlayerClient,
      runC.runId,
      runC.epoch,
      "chr_xiaoqing",
    );
    const allowedC = await otherPlayerClient.put<BudgetPermitResponse>(
      "/v1/runs/" + runC.runId + "/budget/requests/req-fix3-breaker-c",
      await negotiatedPermitBody(decisionC.context, decisionC.causeId),
      runC.epoch,
    );
    expect(allowedC.response.status).toBe(200);
    expect(allowedC.body.dispatch_authorized).toBe(true);

    expect(app.gameDatabase.clearDispatchBoundBreaker(runA.runId)).toBe(true);
    const admittedAfterClear = await client.put<BudgetPermitResponse>(
      blockedPath,
      blockedBody,
      runA.epoch,
    );
    expect(admittedAfterClear.response.status).toBe(200);
    expect(admittedAfterClear.body.dispatch_authorized).toBe(true);
    const cleared = await client.put<BudgetPermitResponse>(blockedPath, blockedBody, runA.epoch);
    expect(cleared.response.status).toBe(200);
    expect(cleared.body.dispatch_authorized).toBe(false);
  });

  it("acceptance gap: warnings are absent below 80 percent and combined settled plus reserved USD crosses it", async () => {
    const { app, client } = await startServer({ leaseSeconds: 3_600 });
    const callsRun = await createRun(client, "wld_accept_warning_calls");
    expect((await client.put(
      "/v1/runs/" + callsRun.runId + "/budget/limits",
      {
        schema_version: "cog.v1",
        max_calls: 5,
        max_usd: 1,
        max_tokens: 2_000_000,
      },
      callsRun.epoch,
    )).response.status).toBe(200);
    const reportCalls = async (calls: number): Promise<BudgetReport> => {
      expect((await client.post(
        "/v1/runs/" + callsRun.runId + "/usage",
        {
          schema_version: "cog.v1",
          calls,
          input_tokens: 0,
          output_tokens: 0,
        },
        callsRun.epoch,
      )).response.status).toBe(204);
      return (await client.json<BudgetReport>(
        "/v1/runs/" + callsRun.runId + "/budget",
      )).body;
    };
    expect((await reportCalls(3)).thresholds?.warning_limits).not.toContain("calls");
    expect((await reportCalls(4)).thresholds?.warning_limits).toContain("calls");

    const usdRun = await createRun(client, "wld_accept_warning_combined_usd");
    const context = await decision(client, usdRun.runId, usdRun.epoch, "chr_xiaoqing");
    const authorization = authoritativeReservation(context);
    const maxUsdNanos = authorization.reservedUsdNanos * 5;
    const settled = authorization.reservedUsdNanos * 3 - 1;
    app.gameDatabase.updateBudgetLimits(usdRun.runId, {
      maxCalls: 10,
      maxUsdNanos,
      maxTokens: 10_000_000,
    });
    app.gameDatabase.raw.prepare(
      "UPDATE run_budgets SET baseline_usd_nanos = ? WHERE run_id = ?",
    ).run(settled, usdRun.runId);
    const before = await client.json<BudgetReport>("/v1/runs/" + usdRun.runId + "/budget");
    expect(before.body.thresholds?.warning_limits).not.toContain("usd");
    expect(before.body.used.settled_usd).toBeGreaterThan(0);
    expect(before.body.used.reserved_usd).toBe(0);

    expect((await client.put(
      "/v1/runs/" + usdRun.runId + "/budget/requests/req-accept-warning-usd",
      {
        schema_version: "cog.v1",
        decision_id: context.decision_id,
        model: "claude-haiku-5-5",
        price_table_version: "anthropic-2026-12-05",
        input_tokens_upper_bound: 1,
        max_output_tokens: 1,
      },
      usdRun.epoch,
    )).response.status).toBe(200);
    const oneBelow = await client.json<BudgetReport>("/v1/runs/" + usdRun.runId + "/budget");
    expect(oneBelow.body.thresholds?.warning_limits).not.toContain("usd");
    const settledNanos = Math.round(oneBelow.body.used.settled_usd * 1_000_000_000);
    const reservedNanos = Math.round(oneBelow.body.used.reserved_usd * 1_000_000_000);
    const limitNanos = Math.round(oneBelow.body.limits.usd * 1_000_000_000);
    expect(settledNanos * 5).toBeLessThan(limitNanos * 4);
    expect(reservedNanos * 5).toBeLessThan(limitNanos * 4);
    expect(settledNanos + reservedNanos).toBe(limitNanos * 4 / 5 - 1);
    app.gameDatabase.raw.prepare(
      "UPDATE run_budgets SET baseline_usd_nanos = baseline_usd_nanos + 1 WHERE run_id = ?",
    ).run(usdRun.runId);
    const crossed = await client.json<BudgetReport>("/v1/runs/" + usdRun.runId + "/budget");
    expect(crossed.body.thresholds?.warning_limits).toContain("usd");
    expect(Math.round(
      (crossed.body.used.settled_usd + crossed.body.used.reserved_usd) * 1_000_000_000,
    )).toBe(limitNanos * 4 / 5);
  });

  it("acceptance gap: hard-stop, awaiting-resume, and pending flags freeze exact state and replay hash", async () => {
    const { app, client } = await startServer({ leaseSeconds: 3_600 });
    const assertFrozenAndReplay = async (
      runId: string,
      epoch: number,
      expected: Pick<RunSummary, "sim_tick" | "state_version" | "state_hash">,
      label: string,
    ): Promise<void> => {
      const stopped = await client.post<AdvanceResponse>(
        "/v1/runs/" + runId + "/advance",
        { schema_version: "cog.v1", max_ticks: 1 },
        epoch,
      );
      expect(stopped.body).toMatchObject({
        stopped_by: "budget",
        sim_tick: expected.sim_tick,
        state_version: expected.state_version,
        state_hash: expected.state_hash,
        events: [],
      });
      // Kills the tick-1081 mutant: inspect the persisted live run before any
      // save load can replace the evidence with its earlier snapshot.
      const live = await client.json<RunSummary>("/v1/runs/" + runId);
      expect(live.body.state_hash).toBe(expected.state_hash);
      expect(live.body.state_version).toBe(expected.state_version);
      expect(live.body.sim_tick).toBe(expected.sim_tick);

      const saved = await client.post<{ save_id: string }>(
        "/v1/runs/" + runId + "/saves",
        { label },
        epoch,
      );
      expect(saved.response.status).toBe(201);
      const loaded = await client.post(
        "/v1/saves/" + saved.body.save_id + "/load",
        {},
        epoch,
      );
      expect(loaded.response.status).toBe(200);
      const replayed = await client.json<RunSummary>("/v1/runs/" + runId);
      expect(replayed.body.state_hash).toBe(expected.state_hash);
      expect(replayed.body.state_version).toBe(expected.state_version);
      expect(replayed.body.sim_tick).toBe(expected.sim_tick);

      const portable = await client.json<ImportBody>(
        "/v1/saves/" + saved.body.save_id + "/export?format=portable",
      );
      expect(portable.response.status).toBe(200);
      const clean = await startServer();
      const imported = await clean.client.post<{ run_id: string }>(
        "/v1/saves/import",
        portable.body,
      );
      expect(imported.response.status).toBe(201);
      const independentlyReplayed = await clean.client.json<RunSummary>(
        "/v1/runs/" + imported.body.run_id,
      );
      expect(independentlyReplayed.body.state_hash).toBe(expected.state_hash);
      expect(independentlyReplayed.body.state_version).toBe(expected.state_version);
      expect(independentlyReplayed.body.sim_tick).toBe(expected.sim_tick);
    };

    const hard = await createRun(client, "wld_accept_freeze_hard");
    const hardBefore = (await client.json<RunSummary>("/v1/runs/" + hard.runId)).body;
    app.gameDatabase.updateBudgetLimits(hard.runId, {
      maxCalls: 0,
      maxUsdNanos: 1_000_000_000,
      maxTokens: 2_000_000,
    });
    expect(app.gameDatabase.budgetStatus(hard.runId)).toMatchObject({
      hardStopped: true,
      awaitingResume: true,
      waitingForSettlement: false,
    });
    await assertFrozenAndReplay(hard.runId, hard.epoch, hardBefore, "hard stop replay");

    const awaiting = await createRun(client, "wld_accept_freeze_awaiting");
    const awaitingBefore = (await client.json<RunSummary>(
      "/v1/runs/" + awaiting.runId,
    )).body;
    app.gameDatabase.updateBudgetLimits(awaiting.runId, {
      maxCalls: 0,
      maxUsdNanos: 1_000_000_000,
      maxTokens: 2_000_000,
    });
    app.gameDatabase.updateBudgetLimits(awaiting.runId, {
      maxCalls: 5,
      maxUsdNanos: 1_000_000_000,
      maxTokens: 2_000_000,
    });
    expect(app.gameDatabase.budgetStatus(awaiting.runId)).toMatchObject({
      hardStopped: false,
      awaitingResume: true,
      waitingForSettlement: false,
    });
    await assertFrozenAndReplay(
      awaiting.runId,
      awaiting.epoch,
      awaitingBefore,
      "awaiting resume replay",
    );

    const pending = await createRun(client, "wld_accept_freeze_pending");
    const context = await decision(client, pending.runId, pending.epoch, "chr_xiaoqing");
    const authorization = authoritativeReservation(context);
    app.gameDatabase.updateBudgetLimits(pending.runId, {
      maxCalls: 5,
      maxUsdNanos: authorization.reservedUsdNanos,
      maxTokens: 10_000_000,
    });
    expect((await client.put(
      "/v1/runs/" + pending.runId + "/budget/requests/req-accept-freeze-pending",
      {
        schema_version: "cog.v1",
        decision_id: context.decision_id,
        model: "claude-haiku-5-5",
        price_table_version: "anthropic-2026-12-05",
        input_tokens_upper_bound: 1,
        max_output_tokens: 1,
      },
      pending.epoch,
    )).response.status).toBe(200);
    expect(app.gameDatabase.budgetStatus(pending.runId)).toMatchObject({
      hardStopped: false,
      awaitingResume: false,
      waitingForSettlement: true,
    });
    const pendingBefore = (await client.json<RunSummary>(
      "/v1/runs/" + pending.runId,
    )).body;
    await assertFrozenAndReplay(
      pending.runId,
      pending.epoch,
      pendingBefore,
      "pending settlement replay",
    );
  });

  it("acceptance gap: two independently eligible negotiated causes race the last USD hold", async () => {
    const { app, client } = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const permitBound = (body: Record<string, unknown>): number =>
      Number(body["input_tokens_upper_bound"]) * 125 +
      Number(body["max_output_tokens"]) * 500;
    const race = await createRun(client, "wld_accept_two_cause_race");
    const left = await paidDecision(client, race.runId, race.epoch, "chr_xiaoqing");
    const right = await paidDecision(client, race.runId, race.epoch, "chr_azhe");
    expect(left.causeId).not.toBe(right.causeId);
    const leftBody = await negotiatedPermitBody(left.context, left.causeId);
    const rightBody = await negotiatedPermitBody(right.context, right.causeId);
    const maxUsdNanos = Math.max(permitBound(leftBody), permitBound(rightBody));
    app.gameDatabase.updateBudgetLimits(race.runId, {
      maxCalls: 10,
      maxUsdNanos,
      maxTokens: 10_000_000,
    });
    const preRaceSave = await client.post<{ save_id: string }>(
      "/v1/runs/" + race.runId + "/saves",
      { label: "actual pre-race state" },
      race.epoch,
    );
    expect(preRaceSave.response.status).toBe(201);
    const preRace = await client.json<ImportBody>(
      "/v1/saves/" + preRaceSave.body.save_id + "/export?format=portable",
    );
    expect(preRace.response.status).toBe(200);

    const proveSolo = async (actorId: string, suffix: string): Promise<void> => {
      const copy = await startServer({ leaseSeconds: 3_600 });
      const imported = await copy.client.post<{ run_id: string }>(
        "/v1/saves/import",
        preRace.body,
      );
      expect(imported.response.status).toBe(201);
      const claimed = await copy.client.post<{ run_lock_epoch: number }>(
        "/v1/runs/" + imported.body.run_id + "/claim",
        {},
      );
      const lease = await paidDecision(
        copy.client,
        imported.body.run_id,
        claimed.body.run_lock_epoch,
        actorId,
      );
      const body = await negotiatedPermitBody(lease.context, lease.causeId);
      expect(permitBound(body)).toBeLessThanOrEqual(maxUsdNanos);
      copy.app.gameDatabase.updateBudgetLimits(imported.body.run_id, {
        maxCalls: 10,
        maxUsdNanos,
        maxTokens: 10_000_000,
      });
      const admitted = await copy.client.put<BudgetPermitResponse>(
        "/v1/runs/" + imported.body.run_id + "/budget/requests/req-accept-solo-" + suffix,
        body,
        claimed.body.run_lock_epoch,
      );
      expect(admitted.response.status).toBe(200);
      expect(admitted.body.dispatch_authorized).toBe(true);
      expect(copy.app.gameDatabase.budgetRequests(imported.body.run_id)).toHaveLength(1);
    };
    await proveSolo("chr_xiaoqing", "xiaoqing");
    await proveSolo("chr_azhe", "azhe");

    const contenders = await Promise.all([
      client.put<BudgetPermitResponse | ErrorResponse>(
        "/v1/runs/" + race.runId + "/budget/requests/req-accept-race-left",
        leftBody,
        race.epoch,
      ),
      client.put<BudgetPermitResponse | ErrorResponse>(
        "/v1/runs/" + race.runId + "/budget/requests/req-accept-race-right",
        rightBody,
        race.epoch,
      ),
    ]);
    const admitted = contenders.filter((entry) => entry.response.status === 200);
    const refused = contenders.filter((entry) => entry.response.status === 429);
    expect(admitted).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect((admitted[0]?.body as BudgetPermitResponse).dispatch_authorized).toBe(true);
    expectError(refused[0] as JsonResponse<ErrorResponse>, "RATE_LIMITED", 429);
    expect((refused[0]?.body as ErrorResponse).error.budget_failure).toEqual({
      reason: "pending",
      blocked_by: ["usd"],
    });
    expect(app.gameDatabase.budgetRequests(race.runId)).toHaveLength(1);
  });

  it("acceptance gap: an unknown hold survives restart, rewind, takeover, and releases only on late settlement", async () => {
    const first = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(first.client, "wld_accept_unknown_hold_journey");
    const olderSave = await first.client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "before paid hold" },
      epoch,
    );
    expect(olderSave.response.status).toBe(201);
    const issuedOriginal = await decision(first.client, runId, epoch, "chr_xiaoqing");
    const original = resizeStoredDecisionContext(
      first.app,
      runId,
      issuedOriginal.decision_id,
      158_400,
    );
    const baselineUsdNanos = 300_000_000;
    const originalReservedUsdNanos = 100_000_000;
    first.app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 10,
      maxUsdNanos: 500_000_000,
      maxTokens: 10_000_000,
    });
    first.app.gameDatabase.raw.prepare(
      "UPDATE run_budgets SET baseline_usd_nanos = ? WHERE run_id = ?",
    ).run(baselineUsdNanos, runId);
    const originalBody = {
      schema_version: "cog.v1",
      decision_id: original.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
    };
    const originalPath = "/v1/runs/" + runId +
      "/budget/requests/req-accept-unknown-original";
    const permit = await first.client.put<BudgetPermitResponse>(originalPath, originalBody, epoch);
    expect(permit.response.status).toBe(200);
    expect(permit.body.reserved_usd).toBe(0.1);
    expect(first.app.gameDatabase.getBudgetRequest(
      runId,
      "req-accept-unknown-original",
    )).toMatchObject({
      inputTokensUpperBound: 158_400,
      inputPriceNanos: 500,
      reservedUsdNanos: originalReservedUsdNanos,
    });
    expect(first.app.gameDatabase.budgetStatus(runId)).toMatchObject({
      usedCalls: 1,
      settledUsdNanos: baselineUsdNanos,
      reservedUsdNanos: originalReservedUsdNanos,
      availableUsdNanos: 100_000_000,
    });
    const unknownBody = { schema_version: "cog.v1" as const, status: "usage_unknown" as const };
    const unknown = await first.client.put<BudgetSettlementResponse>(
      originalPath + "/settlement",
      unknownBody,
    );
    expect(unknown.response.status).toBe(200);
    expect(unknown.body).toMatchObject({
      status: "usage_unknown",
      actual_usd: null,
      released_usd: 0,
    });
    expect(first.app.gameDatabase.budgetStatus(runId)).toMatchObject({
      settledUsdNanos: baselineUsdNanos,
      reservedUsdNanos: originalReservedUsdNanos,
      availableUsdNanos: 100_000_000,
    });

    const session = first.client.sessionCookie();
    if (session === undefined) throw new Error("Expected owning session.");
    const databasePath = first.databasePath;
    await first.app.close();
    const restarted = await startServer({ leaseSeconds: 3_600 }, databasePath);
    restarted.client.useSessionCookie(session);
    expect(restarted.app.gameDatabase.budgetStatus(runId)).toMatchObject({
      settledUsdNanos: baselineUsdNanos,
      reservedUsdNanos: originalReservedUsdNanos,
      availableUsdNanos: 100_000_000,
    });
    const takeover = await restarted.client.post<{ run_lock_epoch: number }>(
      "/v1/runs/" + runId + "/claim",
      {},
    );
    expect(takeover.response.status).toBe(200);
    expect((await restarted.client.post(
      "/v1/saves/" + olderSave.body.save_id + "/load",
      {},
      takeover.body.run_lock_epoch,
    )).response.status).toBe(200);
    expect(restarted.app.gameDatabase.budgetStatus(runId)).toMatchObject({
      settledUsdNanos: baselineUsdNanos,
      reservedUsdNanos: originalReservedUsdNanos,
      availableUsdNanos: 100_000_000,
    });

    const issuedCompeting = await decision(
      restarted.client,
      runId,
      takeover.body.run_lock_epoch,
      "chr_xiaoqing",
    );
    const competing = resizeStoredDecisionContext(
      restarted.app,
      runId,
      issuedCompeting.decision_id,
      190_400,
    );
    const competingBody = { ...originalBody, decision_id: competing.decision_id };
    const competingPath = "/v1/runs/" + runId +
      "/budget/requests/req-accept-unknown-competing";
    const pending = await restarted.client.put<ErrorResponse>(
      competingPath,
      competingBody,
      takeover.body.run_lock_epoch,
    );
    expectError(pending, "RATE_LIMITED", 429);
    expect(pending.body.error.budget_failure).toEqual({
      reason: "pending",
      blocked_by: ["usd"],
    });
    expect(restarted.app.gameDatabase.budgetRequests(runId)).toHaveLength(1);

    const lateBody = {
      schema_version: "cog.v1" as const,
      status: "settled" as const,
      input_tokens: 80_000,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
    };
    const beforeForeignSettlement = restarted.app.gameDatabase.getBudgetRequest(
      runId,
      "req-accept-unknown-original",
    );
    const otherOwner = new Client(restarted.client.baseUrl);
    const hidden = await otherOwner.put<ErrorResponse>(originalPath + "/settlement", lateBody);
    expectError(hidden, "RUN_NOT_FOUND", 404);
    expect(restarted.app.gameDatabase.getBudgetRequest(
      runId,
      "req-accept-unknown-original",
    )).toEqual(beforeForeignSettlement);

    const late = await restarted.client.put<BudgetSettlementResponse>(
      originalPath + "/settlement",
      lateBody,
    );
    expect(late.response.status).toBe(200);
    expect(late.body).toMatchObject({
      status: "settled",
      actual_usd: 0.04,
      released_usd: 0.06,
    });
    expect(restarted.app.gameDatabase.budgetStatus(runId)).toMatchObject({
      settledUsdNanos: 340_000_000,
      reservedUsdNanos: 0,
      availableUsdNanos: 160_000_000,
    });
    const admitted = await restarted.client.put<BudgetPermitResponse>(
      competingPath,
      competingBody,
      takeover.body.run_lock_epoch,
    );
    expect(admitted.response.status).toBe(200);
    expect(admitted.body.dispatch_authorized).toBe(true);
    expect(admitted.body.reserved_usd).toBe(0.12);
    expect(restarted.app.gameDatabase.budgetStatus(runId)).toMatchObject({
      settledUsdNanos: 340_000_000,
      reservedUsdNanos: 120_000_000,
      availableUsdNanos: 40_000_000,
    });
    expect(restarted.app.gameDatabase.budgetRequests(runId)).toHaveLength(2);
  });

  it("fix3 lifecycle: a zero-cost late settlement releases the complete unknown hold", async () => {
    const first = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(first.client, "wld_fix3_zero_cost_lifecycle");
    const issued = await decision(first.client, runId, epoch, "chr_xiaoqing");
    const context = resizeStoredDecisionContext(first.app, runId, issued.decision_id, 158_400);
    const path = "/v1/runs/" + runId +
      "/budget/requests/req-fix3-zero-cost-lifecycle";
    const permit = await first.client.put<BudgetPermitResponse>(path, {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
    }, epoch);
    expect(permit.response.status).toBe(200);
    expect(permit.body.reserved_usd).toBe(0.1);
    const unknown = await first.client.put<BudgetSettlementResponse>(path + "/settlement", {
      schema_version: "cog.v1",
      status: "usage_unknown",
    });
    expect(unknown.response.status).toBe(200);
    expect(unknown.body).toMatchObject({
      status: "usage_unknown",
      actual_usd: null,
      released_usd: 0,
    });

    const session = first.client.sessionCookie();
    if (session === undefined) throw new Error("Expected owning session.");
    const databasePath = first.databasePath;
    await first.app.close();
    const restarted = await startServer({ leaseSeconds: 3_600 }, databasePath);
    restarted.client.useSessionCookie(session);
    expect(restarted.app.gameDatabase.budgetStatus(runId)).toMatchObject({
      reservedUsdNanos: 100_000_000,
      settledUsdNanos: 0,
    });

    const zeroBody = {
      schema_version: "cog.v1" as const,
      status: "settled" as const,
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
    };
    const settled = await restarted.client.put<BudgetSettlementResponse>(
      path + "/settlement",
      zeroBody,
    );
    expect(settled.response.status).toBe(200);
    expect(settled.body).toMatchObject({
      status: "settled",
      reserved_usd: 0.1,
      actual_usd: 0,
      released_usd: 0.1,
      overrun_usd: 0,
    });
    expect(restarted.app.gameDatabase.budgetStatus(runId)).toMatchObject({
      settledUsdNanos: 0,
      reservedUsdNanos: 0,
      availableUsdNanos: 1_000_000_000,
    });
    const replay = await restarted.client.put<BudgetSettlementResponse>(
      path + "/settlement",
      zeroBody,
    );
    expect(replay.response.status).toBe(200);
    expect(replay.body).toEqual(settled.body);
  });

  it("acceptance gap: original-writer pending, unknown, and backfilled-rate rows survive upgrade", async () => {
    const first = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(first.client, "wld_accept_original_writer_rows");
    const context = await decision(first.client, runId, epoch, "chr_xiaoqing");
    const wireBody = {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
    };
    const ids = [
      "req-accept-old-pending",
      "req-accept-old-unknown",
      "req-accept-old-backfilled",
    ] as const;
    for (const requestId of ids) {
      expect((await first.client.put(
        "/v1/runs/" + runId + "/budget/requests/" + requestId,
        wireBody,
        epoch,
      )).response.status).toBe(200);
    }
    const unknownBody = { schema_version: "cog.v1" as const, status: "usage_unknown" as const };
    const unknownPath = "/v1/runs/" + runId +
      "/budget/requests/req-accept-old-unknown/settlement";
    const originalUnknown = await first.client.put<BudgetSettlementResponse>(
      unknownPath,
      unknownBody,
    );
    expect(originalUnknown.response.status).toBe(200);

    const oldPermitBody = {
      ...wireBody,
      request_variant: "initial",
      retry_of_request_id: null,
    };
    const oldPermitHash = "sha256:" + sha256(canonicalJson(
      oldPermitBody as unknown as CanonicalJsonValue,
    ));
    first.app.gameDatabase.raw.prepare(
      "UPDATE budget_requests SET request_hash = ?, request_json = ?, writer_version = '' " +
      "WHERE run_id = ?",
    ).run(
      oldPermitHash,
      canonicalJson(oldPermitBody as unknown as CanonicalJsonValue),
      runId,
    );
    const oldUnknownBody = {
      ...unknownBody,
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
    };
    first.app.gameDatabase.raw.prepare(
      "UPDATE budget_requests SET settlement_hash = ?, settlement_request_json = NULL " +
      "WHERE run_id = ? AND request_id = ?",
    ).run(
      "sha256:" + sha256(canonicalJson(oldUnknownBody as unknown as CanonicalJsonValue)),
      runId,
      "req-accept-old-unknown",
    );
    first.app.gameDatabase.raw.prepare(
      "UPDATE budget_requests SET price_table_version = 'legacy-private-table', " +
      "input_price_nanos = 100, output_price_nanos = 500, cache_read_price_nanos = 10, " +
      "cache_write_price_nanos = 125, pricing_rate_source = 'pinned', writer_version = '' " +
      "WHERE run_id = ? AND request_id = ?",
    ).run(runId, "req-accept-old-backfilled");

    const session = first.client.sessionCookie();
    if (session === undefined) throw new Error("Expected owning session.");
    const databasePath = first.databasePath;
    await first.app.close();
    const upgraded = await startServer({}, databasePath);
    upgraded.client.useSessionCookie(session);

    const pendingReplay = await upgraded.client.put<BudgetPermitResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-accept-old-pending",
      wireBody,
      epoch,
    );
    expect(pendingReplay.response.status).toBe(200);
    expect(pendingReplay.body.dispatch_authorized).toBe(false);
    const unknownReplay = await upgraded.client.put<BudgetSettlementResponse>(
      unknownPath,
      unknownBody,
    );
    expect(unknownReplay.response.status).toBe(200);
    expect(unknownReplay.body).toEqual(originalUnknown.body);
    expect(upgraded.app.gameDatabase.getBudgetRequest(
      runId,
      "req-accept-old-backfilled",
    )).toMatchObject({
      priceTableVersion: "legacy-private-table",
      inputPriceNanos: 0,
      outputPriceNanos: 0,
      cacheReadPriceNanos: 0,
      cacheWritePriceNanos: 0,
      pricingRateSource: "unverified",
    });
    expect(upgraded.app.gameDatabase.budgetRequests(runId)).toHaveLength(3);
  });

  it("fix2 findings 7 and 8: upgrades the real df089a0 writer fixture without repricing or flattening", async () => {
    const sourcePath = resolve("apps/server/test/fixtures/df089a0-budget-ledger.sqlite");
    const source = new Database(sourcePath, { readonly: true });
    const cachedUnknownRow = source.prepare(
      "SELECT settlement_response_json FROM budget_requests WHERE request_id = ?",
    ).get("req-fixture-unknown") as { settlement_response_json: string } | undefined;
    if (cachedUnknownRow === undefined) throw new Error("Missing cached old-writer settlement.");
    const cachedUnknown = JSON.parse(
      cachedUnknownRow.settlement_response_json,
    ) as BudgetSettlementResponse;
    source.close();
    const directory = await mkdtemp(join(tmpdir(), "cog-old-writer-"));
    const databasePath = join(directory, "df089a0.sqlite");
    await copyFile(
      sourcePath,
      databasePath,
    );
    const upgraded = await startServer({
      clock: { now: () => new Date("2026-12-06T20:50:00.000Z") },
    }, databasePath);
    upgraded.client.useSessionCookie("cog_session=ses_2739f382b74db32c9f28");

    const replayRun = "run_64a369750c74d078c762";
    const pending = upgraded.app.gameDatabase.getBudgetRequest(replayRun, "req-fixture-pending");
    if (pending === undefined) throw new Error("Missing df089a0 pending fixture row.");
    const pendingWire = JSON.parse(pending.requestJson) as Record<string, unknown>;
    delete pendingWire["request_variant"];
    delete pendingWire["retry_of_request_id"];
    pendingWire["input_tokens_upper_bound"] = 1;
    pendingWire["max_output_tokens"] = 1;
    const permitReplay = await upgraded.client.put<BudgetPermitResponse>(
      "/v1/runs/" + replayRun + "/budget/requests/req-fixture-pending",
      pendingWire,
      1,
    );
    expect(permitReplay.response.status).toBe(200);
    // Kills the replay mutant that grants a second paid send right.
    expect(permitReplay.body.dispatch_authorized).toBe(false);
    const unknownReplay = await upgraded.client.put<BudgetSettlementResponse>(
      "/v1/runs/" + replayRun + "/budget/requests/req-fixture-unknown/settlement",
      { schema_version: "cog.v1", status: "usage_unknown" },
    );
    expect(unknownReplay.response.status).toBe(200);
    expect(unknownReplay.body.status).toBe("usage_unknown");
    // Kills the cached-body mutant (including its changed remaining_calls).
    expect(unknownReplay.body).toEqual(cachedUnknown);

    expect(upgraded.app.gameDatabase.getBudgetRequest(
      "run_8346bc40630a40399acf",
      "req-fixture-long-rate",
    )).toMatchObject({
      inputTokensUpperBound: 100_001,
      inputPriceNanos: 100,
      outputPriceNanos: 500,
      pricingRateSource: "historical_table",
    });

    const unpricedSettlement = await upgraded.client.put<BudgetSettlementResponse>(
      "/v1/runs/" + replayRun + "/budget/requests/req-fixture-unpriced/settlement",
      {
        schema_version: "cog.v1",
        status: "settled",
        input_tokens: 10,
        output_tokens: 5,
        cache_read_input_tokens: 0,
        cache_write_input_tokens: 0,
      },
    );
    expect(unpricedSettlement.response.status).toBe(200);
    expect(unpricedSettlement.body.status).toBe("usage_unknown");
    expect(upgraded.app.gameDatabase.getBudgetRequest(
      replayRun,
      "req-fixture-unpriced",
    )).toMatchObject({ pricingRateSource: "unverified", pricingTokenSource: "reported" });

    const baselineRun = "run_8528e93091ab3c8dbec5";
    expect(upgraded.app.gameDatabase.budgetStatus(baselineRun).settledTokens).toBe(30);
    const repaired = upgraded.app.gameDatabase.raw.prepare(
      "SELECT baseline_input_tokens, baseline_output_tokens, usage_baseline_fields_repaired " +
      "FROM run_budgets WHERE run_id = ?",
    ).get(baselineRun) as {
      baseline_input_tokens: number;
      baseline_output_tokens: number;
      usage_baseline_fields_repaired: number;
    };
    expect(repaired).toEqual({
      baseline_input_tokens: 10,
      baseline_output_tokens: 20,
      usage_baseline_fields_repaired: 1,
    });
    expect((await upgraded.client.post(
      "/v1/runs/" + baselineRun + "/usage",
      {
        schema_version: "cog.v1",
        calls: 1,
        input_tokens: 10,
        output_tokens: 20,
        cache_read_input_tokens: 0,
        cache_write_input_tokens: 0,
      },
      1,
    )).response.status).toBe(204);
    expect(upgraded.app.gameDatabase.budgetStatus(baselineRun).settledTokens).toBe(30);

    const runForWorld = (worldId: string): {
      readonly runId: string;
      readonly lockEpoch: number;
      readonly playerId: string;
    } => {
      const rows = upgraded.app.gameDatabase.raw.prepare(
        "SELECT run_id, player_id, lock_epoch, state_json FROM runs",
      ).all() as Array<{
        run_id: string;
        player_id: string;
        lock_epoch: number;
        state_json: string;
      }>;
      const row = rows.find((candidate) =>
        (JSON.parse(candidate.state_json) as EngineState).worldConfig.world_id === worldId);
      if (row === undefined) throw new Error("Missing df089a0 fixture world " + worldId);
      return { runId: row.run_id, lockEpoch: row.lock_epoch, playerId: row.player_id };
    };
    const useOwnerSession = (playerId: string): void => {
      const session = upgraded.app.gameDatabase.raw.prepare(
        "SELECT session_token FROM sessions WHERE player_id = ? ORDER BY created_at LIMIT 1",
      ).get(playerId) as { session_token: string } | undefined;
      if (session === undefined) throw new Error("Missing fixture owner session.");
      upgraded.client.useSessionCookie("cog_session=" + session.session_token);
    };
    const unchangedMirror = {
      schema_version: "cog.v1",
      calls: 1,
      input_tokens: 10,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
    };
    const postingOrders = [
      {
        worldId: "wld_df089a0_fixture_sum_mirror_first",
        key: "mirror-first",
      },
      {
        worldId: "wld_df089a0_fixture_sum_settlement_first",
        key: "settlement-first",
      },
    ] as const;
    for (const scenario of postingOrders) {
      const fixtureRun = runForWorld(scenario.worldId);
      useOwnerSession(fixtureRun.playerId);
      const baselineFields = (): [number, number, number, number] => {
        const row = upgraded.app.gameDatabase.raw.prepare(
          "SELECT baseline_input_tokens, baseline_output_tokens, " +
          "baseline_cache_read_input_tokens, baseline_cache_write_input_tokens " +
          "FROM run_budgets WHERE run_id = ?",
        ).get(fixtureRun.runId) as {
          baseline_input_tokens: number;
          baseline_output_tokens: number;
          baseline_cache_read_input_tokens: number;
          baseline_cache_write_input_tokens: number;
        };
        return [
          row.baseline_input_tokens,
          row.baseline_output_tokens,
          row.baseline_cache_read_input_tokens,
          row.baseline_cache_write_input_tokens,
        ];
      };
      expect(upgraded.app.gameDatabase.budgetStatus(fixtureRun.runId).legacyOverlapUnresolved)
        .toBe(true);
      const pendingReport = await upgraded.client.json<BudgetReport>(
        "/v1/runs/" + fixtureRun.runId + "/budget",
      );
      expect(pendingReport.response.status).toBe(200);
      expect(pendingReport.response.headers.get("x-cog-budget-reconciliation")).toBe("pending");
      expect(pendingReport.body.thresholds).toMatchObject({
        hard_stopped: false,
        awaiting_resume: false,
      });
      const historical = upgraded.app.gameDatabase.budgetRequests(fixtureRun.runId)[0];
      if (historical === undefined) throw new Error("Missing df089a0 reconciliation request.");
      const permitWire = JSON.parse(historical.requestJson) as Record<string, unknown>;
      delete permitWire["request_variant"];
      delete permitWire["retry_of_request_id"];
      const pendingRequestId = "req-fix4-pending-" + scenario.key;
      const refused = await upgraded.client.put<ErrorResponse>(
        "/v1/runs/" + fixtureRun.runId + "/budget/requests/" + pendingRequestId,
        permitWire,
        fixtureRun.lockEpoch,
      );
      expectError(refused, "RATE_LIMITED", 429);
      expect(refused.body.error.violations).toContainEqual(expect.objectContaining({
        path: "/budget/status",
        detail: "pending_reconciliation",
      }));
      expect(upgraded.app.gameDatabase.getBudgetRequest(fixtureRun.runId, pendingRequestId))
        .toBeUndefined();
      expect((await upgraded.client.post(
        "/v1/runs/" + fixtureRun.runId + "/usage",
        unchangedMirror,
        fixtureRun.lockEpoch,
      )).response.status).toBe(204);
      expect(upgraded.app.gameDatabase.budgetStatus(fixtureRun.runId).legacyOverlapUnresolved)
        .toBe(true);
      upgraded.app.gameDatabase.updateBudgetLimits(fixtureRun.runId, {
        maxCalls: 3,
        maxUsdNanos: 500_000_000,
        maxTokens: 2_000_000,
      });
      const resumed = await upgraded.client.post<BudgetLimitsResponse>(
        "/v1/runs/" + fixtureRun.runId + "/budget/resume",
        {},
        fixtureRun.lockEpoch,
      );
      expect(resumed.response.status).toBe(200);
      // The real old writer recorded two distinct sends, so both posting
      // orders preserve the complete legacy mirror as the residual baseline.
      expect(baselineFields()).toEqual([10, 0, 0, 0]);
      expect(upgraded.app.gameDatabase.budgetStatus(fixtureRun.runId)).toMatchObject(
        {
          usedCalls: 2,
          settledUsdNanos: 6_000,
          settledTokens: 20,
          legacyOverlapUnresolved: false,
        },
      );
      const reconciledReport = await upgraded.client.json<BudgetReport>(
        "/v1/runs/" + fixtureRun.runId + "/budget",
      );
      expect(reconciledReport.response.status).toBe(200);
      expect(reconciledReport.response.headers.get("x-cog-budget-reconciliation")).toBeNull();
      expect((upgraded.app.gameDatabase.raw.prepare(
        "SELECT COUNT(*) AS count FROM budget_reconciliations WHERE run_id = ?",
      ).get(fixtureRun.runId) as { count: number }).count).toBe(1);
      const admitted = await upgraded.client.put<BudgetPermitResponse>(
        "/v1/runs/" + fixtureRun.runId + "/budget/requests/req-fix4-within-" + scenario.key,
        permitWire,
        fixtureRun.lockEpoch,
      );
      expect(admitted.response.status).toBe(200);
      expect(admitted.body.dispatch_authorized).toBe(true);
      const beyond = await upgraded.client.put<ErrorResponse>(
        "/v1/runs/" + fixtureRun.runId + "/budget/requests/req-fix4-beyond-" + scenario.key,
        permitWire,
        fixtureRun.lockEpoch,
      );
      expectError(beyond, "RUN_BUDGET_EXHAUSTED", 429);
    }

    await upgraded.app.close();
    const restarted = await startServer({}, databasePath);
    expect(restarted.app.gameDatabase.getBudgetRequest(
      replayRun,
      "req-fixture-unpriced",
    )).toMatchObject({ pricingTokenSource: "reported" });
  });

  it("fix2 finding 11: resume prices the confirmed truncation retry instead of the initial call", async () => {
    const { app, client } = await startServer({ leaseSeconds: 3_600 });
    const { runId, epoch } = await createRun(client, "wld_fix2_resume_truncation");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const initial = authoritativeReservation(context);
    const truncation = authoritativeReservation(context, "truncation_retry");
    expect(truncation.reservedUsdNanos).toBeGreaterThan(initial.reservedUsdNanos);
    const path = "/v1/runs/" + runId + "/budget/requests/req-fix2-resume-parent";
    expect((await client.put(path, {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
    }, epoch)).response.status).toBe(200);
    expect((await client.put(path + "/settlement", {
      schema_version: "cog.v1",
      status: "settled",
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
      receipt: {
        body_digest: "sha256:" + "1".repeat(64),
        provider_response_id: "msg_fix2_resume_max_tokens",
        outcome: "max_tokens",
      },
    })).response.status).toBe(200);
    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 1,
      maxUsdNanos: initial.reservedUsdNanos,
      maxTokens: 10_000_000,
    });
    expect(app.gameDatabase.budgetStatus(runId).hardStopped).toBe(true);
    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 10,
      maxUsdNanos: initial.reservedUsdNanos,
      maxTokens: 10_000_000,
    });
    expect(app.gameDatabase.budgetStatus(runId)).toMatchObject({
      hardStopped: false,
      awaitingResume: true,
    });
    const refused = await client.post<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/resume",
      {},
      epoch,
    );
    expectError(refused, "RUN_BUDGET_EXHAUSTED", 429);
    expect(refused.body.error.budget_failure).toEqual({
      reason: "exhausted",
      blocked_by: ["usd"],
    });
    expect(app.gameDatabase.budgetStatus(runId).awaitingResume).toBe(true);
  });

  it("repair cap resume: double truncation prices the 14,504-token semantic repair", async () => {
    const { app, client } = await startServer({
      semanticAttemptLimit: 3,
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_repair_resume_double_truncation");
    const opened = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const context = resizeStoredDecisionContext(
      app,
      runId,
      opened.context.decision_id,
      11_217,
    );
    const initialId = "req-repair-resume-double-initial";
    const initialPath = "/v1/runs/" + runId + "/budget/requests/" + initialId;
    const initial = await negotiatedPermitBody(context, opened.causeId);
    const initialDispatch = initial["dispatch"] as Record<string, unknown>;
    expect((await client.put(initialPath, initial, epoch)).response.status).toBe(200);
    expect((await client.put(initialPath + "/settlement", {
      schema_version: "cog.v1",
      status: "usage_unknown",
      receipt: {
        body_digest: initialDispatch["body_digest"],
        provider_response_id: "msg_repair_resume_double_initial",
        outcome: "max_tokens",
      },
    })).response.status).toBe(200);

    const truncationId = "req-repair-resume-double-truncation";
    const truncationPath = "/v1/runs/" + runId + "/budget/requests/" + truncationId;
    const truncation = await negotiatedTruncationPermitBody(context, opened.causeId, initialId);
    const truncationDispatch = truncation["dispatch"] as Record<string, unknown>;
    expect((await client.put(truncationPath, truncation, epoch)).response.status).toBe(200);
    expect((await client.put(truncationPath + "/settlement", {
      schema_version: "cog.v1",
      status: "usage_unknown",
      receipt: {
        body_digest: truncationDispatch["body_digest"],
        provider_response_id: "msg_repair_resume_double_terminal",
        outcome: "max_tokens",
      },
    })).response.status).toBe(200);

    const repairBound = await repairPermitBound(context);
    expect(repairBound.inputTokensUpperBound + repairBound.maxOutputTokens).toBe(14_504);
    const committed = app.gameDatabase.budgetStatus(runId);
    const committedTokens = committed.settledTokens + committed.reservedTokens;
    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 2,
      maxUsdNanos: 1_000_000_000,
      maxTokens: committedTokens + 14_200,
    });
    expect(app.gameDatabase.budgetStatus(runId).hardStopped).toBe(true);
    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 10,
      maxUsdNanos: 1_000_000_000,
      maxTokens: committedTokens + 14_200,
    });
    expect(app.gameDatabase.budgetStatus(runId)).toMatchObject({
      hardStopped: false,
      awaitingResume: true,
      availableTokens: 14_200,
    });
    const refused = await client.post<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/resume",
      {},
      epoch,
    );
    expectError(refused, "RUN_BUDGET_EXHAUSTED", 429);
    expect(refused.body.error.budget_failure).toEqual({
      reason: "exhausted",
      blocked_by: ["tokens"],
    });
    expect(app.gameDatabase.budgetStatus(runId).awaitingResume).toBe(true);
  });

  it("repair cap expiry: rejects mismatched proposal identities before stale evidence", async () => {
    let now = Date.parse("2026-12-07T02:30:00.000Z");
    const clock: ServerClock = { now: () => new Date(now) };
    const { app, client } = await startServer({
      clock,
      semanticAttemptLimit: 3,
      leaseSeconds: 1,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_repair_identity_primary");
    const first = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const initialId = "req-repair-identity-initial";
    const initialPath = "/v1/runs/" + runId + "/budget/requests/" + initialId;
    const initial = await negotiatedPermitBody(first.context, first.causeId);
    const initialDispatch = initial["dispatch"] as Record<string, unknown>;
    expect((await client.put(initialPath, initial, epoch)).response.status).toBe(200);
    expect((await client.put(initialPath + "/settlement", {
      schema_version: "cog.v1",
      status: "settled",
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
      receipt: {
        body_digest: initialDispatch["body_digest"],
        provider_response_id: "msg_repair_identity_complete",
        outcome: "complete",
      },
    })).response.status).toBe(200);

    const other = await createRun(client, "wld_repair_identity_other");
    const otherDecision = await paidDecision(
      client,
      other.runId,
      other.epoch,
      "chr_xiaoqing",
    );
    now += 1_001;
    const mismatches: readonly ActionProposal[] = [
      {
        ...proposal(first.context, "prp_repairwrongrun1"),
        run_id: other.runId,
      },
      {
        ...proposal(first.context, "prp_repairwrongdec1"),
        decision_id: otherDecision.context.decision_id,
      },
    ];
    for (const mismatch of mismatches) {
      const refused = await submit(
        client,
        runId,
        epoch,
        first.context,
        mismatch,
      ) as unknown as JsonResponse<ErrorResponse>;
      expectError(refused, "DECISION_NOT_FOUND", 404);
      expect(app.gameDatabase.semanticRepair(runId, first.causeId, 2)).toBeUndefined();
      expect(app.gameDatabase.getDecision(runId, first.context.decision_id)?.status).toBe("open");
    }

    const reopened = await client.json<DecisionContext>(
      "/v1/runs/" + runId + "/decisions",
      {
        method: "POST",
        body: JSON.stringify({
          schema_version: "cog.v1",
          actor_id: "chr_xiaoqing",
          kind: "character_action",
        }),
        headers: {
          "content-type": "application/json",
          "x-run-lock-epoch": String(epoch),
          "x-cog-paid-dispatch": "1",
        },
      },
    );
    expect(reopened.response.status).toBe(201);
    expect(reopened.body.decision_id).not.toBe(first.context.decision_id);
    expect(reopened.response.headers.get("x-cog-cause-id")).toBe(first.causeId);
    expect(app.gameDatabase.semanticRepair(runId, first.causeId, 2)).toBeUndefined();

    const committed = app.gameDatabase.budgetStatus(runId);
    const committedTokens = committed.settledTokens + committed.reservedTokens;
    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 1,
      maxUsdNanos: 1_000_000_000,
      maxTokens: committedTokens + 14_000,
    });
    expect(app.gameDatabase.budgetStatus(runId).hardStopped).toBe(true);
    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 10,
      maxUsdNanos: 1_000_000_000,
      maxTokens: committedTokens + 14_000,
    });
    expect(app.gameDatabase.budgetStatus(runId)).toMatchObject({
      hardStopped: false,
      awaitingResume: true,
      availableTokens: 14_000,
    });
    const resumed = await client.post<BudgetLimitsResponse>(
      "/v1/runs/" + runId + "/budget/resume",
      {},
      epoch,
    );
    expect(resumed.response.status).toBe(200);
    expect(resumed.body.thresholds?.awaiting_resume).toBe(false);
  });

  it("repair cap expiry: rolls back stale evidence when lease closure fails", async () => {
    let now = Date.parse("2026-12-07T02:45:00.000Z");
    const clock: ServerClock = { now: () => new Date(now) };
    const { app, client } = await startServer({
      clock,
      semanticAttemptLimit: 3,
      leaseSeconds: 1,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_repair_expiry_rollback");
    const opened = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const initialId = "req-repair-expiry-rollback-initial";
    const initialPath = "/v1/runs/" + runId + "/budget/requests/" + initialId;
    const initial = await negotiatedPermitBody(opened.context, opened.causeId);
    const initialDispatch = initial["dispatch"] as Record<string, unknown>;
    expect((await client.put(initialPath, initial, epoch)).response.status).toBe(200);
    expect((await client.put(initialPath + "/settlement", {
      schema_version: "cog.v1",
      status: "settled",
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
      receipt: {
        body_digest: initialDispatch["body_digest"],
        provider_response_id: "msg_repair_expiry_rollback_complete",
        outcome: "complete",
      },
    })).response.status).toBe(200);
    now += 1_001;
    app.gameDatabase.raw.exec(`
      CREATE TRIGGER fail_repair_expiry_state_commit
      BEFORE UPDATE OF state_json ON runs
      BEGIN
        SELECT RAISE(FAIL, 'forced repair expiry state failure');
      END;
    `);

    const failed = await submit(
      client,
      runId,
      epoch,
      opened.context,
      proposal(opened.context, "prp_repairrollback01"),
    ) as unknown as JsonResponse<ErrorResponse>;
    expectError(failed, "INTERNAL", 500);
    expect(app.gameDatabase.semanticRepair(runId, opened.causeId, 2)).toBeUndefined();
    expect(app.gameDatabase.getDecision(runId, opened.context.decision_id)?.status).toBe("open");
    expect(app.gameDatabase.openDecisions(runId).map((entry) => entry.decisionId))
      .toContain(opened.context.decision_id);
  });

  it("repair cap resume: reopened lease plans from its durable cause", async () => {
    let now = Date.parse("2026-12-07T02:50:00.000Z");
    const clock: ServerClock = { now: () => new Date(now) };
    const { app, client } = await startServer({
      clock,
      semanticAttemptLimit: 3,
      leaseSeconds: 1,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_repair_resume_reopened_invalid");
    const first = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const initialId = "req-repair-resume-reopened-invalid";
    const initialPath = "/v1/runs/" + runId + "/budget/requests/" + initialId;
    const initial = await negotiatedPermitBody(first.context, first.causeId);
    const initialDispatch = initial["dispatch"] as Record<string, unknown>;
    expect((await client.put(initialPath, initial, epoch)).response.status).toBe(200);
    expect((await client.put(initialPath + "/settlement", {
      schema_version: "cog.v1",
      status: "usage_unknown",
      receipt: {
        body_digest: initialDispatch["body_digest"],
        provider_response_id: "msg_repair_resume_expired_invalid",
        outcome: "invalid_output",
      },
    })).response.status).toBe(200);
    now += 1_001;
    const reopened = await client.json<DecisionContext>(
      "/v1/runs/" + runId + "/decisions",
      {
        method: "POST",
        body: JSON.stringify({
          schema_version: "cog.v1",
          actor_id: "chr_xiaoqing",
          kind: "character_action",
        }),
        headers: {
          "content-type": "application/json",
          "x-run-lock-epoch": String(epoch),
          "x-cog-paid-dispatch": "1",
        },
      },
    );
    expect(reopened.response.status).toBe(201);
    expect(reopened.body.decision_id).not.toBe(first.context.decision_id);
    expect(reopened.response.headers.get("x-cog-cause-id")).toBe(first.causeId);
    const repairBound = await repairPermitBound(reopened.body);
    expect(repairBound.inputTokensUpperBound + repairBound.maxOutputTokens).toBeGreaterThan(14_000);

    const committed = app.gameDatabase.budgetStatus(runId);
    const committedTokens = committed.settledTokens + committed.reservedTokens;
    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 1,
      maxUsdNanos: 1_000_000_000,
      maxTokens: committedTokens + 14_000,
    });
    expect(app.gameDatabase.budgetStatus(runId).hardStopped).toBe(true);
    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 10,
      maxUsdNanos: 1_000_000_000,
      maxTokens: committedTokens + 14_000,
    });
    expect(app.gameDatabase.budgetStatus(runId)).toMatchObject({
      hardStopped: false,
      awaitingResume: true,
      availableTokens: 14_000,
    });
    const refused = await client.post<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/resume",
      {},
      epoch,
    );
    expectError(refused, "RUN_BUDGET_EXHAUSTED", 429);
    expect(refused.body.error.budget_failure?.blocked_by).toEqual(["tokens"]);
  });

  it("repair cap resume: a complete-settled expired proposal prices the reopened stale repair", async () => {
    let now = Date.parse("2026-12-07T03:00:00.000Z");
    const clock: ServerClock = { now: () => new Date(now) };
    const { app, client } = await startServer({
      clock,
      semanticAttemptLimit: 3,
      leaseSeconds: 1,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_repair_resume_reopened_lease");
    const first = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const initialId = "req-repair-resume-expired-initial";
    const initialPath = "/v1/runs/" + runId + "/budget/requests/" + initialId;
    const initial = await negotiatedPermitBody(first.context, first.causeId);
    const initialDispatch = initial["dispatch"] as Record<string, unknown>;
    expect((await client.put(initialPath, initial, epoch)).response.status).toBe(200);
    expect((await client.put(initialPath + "/settlement", {
      schema_version: "cog.v1",
      status: "settled",
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
      receipt: {
        body_digest: initialDispatch["body_digest"],
        provider_response_id: "msg_repair_resume_expired_complete",
        outcome: "complete",
      },
    })).response.status).toBe(200);
    now += 1_001;
    const expiredProposal = await submit(
      client,
      runId,
      epoch,
      first.context,
      proposal(first.context, "prp_repairexpired01"),
    ) as unknown as JsonResponse<ErrorResponse>;
    expectError(expiredProposal, "DECISION_EXPIRED", 410);
    expect(app.gameDatabase.semanticRepair(runId, first.causeId, 2)).toEqual({
      kind: "stale",
      details: [expiredProposal.body.error.message],
    });
    const reopened = await client.json<DecisionContext>(
      "/v1/runs/" + runId + "/decisions",
      {
        method: "POST",
        body: JSON.stringify({
          schema_version: "cog.v1",
          actor_id: "chr_xiaoqing",
          kind: "character_action",
        }),
        headers: {
          "content-type": "application/json",
          "x-run-lock-epoch": String(epoch),
          "x-cog-paid-dispatch": "1",
        },
      },
    );
    expect(reopened.response.status).toBe(201);
    expect(reopened.body.decision_id).not.toBe(first.context.decision_id);
    expect(reopened.response.headers.get("x-cog-cause-id")).toBe(first.causeId);
    const repairBound = await repairPermitBound(reopened.body);
    expect(repairBound.inputTokensUpperBound + repairBound.maxOutputTokens).toBeGreaterThan(14_000);

    const committed = app.gameDatabase.budgetStatus(runId);
    const committedTokens = committed.settledTokens + committed.reservedTokens;
    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 1,
      maxUsdNanos: 1_000_000_000,
      maxTokens: committedTokens + 14_000,
    });
    expect(app.gameDatabase.budgetStatus(runId).hardStopped).toBe(true);
    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 10,
      maxUsdNanos: 1_000_000_000,
      maxTokens: committedTokens + 14_000,
    });
    expect(app.gameDatabase.budgetStatus(runId)).toMatchObject({
      hardStopped: false,
      awaitingResume: true,
      availableTokens: 14_000,
    });
    const refused = await client.post<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/resume",
      {},
      epoch,
    );
    expectError(refused, "RUN_BUDGET_EXHAUSTED", 429);
    expect(refused.body.error.budget_failure?.blocked_by).toEqual(["tokens"]);
  });

  it("repair cap resume: excludes a historical decision after its fallback resolves the cause", async () => {
    const { app, client } = await startServer({
      semanticAttemptLimit: 3,
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_repair_resume_resolved_fallback");
    const opened = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const initialId = "req-repair-resume-fallback-initial";
    const initialPath = "/v1/runs/" + runId + "/budget/requests/" + initialId;
    const initial = await negotiatedPermitBody(opened.context, opened.causeId);
    const initialDispatch = initial["dispatch"] as Record<string, unknown>;
    expect(
      (initial["input_tokens_upper_bound"] as number) +
      (initial["max_output_tokens"] as number),
    ).toBe(13_480);
    expect((await client.put(initialPath, initial, epoch)).response.status).toBe(200);
    expect((await client.put(initialPath + "/settlement", {
      schema_version: "cog.v1",
      status: "settled",
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
      receipt: {
        body_digest: initialDispatch["body_digest"],
        provider_response_id: "msg_repair_resume_fallback_invalid",
        outcome: "invalid_output",
      },
    })).response.status).toBe(200);
    const abandoned = await client.post<CommitResult>(
      "/v1/runs/" + runId + "/decisions/" + opened.context.decision_id + "/abandon",
      { schema_version: "cog.v1", reason: "refused", attempts_used: 1 },
      epoch,
    );
    expect(abandoned.response.status).toBe(200);
    expect(app.gameDatabase.openDecisions(runId)).toHaveLength(0);
    expect(app.gameDatabase.getDecision(runId, opened.context.decision_id)).toMatchObject({
      status: "resolved",
      outcome: "fallback",
    });

    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 1,
      maxUsdNanos: 1_000_000_000,
      maxTokens: 13_512,
    });
    expect(app.gameDatabase.budgetStatus(runId).hardStopped).toBe(true);
    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 10,
      maxUsdNanos: 1_000_000_000,
      maxTokens: 13_512,
    });
    expect(app.gameDatabase.budgetStatus(runId)).toMatchObject({
      hardStopped: false,
      awaitingResume: true,
      availableTokens: 13_512,
    });
    const resumed = await client.post<BudgetLimitsResponse>(
      "/v1/runs/" + runId + "/budget/resume",
      {},
      epoch,
    );
    expect(resumed.response.status).toBe(200);
    expect(resumed.body.thresholds?.awaiting_resume).toBe(false);
  });

  it("repair cap resume: proposal failure arriving before settlement is durable", async () => {
    const { app, client } = await startServer({
      semanticAttemptLimit: 3,
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_repair_resume_delayed_rules");
    const opened = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const initialId = "req-repair-resume-delayed-initial";
    const initialPath = "/v1/runs/" + runId + "/budget/requests/" + initialId;
    const initial = await negotiatedPermitBody(opened.context, opened.causeId);
    const initialDispatch = initial["dispatch"] as Record<string, unknown>;
    expect((await client.put(initialPath, initial, epoch)).response.status).toBe(200);

    const invalidRules = await submit(
      client,
      runId,
      epoch,
      opened.context,
      proposal(opened.context, "prp_repairdelayed001", waitOutput(0)),
    ) as unknown as JsonResponse<ErrorResponse>;
    expectError(invalidRules, "ILLEGAL_ACTION", 422);
    const ruleDetails = invalidRules.body.error.violations.map((violation) => violation.detail);
    expect(ruleDetails.length).toBeGreaterThan(0);
    expect(app.gameDatabase.semanticRepair(runId, opened.causeId, 2)).toEqual({
      kind: "rules",
      details: ruleDetails,
    });

    expect((await client.put(initialPath + "/settlement", {
      schema_version: "cog.v1",
      status: "settled",
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
      receipt: {
        body_digest: initialDispatch["body_digest"],
        provider_response_id: "msg_repair_resume_delayed_complete",
        outcome: "complete",
      },
    })).response.status).toBe(200);
    const repairBound = await repairPermitBound(opened.context);
    expect(repairBound.inputTokensUpperBound + repairBound.maxOutputTokens).toBeGreaterThan(14_000);
    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 1,
      maxUsdNanos: 1_000_000_000,
      maxTokens: 14_000,
    });
    expect(app.gameDatabase.budgetStatus(runId).hardStopped).toBe(true);
    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 10,
      maxUsdNanos: 1_000_000_000,
      maxTokens: 14_000,
    });
    expect(app.gameDatabase.budgetStatus(runId)).toMatchObject({
      hardStopped: false,
      awaitingResume: true,
      availableTokens: 14_000,
    });
    const refused = await client.post<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/resume",
      {},
      epoch,
    );
    expectError(refused, "RUN_BUDGET_EXHAUSTED", 429);
    expect(refused.body.error.budget_failure?.blocked_by).toEqual(["tokens"]);
  });

  it("fix4 finding 7: resume treats a refused provider retry as terminal", async () => {
    const { app, client } = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_fix3_resume_provider_retry");
    const opened = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const initialBody = await negotiatedPermitBody(opened.context, opened.causeId);
    const initialDispatch = initialBody["dispatch"] as Record<string, unknown>;
    const initialId = "req-fix3-resume-initial";
    const initialPath = "/v1/runs/" + runId + "/budget/requests/" + initialId;
    expect((await client.put(initialPath, initialBody, epoch)).response.status).toBe(200);
    expect((await client.put(initialPath + "/settlement", {
      schema_version: "cog.v1",
      status: "settled",
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
      receipt: {
        body_digest: initialDispatch["body_digest"],
        provider_response_id: "msg_fix3_resume_max_tokens",
        outcome: "max_tokens",
      },
    })).response.status).toBe(200);

    const initialRequest = buildAnthropicRequest(opened.context);
    const truncationRequest = {
      ...initialRequest,
      max_tokens: initialRequest.max_tokens * 2,
      messages: [
        ...initialRequest.messages,
        { role: "user" as const, content: TRUNCATION_REPAIR },
      ],
    };
    const frozenTruncation = await freezeAnthropicRequest(truncationRequest);
    const truncationId = "req-fix3-resume-truncation";
    const truncationPath = "/v1/runs/" + runId + "/budget/requests/" + truncationId;
    const truncationBody = {
      ...initialBody,
      request_variant: "truncation_retry",
      retry_of_request_id: initialId,
      dispatch: {
        ...initialDispatch,
        transport_order: 2,
        body_digest: frozenTruncation.body_digest,
      },
      input_tokens_upper_bound: frozenTruncation.body_byte_length + 4_096,
      max_output_tokens: truncationRequest.max_tokens,
    };
    expect((await client.put(truncationPath, truncationBody, epoch)).response.status).toBe(200);
    expect((await client.put(truncationPath + "/settlement", {
      schema_version: "cog.v1",
      status: "settled",
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
      receipt: {
        body_digest: frozenTruncation.body_digest,
        provider_response_id: "msg_fix3_resume_rate_limited",
        outcome: "rate_limited",
      },
    })).response.status).toBe(200);

    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 2,
      maxUsdNanos: 1_000_000_000,
      maxTokens: 10_000_000,
    });
    expect(app.gameDatabase.budgetStatus(runId).hardStopped).toBe(true);
    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 10,
      maxUsdNanos: 1_000_000_000,
      maxTokens: 10_000_000,
    });
    expect(app.gameDatabase.budgetStatus(runId).awaitingResume).toBe(true);
    const resumed = await client.post<BudgetLimitsResponse>(
      "/v1/runs/" + runId + "/budget/resume",
      {},
      epoch,
    );
    expect(resumed.response.status).toBe(200);
    expect(resumed.body.thresholds?.awaiting_resume).toBe(false);

    const providerRetry = await client.put<BudgetPermitResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-fix3-resume-provider-retry",
      {
        ...truncationBody,
        request_variant: "provider_retry",
        retry_of_request_id: truncationId,
        dispatch: {
          ...(truncationBody.dispatch as Record<string, unknown>),
          transport_order: 3,
        },
      },
      epoch,
    );
    expect(providerRetry.response.status).toBe(200);
    expect(providerRetry.body.authorization).toMatchObject({
      request_variant: "provider_retry",
      retry_of_request_id: truncationId,
      input_tokens_upper_bound: frozenTruncation.body_byte_length + 4_096,
      max_output_tokens: truncationRequest.max_tokens,
      dispatch: {
        body_digest: frozenTruncation.body_digest,
        transport_order: 3,
      },
    });
    expect((await client.put(
      "/v1/runs/" + runId + "/budget/requests/req-fix3-resume-provider-retry/settlement",
      {
        schema_version: "cog.v1",
        status: "settled",
        input_tokens: 0,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_write_input_tokens: 0,
        receipt: {
          body_digest: frozenTruncation.body_digest,
          provider_response_id: "msg_fix4_resume_refused",
          outcome: "refused",
        },
      },
    )).response.status).toBe(200);
    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 3,
      maxUsdNanos: 1_000_000_000,
      maxTokens: 10_000_000,
    });
    expect(app.gameDatabase.budgetStatus(runId).hardStopped).toBe(true);
    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 10,
      maxUsdNanos: 1_000_000_000,
      maxTokens: 10_000_000,
    });
    expect(app.gameDatabase.budgetStatus(runId).awaitingResume).toBe(true);
    const resumedAfterRefusal = await client.post<BudgetLimitsResponse>(
      "/v1/runs/" + runId + "/budget/resume",
      {},
      epoch,
    );
    expect(resumedAfterRefusal.response.status).toBe(200);
    expect(resumedAfterRefusal.body.thresholds?.awaiting_resume).toBe(false);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(3);
  });

  it("fix5 finding 7: resume plans from the latest refused semantic attempt", async () => {
    const { app, client } = await startServer({
      semanticAttemptLimit: 3,
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_fix5_resume_semantic_refusal");
    const { context, causeId } = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const initialBody = await negotiatedPermitBody(context, causeId);
    const initialDispatch = initialBody["dispatch"] as Record<string, unknown>;
    const initialPath = "/v1/runs/" + runId +
      "/budget/requests/req-fix5-resume-semantic-initial";
    expect((await client.put(initialPath, initialBody, epoch)).response.status).toBe(200);
    expect((await client.put(initialPath + "/settlement", {
      schema_version: "cog.v1",
      status: "settled",
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
      receipt: {
        body_digest: initialDispatch["body_digest"],
        provider_response_id: "msg_fix5_resume_invalid_output",
        outcome: "invalid_output",
      },
    })).response.status).toBe(200);

    const repairRequest = buildAnthropicRequest(context, {
      kind: "format",
      details: ["上次輸出未能完整解析，請只回傳符合格式的內容。"],
    });
    const frozenRepair = await freezeAnthropicRequest(repairRequest);
    const repairBound = await repairPermitBound(context);
    const repairId = "req-fix5-resume-semantic-repair";
    const repair = await new B72ApiClientPath(
      client,
      runId,
      epoch,
      ANTHROPIC_REPAIR_BOUND_VERSION,
    )
      .acquireBudgetPermit(b72PermitRequest(
        repairId,
        context,
        causeId,
        frozenRepair.body_digest,
        frozenRepair.body_byte_length,
        repairBound.inputTokensUpperBound,
        repairRequest.max_tokens,
      ));
    expect(repair.response.status).toBe(200);
    expect((await client.put(
      "/v1/runs/" + runId + "/budget/requests/" + repairId + "/settlement",
      {
        schema_version: "cog.v1",
        status: "settled",
        input_tokens: 0,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_write_input_tokens: 0,
        receipt: {
          body_digest: frozenRepair.body_digest,
          provider_response_id: "msg_fix5_resume_semantic_refused",
          outcome: "refused",
        },
      },
    )).response.status).toBe(200);

    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 2,
      maxUsdNanos: 1_000_000_000,
      maxTokens: 200,
    });
    expect(app.gameDatabase.budgetStatus(runId)).toMatchObject({
      hardStopped: true,
      awaitingResume: true,
    });
    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 10,
      maxUsdNanos: 1_000_000_000,
      maxTokens: 200,
    });
    expect(app.gameDatabase.budgetStatus(runId)).toMatchObject({
      hardStopped: false,
      awaitingResume: true,
      availableTokens: 200,
    });
    const resumed = await client.post<BudgetLimitsResponse>(
      "/v1/runs/" + runId + "/budget/resume",
      {},
      epoch,
    );
    expect(resumed.response.status).toBe(200);
    expect(resumed.body.thresholds?.awaiting_resume).toBe(false);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(2);
  });

  it("fix2 finding 9: legacy truncation limits are scoped to each initial request family", async () => {
    const { app, client } = await startServer({
      leaseSeconds: 3_600,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_fix2_legacy_retry_families");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const base = {
      schema_version: "cog.v1",
      decision_id: context.decision_id,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
    };
    for (const suffix of ["left", "right"] as const) {
      const parentId = "req-fix2-family-" + suffix;
      const parentPath = "/v1/runs/" + runId + "/budget/requests/" + parentId;
      expect((await client.put(parentPath, base, epoch)).response.status).toBe(200);
      expect((await client.put(parentPath + "/settlement", {
        schema_version: "cog.v1",
        status: "settled",
        input_tokens: 0,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_write_input_tokens: 0,
        receipt: {
          body_digest: "sha256:" + (suffix === "left" ? "2" : "3").repeat(64),
          provider_response_id: "msg_fix2_family_" + suffix,
          outcome: "max_tokens",
        },
      })).response.status).toBe(200);
      const child = await client.put<BudgetPermitResponse>(
        "/v1/runs/" + runId + "/budget/requests/req-fix2-family-child-" + suffix,
        {
          ...base,
          request_variant: "truncation_retry",
          retry_of_request_id: parentId,
        },
        epoch,
      );
      expect(child.response.status).toBe(200);
    }
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(4);
  });

  it("fix2 finding 4: a claimed lease expires during hard stop without losing its ledger row", async () => {
    let now = Date.parse("2026-12-07T00:00:00.000Z");
    const clock: ServerClock = { now: () => new Date(now) };
    const { app, client } = await startServer({ clock, leaseSeconds: 1 });
    const { runId, epoch } = await createRun(client, "wld_fix2_expired_claimed_lease");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    expect((await client.put(
      "/v1/runs/" + runId + "/budget/requests/req-fix2-expired-claimed",
      {
        schema_version: "cog.v1",
        decision_id: context.decision_id,
        model: "claude-haiku-5-5",
        price_table_version: "anthropic-2026-12-05",
        input_tokens_upper_bound: 1,
        max_output_tokens: 1,
      },
      epoch,
    )).response.status).toBe(200);
    app.gameDatabase.updateBudgetLimits(runId, {
      maxCalls: 1,
      maxUsdNanos: 1_000_000_000,
      maxTokens: 10_000_000,
    });
    expect(app.gameDatabase.budgetStatus(runId).hardStopped).toBe(true);
    now += 1_001;
    const expired = await client.post<unknown>(
      "/v1/runs/" + runId + "/decisions",
      {
        schema_version: "cog.v1",
        actor_id: "chr_xiaoqing",
        kind: "character_action",
      },
      epoch,
    );
    expect(expired.response.status).toBe(204);
    expect(app.gameDatabase.getOpenDecision(runId, "chr_xiaoqing")).toBeUndefined();
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(1);
    expect(app.gameDatabase.getBudgetRequest(
      runId,
      "req-fix2-expired-claimed",
    )?.state).toBe("reserved");
  });

  it("fix2 finding 10: lease expiry is sampled inside the reservation transaction", async () => {
    let now = Date.parse("2026-12-07T01:00:00.000Z");
    const clock: ServerClock = { now: () => new Date(now) };
    const { app, client } = await startServer({ clock, leaseSeconds: 1 });
    const { runId, epoch } = await createRun(client, "wld_fix2_deferred_reservation_clock");
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
    const original = app.gameDatabase.reserveBudget.bind(app.gameDatabase);
    Object.defineProperty(app.gameDatabase, "reserveBudget", {
      configurable: true,
      value: (...args: Parameters<typeof original>): ReturnType<typeof original> => {
        now += 1_001;
        return original(...args);
      },
    });
    const refused = await client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-fix2-deferred-clock",
      {
        schema_version: "cog.v1",
        decision_id: context.decision_id,
        model: "claude-haiku-5-5",
        price_table_version: "anthropic-2026-12-05",
        input_tokens_upper_bound: 1,
        max_output_tokens: 1,
      },
      epoch,
    );
    expectError(refused, "DECISION_EXPIRED", 410);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(0);
  });

  it("fix2 finding 12: escaped USD key uses the exact decimal lexeme", async () => {
    const { app, client } = await startServer();
    const { runId, epoch } = await createRun(client, "wld_fix2_escaped_usd_key");
    const updated = await client.json<BudgetLimitsResponse>(
      "/v1/runs/" + runId + "/budget/limits",
      {
        method: "PUT",
        body: "{\"schema_version\":\"cog.v1\",\"max_calls\":5," +
          "\"max_\\u0075sd\":0.0000000074999999999999999999,\"max_tokens\":2000000}",
        headers: {
          "content-type": "application/json",
          "x-run-lock-epoch": String(epoch),
        },
      },
    );
    expect(updated.response.status).toBe(200);
    expect(updated.body.limits.usd).toBe(0.000000007);
    expect(app.gameDatabase.budgetStatus(runId).maxUsdNanos).toBe(7);
  });

  it("cross-review finding 3: a rewound source event keeps its first cause identity and allowance", async () => {
    const { app, client } = await startServer({
      leaseSeconds: 3_600,
      maxModelCalls: 1,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_cross_rewound_cause_identity");
    queueDramatic(app, runId, "chr_xiaoqing");
    const beforeLease = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "same source before lease" },
      epoch,
    );
    const first = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    expect((await client.put(
      "/v1/runs/" + runId + "/budget/requests/req-cross-timeline-first",
      await negotiatedPermitBody(first.context, first.causeId),
      epoch,
    )).response.status).toBe(200);
    expect((await client.post(
      "/v1/saves/" + beforeLease.body.save_id + "/load",
      {},
      epoch,
    )).response.status).toBe(200);
    const second = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    expect(second.context.trigger).toEqual(first.context.trigger);
    expect(second.causeId).toBe(first.causeId);
    const rejected = await client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-cross-timeline-second",
      await negotiatedPermitBody(second.context, second.causeId),
      epoch,
    );
    expect(rejected.response.status).toBe(409);
    expect(rejected.body.error.code).toBe("ATTEMPTS_EXHAUSTED");
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(1);
  });

  it("fix5 finding 3: restoring save A after identical event B restores A's origin", async () => {
    const { app, client } = await startServer({
      leaseSeconds: 3_600,
      maxModelCalls: 1,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_fix5_restore_occurrence_origin");
    const beforeA = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "before occurrence A" },
      epoch,
    );
    expect(beforeA.response.status).toBe(201);

    queueDramatic(app, runId, "chr_xiaoqing", "addressed", undefined, "chr_azhe");
    const saveWithA = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "contains occurrence A" },
      epoch,
    );
    expect(saveWithA.response.status).toBe(201);
    const firstA = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    expect((await client.put(
      "/v1/runs/" + runId + "/budget/requests/req-fix5-origin-a",
      await negotiatedPermitBody(firstA.context, firstA.causeId),
      epoch,
    )).response.status).toBe(200);

    expect((await client.post(
      "/v1/saves/" + beforeA.body.save_id + "/load",
      {},
      epoch,
    )).response.status).toBe(200);
    queueDramatic(app, runId, "chr_xiaoqing", "addressed", undefined, "chr_azhe");
    const occurrenceB = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    expect(occurrenceB.context.trigger).toEqual(firstA.context.trigger);
    expect(occurrenceB.causeId).not.toBe(firstA.causeId);

    expect((await client.post(
      "/v1/saves/" + saveWithA.body.save_id + "/load",
      {},
      epoch,
    )).response.status).toBe(200);
    const restoredA = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    expect(restoredA.context.trigger).toEqual(firstA.context.trigger);
    expect(restoredA.causeId).toBe(firstA.causeId);
    expect(restoredA.causeId).not.toBe(occurrenceB.causeId);
    const duplicate = await client.put<ErrorResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-fix5-origin-a-duplicate",
      await negotiatedPermitBody(restoredA.context, restoredA.causeId),
      epoch,
    );
    expectError(duplicate, "ATTEMPTS_EXHAUSTED", 409);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(1);
  });

  it("fix4 finding 6: identical post-rewind events receive distinct cause identities", async () => {
    const { app, client } = await startServer({
      leaseSeconds: 3_600,
      maxModelCalls: 1,
      budgetLimits: { maxCalls: 10, maxUsd: 1, maxTokens: 10_000_000 },
    });
    const { runId, epoch } = await createRun(client, "wld_fix3_distinct_rewind_chains");
    const beforeEvent = await client.post<{ save_id: string }>(
      "/v1/runs/" + runId + "/saves",
      { label: "before either event occurrence" },
      epoch,
    );
    expect(beforeEvent.response.status).toBe(201);

    queueDramatic(app, runId, "chr_xiaoqing", "addressed", undefined, "chr_azhe");
    const first = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    const firstPermit = await client.put<BudgetPermitResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-fix3-chain-first",
      await negotiatedPermitBody(first.context, first.causeId),
      epoch,
    );
    expect(firstPermit.response.status).toBe(200);

    expect((await client.post(
      "/v1/saves/" + beforeEvent.body.save_id + "/load",
      {},
      epoch,
    )).response.status).toBe(200);
    queueDramatic(app, runId, "chr_xiaoqing", "addressed", undefined, "chr_azhe");
    const second = await paidDecision(client, runId, epoch, "chr_xiaoqing");
    expect(second.context.trigger).toEqual(first.context.trigger);
    expect(app.gameDatabase.getDecision(runId, second.context.decision_id)?.sourceEvent)
      .toEqual(app.gameDatabase.getDecision(runId, first.context.decision_id)?.sourceEvent);
    // The restored branch committed the same event bytes at the same sequence,
    // but it is a new occurrence and therefore has a new committing branch.
    expect(second.causeId).not.toBe(first.causeId);
    const secondPermit = await client.put<BudgetPermitResponse>(
      "/v1/runs/" + runId + "/budget/requests/req-fix3-chain-second",
      await negotiatedPermitBody(second.context, second.causeId),
      epoch,
    );
    expect(secondPermit.response.status).toBe(200);
    expect(secondPermit.body.dispatch_authorized).toBe(true);
    expect(app.gameDatabase.budgetRequests(runId)).toHaveLength(2);
  });
});
