import type { CommittedEvent, PendingDecision } from "@cog/contracts";

import { isPerceivedEventStarter } from "./perception.js";
import {
  CURRENT_RULESET_VERSION,
  rulesetParameters,
  type PlanCompleteRules,
  type RulesetVersion,
} from "./rulesets.js";
import type {
  EngineRuntime,
  EngineState,
  PlanCompleteBudgetState,
  PlanCompleteChainEntry,
  PlanCompleteChainState,
} from "./types.js";

const CURRENT_PLAN_COMPLETE_RULES = rulesetParameters(CURRENT_RULESET_VERSION).planComplete;

/** Current-ruleset aliases retained for callers that only target new runs. */
export const PLAN_COMPLETE_CHAIN_LIMIT = CURRENT_PLAN_COMPLETE_RULES.chainLimit;
export const PLAN_COMPLETE_BUDGET_REFILL_PER_HOUR =
  CURRENT_PLAN_COMPLETE_RULES.bucketRefillPerHour;
export const PLAN_COMPLETE_BUDGET_BURST = CURRENT_PLAN_COMPLETE_RULES.bucketBurst;
export const PLAN_COMPLETE_BUDGET_TICKS_PER_HOUR = 60;
export const PLAN_COMPLETE_BUDGET_SCALE = PLAN_COMPLETE_BUDGET_TICKS_PER_HOUR;
export const PLAN_COMPLETE_BUDGET_TOKEN_COST_FIXED = PLAN_COMPLETE_BUDGET_SCALE;
export const PLAN_COMPLETE_BUDGET_CAPACITY_FIXED =
  PLAN_COMPLETE_BUDGET_BURST * PLAN_COMPLETE_BUDGET_SCALE;

const EMPTY_ENTRY: PlanCompleteChainEntry = {
  count: 0,
  deadlineUsed: false,
  lastResetEventSeq: 0,
  starterEventId: null,
  threadResetCauseEventIds: [],
};

type ThreadParticipants = readonly {
  readonly thread_id: string;
  readonly participant_ids: readonly string[];
}[];

export interface PlanCompleteChainReplay {
  readonly state: PlanCompleteChainState;
  readonly budget?: PlanCompleteBudgetState;
  /** Completion events that still had a continuation slot at commit time. */
  readonly continuationAllowedEventIds: ReadonlySet<string>;
  /** Completion event -> starter event, used to supersede work from an older chain. */
  readonly sourceOwnerByEventId: Readonly<Record<string, string>>;
}

export interface PlanCompleteBudgetConsumption {
  readonly consumed: boolean;
  readonly runtime: EngineRuntime;
}

function rulesetVersionForRuntime(runtime: Pick<EngineRuntime, "rulesetVersion">): RulesetVersion {
  return runtime.rulesetVersion ?? CURRENT_RULESET_VERSION;
}

function planCompleteRulesFor(
  state: Pick<EngineState, "runtime">,
): PlanCompleteRules {
  return rulesetParameters(rulesetVersionForRuntime(state.runtime)).planComplete;
}

function budgetCapacityFixed(rules: PlanCompleteRules): number {
  return rules.bucketBurst * PLAN_COMPLETE_BUDGET_SCALE;
}

export function initialPlanCompleteBudget(
  tick: number,
  rulesetVersion: RulesetVersion = CURRENT_RULESET_VERSION,
): PlanCompleteBudgetState {
  return {
    tokensFixed: budgetCapacityFixed(rulesetParameters(rulesetVersion).planComplete),
    updatedTick: Number.isSafeInteger(tick) ? tick : 0,
  };
}

function normalizedBudget(
  budget: PlanCompleteBudgetState | undefined,
  defaultTick: number,
  rules: PlanCompleteRules,
): PlanCompleteBudgetState {
  const capacityFixed = budgetCapacityFixed(rules);
  if (budget === undefined) {
    return {
      tokensFixed: capacityFixed,
      updatedTick: Number.isSafeInteger(defaultTick) ? defaultTick : 0,
    };
  }
  return {
    tokensFixed: Number.isSafeInteger(budget.tokensFixed)
      ? Math.max(0, Math.min(capacityFixed, budget.tokensFixed))
      : capacityFixed,
    updatedTick: Number.isSafeInteger(budget.updatedTick)
      ? budget.updatedTick
      : defaultTick,
  };
}

