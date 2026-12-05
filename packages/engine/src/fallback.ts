import type { ActionProposal, ModelOutput } from "@cog/contracts";

import { apply } from "./apply.js";
import { beginBatch, emit, finalizeBatch } from "./mutations.js";
import { SeededRng } from "./rng.js";
import { selectRoutine } from "./routine-selector.js";
import { canActorDecideNow, characterById, profileName } from "./state.js";
import type { ApplyResult, EngineState } from "./types.js";

function emptyOutput(): ModelOutput {
  return {
    action_type: "wait",
    target_id: "none",
    affordance_id: "none",
    item_id: "none",
    item_mode: "none",
    utterance: "",
    tone: "none",
    share_fact_id: "none",
    wait_minutes: 10,
    intent: "",
    appraisal: { target_id: "none", feeling: "none" },
    desired_but_unavailable: "",
  };
}

/** Selects through the same seeded routine selector used by advance. */
export function fallbackOutputFor(state: EngineState, actorId: string): ModelOutput {
  const decisionId = Object.entries(state.runtime.decisions)
    .filter(([, decision]) => decision.actorId === actorId)
    .sort(([left], [right]) => left.localeCompare(right))[0]?.[0];
  const selected = selectRoutine(
    state,
    actorId,
    new SeededRng(state.world.rng_state),
    {
      ...(decisionId === undefined ? {} : { ignoreDecisionId: decisionId }),
      allowInterruptibleCurrent: true,
    },
  );
  return selected.kind === "protected" ? emptyOutput() : selected.output;
}

/** Applies a fallback through the normal rules engine, then records fallback provenance. */
export function applyFallback(
  state: EngineState,
  decisionId: string,
  proposalId: string,
  contextDigest: string,
): ApplyResult {
  const decision = state.runtime.decisions[decisionId];
  if (decision === undefined) {
    return {
      ok: false,
      error: { code: "DECISION_NOT_FOUND", violations: [] },
      events: [],
      newState: state,
    };
  }
  if (!canActorDecideNow(state, decision.actorId)) {
    const actor = characterById(state, decision.actorId);
    const violation = actor?.status === "asleep"
      ? { code: "ACTOR_ASLEEP" as const, path: "/output/action_type", detail: "The actor is asleep." }
      : actor?.current_action?.interruptible === false
        ? { code: "ACTOR_BUSY" as const, path: "/output/action_type", detail: "The current action cannot be interrupted." }
        : { code: "OPTION_NOT_OFFERED" as const, path: "/output/action_type", detail: "The actor cannot decide now." };
    return {
      ok: false,
      error: { code: "ILLEGAL_ACTION", violations: [violation] },
      events: [],
      newState: state,
    };
  }
  const selection = selectRoutine(
    state,
    decision.actorId,
    new SeededRng(state.world.rng_state),
    { ignoreDecisionId: decisionId, allowInterruptibleCurrent: true },
  );
  if (selection.kind === "protected") {
    const draft = beginBatch(state);
    const event = emit(draft, {
      type: "decision_fallback",
      actorId: decision.actorId,
      payload: {
        reason: "routine_protected",
        trigger_reason: decision.trigger.reason,
      },
      source: "fallback",
      decisionId,
      proposalId: null,
      causeEventIds: decision.trigger.source_event_id === null
        ? []
        : [decision.trigger.source_event_id],
      perceivedBy: [],
      logText: profileName(draft, decision.actorId) + "暫時維持原本的安排。",
    });
    const { [decisionId]: _resolved, ...decisions } = draft.runtime.decisions;
    draft.runtime = { ...draft.runtime, decisions };
    const newState = finalizeBatch(draft, selection.rng.serialize());
    return { ok: true, events: [event], newState };
  }
  const proposal: ActionProposal = {
    schema_version: "cog.v1",
    run_id: state.world.run_id,
    decision_id: decisionId,
    proposal_id: proposalId,
    base_state_version: state.world.state_version,
    context_digest: contextDigest,
    attempt: 1,
    output: selection.output,
    client_meta: {
      provider: "mock",
      model: "rule-fallback",
      latency_ms: 0,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  };
  return apply(
    state,
    proposal,
    selection.rng,
    { source: "fallback", proposalId: null },
  );
}
