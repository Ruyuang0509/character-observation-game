import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";

import type { SaveSnapshot } from "@cog/contracts";
import {
  BUILT_IN_PROFILES,
  BUILT_IN_WORLD_CONFIG,
  type EngineState,
} from "@cog/engine";

import { createServer } from "../src/index.js";

const LEGACY_DATABASE_FIXTURE = resolve(
  "apps/server/test/fixtures/42d04b5-ruleset-recovery.sqlite",
);

describe("legacy database ruleset recovery", () => {
  it("hydrates an original 42d04b5 database from its matching rs_m6.1 save", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cog-real-m61-db-"));
    const databasePath = join(directory, "game.sqlite");
    let current: Awaited<ReturnType<typeof createServer>> | undefined;
    try {
      await copyFile(LEGACY_DATABASE_FIXTURE, databasePath);
      const original = new Database(databasePath, { readonly: true });
      const row = original.prepare(
        "SELECT run_id, player_id, state_json FROM runs ORDER BY run_id LIMIT 1",
      ).get() as { run_id: string; player_id: string; state_json: string };
      const save = original.prepare("SELECT snapshot_json FROM saves WHERE run_id = ?")
        .get(row.run_id) as { snapshot_json: string };
      original.close();
      const originalState = JSON.parse(row.state_json) as EngineState;
      const originalSnapshot = JSON.parse(save.snapshot_json) as SaveSnapshot;
      expect((originalState.runtime as { rulesetVersion?: string }).rulesetVersion).toBeUndefined();
      expect(originalSnapshot.versions.ruleset_version).toBe("rs_m6.1");

      current = await createServer({ databasePath });
      const hydrated = current.gameDatabase.getRun(row.run_id, row.player_id);
      expect(hydrated?.versions.ruleset_version).toBe("rs_m6.1");
      expect(hydrated?.state.runtime.rulesetVersion).toBe("rs_m6.1");
      expect(current.gameDatabase.runVersions(row.run_id)?.ruleset_version).toBe("rs_m6.1");
    } finally {
      if (current !== undefined) await current.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);

  it("reopens current rs_m6.3 runs without parsing state for version recovery", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cog-current-ruleset-db-"));
    const databasePath = join(directory, "game.sqlite");
    let first: Awaited<ReturnType<typeof createServer>> | undefined;
    let reopened: Awaited<ReturnType<typeof createServer>> | undefined;
    try {
      first = await createServer({ databasePath });
      for (let index = 0; index < 12; index += 1) {
        const response = await first.inject({
          method: "POST",
          url: "/v1/runs",
          payload: {
            world_config: {
              ...structuredClone(BUILT_IN_WORLD_CONFIG),
              world_id: `wld_current_reopen_${index}`,
            },
            profiles: structuredClone(BUILT_IN_PROFILES),
            seed: (index + 1).toString(16).padStart(16, "0"),
          },
        });
        expect(response.statusCode).toBe(201);
      }
      await first.close();
      first = undefined;

      const parsedRunIds: string[] = [];
      reopened = await createServer({
        databasePath,
        databaseMigrationHooks: {
          beforeParseRunStateForVersionRecovery(runId) {
            parsedRunIds.push(runId);
          },
        },
      });
      expect(parsedRunIds).toEqual([]);
      const count = reopened.gameDatabase.raw.prepare("SELECT COUNT(*) AS count FROM runs")
        .get() as { count: number };
      expect(count.count).toBe(12);
    } finally {
      if (first !== undefined) await first.close();
      if (reopened !== undefined) await reopened.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);
});
