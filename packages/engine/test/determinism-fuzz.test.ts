import { validateContract } from "@cog/contracts";
import { describe, expect, it } from "vitest";

import {
  SeededRng,
  advance,
  apply,
  canActorDecideNow,
  issueDecision,
  stateHash,
  withStateHash,
  type ActionProposal,
  type CurrentAction,
  type DecisionContext,
  type EngineState,
  type ModelOutput,
  type WorldState,
} from "../src/index.js";
import {
  giveItem,
  kitchenState,
  outputFor,
} from "./helpers.js";

declare const console: { log: (...values: unknown[]) => void };
declare function structuredClone<T>(value: T): T;

function deterministicRun(): string[] {
  let state = kitchenState();
  const hashes: string[] = [];
  for (let index = 0; index < 8; index += 1) {
    const issued = issueDecision(state, {
      actorId: "chr_xiaoqing",
      decisionId: "dec_deterministic" + index,
      turnId: index + 1,
      leaseExpiresAt: "2030-01-01T00:00:00Z",
      trigger: {
        actor_id: "chr_xiaoqing",
        reason: "perceived_event",
        source_event_id: "evt_900002",
        not_before_tick: state.world.sim_tick,
      },
    });
    const input: ActionProposal = {
      schema_version: "cog.v1",
      run_id: issued.context.run_id,
      decision_id: issued.context.decision_id,
      proposal_id: "prp_deterministic" + index,
      base_state_version: issued.context.base_state_version,
      context_digest: issued.context.context_digest,
      attempt: 1,
      output: outputFor("wait", { wait_minutes: 1 }),
      client_meta: {
        provider: "mock",
        model: "mock-deterministic",
        latency_ms: 0,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    };
    const committed = apply(issued.newState, input, new SeededRng("apply-" + index));
    if (!committed.ok) throw new Error("Deterministic test proposal was rejected.");
    state = committed.newState;
    hashes.push(state.world.state_hash);
    const progressed = advance(state, 1, new SeededRng("advance-" + index));
    state = progressed.newState;
    hashes.push(state.world.state_hash);
  }
  return hashes;
}

describe("determinism", () => {
  it("produces an identical state_hash sequence from the same seed and proposals", () => {
    expect(deterministicRun()).toEqual(deterministicRun());
  });
});

class FuzzGenerator {
  private rng = new SeededRng("acceptance-3-fuzz-1000");

  integer(minimum: number, maximum: number): number {
    const draw = this.rng.integer(minimum, maximum);
    this.rng = draw.rng;
    return draw.value;
  }

  pick<T>(values: readonly T[]): T {
    if (values.length === 0) throw new Error("Cannot pick from an empty fuzz pool.");
    return values[this.integer(0, values.length - 1)] as T;
  }

  chance(percent: number): boolean {
    return this.integer(1, 100) <= percent;
  }

  weighted<T>(preferred: readonly T[], alternatives: readonly T[], preferredWeight = 8): T {
    return this.pick([
      ...Array.from({ length: preferredWeight }, () => preferred).flat(),
      ...alternatives,
    ]);
  }

  text(minimum: number, maximum: number): string {
    const alphabet = ["你", "好", "雨", "宿", "り", "A", "z", "。", "…", "🙂", " "];
    const length = this.integer(minimum, maximum);
    return Array.from({ length }, () => this.pick(alphabet)).join("");
  }
}

interface GeneratedOutput {
  readonly output: ModelOutput | Record<string, unknown>;
  readonly coherent: boolean;
  readonly selectedActionType: string;
}

function realIds(state: EngineState): string[] {
  return [
    ...state.world.characters.map((entry) => entry.character_id),
    ...state.worldConfig.scene.locations.map((entry) => entry.location_id),
    ...state.worldConfig.scene.objects.map((entry) => entry.object_id),
    ...state.worldConfig.items.map((entry) => entry.item_id),
  ];
}

function generatedTextPool(generator: FuzzGenerator): string[] {
  return [
    "",
    generator.text(1, 24),
    generator.text(1, 120),
    generator.text(300, 340),
    "（" + generator.text(1, 12) + "）",
    "*" + generator.text(1, 12) + "*",
    "控制\u0000字元",
    "零寬\u200b字元",
  ];
}

function generateOutput(
  state: EngineState,
  context: DecisionContext,
  generator: FuzzGenerator,
): GeneratedOutput {
  const legalTypes = context.legal_actions.map((action) => action.action_type);
  const coherent = generator.chance(58);
  const selectedActionType = coherent
    ? generator.pick(legalTypes)
    : generator.pick([
        ...legalTypes,
        "move_to", "talk_to", "interact_with", "use_item", "wait",
        "teleport", "observe", "", "移動",
      ]);
  const legalAction = context.legal_actions.find((action) => action.action_type === selectedActionType);
  const legalOptions = legalAction?.options ?? [];
  const giveOptions = selectedActionType === "use_item"
    ? legalOptions.filter((option) =>
        (option.item_modes as readonly string[] | undefined)?.includes("give"))
    : [];
  const selectedOption = legalOptions.length > 0
    ? giveOptions.length > 0 && generator.chance(75)
      ? generator.pick(giveOptions)
      : generator.pick(legalOptions)
    : undefined;
  const offeredTargets = legalOptions.map((option) => option.target_id);
  const allRealIds = realIds(state);
  const realNotOffered = allRealIds.filter((id) => !offeredTargets.includes(id));
  const targetId = coherent && selectedOption !== undefined
    ? selectedOption.target_id
    : generator.weighted(
        offeredTargets.length > 0 ? offeredTargets : ["none"],
        [...realNotOffered, "none", "room", "", "chr_nonexistent", "obj_nonexistent"],
        3,
      );

  const allAffordances = state.worldConfig.scene.objects.flatMap((object) =>
    object.affordances.map((affordance) => affordance.affordance_id));
  const offeredAffordances = selectedOption?.affordance_ids ?? [];
  const affordanceId = coherent
    ? selectedActionType === "interact_with"
      ? generator.pick(offeredAffordances)
      : "none"
    : generator.weighted(
        offeredAffordances.length > 0 ? offeredAffordances : ["none"],
        ["none", "", ...allAffordances, "aff_nonexistent"],
        3,
      );

  const allItems = state.worldConfig.items.map((item) => item.item_id);
  const offeredItems = selectedOption?.item_ids ?? [];
  const itemId = coherent
    ? selectedActionType === "use_item"
      ? generator.pick(offeredItems)
      : "none"
    : generator.weighted(
        offeredItems.length > 0 ? offeredItems : ["none"],
        ["none", "", ...allItems, "itm_nonexistent"],
        3,
      );

  const offeredModes = selectedOption?.item_modes ?? [];
  const itemMode = coherent
    ? selectedActionType === "use_item"
      ? generator.pick(offeredModes)
      : "none"
    : generator.weighted(
        offeredModes.length > 0 ? offeredModes : ["none"],
        ["none", "consume", "give", "place", "throw", ""],
        3,
      );

  const textPool = generatedTextPool(generator);
  const utterance = coherent
    ? selectedActionType === "talk_to" ? generator.text(1, 80) : ""
    : generator.weighted(
        selectedActionType === "talk_to" ? [generator.text(1, 80)] : [""],
        textPool,
        4,
      );
  const tones = [
    "none", "neutral", "warm", "playful", "apologetic", "annoyed", "angry",
    "sad", "nervous", "teasing", "formal", "whispering", "", "溫柔",
  ];
  const tone = coherent
    ? selectedActionType === "talk_to"
      ? generator.pick(tones.slice(1, 11))
      : "none"
    : generator.pick(tones);

  const knownFacts = context.known_facts.map((fact) => fact.fact_id);
  const otherFacts = state.world.knowledge
    .filter((fact) => fact.character_id !== context.actor_id)
    .map((fact) => fact.fact_id);
  const shareFactId = coherent
    ? selectedActionType === "talk_to"
      ? generator.pick(["none", ...knownFacts])
      : "none"
    : generator.weighted(
        ["none", ...knownFacts],
        [...otherFacts, "fact_nonexistent", "sec_nonexistent", ""],
        3,
      );

  const waitMinutes = coherent
    ? selectedActionType === "wait" ? generator.integer(1, 60) : 0
    : generator.weighted(
        selectedActionType === "wait" ? [generator.integer(1, 60)] : [0],
        [generator.integer(-5, 100), -5, 0, 61, 100],
        3,
      );

  const relationshipTargets = state.world.relationships
    .filter((relationship) => relationship.from_id === context.actor_id)
    .map((relationship) => relationship.to_id);
  const appraisalTarget = coherent && generator.chance(65)
    ? "none"
    : generator.weighted(["none", ...relationshipTargets], ["chr_nonexistent", "", ...allRealIds], 3);
  const appraisalFeeling = coherent
    ? appraisalTarget === "none"
      ? "none"
      : generator.pick(["warmer", "cooler", "more_trust", "less_trust"])
    : generator.pick(["none", "warmer", "cooler", "more_trust", "less_trust", "confused", ""]);

  return {
    output: {
      action_type: selectedActionType,
      target_id: targetId,
      affordance_id: affordanceId,
      item_id: itemId,
      item_mode: itemMode,
      utterance,
      tone,
      share_fact_id: shareFactId,
      wait_minutes: waitMinutes,
      intent: coherent ? generator.text(0, 80) : generator.pick(textPool),
      appraisal: { target_id: appraisalTarget, feeling: appraisalFeeling },
      desired_but_unavailable: coherent ? generator.text(0, 40) : generator.pick(textPool),
    },
    coherent,
    selectedActionType,
  };
}

type DeliberateScenario =
  | "none"
  | "actor_busy"
  | "actor_asleep"
  | "no_path"
  | "talk_target_moved"
  | "talk_target_asleep"
  | "fact_unknown"
  | "stage_direction"
  | "object_at_capacity"
  | "affordance_removed"
  | "affordance_requires_item"
  | "item_not_held"
  | "give_out_of_range"
  | "item_mode_invalid"
  | "wait_out_of_range";

function scenarioFor(
  state: EngineState,
  context: DecisionContext,
  output: ModelOutput,
  generator: FuzzGenerator,
): DeliberateScenario {
  const scenarios: DeliberateScenario[] = ["none", "actor_busy", "actor_asleep"];
  if (output.action_type === "move_to") scenarios.push("no_path");
  if (output.action_type === "talk_to") {
    scenarios.push("fact_unknown", "stage_direction");
    if (output.target_id !== "room") scenarios.push("talk_target_moved", "talk_target_asleep");
  }
  if (output.action_type === "interact_with") {
    const object = state.worldConfig.scene.objects.find((entry) => entry.object_id === output.target_id);
    const affordance = object?.affordances.find((entry) => entry.affordance_id === output.affordance_id);
    if ((affordance?.capacity ?? Number.POSITIVE_INFINITY) <= state.world.characters.length) {
      scenarios.push("object_at_capacity");
    }
    scenarios.push("affordance_removed", "affordance_requires_item");
  }
  if (output.action_type === "use_item") {
    scenarios.push("item_not_held", "item_not_held", "item_not_held");
    const action = context.legal_actions.find((entry) => entry.action_type === "use_item");
    if (action?.options.some((option) =>
      (option.item_modes as readonly string[] | undefined)?.includes("give")) === true) {
      scenarios.push("give_out_of_range");
    }
    const actor = state.world.characters.find((entry) => entry.character_id === context.actor_id);
    if (actor?.inventory.some((itemId) =>
      state.runtime.items[itemId]?.definition.consumable === false) === true) {
      scenarios.push("item_mode_invalid", "item_mode_invalid", "item_mode_invalid");
    }
  }
  if (output.action_type === "wait") scenarios.push("wait_out_of_range");
  return generator.pick(scenarios);
}

function applyScenario(
  state: EngineState,
  context: DecisionContext,
  originalOutput: ModelOutput,
  scenario: DeliberateScenario,
  generator: FuzzGenerator,
): { readonly state: EngineState; readonly output: ModelOutput } {
  let output = originalOutput;
  let changed = state;
  const actor = state.world.characters.find((entry) => entry.character_id === context.actor_id);
  if (actor === undefined || scenario === "none") return { state, output };

  if (scenario === "actor_busy") {
    const currentAction: CurrentAction = actor.current_action === null
      ? {
          action_type: "wait", target_id: "none", started_tick: state.world.sim_tick,
          end_tick: state.world.sim_tick + 30, interruptible: false,
          started_event_id: "evt_999999",
        }
      : { ...actor.current_action, interruptible: false };
    changed = {
      ...state,
      world: {
        ...state.world,
        characters: state.world.characters.map((entry) =>
          entry.character_id === actor.character_id
            ? { ...entry, current_action: currentAction }
            : entry) as WorldState["characters"],
      },
    };
  } else if (scenario === "actor_asleep") {
    changed = {
      ...state,
      world: {
        ...state.world,
        characters: state.world.characters.map((entry) =>
          entry.character_id === actor.character_id
            ? { ...entry, status: "asleep" as const }
            : entry) as WorldState["characters"],
      },
    };
  } else if (scenario === "no_path") {
    const moveAction = context.legal_actions.find((entry) => entry.action_type === "move_to");
    const distant = moveAction?.options.filter((option) =>
      option.target_id.startsWith("loc_") && option.target_id !== actor.location_id) ?? [];
    if (distant.length > 0) output = { ...output, target_id: generator.pick(distant).target_id };
    const neighbours = [
      { x: actor.position.x - 1, y: actor.position.y },
      { x: actor.position.x + 1, y: actor.position.y },
      { x: actor.position.x, y: actor.position.y - 1 },
      { x: actor.position.x, y: actor.position.y + 1 },
    ].filter((position) => position.x >= 0 && position.y >= 0);
    changed = {
      ...state,
      worldConfig: {
        ...state.worldConfig,
        scene: {
          ...state.worldConfig.scene,
          grid: { ...state.worldConfig.scene.grid, blocked_tiles: neighbours },
        },
      },
    };
  } else if (scenario === "talk_target_moved" || scenario === "talk_target_asleep") {
    const movedLocation = state.worldConfig.scene.locations.find((location) =>
      location.location_id !== actor.location_id);
    changed = {
      ...state,
      world: {
        ...state.world,
        characters: state.world.characters.map((entry) =>
          entry.character_id === output.target_id
            ? scenario === "talk_target_moved"
              ? movedLocation === undefined
                ? entry
                : {
                    ...entry,
                    location_id: movedLocation.location_id,
                    position: { x: movedLocation.bounds.x, y: movedLocation.bounds.y },
                  }
              : { ...entry, status: "asleep" as const }
            : entry) as WorldState["characters"],
      },
    };
  } else if (scenario === "fact_unknown") {
    output = { ...output, share_fact_id: generator.pick(["fact_nonexistent", "sec_nonexistent"]) };
  } else if (scenario === "stage_direction") {
    output = { ...output, utterance: generator.pick([
      "（" + generator.text(1, 12) + "）",
      "*" + generator.text(1, 12) + "*",
    ]) };
  } else if (scenario === "object_at_capacity") {
    const definition = state.worldConfig.scene.objects.find((entry) => entry.object_id === output.target_id);
    const affordance = definition?.affordances.find((entry) => entry.affordance_id === output.affordance_id);
    const occupants = state.world.characters
      .slice(0, affordance?.capacity ?? 1)
      .map((entry) => entry.character_id);
    changed = {
      ...state,
      world: {
        ...state.world,
        objects: state.world.objects.map((entry) =>
          entry.object_id === output.target_id
            ? { ...entry, occupied_by: occupants as typeof entry.occupied_by }
            : entry),
      },
    };
  } else if (scenario === "affordance_removed" || scenario === "affordance_requires_item") {
    changed = {
      ...state,
      worldConfig: {
        ...state.worldConfig,
        scene: {
          ...state.worldConfig.scene,
          objects: state.worldConfig.scene.objects.map((object) =>
            object.object_id === output.target_id
              ? {
                  ...object,
                  affordances: (scenario === "affordance_removed"
                    ? object.affordances.filter((entry) => entry.affordance_id !== output.affordance_id)
                    : object.affordances.map((entry) =>
                        entry.affordance_id === output.affordance_id
                          ? { ...entry, requires_item_tag: "fuzz_required_item" }
                          : entry)) as typeof object.affordances,
                }
              : object),
        },
      },
    };
  } else if (scenario === "item_not_held") {
    changed = {
      ...state,
      world: {
        ...state.world,
        characters: state.world.characters.map((entry) =>
          entry.character_id === actor.character_id
            ? { ...entry, inventory: entry.inventory.filter((itemId) => itemId !== output.item_id) as typeof entry.inventory }
            : entry) as WorldState["characters"],
        items: state.world.items.map((entry) =>
          entry.item_id === output.item_id
            ? { ...entry, holder: { kind: "location" as const, id: actor.location_id } }
            : entry),
      },
    };
  } else if (scenario === "give_out_of_range") {
    const action = context.legal_actions.find((entry) => entry.action_type === "use_item");
    const option = generator.pick(action?.options.filter((entry) =>
      (entry.item_modes as readonly string[] | undefined)?.includes("give")) ?? []);
    output = {
      ...output,
      target_id: option.target_id,
      item_id: generator.pick(option.item_ids ?? []),
      item_mode: "give",
    };
    changed = {
      ...state,
      world: {
        ...state.world,
        characters: state.world.characters.map((entry) =>
          entry.character_id === option.target_id
            ? { ...entry, location_id: "loc_room_wenwen", position: { x: 12, y: 3 } }
            : entry) as WorldState["characters"],
      },
    };
  } else if (scenario === "item_mode_invalid") {
    const nonConsumable = actor.inventory.filter((itemId) =>
      state.runtime.items[itemId]?.definition.consumable === false);
    output = {
      ...output,
      target_id: "none",
      item_id: generator.pick(nonConsumable),
      item_mode: "consume",
    };
  } else if (scenario === "wait_out_of_range") {
    output = { ...output, wait_minutes: generator.pick([-5, 0, 61, generator.integer(62, 100)]) };
  }
  return { state: withStateHash(changed), output };
}

type EnvelopeMutation =
  | "none"
  | "unknown_top"
  | "unknown_output"
  | "wrong_digest"
  | "wrong_decision"
  | "wrong_run"
  | "wrong_schema"
  | "missing_top"
  | "missing_output"
  | "wrong_type";

function mutateEnvelope(
  proposal: Record<string, unknown>,
  mutation: EnvelopeMutation,
  generator: FuzzGenerator,
): Record<string, unknown> {
  const changed = structuredClone(proposal);
  const output = changed["output"] as Record<string, unknown>;
  if (mutation === "unknown_top") {
    changed["unknown_" + generator.integer(0, 999)] = generator.text(1, 8);
  } else if (mutation === "unknown_output") {
    output["unknown_" + generator.integer(0, 999)] = generator.integer(-20, 20);
  } else if (mutation === "wrong_digest") changed["context_digest"] = "sha256:" + "f".repeat(64);
  else if (mutation === "wrong_decision") changed["decision_id"] = "dec_nonexistent";
  else if (mutation === "wrong_run") changed["run_id"] = "run_nonexistent";
  else if (mutation === "wrong_schema") changed["schema_version"] = generator.pick(["cog.v0", "", "future.v9"]);
  else if (mutation === "missing_top") {
    delete changed[generator.pick([
      "run_id", "decision_id", "proposal_id", "context_digest", "attempt", "output", "client_meta",
    ])];
  } else if (mutation === "missing_output") {
    delete output[generator.pick([
      "action_type", "target_id", "affordance_id", "item_id", "item_mode", "utterance",
      "tone", "share_fact_id", "wait_minutes", "intent", "appraisal", "desired_but_unavailable",
    ])];
  } else if (mutation === "wrong_type") {
    const field = generator.pick(["attempt", "base_state_version", "output", "client_meta"]);
    changed[field] = generator.pick([false, "wrong type", [1, 2, 3], { nested: null }]);
  }
  return changed;
}

function issueForFuzz(
  state: EngineState,
  actorId: string,
  turn: number,
): { readonly state: EngineState; readonly context: DecisionContext } {
  const issued = issueDecision(state, {
    actorId,
    decisionId: "dec_fuzz" + String(turn).padStart(10, "0"),
    turnId: turn,
    leaseExpiresAt: "2030-01-01T00:00:00Z",
    trigger: {
      actor_id: actorId,
      reason: "perceived_event",
      source_event_id: "evt_900003",
      not_before_tick: state.world.sim_tick,
    },
  });
  return { state: issued.newState, context: issued.context };
}

describe("acceptance 3 fuzz", () => {
  it("keeps canonical state, version, and input state untouched for every rejected proposal", () => {
    const generator = new FuzzGenerator();
    let state = giveItem(kitchenState(), "chr_xiaoqing", "itm_pudding");
    let turn = 1;
    let issued = issueForFuzz(state, "chr_xiaoqing", turn);
    let accepted = 0;
    let rejected = 0;
    const acceptedActions = new Set<string>();
    const generatedActionTypes = new Set<string>();
    const outputShapes = new Set<string>();
    const histogram = new Map<string, number>();
    let sawBusyActor = false;
    let sawOccupiedObject = false;
    let sawHeldItem = false;
    let sawCharactersInDifferentAreas = false;

    const countCode = (code: string): void => {
      histogram.set(code, (histogram.get(code) ?? 0) + 1);
    };
    const observeWorld = (observed: EngineState): void => {
      sawBusyActor ||= observed.world.characters.some((character) => character.current_action !== null);
      sawOccupiedObject ||= observed.world.objects.some((object) => object.occupied_by.length > 0);
      sawHeldItem ||= observed.world.items.some((item) => item.holder.kind === "character");
      sawCharactersInDifferentAreas ||= new Set(
        observed.world.characters.map((character) => character.location_id),
      ).size > 1;
    };
    observeWorld(state);

    for (let index = 0; index < 1_000; index += 1) {
      const generated = generateOutput(issued.state, issued.context, generator);
      generatedActionTypes.add(generated.selectedActionType);
      let applyState = issued.state;
      let output = generated.output;
      let scenario: DeliberateScenario = "none";
      let envelope: EnvelopeMutation = "none";

      if (index === 0) {
        output = outputFor("use_item");
        scenario = "item_not_held";
        const applied = applyScenario(
          applyState,
          issued.context,
          output,
          scenario,
          generator,
        );
        applyState = applied.state;
        output = applied.output;
      } else if (index === 1) {
        output = outputFor("talk_to");
        scenario = "fact_unknown";
        const applied = applyScenario(
          applyState,
          issued.context,
          output,
          scenario,
          generator,
        );
        applyState = applied.state;
        output = applied.output;
      } else if (generated.coherent && generator.chance(38)) {
        scenario = scenarioFor(applyState, issued.context, output as ModelOutput, generator);
        const applied = applyScenario(
          applyState,
          issued.context,
          output as ModelOutput,
          scenario,
          generator,
        );
        applyState = applied.state;
        output = applied.output;
      } else if (generator.chance(28)) {
        envelope = generator.pick([
          "unknown_top", "unknown_output", "wrong_digest", "wrong_decision", "wrong_run",
          "wrong_schema", "missing_top", "missing_output", "wrong_type",
        ] as const);
      }

      outputShapes.add(JSON.stringify(output));
      const rawProposal: Record<string, unknown> = {
        schema_version: "cog.v1",
        run_id: issued.context.run_id,
        decision_id: issued.context.decision_id,
        proposal_id: "prp_fuzz" + String(index).padStart(10, "0"),
        base_state_version: issued.context.base_state_version,
        context_digest: issued.context.context_digest,
        attempt: index <= 1 ? 1 : generated.coherent ? generator.integer(1, 3) : generator.integer(0, 10),
        output,
        client_meta: {
          provider: "mock",
          model: "mock-fuzz-" + generator.integer(0, 999),
          latency_ms: generator.integer(0, 600_001),
          usage: {
            input_tokens: generator.integer(0, 10_000),
            output_tokens: generator.integer(0, 2_000),
          },
        },
      };
      const input = mutateEnvelope(rawProposal, envelope, generator);
      const beforeSnapshot = structuredClone(applyState);
      const beforeHash = stateHash(applyState.world);
      const beforeVersion = applyState.world.state_version;
      const result = apply(applyState, input, new SeededRng("fuzz-apply-" + index));

      if (scenario !== "none" || envelope !== "none") {
        expect(result.ok, JSON.stringify({ index, scenario, envelope, output })).toBe(false);
      }
      if (result.ok) {
        accepted += 1;
        acceptedActions.add(String(output["action_type"]));
        observeWorld(result.newState);
        const ticks = generator.integer(1, 20);
        state = advance(result.newState, ticks, new SeededRng("fuzz-advance-" + index)).newState;
        observeWorld(state);
        let available = state.world.characters.filter((character) =>
          canActorDecideNow(state, character.character_id));
        while (available.length === 0) {
          state = advance(state, 1, new SeededRng(state.world.rng_state)).newState;
          observeWorld(state);
          available = state.world.characters.filter((character) =>
            canActorDecideNow(state, character.character_id));
        }
        turn += 1;
        issued = issueForFuzz(state, generator.pick(available).character_id, turn);
      } else {
        rejected += 1;
        countCode(result.error.code);
        expect(validateContract("ErrorCode", result.error.code)).toBe(true);
        for (const violation of result.error.violations) {
          countCode(violation.code);
          expect(validateContract("ViolationCode", violation.code)).toBe(true);
        }
        expect(result.newState).toBe(applyState);
        expect(stateHash(result.newState.world)).toBe(beforeHash);
        expect(result.newState.world.state_version).toBe(beforeVersion);
        expect(applyState).toEqual(beforeSnapshot);
        expect(result.newState).toEqual(beforeSnapshot);
      }
    }

    const codes = new Set(histogram.keys());
    console.log(
      "acceptance 3 fuzz code histogram",
      Object.fromEntries([...histogram.entries()].sort(([left], [right]) => left.localeCompare(right))),
    );
    expect([...generatedActionTypes]).toEqual(expect.arrayContaining([
      "move_to", "talk_to", "interact_with", "use_item", "wait", "teleport",
    ]));
    expect(outputShapes.size).toBeGreaterThan(800);
    expect(rejected).toBeGreaterThan(0);
    expect(accepted).toBeGreaterThan(0);
    expect(acceptedActions.size).toBeGreaterThanOrEqual(3);
    expect(sawBusyActor).toBe(true);
    expect(sawOccupiedObject).toBe(true);
    expect(sawHeldItem).toBe(true);
    expect(sawCharactersInDifferentAreas).toBe(true);
    expect(codes.size).toBeGreaterThanOrEqual(12);
    expect(codes.has("NO_PATH") || codes.has("TARGET_NOT_IN_RANGE")).toBe(true);
    expect(codes.has("ITEM_NOT_HELD")).toBe(true);
    expect(codes.has("FACT_NOT_KNOWN") || codes.has("OPTION_NOT_OFFERED")).toBe(true);
    expect(codes.has("UNKNOWN_FIELD")).toBe(true);
    expect(codes.has("CONTENT_REJECTED") || codes.has("STAGE_DIRECTION")).toBe(true);
  }, 20_000);
});
