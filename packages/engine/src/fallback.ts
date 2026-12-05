import type { ActionProposal, ModelOutput } from "@cog/contracts";

import { apply } from "./apply.js";
import {
  EMPTY_EVENT_CHAIN_HASH,
  nextEventChainHash,
  type CanonicalJsonValue,
} from "./hash.js";
import { SeededRng } from "./rng.js";
import { canActorDecideNow, characterById } from "./state.js";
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

/** Selects the same kind of need-first routine used by advance, without HTTP-layer rules. */
export function fallbackOutputFor(state: EngineState, actorId: string): ModelOutput {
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
  let result = apply(state, proposal, new SeededRng(state.world.rng_state));
  if (!result.ok && proposal.output.action_type !== "wait") {
    proposal = { ...proposal, output: emptyOutput() };
    result = apply(state, proposal, new SeededRng(state.world.rng_state));
  }
  if (!result.ok) return result;

  const oldCount = state.events.length;
  const events = result.newState.events.map((event, index) => index < oldCount
    ? event
    : { ...event, source: "fallback" as const, proposal_id: null });
  let eventChainHead = EMPTY_EVENT_CHAIN_HASH;
  for (const event of events) {
    eventChainHead = nextEventChainHash(eventChainHead, event as unknown as CanonicalJsonValue);
  }
  const actorId = decision.actorId;
  const inFlight = result.newState.runtime.inFlight[actorId];
  const previousLastTick = state.runtime.lastModelDecisionTick[actorId];
  const lastModelDecisionTick = { ...result.newState.runtime.lastModelDecisionTick };
  if (previousLastTick === undefined) delete lastModelDecisionTick[actorId];
  else lastModelDecisionTick[actorId] = previousLastTick;
  const newState: EngineState = {
    ...result.newState,
    events,
    eventChainHead,
    runtime: {
      ...result.newState.runtime,
      inFlight: inFlight === undefined
        ? result.newState.runtime.inFlight
        : {
            ...result.newState.runtime.inFlight,
            [actorId]: { ...inFlight, source: "fallback", proposalId: null },
          },
      lastModelDecisionTick,
    },
  };
  return { ok: true, events: events.slice(oldCount), newState };
}
