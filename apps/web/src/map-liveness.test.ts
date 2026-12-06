import { describe, expect, it } from "vitest";

import type {
  ActionProposal,
  AdvanceResponse,
  CommitResult,
  CommittedEvent,
  DecisionContext,
  ErrorCode,
  ErrorResponse,
  ModelOutput,
  PendingDecision,
  WorldState,
} from "@cog/contracts";
import {
  BUILT_IN_PROFILES,
  BUILT_IN_WORLD_CONFIG,
  SeededRng,
  advance,
  apply,
  applyFallback,
  canActorDecideNow,
  createBuiltInSample,
  deferBusyPendingDecisions,
  isDramaticPendingDecision,
  isStaticWalkable,
  issueDecision,
  positionKey,
  staticGridFor,
  type EngineState,
} from "@cog/engine";
import { createServer, type CogServer } from "@cog/server";

import { HttpError, type SchedulerBackend } from "./api.js";
import { MockProvider } from "./mock-provider.js";
import {
  whitelistModelOutput,
  type ProposalProvider,
  type RepairInstruction,
} from "./provider.js";
import { SimulationScheduler } from "./scheduler.js";

interface Rejection {
  readonly actorId: string;
  readonly decisionId: string;
  readonly code: ErrorCode;
  readonly actionType?: ModelOutput["action_type"];
  readonly targetId?: string;
  readonly violationCodes?: readonly string[];
}

interface OpenDecision {
  readonly context: DecisionContext;
  readonly pending: PendingDecision;
  readonly firstOutput: ModelOutput;
}

interface StaleLeaseAudit {
  readonly rejectionIndex: number;
  readonly decisionId: string;
  readonly actorId: string;
  readonly sourceEventId: string | null;
  readonly outcome: "retried" | "superseded" | "queued" | "dropped";
}

interface StaleLeaseRecoveryEvidence {
  readonly state: EngineState;
  readonly staleTrigger: PendingDecision;
  readonly selectedTrigger: PendingDecision | undefined;
  readonly replacementDecisionId: string | null;
  readonly providerRequests: readonly ProviderRequestRecord[];
}

interface ProviderRequestRecord {
  readonly decisionId: string;
  readonly repairKind: RepairInstruction["kind"] | null;
}

const PENDING_PRIORITY: Readonly<Record<PendingDecision["reason"], number>> = {
  addressed: 7,
  interrupted: 6,
  perceived_event: 5,
  thread_beat: 4,
  plan_complete: 3,
  need_urgent: 2,
  idle: 1,
};

function sameTrigger(left: PendingDecision, right: PendingDecision): boolean {
  return left.actor_id === right.actor_id
    && left.reason === right.reason
    && left.source_event_id === right.source_event_id
    && left.not_before_tick === right.not_before_tick;
}

function hasCommittedSource(state: EngineState, pending: PendingDecision): boolean {
  return pending.source_event_id !== null && state.events.some((event) =>
    event.event_id === pending.source_event_id
    && event.run_id === state.world.run_id
    && event.seq <= state.world.last_event_seq);
}

function normalizedDramaticPending(
  state: EngineState,
  candidates: readonly PendingDecision[] = state.pendingDecisions,
  previouslyLeasedSources: ReadonlySet<string> = new Set(),
): PendingDecision[] {
  const seen = new Set<string>();
  const pending: PendingDecision[] = [];
  const legal = candidates
    .filter((candidate) =>
      isDramaticPendingDecision(candidate) && hasCommittedSource(state, candidate))
    .sort((left, right) =>
      PENDING_PRIORITY[right.reason] - PENDING_PRIORITY[left.reason]
      || left.not_before_tick - right.not_before_tick
      || left.actor_id.localeCompare(right.actor_id));
  for (const candidate of legal) {
    const key = candidate.actor_id + "\u0000" + candidate.reason
      + (candidate.source_event_id !== null && previouslyLeasedSources.has(candidate.source_event_id)
        ? "\u0000" + candidate.source_event_id
        : "");
    if (seen.has(key)) continue;
    seen.add(key);
    pending.push(candidate);
  }
  return pending;
}

