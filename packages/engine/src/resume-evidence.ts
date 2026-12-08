import type {
  DramaticPending,
  DramaticReason,
  ModelOutput,
  PendingDecision,
  Position,
  RestoreIssue,
  ResumeEvidence,
  SaveSnapshot,
  SavedAction,
  WorldConfig,
} from "@cog/contracts";

import { isDramaticPendingDecision } from "./decision-reasons.js";
import { rebuildEntertainmentTolerance } from "./entertainment.js";
import { replayPlanCompleteChains } from "./plan-chain.js";
import type { RulesetVersion } from "./rulesets.js";
import type { EngineState, InFlightAction } from "./types.js";

const PENDING_PRIORITY: Readonly<Record<DramaticReason, number>> = {
  addressed: 7,
  interrupted: 6,
  perceived_event: 5,
  thread_beat: 4,
  plan_complete: 3,
};

export class ResumeEvidenceError extends Error {
  // No TypeScript parameter property: the server runs engine sources under Node's
  // strip-only TypeScript mode, which rejects non-erasable syntax.
  readonly detail: string;
  readonly restoreIssue: RestoreIssue | undefined;
  readonly privateStateFallbackAllowed: boolean;

  constructor(
    detail: string,
    restoreIssue?: RestoreIssue,
    privateStateFallbackAllowed = false,
  ) {
    super(detail);
    this.detail = detail;
    this.restoreIssue = restoreIssue;
    this.privateStateFallbackAllowed = privateStateFallbackAllowed;
    this.name = "ResumeEvidenceError";
  }
}

export interface ResumeEvidenceRestoreOptions {
  readonly rulesetVersion: RulesetVersion;
  /** Same-run loads may retain private 1.1 world metadata omitted by the unmarked snapshot writer. */
  readonly worldConfig?: WorldConfig;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function copyPosition(position: Position): Position {
  return { x: position.x, y: position.y };
}

function parsePositionKey(value: string): Position {
  const [rawX, rawY, ...extra] = value.split(",");
  const x = Number(rawX);
  const y = Number(rawY);
  if (extra.length > 0 || !Number.isInteger(x) || !Number.isInteger(y)) {
    throw new ResumeEvidenceError("invalid occupied tile key: " + value);
  }
  return { x, y };
}

function comparePosition(left: Position, right: Position): number {
  return left.y - right.y || left.x - right.x;
}

function pendingKey(pending: PendingDecision): string {
  return [
    pending.actor_id,
    pending.reason,
    pending.source_event_id ?? "",
    String(pending.not_before_tick),
  ].join("\u0000");
}

/**
 * Captures every private value that affects deterministic continuation. Open
 * leases are deliberately converted back into pending work: a lease is
 * server authority and is not transferable through a save boundary.
 */
export function resumeEvidenceFromState(state: EngineState): ResumeEvidence {
  const leased = Object.values(state.runtime.decisions)
    .map((decision) => decision.trigger)
    .filter(isDramaticPendingDecision)
    .filter((pending) => pending.source_event_id !== null);
  const queued = state.pendingDecisions
    .filter(isDramaticPendingDecision)
    .filter((pending) => pending.source_event_id !== null);
  const seenPending = new Set<string>();
  const pendingDecisions = [...leased, ...queued]
    .map((pending, order) => ({ pending, order }))
    .sort((left, right) =>
      PENDING_PRIORITY[right.pending.reason] - PENDING_PRIORITY[left.pending.reason] ||
      left.pending.not_before_tick - right.pending.not_before_tick ||
      left.pending.actor_id.localeCompare(right.pending.actor_id) ||
      left.order - right.order)
    .flatMap(({ pending }) => {
      const key = pendingKey(pending);
      if (seenPending.has(key)) return [];
      seenPending.add(key);
      return [{ ...pending } as DramaticPending];
    });

  const awaitingReply = Object.entries(state.runtime.awaitingReply ?? {})
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([actorId, wait]) => ({
      actor_id: actorId,
      source_event_id: wait.sourceEventId,
      until_tick: wait.untilTick,
    }));

