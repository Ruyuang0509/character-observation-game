import { randomBytes } from "node:crypto";

import cookie from "@fastify/cookie";
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from "fastify";

import {
  actionProposalValidator,
  commitResultValidator,
  decisionContextValidator,
  errorResponseValidator,
  saveSnapshotValidator,
  validatorFor,
  type AbandonRequest,
  type ActionProposal,
  type AdvanceRequest,
  type AdvanceResponse,
  type CharacterProfile,
  type CommitResult,
  type DecisionRequest,
  type ErrorCode,
  type ErrorResponse,
  type ModelOutput,
  type PendingDecision,
  type SaveSnapshot,
  type UsageReport,
  type WorldConfig,
  type WorldState,
} from "@cog/contracts";
import {
  BUILT_IN_PROFILES,
  BUILT_IN_WORLD_CONFIG,
  EMPTY_EVENT_CHAIN_HASH,
  SeededRng,
  advance,
  apply,
  applyFallback,
  canActorDecideNow,
  canonicalJson,
  createBuiltInSample,
  createEngineState,
  deferBusyPendingDecisions,
  entityVersion,
  isDecisionStale,
  linesSinceSnapshot,
  issueDecision,
  nextEventChainHash,
  readyPendingDecisions,
  sha256,
  stateHash,
  withStateHash,
  type CanonicalJsonValue,
  type DecisionRecord,
  type EngineState,
  type InFlightAction,
} from "@cog/engine";

import { GameDatabase, type StoredDecision, type StoredRun } from "./database.js";
import { AppError, errorResponse, statusFor } from "./errors.js";

export interface ServerClock {
  now(): Date;
}

export interface ServerOptions {
  readonly databasePath?: string;
  readonly clock?: ServerClock;
  readonly leaseSeconds?: number;
  readonly decisionGraceTicks?: number;
  readonly maxModelCalls?: number;
}

export type CogServer = FastifyInstance & { readonly gameDatabase: GameDatabase };

interface CreateRunBody {
  readonly world_config: WorldConfig;
  readonly profiles: CharacterProfile[];
  readonly seed?: string;
}

const SESSION_COOKIE = "cog_session";
const DEFAULT_SEED = "5f2c9a7e13b40d68";