function sanitizeDecisionState(
  state: EngineState,
  previouslyLeasedSources: ReadonlySet<string> = new Set(),
): EngineState {
  const pendingDecisions = normalizedDramaticPending(
    state,
    state.pendingDecisions,
    previouslyLeasedSources,
  );
  return JSON.stringify(pendingDecisions) === JSON.stringify(state.pendingDecisions)
    ? state
    : { ...state, pendingDecisions };
}

function nextDramaticTrigger(
  state: EngineState,
  actorId: string,
): PendingDecision | undefined {
  if (!canActorDecideNow(state, actorId)) return undefined;
  return normalizedDramaticPending(state).find((pending) =>
    pending.actor_id === actorId && pending.not_before_tick <= state.world.sim_tick);
}

function withoutActorDecisions(state: EngineState, actorId: string): EngineState {
  return {
    ...state,
    runtime: {
      ...state.runtime,
      decisions: Object.fromEntries(Object.entries(state.runtime.decisions)
        .filter(([, decision]) => decision.actorId !== actorId)),
    },
  };
}

function openedTrigger(state: EngineState, opened: OpenDecision): PendingDecision {
  return state.runtime.decisions[opened.context.decision_id]?.trigger ?? opened.pending;
}

function invalidateDecisionLease(state: EngineState, opened: OpenDecision): EngineState {
  const trigger = openedTrigger(state, opened);
  const alreadyQueued = state.pendingDecisions.some((pending) =>
    pending.actor_id === trigger.actor_id && pending.reason === trigger.reason);
  const pendingDecisions = (alreadyQueued
    ? state.pendingDecisions
    : [...state.pendingDecisions, trigger])
    .sort((left, right) =>
      PENDING_PRIORITY[right.reason] - PENDING_PRIORITY[left.reason]
      || left.not_before_tick - right.not_before_tick
      || left.actor_id.localeCompare(right.actor_id));
  return deferBusyPendingDecisions({
    ...withoutActorDecisions(state, opened.context.actor_id),
    pendingDecisions,
  });
}

function discardDecisionLease(state: EngineState, opened: OpenDecision): EngineState {
  return sanitizeDecisionState(withoutActorDecisions(state, opened.context.actor_id));
}

function openDecision(
  state: EngineState,
  pending: PendingDecision,
  sequence: number,
): { readonly state: EngineState; readonly context: DecisionContext } {
  const issued = issueDecision(withoutActorDecisions(state, pending.actor_id), {
    actorId: pending.actor_id,
    decisionId: `dec_maplive${String(sequence).padStart(6, "0")}`,
    turnId: sequence,
    leaseExpiresAt: "2030-01-01T00:00:00.000Z",
    trigger: pending,
    maxModelCalls: 3,
  });
  return { state: issued.newState, context: issued.context };
}

function sameTriggerCause(left: PendingDecision, right: PendingDecision): boolean {
  return left.actor_id === right.actor_id
    && left.reason === right.reason
    && left.source_event_id === right.source_event_id;
}

function sourceSequence(state: EngineState, trigger: PendingDecision): number | null {
  if (trigger.source_event_id === null) return null;
  return state.events.find((event) => event.event_id === trigger.source_event_id)?.seq ?? null;
}

function triggerSupersedes(
  state: EngineState,
  selected: PendingDecision,
  stale: PendingDecision,
): boolean {
  if (selected.actor_id !== stale.actor_id || sameTriggerCause(selected, stale)) return false;
  if (PENDING_PRIORITY[selected.reason] > PENDING_PRIORITY[stale.reason]) return true;
  const selectedSequence = sourceSequence(state, selected);
  const staleSequence = sourceSequence(state, stale);
  return selectedSequence !== null
    && staleSequence !== null
    && selectedSequence > staleSequence;
}