function refilledBudget(
  budget: PlanCompleteBudgetState,
  throughTick: number,
  rules: PlanCompleteRules,
): PlanCompleteBudgetState {
  const targetTick = Number.isSafeInteger(throughTick)
    ? Math.max(budget.updatedTick, throughTick)
    : budget.updatedTick;
  const elapsed = targetTick - budget.updatedTick;
  const missing = budgetCapacityFixed(rules) - budget.tokensFixed;
  // `missing` is bounded by the small fixed-point bucket capacity. Short-circuit
  // before multiplying very large tick deltas, then saturate with integer-only
  // arithmetic for the ordinary case.
  const refillFixed = elapsed >= missing
    ? missing
    : Math.min(missing, elapsed * rules.bucketRefillPerHour);
  return {
    tokensFixed: budget.tokensFixed + refillFixed,
    updatedTick: targetTick,
  };
}

function consumeBudget(
  budget: PlanCompleteBudgetState,
  tick: number,
  rules: PlanCompleteRules,
): { readonly budget: PlanCompleteBudgetState; readonly consumed: boolean } {
  const refilled = refilledBudget(budget, tick, rules);
  if (refilled.tokensFixed < PLAN_COMPLETE_BUDGET_TOKEN_COST_FIXED) {
    return { budget: refilled, consumed: false };
  }
  return {
    budget: {
      tokensFixed: refilled.tokensFixed - PLAN_COMPLETE_BUDGET_TOKEN_COST_FIXED,
      updatedTick: refilled.updatedTick,
    },
    consumed: true,
  };
}

export function runtimeWithRefilledPlanCompleteBudget(
  state: Pick<EngineState, "runtime">,
  throughTick: number,
): EngineRuntime {
  const rules = planCompleteRulesFor(state);
  if (rules.bucketBurst === 0) return state.runtime;
  return {
    ...state.runtime,
    planCompleteBudget: refilledBudget(
      normalizedBudget(state.runtime.planCompleteBudget, throughTick, rules),
      throughTick,
      rules,
    ),
  };
}

export function runtimeWithConsumedPlanCompleteBudget(
  state: Pick<EngineState, "runtime" | "world">,
): PlanCompleteBudgetConsumption {
  const rules = planCompleteRulesFor(state);
  if (rules.bucketBurst === 0) return { consumed: true, runtime: state.runtime };
  const result = consumeBudget(
    normalizedBudget(state.runtime.planCompleteBudget, state.world.sim_tick, rules),
    state.world.sim_tick,
    rules,
  );
  return {
    consumed: result.consumed,
    runtime: {
      ...state.runtime,
      planCompleteBudget: result.budget,
    },
  };
}

function normalizedEntry(
  entry: PlanCompleteChainEntry | undefined,
  chainLimit: number,
): PlanCompleteChainEntry {
  if (entry === undefined) return EMPTY_ENTRY;
  return {
    count: Number.isSafeInteger(entry.count) && entry.count > 0
      ? Math.min(chainLimit, entry.count)
      : 0,
    deadlineUsed: entry.deadlineUsed === true,
    lastResetEventSeq: Number.isSafeInteger(entry.lastResetEventSeq) && entry.lastResetEventSeq > 0
      ? entry.lastResetEventSeq
      : 0,
    starterEventId: typeof entry.starterEventId === "string" ? entry.starterEventId : null,
    threadResetCauseEventIds: Array.isArray(entry.threadResetCauseEventIds)
      ? [...new Set(entry.threadResetCauseEventIds.filter((eventId) => typeof eventId === "string"))]
      : [],
  };
}

export function planCompleteChainFor(
  state: Pick<EngineState, "runtime">,
  actorId: string,
): PlanCompleteChainEntry {
  const rules = planCompleteRulesFor(state);
  return normalizedEntry(state.runtime.planCompleteChains?.[actorId], rules.chainLimit);
}

