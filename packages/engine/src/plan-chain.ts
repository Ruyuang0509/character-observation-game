import type { CommittedEvent, PendingDecision } from "@cog/contracts";

import { isPerceivedEventStarter } from "./perception.js";
import type {
  EngineRuntime,
  EngineState,
  PlanCompleteChainEntry,
  PlanCompleteChainState,
} from "./types.js";

export const PLAN_COMPLETE_CHAIN_LIMIT = 2;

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
  /** Completion events that still had a continuation slot at commit time. */
  readonly continuationAllowedEventIds: ReadonlySet<string>;
  /** Completion event -> starter event, used to supersede work from an older chain. */
  readonly sourceOwnerByEventId: Readonly<Record<string, string>>;
}

function normalizedEntry(entry: PlanCompleteChainEntry | undefined): PlanCompleteChainEntry {
  if (entry === undefined) return EMPTY_ENTRY;
  return {
    count: Number.isSafeInteger(entry.count) && entry.count > 0
      ? Math.min(PLAN_COMPLETE_CHAIN_LIMIT, entry.count)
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
  return normalizedEntry(state.runtime.planCompleteChains?.[actorId]);
}

export function planCompleteSlotAvailable(
  state: Pick<EngineState, "runtime">,
  actorId: string,
): boolean {
  const chain = planCompleteChainFor(state, actorId);
  return chain.starterEventId !== null &&
    chain.count < PLAN_COMPLETE_CHAIN_LIMIT &&
    !chain.deadlineUsed;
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
): PlanCompleteChainState {
  const cause = resetCauseForPending(events, threadParticipants, pending);
  if (cause === undefined) return chains;
  const current = normalizedEntry(chains[pending.actor_id]);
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
  const chains = resetChainsForPending(
    state.runtime.planCompleteChains ?? {},
    eventMap(state.events),
    state.world.threads,
    pending,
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
  const triggerEvent = trigger.source_event_id === null
    ? undefined
    : state.events.find((event) => event.event_id === trigger.source_event_id);
  return {
    ...state.runtime,
    planCompleteChains: {
      ...(state.runtime.planCompleteChains ?? {}),
      [trigger.actor_id]: {
        ...current,
        count: Math.min(PLAN_COMPLETE_CHAIN_LIMIT, current.count + 1),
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
): PlanCompleteChainReplay {
  const events = [...committedEvents].sort((left, right) => left.seq - right.seq);
  const byId = eventMap(events);
  const replacedInterruptions = replacementInterruptions(events);
  const continuationAllowedEventIds = new Set<string>();
  const sourceOwnerByEventId: Record<string, string> = {};
  let chains: PlanCompleteChainState = {};

  const reset = (pending: PendingDecision): void => {
    chains = resetChainsForPending(chains, byId, threadParticipants, pending);
  };
  const countPlanComplete = (actorId: string, source: CommittedEvent): void => {
    const current = normalizedEntry(chains[actorId]);
    if (current.starterEventId === null ||
        sourceOwnerByEventId[source.event_id] !== current.starterEventId ||
        current.count >= PLAN_COMPLETE_CHAIN_LIMIT ||
        current.deadlineUsed) return;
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
      const chain = normalizedEntry(chains[event.actor_id]);
      const canContinue = chain.starterEventId !== null &&
        chain.count < PLAN_COMPLETE_CHAIN_LIMIT &&
        !chain.deadlineUsed;
      const suppliesPlanComplete = event.payload["plan_completed"] === true ||
        isReplyDeadlineSource(event);
      if (canContinue && suppliesPlanComplete && chain.starterEventId !== null) {
        continuationAllowedEventIds.add(event.event_id);
        sourceOwnerByEventId[event.event_id] = chain.starterEventId;
      }
    }
  }

  return { state: chains, continuationAllowedEventIds, sourceOwnerByEventId };
}

export function rebuildPlanCompleteChains(
  committedEvents: readonly CommittedEvent[],
  threadParticipants: ThreadParticipants = [],
): PlanCompleteChainState {
  return replayPlanCompleteChains(committedEvents, threadParticipants).state;
}