function staleLeaseOutcome(evidence: StaleLeaseRecoveryEvidence): StaleLeaseAudit["outcome"] {
  const selected = evidence.selectedTrigger;
  const openedTrigger = evidence.replacementDecisionId === null
    ? undefined
    : evidence.state.runtime.decisions[evidence.replacementDecisionId]?.trigger;
  const replacementOpened = selected !== undefined
    && openedTrigger !== undefined
    && sameTrigger(openedTrigger, selected);
  const repairRequested = replacementOpened
    && evidence.providerRequests.some((request) =>
      request.decisionId === evidence.replacementDecisionId
      && request.repairKind === "stale");

  // A chosen trigger is not a retry until the lease exists and its repair call
  // has actually crossed the provider boundary.
  if (selected !== undefined && (!replacementOpened || !repairRequested)) return "dropped";
  if (!hasCommittedSource(evidence.state, evidence.staleTrigger)) return "superseded";
  if (selected !== undefined && sameTrigger(selected, evidence.staleTrigger)) return "retried";

  const stillQueued = evidence.state.pendingDecisions.some((pending) =>
    sameTriggerCause(pending, evidence.staleTrigger)
    && isDramaticPendingDecision(pending)
    && hasCommittedSource(evidence.state, pending));
  if (stillQueued) return "queued";
  if (selected !== undefined && triggerSupersedes(
    evidence.state,
    selected,
    evidence.staleTrigger,
  )) return "superseded";
  return "dropped";
}

function staleLeaseAudit(
  rejectionIndex: number,
  decisionId: string,
  evidence: StaleLeaseRecoveryEvidence,
): StaleLeaseAudit {
  return {
    rejectionIndex,
    decisionId,
    actorId: evidence.staleTrigger.actor_id,
    sourceEventId: evidence.staleTrigger.source_event_id,
    outcome: staleLeaseOutcome(evidence),
  };
}

