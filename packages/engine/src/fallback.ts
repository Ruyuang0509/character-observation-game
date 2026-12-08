import type { ActionProposal, ModelOutput } from "@cog/contracts";

import { apply } from "./apply.js";
import { beginBatch, emit, finalizeBatch } from "./mutations.js";
import { SeededRng } from "./rng.js";
import { routineOutputKey, selectRoutine } from "./routine-selector.js";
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
  if (state.runtime.rulesetVersion === "rs_core.1") {
    const actor = characterById(state, actorId);
    if (actor === undefined) return emptyOutput();
    const need = Object.entries(actor.needs)
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))[0]?.[0] as
        | keyof typeof actor.needs
        | undefined;
    if (need === undefined || actor.needs[need] <= 85) return emptyOutput();

    const candidates = state.worldConfig.scene.objects
      .filter((object) => object.location_id === actor.location_id)
      .flatMap((object) => object.affordances
        .filter((affordance) => {
          const runtime = state.world.objects.find((entry) => entry.object_id === object.object_id);
          const hasRequiredItem = affordance.requires_item_tag === undefined || actor.inventory.some((itemId) =>
            (state.runtime.items[itemId]?.definition.tags as readonly string[] | undefined)
              ?.includes(affordance.requires_item_tag ?? "") ?? false);
          return (affordance.effects[need] ?? 0) < 0 &&
            (runtime?.occupied_by.length ?? 0) < affordance.capacity &&
            hasRequiredItem;
        })
        .map((affordance) => ({ object, affordance })));
    candidates.sort((left, right) =>
      (left.affordance.effects[need] ?? 0) - (right.affordance.effects[need] ?? 0) ||
      left.object.object_id.localeCompare(right.object.object_id) ||
      left.affordance.affordance_id.localeCompare(right.affordance.affordance_id));
    const chosen = candidates[0];
    if (chosen === undefined) return emptyOutput();
    return {
      ...emptyOutput(),
      action_type: "interact_with",
      target_id: chosen.object.object_id,
      affordance_id: chosen.affordance.affordance_id,
      wait_minutes: 0,
    };
  }
  const decisionEntry = Object.entries(state.runtime.decisions)
    .filter(([, decision]) => decision.actorId === actorId)
    .sort(([left], [right]) => left.localeCompare(right))[0];
  const decisionId = decisionEntry?.[0];
  const selected = selectRoutine(
    state,
    actorId,
    new SeededRng(state.world.rng_state),
    {
      ...(decisionId === undefined ? {} : { ignoreDecisionId: decisionId }),
      allowInterruptibleCurrent: true,
      ...(decisionEntry === undefined ? {} : { legalActions: decisionEntry[1].legalActions }),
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
  if (state.runtime.rulesetVersion === "rs_core.1") {
    let proposal: ActionProposal = {
      schema_version: "cog.v1",
      run_id: state.world.run_id,
      decision_id: decisionId,
      proposal_id: proposalId,
      base_state_version: state.world.state_version,
      context_digest: contextDigest,
      attempt: 1,
      output: fallbackOutputFor(state, decision.actorId),
      client_meta: {
        provider: "mock",
        model: "rule-fallback",
        latency_ms: 0,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    };
    let result = apply(
      state,
      proposal,
      new SeededRng(state.world.rng_state),
      { source: "fallback", proposalId: null },
    );
    if (!result.ok && proposal.output.action_type !== "wait") {
      proposal = { ...proposal, output: emptyOutput() };
      result = apply(
        state,
        proposal,
        new SeededRng(state.world.rng_state),
        { source: "fallback", proposalId: null },
      );
    }
    return result;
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
  let selection = selectRoutine(
    state,
    decision.actorId,
    new SeededRng(state.world.rng_state),
    {
      ignoreDecisionId: decisionId,
      allowInterruptibleCurrent: true,
      legalActions: decision.legalActions,
    },
  );
  if (selection.kind === "protected") {
    const draft = beginBatch(state);
    const event = emit(draft, {
      type: "decision_fallback",
      actorId: decision.actorId,
      payload: {
        reason: "routine_protected",
        trigger_reason: decision.trigger.reason,
        trigger_not_before_tick: decision.trigger.not_before_tick,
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
  const excluded = new Set<string>();
  const candidateLimit = state.worldConfig.scene.locations.length +
    state.worldConfig.scene.objects.reduce((sum, object) =>
      sum + object.affordances.length, 0) + 1;
  let currentRng = selection.rng;
  for (let attempt = 0; attempt < candidateLimit; attempt += 1) {
    if (attempt > 0) {
      selection = selectRoutine(
        state,
        decision.actorId,
        currentRng,
        {
          ignoreDecisionId: decisionId,
          allowInterruptibleCurrent: true,
          legalActions: decision.legalActions,
          excludedOutputKeys: [...excluded],
        },
      );
      if (selection.kind === "protected") break;
      currentRng = selection.rng;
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
    const applied = apply(
      state,
      proposal,
      selection.rng,
      { source: "fallback", proposalId: null },
    );
    if (applied.ok || applied.error.code !== "ILLEGAL_ACTION" ||
        selection.output.action_type === "wait") return applied;
    excluded.add(routineOutputKey(selection.output));
  }

  const waitProposal: ActionProposal = {
    schema_version: "cog.v1",
    run_id: state.world.run_id,
    decision_id: decisionId,
    proposal_id: proposalId,
    base_state_version: state.world.state_version,
    context_digest: contextDigest,
    attempt: 1,
    output: emptyOutput(),
    client_meta: {
      provider: "mock",
      model: "rule-fallback",
      latency_ms: 0,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  };
  return apply(
    state,
    waitProposal,
    currentRng,
    { source: "fallback", proposalId: null },
  );
}
