import type {
  ActionProposal,
  CharacterState,
  DecisionContext,
  ModelOutput,
  WorldState,
} from "../src/index.js";
import {
  createBuiltInSample,
  issueDecision,
  withStateHash,
  type EngineState,
} from "../src/index.js";

let sequence = 0;

export function kitchenState(): EngineState {
  const base = createBuiltInSample("test-seed");
  const positions: Record<string, { x: number; y: number }> = {
    chr_xiaoqing: { x: 7, y: 9 },
    chr_azhe: { x: 9, y: 9 },
    chr_wenwen: { x: 5, y: 8 },
  };
  return withStateHash({
    ...base,
    world: {
      ...base.world,
      characters: base.world.characters.map((character) => ({
        ...character,
        location_id: "loc_kitchen",
        position: positions[character.character_id] ?? character.position,
        status: "active",
        current_action: null,
        conversation_id: null,
      })) as WorldState["characters"],
    },
    runtime: { ...base.runtime, inFlight: {} },
  });
}

export function giveItem(
  state: EngineState,
  characterId: string,
  itemId: string,
): EngineState {
  return withStateHash({
    ...state,
    world: {
      ...state.world,
      characters: state.world.characters.map((character) =>
        character.character_id === characterId
          ? {
              ...character,
              inventory: [...new Set([...character.inventory, itemId])] as CharacterState["inventory"],
            }
          : character) as WorldState["characters"],
      items: state.world.items.map((item) =>
        item.item_id === itemId
          ? { ...item, holder: { kind: "character", id: characterId } }
          : item),
    },
  });
}

export function issue(
  state: EngineState,
  actorId = "chr_xiaoqing",
): { state: EngineState; context: DecisionContext } {
  sequence += 1;
  const issued = issueDecision(state, {
    actorId,
    decisionId: "dec_" + String(sequence).padStart(10, "0"),
    turnId: sequence,
    leaseExpiresAt: "2030-01-01T00:00:00Z",
    trigger: {
      actor_id: actorId,
      reason: "perceived_event",
      source_event_id: "evt_900001",
      not_before_tick: state.world.sim_tick,
    },
  });
  return { state: issued.newState, context: issued.context };
}

export function outputFor(
  actionType: ModelOutput["action_type"],
  overrides: Partial<ModelOutput> = {},
): ModelOutput {
  const defaults: Record<ModelOutput["action_type"], ModelOutput> = {
    move_to: {
      action_type: "move_to", target_id: "loc_living", affordance_id: "none",
      item_id: "none", item_mode: "none", utterance: "", tone: "none",
      share_fact_id: "none", wait_minutes: 0, intent: "",
      appraisal: { target_id: "none", feeling: "none" }, desired_but_unavailable: "",
    },
    talk_to: {
      action_type: "talk_to", target_id: "chr_azhe", affordance_id: "none",
      item_id: "none", item_mode: "none", utterance: "你好。", tone: "neutral",
      share_fact_id: "none", wait_minutes: 0, intent: "",
      appraisal: { target_id: "none", feeling: "none" }, desired_but_unavailable: "",
    },
    interact_with: {
      action_type: "interact_with", target_id: "obj_stove", affordance_id: "aff_cook",
      item_id: "none", item_mode: "none", utterance: "", tone: "none",
      share_fact_id: "none", wait_minutes: 0, intent: "",
      appraisal: { target_id: "none", feeling: "none" }, desired_but_unavailable: "",
    },
    use_item: {
      action_type: "use_item", target_id: "none", affordance_id: "none",
      item_id: "itm_pudding", item_mode: "consume", utterance: "", tone: "none",
      share_fact_id: "none", wait_minutes: 0, intent: "",
      appraisal: { target_id: "none", feeling: "none" }, desired_but_unavailable: "",
    },
    wait: {
      action_type: "wait", target_id: "none", affordance_id: "none",
      item_id: "none", item_mode: "none", utterance: "", tone: "none",
      share_fact_id: "none", wait_minutes: 5, intent: "",
      appraisal: { target_id: "none", feeling: "none" }, desired_but_unavailable: "",
    },
  };
  return { ...defaults[actionType], ...overrides };
}

export function proposal(
  context: DecisionContext,
  output: ModelOutput,
  extra: Record<string, unknown> = {},
): ActionProposal {
  sequence += 1;
  return {
    schema_version: "cog.v1",
    run_id: context.run_id,
    decision_id: context.decision_id,
    proposal_id: "prp_" + String(sequence).padStart(10, "0"),
    base_state_version: context.base_state_version,
    context_digest: context.context_digest,
    attempt: 1,
    output,
    client_meta: {
      provider: "mock",
      model: "mock-rules",
      latency_ms: 0,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
    ...extra,
  } as ActionProposal;
}

export function character(state: EngineState, id: string): CharacterState {
  const found = state.world.characters.find((entry) => entry.character_id === id);
  if (found === undefined) throw new Error("Missing test character " + id);
  return found;
}
