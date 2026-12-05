import Database from "better-sqlite3";

import type {
  CommitResult,
  DecisionContext,
  Memory,
  SaveSnapshot,
  UsageReport,
} from "@cog/contracts";
import {
  EMPTY_EVENT_CHAIN_HASH,
  nextEventChainHash,
  type CanonicalJsonValue,
  type EngineState,
} from "@cog/engine";

interface RunRow {
  run_id: string;
  player_id: string;
  seed: string;
  lock_epoch: number;
  state_json: string;
  usage_json: string;
  created_at: string;
}

interface DecisionRow {
  decision_id: string;
  run_id: string;
  actor_id: string;
  issued_tick: number;
  expires_at_ms: number;
  max_model_calls: number;
  attempts_used: number;
  context_digest: string;
  read_set_json: string;
  context_json: string;
  status: "open" | "resolved" | "expired";
}

interface ProposalRow {
  proposal_hash: string;
  result_json: string;
}

interface ProposalResultRow {
  proposal_id: string;
  result_json: string;
}

interface SaveRow {
  player_id: string;
  snapshot_json: string;
}

export interface StoredRun {
  readonly runId: string;
  readonly playerId: string;
  readonly seed: string;
  readonly lockEpoch: number;
  readonly state: EngineState;
  readonly usage: UsageReport;
  readonly createdAt: string;
}

export interface StoredDecision {
  readonly decisionId: string;
  readonly runId: string;
  readonly actorId: string;
  readonly issuedTick: number;
  readonly expiresAtMs: number;
  readonly maxModelCalls: number;
  readonly attemptsUsed: number;
  readonly contextDigest: string;
  readonly readSet: Readonly<Record<string, number>>;
  readonly context: DecisionContext;
  readonly status: DecisionRow["status"];
}

export interface CommitStateOptions {
  readonly decisionId?: string;
  readonly expiredDecisionIds?: readonly string[];
  readonly proposal?: {
    readonly proposalId: string;
    readonly proposalHash: string;
    readonly result: CommitResult;
  };
}

const EMPTY_USAGE: UsageReport = {
  schema_version: "cog.v1",
  calls: 0,
  input_tokens: 0,
  output_tokens: 0,
};

function parseRun(row: RunRow): StoredRun {
  return {
    runId: row.run_id,
    playerId: row.player_id,
    seed: row.seed,
    lockEpoch: row.lock_epoch,
    state: JSON.parse(row.state_json) as EngineState,
    usage: JSON.parse(row.usage_json) as UsageReport,
    createdAt: row.created_at,
  };
}

function parseDecision(row: DecisionRow): StoredDecision {
  return {
    decisionId: row.decision_id,
    runId: row.run_id,
    actorId: row.actor_id,
    issuedTick: row.issued_tick,
    expiresAtMs: row.expires_at_ms,
    maxModelCalls: row.max_model_calls,
    attemptsUsed: row.attempts_used,
    contextDigest: row.context_digest,
    readSet: JSON.parse(row.read_set_json) as Readonly<Record<string, number>>,
    context: JSON.parse(row.context_json) as DecisionContext,
    status: row.status,
  };
}

function eventsWithChainHashes(events: EngineState["events"]): Array<{
  readonly event: EngineState["events"][number];
  readonly chainHash: string;
}> {
  let chainHash = EMPTY_EVENT_CHAIN_HASH;
  return events.map((event) => {
    chainHash = nextEventChainHash(chainHash, event as unknown as CanonicalJsonValue);
    return { event, chainHash };
  });
}

export class GameDatabase {
  readonly raw: Database.Database;

