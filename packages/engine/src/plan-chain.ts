import type { CommittedEvent, PendingDecision } from "@cog/contracts";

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
};

type ThreadParticipants = readonly {
  readonly thread_id: string;
  readonly participant_ids: readonly string[];
}[];

export interface PlanCompleteChainReplay {
  readonly state: PlanCompleteChainState;
  /** Completion events that still had a continuation slot at commit time. */
  readonly continuationAllowedEventIds: ReadonlySet<string>;
  /** Continued chains wait one minute before their final available lease. */
  readonly deferredContinuationEventIds: ReadonlySet<string>;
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
  return chain.count < PLAN_COMPLETE_CHAIN_LIMIT && !chain.deadlineUsed;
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
  return pending.reason !== "plan_complete" || planCompleteSlotAvailable(state, pending.actor_id);
}

function eventMap(events: readonly CommittedEvent[]): ReadonlyMap<string, CommittedEvent> {
  return new Map(events.map((event) => [event.event_id, event]));
}

function resetEventForPending(
  events: ReadonlyMap<string, CommittedEvent>,
  pending: PendingDecision,
): CommittedEvent | undefined {
  if (pending.source_event_id === null) return undefined;
  const source = events.get(pending.source_event_id);
  if (source === undefined) return undefined;
  if (pending.reason === "addressed" ||
      pending.reason === "interrupted" ||
      pending.reason === "perceived_event") return source;
  if (pending.reason !== "thread_beat") return undefined;

  // A thread event resets a chain only when a new external committed event
  // caused that beat. Repeated thread updates from the same cause reset once.
  return source.cause_event_ids
    .map((eventId) => events.get(eventId))
    .filter((event): event is CommittedEvent => event !== undefined)
    .sort((left, right) => right.seq - left.seq)[0];
}

function resetChainsForPending(
  chains: PlanCompleteChainState,
  events: ReadonlyMap<string, CommittedEvent>,
  pending: PendingDecision,
): PlanCompleteChainState {
  const resetEvent = resetEventForPending(events, pending);
  if (resetEvent === undefined) return chains;
  const current = normalizedEntry(chains[pending.actor_id]);
  if (resetEvent.seq <= current.lastResetEventSeq) return chains;
  return {
    ...chains,
    [pending.actor_id]: {
      count: 0,
      deadlineUsed: false,
      lastResetEventSeq: resetEvent.seq,
    },
  };
}

/** Applies an idempotent external-cause reset while retaining the rest of runtime. */
export function runtimeWithPlanCompleteReset(
  state: Pick<EngineState, "runtime" | "events">,
  pending: PendingDecision,
): EngineRuntime {
  const chains = resetChainsForPending(
    state.runtime.planCompleteChains ?? {},
    eventMap(state.events),
    pending,
  );
  return chains === state.runtime.planCompleteChains
    ? state.runtime
    : { ...state.runtime, planCompleteChains: chains };
}

/** Counts only a successfully committed model action, never a lease or fallback. */
export function runtimeWithCommittedPlanComplete(
  state: Pick<EngineState, "runtime" | "events">,
  trigger: PendingDecision,
  source: CommittedEvent["source"],
): EngineRuntime {
  if (source !== "model" || trigger.reason !== "plan_complete") return state.runtime;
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
  if (source.type === "thread_opened" || source.type === "thread_progressed") {
    const threadId = source.payload["thread_id"];
    const thread = threadParticipants.find((entry) => entry.thread_id === threadId);
    if (thread?.participant_ids.includes(actorId) === true) {
      return pendingForSource(source, actorId, "thread_beat");
    }
  }
  if (source.perceived_by.some((candidate) => candidate === actorId) && source.actor_id !== actorId) {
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
  const deferredContinuationEventIds = new Set<string>();
  let chains: PlanCompleteChainState = {};

  const reset = (pending: PendingDecision): void => {
    chains = resetChainsForPending(chains, byId, pending);
  };
  const countPlanComplete = (actorId: string, source: CommittedEvent): void => {
    const current = normalizedEntry(chains[actorId]);
    chains = {
      ...chains,
      [actorId]: {
        ...current,
        count: Math.min(PLAN_COMPLETE_CHAIN_LIMIT, current.count + 1),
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
    if (event.type === "item_transferred") {
      for (const actorId of event.perceived_by) {
        if (actorId !== event.actor_id) reset(pendingForSource(event, actorId, "perceived_event"));
      }
    }
    if (event.type === "environment_event" && event.source === "director" &&
        event.payload["kind"] === "env_package_arrives") {
      for (const actorId of event.perceived_by) {
        reset(pendingForSource(event, actorId, "perceived_event"));
      }
    }
    if (event.type === "thread_opened" || event.type === "thread_progressed") {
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
      if (chain.count < PLAN_COMPLETE_CHAIN_LIMIT && !chain.deadlineUsed) {
        continuationAllowedEventIds.add(event.event_id);
        if (chain.count > 0) deferredContinuationEventIds.add(event.event_id);
      }
    }
  }

  return { state: chains, continuationAllowedEventIds, deferredContinuationEventIds };
}

export function rebuildPlanCompleteChains(
  committedEvents: readonly CommittedEvent[],
  threadParticipants: ThreadParticipants = [],
): PlanCompleteChainState {
  return replayPlanCompleteChains(committedEvents, threadParticipants).state;
}
