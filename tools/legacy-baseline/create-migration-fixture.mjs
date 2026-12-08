import { constants } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import Database from "better-sqlite3";

import {
  HttpRecorder,
  findLegacyCheckout,
  startServer,
} from "./lib.mjs";

const repositoryRoot = resolve(".");
const outputPath = resolve(
  "apps/server/test/fixtures/42d04b5-ruleset-recovery.sqlite",
);
const tapePath = resolve(
  "tests/fixtures/legacy/42d04b5-5f2c9a7e13b40d68-tape-001.json",
);

function sensitiveBytePatterns(checkout, temporaryDirectory) {
  const raw = [
    repositoryRoot,
    checkout,
    temporaryDirectory,
    process.env.USERPROFILE,
    process.env.USERNAME,
    "anthropic_api_key",
    "openai_api_key",
    "sk-ant-",
    "sk-proj-",
  ].filter((value) => typeof value === "string" && value.length > 0);
  return [...new Set(raw.flatMap((value) => [
    value.toLowerCase(),
    value.replaceAll("\\", "/").toLowerCase(),
  ]))];
}

async function assertSanitized(databasePath, checkout, temporaryDirectory) {
  const bytes = await readFile(databasePath);
  const searchable = bytes.toString("latin1").toLowerCase();
  for (const pattern of sensitiveBytePatterns(checkout, temporaryDirectory)) {
    if (searchable.includes(pattern)) {
      throw new Error(`Generated fixture contains forbidden bytes: ${pattern}`);
    }
  }
}

await mkdir(resolve(".codex-run"), { recursive: true });
await mkdir(dirname(outputPath), { recursive: true });
const temporaryDirectory = await mkdtemp(resolve(".codex-run/legacy-migration-fixture-"));
const databasePath = join(temporaryDirectory, "game.sqlite");
const logPath = join(temporaryDirectory, "legacy-server.log");
const checkout = await findLegacyCheckout("42d04b5", repositoryRoot);
let legacy;

try {
  const tape = JSON.parse(await readFile(tapePath, "utf8"));
  const createBody = tape.exchanges.find((exchange) => exchange.index === 0)?.request_body;
  if (createBody === undefined) throw new Error("The 42d04b5 create request is missing.");

  legacy = await startServer(checkout, databasePath, logPath);
  const client = new HttpRecorder(legacy.baseUrl, false);
  const created = await client.request("POST", "/v1/runs", createBody, { expected: 201 });
  const runId = created.response_body.run_id;
  await client.claim(runId);
  await client.request(
    "POST",
    `/v1/runs/${runId}/saves`,
    { label: "42d04b5 ruleset recovery fixture" },
    { expected: 201, lock: true },
  );
  await legacy.stop();
  legacy = undefined;

  const database = new Database(databasePath);
  try {
    database.pragma("secure_delete = ON");
    database.pragma("journal_mode = DELETE");
    database.prepare("DELETE FROM sessions").run();
    database.exec("VACUUM");

    const run = database.prepare("SELECT run_id, state_json FROM runs").get();
    const save = run === undefined
      ? undefined
      : database.prepare("SELECT snapshot_json FROM saves WHERE run_id = ?").get(run.run_id);
    if (run === undefined || save === undefined) throw new Error("Generated fixture lacks its run or save.");
    const state = JSON.parse(run.state_json);
    const snapshot = JSON.parse(save.snapshot_json);
    if (state.runtime?.rulesetVersion !== undefined) {
      throw new Error("42d04b5 fixture unexpectedly contains a private ruleset marker.");
    }
    if (snapshot.versions?.ruleset_version !== "rs_m6.1") {
      throw new Error("42d04b5 fixture save is not pinned to rs_m6.1.");
    }
    const sessions = database.prepare("SELECT COUNT(*) AS count FROM sessions").get();
    if (sessions.count !== 0) throw new Error("Transient sessions were not removed.");
  } finally {
    database.close();
  }

  await assertSanitized(databasePath, checkout, temporaryDirectory);
  await copyFile(databasePath, outputPath, constants.COPYFILE_EXCL);
  const metadata = await stat(outputPath);
  console.log(`Wrote ${outputPath} (${metadata.size} bytes).`);
} finally {
  if (legacy !== undefined) await legacy.stop();
  await rm(temporaryDirectory, { recursive: true, force: true });
}
