import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type {
  CreateRunResponse,
  DecisionContext,
  DramaticDecisionRecord,
  ImportBody,
  ReplayStep,
  ReplayTrace,
  SaveSnapshot,
} from "@cog/contracts";
import {
  BUILT_IN_PROFILES,
  BUILT_IN_WORLD_CONFIG,
  createReplayTrace,
  withStateHash,
  type EngineState,
} from "@cog/engine";
import {
  type DecisionRecordsAppend,
  type StoredDecision,
  type WriterEvidence,
} from "../src/database.js";
import { createServer, type CogServer } from "../src/index.js";

interface JsonResponse<T> {
  readonly response: Response;
  readonly body: T;
}

class Client {
  readonly baseUrl: string;
  #cookie: string | undefined;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  async json<T>(path: string, init: RequestInit = {}): Promise<JsonResponse<T>> {
    const headers = new Headers(init.headers);
    if (this.#cookie !== undefined) headers.set("cookie", this.#cookie);
    if (init.body !== undefined && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    const response = await fetch(this.baseUrl + path, { ...init, headers });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie !== null) this.#cookie = setCookie.split(";", 1)[0];
    const raw = await response.text();
    return {
      response,
      body: (raw === "" ? undefined : JSON.parse(raw)) as T,
    };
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
  readonly directory: string;
}

interface DecisionRecordRow {
  readonly run_id: string;
  readonly segment_index: number;
  readonly decision_id: string;
  readonly record_json: string;
}

const fixtures: Fixture[] = [];

async function startServer(): Promise<Fixture> {
  const directory = await mkdtemp(join(tmpdir(), "cog-decision-records-"));
  const app = await createServer({ databasePath: join(directory, "game.sqlite") });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("Expected a TCP listener.");
  const fixture = {
    app,
    client: new Client("http://127.0.0.1:" + address.port),
    directory,
  };
  fixtures.push(fixture);
  return fixture;
}

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    if (fixture.app.server.listening) await fixture.app.close();
    const directory = resolve(fixture.directory);
    if (!directory.startsWith(resolve(tmpdir()))) {
      throw new Error("Refusing to remove a non-temporary directory.");
    }
    await rm(directory, { recursive: true, force: true });
  }
});

function mockCreateBody(worldId: string): Record<string, unknown> {
  return {
    world_config: {
      ...structuredClone(BUILT_IN_WORLD_CONFIG),
      world_id: worldId,
      event_deck: [],
    },
    profiles: structuredClone(BUILT_IN_PROFILES),
    seed: "1111222233334444",
    scheduler_mode: "mock",
  };
}

async function createMockRun(
  client: Client,
  worldId: string,
): Promise<{ readonly runId: string; readonly epoch: number }> {
  const created = await client.post<CreateRunResponse>("/v1/runs", mockCreateBody(worldId));
  expect(created.response.status).toBe(201);
  const claimed = await client.post<{ run_lock_epoch: number }>(
    "/v1/runs/" + created.body.run_id + "/claim",
    {},
  );
  expect(claimed.response.status).toBe(200);
  return { runId: created.body.run_id, epoch: claimed.body.run_lock_epoch };
}

function storedState(app: CogServer, runId: string): EngineState {
  const row = app.gameDatabase.raw.prepare("SELECT state_json FROM runs WHERE run_id = ?")
    .get(runId) as { state_json: string } | undefined;
  if (row === undefined) throw new Error("Expected stored run state.");
  return JSON.parse(row.state_json) as EngineState;
}

function storedEvidence(app: CogServer, runId: string): WriterEvidence | undefined {
  const row = app.gameDatabase.raw.prepare(
    "SELECT writer_evidence_json FROM runs WHERE run_id = ?",
  ).get(runId) as { writer_evidence_json: string | null } | undefined;
  if (row === undefined) throw new Error("Expected stored run evidence.");
  return row.writer_evidence_json === null
    ? undefined
    : JSON.parse(row.writer_evidence_json) as WriterEvidence;
}

