import { access, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { register } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { HttpRecorder, jsonText, positionKey, sha256, startServer } from "./lib.mjs";
import { mockOutput } from "./mock-providers.mjs";

const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(TOOL_DIR, "..", "..");
const FIXTURE_DIR = path.join(ROOT, "tests", "fixtures", "legacy");
const TEMP_PARENT = path.join(ROOT, ".codex-run");
const BASE_MANIFEST_NAME = "manifest.json";
const MAX_SEARCH_TICKS = 2_000;
const TAPE_TARGET_BYTES = 850 * 1024;
const SEEDS = ["5f2c9a7e13b40d68", "a17c0de5b1a5e001"];
const ITEM_OWNERS = {
  itm_pudding: "chr_wenwen",
  itm_umbrella: "chr_azhe",
};
const WRITERS = [
  {
    commit: "87c5eda",
    ruleset: "rs_core.1",
    root: path.join(ROOT, ".codex-run", "legacy", "87c5eda"),
    mockSource: ".codex-run/legacy/87c5eda/apps/web/src/mock-provider.ts",
  },
  {
    commit: "42d04b5",
    ruleset: "rs_m6.1",
    root: path.join(ROOT, ".codex-run", "legacy", "42d04b5"),
    mockSource: ".codex-run/legacy/42d04b5/apps/web/src/mock-provider.ts",
  },
  {
    commit: "3927395",
    ruleset: "rs_m6.2",
    root: path.join(ROOT, ".codex-run", "legacy", "3927395"),
    mockSource: ".codex-run/legacy/3927395/apps/web/src/mock-provider.ts",
  },
];

function clone(value) {
  return structuredClone(value);
}

function digestFromResponse(exchange) {
  const body = exchange.response_body;
  if (body === null || typeof body !== "object") return null;
  const stateVersion = body.state_version;
  const stateHash = typeof body.state_hash === "string"
    ? body.state_hash
    : body.state !== null && typeof body.state === "object" && typeof body.state.state_hash === "string"
      ? body.state.state_hash
      : null;
  if (!Number.isInteger(stateVersion) || stateHash === null) return null;
  return {
    state_version: stateVersion,
    state_hash: stateHash,
    sim_tick: Number.isInteger(body.sim_tick) ? body.sim_tick : body.state?.sim_tick ?? null,
    committed_event_count: Array.isArray(body.events) ? body.events.length : null,
    last_event_seq: Array.isArray(body.events) && body.events.length > 0
      ? body.events.at(-1).seq
      : body.state?.last_event_seq ?? null,
  };
}

function recordDigest(target, exchange, source) {
  const digest = digestFromResponse(exchange);
  if (digest === null) {
    throw new Error(`Committed ${source} exchange ${exchange.index} did not report a digest.`);
  }
  target.push({
    ordinal: target.length + 1,
    exchange_index: exchange.index,
    source,
    ...digest,
  });
}

function eventsIn(exchange) {
  return Array.isArray(exchange.response_body?.events) ? exchange.response_body.events : [];
}

function proposalId(sequence) {
  return `prp_baseline${sequence.toString(36).padStart(12, "0")}`;
}

async function captureSnapshot(run, role, state, observation) {
  if (run.writerSnapshots.has(role)) return;
  const save = await run.client.request(
    "POST",
    `/v1/runs/${run.runId}/saves`,
    { label: `legacy-${role}-${run.writer.commit}` },
    { lock: true, expected: 201 },
  );
  const saveId = save.response_body.save_id;
  const exported = await run.client.request(
    "GET",
    `/v1/saves/${saveId}/export`,
    null,
    { expected: 200 },
  );
  const snapshot = exported.response_body;
  if (snapshot.versions?.ruleset_version !== run.writer.ruleset) {
    throw new Error(`${run.writer.commit} exported ${snapshot.versions?.ruleset_version}, expected ${run.writer.ruleset}.`);
  }
  if (snapshot.state?.state_hash !== state.state_hash || snapshot.state?.state_version !== state.state_version) {
    throw new Error(`${run.writer.commit} ${role} export did not match the observed public state.`);
  }
  run.writerSnapshots.set(role, {
    snapshot,
    observation: {
      role,
      seed: run.seed,
      tick: state.sim_tick,
      seq: state.last_event_seq,
      state_version: state.state_version,
      ...observation,
    },
  });
  console.log(`  found ${role} at tick ${state.sim_tick}, seq ${state.last_event_seq}`);
}

function originalPathForReroute(run, reroute, actor) {
  const startId = reroute.cause_event_ids?.[0] ?? actor.current_action?.started_event_id;
  const start = startId === undefined ? undefined : run.eventsById.get(startId);
  return {
    start,
    path: Array.isArray(start?.payload?.path) ? start.payload.path : [],
  };
}

function occupantBlockingOriginalPath(state, actor, originalPath, reroutedPath) {
  const actorKey = positionKey(actor.position);
  const actorIndex = originalPath.findIndex((position) => positionKey(position) === actorKey);
  const remaining = actorIndex < 0 ? originalPath : originalPath.slice(actorIndex + 1);
  const originalKeys = new Set(remaining.map(positionKey));
  const reroutedKeys = new Set(reroutedPath.map(positionKey));
  return state.characters.find((other) => {
    if (other.character_id === actor.character_id || other.status !== "active") return false;
    const key = positionKey(other.position);
    return originalKeys.has(key) && !reroutedKeys.has(key);
  });
}

async function inspectMutation(run, exchange, proposal = null) {
  const events = eventsIn(exchange);
  for (const event of events) run.eventsById.set(event.event_id, event);
  let stateExchange;
  const getState = async () => {
    if (stateExchange === undefined) {
      stateExchange = await run.client.request(
        "GET",
        `/v1/runs/${run.runId}/state`,
        null,
        { expected: 200 },
      );
    }
    return stateExchange.response_body;
  };

  if (proposal !== null && !run.writerSnapshots.has("snapshot-b") &&
      proposal.output.action_type !== "talk_to" && proposal.output.intent !== "") {
    const started = events.find((event) =>
      event.type === "action_started" && event.actor_id === proposal.actorId);
    if (started !== undefined) {
      const state = await getState();
      const actor = state.characters.find((entry) => entry.character_id === proposal.actorId);
      if (actor?.current_action !== null &&
          actor?.current_action?.started_event_id === started.event_id &&
          actor?.short_term_intent?.set_by_event_id === started.event_id &&
          state.sim_tick < actor.current_action.end_tick) {
        await captureSnapshot(run, "snapshot-b", state, {
          action_started_seq: started.seq,
          actor_id: actor.character_id,
          action_type: actor.current_action.action_type,
          intent: actor.short_term_intent.text,
          end_tick: actor.current_action.end_tick,
          why: `角色 ${actor.character_id} 正在執行非發話動作 ${actor.current_action.action_type}；意圖由 ${started.event_id} 設定，完成事件尚未發生。`,
        });
      }
    }
  }

  if (!run.writerSnapshots.has("snapshot-c")) {
    const reroutes = events.filter((event) =>
      event.type === "environment_event" && event.payload?.kind === "path_rerouted");
    if (reroutes.length > 0) run.rerouteSeen = true;
    for (const reroute of reroutes) {
      const state = await getState();
      const actor = state.characters.find((entry) => entry.character_id === reroute.actor_id);
      const reroutedPath = Array.isArray(reroute.payload?.path) ? reroute.payload.path : [];
      if (actor?.current_action === null || actor?.current_action === undefined ||
          actor.current_action.path?.length <= 1 || reroutedPath.length <= 1 ||
          state.sim_tick >= actor.current_action.end_tick) continue;
      const original = originalPathForReroute(run, reroute, actor);
      const blocker = occupantBlockingOriginalPath(state, actor, original.path, reroutedPath);
      if (original.start === undefined || blocker === undefined) continue;
      await captureSnapshot(run, "snapshot-c", state, {
        reroute_event_seq: reroute.seq,
        reroute_event_id: reroute.event_id,
        action_started_event_id: original.start.event_id,
        actor_id: actor.character_id,
        blocking_actor_id: blocker.character_id,
        original_path: original.path,
        rerouted_path: reroutedPath,
        end_tick: actor.current_action.end_tick,
        why: `${actor.character_id} 的原承諾路徑含 ${blocker.character_id} 當下佔用格 ${positionKey(blocker.position)}；path_rerouted 後仍在行走。`,
      });
      break;
    }
  }

  if (!run.writerSnapshots.has("snapshot-d")) {
    for (const transfer of events.filter((event) => event.type === "item_transferred")) {
      const itemId = transfer.payload?.item_id;
      const ownerId = ITEM_OWNERS[itemId];
      if (ownerId === undefined || transfer.payload?.to_id === ownerId) continue;
      const state = await getState();
      const item = state.items.find((entry) => entry.item_id === itemId);
      if (item?.holder?.kind !== "character" || item.holder.id === ownerId) continue;
      await captureSnapshot(run, "snapshot-d", state, {
        transfer_event_seq: transfer.seq,
        transfer_event_id: transfer.event_id,
        item_id: itemId,
        owner_id: ownerId,
        holder_id: item.holder.id,
        why: `${itemId} 的 built-in owner 是 ${ownerId}，公開狀態的 holder 已是 ${item.holder.id}。`,
      });
      break;
    }
  }
}

async function abandonDecision(run, context, reason, attemptsUsed) {
  const exchange = await run.client.request(
    "POST",
    `/v1/runs/${run.runId}/decisions/${context.decision_id}/abandon`,
    { schema_version: "cog.v1", reason, attempts_used: attemptsUsed },
    { lock: true, expected: [200, 204] },
  );
  if (exchange.status === 200) {
    recordDigest(run.digests, exchange, "fallback");
    await inspectMutation(run, exchange);
    run.fallbackCommitted = true;
  }
  return exchange;
}

const REPAIRABLE = new Set([
  "SCHEMA_INVALID",
  "UNKNOWN_FIELD",
  "ILLEGAL_ACTION",
  "NO_PATH",
  "TARGET_BUSY",
  "CONTENT_REJECTED",
]);

async function submitModelDecision(run, pending, initialContext) {
  let context = initialContext;
  let repair;
  let lastProposalId;
  let attempts = 0;
  while (attempts < context.max_model_calls) {
    attempts += 1;
    run.proposalSequence += 1;
    const output = mockOutput(run.writer.commit, context, repair);
    const currentProposalId = proposalId(run.proposalSequence);
    const body = {
      schema_version: "cog.v1",
      run_id: context.run_id,
      decision_id: context.decision_id,
      proposal_id: currentProposalId,
      base_state_version: context.base_state_version,
      context_digest: context.context_digest,
      attempt: Math.min(3, attempts),
      ...(lastProposalId === undefined ? {} : { repair_of: lastProposalId }),
      output,
      client_meta: {
        provider: "mock",
        model: "mock-deterministic-1",
        latency_ms: 1,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    };
    lastProposalId = currentProposalId;
    const exchange = await run.client.request(
      "POST",
      `/v1/runs/${run.runId}/decisions/${context.decision_id}/proposals`,
      body,
      { lock: true },
    );
    if (exchange.status === 200) {
      recordDigest(run.digests, exchange, "proposal");
      await inspectMutation(run, exchange, { actorId: context.actor_id, output });
      run.proposalCommitted = true;
      return exchange;
    }
    const code = exchange.response_body?.error?.code;
    if (REPAIRABLE.has(code)) {
      repair = {
        kind: "rules",
        details: exchange.response_body?.error?.violations?.map((entry) => entry.detail) ??
          [exchange.response_body?.error?.message ?? "行動不符合規則。"],
      };
      continue;
    }
    if (["STALE_CONTEXT", "CONTEXT_DIGEST_MISMATCH", "DECISION_EXPIRED"].includes(code)) {
      const reopened = await run.client.request(
        "POST",
        `/v1/runs/${run.runId}/decisions`,
        { schema_version: "cog.v1", actor_id: pending.actor_id, kind: "character_action" },
        { lock: true, expected: [201, 204] },
      );
      if (reopened.status === 204) return reopened;
      context = reopened.response_body;
      repair = { kind: "stale", details: [exchange.response_body?.error?.message ?? "情境已改變。"] };
      continue;
    }
    break;
  }
  return await abandonDecision(run, context, "parse_failed", attempts);
}

async function playRun(writer, seed, builtIns, writerSnapshots, tempDir) {
  const slug = `${writer.commit}-${seed}`;
  const server = await startServer(
    writer.root,
    path.join(tempDir, `${slug}.sqlite`),
    path.join(tempDir, `${slug}.log`),
  );
  try {
    const client = new HttpRecorder(server.baseUrl, true);
    const createBody = {
      world_config: clone(builtIns.worldConfig),
      profiles: clone(builtIns.profiles),
      seed,
    };
    const created = await client.request("POST", "/v1/runs", createBody, { expected: 201 });
    const runId = created.response_body.run_id;
    const digests = [];
    recordDigest(digests, created, "create");
    await client.claim(runId);

    const run = {
      writer,
      seed,
      client,
      runId,
      digests,
      eventsById: new Map(eventsIn(created).map((event) => [event.event_id, event])),
      writerSnapshots,
      proposalSequence: 0,
      proposalCommitted: false,
      fallbackCommitted: false,
      rerouteSeen: false,
    };
    if (!writerSnapshots.has("snapshot-a")) {
      await captureSnapshot(run, "snapshot-a", created.response_body.state, {
        why: "建局及 claim 後、第一次 advance 前的普通切點；沒有進行中的動作或事件。",
      });
    }

    const initialTick = created.response_body.sim_tick;
    const targetTick = initialTick + MAX_SEARCH_TICKS;
    let simTick = initialTick;
    let openedDecisions = 0;
    let safety = 0;
    while (simTick < targetTick) {
      safety += 1;
      if (safety > 50_000) throw new Error(`${slug} exceeded the exchange safety limit.`);
      const preferredBatch = writerSnapshots.has("snapshot-c") ? 25 : run.rerouteSeen ? 1 : 5;
      const maxTicks = Math.min(preferredBatch, targetTick - simTick);
      const advanced = await client.request(
        "POST",
        `/v1/runs/${runId}/advance`,
        { schema_version: "cog.v1", max_ticks: maxTicks },
        { lock: true, expected: 200 },
      );
      recordDigest(digests, advanced, "advance");
      await inspectMutation(run, advanced);
      simTick = advanced.response_body.sim_tick;
      const ready = advanced.response_body.pending_decisions ?? [];
      if (ready.length === 0) continue;

      const next = ready[openedDecisions % ready.length];
      const opened = await client.request(
        "POST",
        `/v1/runs/${runId}/decisions`,
        { schema_version: "cog.v1", actor_id: next.actor_id, kind: "character_action" },
        { lock: true, expected: [201, 204] },
      );
      if (opened.status === 204) continue;
      openedDecisions += 1;
      const context = opened.response_body;
      const committed = openedDecisions === 2 && !run.fallbackCommitted
        ? await abandonDecision(run, context, "aborted", 0)
        : await submitModelDecision(run, next, context);
      if (committed.status === 200) {
        simTick = committed.response_body.sim_tick;
      }
    }

    if (!run.proposalCommitted || !run.fallbackCommitted) {
      throw new Error(`${slug} did not exercise both proposal and fallback commits.`);
    }
    return {
      writer,
      seed,
      createRun: { request: createBody, response: created.response_body },
      exchanges: client.exchanges,
      digests,
      initialTick,
      finalTick: simTick,
      proposalCommitted: run.proposalCommitted,
      fallbackCommitted: run.fallbackCommitted,
    };
  } finally {
    await server.stop();
  }
}

function translatedRunPath(requestPath, legacyRunId, currentRunId) {
  return requestPath.replace(`/v1/runs/${legacyRunId}`, `/v1/runs/${currentRunId}`);
}

async function replayAgainstCurrent(writer, legacyRun, tempDir) {
  const server = await startServer(
    ROOT,
    path.join(tempDir, `${writer.commit}-${legacyRun.seed}-current.sqlite`),
    path.join(tempDir, `${writer.commit}-${legacyRun.seed}-current.log`),
  );
  try {
    const client = new HttpRecorder(server.baseUrl, false);
    const legacyDigestByExchange = new Map(legacyRun.digests.map((entry) => [entry.exchange_index, entry]));
    const decisions = new Map();
    const saves = new Map();
    const entries = [];
    let currentRunId = null;
    let legacyRunId = null;
    let firstDivergence = null;
    let lastMatchedStateVersion = null;

    for (const legacyExchange of legacyRun.exchanges) {
      let currentExchange;
      if (legacyExchange.method === "POST" && legacyExchange.path === "/v1/runs") {
        currentExchange = await client.request("POST", "/v1/runs", clone(legacyExchange.request_body));
        currentRunId = currentExchange.response_body?.run_id ?? null;
        legacyRunId = legacyExchange.response_body?.run_id ?? null;
      } else {
        if (currentRunId === null || legacyRunId === null) {
          throw new Error("Replay tape did not start with create-run.");
        }
        let requestPath = translatedRunPath(legacyExchange.path, legacyRunId, currentRunId);
        let requestBody = clone(legacyExchange.request_body);
        const legacyDecisionId = legacyExchange.path.match(/\/decisions\/(dec_[0-9a-z]+)\/(?:proposals|abandon)$/u)?.[1];
        if (legacyDecisionId !== undefined) {
          const mapped = decisions.get(legacyDecisionId);
          if (mapped === undefined) {
            firstDivergence = {
              kind: "decision_mapping_missing",
              exchange_index: legacyExchange.index,
              state_version: lastMatchedStateVersion,
              detail: `Current replay had no decision corresponding to ${legacyDecisionId}.`,
            };
            break;
          }
          requestPath = requestPath.replace(legacyDecisionId, mapped.decision_id);
          if (legacyExchange.path.endsWith("/proposals")) {
            requestBody = {
              ...requestBody,
              run_id: currentRunId,
              decision_id: mapped.decision_id,
              base_state_version: mapped.base_state_version,
              context_digest: mapped.context_digest,
            };
          }
        }
        const legacySaveId = legacyExchange.path.match(/^\/v1\/saves\/(sav_[0-9a-z]+)\/export$/u)?.[1];
        if (legacySaveId !== undefined) {
          const currentSaveId = saves.get(legacySaveId);
          if (currentSaveId === undefined) {
            firstDivergence = {
              kind: "save_mapping_missing",
              exchange_index: legacyExchange.index,
              state_version: lastMatchedStateVersion,
              detail: `Current replay had no save corresponding to ${legacySaveId}.`,
            };
            break;
          }
          requestPath = requestPath.replace(legacySaveId, currentSaveId);
        }
        const needsLock = legacyExchange.method === "POST" &&
          requestPath.startsWith(`/v1/runs/${currentRunId}/`) &&
          !requestPath.endsWith("/claim");
        currentExchange = await client.request(
          legacyExchange.method,
          requestPath,
          requestBody,
          { lock: needsLock },
        );
        if (legacyExchange.path.endsWith("/claim") && currentExchange.status === 200) {
          client.lockEpoch = currentExchange.response_body.run_lock_epoch;
        }
        if (legacyExchange.path.endsWith("/decisions") &&
            legacyExchange.status === 201 && currentExchange.status === 201) {
          decisions.set(legacyExchange.response_body.decision_id, currentExchange.response_body);
        }
        if (legacyExchange.path.endsWith("/saves") &&
            legacyExchange.status === 201 && currentExchange.status === 201) {
          saves.set(legacyExchange.response_body.save_id, currentExchange.response_body.save_id);
        }
      }

      if (currentExchange.status !== legacyExchange.status) {
        firstDivergence = {
          kind: "http_status",
          exchange_index: legacyExchange.index,
          state_version: lastMatchedStateVersion,
          legacy_status: legacyExchange.status,
          current_status: currentExchange.status,
          detail: `${legacyExchange.method} ${legacyExchange.path} changed HTTP status.`,
        };
        break;
      }

      const legacyDigest = legacyDigestByExchange.get(legacyExchange.index);
      if (legacyDigest === undefined) continue;
      const currentDigest = digestFromResponse(currentExchange);
      const matches = currentDigest !== null &&
        currentDigest.state_version === legacyDigest.state_version &&
        currentDigest.state_hash === legacyDigest.state_hash;
      const compared = {
        ordinal: entries.length + 1,
        exchange_index: legacyExchange.index,
        source: legacyDigest.source,
        legacy: {
          state_version: legacyDigest.state_version,
          state_hash: legacyDigest.state_hash,
          sim_tick: legacyDigest.sim_tick,
        },
        current: currentDigest,
        matches,
      };
      entries.push(compared);
      if (!matches) {
        firstDivergence = {
          kind: "digest",
          exchange_index: legacyExchange.index,
          source: legacyDigest.source,
          state_version: legacyDigest.state_version,
          legacy_state_hash: legacyDigest.state_hash,
          current_state_version: currentDigest?.state_version ?? null,
          current_state_hash: currentDigest?.state_hash ?? null,
        };
        break;
      }
      lastMatchedStateVersion = legacyDigest.state_version;
    }

    return {
      schema_version: "legacy-baseline-divergence.v1",
      writer_commit: writer.commit,
      legacy_ruleset: writer.ruleset,
      current_ruleset: "rs_m6.3",
      seed: legacyRun.seed,
      possible: true,
      replay_method: "The recorded HTTP tape was replayed through the current localhost server/engine. Only generated run, decision, save, base-version, and context-digest identifiers were mapped; model output and transition order were unchanged.",
      entries,
      first_divergence: firstDivergence,
      replay_complete: firstDivergence === null,
      stopped_after_first_divergence: firstDivergence !== null,
    };
  } catch (error) {
    return {
      schema_version: "legacy-baseline-divergence.v1",
      writer_commit: writer.commit,
      legacy_ruleset: writer.ruleset,
      current_ruleset: "rs_m6.3",
      seed: legacyRun.seed,
      possible: false,
      skipped_reason: error instanceof Error ? error.message : String(error),
      entries: [],
      first_divergence: null,
      replay_complete: false,
      stopped_after_first_divergence: false,
    };
  } finally {
    await server.stop();
  }
}

function tapeChunks(run) {
  const chunks = [];
  let current = [];
  let bytes = 0;
  for (const exchange of run.exchanges) {
    const exchangeBytes = Buffer.byteLength(JSON.stringify(exchange)) + 1;
    const firstHeaderAllowance = chunks.length === 0 ? Buffer.byteLength(JSON.stringify(run.createRun)) + 2_048 : 2_048;
    if (current.length > 0 && bytes + exchangeBytes + firstHeaderAllowance > TAPE_TARGET_BYTES) {
      chunks.push(current);
      current = [];
      bytes = 0;
    }
    current.push(exchange);
    bytes += exchangeBytes;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

function fileRecord(fileName, writer, seed, role, text, description) {
  return {
    path: fileName,
    writer_commit: writer.commit,
    ruleset: writer.ruleset,
    seed,
    role,
    bytes: Buffer.byteLength(text),
    sha256: sha256(Buffer.from(text, "utf8")),
    description,
  };
}

async function writeEvidence(writers, runs, snapshotsByWriter, divergences) {
  const files = [];
  for (const run of runs) {
    const chunks = tapeChunks(run);
    const tapeNames = chunks.map((_, index) =>
      `${run.writer.commit}-${run.seed}-tape-${String(index + 1).padStart(3, "0")}.json`);
    for (const [index, exchanges] of chunks.entries()) {
      const first = exchanges[0]?.index ?? null;
      const last = exchanges.at(-1)?.index ?? null;
      const body = {
        schema_version: "legacy-baseline-tape.v1",
        writer_commit: run.writer.commit,
        ruleset: run.writer.ruleset,
        seed: run.seed,
        mock_provider: {
          mode: "normal",
          original_source: run.writer.mockSource,
          port: "tools/legacy-baseline/mock-providers.mjs (verbatim decision logic with TypeScript annotations removed)",
        },
        search: {
          initial_tick: run.initialTick,
          final_tick: run.finalTick,
          max_ticks: MAX_SEARCH_TICKS,
        },
        segment: {
          index: index + 1,
          count: chunks.length,
          first_exchange_index: first,
          last_exchange_index: last,
        },
        ...(index === 0
          ? { create_run: run.createRun }
          : { continuation_of: tapeNames[0] }),
        exchanges,
      };
      const text = jsonText(body);
      const fileName = tapeNames[index];
      await writeFile(path.join(FIXTURE_DIR, fileName), text, { encoding: "utf8", flag: "wx" });
      files.push(fileRecord(
        fileName,
        run.writer,
        run.seed,
        "tape",
        text,
        `Transaction tape segment ${index + 1}/${chunks.length}, exchanges ${first}-${last}.`,
      ));
    }

    const digestName = `${run.writer.commit}-${run.seed}-digests.json`;
    const digestBody = {
      schema_version: "legacy-baseline-digests.v1",
      writer_commit: run.writer.commit,
      ruleset: run.writer.ruleset,
      seed: run.seed,
      source_tapes: tapeNames,
      entries: run.digests,
    };
    const digestText = jsonText(digestBody);
    await writeFile(path.join(FIXTURE_DIR, digestName), digestText, { encoding: "utf8", flag: "wx" });
    files.push(fileRecord(
      digestName,
      run.writer,
      run.seed,
      "digests",
      digestText,
      `Independent response-time digest list with ${run.digests.length} committed batches.`,
    ));
  }

  for (const writer of writers) {
    const snapshots = snapshotsByWriter.get(writer.commit);
    for (const role of ["snapshot-a", "snapshot-b", "snapshot-c", "snapshot-d"]) {
      const captured = snapshots.get(role);
      if (captured === undefined) continue;
      const fileName = `${writer.commit}-${role}.json`;
      const text = jsonText(captured.snapshot);
      await writeFile(path.join(FIXTURE_DIR, fileName), text, { encoding: "utf8", flag: "wx" });
      files.push(fileRecord(
        fileName,
        writer,
        captured.observation.seed,
        role,
        text,
        captured.observation.why,
      ));
    }
  }

  for (const divergence of divergences) {
    const writer = writers.find((entry) => entry.commit === divergence.writer_commit);
    if (writer === undefined) throw new Error(`Unknown divergence writer ${divergence.writer_commit}.`);
    const fileName = `${writer.commit}-${divergence.seed}-divergence.json`;
    const text = jsonText(divergence);
    await writeFile(path.join(FIXTURE_DIR, fileName), text, { encoding: "utf8", flag: "wx" });
    const description = divergence.possible
      ? divergence.first_divergence === null
        ? "Current rs_m6.3 replay matched every recorded digest."
        : `Current rs_m6.3 replay first diverged at state_version ${divergence.first_divergence.state_version}.`
      : `Cross-version replay skipped: ${divergence.skipped_reason}`;
    files.push(fileRecord(fileName, writer, divergence.seed, "divergence", text, description));
  }
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

function readmeText(writers, files, snapshotsByWriter, divergences) {
  const lines = [
    "# Legacy baseline fixtures",
    "",
    `這批檔案是 QA 直接啟動 ${writers.length} 個唯讀 legacy checkout，僅透過 localhost HTTP API 錄下的證據。交易帶、逐次提交 digest 與裸存檔均由 \`tools/legacy-baseline/collect.mjs\` 寫出；請勿手改 fixture 內容。`,
    "",
    "## 寫者與產生方式",
    "",
    ...writers.map((writer) =>
      `- \`${writer.commit}\` 的 \`apps/server/src/server.ts\` 實際匯出 \`${writer.ruleset}\`。`),
    "- 每個寫者使用 seed `5f2c9a7e13b40d68` 與 `a17c0de5b1a5e001`，各搜尋 2,000 ticks。",
    "- model proposal 使用同一 checkout 的 `apps/web/src/mock-provider.ts` normal-mode 邏輯；已逐版原樣移植到 `tools/legacy-baseline/mock-providers.mjs`，只移除 TypeScript 型別與未使用的錯誤模式。未讀取 API key，亦未連外。",
    "- 每局依序實際呼叫 create、claim、advance、decisions、proposal、abandon/fallback、save、export；每個 HTTP exchange 都依發生順序寫入 tape。digest 在每個 create/advance/proposal/fallback 回應當下獨立抄錄，包含無事件的 advance。",
    "- tape 超過目標大小時依 exchange 邊界分段；以 `segment.index` 與 exchange index 串回完整順序。",
    "",
    "重新產生（輸出目錄必須先是空的）：",
    "",
    "```powershell",
    "node tools/legacy-baseline/collect.mjs",
    "node tools/legacy-baseline/verify-manifest.mjs",
    "```",
    "",
    "暫存 SQLite 與 server log 會寫到 `.codex-run/legacy-baseline-*`。",
    "",
    "## Save points",
    "",
    "| writer | 條件 | 結果 |",
    "|---|---|---|",
  ];
  const labels = {
    "snapshot-a": "a：普通切點",
    "snapshot-b": "b：非發話動作與待完成意圖",
    "snapshot-c": "c：繞開佔位者的已承諾路徑",
    "snapshot-d": "d：holder 與 owner 不同",
  };
  for (const writer of writers) {
    const snapshots = snapshotsByWriter.get(writer.commit);
    for (const role of Object.keys(labels)) {
      const captured = snapshots.get(role);
      const result = captured === undefined
        ? `兩個 seed、各 ${MAX_SEARCH_TICKS} ticks 內未找到；未強制造資料。`
        : `找到：seed \`${captured.observation.seed}\`，tick ${captured.observation.tick}，seq ${captured.observation.seq}。${captured.observation.why}`;
      lines.push(`| \`${writer.commit}\` | ${labels[role]} | ${result} |`);
    }
  }
  lines.push("", "## Current rs_m6.3 對照", "", "| legacy writer | seed | 結果 |", "|---|---|---|");
  for (const divergence of divergences) {
    const result = !divergence.possible
      ? `無法執行：${divergence.skipped_reason}`
      : divergence.first_divergence === null
        ? `可執行；整份 tape 的 ${divergence.entries.length} 個 digest 均相同。`
        : `可執行；第一個差異在 state_version ${divergence.first_divergence.state_version}（exchange ${divergence.first_divergence.exchange_index}，${divergence.first_divergence.kind}）。`;
    lines.push(`| \`${divergence.writer_commit}\` | \`${divergence.seed}\` | ${result} |`);
  }
  lines.push("", "重播保留 tape 的動作輸出與轉移順序，只映射由伺服器新產生的 run／decision／save ID，以及依當前 context 重算的 base version 與 digest；在第一個差異後停止，避免把已分歧狀態誤當同一條歷史。", "", "## 檔案", "", "| path | role | size | sha256 |", "|---|---:|---:|---|");
  for (const file of files) {
    lines.push(`| \`${file.path}\` | ${file.role} | ${formatBytes(file.bytes)} | \`${file.sha256}\` |`);
  }
  lines.push("", "`manifest.json` 的 sha256 是上表 evidence files 的權威索引；README 與 manifest 本身不自我雜湊。", "");
  return lines.join("\n");
}

async function confirmedRuleset(writer) {
  const source = await readFile(path.join(writer.root, "apps", "server", "src", "server.ts"), "utf8");
  const match = source.match(/ruleset_version:\s*"(rs_[^"]+)"/u);
  if (match?.[1] !== writer.ruleset) {
    throw new Error(`${writer.commit} server.ts reports ${match?.[1] ?? "no ruleset"}, expected ${writer.ruleset}.`);
  }
  return match[1];
}

async function loadBuiltIns(writer) {
  const modulePath = path.join(writer.root, "packages", "engine", "src", "index.ts");
  const engine = await import(`${pathToFileURL(modulePath).href}?writer=${writer.commit}`);
  if (engine.BUILT_IN_WORLD_CONFIG === undefined || engine.BUILT_IN_PROFILES === undefined) {
    throw new Error(`${writer.commit} did not export its built-in sample data.`);
  }
  return {
    worldConfig: engine.BUILT_IN_WORLD_CONFIG,
    profiles: engine.BUILT_IN_PROFILES,
  };
}

async function collect() {
  await access(FIXTURE_DIR);
  const existing = await readdir(FIXTURE_DIR);
  const manifestNames = existing
    .filter((name) => /^manifest(?:-[a-z0-9_.-]+)?\.json$/u.test(name))
    .sort();
  if (existing.length > 0 && manifestNames.length === 0) {
    throw new Error(`Refusing to add evidence beside an unmanifested fixture set in ${FIXTURE_DIR}.`);
  }
  const recordedWriters = new Set();
  for (const manifestName of manifestNames) {
    const manifest = JSON.parse(await readFile(path.join(FIXTURE_DIR, manifestName), "utf8"));
    if (manifest.schema_version !== "legacy-baseline-manifest.v1" ||
        !Array.isArray(manifest.writers) || !Array.isArray(manifest.files)) {
      throw new Error(`Unsupported or malformed legacy fixture manifest: ${manifestName}.`);
    }
    for (const writer of manifest.writers) recordedWriters.add(writer.commit);
  }
  const writersToCollect = WRITERS.filter((writer) => !recordedWriters.has(writer.commit));
  if (writersToCollect.length === 0) {
    console.log("all configured legacy writers are already recorded; no files changed");
    return;
  }
  for (const writer of writersToCollect) {
    const actual = await confirmedRuleset(writer);
    console.log(`${writer.commit}: confirmed ${actual}`);
  }
  const currentRules = await readFile(path.join(ROOT, "packages", "engine", "src", "rulesets.ts"), "utf8");
  if (!/CURRENT_RULESET_VERSION\s*=\s*"rs_m6\.3"/u.test(currentRules)) {
    throw new Error("Current engine no longer reports rs_m6.3; update the baseline brief before collecting.");
  }

  const tempDir = await mkdtemp(path.join(TEMP_PARENT, "legacy-baseline-"));
  console.log(`temporary data: ${tempDir}`);
  const snapshotsByWriter = new Map(writersToCollect.map((writer) => [writer.commit, new Map()]));
  const runs = [];
  for (const writer of writersToCollect) {
    const builtIns = await loadBuiltIns(writer);
    for (const seed of SEEDS) {
      console.log(`collecting ${writer.commit} seed ${seed}...`);
      const run = await playRun(writer, seed, builtIns, snapshotsByWriter.get(writer.commit), tempDir);
      runs.push(run);
      console.log(`  ${run.exchanges.length} exchanges, ${run.digests.length} committed batches, tick ${run.finalTick}`);
    }
  }

  const divergences = [];
  for (const writer of writersToCollect) {
    const run = runs.find((entry) => entry.writer.commit === writer.commit && entry.seed === SEEDS[0]);
    console.log(`replaying ${writer.commit} under rs_m6.3...`);
    const divergence = await replayAgainstCurrent(writer, run, tempDir);
    divergences.push(divergence);
    if (divergence.possible && divergence.first_divergence !== null) {
      console.log(`  first divergence: state_version ${divergence.first_divergence.state_version}`);
    } else if (divergence.possible) {
      console.log("  no digest divergence in the recorded tape");
    } else {
      console.log(`  skipped: ${divergence.skipped_reason}`);
    }
  }

  const files = await writeEvidence(writersToCollect, runs, snapshotsByWriter, divergences);
  const manifest = {
    schema_version: "legacy-baseline-manifest.v1",
    writers: writersToCollect.map((writer) => ({
      commit: writer.commit,
      ruleset: writer.ruleset,
      server_source: `.codex-run/legacy/${writer.commit}/apps/server/src/server.ts`,
      mock_provider_source: writer.mockSource,
    })),
    seeds: SEEDS,
    search_limit_ticks_per_seed: MAX_SEARCH_TICKS,
    files,
  };
  const manifestName = manifestNames.length === 0
    ? BASE_MANIFEST_NAME
    : `manifest-${writersToCollect.map((writer) => writer.ruleset).join("-")}.json`;
  await writeFile(
    path.join(FIXTURE_DIR, manifestName),
    jsonText(manifest, true),
    { encoding: "utf8", flag: "wx" },
  );
  if (manifestNames.length === 0) {
    await writeFile(
      path.join(FIXTURE_DIR, "README.md"),
      readmeText(writersToCollect, files, snapshotsByWriter, divergences),
      { encoding: "utf8", flag: "wx" },
    );
  }
  console.log(`wrote ${files.length} evidence files plus ${manifestName}`);
}

register(
  pathToFileURL(path.join(ROOT, "apps", "server", "scripts", "typescript-loader.mjs")).href,
  pathToFileURL(`${ROOT}${path.sep}`).href,
);
await collect();