  const inFlight = state.world.characters.flatMap((character): SavedAction[] => {
    const current = character.current_action;
    if (current === null) return [];
    const action = state.runtime.inFlight[character.character_id];
    if (action === undefined) {
      throw new ResumeEvidenceError("missing in-flight action for " + character.character_id, {
        code: "PATH_EVIDENCE_MISSING",
        actor_id: character.character_id,
        event_id: current.started_event_id,
        detail: "private state does not preserve the in-flight action",
      });
    }
    if (action.originalDestination === undefined ||
        action.reservedTile === undefined ||
        action.reservationStartedTick === undefined ||
        action.occupiedTilesAtCommit === undefined ||
        action.rerouteAttempted === undefined ||
        action.destinationWaitTicks === undefined ||
        action.lastExclusivePosition === undefined ||
        action.targetLocationId === undefined) {
      throw new ResumeEvidenceError("incomplete in-flight evidence for " + character.character_id, {
        code: "PATH_EVIDENCE_MISSING",
        actor_id: character.character_id,
        event_id: current.started_event_id,
        detail: "older private state omits required path arbitration fields",
      }, true);
    }
    if (action.itemOwnerAtStart === undefined) {
      throw new ResumeEvidenceError("missing action owner evidence for " + character.character_id, {
        code: "OWNER_EVIDENCE_MISSING",
        actor_id: character.character_id,
        event_id: current.started_event_id,
        ...(current.item_id === undefined ? {} : { item_id: current.item_id }),
        detail: "older private state omits the item owner captured at action start",
      }, true);
    }
    const occupied = [...new Set(action.occupiedTilesAtCommit)]
      .map(parsePositionKey)
      .sort(comparePosition);
    return [{
      actor_id: character.character_id,
      started_event_id: current.started_event_id,
      occupied_tiles_at_commit: occupied,
      obstacle_reroute_attempted: action.rerouteAttempted,
      path_index: action.pathIndex,
      original_destination: copyPosition(action.originalDestination),
      reserved_tile: action.reservedTile === null ? null : copyPosition(action.reservedTile),
      reservation_started_tick: action.reservationStartedTick,
      destination_wait_ticks: action.destinationWaitTicks,
      last_exclusive_position: action.lastExclusivePosition === null
        ? null
        : copyPosition(action.lastExclusivePosition),
      target_location_id: action.targetLocationId,
      item_owner_at_start: action.itemOwnerAtStart,
    }];
  });

  const itemOwners = state.worldConfig.items.map((definition) => {
    const item = state.runtime.items[definition.item_id];
    if (item === undefined) {
      throw new ResumeEvidenceError("missing item owner for " + definition.item_id, {
        code: "OWNER_EVIDENCE_MISSING",
        item_id: definition.item_id,
        detail: "private state does not preserve this item's original owner",
      });
    }
    return { item_id: definition.item_id, owner_id: item.ownerId };
  });

  for (const knowledge of state.world.knowledge) {
    if (state.runtime.factTexts[knowledge.fact_id] !== undefined) continue;
    throw new ResumeEvidenceError("missing fact text for " + knowledge.fact_id, {
      code: "FACT_TEXT_EVIDENCE_MISSING",
      actor_id: knowledge.character_id,
      ...(knowledge.event_id === null ? {} : { event_id: knowledge.event_id }),
      detail: "private state does not preserve text for fact " + knowledge.fact_id,
    });
  }

  return {
    state_version: state.world.state_version,
    state_hash: state.world.state_hash,
    event_chain_head: state.eventChainHead,
    pending_decisions: pendingDecisions,
    awaiting_reply: awaitingReply,
    in_flight: inFlight,
    item_owners: itemOwners,
    fact_texts: Object.fromEntries(Object.entries(state.runtime.factTexts)
      .sort(([left], [right]) => left.localeCompare(right))),
  };
}

function assertEvidenceBoundary(snapshot: SaveSnapshot, evidence: ResumeEvidence): void {
  if (evidence.state_version !== snapshot.state.state_version) {
    throw new ResumeEvidenceError("resume evidence state_version does not match snapshot");
  }
  if (evidence.state_hash !== snapshot.state.state_hash) {
    throw new ResumeEvidenceError("resume evidence state_hash does not match snapshot");
  }
  if (evidence.event_chain_head !== snapshot.event_chain_head) {
    throw new ResumeEvidenceError("resume evidence event_chain_head does not match snapshot");
  }
}