function writerTraces(evidence: WriterEvidence): readonly ReplayTrace[] {
  return evidence.kind === "resumed"
    ? evidence.replaySegments
    : [evidence.replayTrace, ...evidence.replaySegments];
}

function withWriterTraces(
  evidence: WriterEvidence,
  traces: readonly ReplayTrace[],
): WriterEvidence {
  const first = traces[0];
  if (first === undefined) throw new Error("Writer evidence must retain a replay trace.");
  if (evidence.kind === "resumed") {
    return { ...evidence, replaySegments: [...traces] };
  }
  return { ...evidence, replayTrace: first, replaySegments: traces.slice(1) };
}

function appendRecord(
  evidence: WriterEvidence,
  record: DramaticDecisionRecord,
): WriterEvidence {
  const traces = writerTraces(evidence);
  const last = traces.at(-1);
  if (last === undefined) throw new Error("Writer evidence has no replay trace.");
  return withWriterTraces(evidence, [
    ...traces.slice(0, -1),
    { ...last, decision_records: [...(last.decision_records ?? []), structuredClone(record)] },
  ]);
}

function appendStep(evidence: WriterEvidence, step: ReplayStep): WriterEvidence {
  const traces = writerTraces(evidence);
  const last = traces.at(-1);
  if (last === undefined) throw new Error("Writer evidence has no replay trace.");
  return withWriterTraces(evidence, [
    ...traces.slice(0, -1),
    { ...last, steps: [...last.steps, structuredClone(step)] },
  ]);
}

function appendSegment(evidence: WriterEvidence, trace: ReplayTrace): WriterEvidence {
  return withWriterTraces(evidence, [...writerTraces(evidence), trace]);
}

function rewriteRecordForRun(
  record: DramaticDecisionRecord,
  runId: string,
): DramaticDecisionRecord {
  return {
    ...structuredClone(record),
    result: {
      ...structuredClone(record.result),
      run_id: runId,
      events: record.result.events.map((event) => ({ ...event, run_id: runId })),
    },
  } as DramaticDecisionRecord;
}

function oracleRows(evidence: WriterEvidence | undefined, runId: string): DecisionRecordRow[] {
  if (evidence === undefined) return [];
  return writerTraces(evidence).flatMap((trace, segmentIndex) =>
    (trace.decision_records ?? []).map((record) => ({
      run_id: runId,
      segment_index: segmentIndex,
      decision_id: record.decision_id,
      record_json: JSON.stringify(rewriteRecordForRun(record, runId)),
    })));
}

function decisionRows(app: CogServer, runId: string): DecisionRecordRow[] {
  return app.gameDatabase.raw.prepare(`
    SELECT run_id, segment_index, decision_id, record_json
    FROM decision_records
    WHERE run_id = ?
    ORDER BY segment_index, rowid
  `).all(runId) as DecisionRecordRow[];
}

function decisionRecordRevision(app: CogServer, runId: string): number {
  const row = app.gameDatabase.raw.prepare("SELECT * FROM runs WHERE run_id = ?")
    .get(runId) as Record<string, unknown> | undefined;
  const revision = row?.["decision_records_revision"];
  return typeof revision === "number" ? revision : 0;
}

function decisionRecordsAppend(
  app: CogServer,
  runId: string,
  evidence: WriterEvidence,
  records: readonly DramaticDecisionRecord[] = [],
): DecisionRecordsAppend {
  return {
    baseRevision: decisionRecordRevision(app, runId),
    segmentIndex: writerTraces(evidence).length - 1,
    records,
  };
}

function expectRowsMatchOracle(app: CogServer, runId: string): void {
  expect(decisionRows(app, runId)).toEqual(oracleRows(storedEvidence(app, runId), runId));
}