export function planCompleteSlotAvailable(
  state: Pick<EngineState, "runtime">,
  actorId: string,
): boolean {
  const chain = planCompleteChainFor(state, actorId);
  const rules = planCompleteRulesFor(state);
  return chain.starterEventId !== null &&
    chain.count < rules.chainLimit &&
    (!rules.deadlineEndsChain || !chain.deadlineUsed);
}

export function isReplyDeadlineSource(event: CommittedEvent | undefined): boolean {
  return event?.type === "action_completed" &&
    event.actor_id !== null &&
    event.payload["action_type"] === "talk_to" &&
    event.perceived_by.some((actorId) => actorId !== event.actor_id);
}

export function planCompletePendingAllowed(
  state: Pick<EngineState, "runtime">,
  pending: PendingDecision,
): boolean {
  if (pending.reason !== "plan_complete") return true;
  if (!planCompleteSlotAvailable(state, pending.actor_id) || pending.source_event_id === null) {
    return false;
  }
  const chain = planCompleteChainFor(state, pending.actor_id);
  return state.runtime.planCompleteSourceOwners?.[pending.source_event_id] === chain.starterEventId;
}

/** Records which starter owns a completion before its continuation is queued or leased. */
export function runtimeWithPlanCompleteSourceOwner(
  state: Pick<EngineState, "runtime">,
  actorId: string,
  sourceEventId: string,
): EngineRuntime {
  const chain = planCompleteChainFor(state, actorId);
  if (chain.starterEventId === null) return state.runtime;
  return {
    ...state.runtime,
    planCompleteSourceOwners: {
      ...(state.runtime.planCompleteSourceOwners ?? {}),
      [sourceEventId]: chain.starterEventId,
    },
  };
}

function eventMap(events: readonly CommittedEvent[]): ReadonlyMap<string, CommittedEvent> {
  return new Map(events.map((event) => [event.event_id, event]));
}

function isThreadEvent(event: CommittedEvent): boolean {
  return event.type === "thread_opened" || event.type === "thread_progressed";
}

function externalThreadCause(
  events: ReadonlyMap<string, CommittedEvent>,
  threadEvent: CommittedEvent,
): CommittedEvent | undefined {
  const visited = new Set<string>();
  const candidates: CommittedEvent[] = [];
  const visit = (event: CommittedEvent): void => {
    if (visited.has(event.event_id)) return;
    visited.add(event.event_id);
    for (const causeId of event.cause_event_ids) {
      const cause = events.get(causeId);
      if (cause === undefined) continue;
      if (isThreadEvent(cause)) visit(cause);
      else candidates.push(cause);
    }
  };
  visit(threadEvent);
  return candidates.sort((left, right) => right.seq - left.seq)[0];
}

interface ResetCause {
  readonly event: CommittedEvent;
  readonly fromThread: boolean;
}

function resetCauseForPending(
  events: ReadonlyMap<string, CommittedEvent>,
  threadParticipants: ThreadParticipants,
  pending: PendingDecision,
): ResetCause | undefined {
  if (pending.source_event_id === null) return undefined;
  const source = events.get(pending.source_event_id);
  if (source === undefined) return undefined;
  if (pending.reason === "addressed") {
    const addressees = source.payload["addressee_ids"];
    return source.type === "utterance" &&
      Array.isArray(addressees) &&
      addressees.includes(pending.actor_id)
      ? { event: source, fromThread: false }
      : undefined;
  }
  if (pending.reason === "interrupted") {
    return source.type === "action_interrupted" && source.actor_id === pending.actor_id
      ? { event: source, fromThread: false }
      : undefined;
  }
  if (pending.reason === "perceived_event") {
    return isPerceivedEventStarter(source, pending.actor_id)
      ? { event: source, fromThread: false }
      : undefined;
  }
  if (pending.reason !== "thread_beat" || !isThreadEvent(source)) return undefined;
  const threadId = source.payload["thread_id"];
  const thread = typeof threadId === "string"
    ? threadParticipants.find((entry) => entry.thread_id === threadId)
    : undefined;
  if (thread?.participant_ids.includes(pending.actor_id) !== true) return undefined;
  const external = externalThreadCause(events, source);
  return external === undefined ? undefined : { event: external, fromThread: true };
}

