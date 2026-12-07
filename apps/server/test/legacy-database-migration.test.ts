import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";

import type { SaveSnapshot } from "@cog/contracts";
import type { EngineState } from "@cog/engine";

import { createServer } from "../src/index.js";

interface LegacyTools {
  readonly findLegacyCheckout: (writer: string, repositoryRoot?: string) => Promise<string>;
  readonly startServer: (
    checkoutRoot: string,
    databasePath: string,
    logPath: string,
  ) => Promise<{ readonly baseUrl: string; readonly stop: () => Promise<void> }>;
  readonly HttpRecorder: new (
    baseUrl: string,
    record?: boolean,
  ) => {
    readonly request: (
      method: string,
      path: string,
      body?: unknown,
      options?: { readonly expected?: number; readonly lock?: boolean },
    ) => Promise<{ readonly response_body: unknown }>;
    readonly claim: (runId: string) => Promise<unknown>;
  };
}

interface TapeSegment {
  readonly exchanges: ReadonlyArray<{
    readonly index: number;
    readonly request_body: unknown;
  }>;
}

describe("legacy database ruleset recovery", () => {
  it("hydrates an original 42d04b5 database from its matching rs_m6.1 save", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cog-real-m61-db-"));
    const databasePath = join(directory, "game.sqlite");
    const logPath = join(directory, "legacy-server.log");
    const toolsSpecifier: string = "../../../tools/legacy-baseline/lib.mjs";
    const tools = await import(toolsSpecifier) as LegacyTools;
    const checkout = await tools.findLegacyCheckout("42d04b5", resolve("."));
    const segment = JSON.parse(await readFile(
      resolve("tests/fixtures/legacy/42d04b5-5f2c9a7e13b40d68-tape-001.json"),
      "utf8",
    )) as TapeSegment;
    const createBody = segment.exchanges.find((exchange) => exchange.index === 0)?.request_body;
    if (createBody === undefined) throw new Error("The 42d04b5 create request is missing.");

    let legacy: Awaited<ReturnType<LegacyTools["startServer"]>> | undefined;
    let current: Awaited<ReturnType<typeof createServer>> | undefined;
    try {
      legacy = await tools.startServer(checkout, databasePath, logPath);
      const client = new tools.HttpRecorder(legacy.baseUrl, false);
      const created = await client.request("POST", "/v1/runs", createBody, { expected: 201 });
      const runId = (created.response_body as { run_id: string }).run_id;
      await client.claim(runId);
      await client.request(
        "POST",
        `/v1/runs/${runId}/saves`,
        { label: "real 42d04b5 migration evidence" },
        { expected: 201, lock: true },
      );
      await legacy.stop();
      legacy = undefined;

      const original = new Database(databasePath, { readonly: true });
      const row = original.prepare("SELECT player_id, state_json FROM runs WHERE run_id = ?")
        .get(runId) as { player_id: string; state_json: string };
      const save = original.prepare("SELECT snapshot_json FROM saves WHERE run_id = ?")
        .get(runId) as { snapshot_json: string };
      original.close();
      const originalState = JSON.parse(row.state_json) as EngineState;
      const originalSnapshot = JSON.parse(save.snapshot_json) as SaveSnapshot;
      expect((originalState.runtime as { rulesetVersion?: string }).rulesetVersion).toBeUndefined();
      expect(originalSnapshot.versions.ruleset_version).toBe("rs_m6.1");

      current = await createServer({ databasePath });
      const hydrated = current.gameDatabase.getRun(runId, row.player_id);
      expect(hydrated?.versions.ruleset_version).toBe("rs_m6.1");
      expect(hydrated?.state.runtime.rulesetVersion).toBe("rs_m6.1");
      expect(current.gameDatabase.runVersions(runId)?.ruleset_version).toBe("rs_m6.1");
    } finally {
      if (legacy !== undefined) await legacy.stop();
      if (current !== undefined) await current.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);
});