function expectNestedRunIds(app: CogServer, runId: string): void {
  for (const row of decisionRows(app, runId)) {
    const record = JSON.parse(row.record_json) as DramaticDecisionRecord;
    expect(record.result.run_id).toBe(runId);
    expect(record.result.events.map((event) => event.run_id))
      .toEqual(record.result.events.map(() => runId));
  }
}

async function recordTemplate(): Promise<DramaticDecisionRecord> {
  const fixture = JSON.parse(await readFile(resolve(
    "apps/server/test/fixtures/076e4d8-p1-1-portable-export.json",
  ), "utf8")) as SaveSnapshot;
  const record = fixture.replay_trace?.decision_records?.[0] ?? fixture.decision_records?.[0];
  if (record === undefined) throw new Error("Portable fixture has no decision record.");
  return record;
}

function syntheticRecord(
  template: DramaticDecisionRecord,
  order: number,
): DramaticDecisionRecord {
  const decisionId = "dec_perf" + String(order).padStart(6, "0");
  const proposalId = "prp_perf" + String(order).padStart(6, "0");
  const cloned = structuredClone(template);
  return {
    ...cloned,
    decision_id: decisionId,
    order,
    result: {
      ...cloned.result,
      run_id: "run_template_source",
      decision_id: decisionId,
      proposal_id: proposalId,
      events: cloned.result.events.map((event, eventIndex) => ({
        ...event,
        event_id: "evt_" + String(order * 100 + eventIndex).padStart(9, "0"),
        run_id: "run_template_source",
        decision_id: decisionId,
        proposal_id: proposalId,
      })) as DramaticDecisionRecord["result"]["events"],
    },
  };
}

function commitEvidence(
  app: CogServer,
  runId: string,
  evidence: WriterEvidence,
  append?: DecisionRecordsAppend,
): void {
  const state = storedState(app, runId);
  app.gameDatabase.commitState(
    runId,
    state,
    state.events.length,
    state.memories.length,
    { writerEvidence: evidence, decisionRecordsAppend: append },
  );
}

function evidenceWithRecords(
  initial: WriterEvidence,
  template: DramaticDecisionRecord,
  count: number,
  startingOrder = 1,
): WriterEvidence {
  let evidence = initial;
  for (let offset = 0; offset < count; offset += 1) {
    evidence = appendRecord(evidence, syntheticRecord(template, startingOrder + offset));
  }
  return evidence;
}

function testDecision(
  app: CogServer,
  runId: string,
  state: EngineState,
  decisionId: string,
  order: number,
): StoredDecision {
  const timeline = app.gameDatabase.raw.prepare(
    "SELECT timeline_id FROM runs WHERE run_id = ?",
  ).get(runId) as { timeline_id: string };
  return {
    decisionId,
    runId,
    actorId: "chr_xiaoqing",
    issuedTick: state.world.sim_tick,
    expiresAtMs: Date.now() + 60_000,
    maxModelCalls: 3,
    attemptsUsed: 0,
    contextDigest: "sha256:" + "0".repeat(64),
    readSet: {},
    context: {} as DecisionContext,
    status: "open",
    reason: "perceived_event",
    sourceEventId: null,
    order,
    outcome: null,
    outcomeJson: null,
    timelineId: timeline.timeline_id,
    sourceEvent: null,
  };
}