function proposal(
  context: DecisionContext,
  output: ModelOutput,
  attempt: number,
): ActionProposal {
  return {
    schema_version: "cog.v1",
    run_id: context.run_id,
    decision_id: context.decision_id,
    proposal_id: `prp_${context.decision_id.slice(4)}${String(attempt).padStart(2, "0")}`,
    base_state_version: context.base_state_version,
    context_digest: context.context_digest,
    attempt,
    output,
    client_meta: {
      provider: "mock",
      model: "mock-deterministic-1",
      latency_ms: 1,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  };
}

async function resolveDecision(
  initialState: EngineState,
  opened: OpenDecision,
  provider: ProposalProvider,
  providerRequests: readonly ProviderRequestRecord[],
  rejections: Rejection[],
  staleLeaseAudits: StaleLeaseAudit[],
  nextSequence: () => number,
): Promise<EngineState> {
  let state = initialState;
  let context = opened.context;
  let activeDecision = opened;
  let output = opened.firstOutput;
  let repair: RepairInstruction | undefined;

  for (let attempt = 1; attempt <= context.max_model_calls; attempt += 1) {
    const result = apply(
      state,
      proposal(context, output, attempt),
      new SeededRng(state.world.rng_state),
    );
    if (result.ok) return result.newState;

    rejections.push({
      actorId: context.actor_id,
      decisionId: context.decision_id,
      code: result.error.code,
      actionType: output.action_type,
      targetId: output.target_id,
      violationCodes: result.error.violations.map((violation) => violation.code),
    });
    const rejectionIndex = rejections.length - 1;
    let pendingStaleAudit: {
      readonly rejectionIndex: number;
      readonly decisionId: string;
      readonly staleTrigger: PendingDecision;
      readonly selectedTrigger: PendingDecision;
      readonly replacementDecisionId: string;
    } | null = null;
    if (result.error.code === "STALE_CONTEXT") {
      state = sanitizeDecisionState(deferBusyPendingDecisions(state));
      const staleTrigger = openedTrigger(state, activeDecision);
      state = hasCommittedSource(state, staleTrigger)
        ? invalidateDecisionLease(state, activeDecision)
        : discardDecisionLease(state, activeDecision);
      state = sanitizeDecisionState(deferBusyPendingDecisions(state));
      const trigger = nextDramaticTrigger(state, context.actor_id);
      const staleDecisionId = context.decision_id;
      if (trigger === undefined) {
        staleLeaseAudits.push(staleLeaseAudit(rejectionIndex, staleDecisionId, {
          state,
          staleTrigger,
          selectedTrigger: undefined,
          replacementDecisionId: null,
          providerRequests,
        }));
        return state;
      }
      const refreshed = openDecision(state, trigger, nextSequence());
      state = refreshed.state;
      context = refreshed.context;
      activeDecision = {
        context: refreshed.context,
        pending: trigger,
        firstOutput: output,
      };
      pendingStaleAudit = {
        rejectionIndex,
        decisionId: staleDecisionId,
        staleTrigger,
        selectedTrigger: trigger,
        replacementDecisionId: refreshed.context.decision_id,
      };
      repair = { kind: "stale", details: ["情境已改變，請依新情境重新決定。"] };
    } else {
      repair = {
        kind: "rules",
        details: result.error.violations.map((violation) => violation.detail),
      };
    }

    const repaired = await provider.request(context, repair);
    if (pendingStaleAudit !== null) {
      staleLeaseAudits.push(staleLeaseAudit(
        pendingStaleAudit.rejectionIndex,
        pendingStaleAudit.decisionId,
        {
          state,
          staleTrigger: pendingStaleAudit.staleTrigger,
          selectedTrigger: pendingStaleAudit.selectedTrigger,
          replacementDecisionId: pendingStaleAudit.replacementDecisionId,
          providerRequests,
        },
      ));
    }
    if (repaired.kind !== "success") throw new Error(`mock repair failed: ${repaired.kind}`);
    const repairedOutput = whitelistModelOutput(repaired.output);
    if (repairedOutput === null) throw new Error("mock repair returned invalid output");
    output = repairedOutput;
  }

  const fallback = applyFallback(
    state,
    context.decision_id,
    `prp_mapfall${context.decision_id.slice(-6)}`,
    context.context_digest,
  );
  if (!fallback.ok) {
    rejections.push({
      actorId: context.actor_id,
      decisionId: context.decision_id,
      code: fallback.error.code,
    });
    const actor = state.world.characters.find((entry) => entry.character_id === context.actor_id);
    throw new Error(`fallback failed: ${JSON.stringify({
      code: fallback.error.code,
      violations: fallback.error.violations,
      actor: actor === undefined ? null : {
        position: actor.position,
        locationId: actor.location_id,
        currentAction: actor.current_action,
      },
      rejectionHistory: rejections.filter((entry) => entry.actorId === context.actor_id).slice(-5),
    })}`);
  }
  return fallback.newState;
}

function auditStateWithDistinctSources(
  rulesetVersion: "rs_m6.3" | "rs_m6.2" = "rs_m6.3",
): {
  readonly state: EngineState;
  readonly triggers: readonly [PendingDecision, PendingDecision];
} {
  const base = createBuiltInSample("audit-stale-lease", rulesetVersion);
  const sourceIds = ["evt_audit_000001", "evt_audit_000002"] as const;
  const events: CommittedEvent[] = sourceIds.map((eventId, index) => ({
    event_id: eventId,
    run_id: base.world.run_id,
    seq: index + 1,
    state_version: base.world.state_version,
    tick: base.world.sim_tick,
    type: "environment_event",
    actor_id: null,
    payload: { kind: "audit_source" },
    source: "rule",
    decision_id: null,
    proposal_id: null,
    cause_event_ids: [],
    perceived_by: ["chr_xiaoqing"],
    log_text: "稽核來源事件。",
  }));
  const triggers: readonly [PendingDecision, PendingDecision] = [
    {
      actor_id: "chr_xiaoqing",
      reason: "perceived_event",
      source_event_id: sourceIds[0],
      not_before_tick: base.world.sim_tick,
    },
    {
      actor_id: "chr_xiaoqing",
      reason: "perceived_event",
      source_event_id: sourceIds[1],
      not_before_tick: base.world.sim_tick,
    },
  ];
  return {
    state: {
      ...base,
      world: { ...base.world, last_event_seq: events.length },
      events,
      pendingDecisions: [...triggers],
    },
    triggers,
  };
}

async function appendLegacyStaleLeaseRecoveryAudits(
  provider: ProposalProvider,
  providerRequests: readonly ProviderRequestRecord[],
  rejections: Rejection[],
  staleLeaseAudits: StaleLeaseAudit[],
  nextSequence: () => number,
): Promise<void> {
  // rs_m6.3's merged fixed-seed trajectory has no stale leases. Keep the
  // rs_m6.2 audit pinned to five real retry recoveries with committed causes,
  // while the 600-tick trajectory below still runs unchanged under both rules.
  for (let recovery = 0; recovery < 5; recovery += 1) {
    const fixture = auditStateWithDistinctSources("rs_m6.2");
    const trigger = fixture.triggers[0];
    const singleTriggerState: EngineState = {
      ...fixture.state,
      pendingDecisions: [trigger],
    };
    const issued = openDecision(singleTriggerState, trigger, nextSequence());
    const requested = await provider.request(issued.context);
    if (requested.kind !== "success") {
      throw new Error(`legacy stale audit request failed: ${requested.kind}`);
    }
    const output = whitelistModelOutput(requested.output);
    if (output === null) throw new Error("legacy stale audit returned invalid output");
    const staleState: EngineState = {
      ...issued.state,
      world: {
        ...issued.state.world,
        characters: issued.state.world.characters.map((character) =>
          character.character_id === trigger.actor_id
            ? { ...character, entity_version: character.entity_version + 1 }
            : character) as WorldState["characters"],
      },
    };
    await resolveDecision(
      staleState,
      { context: issued.context, pending: trigger, firstOutput: output },
      provider,
      providerRequests,
      rejections,
      staleLeaseAudits,
      nextSequence,
    );
  }
}

describe("stale lease recovery audit", () => {
  it("reports a selected trigger dropped before openDecision as dropped", () => {
    const { state, triggers } = auditStateWithDistinctSources();
    const selected = triggers[0];
    expect(staleLeaseOutcome({
      state,
      staleTrigger: selected,
      selectedTrigger: selected,
      replacementDecisionId: null,
      providerRequests: [],
    })).toBe("dropped");
  });

  it("reports an opened replacement without an observed stale repair request as dropped", () => {
    const { state, triggers } = auditStateWithDistinctSources();
    const selected = triggers[0];
    const replacement = openDecision(state, selected, 1);

    expect(staleLeaseOutcome({
      state: replacement.state,
      staleTrigger: selected,
      selectedTrigger: selected,
      replacementDecisionId: replacement.context.decision_id,
      providerRequests: [],
    })).toBe("dropped");
  });

  it("keeps distinct previously invalidated sources with the same actor and reason", () => {
    const { state, triggers } = auditStateWithDistinctSources();
    const sanitized = sanitizeDecisionState(
      state,
      new Set(triggers.map((trigger) => trigger.source_event_id).filter((id): id is string =>
        id !== null)),
    );
    expect(sanitized.pendingDecisions).toEqual(triggers);
  });
});

describe("apt4.0 mock provider liveness", () => {
  it("advances a fixed-seed run without repeated NO_PATH or ILLEGAL_ACTION decisions", async () => {
    for (const rulesetVersion of ["rs_m6.3", "rs_m6.2"] as const) {
      const rawProvider = new MockProvider("normal");
      const providerRequests: ProviderRequestRecord[] = [];
      const provider: ProposalProvider & { readonly requestCount: number } = {
        id: rawProvider.id,
        get requestCount() {
          return rawProvider.requestCount;
        },
        async request(context, repair) {
          providerRequests.push({
            decisionId: context.decision_id,
            repairKind: repair?.kind ?? null,
          });
          return await rawProvider.request(context, repair);
        },
      };
      const rejections: Rejection[] = [];
      const staleLeaseAudits: StaleLeaseAudit[] = [];
      const fixedSeed = "5f2c9a7e13b40d68";
      let state = createBuiltInSample(fixedSeed, rulesetVersion);
      const initialTick = state.world.sim_tick;
      const resumeTicks = [1086, 1092, 1487, 1610];
      const resumeSnapshots = new Map<number, EngineState>();
      let sequence = 0;
      const nextSequence = (): number => {
        sequence += 1;
        return sequence;
      };
      while (state.world.sim_tick < initialTick + 600) {
        if (resumeTicks.includes(state.world.sim_tick)) {
          resumeSnapshots.set(state.world.sim_tick, structuredClone(state));
        }
        state = advance(state, 1, new SeededRng(state.world.rng_state)).newState;
        const pending = state.pendingDecisions
          .filter((entry) => entry.not_before_tick <= state.world.sim_tick)
          .filter((entry) => state.world.characters.find((character) =>
            character.character_id === entry.actor_id)?.current_action?.interruptible !== false)
          .filter((entry, index, entries) =>
            entries.findIndex((candidate) => candidate.actor_id === entry.actor_id) === index);
        const opened: OpenDecision[] = [];
        for (const next of pending) {
          const issued = openDecision(state, next, nextSequence());
          state = issued.state;
          const result = await provider.request(issued.context);
          if (result.kind !== "success") throw new Error(`mock request failed: ${result.kind}`);
          const output = whitelistModelOutput(result.output);
          if (output === null) throw new Error("mock request returned invalid output");
          opened.push({ context: issued.context, pending: next, firstOutput: output });
        }
        for (const decision of opened) {
          state = await resolveDecision(
            state,
            decision,
            provider,
            providerRequests,
            rejections,
            staleLeaseAudits,
            nextSequence,
          );
        }
      }

      if (rulesetVersion === "rs_m6.2") {
        await appendLegacyStaleLeaseRecoveryAudits(
          provider,
          providerRequests,
          rejections,
          staleLeaseAudits,
          nextSequence,
        );
      }

      const repeatedRuleFailures = rejections.filter((rejection, index, entries) =>
        (rejection.code === "NO_PATH" || rejection.code === "ILLEGAL_ACTION") &&
        entries.some((candidate, candidateIndex) =>
          candidateIndex < index &&
          candidate.decisionId === rejection.decisionId &&
          candidate.code === rejection.code));

      expect(state.world.sim_tick - initialTick).toBe(600);
      expect(state.events.length).toBeGreaterThan(100);
      expect(state.events.some((event) => event.type === "utterance")).toBe(true);
      expect(state.events.some((event) =>
        event.type === "action_started" && event.payload["action_type"] === "move_to"),
      ).toBe(true);
      expect(provider.requestCount).toBeLessThan(900);
      expect(rejections.length).toBeLessThanOrEqual(60);
      expect(state.events.filter((event) =>
        event.type === "action_interrupted" && event.payload["reason"] === "NO_PATH"),
      ).toHaveLength(0);
      expect(repeatedRuleFailures).toEqual([]);
      const staleRejectionIndexes = rejections.flatMap((rejection, index) =>
        rejection.code === "STALE_CONTEXT" ? [index] : []);
      expect(staleLeaseAudits.map((audit) => audit.rejectionIndex)).toEqual(staleRejectionIndexes);
      expect(new Set(staleLeaseAudits.map((audit) => audit.rejectionIndex)).size)
        .toBe(staleLeaseAudits.length);
      for (const audit of staleLeaseAudits) {
        expect(audit.decisionId).toBe(rejections[audit.rejectionIndex]?.decisionId);
      }
      const staleLeaseCounts = {
        retried: staleLeaseAudits.filter((audit) => audit.outcome === "retried").length,
        superseded: staleLeaseAudits.filter((audit) => audit.outcome === "superseded").length,
        dropped: staleLeaseAudits.filter((audit) => audit.outcome === "dropped").length,
      };
      expect(staleLeaseCounts.dropped).toBe(0);
      expect(staleLeaseCounts.retried + staleLeaseCounts.superseded)
        .toBe(staleLeaseAudits.length);
      if (rulesetVersion === "rs_m6.2") {
        expect(staleLeaseAudits.length).toBeGreaterThan(0);
        expect(staleLeaseCounts).toEqual({ retried: 5, superseded: 0, dropped: 0 });
      }

      expect([...resumeSnapshots.keys()]).toEqual(resumeTicks);
      for (const [snapshotTick, snapshot] of resumeSnapshots) {
        const originalActions = new Map(snapshot.world.characters.flatMap((entry) =>
          entry.current_action === null
            ? []
            : [[entry.character_id, entry.current_action.started_event_id] as const]));
        let resumed: EngineState = {
          ...snapshot,
          pendingDecisions: [
            ...snapshot.pendingDecisions,
            ...snapshot.world.characters.map((entry) => ({
              actor_id: entry.character_id,
              reason: "idle" as const,
              source_event_id: null,
              not_before_tick: snapshotTick + 500,
            })),
          ],
        };
        let guard = 0;
        while (guard < 240 && [...originalActions].some(([actorId, startedEventId]) =>
          resumed.world.characters.find((entry) => entry.character_id === actorId)
            ?.current_action?.started_event_id === startedEventId)) {
          resumed = advance(resumed, 1, new SeededRng(resumed.world.rng_state)).newState;
          guard += 1;
        }
        expect(guard, `snapshot ${snapshotTick} did not settle`).toBeLessThan(240);
        expect(resumed.events.slice(snapshot.events.length).filter((event) =>
          event.type === "action_interrupted" && event.payload["reason"] === "NO_PATH"),
        ).toEqual([]);
        const active = resumed.world.characters.filter((entry) => entry.status !== "away");
        const grid = staticGridFor(resumed);
        expect(active.every((entry) => isStaticWalkable(grid, entry.position)),
          `snapshot ${snapshotTick} ended on a static blockage`).toBe(true);
        expect(new Set(active.map((entry) => positionKey(entry.position))).size,
          `snapshot ${snapshotTick} ended with a shared standing tile`).toBe(active.length);
      }
    }
  }, 30_000);
});

interface RunSummary {
  readonly state: WorldState;
  readonly event_count: number;
}

function responseCookie(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw === undefined) throw new Error("server did not set a session cookie");
  return raw.split(";", 1)[0] ?? raw;
}

