import type {
  DramaticDecisionRecord,
  ReplayStep,
  ReplayTrace,
} from "@cog/contracts";

import type { EngineState } from "./types.js";

function cloned<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Creates the independently checked first row of a replay segment. */
export function createReplayTrace(
  state: EngineState,
  orderHighWater = 0,
): ReplayTrace {
  if (!Number.isSafeInteger(orderHighWater) || orderHighWater < 0) {
    throw new RangeError("Replay order high-water must be a non-negative integer.");
  }
  return {
    origin_run_id: state.world.run_id,
    initial_state_hash: state.world.state_hash,
    decision_records: [],
    origin_event_chain_head: state.eventChainHead,
    order_high_water: orderHighWater,
    steps: [],
    checks: [{
      state_version: state.world.state_version,
      state_hash: state.world.state_hash,
    }],
  };
}

/**
 * Records one authoritative operation and, independently, the resulting world
 * digest whenever that operation committed a new state version.
 */
export function appendReplayStep(
  trace: ReplayTrace,
  step: ReplayStep,
  before: EngineState,
  after: EngineState,
): ReplayTrace {
  if (before.world.run_id !== trace.origin_run_id || after.world.run_id !== trace.origin_run_id) {
    throw new Error("Replay steps must stay in their segment's origin run.");
  }
  const lastCheck = trace.checks.at(-1);
  if (lastCheck === undefined ||
      lastCheck.state_version !== before.world.state_version ||
      lastCheck.state_hash !== before.world.state_hash) {
    throw new Error("Replay trace does not end at the operation's input state.");
  }
  const versionDelta = after.world.state_version - before.world.state_version;
  if (versionDelta !== 0 && versionDelta !== 1) {
    throw new Error("One replay operation may commit at most one world batch.");
  }
  const checks = versionDelta === 0
    ? [...trace.checks]
    : [...trace.checks, {
        state_version: after.world.state_version,
        state_hash: after.world.state_hash,
      }];
  return {
    ...trace,
    steps: [...trace.steps, cloned(step)],
    checks: checks as ReplayTrace["checks"],
    origin_event_chain_head: after.eventChainHead,
    order_high_water: step.op === "issue"
      ? Math.max(trace.order_high_water, step.order)
      : trace.order_high_water,
  };
}

export function appendReplayDecisionRecord(
  trace: ReplayTrace,
  record: DramaticDecisionRecord,
): ReplayTrace {
  const existing = trace.decision_records ?? [];
  if (existing.some((candidate) => candidate.decision_id === record.decision_id)) {
    throw new Error("A replay segment may contain only one outcome per decision.");
  }
  return {
    ...trace,
    decision_records: [...existing, cloned(record)]
      .sort((left, right) => left.order - right.order),
  };
}

export interface ReplayOpenLease {
  readonly decisionId: string;
  readonly order: number;
}

/** Returns leases still open at the exact step-array cut point. */
export function replayOpenLeases(trace: ReplayTrace): ReplayOpenLease[] {
  const open = new Map<string, number>();
  for (const step of trace.steps) {
    if (step.op === "issue") open.set(step.decision_id, step.order);
    if (step.op === "close_lease") open.delete(step.decision_id);
    if (step.op === "model") open.delete(step.proposal.decision_id);
    if (step.op === "fallback") open.delete(step.decision_id);
  }
  return [...open.entries()]
    .map(([decisionId, order]) => ({ decisionId, order }))
    .sort((left, right) => left.order - right.order || left.decisionId.localeCompare(right.decisionId));
}

export function replayOrderHighWater(traces: readonly ReplayTrace[]): number {
  return traces.reduce((maximum, trace) => Math.max(maximum, trace.order_high_water), 0);
}