function resetChainsForPending(
  chains: PlanCompleteChainState,
  events: ReadonlyMap<string, CommittedEvent>,
  threadParticipants: ThreadParticipants,
  pending: PendingDecision,
  rules: PlanCompleteRules,
): PlanCompleteChainState {
  const cause = resetCauseForPending(events, threadParticipants, pending);
  if (cause === undefined) return chains;
  const current = normalizedEntry(chains[pending.actor_id], rules.chainLimit);
  if (cause.fromThread) {
    if (current.threadResetCauseEventIds.includes(cause.event.event_id)) return chains;
  } else if (cause.event.seq <= current.lastResetEventSeq) {
    return chains;
  }
  return {
    ...chains,
    [pending.actor_id]: {
      count: 0,
      deadlineUsed: false,
      lastResetEventSeq: Math.max(current.lastResetEventSeq, cause.event.seq),
      starterEventId: cause.event.event_id,
      threadResetCauseEventIds: cause.fromThread
        ? [...current.threadResetCauseEventIds, cause.event.event_id]
        : current.threadResetCauseEventIds,
    },
  };
}

/** Applies an idempotent qualifying-starter reset while retaining the rest of runtime. */
export function runtimeWithPlanCompleteReset(
  state: Pick<EngineState, "runtime" | "events" | "world">,
  pending: PendingDecision,
): EngineRuntime {
  const rules = planCompleteRulesFor(state);
  const chains = resetChainsForPending(
    state.runtime.planCompleteChains ?? {},
    eventMap(state.events),
    state.world.threads,
    pending,
    rules,
  );
  if (chains === state.runtime.planCompleteChains) return state.runtime;
  const runtime: EngineRuntime = { ...state.runtime, planCompleteChains: chains };
  const decisions = Object.fromEntries(Object.entries(runtime.decisions).filter(([, decision]) =>
    decision.actorId !== pending.actor_id ||
    decision.trigger.reason !== "plan_complete" ||
    planCompletePendingAllowed({ runtime }, decision.trigger)));
  return Object.keys(decisions).length === Object.keys(runtime.decisions).length
    ? runtime
    : { ...runtime, decisions };
}

/** Counts only a successfully committed model action, never a lease or fallback. */
export function runtimeWithCommittedPlanComplete(
  state: Pick<EngineState, "runtime" | "events">,
  trigger: PendingDecision,
  source: CommittedEvent["source"],
): EngineRuntime {
  if (source !== "model" ||
      trigger.reason !== "plan_complete" ||
      !planCompletePendingAllowed(state, trigger)) return state.runtime;
  const current = planCompleteChainFor(state, trigger.actor_id);
  const rules = planCompleteRulesFor(state);
  const triggerEvent = trigger.source_event_id === null
    ? undefined
    : state.events.find((event) => event.event_id === trigger.source_event_id);
  return {
    ...state.runtime,
    planCompleteChains: {
      ...(state.runtime.planCompleteChains ?? {}),
      [trigger.actor_id]: {
        ...current,
        count: Math.min(rules.chainLimit, current.count + 1),
        deadlineUsed: current.deadlineUsed || isReplyDeadlineSource(triggerEvent),
      },
    },
  };
}

function pendingForSource(
  event: CommittedEvent,
  actorId: string,
  reason: PendingDecision["reason"],
): PendingDecision {
  return {
    actor_id: actorId,
    reason,
    source_event_id: event.event_id,
    not_before_tick: event.tick,
  };
}