class RealServerBackend implements SchedulerBackend {
  readonly rejectionCodes: ErrorCode[] = [];
  abandonCount = 0;

  private constructor(
    private readonly app: CogServer,
    private readonly runId: string,
    private readonly cookie: string,
    private readonly epoch: number,
  ) {}

  static async create(app: CogServer): Promise<RealServerBackend> {
    const created = await app.inject({
      method: "POST",
      url: "/v1/runs",
      payload: {
        world_config: structuredClone(BUILT_IN_WORLD_CONFIG),
        profiles: structuredClone(BUILT_IN_PROFILES),
        seed: "5f2c9a7e13b40d68",
      },
    });
    if (created.statusCode !== 201) throw new Error(created.body);
    const cookie = responseCookie(created.headers["set-cookie"]);
    const runId = (created.json() as { run_id: string }).run_id;
    const claimed = await app.inject({
      method: "POST",
      url: `/v1/runs/${runId}/claim`,
      headers: { cookie },
      payload: {},
    });
    if (claimed.statusCode !== 200) throw new Error(claimed.body);
    const epoch = (claimed.json() as { run_lock_epoch: number }).run_lock_epoch;
    return new RealServerBackend(app, runId, cookie, epoch);
  }

  private async post<T>(
    path: string,
    payload: object,
    countRejection = false,
  ): Promise<T> {
    const response = await this.app.inject({
      method: "POST",
      url: `/v1/runs/${this.runId}${path}`,
      headers: {
        cookie: this.cookie,
        "x-run-lock-epoch": String(this.epoch),
      },
      payload,
    });
    if (response.statusCode >= 400) {
      const body = response.json() as ErrorResponse;
      if (countRejection) this.rejectionCodes.push(body.error.code);
      throw new HttpError(response.statusCode, body);
    }
    if (response.statusCode === 204) {
      throw new Error(`unexpected 204 from ${path}`);
    }
    return response.json() as T;
  }

