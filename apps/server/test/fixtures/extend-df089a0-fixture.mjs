import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { resolve } from "node:path";
import { inflateSync } from "node:zlib";

import { BUILT_IN_PROFILES, BUILT_IN_WORLD_CONFIG } from "@cog/engine";
import Database from "better-sqlite3";

const objectRoot = resolve("../../character-observation-game/.git/objects") + "/";
const fixture = resolve("apps/server/test/fixtures/df089a0-budget-ledger.sqlite");
const output = fixture + ".next";
const indexes = new Map();
const packs = new Map();

function useRollbackJournal(path) {
  const database = new Database(path);
  database.pragma("wal_checkpoint(TRUNCATE)");
  database.pragma("journal_mode = DELETE");
  database.close();
}

for (const file of readdirSync(objectRoot + "pack").filter((entry) => entry.endsWith(".idx"))) {
  const data = readFileSync(objectRoot + "pack/" + file);
  const count = data.readUInt32BE(1028);
  for (let index = 0; index < count; index += 1) {
    indexes.set(
      data.subarray(1032 + index * 20, 1052 + index * 20).toString("hex"),
      [file, data.readUInt32BE(1032 + 24 * count + 4 * index)],
    );
  }
}

function applyDelta(base, delta) {
  let cursor = 0;
  for (let count = 0; count < 2; count += 1) {
    while ((delta[cursor++] & 128) !== 0) {}
  }
  const chunks = [];
  while (cursor < delta.length) {
    const operation = delta[cursor++];
    if ((operation & 128) !== 0) {
      let position = 0;
      let length = 0;
      for (let byte = 0; byte < 4; byte += 1) {
        if ((operation & (1 << byte)) !== 0) position += delta[cursor++] * 256 ** byte;
      }
      for (let byte = 0; byte < 3; byte += 1) {
        if ((operation & (16 << byte)) !== 0) length += delta[cursor++] * 256 ** byte;
      }
      chunks.push(base.subarray(position, position + (length || 65_536)));
    } else {
      chunks.push(delta.subarray(cursor, cursor + operation));
      cursor += operation;
    }
  }
  return Buffer.concat(chunks);
}

function unpack(file, start) {
  if (!packs.has(file)) {
    packs.set(file, readFileSync(objectRoot + "pack/" + file.replace(".idx", ".pack")));
  }
  const data = packs.get(file);
  let cursor = start;
  let header = data[cursor++];
  const type = (header >> 4) & 7;
  while ((header & 128) !== 0) header = data[cursor++];
  let base;
  if (type === 6) {
    header = data[cursor++];
    let offset = header & 127;
    while ((header & 128) !== 0) {
      header = data[cursor++];
      offset = (offset + 1) * 128 + (header & 127);
    }
    base = unpack(file, start - offset);
  } else if (type === 7) {
    base = readObject(data.subarray(cursor, cursor + 20).toString("hex"));
    cursor += 20;
  }
  const inflated = inflateSync(data.subarray(cursor));
  return base === undefined ? inflated : applyDelta(base, inflated);
}

function readObject(id) {
  const loose = objectRoot + id.slice(0, 2) + "/" + id.slice(2);
  if (existsSync(loose)) {
    const object = inflateSync(readFileSync(loose));
    return object.subarray(object.indexOf(0) + 1);
  }
  const packed = indexes.get(id);
  if (packed === undefined) throw new Error("Missing object " + id);
  return unpack(...packed);
}

const oldBlobIds = {
  server: "fc94264206a1a51b78d47579579c0f6e03d9573d",
  database: "86582e7c79d6840b511709792d0e5cbf4f8da6db",
  errors: "a2be19718be0b73ed9c5bbfc57b5bb6ceb68f904",
};
const oldSources = {};
for (const [name, blobId] of Object.entries(oldBlobIds)) {
  const body = readObject(blobId);
  const actual = createHash("sha1")
    .update("blob " + body.length + "\0")
    .update(body)
    .digest("hex");
  if (actual !== blobId) throw new Error("Blob hash mismatch for " + name);
  oldSources[name] = body.toString("utf8");
}

const moduleUrls = new Map();
function oldModule(name) {
  const cached = moduleUrls.get(name);
  if (cached !== undefined) return cached;
  const source = oldSources[name];
  if (source === undefined) throw new Error("Unknown old source module " + name);
  const stripped = stripTypeScriptTypes(source).replace(
    /from "([^"]+)"/g,
    (_match, specifier) => "from " + JSON.stringify(
      specifier.startsWith("./") ? oldModule(specifier.slice(2, -3)) : import.meta.resolve(specifier),
    ),
  );
  const url = "data:text/javascript;base64," + Buffer.from(stripped).toString("base64");
  moduleUrls.set(name, url);
  return url;
}

for (const path of [output, output + "-shm", output + "-wal"]) {
  rmSync(path, { force: true });
}
copyFileSync(fixture, output);

const old = await import(oldModule("server"));
const app = await old.createServer({ databasePath: output, leaseSeconds: 3_600 });
const scenarioWorldIds = new Set([
  "wld_df089a0_fixture_sum_mirror_first",
  "wld_df089a0_fixture_sum_settlement_first",
]);
const existingWorldIds = new Set(
  app.gameDatabase.raw.prepare("SELECT state_json FROM runs").all().map((row) =>
    JSON.parse(row.state_json).worldConfig.world_id),
);