function replacementInterruptions(events: readonly CommittedEvent[]): ReadonlySet<string> {
  const lastStarts = new Map<string, number>();
  for (const event of events) {
    if (event.type !== "action_started" || event.actor_id === null || event.decision_id === null) continue;
    lastStarts.set(
      `${event.state_version}\u0000${event.actor_id}\u0000${event.decision_id}`,
      event.seq,
    );
  }
  return new Set(events.flatMap((event) => {
    if (event.type !== "action_interrupted" || event.actor_id === null || event.decision_id === null) return [];
    const laterStart = lastStarts.get(
      `${event.state_version}\u0000${event.actor_id}\u0000${event.decision_id}`,
    );
    return laterStart !== undefined && laterStart > event.seq ? [event.event_id] : [];
  }));
}

function inferredTrigger(
  source: CommittedEvent,
  actorId: string,
  threadParticipants: ThreadParticipants,
): PendingDecision | undefined {
  if (source.type === "action_completed") {
    return pendingForSource(source, actorId, "plan_complete");
  }
  if (source.type === "utterance" &&
      Array.isArray(source.payload["addressee_ids"]) &&
      source.payload["addressee_ids"].some((candidate) => candidate === actorId)) {
    return pendingForSource(source, actorId, "addressed");
  }
  if (source.type === "action_interrupted" && source.actor_id === actorId) {
    return pendingForSource(source, actorId, "interrupted");
  }
  if (isThreadEvent(source)) {
    const threadId = source.payload["thread_id"];
    const thread = threadParticipants.find((entry) => entry.thread_id === threadId);
    if (thread?.participant_ids.includes(actorId) === true) {
      return pendingForSource(source, actorId, "thread_beat");
    }
  }
  if (isPerceivedEventStarter(source, actorId)) {
    return pendingForSource(source, actorId, "perceived_event");
  }
  return undefined;
}

/**
 * Replays the compact chain cache from committed evidence. action_started
 * causes identify which committed model actions consumed plan_complete work.
 */
export function replayPlanCompleteChains(
  committedEvents: readonly CommittedEvent[],
  threadParticipants: ThreadParticipants = [],
  throughTick?: number,
  rulesetVersion: RulesetVersion = CURRENT_RULESET_VERSION,
): PlanCompleteChainReplay {
  const rules = rulesetParameters(rulesetVersion).planComplete;
  const finalTick = throughTick ?? committedEvents.reduce(
    (latest, event) => Math.max(latest, event.tick),
    0,
  );
  const events = committedEvents
    .filter((event) => event.tick <= finalTick)
    .sort((left, right) => left.seq - right.seq);
  const byId = eventMap(events);
  const replacedInterruptions = replacementInterruptions(events);
  const continuationAllowedEventIds = new Set<string>();
  const sourceOwnerByEventId: Record<string, string> = {};
  let chains: PlanCompleteChainState = {};
  let budget = rules.bucketBurst === 0
    ? undefined
    : initialPlanCompleteBudget(events[0]?.tick ?? finalTick, rulesetVersion);

  const reset = (pending: PendingDecision): void => {
    chains = resetChainsForPending(chains, byId, threadParticipants, pending, rules);
  };
  const countPlanComplete = (actorId: string, source: CommittedEvent): void => {
    const current = normalizedEntry(chains[actorId], rules.chainLimit);
    if (current.starterEventId === null ||
        sourceOwnerByEventId[source.event_id] !== current.starterEventId ||
        current.count >= rules.chainLimit ||
        (rules.deadlineEndsChain && current.deadlineUsed)) return;
    chains = {
      ...chains,
      [actorId]: {
        ...current,
        count: current.count + 1,
        deadlineUsed: current.deadlineUsed || isReplyDeadlineSource(source),
      },
    };
  };

  for (const event of events) {
    if (event.type === "utterance" && Array.isArray(event.payload["addressee_ids"])) {
      for (const actorId of event.payload["addressee_ids"]) {
        if (typeof actorId === "string") reset(pendingForSource(event, actorId, "addressed"));
      }
    }
    if (event.type === "action_interrupted" && event.actor_id !== null &&
        !replacedInterruptions.has(event.event_id)) {
      reset(pendingForSource(event, event.actor_id, "interrupted"));
    }
    for (const actorId of event.perceived_by) {
      if (isPerceivedEventStarter(event, actorId)) {
        reset(pendingForSource(event, actorId, "perceived_event"));
      }
    }
    if (isThreadEvent(event)) {
      const threadId = event.payload["thread_id"];
      const thread = threadParticipants.find((entry) => entry.thread_id === threadId);
      for (const actorId of thread?.participant_ids ?? []) {
        reset(pendingForSource(event, actorId, "thread_beat"));
      }
    }

    if ((event.type === "action_started" || event.type === "decision_fallback") &&
        event.actor_id !== null) {
      const source = event.cause_event_ids.map((eventId) => byId.get(eventId))
        .find((candidate): candidate is CommittedEvent => candidate !== undefined);
      if (source !== undefined) {
        const trigger = event.type === "decision_fallback" &&
          typeof event.payload["trigger_reason"] === "string"
          ? pendingForSource(
              source,
              event.actor_id,
              event.payload["trigger_reason"] as PendingDecision["reason"],
            )
          : inferredTrigger(source, event.actor_id, threadParticipants);
        if (trigger !== undefined && trigger.reason !== "plan_complete") reset(trigger);
        if (event.type === "action_started" && event.source === "model" &&
            trigger?.reason === "plan_complete") {
          countPlanComplete(event.actor_id, source);
        }
      }
    }

    if (event.type === "action_completed" && event.actor_id !== null) {
      const chain = normalizedEntry(chains[event.actor_id], rules.chainLimit);
      const canContinue = chain.starterEventId !== null &&
        chain.count < rules.chainLimit &&
        (!rules.deadlineEndsChain || !chain.deadlineUsed);
      const suppliesPlanComplete = event.payload["plan_completed"] === true ||
        isReplyDeadlineSource(event);
      if (canContinue && suppliesPlanComplete && chain.starterEventId !== null) {
        let consumed = true;
        if (budget !== undefined) {
          const result = consumeBudget(budget, event.tick, rules);
          budget = result.budget;
          consumed = result.consumed;
        }
        if (consumed) {
          continuationAllowedEventIds.add(event.event_id);
          sourceOwnerByEventId[event.event_id] = chain.starterEventId;
        }
      }
    }
  }

  if (budget !== undefined) budget = refilledBudget(budget, finalTick, rules);
  return {
    state: chains,
    ...(budget === undefined ? {} : { budget }),
    continuationAllowedEventIds,
    sourceOwnerByEventId,
  };
}