describe("incremental decision record persistence", () => {
  it("matches the full-rebuild oracle after every mock-run commit across multiple segments", async () => {
    const { app, client } = await startServer();
    const run = await createMockRun(client, "wld_decision_record_oracle");
    const template = await recordTemplate();
    let evidence = storedEvidence(app, run.runId);
    if (evidence === undefined) throw new Error("Mock run has no writer evidence.");
    let nextOrder = 1;

    for (let commit = 0; commit < 12; commit += 1) {
      if (commit === 5) {
        evidence = appendSegment(
          evidence,
          createReplayTrace(storedState(app, run.runId), nextOrder - 1),
        );
        commitEvidence(app, run.runId, evidence);
        expectRowsMatchOracle(app, run.runId);
      }
      const recordsThisCommit = commit % 3 === 0 ? 2 : 1;
      for (let recordIndex = 0; recordIndex < recordsThisCommit; recordIndex += 1) {
        evidence = appendRecord(evidence, syntheticRecord(template, nextOrder));
        nextOrder += 1;
      }
      commitEvidence(app, run.runId, evidence);
      expectRowsMatchOracle(app, run.runId);
    }

    const traces = writerTraces(evidence);
    const lastTrace = traces.at(-1);
    const lastRecord = lastTrace?.decision_records?.at(-1);
    if (lastTrace === undefined || lastRecord === undefined) {
      throw new Error("Expected a final decision record.");
    }
    evidence = withWriterTraces(evidence, [
      ...traces.slice(0, -1),
      {
        ...lastTrace,
        decision_records: [
          ...(lastTrace.decision_records ?? []).slice(0, -1),
          { ...lastRecord, attempts_used: (lastRecord.attempts_used ?? 0) + 1 },
        ],
      },
    ]);
    commitEvidence(app, run.runId, evidence);
    expectRowsMatchOracle(app, run.runId);

    const changedTraces = writerTraces(evidence);
    evidence = withWriterTraces(evidence, [...changedTraces].reverse());
    commitEvidence(app, run.runId, evidence);
    expectRowsMatchOracle(app, run.runId);
  });

  it("fully rebuilds the saved prefix when load replaces and shortens later evidence", async () => {
    const { app, client } = await startServer();
    const run = await createMockRun(client, "wld_decision_record_load");
    const template = await recordTemplate();
    const initial = storedEvidence(app, run.runId);
    if (initial === undefined) throw new Error("Mock run has no writer evidence.");

    let evidence = evidenceWithRecords(initial, template, 3);
    commitEvidence(app, run.runId, evidence);
    const saved = await client.post<{ save_id: string }>(
      "/v1/runs/" + run.runId + "/saves",
      { label: "decision record prefix" },
      run.epoch,
    );
    expect(saved.response.status).toBe(201);
    const savedRows = decisionRows(app, run.runId);

    evidence = evidenceWithRecords(evidence, template, 3, 4);
    commitEvidence(app, run.runId, evidence);
    expect(decisionRows(app, run.runId)).toHaveLength(6);

    const loaded = await client.post(
      "/v1/saves/" + saved.body.save_id + "/load",
      {},
      run.epoch,
    );
    expect(loaded.response.status).toBe(200);
    expect(decisionRows(app, run.runId)).toEqual(savedRows);
    expectRowsMatchOracle(app, run.runId);
  });

  it("rebuilds when replacement evidence changes only a middle decision record", async () => {
    const { app, client } = await startServer();
    const run = await createMockRun(client, "wld_decision_record_middle_replace");
    const template = await recordTemplate();
    const initial = storedEvidence(app, run.runId);
    if (initial === undefined) throw new Error("Mock run has no writer evidence.");

    let evidence = initial;
    for (let order = 1; order <= 3; order += 1) {
      evidence = appendRecord(evidence, { ...syntheticRecord(template, order), attempts_used: 1 });
    }
    commitEvidence(app, run.runId, evidence);

    const traces = writerTraces(evidence);
    const lastTrace = traces.at(-1);
    if (lastTrace === undefined) throw new Error("Expected a replay trace.");
    const records = lastTrace.decision_records ?? [];
    const middle = records[1];
    if (middle === undefined) throw new Error("Expected a middle decision record.");
    const replacement = withWriterTraces(evidence, [
      ...traces.slice(0, -1),
      {
        ...lastTrace,
        decision_records: [records[0], { ...middle, attempts_used: 2 }, records[2]],
      } as ReplayTrace,
    ]);

    commitEvidence(app, run.runId, replacement);

    expectRowsMatchOracle(app, run.runId);
    expect(JSON.parse(decisionRows(app, run.runId)[1]?.record_json ?? "null"))
      .toMatchObject({ attempts_used: 2 });
  });

  it("restores a missing middle SQLite row even when the stored tail still matches", async () => {
    const { app, client } = await startServer();
    const run = await createMockRun(client, "wld_decision_record_missing_middle");
    const template = await recordTemplate();
    const initial = storedEvidence(app, run.runId);
    if (initial === undefined) throw new Error("Mock run has no writer evidence.");
    const evidence = evidenceWithRecords(initial, template, 3);
    commitEvidence(app, run.runId, evidence);

    const middle = decisionRows(app, run.runId)[1];
    if (middle === undefined) throw new Error("Expected a middle decision-record row.");
    app.gameDatabase.raw.prepare(`
      DELETE FROM decision_records
      WHERE run_id = ? AND segment_index = ? AND decision_id = ?
    `).run(run.runId, middle.segment_index, middle.decision_id);
    expect(decisionRows(app, run.runId)).toHaveLength(2);

    commitEvidence(app, run.runId, evidence);

    expect(decisionRows(app, run.runId)).toHaveLength(3);
    expectRowsMatchOracle(app, run.runId);

    const appendedRecord = syntheticRecord(template, 4);
    const candidate = appendRecord(evidence, appendedRecord);
    const append = decisionRecordsAppend(app, run.runId, evidence, [appendedRecord]);
    app.gameDatabase.raw.prepare(`
      DELETE FROM decision_records
      WHERE run_id = ? AND segment_index = ? AND decision_id = ?
    `).run(run.runId, middle.segment_index, middle.decision_id);

    commitEvidence(app, run.runId, candidate, append);

    expect(decisionRows(app, run.runId)).toHaveLength(4);
    expectRowsMatchOracle(app, run.runId);
  });

  it("uses verified append metadata without parsing previous evidence on zero-row commits", async () => {
    const { app, client } = await startServer();
    const commitRun = await createMockRun(client, "wld_decision_record_no_commit_reparse");
    const commitEvidenceBefore = storedEvidence(app, commitRun.runId);
    if (commitEvidenceBefore === undefined) throw new Error("Mock run has no writer evidence.");
    const commitEvidenceAfter = appendStep(commitEvidenceBefore, { op: "advance", ticks: 0 });
    const commitAppend = decisionRecordsAppend(app, commitRun.runId, commitEvidenceBefore);
    app.gameDatabase.raw.prepare(
      "UPDATE runs SET writer_evidence_json = '{invalid previous evidence' WHERE run_id = ?",
    ).run(commitRun.runId);
    const commitState = storedState(app, commitRun.runId);
    expect(() => app.gameDatabase.commitState(
      commitRun.runId,
      commitState,
      commitState.events.length,
      commitState.memories.length,
      {
        writerEvidence: commitEvidenceAfter,
        decisionRecordsAppend: commitAppend,
      },
    )).not.toThrow();
    expectRowsMatchOracle(app, commitRun.runId);

    const issueRun = await createMockRun(client, "wld_decision_record_no_issue_reparse");
    const issueEvidenceBefore = storedEvidence(app, issueRun.runId);
    if (issueEvidenceBefore === undefined) throw new Error("Mock run has no writer evidence.");
    const issueEvidenceAfter = appendStep(issueEvidenceBefore, { op: "advance", ticks: 0 });
    const issueAppend = decisionRecordsAppend(app, issueRun.runId, issueEvidenceBefore);
    app.gameDatabase.raw.prepare(
      "UPDATE runs SET writer_evidence_json = '{invalid previous evidence' WHERE run_id = ?",
    ).run(issueRun.runId);
    const issueState = storedState(app, issueRun.runId);
    expect(() => app.gameDatabase.insertDecision(
      issueRun.runId,
      issueState,
      testDecision(app, issueRun.runId, issueState, "dec_perf_no_reparse", 10_000),
      [],
      issueEvidenceAfter,
      issueAppend,
    )).not.toThrow();
    expectRowsMatchOracle(app, issueRun.runId);
  });

  it("rebuilds a valid replacement when persisted evidence has an empty checks array", async () => {
    const { app, client } = await startServer();
    const run = await createMockRun(client, "wld_decision_record_empty_checks");
    const template = await recordTemplate();
    const initial = storedEvidence(app, run.runId);
    if (initial === undefined) throw new Error("Mock run has no writer evidence.");
    const valid = evidenceWithRecords(initial, template, 2);
    commitEvidence(app, run.runId, valid);

    const traces = writerTraces(valid);
    const first = traces[0];
    if (first === undefined) throw new Error("Expected a replay trace.");
    const malformed = withWriterTraces(valid, [
      { ...first, checks: [] } as unknown as ReplayTrace,
      ...traces.slice(1),
    ]);
    app.gameDatabase.raw.prepare(
      "UPDATE runs SET writer_evidence_json = ? WHERE run_id = ?",
    ).run(JSON.stringify(malformed), run.runId);

    expect(() => commitEvidence(app, run.runId, valid)).not.toThrow();
    expectRowsMatchOracle(app, run.runId);
  });

  it("fully rebuilds to an empty table when an unrecorded world commit clears evidence", async () => {
    const { app, client } = await startServer();
    const run = await createMockRun(client, "wld_decision_record_clear");
    const template = await recordTemplate();
    const initial = storedEvidence(app, run.runId);
    if (initial === undefined) throw new Error("Mock run has no writer evidence.");
    const evidence = evidenceWithRecords(initial, template, 2);
    commitEvidence(app, run.runId, evidence);
    expect(decisionRows(app, run.runId)).toHaveLength(2);

    const current = storedState(app, run.runId);
    const unrecorded = withStateHash({
      ...current,
      world: {
        ...current.world,
        state_version: current.world.state_version + 1,
        sim_tick: current.world.sim_tick + 1,
      },
    });
    app.gameDatabase.commitState(
      run.runId,
      unrecorded,
      current.events.length,
      current.memories.length,
    );

    expect(storedEvidence(app, run.runId)).toBeUndefined();
    expect(decisionRows(app, run.runId)).toEqual([]);
    expectRowsMatchOracle(app, run.runId);
  });

  it("round-trips existing legacy and portable fixtures through the full oracle", async () => {
    const cases = [
      {
        path: "tests/fixtures/legacy/42d04b5-snapshot-a.json",
        portableExport: false,
      },
      {
        path: "tests/fixtures/legacy/3927395-snapshot-a.json",
        portableExport: false,
      },
      {
        path: "apps/server/test/fixtures/076e4d8-p1-1-portable-export.json",
        portableExport: true,
      },
    ] as const;

    for (const fixtureCase of cases) {
      const body = JSON.parse(await readFile(resolve(fixtureCase.path), "utf8")) as ImportBody;
      const first = await startServer();
      const imported = await first.client.post<{ run_id: string; save_id: string }>(
        "/v1/saves/import",
        body,
      );
      expect(imported.response.status, fixtureCase.path).toBe(201);
      expectRowsMatchOracle(first.app, imported.body.run_id);
      expectNestedRunIds(first.app, imported.body.run_id);

      const exported = await first.client.json<ImportBody>(
        "/v1/saves/" + imported.body.save_id + "/export" +
          (fixtureCase.portableExport ? "?format=portable" : ""),
      );
      expect(exported.response.status, fixtureCase.path).toBe(200);

      const second = await startServer();
      const importedAgain = await second.client.post<{ run_id: string }>(
        "/v1/saves/import",
        exported.body,
      );
      expect(importedAgain.response.status, fixtureCase.path).toBe(201);
      expectRowsMatchOracle(second.app, importedAgain.body.run_id);
      expectNestedRunIds(second.app, importedAgain.body.run_id);
    }
  }, 120_000);

  it("rolls back a failed record insert and retries without missing or duplicate rows", async () => {
    const { app, client } = await startServer();
    const run = await createMockRun(client, "wld_decision_record_retry");
    const template = await recordTemplate();
    const initial = storedEvidence(app, run.runId);
    if (initial === undefined) throw new Error("Mock run has no writer evidence.");
    const before = evidenceWithRecords(initial, template, 4);
    commitEvidence(app, run.runId, before);
    const beforeRows = decisionRows(app, run.runId);
    const appendedRecord = syntheticRecord(template, 5);
    const candidate = appendRecord(before, appendedRecord);
    const append = decisionRecordsAppend(app, run.runId, before, [appendedRecord]);

    app.gameDatabase.raw.exec(`
      CREATE TRIGGER fail_incremental_decision_record_insert
      BEFORE INSERT ON decision_records WHEN NEW.decision_id = 'dec_perf000005'
      BEGIN SELECT RAISE(ABORT, 'forced decision record failure'); END;
    `);
    expect(() => commitEvidence(app, run.runId, candidate, append))
      .toThrow(/forced decision record failure/u);
    expect(storedEvidence(app, run.runId)).toEqual(before);
    expect(decisionRows(app, run.runId)).toEqual(beforeRows);

    app.gameDatabase.raw.exec("DROP TRIGGER fail_incremental_decision_record_insert");
    commitEvidence(app, run.runId, candidate, append);
    expectRowsMatchOracle(app, run.runId);
    expect(decisionRows(app, run.runId).map((row) => row.decision_id))
      .toEqual([...new Set(decisionRows(app, run.runId).map((row) => row.decision_id))]);
  });

  it("inserts only new rows for append commits and none for a step-only decision issue", async () => {
    const { app, client } = await startServer();
    const run = await createMockRun(client, "wld_decision_record_insert_guard");
    const template = await recordTemplate();
    const initial = storedEvidence(app, run.runId);
    if (initial === undefined) throw new Error("Mock run has no writer evidence.");
    let evidence = evidenceWithRecords(initial, template, 25);
    commitEvidence(app, run.runId, evidence);

    app.gameDatabase.raw.exec(`
      CREATE TABLE decision_record_insert_audit (insert_count INTEGER NOT NULL);
      INSERT INTO decision_record_insert_audit(insert_count) VALUES (0);
      CREATE TRIGGER audit_decision_record_insert
      AFTER INSERT ON decision_records
      BEGIN UPDATE decision_record_insert_audit SET insert_count = insert_count + 1; END;
    `);
    const appendedRecords = [syntheticRecord(template, 26), syntheticRecord(template, 27)];
    const append = decisionRecordsAppend(app, run.runId, evidence, appendedRecords);
    for (const record of appendedRecords) evidence = appendRecord(evidence, record);
    commitEvidence(app, run.runId, evidence, append);
    const appendedCount = app.gameDatabase.raw.prepare(
      "SELECT insert_count FROM decision_record_insert_audit",
    ).get() as { insert_count: number };
    expect(appendedCount.insert_count).toBe(2);
    expectRowsMatchOracle(app, run.runId);

    app.gameDatabase.raw.prepare(
      "UPDATE decision_record_insert_audit SET insert_count = 0",
    ).run();
    const stepOnlyEvidence = appendStep(evidence, { op: "advance", ticks: 0 });
    const state = storedState(app, run.runId);
    const decision = testDecision(app, run.runId, state, "dec_perf_step_only", 1_000);
    app.gameDatabase.insertDecision(
      run.runId,
      state,
      decision,
      [],
      stepOnlyEvidence,
      decisionRecordsAppend(app, run.runId, evidence),
    );
    const stepOnlyCount = app.gameDatabase.raw.prepare(
      "SELECT insert_count FROM decision_record_insert_audit",
    ).get() as { insert_count: number };
    expect(stepOnlyCount.insert_count).toBe(0);
    expectRowsMatchOracle(app, run.runId);
  });
});