  constructor(path: string) {
    this.raw = new Database(path);
    this.raw.pragma("journal_mode = WAL");
    this.raw.pragma("foreign_keys = ON");
    this.raw.pragma("busy_timeout = 5000");
    this.raw.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        session_token TEXT PRIMARY KEY,
        player_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS runs (
        run_id TEXT PRIMARY KEY,
        player_id TEXT NOT NULL,
        seed TEXT NOT NULL,
        lock_epoch INTEGER NOT NULL DEFAULT 0,
        state_json TEXT NOT NULL,
        usage_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        run_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        event_json TEXT NOT NULL,
        chain_hash TEXT NOT NULL,
        PRIMARY KEY (run_id, seq),
        FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS memories (
        run_id TEXT NOT NULL,
        memory_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        memory_json TEXT NOT NULL,
        PRIMARY KEY (run_id, memory_id),
        FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS decisions (
        decision_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        issued_tick INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        max_model_calls INTEGER NOT NULL,
        attempts_used INTEGER NOT NULL DEFAULT 0,
        context_digest TEXT NOT NULL,
        read_set_json TEXT NOT NULL,
        context_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'expired')),
        FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS decisions_open_actor
        ON decisions(run_id, actor_id, status);
      CREATE TABLE IF NOT EXISTS proposals (
        proposal_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        proposal_hash TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (run_id, proposal_id),
        FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS saves (
        save_id TEXT PRIMARY KEY,
        player_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        snapshot_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  close(): void {
    if (this.raw.open) this.raw.close();
  }

  playerForSession(token: string): string | undefined {
    const row = this.raw.prepare("SELECT player_id FROM sessions WHERE session_token = ?")
      .get(token) as { player_id: string } | undefined;
    return row?.player_id;
  }

  createSession(token: string, playerId: string, createdAt: string): void {
    this.raw.prepare("INSERT INTO sessions(session_token, player_id, created_at) VALUES (?, ?, ?)")
      .run(token, playerId, createdAt);
  }

  createRun(runId: string, playerId: string, seed: string, state: EngineState, createdAt: string): void {
    this.raw.prepare(`
      INSERT INTO runs(run_id, player_id, seed, state_json, usage_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(runId, playerId, seed, JSON.stringify(state), JSON.stringify(EMPTY_USAGE), createdAt);
  }

  getRun(runId: string, playerId: string): StoredRun | undefined {
    const row = this.raw.prepare("SELECT * FROM runs WHERE run_id = ? AND player_id = ?")
      .get(runId, playerId) as RunRow | undefined;
    return row === undefined ? undefined : parseRun(row);
  }

  claimRun(runId: string, playerId: string): number | undefined {
    const transaction = this.raw.transaction((): number | undefined => {
      const row = this.raw.prepare("SELECT lock_epoch FROM runs WHERE run_id = ? AND player_id = ?")
        .get(runId, playerId) as { lock_epoch: number } | undefined;
      if (row === undefined) return undefined;
      const epoch = row.lock_epoch + 1;
      this.raw.prepare("UPDATE runs SET lock_epoch = ? WHERE run_id = ?").run(epoch, runId);
      return epoch;
    });
    return transaction();
  }

  updateUsage(runId: string, usage: UsageReport): void {
    this.raw.prepare("UPDATE runs SET usage_json = ? WHERE run_id = ?")
      .run(JSON.stringify(usage), runId);
  }

  insertDecision(
    runId: string,
    state: EngineState,
    decision: StoredDecision,
    expiredDecisionIds: readonly string[] = [],
  ): void {
    const transaction = this.raw.transaction(() => {
      this.raw.prepare("UPDATE runs SET state_json = ? WHERE run_id = ?")
        .run(JSON.stringify(state), runId);
      this.expireDecisionRows(expiredDecisionIds);
      this.raw.prepare(`
        INSERT INTO decisions(
          decision_id, run_id, actor_id, issued_tick, expires_at_ms, max_model_calls, attempts_used,
          context_digest, read_set_json, context_json, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        decision.decisionId,
        runId,
        decision.actorId,
        decision.issuedTick,
        decision.expiresAtMs,
        decision.maxModelCalls,
        decision.attemptsUsed,
        decision.contextDigest,
        JSON.stringify(decision.readSet),
        JSON.stringify(decision.context),
        decision.status,
      );
    });
    transaction();
  }

  getDecision(runId: string, decisionId: string): StoredDecision | undefined {
    const row = this.raw.prepare("SELECT * FROM decisions WHERE run_id = ? AND decision_id = ?")
      .get(runId, decisionId) as DecisionRow | undefined;
    return row === undefined ? undefined : parseDecision(row);
  }

  getOpenDecision(runId: string, actorId: string): StoredDecision | undefined {
    const row = this.raw.prepare(`
      SELECT * FROM decisions
      WHERE run_id = ? AND actor_id = ? AND status = 'open'
      ORDER BY rowid DESC LIMIT 1
    `).get(runId, actorId) as DecisionRow | undefined;
    return row === undefined ? undefined : parseDecision(row);
  }

  // The attempt counter is kept by the server; the client's `attempt` field is self-reported and never trusted.
  recordDecisionAttempt(decisionId: string): void {
    this.raw.prepare(`
      UPDATE decisions SET attempts_used = attempts_used + 1 WHERE decision_id = ? AND status = 'open'
    `).run(decisionId);
  }

  openDecisions(runId: string): StoredDecision[] {
    return (this.raw.prepare("SELECT * FROM decisions WHERE run_id = ? AND status = 'open'")
      .all(runId) as DecisionRow[]).map(parseDecision);
  }

  // Idempotency keys are scoped to a run so one player's proposal_id can never replay another run's result.
  getProposal(runId: string, proposalId: string): ProposalRow | undefined {
    return this.raw.prepare("SELECT proposal_hash, result_json FROM proposals WHERE run_id = ? AND proposal_id = ?")
      .get(runId, proposalId) as ProposalRow | undefined;
  }

  commitState(runId: string, state: EngineState, oldEventCount: number, oldMemoryCount: number, options: CommitStateOptions = {}): void {
    const newEventRows = eventsWithChainHashes(state.events).slice(oldEventCount);
    const transaction = this.raw.transaction(() => {
      this.raw.prepare("UPDATE runs SET state_json = ? WHERE run_id = ?")
        .run(JSON.stringify(state), runId);
      const eventInsert = this.raw.prepare(`
        INSERT INTO events(run_id, seq, event_json, chain_hash) VALUES (?, ?, ?, ?)
      `);
      for (const { event, chainHash } of newEventRows) {
        eventInsert.run(runId, event.seq, JSON.stringify(event), chainHash);
      }
      const memoryInsert = this.raw.prepare(`
        INSERT INTO memories(run_id, memory_id, owner_id, memory_json) VALUES (?, ?, ?, ?)
      `);
      for (const memory of state.memories.slice(oldMemoryCount)) {
        memoryInsert.run(runId, memory.memory_id, memory.owner_id, JSON.stringify(memory));
      }
      if (options.decisionId !== undefined) {
        this.raw.prepare("UPDATE decisions SET status = 'resolved' WHERE decision_id = ?")
          .run(options.decisionId);
      }
      this.expireDecisionRows(options.expiredDecisionIds ?? []);
      if (options.proposal !== undefined) {
        this.raw.prepare(`
          INSERT INTO proposals(proposal_id, run_id, proposal_hash, result_json, created_at)
          VALUES (?, ?, ?, ?, ?)
        `).run(
          options.proposal.proposalId,
          runId,
          options.proposal.proposalHash,
          JSON.stringify(options.proposal.result),
          new Date().toISOString(),
        );
      }
    });
    transaction();
  }

  private expireDecisionRows(decisionIds: readonly string[]): void {
    if (decisionIds.length === 0) return;
    const expire = this.raw.prepare(
      "UPDATE decisions SET status = 'expired' WHERE decision_id = ? AND status = 'open'",
    );
    for (const decisionId of decisionIds) expire.run(decisionId);
  }

  events(runId: string, afterSeq: number, limit: number): EngineState["events"] {
    const rows = this.raw.prepare(`
      SELECT event_json FROM events WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?
    `).all(runId, afterSeq, limit) as Array<{ event_json: string }>;
    return rows.map((row) => JSON.parse(row.event_json) as EngineState["events"][number]);
  }

  eventCount(runId: string): number {
    const row = this.raw.prepare("SELECT COUNT(*) AS count FROM events WHERE run_id = ?")
      .get(runId) as { count: number };
    return row.count;
  }

  memories(runId: string): Memory[] {
    const rows = this.raw.prepare("SELECT memory_json FROM memories WHERE run_id = ? ORDER BY rowid")
      .all(runId) as Array<{ memory_json: string }>;
    return rows.map((row) => JSON.parse(row.memory_json) as Memory);
  }

  createSave(snapshot: SaveSnapshot, playerId: string): void {
    this.raw.prepare(`
      INSERT INTO saves(save_id, player_id, run_id, snapshot_json, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(snapshot.save_id, playerId, snapshot.run_id, JSON.stringify(snapshot), snapshot.created_at);
  }

  getSave(saveId: string, playerId: string): SaveSnapshot | undefined {
    const row = this.raw.prepare("SELECT player_id, snapshot_json FROM saves WHERE save_id = ? AND player_id = ?")
      .get(saveId, playerId) as SaveRow | undefined;
    return row === undefined ? undefined : JSON.parse(row.snapshot_json) as SaveSnapshot;
  }

  loadSave(runId: string, state: EngineState, snapshot: SaveSnapshot): void {
    const eventRows = eventsWithChainHashes(state.events);
    const transaction = this.raw.transaction(() => {
      this.raw.prepare("UPDATE runs SET seed = ?, state_json = ? WHERE run_id = ?")
        .run(snapshot.seed, JSON.stringify(state), runId);

      this.raw.prepare("DELETE FROM events WHERE run_id = ?").run(runId);
      const eventInsert = this.raw.prepare(`
        INSERT INTO events(run_id, seq, event_json, chain_hash) VALUES (?, ?, ?, ?)
      `);
      for (const { event, chainHash } of eventRows) {
        eventInsert.run(runId, event.seq, JSON.stringify(event), chainHash);
      }

      this.raw.prepare("DELETE FROM memories WHERE run_id = ?").run(runId);
      const memoryInsert = this.raw.prepare(`
        INSERT INTO memories(run_id, memory_id, owner_id, memory_json) VALUES (?, ?, ?, ?)
      `);
      for (const memory of state.memories) {
        memoryInsert.run(runId, memory.memory_id, memory.owner_id, JSON.stringify(memory));
      }

      this.raw.prepare("UPDATE decisions SET status = 'resolved' WHERE run_id = ? AND status = 'open'")
        .run(runId);
      const proposalRows = this.raw.prepare("SELECT proposal_id, result_json FROM proposals WHERE run_id = ?")
        .all(runId) as ProposalResultRow[];
      const deleteProposal = this.raw.prepare("DELETE FROM proposals WHERE run_id = ? AND proposal_id = ?");
      for (const row of proposalRows) {
        const result = JSON.parse(row.result_json) as CommitResult;
        if (result.events.some((event) => event.seq > snapshot.state.last_event_seq)) {
          deleteProposal.run(runId, row.proposal_id);
        }
      }
    });
    transaction();
  }

  importRun(
    runId: string,
    playerId: string,
    seed: string,
    state: EngineState,
    snapshot: SaveSnapshot,
    createdAt: string,
  ): void {
    const eventRows = eventsWithChainHashes(state.events);
    const transaction = this.raw.transaction(() => {
      this.createRun(runId, playerId, seed, state, createdAt);
      const eventInsert = this.raw.prepare(`
        INSERT INTO events(run_id, seq, event_json, chain_hash) VALUES (?, ?, ?, ?)
      `);
      for (const { event, chainHash } of eventRows) {
        eventInsert.run(runId, event.seq, JSON.stringify(event), chainHash);
      }
      const memoryInsert = this.raw.prepare(`
        INSERT INTO memories(run_id, memory_id, owner_id, memory_json) VALUES (?, ?, ?, ?)
      `);
      for (const memory of state.memories) {
        memoryInsert.run(runId, memory.memory_id, memory.owner_id, JSON.stringify(memory));
      }
      this.createSave(snapshot, playerId);
    });
    transaction();
  }
}