  async advance(maxTicks: number): Promise<AdvanceResponse> {
    return await this.post("/advance", {
      schema_version: "cog.v1",
      max_ticks: maxTicks,
    });
  }

  async openDecision(pending: PendingDecision): Promise<DecisionContext> {
    return await this.post("/decisions", {
      schema_version: "cog.v1",
      actor_id: pending.actor_id,
      kind: "character_action",
    });
  }

  async submitProposal(
    context: DecisionContext,
    proposal: ActionProposal,
  ): Promise<CommitResult> {
    return await this.post(
      `/decisions/${context.decision_id}/proposals`,
      proposal,
      true,
    );
  }

  async abandon(
    context: DecisionContext,
    reason: "aborted" | "timeout" | "refused" | "parse_failed" | "budget",
    attemptsUsed: number,
  ): Promise<CommitResult> {
    this.abandonCount += 1;
    return await this.post(`/decisions/${context.decision_id}/abandon`, {
      schema_version: "cog.v1",
      reason,
      attempts_used: attemptsUsed,
    });
  }

  async summary(): Promise<RunSummary> {
    const response = await this.app.inject({
      method: "GET",
      url: `/v1/runs/${this.runId}`,
      headers: { cookie: this.cookie },
    });
    if (response.statusCode !== 200) throw new Error(response.body);
    return response.json() as RunSummary;
  }

