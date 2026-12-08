import type { CommittedEvent } from "@cog/contracts";

import type { EngineState } from "./types.js";

export type ActivityDistribution = Readonly<Record<string, number>>;
export type ActivityMinutes = Readonly<Record<string, ActivityDistribution>>;

export interface ActivitySegment {
  readonly actorId: string;
  readonly from: number;
  readonly to: number;
  readonly category: string;
  readonly startedEventId: string | null;
}

export function personaActivityCategory(payload: Readonly<Record<string, unknown>>): string {
  const actionType = String(payload["action_type"] ?? "idle");
  if (actionType === "wait") return "idle";
  if (actionType === "move_to") return "move";
  const affordanceId = String(payload["affordance_id"] ?? "");
  if (/^aff_work_(xiaoqing|azhe|wenwen)$/u.test(affordanceId)) return "desk";
  if (/^aff_sleep_(xiaoqing|azhe|wenwen)$/u.test(affordanceId)) return "sleep";
  if (affordanceId !== "") {
    return affordanceId
      .replace(/^aff_/u, "")
      .replace(/_(xiaoqing|azhe|wenwen)$/u, "");
  }
  return actionType;
}

function terminalTick(
  events: readonly CommittedEvent[],
  started: CommittedEvent,
): number | undefined {
  return events.find((event) =>
    event.tick >= started.tick &&
    (event.type === "action_completed" || event.type === "action_interrupted") &&
    (event.cause_event_ids as readonly string[]).includes(started.event_id))?.tick;
}

export function activitySegmentsForWindow(
  state: Pick<EngineState, "events" | "profiles">,
  start: number,
  end: number,
): readonly ActivitySegment[] {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    throw new Error("activity window must be finite and half-open");
  }
  const result: ActivitySegment[] = [];
  for (const profile of state.profiles) {
    const actorId = profile.character_id;
    const starts = state.events
      .filter((event) =>
        event.type === "action_started" &&
        event.actor_id === actorId &&
        event.tick < end &&
        typeof event.payload["end_tick"] === "number" &&
        event.payload["end_tick"] > start)
      .sort((left, right) => left.tick - right.tick || left.seq - right.seq);
    let cursor = start;
    for (const [index, event] of starts.entries()) {
      const from = Math.max(start, event.tick, cursor);
      if (from > cursor) {
        result.push({
          actorId,
          from: cursor,
          to: from,
          category: "idle",
          startedEventId: null,
        });
      }
      const next = starts[index + 1];
      const rawEnd = Number(event.payload["end_tick"]);
      const to = Math.min(
        end,
        rawEnd,
        terminalTick(state.events, event) ?? rawEnd,
        next?.tick ?? end,
      );
      if (to > from) {
        result.push({
          actorId,
          from,
          to,
          category: personaActivityCategory(event.payload),
          startedEventId: event.event_id,
        });
        cursor = to;
      }
    }
    if (cursor < end) {
      result.push({
        actorId,
        from: cursor,
        to: end,
        category: "idle",
        startedEventId: null,
      });
    }
  }
  return result;
}

export function activityMinutesForWindow(
  state: Pick<EngineState, "events" | "profiles">,
  start: number,
  end: number,
): ActivityMinutes {
  const byActor: Record<string, Record<string, number>> = Object.fromEntries(
    state.profiles.map((profile) => [profile.character_id, {}]),
  );
  for (const segment of activitySegmentsForWindow(state, start, end)) {
    const actor = byActor[segment.actorId] ?? {};
    actor[segment.category] = (actor[segment.category] ?? 0) + segment.to - segment.from;
    byActor[segment.actorId] = actor;
  }
  return byActor;
}

/** Jensen-Shannon divergence using log base 2, with no display rounding. */
export function jensenShannonDivergence(
  left: ActivityDistribution,
  right: ActivityDistribution,
): number {
  const leftTotal = Object.values(left).reduce((sum, value) => sum + value, 0);
  const rightTotal = Object.values(right).reduce((sum, value) => sum + value, 0);
  if (leftTotal <= 0 || rightTotal <= 0) return 0;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  let result = 0;
  for (const key of keys) {
    const p = (left[key] ?? 0) / leftTotal;
    const q = (right[key] ?? 0) / rightTotal;
    const midpoint = (p + q) / 2;
    if (p > 0) result += 0.5 * p * Math.log2(p / midpoint);
    if (q > 0) result += 0.5 * q * Math.log2(q / midpoint);
  }
  return result;
}
