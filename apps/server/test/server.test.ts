import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type {
  ActionProposal,
  CommitResult,
  DecisionContext,
  ErrorCode,
  ErrorResponse,
  ModelOutput,
  PendingDecision,
  SaveSnapshot,
  WorldConfig,
} from "@cog/contracts";
import {
  BUILT_IN_PROFILES,
  BUILT_IN_WORLD_CONFIG,
  EMPTY_EVENT_CHAIN_HASH,
  SeededRng,
  apply,
  issueDecision,
  nextEventChainHash,
  withStateHash,
  type CanonicalJsonValue,
  type EngineState,
  type WorldState,
} from "@cog/engine";

import { createServer, type CogServer, type ServerClock, type ServerOptions } from "../src/index.js";

interface JsonResponse<T> {
  readonly response: Response;
  readonly body: T;
}

class Client {
  private cookie: string | undefined;

  constructor(readonly baseUrl: string) {}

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

async function decision(client: Client, runId: string, epoch: number, actorId: string): Promise<DecisionContext> {
  const opened = await client.post<DecisionContext>("/v1/runs/" + runId + "/decisions", {
    schema_version: "cog.v1",
    actor_id: actorId,
    kind: "character_action",
  }, epoch);
  expect(opened.response.status).toBe(201);
  return opened.body;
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

function queueAddressed(
  app: CogServer,
  runId: string,
  sourceEventId: string,
): PendingDecision {
  const base = storedState(app, runId);
  const trigger: PendingDecision = {
    actor_id: "chr_xiaoqing",
    reason: "addressed",
    source_event_id: sourceEventId,
    not_before_tick: base.world.sim_tick,
  };
  const queued = withStateHash({ ...base, pendingDecisions: [trigger] });
  app.gameDatabase.commitState(
    runId,
    queued,
    base.events.length,
    base.memories.length,
  );
  return trigger;
}

describe("Milestone 3 HTTP API", () => {
  it("serves every endpoint on its happy path with contract-valid payloads", async () => {
    const { app, client } = await startServer();
    const { runId, epoch } = await createRun(client);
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
    expect(abandoned.body.events.every((event) => event.source === "fallback")).toBe(true);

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
    const imported = await client.post<{ run_id: string; save_id: string; state_hash: string }>("/v1/saves/import", exported.body);
    expect(imported.response.status).toBe(201);
    expect(imported.body.run_id).not.toBe(runId);
    expect(imported.body.state_hash).toBe(exported.body.state.state_hash);
    const importedClaim = await client.post<{ run_lock_epoch: number }>("/v1/runs/" + imported.body.run_id + "/claim", {});
    const importedContext = await decision(
      client,
      imported.body.run_id,
      importedClaim.body.run_lock_epoch,
      "chr_azhe",
    );
    expect(importedContext.run_id).toBe(imported.body.run_id);
    const importedEvents = await client.json<{ events: Array<{ run_id: string }> }>(
      "/v1/runs/" + imported.body.run_id + "/events?after_seq=0&limit=50",
    );
    expect(importedEvents.body.events.every((event) => event.run_id === imported.body.run_id)).toBe(true);
    const loadedImport = await client.post(
      "/v1/saves/" + imported.body.save_id + "/load",
      {},
      importedClaim.body.run_lock_epoch,
    );
    expect(loadedImport.response.status).toBe(200);
  });

  it("enforces ownership, run epochs, and request schemas with specified statuses", async () => {
    const { client } = await startServer();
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
    const trigger = queueAddressed(app, runId, "evt_999998");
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
    const trigger = queueAddressed(app, runId, "evt_999997");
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
    const trigger = queueAddressed(app, runId, "evt_999996");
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
    const context = await decision(client, runId, epoch, "chr_xiaoqing");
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
    expect(app.gameDatabase.eventCount(runId)).toBe(responses[0]?.body.events.length);
    const events = await client.json<{ events: unknown[] }>("/v1/runs/" + runId + "/events?after_seq=0&limit=50");
    expect(events.body.events).toHaveLength(responses[0]?.body.events.length ?? 0);

    const changed = structuredClone(body);
    changed.output.intent = "改成另一個內容";
    const conflict = await submit(client, runId, epoch, context, changed);
    expectError(conflict as unknown as JsonResponse<ErrorResponse>, "IDEMPOTENCY_CONFLICT", 409);
  });

  it("guards load ownership and epoch while invalidating post-save leases and proposal replays", async () => {
    const { client } = await startServer();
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

    const afterLoadAdvance = await restartedClient.post<{ events: CommitResult["events"] }>(
      "/v1/runs/" + runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 1 },
      claimed.body.run_lock_epoch,
    );
    expect(afterLoadAdvance.response.status).toBe(200);
    expect(afterLoadAdvance.body.events.length).toBeGreaterThan(0);
    const ruleStarts = new Set(afterLoadAdvance.body.events
      .filter((event) => event.type === "action_started" && event.source === "rule")
      .map((event) => event.event_id));
    expect(ruleStarts.size).toBeGreaterThan(0);
    expect(afterLoadAdvance.body.events.every((event) =>
      (event.type === "action_started" && event.source === "rule") ||
      (event.type === "environment_event" &&
        event.payload["kind"] === "movement_timing" &&
        event.cause_event_ids.some((eventId) => ruleStarts.has(eventId))))).toBe(true);
    let next: DecisionContext | undefined;
    let restoredMemoryId: string | undefined;
    for (const profile of exportedBefore.body.profiles) {
      const opened = await restartedClient.post<DecisionContext>(
        "/v1/runs/" + runId + "/decisions",
        { schema_version: "cog.v1", actor_id: profile.character_id, kind: "character_action" },
        claimed.body.run_lock_epoch,
      );
      if (opened.response.status !== 201) continue;
      next = opened.body;
      restoredMemoryId = exportedBefore.body.memories.find((memory) =>
        memory.owner_id === profile.character_id)?.memory_id;
      break;
    }
    expect(next).toBeDefined();
    expect(restoredMemoryId).toBeDefined();
    if (next === undefined || restoredMemoryId === undefined) {
      throw new Error("Expected an available character with a restored memory.");
    }
    expect(next.memories.map((memory) => memory.memory_id)).toContain(restoredMemoryId);
    const continued = await submit(
      restartedClient,
      runId,
      claimed.body.run_lock_epoch,
      next,
      proposal(next, "prp_afterrestart1"),
    );
    expect(continued.response.status).toBe(200);
    expect(continued.body.run_id).toBe(runId);
    expect(continued.body.events[0]?.seq).toBe(
      eventCountBefore + afterLoadAdvance.body.events.length + 1,
    );
  });

  it("rejects a tampered save for load and import, and verifies every event hash", async () => {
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

    const tampered = structuredClone(exported.body);
    const firstEvent = tampered.events[0];
    if (firstEvent === undefined) throw new Error("Expected a committed event.");
    firstEvent.log_text += "內容已改";
    const rejected = await client.post<ErrorResponse>("/v1/saves/import", tampered);
    expectError(rejected, "SCHEMA_INVALID", 422);

    app.gameDatabase.raw.prepare("UPDATE saves SET snapshot_json = ? WHERE save_id = ?")
      .run(JSON.stringify(tampered), saved.body.save_id);
    const rejectedLoad = await client.post<ErrorResponse>(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      epoch,
    );
    expectError(rejectedLoad, "SCHEMA_INVALID", 422);

    const imported = await client.post<{ run_id: string; state_hash: string }>("/v1/saves/import", exported.body);
    expect(imported.response.status).toBe(201);
    expect(imported.body.run_id).not.toBe(runId);
    expect(imported.body.state_hash).toBe(exported.body.state.state_hash);
  });

  it("keeps an addressed trigger queued through sleep, opens no busy lease or fallback, then issues it once", async () => {
    const { app, client } = await startServer({ decisionGraceTicks: 5 });
    const { runId, epoch } = await createRun(client, "wld_m2e_sleep_queue");
    const base = storedState(app, runId);
    const addressed: PendingDecision = {
      actor_id: "chr_xiaoqing",
      reason: "addressed",
      source_event_id: "evt_999999",
      not_before_tick: base.world.sim_tick,
    };
    const isolated = withStateHash({
      ...base,
      world: {
        ...base.world,
        characters: base.world.characters.map((character) =>
          character.character_id === "chr_xiaoqing"
            ? character
            : { ...character, status: "away" as const }) as WorldState["characters"],
      },
      pendingDecisions: [addressed],
    });
    const sleepLease = issueDecision(isolated, {
      actorId: "chr_xiaoqing",
      decisionId: "dec_m2esleep001",
      turnId: 1,
      leaseExpiresAt: "2030-01-01T00:00:00.000Z",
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
      source_event_id: "evt_999999",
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
        pendingDecisions: [{
          actor_id: "chr_xiaoqing",
          reason: "addressed",
          source_event_id: "evt_unavailable",
          not_before_tick: base.world.sim_tick,
        }],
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
      const rows = app.gameDatabase.raw.prepare(
        "SELECT COUNT(*) AS count FROM decisions WHERE run_id = ? AND actor_id = ?",
      ).get(runId, "chr_xiaoqing") as { count: number };
      expect(rows.count).toBe(0);
      expect(storedState(app, runId).events.some((event) =>
        event.actor_id === "chr_xiaoqing" && event.source === "fallback")).toBe(false);
    },
  );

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
});