  async events(): Promise<CommittedEvent[]> {
    const response = await this.app.inject({
      method: "GET",
      url: `/v1/runs/${this.runId}/events?after_seq=0&limit=500`,
      headers: { cookie: this.cookie },
    });
    if (response.statusCode !== 200) throw new Error(response.body);
    return (response.json() as { events: CommittedEvent[] }).events;
  }
}

describe("apt4.0 server and scheduler liveness", () => {
  it("bounds provider calls and rule rejections while advancing through real leases and abandon", async () => {
    const app = await createServer({ databasePath: ":memory:", decisionGraceTicks: 5 });
    try {
      const backend = await RealServerBackend.create(app);
      const normal = new MockProvider("normal");
      const provider: ProposalProvider & { requestCount: number } = {
        id: "mock",
        requestCount: 0,
        async request(context, repair) {
          this.requestCount += 1;
          if (this.requestCount === 1) return { kind: "refusal", latencyMs: 0 };
          const stableContext = {
            ...context,
            context_digest: [
              "fixed-seed",
              context.actor_id,
              context.sim_tick,
              context.turn_id,
              context.trigger.reason,
              context.trigger.source_event_id ?? "none",
            ].join("|"),
          } as DecisionContext;
          return await normal.request(stableContext, repair);
        },
      };
      const errors: string[] = [];
      const scheduler = new SimulationScheduler(backend, provider, {
        onError: (message) => { errors.push(message); },
      }, {
        intervalMs: 60_000,
        delay: async () => undefined,
      });
      const initialTick = (await backend.summary()).state.sim_tick;
      scheduler.start();
      let loops = 0;
      while ((await backend.summary()).state.sim_tick < initialTick + 600 && loops < 300) {
        const current = (await backend.summary()).state.sim_tick;
        await scheduler.tickNow(Math.min(10, initialTick + 600 - current));
        await scheduler.flush();
        loops += 1;
      }
      scheduler.stop();

      const final = await backend.summary();
      const events = await backend.events();
      expect(final.state.sim_tick).toBe(initialTick + 600);
      expect(loops).toBeLessThan(300);
      expect(provider.requestCount).toBeLessThan(200);
      expect(backend.rejectionCodes.length).toBeLessThanOrEqual(30);
      expect(scheduler.errorResponseCount).toBeLessThanOrEqual(30);
      expect(backend.abandonCount).toBe(1);
      expect(errors).toEqual([]);
      expect(events.some((event) => event.type === "utterance")).toBe(true);
      expect(events.some((event) =>
        event.type === "action_started" && event.payload["action_type"] === "move_to"),
      ).toBe(true);
    } finally {
      await app.close();
    }
  }, 30_000);
});