function outputFromCurrentAction(
  snapshot: SaveSnapshot,
  actorId: string,
  evidence: SavedAction,
): InFlightAction {
  const character = snapshot.state.characters.find((entry) => entry.character_id === actorId);
  const current = character?.current_action;
  if (character === undefined || current === null || current === undefined) {
    throw new ResumeEvidenceError("resume evidence names an actor without a current action: " + actorId);
  }
  if (current.started_event_id !== evidence.started_event_id) {
    throw new ResumeEvidenceError("started_event_id does not match current action for " + actorId);
  }
  const started = snapshot.events.find((event) => event.event_id === evidence.started_event_id);
  if (started === undefined || started.type !== "action_started" || started.actor_id !== actorId) {
    throw new ResumeEvidenceError("started event is missing for " + actorId);
  }
  const rawItemMode = started.payload["item_mode"];
  const itemMode: ModelOutput["item_mode"] = rawItemMode === "consume" ||
      rawItemMode === "give" || rawItemMode === "place"
    ? rawItemMode
    : "none";
  const output: ModelOutput = {
    action_type: current.action_type,
    target_id: current.target_id,
    affordance_id: current.affordance_id ?? "none",
    item_id: current.item_id ?? "none",
    item_mode: itemMode,
    utterance: "",
    tone: "none",
    share_fact_id: "none",
    wait_minutes: typeof started.payload["wait_minutes"] === "number"
      ? started.payload["wait_minutes"]
      : 0,
    intent: character.short_term_intent?.set_by_event_id === current.started_event_id
      ? character.short_term_intent.text
      : "",
    appraisal: { target_id: "none", feeling: "none" },
    desired_but_unavailable: "",
  };
  const path = current.path === undefined || current.path.length === 0
    ? [character.position]
    : current.path;
  const destination = path.at(-1) ?? character.position;
  const reservedObjectIds = snapshot.state.objects
    .filter((object) => object.occupied_by.some((occupant) => occupant === actorId))
    .map((object) => object.object_id)
    .sort();
  return {
    output,
    proposalId: started.proposal_id,
    decisionId: started.decision_id,
    source: started.source,
    destination: copyPosition(destination),
    targetLocationId: evidence.target_location_id,
    reservedObjectIds,
    itemOwnerAtStart: evidence.item_owner_at_start,
    pathIndex: evidence.path_index,
    originalDestination: copyPosition(evidence.original_destination),
    reservedTile: evidence.reserved_tile === null ? null : copyPosition(evidence.reserved_tile),
    reservationStartedTick: evidence.reservation_started_tick,
    occupiedTilesAtCommit: evidence.occupied_tiles_at_commit
      .map((position) => position.x + "," + position.y),
    rerouteAttempted: evidence.obstacle_reroute_attempted,
    destinationWaitTicks: evidence.destination_wait_ticks,
    lastExclusivePosition: evidence.last_exclusive_position === null
      ? null
      : copyPosition(evidence.last_exclusive_position),
  };
}

