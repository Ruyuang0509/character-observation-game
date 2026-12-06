import type { PendingDecision } from "@cog/contracts";

export type DramaticDecisionReason = Exclude<
  PendingDecision["reason"],
  "idle" | "need_urgent"
>;

const DRAMATIC_DECISION_REASONS: ReadonlySet<PendingDecision["reason"]> = new Set([
  "addressed",
  "interrupted",
  "perceived_event",
  "thread_beat",
  "plan_complete",
]);

export function isDramaticDecisionReason(
  reason: PendingDecision["reason"],
): reason is DramaticDecisionReason {
  return DRAMATIC_DECISION_REASONS.has(reason);
}

export function isDramaticPendingDecision(
  pending: PendingDecision,
): pending is PendingDecision & { readonly reason: DramaticDecisionReason } {
  return isDramaticDecisionReason(pending.reason);
}