export function rebuildPlanCompleteChains(
  committedEvents: readonly CommittedEvent[],
  threadParticipants: ThreadParticipants = [],
  rulesetVersion: RulesetVersion = CURRENT_RULESET_VERSION,
): PlanCompleteChainState {
  return replayPlanCompleteChains(
    committedEvents,
    threadParticipants,
    undefined,
    rulesetVersion,
  ).state;
}

export function rebuildPlanCompleteBudget(
  committedEvents: readonly CommittedEvent[],
  throughTick: number,
  threadParticipants: ThreadParticipants = [],
  rulesetVersion: RulesetVersion = CURRENT_RULESET_VERSION,
): PlanCompleteBudgetState | undefined {
  return replayPlanCompleteChains(
    committedEvents,
    threadParticipants,
    throughTick,
    rulesetVersion,
  ).budget;
}

export function ensurePlanCompleteBudget(state: EngineState): EngineState {
  const rulesetVersion = rulesetVersionForRuntime(state.runtime);
  const rules = rulesetParameters(rulesetVersion).planComplete;
  if (rules.bucketBurst === 0) {
    if (state.runtime.planCompleteBudget === undefined) return state;
    const { planCompleteBudget: _cachedBudget, ...runtime } = state.runtime;
    return {
      ...state,
      runtime,
    };
  }
  if (state.runtime.planCompleteBudget !== undefined) return state;
  const rebuilt = rebuildPlanCompleteBudget(
    state.events,
    state.world.sim_tick,
    state.world.threads,
    rulesetVersion,
  );
  if (rebuilt === undefined) throw new Error("Bucketed ruleset did not rebuild a continuation budget.");
  return {
    ...state,
    runtime: {
      ...state.runtime,
      planCompleteBudget: rebuilt,
    },
  };
}