function id(prefix: "run" | "dec" | "prp" | "sav" | "req" | "ply" | "ses"): string {
  return prefix + "_" + randomBytes(10).toString("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unknownField(errors: readonly { readonly keyword?: string }[] | null | undefined): boolean {
  return errors?.some((error) => error.keyword === "additionalProperties") ?? false;
}

function validateBody<T>(name: Parameters<typeof validatorFor>[0], value: unknown): T {
  const validator = validatorFor<T>(name);
  if (validator(value)) return value;
  throw new AppError(unknownField(validator.errors) ? "UNKNOWN_FIELD" : "SCHEMA_INVALID");
}

function validateCreateRun(value: unknown): CreateRunBody {
  if (!isRecord(value)) throw new AppError("SCHEMA_INVALID");
  const allowed = new Set(["world_config", "profiles", "seed"]);
  if (Object.keys(value).some((key) => !allowed.has(key))) throw new AppError("UNKNOWN_FIELD");
  const worldConfig = validateBody<WorldConfig>("WorldConfig", value["world_config"]);
  const profilesValue = value["profiles"];
  if (!Array.isArray(profilesValue) || profilesValue.length < 1 || profilesValue.length > 8) {
    throw new AppError("SCHEMA_INVALID");
  }
  const profiles = profilesValue.map((profile) => validateBody<CharacterProfile>("CharacterProfile", profile));
  const seed = value["seed"];
  if (seed !== undefined && (typeof seed !== "string" || !/^[0-9a-f]{16}$/u.test(seed))) {
    throw new AppError("SCHEMA_INVALID");
  }
  return { world_config: worldConfig, profiles, ...(seed === undefined ? {} : { seed }) };
}

function createInitialState(body: CreateRunBody, runId: string, seed: string): EngineState {
  const builtInIds = new Set(BUILT_IN_PROFILES.map((profile) => profile.character_id));
  const useBuiltIn = body.world_config.world_id === BUILT_IN_WORLD_CONFIG.world_id &&
    body.profiles.length === BUILT_IN_PROFILES.length &&
    body.profiles.every((profile) => builtInIds.has(profile.character_id));
  if (useBuiltIn) {
    const sample = createBuiltInSample(seed);
    return withStateHash({
      ...sample,
      worldConfig: body.world_config,
      profiles: body.profiles,
      world: { ...sample.world, run_id: runId },
    });
  }

  const firstLocation = body.world_config.scene.locations[0];
  if (firstLocation === undefined) throw new AppError("SCHEMA_INVALID");
  const blocked = new Set(body.world_config.scene.grid.blocked_tiles.map((position) => position.x + "," + position.y));
  const positions: Array<{ x: number; y: number }> = [];
  for (let y = firstLocation.bounds.y; y < firstLocation.bounds.y + firstLocation.bounds.h; y += 1) {
    for (let x = firstLocation.bounds.x; x < firstLocation.bounds.x + firstLocation.bounds.w; x += 1) {
      if (!blocked.has(x + "," + y)) positions.push({ x, y });
    }
  }
  if (positions.length < body.profiles.length) throw new AppError("SCHEMA_INVALID");
  const characters = body.profiles.map((profile, index) => ({
    character_id: profile.character_id,
    entity_version: 1,
    status: "active" as const,
    location_id: firstLocation.location_id,
    position: positions[index] ?? { x: firstLocation.bounds.x, y: firstLocation.bounds.y },
    current_action: null,
    needs: { hunger: 40, energy: 40, social: 40, fun: 40 },
    mood: { valence: 0, arousal: 30, label: "calm" as const },
    inventory: [],
    short_term_intent: null,
    conversation_id: null,
  }));
  return createEngineState({
    worldConfig: body.world_config,
    profiles: body.profiles,
    runId,
    seed,
    characters: characters as WorldState["characters"],
    itemHolders: Object.fromEntries(body.world_config.items.map((item) => [
      item.item_id,
      { kind: "location" as const, id: firstLocation.location_id },
    ])),
  });
}

function retainOpenDecisionRecords(
  state: EngineState,
  openDecisionIds: ReadonlySet<string>,
): EngineState {
  const decisions = Object.fromEntries(Object.entries(state.runtime.decisions)
    .filter(([decisionId]) => openDecisionIds.has(decisionId)));
  if (Object.keys(decisions).length === Object.keys(state.runtime.decisions).length) return state;
  return { ...state, runtime: { ...state.runtime, decisions } };
}

/** The engine's record carries the conversation snapshot; the stored row only the read set. */
function staleCheckRecord(state: EngineState, decision: StoredDecision): Pick<DecisionRecord, "readSet" | "conversationSnapshot"> {
  return state.runtime.decisions[decision.decisionId] ?? { readSet: decision.readSet };
}

function removeActorDecisionRecords(state: EngineState, actorId: string): EngineState {
  const decisions = Object.fromEntries(Object.entries(state.runtime.decisions)
    .filter(([, decision]) => decision.actorId !== actorId));
  if (Object.keys(decisions).length === Object.keys(state.runtime.decisions).length) return state;
  return { ...state, runtime: { ...state.runtime, decisions } };
}

const PENDING_PRIORITY: Record<PendingDecision["reason"], number> = {
  addressed: 7,
  interrupted: 6,
  perceived_event: 5,
  thread_beat: 4,
  plan_complete: 3,
  need_urgent: 2,
  idle: 1,
};

/** Put an invalidated lease's trigger back before removing its runtime record. */
function invalidateDecisionLease(state: EngineState, decision: StoredDecision): EngineState {
  const trigger = state.runtime.decisions[decision.decisionId]?.trigger ?? {
    actor_id: decision.actorId,
    reason: decision.context.trigger.reason,
    source_event_id: decision.context.trigger.source_event_id,
    not_before_tick: decision.issuedTick,
  };
  const alreadyQueued = state.pendingDecisions.some((pending) =>
    pending.actor_id === trigger.actor_id && pending.reason === trigger.reason);
  const pendingDecisions = (alreadyQueued
    ? state.pendingDecisions
    : [...state.pendingDecisions, trigger])
    .sort((left, right) =>
      PENDING_PRIORITY[right.reason] - PENDING_PRIORITY[left.reason] ||
      left.not_before_tick - right.not_before_tick ||
      left.actor_id.localeCompare(right.actor_id));
  return deferBusyPendingDecisions({
    ...removeActorDecisionRecords(state, decision.actorId),
    pendingDecisions,
  });
}

function changedBetween(before: EngineState, after: EngineState): CommitResult["changed"] {
  const changedBy = <T>(left: readonly T[], right: readonly T[], key: (value: T) => string): T[] => {
    const old = new Map(left.map((value) => [key(value), JSON.stringify(value)]));
    return right.filter((value) => old.get(key(value)) !== JSON.stringify(value));
  };
  return {
    characters: changedBy(before.world.characters, after.world.characters, (value) => value.character_id),
    relationships: changedBy(before.world.relationships, after.world.relationships, (value) => value.from_id + ":" + value.to_id),
    objects: changedBy(before.world.objects, after.world.objects, (value) => value.object_id),
    items: changedBy(before.world.items, after.world.items, (value) => value.item_id),
    threads: changedBy(before.world.threads, after.world.threads, (value) => value.thread_id),
  };
}

function commitResult(before: EngineState, after: EngineState, events: EngineState["events"], decisionId: string, proposalId: string | null): CommitResult {
  const result: CommitResult = {
    schema_version: "cog.v1",
    status: "committed",
    replayed: false,
    run_id: after.world.run_id,
    decision_id: decisionId,
    proposal_id: proposalId,
    state_version: after.world.state_version,
    sim_tick: after.world.sim_tick,
    events: events as CommitResult["events"],
    changed: changedBetween(before, after),
    memories_written: after.memories.slice(before.memories.length).map((memory) => memory.memory_id),
    pending_decisions: readyPendingDecisions(after),
    state_hash: after.world.state_hash,
  };
  if (!commitResultValidator(result)) throw selfCheckFailure("commitResultValidator", commitResultValidator.errors);
  return result;
}

function proposalHash(value: unknown): string {
  return "sha256:" + sha256(canonicalJson(value as CanonicalJsonValue));
}

function replayedResult(json: string): CommitResult {
  const result = JSON.parse(json) as CommitResult;
  return { ...result, replayed: true };
}

function eventChainHead(events: SaveSnapshot["events"]): string {
  let head = EMPTY_EVENT_CHAIN_HASH;
  for (const event of events) {
    head = nextEventChainHash(head, event as unknown as CanonicalJsonValue);
  }
  return head;
}

function snapshotHistoryIsValid(snapshot: SaveSnapshot): boolean {
  return snapshot.state.run_id === snapshot.run_id &&
    snapshot.state.last_event_seq === snapshot.events.length &&
    snapshot.events.every((event, index) =>
      event.run_id === snapshot.run_id &&
      event.seq === index + 1 &&
      event.event_id === "evt_" + String(index + 1).padStart(6, "0")) &&
    eventChainHead(snapshot.events) === snapshot.event_chain_head &&
    stateHash(snapshot.state) === snapshot.state.state_hash;
}

function snapshotFor(run: StoredRun, saveId: string, label: string, createdAt: string): SaveSnapshot {
  const snapshot: SaveSnapshot = {
    schema_version: "cog.v1",
    save_id: saveId,
    run_id: run.runId,
    created_at: createdAt,
    label,
    versions: {
      engine_version: "0.1.0",
      ruleset_version: "rs_core.1",
      content_version: run.state.worldConfig.content_version,
      prompt_template_version: "pt_char_action.1",
      log_template_version: "lt_zh_tw.1",
    },
    seed: run.seed,
    world_config: run.state.worldConfig,
    profiles: run.state.profiles as SaveSnapshot["profiles"],
    state: run.state.world,
    memories: run.state.memories,
    events: run.state.events,
    event_chain_head: run.state.eventChainHead,
  };
  if (!saveSnapshotValidator(snapshot)) throw selfCheckFailure("saveSnapshotValidator", saveSnapshotValidator.errors);
  return snapshot;
}

function restoredInFlight(
  snapshot: SaveSnapshot,
  previousRuntime: EngineState["runtime"] | undefined,
): Readonly<Record<string, InFlightAction>> {
  const inFlight: Record<string, InFlightAction> = {};
  for (const character of snapshot.state.characters) {
    const current = character.current_action;
    if (current === null) continue;
    const started = snapshot.events.find((event) => event.event_id === current.started_event_id);
    const payload = started?.payload ?? {};
    const path = current.path === undefined || current.path.length === 0
      ? [{ ...character.position }]
      : current.path;
    const destination = path.at(-1) ?? character.position;
    const targetObject = snapshot.world_config.scene.objects.find((object) =>
      object.object_id === current.target_id);
    const targetLocation = snapshot.world_config.scene.locations.find((location) =>
      location.location_id === current.target_id ||
      (destination.x >= location.bounds.x && destination.y >= location.bounds.y &&
        destination.x < location.bounds.x + location.bounds.w &&
        destination.y < location.bounds.y + location.bounds.h));
    const reservedObjectIds = Array.isArray(payload["reserved_object_ids"])
      ? payload["reserved_object_ids"].filter((value): value is string => typeof value === "string")
      : [];
    const itemMode = payload["item_mode"];
    const output: ModelOutput = {
      action_type: current.action_type,
      target_id: current.target_id,
      affordance_id: current.affordance_id ?? "none",
      item_id: current.item_id ?? "none",
      item_mode: itemMode === "consume" || itemMode === "give" || itemMode === "place" ? itemMode : "none",
      utterance: "",
      tone: "none",
      share_fact_id: "none",
      wait_minutes: typeof payload["wait_minutes"] === "number" ? payload["wait_minutes"] : 0,
      intent: "",
      appraisal: { target_id: "none", feeling: "none" },
      desired_but_unavailable: "",
    };
    let pathIndex = 0;
    for (let index = 0; index < path.length; index += 1) {
      if (path[index]?.x === character.position.x && path[index]?.y === character.position.y) pathIndex = index;
    }
    inFlight[character.character_id] = {
      output,
      proposalId: started?.proposal_id ?? null,
      decisionId: started?.decision_id ?? null,
      source: started?.source ?? "rule",
      destination,
      targetLocationId: targetObject?.location_id ?? targetLocation?.location_id ?? character.location_id,
      reservedObjectIds,
      itemOwnerAtStart: current.item_id === undefined
        ? null
        : previousRuntime?.items[current.item_id]?.ownerId ?? null,
      pathIndex,
    };
  }
  return inFlight;
}

function stateFromSnapshot(
  snapshot: SaveSnapshot,
  runId: string,
  previousRuntime?: EngineState["runtime"],
): EngineState {
  const profileFactTexts = Object.fromEntries(snapshot.profiles.flatMap((profile) => [
    ...profile.backstory_facts.map((fact) => [fact.fact_id, fact.text] as const),
    ...profile.secrets.map((fact) => [fact.fact_id, fact.text] as const),
  ]));
  const knownFactIds = new Set(snapshot.state.knowledge.map((entry) => entry.fact_id));
  const factTexts = {
    ...profileFactTexts,
    ...Object.fromEntries(Object.entries(previousRuntime?.factTexts ?? {}).filter(([factId]) =>
      knownFactIds.has(factId))),
  };
  const events = snapshot.events.map((event) => ({ ...event, run_id: runId }));
  const lastModelDecisionTick = Object.fromEntries(snapshot.profiles.flatMap((profile) => {
    const modelTicks = events
      .filter((event) => event.actor_id === profile.character_id && event.source === "model")
      .map((event) => event.tick);
    return modelTicks.length === 0
      ? []
      : [[profile.character_id, Math.max(...modelTicks)]];
  }));
  const items = Object.fromEntries(snapshot.world_config.items.map((definition) => [
    definition.item_id,
    { definition, ownerId: previousRuntime?.items[definition.item_id]?.ownerId ?? null },
  ]));
  return {
    worldConfig: snapshot.world_config,
    profiles: snapshot.profiles,
    world: { ...snapshot.state, run_id: runId },
    memories: snapshot.memories,
    events,
    pendingDecisions: [],
    eventChainHead: eventChainHead(events),
    runtime: {
      decisions: {},
      inFlight: restoredInFlight(snapshot, previousRuntime),
      items,
      factTexts,
      lastModelDecisionTick,
    },
  };
}

// A response that fails its own contract is a server bug: report INTERNAL, and with COG_DEBUG_ERRORS=1 log which
// contract failed and the validator's error paths (schema paths only, no payload values).
function selfCheckFailure(contract: string, errors: unknown): AppError {
  if (process.env["COG_DEBUG_ERRORS"] === "1") {
    const paths = Array.isArray(errors)
      ? errors.map((entry) => isRecord(entry) ? String(entry["instancePath"]) + " " + String(entry["message"]) : "?")
      : [];
    console.error("[cog-server] response failed its contract", contract, paths.slice(0, 10));
  }
  return new AppError("INTERNAL");
}

export async function createServer(options: ServerOptions = {}): Promise<CogServer> {
  const database = new GameDatabase(options.databasePath ?? process.env["COG_DATABASE_PATH"] ?? "cog.sqlite");
  const clock = options.clock ?? { now: () => new Date() };
  const leaseSeconds = options.leaseSeconds ?? 120;
  const graceTicks = options.decisionGraceTicks ?? 5;
  const maxModelCalls = options.maxModelCalls ?? 3;
  const app = Fastify({ logger: false });
  await app.register(cookie);
  const players = new WeakMap<FastifyRequest, string>();
  const queues = new Map<string, Promise<void>>();

  Object.defineProperty(app, "gameDatabase", { value: database, enumerable: true });

  async function withRunLock<T>(runId: string, task: () => Promise<T> | T): Promise<T> {
    const previous = queues.get(runId) ?? Promise.resolve();
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => gate);
    queues.set(runId, tail);
    await previous;
    try {
      return await task();
    } finally {
      release();
      if (queues.get(runId) === tail) queues.delete(runId);
    }
  }

  function playerId(request: FastifyRequest): string {
    const player = players.get(request);
    if (player === undefined) throw new AppError("INTERNAL");
    return player;
  }

  function ownedRun(request: FastifyRequest, runId: string): StoredRun {
    const run = database.getRun(runId, playerId(request));
    if (run === undefined) throw new AppError("RUN_NOT_FOUND", { details: { run_id: runId } });
    return run;
  }

  function writableRun(request: FastifyRequest, runId: string): StoredRun {
    const run = ownedRun(request, runId);
    const epoch = request.headers["x-run-lock-epoch"];
    if (typeof epoch !== "string" || epoch !== String(run.lockEpoch) || run.lockEpoch === 0) {
      throw new AppError("RUN_LOCKED", { details: { run_id: runId, current_state_version: run.state.world.state_version } });
    }
    return run;
  }

  function verifyDecision(run: StoredRun, decisionId: string): StoredDecision {
    const decision = database.getDecision(run.runId, decisionId);
    if (decision === undefined) {
      throw new AppError("DECISION_NOT_FOUND", { details: { run_id: run.runId, decision_id: decisionId } });
    }
    if (clock.now().getTime() > decision.expiresAtMs) {
      if (decision.status === "open") {
        const invalidated = invalidateDecisionLease(deferBusyPendingDecisions(run.state), decision);
        database.commitState(
          run.runId,
          invalidated,
          run.state.events.length,
          run.state.memories.length,
          { expiredDecisionIds: [decision.decisionId] },
        );
      }
      throw new AppError("DECISION_EXPIRED", { details: { run_id: run.runId, decision_id: decisionId } });
    }
    if (decision.status !== "open") {
      throw new AppError("DECISION_ALREADY_RESOLVED", { details: { run_id: run.runId, decision_id: decisionId } });
    }
    return decision;
  }

  app.addHook("onRequest", async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE];
    let player = token === undefined ? undefined : database.playerForSession(token);
    if (player === undefined) {
      const sessionToken = id("ses");
      player = id("ply");
      database.createSession(sessionToken, player, clock.now().toISOString());
      reply.setCookie(SESSION_COOKIE, sessionToken, {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
      });
    }
    players.set(request, player);
  });

  app.setErrorHandler((caught, request, reply) => {
    // Opt-in diagnostics: logs the error (never request bodies or headers) when COG_DEBUG_ERRORS=1.
    if (process.env["COG_DEBUG_ERRORS"] === "1" && !(caught instanceof AppError)) {
      console.error("[cog-server] unexpected error on", request.method, request.routeOptions.url, caught);
    }
    const error = caught instanceof AppError
      ? caught
      : (isRecord(caught) && (caught["code"] === "FST_ERR_CTP_INVALID_JSON" || caught["statusCode"] === 400))
        ? new AppError("SCHEMA_INVALID")
        : new AppError("INTERNAL");
    const response = errorResponse(error, id("req"));
    if (!errorResponseValidator(response)) {
      reply.status(500).send({
        schema_version: "cog.v1",
        request_id: id("req"),
        error: {
          code: "INTERNAL",
          http_status: 500,
          message: "伺服器暫時無法完成請求。",
          retryable: true,
          retry_hint: { kind: "resend_same", attempts_left: 0 },
          violations: [],
        },
      } satisfies ErrorResponse);
      return;
    }
    reply.status(statusFor(error)).send(response);
  });

  app.post("/v1/runs", async (request, reply) => {
    const body = validateCreateRun(request.body);
    const runId = id("run");
    const seed = body.seed ?? DEFAULT_SEED;
    const state = createInitialState(body, runId, seed);
    database.createRun(runId, playerId(request), seed, state, clock.now().toISOString());
    reply.status(201).send({
      schema_version: "cog.v1",
      run_id: runId,
      state_version: state.world.state_version,
      sim_tick: state.world.sim_tick,
      state: state.world,
      events: state.events,
      event_chain_head: state.eventChainHead,
    });
  });

  app.get<{ Params: { runId: string } }>("/v1/runs/:runId", async (request) => {
    const run = ownedRun(request, request.params.runId);
    return {
      schema_version: "cog.v1",
      run_id: run.runId,
      state_version: run.state.world.state_version,
      sim_tick: run.state.world.sim_tick,
      state_hash: run.state.world.state_hash,
      event_count: run.state.events.length,
      world_config: run.state.worldConfig,
      state: run.state.world,
      memory_counts: Object.fromEntries(run.state.profiles.map((profile) => [
        profile.character_id,
        run.state.memories.filter((memory) => memory.owner_id === profile.character_id).length,
      ])),
      usage: run.usage,
    };
  });

  app.post<{ Params: { runId: string } }>("/v1/runs/:runId/claim", async (request) => {
    ownedRun(request, request.params.runId);
    const epoch = database.claimRun(request.params.runId, playerId(request));
    if (epoch === undefined) throw new AppError("RUN_NOT_FOUND");
    return { schema_version: "cog.v1", run_id: request.params.runId, run_lock_epoch: epoch };
  });

  app.get<{ Params: { runId: string } }>("/v1/runs/:runId/state", async (request) =>
    ownedRun(request, request.params.runId).state.world);

  app.post<{ Params: { runId: string } }>("/v1/runs/:runId/advance", async (request) =>
    withRunLock(request.params.runId, () => {
      const run = writableRun(request, request.params.runId);
      const body = validateBody<AdvanceRequest>("AdvanceRequest", request.body);
      const now = clock.now().getTime();
      let reconciledState = deferBusyPendingDecisions(run.state);
      const open: StoredDecision[] = [];
      const expiredDecisionIds: string[] = [];
      for (const decision of database.openDecisions(run.runId)) {
        if (now <= decision.expiresAtMs && canActorDecideNow(reconciledState, decision.actorId)) {
          open.push(decision);
        } else {
          reconciledState = invalidateDecisionLease(reconciledState, decision);
          expiredDecisionIds.push(decision.decisionId);
        }
      }
      reconciledState = retainOpenDecisionRecords(
        reconciledState,
        new Set(open.map((decision) => decision.decisionId)),
      );
      const remaining = open.length === 0
        ? body.max_ticks
        : Math.max(0, Math.min(...open.map((decision) => decision.issuedTick + graceTicks - run.state.world.sim_tick)));
      const ticks = Math.min(body.max_ticks, remaining);
      if (ticks === 0) {
        const response: AdvanceResponse = {
          schema_version: "cog.v1",
          state_version: reconciledState.world.state_version,
          sim_tick: reconciledState.world.sim_tick,
          events: [],
          pending_decisions: readyPendingDecisions(reconciledState),
          stopped_by: "decision_grace",
          state_hash: reconciledState.world.state_hash,
        };
        { const selfCheck = validatorFor<AdvanceResponse>("AdvanceResponse"); if (!selfCheck(response)) throw selfCheckFailure("AdvanceResponse", selfCheck.errors); }
        if (reconciledState !== run.state || expiredDecisionIds.length > 0) {
          database.commitState(
            run.runId,
            reconciledState,
            run.state.events.length,
            run.state.memories.length,
            { expiredDecisionIds },
          );
        }
        return response;
      }
      const advanced = advance(
        reconciledState,
        ticks,
        new SeededRng(reconciledState.world.rng_state),
      );
      const response: AdvanceResponse = {
        schema_version: "cog.v1",
        state_version: advanced.newState.world.state_version,
        sim_tick: advanced.newState.world.sim_tick,
        events: advanced.events,
        pending_decisions: readyPendingDecisions(advanced.newState),
        stopped_by: ticks < body.max_ticks ? "decision_grace" : "max_ticks",
        state_hash: advanced.newState.world.state_hash,
      };
      { const selfCheck = validatorFor<AdvanceResponse>("AdvanceResponse"); if (!selfCheck(response)) throw selfCheckFailure("AdvanceResponse", selfCheck.errors); }
      database.commitState(
        run.runId,
        advanced.newState,
        run.state.events.length,
        run.state.memories.length,
        { expiredDecisionIds },
      );
      return response;
    }));

  app.post<{ Params: { runId: string } }>("/v1/runs/:runId/decisions", async (request, reply) =>
    withRunLock(request.params.runId, () => {
      const run = writableRun(request, request.params.runId);
      const body = validateBody<DecisionRequest>("DecisionRequest", request.body);
      if (!run.state.world.characters.some((character) => character.character_id === body.actor_id)) {
        throw new AppError("DECISION_NOT_FOUND", { details: { run_id: run.runId } });
      }
      const existing = database.getOpenDecision(run.runId, body.actor_id);
      let decisionState = deferBusyPendingDecisions(run.state);
      const expiredDecisionIds: string[] = [];
      if (!canActorDecideNow(decisionState, body.actor_id)) {
        if (existing !== undefined) {
          decisionState = invalidateDecisionLease(decisionState, existing);
          expiredDecisionIds.push(existing.decisionId);
        } else {
          decisionState = removeActorDecisionRecords(decisionState, body.actor_id);
        }
        database.commitState(
          run.runId,
          decisionState,
          run.state.events.length,
          run.state.memories.length,
          { expiredDecisionIds },
        );
        return reply.status(204).send();
      }
      if (existing !== undefined && clock.now().getTime() <= existing.expiresAtMs) {
        if (!isDecisionStale(decisionState, staleCheckRecord(decisionState, existing))) {
          reply.status(201);
          return existing.context;
        }
      }
      if (existing !== undefined) {
        decisionState = invalidateDecisionLease(decisionState, existing);
        expiredDecisionIds.push(existing.decisionId);
      } else {
        decisionState = removeActorDecisionRecords(decisionState, body.actor_id);
      }
      const decisionId = id("dec");
      const expiresAt = new Date(clock.now().getTime() + leaseSeconds * 1000);
      const countRow = database.raw.prepare("SELECT COUNT(*) AS count FROM decisions WHERE run_id = ?")
        .get(run.runId) as { count: number };
      const trigger = readyPendingDecisions(decisionState).find((pending) =>
        pending.actor_id === body.actor_id);
      const issued = issueDecision(decisionState, {
        actorId: body.actor_id,
        decisionId,
        turnId: countRow.count + 1,
        leaseExpiresAt: expiresAt.toISOString(),
        ...(trigger === undefined ? {} : { trigger }),
        maxModelCalls,
      });
      const context = issued.context;
      if (!decisionContextValidator(context)) throw selfCheckFailure("decisionContextValidator", decisionContextValidator.errors);
      const nextState: EngineState = {
        ...issued.newState,
        runtime: {
          ...issued.newState.runtime,
          decisions: {
            ...issued.newState.runtime.decisions,
            [decisionId]: {
              ...(issued.newState.runtime.decisions[decisionId] ?? {
                actorId: context.actor_id,
                legalActions: context.legal_actions,
                readSet: context.read_set,
                contextDigest: context.context_digest,
                trigger: {
                  actor_id: context.actor_id,
                  reason: context.trigger.reason,
                  source_event_id: context.trigger.source_event_id,
                  not_before_tick: context.sim_tick,
                },
              }),
            },
          },
        },
      };
      const decision: StoredDecision = {
        decisionId,
        runId: run.runId,
        actorId: context.actor_id,
        issuedTick: decisionState.world.sim_tick,
        expiresAtMs: expiresAt.getTime(),
        maxModelCalls: context.max_model_calls,
        attemptsUsed: 0,
        contextDigest: context.context_digest,
        readSet: context.read_set,
        context,
        status: "open",
      };
      database.insertDecision(run.runId, nextState, decision, expiredDecisionIds);
      reply.status(201);
      return context;
    }));

  app.post<{ Params: { runId: string; decisionId: string } }>(
    "/v1/runs/:runId/decisions/:decisionId/proposals",
    async (request) => withRunLock(request.params.runId, () => {
      const run = writableRun(request, request.params.runId);
      const hash = proposalHash(request.body);
      const rawProposalId = isRecord(request.body) ? request.body["proposal_id"] : undefined;
      if (typeof rawProposalId === "string") {
        const stored = database.getProposal(run.runId, rawProposalId);
        if (stored !== undefined) {
          if (stored.proposal_hash !== hash) {
            throw new AppError("IDEMPOTENCY_CONFLICT", {
              details: { run_id: run.runId, decision_id: request.params.decisionId, proposal_id: rawProposalId },
            });
          }
          return replayedResult(stored.result_json);
        }
      }
      if (!actionProposalValidator(request.body)) {
        throw new AppError(unknownField(actionProposalValidator.errors) ? "UNKNOWN_FIELD" : "SCHEMA_INVALID");
      }
      const proposal = request.body;
      const decision = verifyDecision(run, request.params.decisionId);
      if (proposal.decision_id !== request.params.decisionId || proposal.run_id !== run.state.world.run_id) {
        throw new AppError("DECISION_NOT_FOUND", {
          details: { run_id: run.runId, decision_id: request.params.decisionId, proposal_id: proposal.proposal_id },
        });
      }
      if (
        proposal.context_digest !== decision.contextDigest ||
        proposal.base_state_version !== decision.context.base_state_version
      ) {
        throw new AppError("CONTEXT_DIGEST_MISMATCH", {
          details: { run_id: run.runId, decision_id: decision.decisionId, proposal_id: proposal.proposal_id },
        });
      }
      if (decision.attemptsUsed >= decision.maxModelCalls || proposal.attempt > decision.maxModelCalls) {
        // attemptsUsed is the server-side count of failed submissions; proposal.attempt is only a sanity bound.
        throw new AppError("ATTEMPTS_EXHAUSTED", {
          details: { run_id: run.runId, decision_id: decision.decisionId, proposal_id: proposal.proposal_id },
        });
      }
      if (isDecisionStale(run.state, staleCheckRecord(run.state, decision), proposal.output.action_type)) {
        if (process.env["COG_DEBUG_ERRORS"] === "1") {
          const changed = Object.entries(decision.readSet)
            .filter(([entityId, version]) => entityVersion(run.state, entityId) !== version)
            .map(([entityId, version]) => entityId + ":" + version + "->" + String(entityVersion(run.state, entityId)));
          const lines = linesSinceSnapshot(run.state, staleCheckRecord(run.state, decision).conversationSnapshot);
          console.error("[cog-server] stale context", decision.context.actor_id, changed.join(" "), "lines_since_snapshot=" + lines);
        }
        database.recordDecisionAttempt(decision.decisionId);
        throw new AppError("STALE_CONTEXT", {
          details: {
            run_id: run.runId,
            decision_id: decision.decisionId,
            proposal_id: proposal.proposal_id,
            current_state_version: run.state.world.state_version,
          },
          attemptsLeft: Math.max(0, decision.maxModelCalls - (decision.attemptsUsed + 1)),
        });
      }
      const applied = apply(run.state, proposal, new SeededRng(run.state.world.rng_state));
      if (!applied.ok) {
        database.recordDecisionAttempt(decision.decisionId);
        throw new AppError(applied.error.code, {
          violations: applied.error.violations,
          details: {
            run_id: run.runId,
            decision_id: decision.decisionId,
            proposal_id: proposal.proposal_id,
            current_state_version: run.state.world.state_version,
          },
          attemptsLeft: Math.max(0, decision.maxModelCalls - (decision.attemptsUsed + 1)),
        });
      }
      const result = commitResult(run.state, applied.newState, applied.events, decision.decisionId, proposal.proposal_id);
      database.commitState(run.runId, applied.newState, run.state.events.length, run.state.memories.length, {
        decisionId: decision.decisionId,
        proposal: { proposalId: proposal.proposal_id, proposalHash: hash, result },
      });
      return result;
    }),
  );

  app.post<{ Params: { runId: string; decisionId: string } }>(
    "/v1/runs/:runId/decisions/:decisionId/abandon",
    async (request, reply) => withRunLock(request.params.runId, () => {
      const run = writableRun(request, request.params.runId);
      validateBody<AbandonRequest>("AbandonRequest", request.body);
      const decision = verifyDecision(run, request.params.decisionId);
      const decisionState = deferBusyPendingDecisions(run.state);
      if (!canActorDecideNow(decisionState, decision.actorId)) {
        const requeued = invalidateDecisionLease(decisionState, decision);
        database.commitState(
          run.runId,
          requeued,
          run.state.events.length,
          run.state.memories.length,
          { expiredDecisionIds: [decision.decisionId] },
        );
        return reply.status(204).send();
      }
      if (isDecisionStale(decisionState, staleCheckRecord(decisionState, decision))) {
        throw new AppError("STALE_CONTEXT", { details: { run_id: run.runId, decision_id: decision.decisionId } });
      }
      const applied = applyFallback(
        decisionState,
        decision.decisionId,
        id("prp"),
        decision.contextDigest,
      );
      if (!applied.ok) throw new AppError(applied.error.code, { violations: applied.error.violations });
      const result = commitResult(decisionState, applied.newState, applied.events, decision.decisionId, null);
      database.commitState(run.runId, applied.newState, decisionState.events.length, decisionState.memories.length, {
        decisionId: decision.decisionId,
      });
      return result;
    }),
  );

  app.get<{ Params: { runId: string }; Querystring: { after_seq?: string; limit?: string } }>(
    "/v1/runs/:runId/events",
    async (request) => {
      const run = ownedRun(request, request.params.runId);
      const afterSeq = Number(request.query.after_seq ?? "0");
      const limit = Number(request.query.limit ?? "100");
      if (!Number.isInteger(afterSeq) || afterSeq < 0 || !Number.isInteger(limit) || limit < 1 || limit > 500) {
        throw new AppError("SCHEMA_INVALID", { details: { run_id: run.runId } });
      }
      const events = database.events(run.runId, afterSeq, limit);
      return { schema_version: "cog.v1", events, next_after_seq: events.at(-1)?.seq ?? afterSeq };
    },
  );

  app.post<{ Params: { runId: string } }>("/v1/runs/:runId/saves", async (request, reply) =>
    withRunLock(request.params.runId, () => {
      const run = writableRun(request, request.params.runId);
      if (!isRecord(request.body)) throw new AppError("SCHEMA_INVALID");
      if (Object.keys(request.body).some((key) => key !== "label")) throw new AppError("UNKNOWN_FIELD");
      const label = request.body["label"];
      if (typeof label !== "string" || label.length > 60) throw new AppError("SCHEMA_INVALID");
      const saveId = id("sav");
      const snapshot = snapshotFor(run, saveId, label, clock.now().toISOString());
      database.createSave(snapshot, playerId(request));
      reply.status(201);
      return { schema_version: "cog.v1", save_id: saveId };
    }));

  app.get<{ Params: { saveId: string } }>("/v1/saves/:saveId/export", async (request) => {
    const snapshot = database.getSave(request.params.saveId, playerId(request));
    if (snapshot === undefined) throw new AppError("RUN_NOT_FOUND");
    if (!saveSnapshotValidator(snapshot)) throw selfCheckFailure("saveSnapshotValidator", saveSnapshotValidator.errors);
    return snapshot;
  });

  // P1 addition: load-in-place is required by spec 5.14/acceptance 5 but is absent from the spec 6.1 endpoint table.
  app.post<{ Params: { saveId: string } }>("/v1/saves/:saveId/load", async (request) => {
    const snapshot = database.getSave(request.params.saveId, playerId(request));
    if (snapshot === undefined) throw new AppError("RUN_NOT_FOUND");
    if (!saveSnapshotValidator(snapshot)) throw new AppError("SCHEMA_INVALID");
    return withRunLock(snapshot.run_id, () => {
      const run = writableRun(request, snapshot.run_id);
      if (!snapshotHistoryIsValid(snapshot)) throw new AppError("SCHEMA_INVALID");
      const restored = stateFromSnapshot(snapshot, run.runId, run.state.runtime);
      database.loadSave(run.runId, restored, snapshot);
      return {
        schema_version: "cog.v1",
        run_id: run.runId,
        state_version: restored.world.state_version,
        sim_tick: restored.world.sim_tick,
        state_hash: restored.world.state_hash,
        event_count: restored.events.length,
      };
    });
  });

  app.post("/v1/saves/import", async (request, reply) => {
    const snapshot = validateBody<SaveSnapshot>("SaveSnapshot", request.body);
    if (!snapshotHistoryIsValid(snapshot)) throw new AppError("SCHEMA_INVALID");
    const runId = id("run");
    const saveId = id("sav");
    const createdAt = clock.now().toISOString();
    const state = stateFromSnapshot(snapshot, runId);
    const importedSnapshot: SaveSnapshot = {
      ...snapshot,
      save_id: saveId,
      run_id: runId,
      created_at: createdAt,
      state: state.world,
      events: state.events,
      event_chain_head: state.eventChainHead,
    };
    if (!saveSnapshotValidator(importedSnapshot) || !snapshotHistoryIsValid(importedSnapshot)) {
      throw new AppError("INTERNAL");
    }
    database.importRun(runId, playerId(request), snapshot.seed, state, importedSnapshot, createdAt);
    reply.status(201);
    return { schema_version: "cog.v1", run_id: runId, save_id: saveId, state_hash: state.world.state_hash };
  });

  app.post<{ Params: { runId: string } }>("/v1/runs/:runId/usage", async (request, reply) =>
    withRunLock(request.params.runId, () => {
      const run = writableRun(request, request.params.runId);
      const usage = validateBody<UsageReport>("UsageReport", request.body);
      database.updateUsage(run.runId, usage);
      reply.status(204).send();
    }));

  app.addHook("onClose", async () => {
    database.close();
  });

  return app as unknown as CogServer;
}