/** Restores a complete continuation state from the public snapshot and its sealed evidence. */
export function stateFromSnapshotAndResumeEvidence(
  snapshot: SaveSnapshot,
  evidence: ResumeEvidence,
  options: ResumeEvidenceRestoreOptions,
): EngineState {
  assertEvidenceBoundary(snapshot, evidence);

  const actorIds = new Set(snapshot.state.characters.map((character) => character.character_id));
  const eventsById = new Map(snapshot.events.map((event) => [event.event_id, event]));
  const pendingKeys = new Set<string>();
  for (const pending of evidence.pending_decisions) {
    const key = pendingKey(pending);
    if (pendingKeys.has(key)) {
      throw new ResumeEvidenceError("resume evidence pending_decisions contains a duplicate");
    }
    pendingKeys.add(key);
    if (!actorIds.has(pending.actor_id)) {
      throw new ResumeEvidenceError("resume evidence pending actor is unknown: " + pending.actor_id);
    }
    if (!eventsById.has(pending.source_event_id)) {
      throw new ResumeEvidenceError("resume evidence pending source event is missing: " + pending.source_event_id);
    }
  }

  const worldConfig = options.worldConfig ?? snapshot.world_config;
  const locationIds = new Set(worldConfig.scene.locations.map((location) => location.location_id));
  const insideGrid = (position: Position): boolean =>
    position.x >= 0 && position.x < worldConfig.scene.grid.width &&
    position.y >= 0 && position.y < worldConfig.scene.grid.height;

  const currentActors = snapshot.state.characters
    .filter((character) => character.current_action !== null)
    .map((character) => character.character_id);
  const evidenceActors = evidence.in_flight.map((action) => action.actor_id);
  if (new Set(evidenceActors).size !== evidenceActors.length ||
      JSON.stringify([...evidenceActors].sort()) !== JSON.stringify([...currentActors].sort())) {
    throw new ResumeEvidenceError("resume evidence in_flight does not match current actions");
  }
  const reservedTiles = new Set<string>();
  for (const saved of evidence.in_flight) {
    const character = snapshot.state.characters.find((entry) => entry.character_id === saved.actor_id);
    const current = character?.current_action;
    if (character === undefined || current === null || current === undefined) continue;
    const pathLength = current.path?.length ?? 1;
    if (saved.path_index < 0 || saved.path_index >= pathLength) {
      throw new ResumeEvidenceError("resume evidence path_index is invalid for " + saved.actor_id);
    }
    if (!locationIds.has(saved.target_location_id)) {
      throw new ResumeEvidenceError("resume evidence target location is unknown for " + saved.actor_id);
    }
    if (saved.item_owner_at_start !== null && !actorIds.has(saved.item_owner_at_start)) {
      throw new ResumeEvidenceError("resume evidence action owner is unknown for " + saved.actor_id);
    }
    const positions = [
      ...saved.occupied_tiles_at_commit,
      saved.original_destination,
      ...(saved.reserved_tile === null ? [] : [saved.reserved_tile]),
      ...(saved.last_exclusive_position === null ? [] : [saved.last_exclusive_position]),
    ];
    if (positions.some((position) => !insideGrid(position))) {
      throw new ResumeEvidenceError("resume evidence contains an out-of-bounds position for " + saved.actor_id);
    }
    const occupiedKeys = saved.occupied_tiles_at_commit.map((position) => position.x + "," + position.y);
    if (new Set(occupiedKeys).size !== occupiedKeys.length) {
      throw new ResumeEvidenceError("resume evidence occupied tiles contain a duplicate for " + saved.actor_id);
    }
    if (saved.reserved_tile !== null) {
      const reservedKey = saved.reserved_tile.x + "," + saved.reserved_tile.y;
      if (reservedTiles.has(reservedKey)) {
        throw new ResumeEvidenceError("resume evidence contains duplicate reserved tiles");
      }
      reservedTiles.add(reservedKey);
    }
  }
  const inFlight = Object.fromEntries(evidence.in_flight.map((saved) => [
    saved.actor_id,
    outputFromCurrentAction(snapshot, saved.actor_id, saved),
  ]));

  const expectedItemIds = snapshot.world_config.items.map((item) => item.item_id).sort();
  const ownerIds = evidence.item_owners.map((item) => item.item_id);
  if (new Set(ownerIds).size !== ownerIds.length ||
      JSON.stringify([...ownerIds].sort()) !== JSON.stringify(expectedItemIds)) {
    throw new ResumeEvidenceError("resume evidence item_owners is not a full item table");
  }
  const owners = new Map(evidence.item_owners.map((item) => [item.item_id, item.owner_id]));
  for (const owner of evidence.item_owners) {
    if (owner.owner_id !== null && !actorIds.has(owner.owner_id)) {
      throw new ResumeEvidenceError("resume evidence item owner is unknown: " + owner.item_id);
    }
  }
  for (const knowledge of snapshot.state.knowledge) {
    if (evidence.fact_texts[knowledge.fact_id] === undefined) {
      throw new ResumeEvidenceError("resume evidence fact text is missing: " + knowledge.fact_id);
    }
  }
  const events = snapshot.events.map((event) => clone(event));
  const replay = replayPlanCompleteChains(
    events,
    snapshot.state.threads,
    snapshot.state.sim_tick,
    options.rulesetVersion,
  );
  const lastModelDecisionTick = Object.fromEntries(snapshot.profiles.flatMap((profile) => {
    const ticks = events
      .filter((event) => event.actor_id === profile.character_id && event.source === "model")
      .map((event) => event.tick);
    return ticks.length === 0 ? [] : [[profile.character_id, Math.max(...ticks)]];
  }));
  const awaitingReply = Object.fromEntries(evidence.awaiting_reply.map((wait) => [
    wait.actor_id,
    { untilTick: wait.until_tick, sourceEventId: wait.source_event_id },
  ]));
  if (Object.keys(awaitingReply).length !== evidence.awaiting_reply.length) {
    throw new ResumeEvidenceError("resume evidence awaiting_reply contains duplicate actors");
  }
  for (const wait of evidence.awaiting_reply) {
    if (!actorIds.has(wait.actor_id)) {
      throw new ResumeEvidenceError("resume evidence reply-wait actor is unknown: " + wait.actor_id);
    }
    if (!eventsById.has(wait.source_event_id)) {
      throw new ResumeEvidenceError("resume evidence reply-wait source event is missing: " + wait.source_event_id);
    }
  }

  return {
    ...(options.rulesetVersion === "rs_m7.1" && snapshot.persona_setup !== undefined
      ? {
          personaSetup: clone(snapshot.persona_setup),
          personaSeed: snapshot.seed,
        }
      : {}),
    worldConfig,
    profiles: clone(snapshot.profiles),
    world: clone(snapshot.state),
    memories: clone(snapshot.memories),
    events,
    pendingDecisions: evidence.pending_decisions.map((pending) => ({ ...pending })),
    eventChainHead: evidence.event_chain_head,
    runtime: {
      decisions: {},
      inFlight,
      items: Object.fromEntries(snapshot.world_config.items.map((definition) => [
        definition.item_id,
        { definition: clone(definition), ownerId: owners.get(definition.item_id) ?? null },
      ])),
      factTexts: { ...evidence.fact_texts },
      lastModelDecisionTick,
      entertainmentTolerance: rebuildEntertainmentTolerance(
        events,
        snapshot.state.sim_tick,
        snapshot.persona_setup,
        options.rulesetVersion,
      ),
      rulesetVersion: options.rulesetVersion,
      planCompleteChains: replay.state,
      ...(replay.budget === undefined ? {} : { planCompleteBudget: replay.budget }),
      planCompleteSourceOwners: replay.sourceOwnerByEventId,
      awaitingReply,
    },
  };
}
