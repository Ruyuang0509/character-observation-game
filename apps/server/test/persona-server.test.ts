import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import type { SaveSnapshot } from "@cog/contracts";
import {
  BUILT_IN_PROFILES,
  BUILT_IN_WORLD_CONFIG,
  personaContentHash,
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

afterEach(async () => {
  for (const entry of fixtures.splice(0)) {
    await entry.app.close();
    await rm(entry.directory, { recursive: true, force: true });
  }
});

describe("persona save contract", () => {
  it("defaults new runs to rs_m7.1 and emits a revision 1.2 sealed snapshot", async () => {
    const { app } = await fixture();
    const created = await app.inject({
      method: "POST",
      url: "/v1/runs",
      payload: {
        world_config: structuredClone(BUILT_IN_WORLD_CONFIG),
        profiles: structuredClone(BUILT_IN_PROFILES),
        seed: "5f2c9a7e13b40d68",
        scheduler_mode: "mock",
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

  it("rejects a revision 1.2 import whose persona content no longer matches its hash", async () => {
    const { app } = await fixture();
    const created = await app.inject({
      method: "POST",
      url: "/v1/runs",
      payload: {
        world_config: structuredClone(BUILT_IN_WORLD_CONFIG),
        profiles: structuredClone(BUILT_IN_PROFILES),
        seed: "5f2c9a7e13b40d68",
        scheduler_mode: "mock",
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
    const tampered = exported.json() as SaveSnapshot;
    if (tampered.persona_setup === undefined) throw new Error("Missing persona setup.");
    tampered.persona_setup.packs[0]!.params.schedule_shift = -2;

    const imported = await app.inject({
      method: "POST",
      url: "/v1/saves/import",
      headers: { cookie },
      payload: tampered,
    });
    expect(imported.statusCode).toBe(422);

    const quoted = structuredClone(exported.json() as SaveSnapshot);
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

    app.gameDatabase.raw.prepare("UPDATE saves SET snapshot_json = ? WHERE save_id = ?")
      .run(JSON.stringify(tampered), saveId);
    const loaded = await app.inject({
      method: "POST",
      url: "/v1/saves/" + saveId + "/load",
      headers: { cookie, "x-run-lock-epoch": String(epoch) },
      payload: {},
    });
    expect(loaded.statusCode).toBe(422);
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
