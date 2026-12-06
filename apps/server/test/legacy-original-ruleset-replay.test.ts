import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { SaveSnapshot } from "@cog/contracts";

import { createServer, type CogServer } from "../src/index.js";

/**
 * M7 #6: a legacy transaction tape must replay under its original ruleset.
 *
 * The 42d04b5 writer exported rs_m6.1. Its tape (tests/fixtures/legacy) records
 * every HTTP exchange from create-run onward, and its digest file records the
 * state hash after each committed transition. New runs are always created
 * under the current ruleset, so the replay starts from the writer's own export
 * at the create point (snapshot a, state_version 0), which pins rs_m6.1, and
 * then sends the rest of the tape unchanged. Only identifiers the server
 * generates (run, decision, save, base version, context digest) are mapped;
 * model output and transition order are the tape's own. The test fails at the
 * first digest that differs and names it.
 */

const LEGACY_DIR = resolve("tests/fixtures/legacy");
const WRITER = "42d04b5";
const SEED = "5f2c9a7e13b40d68";
const ORIGINAL_RULESET = "rs_m6.1";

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

interface Divergence {
  readonly kind: string;
  readonly exchange_index: number;
  readonly last_matched_state_version: number | null;
  readonly detail: string;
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

async function loadTape(): Promise<TapeExchange[]> {
  const prefix = `${WRITER}-${SEED}-tape-`;
  const names = (await readdir(LEGACY_DIR)).filter((name) => name.startsWith(prefix)).sort();
  const segments = await Promise.all(names.map((name) => readJson<TapeSegment>(name)));
  expect(segments.length).toBeGreaterThan(0);
  for (const [position, segment] of segments.entries()) {
    expect(segment.writer_commit).toBe(WRITER);
    expect(segment.ruleset).toBe(ORIGINAL_RULESET);
    expect(segment.seed).toBe(SEED);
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
    payload: event["payload"],
  })));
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

describe("M7 #6 legacy tape under its original ruleset", () => {
  it("replays the 42d04b5 rs_m6.1 tape on the current engine with no first divergence", async () => {
    const exchanges = await loadTape();
    const digests = await readJson<{ ruleset: string; entries: DigestEntry[] }>(
      `${WRITER}-${SEED}-digests.json`,
    );
    expect(digests.ruleset).toBe(ORIGINAL_RULESET);
    const snapshot = await readJson<SaveSnapshot>(`${WRITER}-snapshot-a.json`);
    expect(snapshot.versions.ruleset_version).toBe(ORIGINAL_RULESET);
    expect(snapshot.seed).toBe(SEED);

    const create = exchanges[0];
    if (create === undefined || create.method !== "POST" || create.path !== "/v1/runs") {
      throw new Error("Tape does not start with create-run.");
    }
    const createDigest = digests.entries.find((entry) => entry.exchange_index === 0);
    expect(createDigest).toBeDefined();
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

    const imported = await client.send("POST", "/v1/saves/import", snapshot, false);
    expect(imported.status, JSON.stringify(imported.body)).toBe(201);
    const importedBody = imported.body as { run_id: string; state_hash: string };
    expect(importedBody.state_hash).toBe(createDigest?.state_hash);
    const currentRunId = importedBody.run_id;
    const pinned = app.gameDatabase.raw
      .prepare("SELECT versions_json, state_json FROM runs WHERE run_id = ?")
      .get(currentRunId) as { versions_json: string; state_json: string } | undefined;
    if (pinned === undefined) throw new Error("Imported run was not stored.");
    // Both the recorded run versions and the engine runtime must carry the
    // original ruleset; the runtime value is what selects behaviour parameters.
    expect((JSON.parse(pinned.versions_json) as { ruleset_version: string }).ruleset_version)
      .toBe(ORIGINAL_RULESET);
    expect((JSON.parse(pinned.state_json) as { runtime: { rulesetVersion: string } }).runtime.rulesetVersion)
      .toBe(ORIGINAL_RULESET);

    const legacyRunId = (create.response_body as { run_id: string }).run_id;
    const legacyDigestByExchange = new Map(digests.entries.map((entry) => [entry.exchange_index, entry]));
    const decisions = new Map<string, { decision_id: string; base_state_version: number; context_digest: string }>();
    const saves = new Map<string, string>();
    let firstDivergence: Divergence | null = null;
    let lastMatched: number | null = 0;
    let compared = 1;

    for (const legacy of exchanges.slice(1)) {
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
      const lock = legacy.method === "POST" &&
        path.startsWith(`/v1/runs/${currentRunId}/`) &&
        !path.endsWith("/claim");
      const current = await client.send(legacy.method, path, body, lock);
      if (legacy.path.endsWith("/claim") && current.status === 200) {
        client.lockEpoch = (current.body as { run_lock_epoch: number }).run_lock_epoch;
      }
      if (current.status !== legacy.status) {
        firstDivergence = {
          kind: "http_status",
          exchange_index: legacy.index,
          last_matched_state_version: lastMatched,
          detail: `${legacy.method} ${legacy.path}: legacy ${legacy.status}, current ${current.status} ` +
            JSON.stringify(current.body).slice(0, 400),
        };
        break;
      }
      if (legacy.path.endsWith("/decisions") && legacy.status === 201) {
        const legacyDecision = legacy.response_body as { decision_id: string };
        decisions.set(legacyDecision.decision_id, current.body as {
          decision_id: string;
          base_state_version: number;
          context_digest: string;
        });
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
          detail: `${legacyDigest.source} at legacy state_version ${legacyDigest.state_version} ` +
            `${legacyDigest.state_hash}; current ${JSON.stringify(currentDigest)}; ` +
            `legacy events ${eventSummary(legacy.response_body)}; current events ${eventSummary(current.body)}`,
        };
        break;
      }
      lastMatched = legacyDigest.state_version;
    }

    expect(firstDivergence).toBeNull();
    expect(compared).toBe(digests.entries.length);
  }, 600_000);
});
