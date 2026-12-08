import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import type { RestoreWithEvidence, SaveSnapshot } from "@cog/contracts";
import {
  BUILT_IN_PERSONA_SETUP,
  BUILT_IN_PROFILES,
  BUILT_IN_WORLD_CONFIG,
  SeededRng,
  advance,
  personaContentHash,
  type EngineState,
} from "@cog/engine";

import { createServer, type CogServer } from "../src/index.js";

interface Fixture {
  readonly app: CogServer;
  readonly directory: string;
}

const fixtures: Fixture[] = [];

async function fixture(): Promise<Fixture> {
  const directory = await mkdtemp(join(tmpdir(), "cog-persona-server-"));
  const app = await createServer({ databasePath: join(directory, "game.sqlite") });
  const result = { app, directory };
  fixtures.push(result);
  return result;
}

function cookieFrom(response: {
  readonly headers: Readonly<Record<string, string | string[] | number | undefined>>;
}): string {
  const raw = response.headers["set-cookie"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") throw new Error("Missing session cookie.");
  return value.split(";", 1)[0] ?? "";
}

function storedState(app: CogServer, runId: string): EngineState {
  const row = app.gameDatabase.raw.prepare("SELECT state_json FROM runs WHERE run_id = ?")
    .get(runId) as { state_json: string } | undefined;
  if (row === undefined) throw new Error("Missing stored run.");
  return JSON.parse(row.state_json) as EngineState;
}

function storageCounts(app: CogServer): { readonly runs: number; readonly saves: number } {
  return app.gameDatabase.raw.prepare(
    "SELECT (SELECT COUNT(*) FROM runs) AS runs, (SELECT COUNT(*) FROM saves) AS saves",
  ).get() as { runs: number; saves: number };
}

function physicalDeliveryCount(events: SaveSnapshot["events"]): number {
  return events.filter((event) =>
    event.type === "environment_event" &&
    event.payload["template_id"] === "env_package_arrives" &&
    event.payload["phase"] === undefined).length;
}

async function createPortablePersonaSnapshot(
  app: CogServer,
  advanceTicks = 0,
): Promise<{
  readonly cookie: string;
  readonly runId: string;
  readonly epoch: number;
  readonly saveId: string;
  readonly snapshot: SaveSnapshot;
}> {
  const created = await app.inject({
    method: "POST",
    url: "/v1/runs",
    payload: {
      world_config: structuredClone(BUILT_IN_WORLD_CONFIG),
      profiles: structuredClone(BUILT_IN_PROFILES),
      seed: "5f2c9a7e13b40d68",
      scheduler_mode: "mock",
      ruleset_version: "rs_m7.1",
    },
  });
  if (created.statusCode !== 201) throw new Error("Failed to create persona test run.");
  const cookie = cookieFrom(created);
  const runId = (created.json() as { run_id: string }).run_id;
  const claimed = await app.inject({
    method: "POST",
    url: "/v1/runs/" + runId + "/claim",
    headers: { cookie },
    payload: {},
  });
  if (claimed.statusCode !== 200) throw new Error("Failed to claim persona test run.");
  const epoch = (claimed.json() as { run_lock_epoch: number }).run_lock_epoch;
  if (advanceTicks > 0) {
    const advanced = await app.inject({
      method: "POST",
      url: "/v1/runs/" + runId + "/advance",
      headers: { cookie, "x-run-lock-epoch": String(epoch) },
      payload: { schema_version: "cog.v1", max_ticks: advanceTicks },
    });
    if (advanced.statusCode !== 200) throw new Error("Failed to advance persona test run.");
  }
  const saved = await app.inject({
    method: "POST",
    url: "/v1/runs/" + runId + "/saves",
    headers: { cookie, "x-run-lock-epoch": String(epoch) },
    payload: { label: "portable persona fixture" },
  });
  if (saved.statusCode !== 201) throw new Error("Failed to save persona test run.");
  const saveId = (saved.json() as { save_id: string }).save_id;
  const exported = await app.inject({
    method: "GET",
    url: "/v1/saves/" + saveId + "/export?format=portable",
    headers: { cookie },
  });
  if (exported.statusCode !== 200) throw new Error("Failed to export persona test run.");
  return { cookie, runId, epoch, saveId, snapshot: exported.json() as SaveSnapshot };
}

afterEach(async () => {
  for (const entry of fixtures.splice(0)) {
    await entry.app.close();
    await rm(entry.directory, { recursive: true, force: true });
  }
});

describe("persona save contract", () => {
  it("defaults new runs to rs_m6.3 and creates rs_m7.1 only on explicit opt-in", async () => {
    const { app } = await fixture();
    const omitted = await app.inject({
      method: "POST",
      url: "/v1/runs",
      payload: {
        world_config: structuredClone(BUILT_IN_WORLD_CONFIG),
        profiles: structuredClone(BUILT_IN_PROFILES),
        seed: "5f2c9a7e13b40d68",
        scheduler_mode: "mock",
      },
    });
    expect(omitted.statusCode).toBe(201);
    const omittedId = (omitted.json() as { run_id: string }).run_id;
    expect(app.gameDatabase.runVersions(omittedId)?.ruleset_version).toBe("rs_m6.3");
    expect(storedState(app, omittedId).personaSetup).toBeUndefined();

    const optedIn = await app.inject({
      method: "POST",
      url: "/v1/runs",
      headers: { cookie: cookieFrom(omitted) },
      payload: {
        world_config: structuredClone(BUILT_IN_WORLD_CONFIG),
        profiles: structuredClone(BUILT_IN_PROFILES),
        seed: "5f2c9a7e13b40d68",
        scheduler_mode: "mock",
        ruleset_version: "rs_m7.1",
      },
    });
    expect(optedIn.statusCode).toBe(201);
    const optedInId = (optedIn.json() as { run_id: string }).run_id;
    expect(app.gameDatabase.runVersions(optedInId)?.ruleset_version).toBe("rs_m7.1");
    expect(storedState(app, optedInId).personaSetup).toBeDefined();
  });

  it("rejects an opted-in run whose sealed opening hook is absent before writing a run", async () => {
    const { app } = await fixture();
    const world = structuredClone(BUILT_IN_WORLD_CONFIG);
    world.event_deck = world.event_deck.filter((template) =>
      template.template_id !== "env_package_arrives");
    const before = (app.gameDatabase.raw.prepare("SELECT COUNT(*) AS count FROM runs")
      .get() as { count: number }).count;
    const created = await app.inject({
      method: "POST",
      url: "/v1/runs",
      payload: {
        world_config: world,
        profiles: structuredClone(BUILT_IN_PROFILES),
        seed: "5f2c9a7e13b40d68",
        scheduler_mode: "mock",
        ruleset_version: "rs_m7.1",
      },
    });
    expect(created.statusCode).toBe(422);
    expect((app.gameDatabase.raw.prepare("SELECT COUNT(*) AS count FROM runs")
      .get() as { count: number }).count).toBe(before);
  });

  it("emits a revision 1.2 sealed snapshot for an explicit rs_m7.1 run", async () => {
    const { app } = await fixture();
    const created = await app.inject({
      method: "POST",
      url: "/v1/runs",
      payload: {
        world_config: structuredClone(BUILT_IN_WORLD_CONFIG),
        profiles: structuredClone(BUILT_IN_PROFILES),
        seed: "5f2c9a7e13b40d68",
        scheduler_mode: "mock",
        ruleset_version: "rs_m7.1",
      },
    });
    expect(created.statusCode).toBe(201);
    const cookie = cookieFrom(created);
    const runId = (created.json() as { run_id: string }).run_id;
    const claimed = await app.inject({
      method: "POST",
      url: "/v1/runs/" + runId + "/claim",
      headers: { cookie },
      payload: {},
    });
    expect(claimed.statusCode).toBe(200);
    const epoch = (claimed.json() as { run_lock_epoch: number }).run_lock_epoch;
    const saved = await app.inject({
      method: "POST",
      url: "/v1/runs/" + runId + "/saves",
      headers: { cookie, "x-run-lock-epoch": String(epoch) },
      payload: { label: "persona 1.2" },
    });
    expect(saved.statusCode).toBe(201);
    const saveId = (saved.json() as { save_id: string }).save_id;
    const exported = await app.inject({
      method: "GET",
      url: "/v1/saves/" + saveId + "/export",
      headers: { cookie },
    });
    expect(exported.statusCode).toBe(200);
    const snapshot = exported.json() as SaveSnapshot;
    expect(snapshot.versions.ruleset_version).toBe("rs_m7.1");
    expect(snapshot.versions.contract_revision).toBe("1.2");
    const setup = snapshot.persona_setup;
    expect(setup).toBeDefined();
    if (setup === undefined) throw new Error("Missing persona setup.");
    expect(snapshot.versions.persona_setup_hash).toBe(setup.content_hash);
    expect(setup.content_hash).toBe(personaContentHash({
      packs: setup.packs,
      opening_hook: setup.opening_hook,
    }));
  });

  it("normalizes a valid 1.2 RestoreWithEvidence import so it can save and export", async () => {
    const { app } = await fixture();
    const created = await app.inject({
      method: "POST",
      url: "/v1/runs",
      payload: {
        world_config: structuredClone(BUILT_IN_WORLD_CONFIG),
        profiles: structuredClone(BUILT_IN_PROFILES),
        seed: "5f2c9a7e13b40d68",
        scheduler_mode: "mock",
        ruleset_version: "rs_m7.1",
      },
    });
    expect(created.statusCode).toBe(201);
    const cookie = cookieFrom(created);
    const runId = (created.json() as { run_id: string }).run_id;
    const claimed = await app.inject({
      method: "POST",
      url: "/v1/runs/" + runId + "/claim",
      headers: { cookie },
      payload: {},
    });
    const epoch = (claimed.json() as { run_lock_epoch: number }).run_lock_epoch;
    const saved = await app.inject({
      method: "POST",
      url: "/v1/runs/" + runId + "/saves",
      headers: { cookie, "x-run-lock-epoch": String(epoch) },
      payload: { label: "wrapped 1.2 source" },
    });
    const saveId = (saved.json() as { save_id: string }).save_id;
    const exported = await app.inject({
      method: "GET",
      url: "/v1/saves/" + saveId + "/export",
      headers: { cookie },
    });
    const snapshot = exported.json() as SaveSnapshot;
    if (snapshot.initial_starts === undefined || snapshot.replay_trace === undefined) {
      throw new Error("Versioned persona snapshot is missing replay evidence.");
    }
    const envelope: RestoreWithEvidence = {
      snapshot,
      initial_starts: snapshot.initial_starts,
      replay_trace: snapshot.replay_trace,
      ...(snapshot.replay_segments === undefined ? {} : { replay_segments: snapshot.replay_segments }),
    };
    const imported = await app.inject({
      method: "POST",
      url: "/v1/saves/import",
      headers: { cookie },
      payload: envelope,
    });
    expect(imported.statusCode).toBe(201);
    const importedRunId = (imported.json() as { run_id: string }).run_id;
    const importedClaim = await app.inject({
      method: "POST",
      url: "/v1/runs/" + importedRunId + "/claim",
      headers: { cookie },
      payload: {},
    });
    const importedEpoch = (importedClaim.json() as { run_lock_epoch: number }).run_lock_epoch;
    const resaved = await app.inject({
      method: "POST",
      url: "/v1/runs/" + importedRunId + "/saves",
      headers: { cookie, "x-run-lock-epoch": String(importedEpoch) },
      payload: { label: "wrapped 1.2 resave" },
    });
    expect(resaved.statusCode).toBe(201);
    const resaveId = (resaved.json() as { save_id: string }).save_id;
    const reexported = await app.inject({
      method: "GET",
      url: "/v1/saves/" + resaveId + "/export?format=portable",
      headers: { cookie },
    });
    expect(reexported.statusCode).toBe(200);
    expect((reexported.json() as SaveSnapshot).versions.contract_revision).toBe("1.2");
  });

  it("rejects tampered inner 1.2 resume evidence on bare and wrapped import without writing", async () => {
    const { app } = await fixture();
    const source = await createPortablePersonaSnapshot(app, 1);
    const tampered = structuredClone(source.snapshot);
    if (tampered.resume_evidence === undefined ||
        tampered.initial_starts === undefined ||
        tampered.replay_trace === undefined) {
      throw new Error("Versioned persona snapshot is missing replay evidence.");
    }
    tampered.resume_evidence.state_hash = "sha256:" + "0".repeat(64);
    const wrapped: RestoreWithEvidence = {
      snapshot: tampered,
      initial_starts: tampered.initial_starts,
      replay_trace: tampered.replay_trace,
      ...(tampered.replay_segments === undefined ? {} : { replay_segments: tampered.replay_segments }),
    };
    const before = storageCounts(app);

    for (const payload of [tampered, wrapped]) {
      const imported = await app.inject({
        method: "POST",
        url: "/v1/saves/import",
        headers: { cookie: source.cookie },
        payload,
      });
      expect(imported.statusCode).toBe(422);
      expect(storageCounts(app)).toEqual(before);
    }
  });

  it("rejects a wrapped 1.2 snapshot when its outer replay segments omit the inner segment", async () => {
    const { app } = await fixture();
    const source = await createPortablePersonaSnapshot(app, 1);
    const firstImport = await app.inject({
      method: "POST",
      url: "/v1/saves/import",
      headers: { cookie: source.cookie },
      payload: source.snapshot,
    });
    expect(firstImport.statusCode).toBe(201);
    const importedRunId = (firstImport.json() as { run_id: string }).run_id;
    const claimed = await app.inject({
      method: "POST",
      url: "/v1/runs/" + importedRunId + "/claim",
      headers: { cookie: source.cookie },
      payload: {},
    });
    const epoch = (claimed.json() as { run_lock_epoch: number }).run_lock_epoch;
    const saved = await app.inject({
      method: "POST",
      url: "/v1/runs/" + importedRunId + "/saves",
      headers: { cookie: source.cookie, "x-run-lock-epoch": String(epoch) },
      payload: { label: "segmented wrapped source" },
    });
    const saveId = (saved.json() as { save_id: string }).save_id;
    const exported = await app.inject({
      method: "GET",
      url: "/v1/saves/" + saveId + "/export?format=portable",
      headers: { cookie: source.cookie },
    });
    const snapshot = exported.json() as SaveSnapshot;
    if (snapshot.initial_starts === undefined || snapshot.replay_trace === undefined) {
      throw new Error("Segmented persona snapshot is missing replay evidence.");
    }
    expect(snapshot.replay_segments?.length).toBeGreaterThan(0);
    const envelope: RestoreWithEvidence = {
      snapshot,
      initial_starts: snapshot.initial_starts,
      replay_trace: snapshot.replay_trace,
    };
    const before = storageCounts(app);
    const mismatched = await app.inject({
      method: "POST",
      url: "/v1/saves/import",
      headers: { cookie: source.cookie },
      payload: envelope,
    });
    expect(mismatched.statusCode).toBe(422);
    expect(storageCounts(app)).toEqual(before);
  });

  it("validates then ignores a correctly hashed persona setup on an rs_m6.3 revision 1.2 snapshot", async () => {
    const { app } = await fixture();
    const created = await app.inject({
      method: "POST",
      url: "/v1/runs",
      payload: {
        world_config: structuredClone(BUILT_IN_WORLD_CONFIG),
        profiles: structuredClone(BUILT_IN_PROFILES),
        seed: "5f2c9a7e13b40d68",
        scheduler_mode: "mock",
        ruleset_version: "rs_m6.3",
      },
    });
    expect(created.statusCode).toBe(201);
    const cookie = cookieFrom(created);
    const runId = (created.json() as { run_id: string }).run_id;
    const claimed = await app.inject({
      method: "POST",
      url: "/v1/runs/" + runId + "/claim",
      headers: { cookie },
      payload: {},
    });
    const epoch = (claimed.json() as { run_lock_epoch: number }).run_lock_epoch;
    const saved = await app.inject({
      method: "POST",
      url: "/v1/runs/" + runId + "/saves",
      headers: { cookie, "x-run-lock-epoch": String(epoch) },
      payload: { label: "legacy 1.2 persona carrier" },
    });
    const saveId = (saved.json() as { save_id: string }).save_id;
    const exported = await app.inject({
      method: "GET",
      url: "/v1/saves/" + saveId + "/export",
      headers: { cookie },
    });
    const snapshot = exported.json() as SaveSnapshot;
    snapshot.versions.contract_revision = "1.2";
    snapshot.persona_setup = structuredClone(BUILT_IN_PERSONA_SETUP);
    snapshot.versions.persona_setup_hash = snapshot.persona_setup.content_hash;

    app.gameDatabase.raw.prepare("UPDATE saves SET snapshot_json = ? WHERE save_id = ?")
      .run(JSON.stringify(snapshot), saveId);
    const loaded = await app.inject({
      method: "POST",
      url: "/v1/saves/" + saveId + "/load",
      headers: { cookie, "x-run-lock-epoch": String(epoch) },
      payload: {},
    });
    expect(loaded.statusCode).toBe(200);
    expect(storedState(app, runId).personaSetup).toBeUndefined();

    const imported = await app.inject({
      method: "POST",
      url: "/v1/saves/import",
      headers: { cookie },
      payload: snapshot,
    });
    expect(imported.statusCode).toBe(201);
    const importedRunId = (imported.json() as { run_id: string }).run_id;
    expect(storedState(app, importedRunId).personaSetup).toBeUndefined();
  });

  it("loads and imports an rs_m6.3 revision 1.2 snapshot with both persona fields absent", async () => {
    const { app } = await fixture();
    const created = await app.inject({
      method: "POST",
      url: "/v1/runs",
      payload: {
        world_config: structuredClone(BUILT_IN_WORLD_CONFIG),
        profiles: structuredClone(BUILT_IN_PROFILES),
        seed: "5f2c9a7e13b40d68",
        scheduler_mode: "mock",
        ruleset_version: "rs_m6.3",
      },
    });
    expect(created.statusCode).toBe(201);
    const cookie = cookieFrom(created);
    const runId = (created.json() as { run_id: string }).run_id;
    const claimed = await app.inject({
      method: "POST",
      url: "/v1/runs/" + runId + "/claim",
      headers: { cookie },
      payload: {},
    });
    const epoch = (claimed.json() as { run_lock_epoch: number }).run_lock_epoch;
    const saved = await app.inject({
      method: "POST",
      url: "/v1/runs/" + runId + "/saves",
      headers: { cookie, "x-run-lock-epoch": String(epoch) },
      payload: { label: "legacy 1.2 without persona" },
    });
    const saveId = (saved.json() as { save_id: string }).save_id;
    const exported = await app.inject({
      method: "GET",
      url: "/v1/saves/" + saveId + "/export?format=portable",
      headers: { cookie },
    });
    const snapshot = exported.json() as SaveSnapshot;
    snapshot.versions.contract_revision = "1.2";
    delete snapshot.persona_setup;
    delete snapshot.versions.persona_setup_hash;
    app.gameDatabase.raw.prepare("UPDATE saves SET snapshot_json = ? WHERE save_id = ?")
      .run(JSON.stringify(snapshot), saveId);

    const loaded = await app.inject({
      method: "POST",
      url: "/v1/saves/" + saveId + "/load",
      headers: { cookie, "x-run-lock-epoch": String(epoch) },
      payload: {},
    });
    expect(loaded.statusCode).toBe(200);
    expect(storedState(app, runId).personaSetup).toBeUndefined();

    const setupOnly = structuredClone(snapshot);
    setupOnly.persona_setup = structuredClone(BUILT_IN_PERSONA_SETUP);
    const hashOnly = structuredClone(snapshot);
    hashOnly.versions.persona_setup_hash = BUILT_IN_PERSONA_SETUP.content_hash;
    const countsBeforeInvalid = storageCounts(app);
    for (const mutation of [setupOnly, hashOnly]) {
      const rejectedImport = await app.inject({
        method: "POST",
        url: "/v1/saves/import",
        headers: { cookie },
        payload: mutation,
      });
      expect(rejectedImport.statusCode).toBe(422);
      expect(storageCounts(app)).toEqual(countsBeforeInvalid);

      app.gameDatabase.raw.prepare("UPDATE saves SET snapshot_json = ? WHERE save_id = ?")
        .run(JSON.stringify(mutation), saveId);
      const beforeLoad = storedState(app, runId);
      const rejectedLoad = await app.inject({
        method: "POST",
        url: "/v1/saves/" + saveId + "/load",
        headers: { cookie, "x-run-lock-epoch": String(epoch) },
        payload: {},
      });
      expect(rejectedLoad.statusCode).toBe(422);
      expect(storedState(app, runId)).toEqual(beforeLoad);
      expect(storageCounts(app)).toEqual(countsBeforeInvalid);
      app.gameDatabase.raw.prepare("UPDATE saves SET snapshot_json = ? WHERE save_id = ?")
        .run(JSON.stringify(snapshot), saveId);
    }

    const imported = await app.inject({
      method: "POST",
      url: "/v1/saves/import",
      headers: { cookie },
      payload: snapshot,
    });
    expect(imported.statusCode).toBe(201);
    expect(storedState(app, (imported.json() as { run_id: string }).run_id).personaSetup)
      .toBeUndefined();
  });

  it("continues a 1.2 local load and portable import for 120 ticks exactly like the continuous run", async () => {
    const { app } = await fixture();
    const created = await app.inject({
      method: "POST",
      url: "/v1/runs",
      payload: {
        world_config: structuredClone(BUILT_IN_WORLD_CONFIG),
        profiles: structuredClone(BUILT_IN_PROFILES),
        seed: "5f2c9a7e13b40d68",
        scheduler_mode: "mock",
        ruleset_version: "rs_m7.1",
      },
    });
    expect(created.statusCode).toBe(201);
    const cookie = cookieFrom(created);
    const runId = (created.json() as { run_id: string }).run_id;
    const claimed = await app.inject({
      method: "POST",
      url: "/v1/runs/" + runId + "/claim",
      headers: { cookie },
      payload: {},
    });
    const epoch = (claimed.json() as { run_lock_epoch: number }).run_lock_epoch;
    const advanced = await app.inject({
      method: "POST",
      url: "/v1/runs/" + runId + "/advance",
      headers: { cookie, "x-run-lock-epoch": String(epoch) },
      payload: { schema_version: "cog.v1", max_ticks: 1 },
    });
    expect(advanced.statusCode).toBe(200);
    expect(physicalDeliveryCount(storedState(app, runId).events)).toBe(1);
    const saved = await app.inject({
      method: "POST",
      url: "/v1/runs/" + runId + "/saves",
      headers: { cookie, "x-run-lock-epoch": String(epoch) },
      payload: { label: "persona continuation boundary" },
    });
    const saveId = (saved.json() as { save_id: string }).save_id;
    const exported = await app.inject({
      method: "GET",
      url: "/v1/saves/" + saveId + "/export?format=portable",
      headers: { cookie },
    });
    expect(exported.statusCode).toBe(200);
    const snapshot = exported.json() as SaveSnapshot;
    expect(physicalDeliveryCount(snapshot.events)).toBe(1);
    const continuousStart = structuredClone(storedState(app, runId));

    const loaded = await app.inject({
      method: "POST",
      url: "/v1/saves/" + saveId + "/load",
      headers: { cookie, "x-run-lock-epoch": String(epoch) },
      payload: {},
    });
    expect(loaded.statusCode).toBe(200);
    const localStart = structuredClone(storedState(app, runId));
    expect(physicalDeliveryCount(localStart.events)).toBe(1);

    const imported = await app.inject({
      method: "POST",
      url: "/v1/saves/import",
      headers: { cookie },
      payload: snapshot,
    });
    expect(imported.statusCode).toBe(201);
    const importedStart = structuredClone(storedState(
      app,
      (imported.json() as { run_id: string }).run_id,
    ));
    expect(physicalDeliveryCount(importedStart.events)).toBe(1);

    const continueFor120 = (state: EngineState): EngineState => advance(
      state,
      120,
      new SeededRng(state.world.rng_state),
    ).newState;
    const continuous = continueFor120(continuousStart);
    const local = continueFor120(localStart);
    const portable = continueFor120(importedStart);
    const comparableEvents = (state: EngineState) => state.events.map((event) => {
      const { run_id: _runId, ...sameRunEvent } = event;
      return sameRunEvent;
    });
    expect(comparableEvents(local)).toEqual(comparableEvents(continuous));
    expect(comparableEvents(portable)).toEqual(comparableEvents(continuous));
    expect(local.world.state_hash).toBe(continuous.world.state_hash);
    expect(portable.world.state_hash).toBe(continuous.world.state_hash);
    for (const state of [continuous, local, portable]) {
      expect(physicalDeliveryCount(state.events)).toBe(1);
    }
  });

  it("rejects pack-content and standalone persona-hash mutations on load and import without writing", async () => {
    const { app } = await fixture();
    const created = await app.inject({
      method: "POST",
      url: "/v1/runs",
      payload: {
        world_config: structuredClone(BUILT_IN_WORLD_CONFIG),
        profiles: structuredClone(BUILT_IN_PROFILES),
        seed: "5f2c9a7e13b40d68",
        scheduler_mode: "mock",
        ruleset_version: "rs_m7.1",
      },
    });
    const cookie = cookieFrom(created);
    const runId = (created.json() as { run_id: string }).run_id;
    const claimed = await app.inject({
      method: "POST",
      url: "/v1/runs/" + runId + "/claim",
      headers: { cookie },
      payload: {},
    });
    const epoch = (claimed.json() as { run_lock_epoch: number }).run_lock_epoch;
    const saved = await app.inject({
      method: "POST",
      url: "/v1/runs/" + runId + "/saves",
      headers: { cookie, "x-run-lock-epoch": String(epoch) },
      payload: { label: "tamper source" },
    });
    const saveId = (saved.json() as { save_id: string }).save_id;
    const exported = await app.inject({
      method: "GET",
      url: "/v1/saves/" + saveId + "/export?format=portable",
      headers: { cookie },
    });
    const pristine = exported.json() as SaveSnapshot;
    const changedPack = structuredClone(pristine);
    if (changedPack.persona_setup === undefined) throw new Error("Missing persona setup.");
    const originalShift = changedPack.persona_setup.packs[0]!.params.schedule_shift;
    changedPack.persona_setup.packs[0]!.params.schedule_shift = originalShift === -2 ? 2 : -2;
    const wrongIndexHash = structuredClone(pristine);
    wrongIndexHash.versions.persona_setup_hash = "sha256:" + "0".repeat(64);
    const countsBefore = storageCounts(app);

    for (const mutation of [changedPack, wrongIndexHash]) {
      const imported = await app.inject({
        method: "POST",
        url: "/v1/saves/import",
        headers: { cookie },
        payload: mutation,
      });
      expect(imported.statusCode).toBe(422);
      expect(storageCounts(app)).toEqual(countsBefore);

      app.gameDatabase.raw.prepare("UPDATE saves SET snapshot_json = ? WHERE save_id = ?")
        .run(JSON.stringify(mutation), saveId);
      const stateBeforeLoad = storedState(app, runId);
      const loaded = await app.inject({
        method: "POST",
        url: "/v1/saves/" + saveId + "/load",
        headers: { cookie, "x-run-lock-epoch": String(epoch) },
        payload: {},
      });
      expect(loaded.statusCode).toBe(422);
      expect(storedState(app, runId)).toEqual(stateBeforeLoad);
      expect(storageCounts(app)).toEqual(countsBefore);
      app.gameDatabase.raw.prepare("UPDATE saves SET snapshot_json = ? WHERE save_id = ?")
        .run(JSON.stringify(pristine), saveId);
    }

    const quoted = structuredClone(pristine);
    if (quoted.persona_setup === undefined) throw new Error("Missing persona setup.");
    quoted.persona_setup.packs[0]!.reactions.alone[0]!.text = "「不合法」";
    quoted.persona_setup.content_hash = personaContentHash({
      packs: quoted.persona_setup.packs,
      opening_hook: quoted.persona_setup.opening_hook,
    });
    quoted.versions.persona_setup_hash = quoted.persona_setup.content_hash;
    const invalidTemplate = await app.inject({
      method: "POST",
      url: "/v1/saves/import",
      headers: { cookie },
      payload: quoted,
    });
    expect(invalidTemplate.statusCode).toBe(422);
    expect(storageCounts(app)).toEqual(countsBefore);
  });

  it("seals only packs matching each built-in profile version", async () => {
    const { app } = await fixture();
    const profiles = structuredClone(BUILT_IN_PROFILES);
    profiles[0]!.profile_version += 1;
    const created = await app.inject({
      method: "POST",
      url: "/v1/runs",
      payload: {
        world_config: structuredClone(BUILT_IN_WORLD_CONFIG),
        profiles,
        seed: "5f2c9a7e13b40d68",
        scheduler_mode: "mock",
        ruleset_version: "rs_m7.1",
      },
    });
    expect(created.statusCode).toBe(201);
    const cookie = cookieFrom(created);
    const runId = (created.json() as { run_id: string }).run_id;
    const claimed = await app.inject({
      method: "POST",
      url: "/v1/runs/" + runId + "/claim",
      headers: { cookie },
      payload: {},
    });
    const epoch = (claimed.json() as { run_lock_epoch: number }).run_lock_epoch;
    const saved = await app.inject({
      method: "POST",
      url: "/v1/runs/" + runId + "/saves",
      headers: { cookie, "x-run-lock-epoch": String(epoch) },
      payload: { label: "profile keyed packs" },
    });
    const saveId = (saved.json() as { save_id: string }).save_id;
    const exported = await app.inject({
      method: "GET",
      url: "/v1/saves/" + saveId + "/export",
      headers: { cookie },
    });
    const snapshot = exported.json() as SaveSnapshot;
    expect(snapshot.persona_setup?.packs.map((pack) => pack.character_id))
      .toEqual(["chr_azhe", "chr_wenwen"]);
  });

  it("round-trips a fired opening hook through load and portable import without refiring", async () => {
    const { app } = await fixture();
    const created = await app.inject({
      method: "POST",
      url: "/v1/runs",
      payload: {
        world_config: structuredClone(BUILT_IN_WORLD_CONFIG),
        profiles: structuredClone(BUILT_IN_PROFILES),
        seed: "5f2c9a7e13b40d68",
        scheduler_mode: "mock",
        ruleset_version: "rs_m7.1",
      },
    });
    const cookie = cookieFrom(created);
    const runId = (created.json() as { run_id: string }).run_id;
    const claimed = await app.inject({
      method: "POST",
      url: "/v1/runs/" + runId + "/claim",
      headers: { cookie },
      payload: {},
    });
    const epoch = (claimed.json() as { run_lock_epoch: number }).run_lock_epoch;
    const advanced = await app.inject({
      method: "POST",
      url: "/v1/runs/" + runId + "/advance",
      headers: { cookie, "x-run-lock-epoch": String(epoch) },
      payload: { schema_version: "cog.v1", max_ticks: 30 },
    });
    expect(advanced.statusCode).toBe(200);
    expect((app.gameDatabase.raw.prepare(
      "SELECT COUNT(*) AS count FROM decisions WHERE run_id = ?",
    ).get(runId) as { count: number }).count).toBe(0);

    const saved = await app.inject({
      method: "POST",
      url: "/v1/runs/" + runId + "/saves",
      headers: { cookie, "x-run-lock-epoch": String(epoch) },
      payload: { label: "opening hook round trip" },
    });
    const saveId = (saved.json() as { save_id: string }).save_id;
    const exported = await app.inject({
      method: "GET",
      url: "/v1/saves/" + saveId + "/export?format=portable",
      headers: { cookie },
    });
    const snapshot = exported.json() as SaveSnapshot;
    const physicalHooks = snapshot.events.filter((event) =>
      event.type === "environment_event" &&
      event.payload["template_id"] === "env_package_arrives" &&
      event.payload["phase"] === undefined);
    expect(physicalHooks).toHaveLength(1);

    const loaded = await app.inject({
      method: "POST",
      url: "/v1/saves/" + saveId + "/load",
      headers: { cookie, "x-run-lock-epoch": String(epoch) },
      payload: {},
    });
    expect(loaded.statusCode).toBe(200);
    const imported = await app.inject({
      method: "POST",
      url: "/v1/saves/import",
      headers: { cookie },
      payload: snapshot,
    });
    expect(imported.statusCode).toBe(201);
    const importedRunId = (imported.json() as { run_id: string }).run_id;
    const importedEvents = await app.inject({
      method: "GET",
      url: "/v1/runs/" + importedRunId + "/events?after_seq=0&limit=500",
      headers: { cookie },
    });
    const events = (importedEvents.json() as { events: SaveSnapshot["events"] }).events;
    expect(events.filter((event) =>
      event.type === "environment_event" &&
      event.payload["template_id"] === "env_package_arrives" &&
      event.payload["phase"] === undefined)).toHaveLength(1);
  });
});