if ([...scenarioWorldIds].every((worldId) => existingWorldIds.has(worldId))) {
  await app.close();
  rmSync(output, { force: true });
  useRollbackJournal(fixture);
  console.log("df089a0 posting-order fixture rows already exist");
  process.exit(0);
}
if ([...scenarioWorldIds].some((worldId) => existingWorldIds.has(worldId))) {
  throw new Error("Only one posting-order fixture row exists; refusing a partial extension.");
}

let cookie = "";
async function request(method, url, payload, epoch) {
  const headers = { "content-type": "application/json" };
  if (cookie !== "") headers.cookie = cookie;
  if (epoch !== undefined) headers["x-run-lock-epoch"] = String(epoch);
  const response = await app.inject({ method, url, headers, payload });
  if (response.headers["set-cookie"] !== undefined) {
    cookie = String(response.headers["set-cookie"]).split(";", 1)[0];
  }
  return response;
}

function runBody(worldId) {
  return {
    world_config: { ...structuredClone(BUILT_IN_WORLD_CONFIG), world_id: worldId },
    profiles: structuredClone(BUILT_IN_PROFILES),
    seed: "1111222233334444",
  };
}

async function createRun(worldId) {
  const created = await request("POST", "/v1/runs", runBody(worldId));
  if (created.statusCode !== 201) throw new Error("Old create run failed: " + created.body);
  const runId = created.json().run_id;
  const claimed = await request("POST", "/v1/runs/" + runId + "/claim", {});
  if (claimed.statusCode !== 200) throw new Error("Old claim failed: " + claimed.body);
  return { runId, epoch: claimed.json().run_lock_epoch };
}

function state(runId) {
  const row = app.gameDatabase.raw.prepare("SELECT state_json FROM runs WHERE run_id = ?").get(runId);
  return JSON.parse(row.state_json);
}

async function openNaturalDecision(run) {
  for (let attempt = 0; attempt < 80 && state(run.runId).pendingDecisions.length === 0; attempt += 1) {
    const advanced = await request(
      "POST",
      "/v1/runs/" + run.runId + "/advance",
      { schema_version: "cog.v1", max_ticks: 20 },
      run.epoch,
    );
    if (advanced.statusCode !== 200) throw new Error("Old advance failed: " + advanced.body);
  }
  const pending = state(run.runId).pendingDecisions[0];
  if (pending === undefined) throw new Error("Old writer did not produce dramatic work.");
  const opened = await request(
    "POST",
    "/v1/runs/" + run.runId + "/decisions",
    { schema_version: "cog.v1", actor_id: pending.actor_id, kind: "character_action" },
    run.epoch,
  );
  if (opened.statusCode !== 201) throw new Error("Old decision failed: " + opened.body);
  return opened.json();
}

async function permit(run, decisionId, requestId) {
  const response = await request(
    "PUT",
    "/v1/runs/" + run.runId + "/budget/requests/" + requestId,
    {
      schema_version: "cog.v1",
      decision_id: decisionId,
      model: "claude-haiku-5-5",
      price_table_version: "anthropic-2026-12-05",
      input_tokens_upper_bound: 1,
      max_output_tokens: 1,
    },
    run.epoch,
  );
  if (response.statusCode !== 200) throw new Error("Old permit failed: " + response.body);
}

const mirror = {
  schema_version: "cog.v1",
  calls: 1,
  input_tokens: 10,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_write_input_tokens: 0,
};
const settlement = {
  schema_version: "cog.v1",
  status: "settled",
  input_tokens: 0,
  output_tokens: 10,
  cache_read_input_tokens: 0,
  cache_write_input_tokens: 0,
};

async function runScenario(worldId, requestId, mirrorFirst) {
  const run = await createRun(worldId);
  if (mirrorFirst) {
    const posted = await request("POST", "/v1/runs/" + run.runId + "/usage", mirror, run.epoch);
    if (posted.statusCode !== 204) throw new Error("Old mirror failed: " + posted.body);
  }
  const decision = await openNaturalDecision(run);
  await permit(run, decision.decision_id, requestId);
  const settled = await request(
    "PUT",
    "/v1/runs/" + run.runId + "/budget/requests/" + requestId + "/settlement",
    settlement,
  );
  if (settled.statusCode !== 200) throw new Error("Old settlement failed: " + settled.body);
  if (!mirrorFirst) {
    const posted = await request("POST", "/v1/runs/" + run.runId + "/usage", mirror, run.epoch);
    if (posted.statusCode !== 204) throw new Error("Old mirror failed: " + posted.body);
  }
  return run.runId;
}

const mirrorFirstRun = await runScenario(
  "wld_df089a0_fixture_sum_mirror_first",
  "req-fixture-sum-mirror-first",
  true,
);
const settlementFirstRun = await runScenario(
  "wld_df089a0_fixture_sum_settlement_first",
  "req-fixture-sum-settlement-first",
  false,
);

const baselines = app.gameDatabase.raw.prepare(
  "SELECT runs.run_id, runs.usage_json, budgets.* FROM runs " +
  "JOIN run_budgets AS budgets ON budgets.run_id = runs.run_id WHERE runs.run_id IN (?, ?)",
).all(mirrorFirstRun, settlementFirstRun);
await app.close();
useRollbackJournal(output);
copyFileSync(output, fixture);
rmSync(output, { force: true });
console.log(JSON.stringify({ mirrorFirstRun, settlementFirstRun, baselines }, null, 2));
