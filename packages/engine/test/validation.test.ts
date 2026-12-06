import { describe, expect, it } from "vitest";

import {
  SeededRng,
  apply,
  withStateHash,
  type ActionProposal,
  type CharacterState,
  type CurrentAction,
  type EngineState,
  type ModelOutput,
  type WorldState,
} from "../src/index.js";
import {
  character,
  giveItem,
  issue,
  kitchenState,
  outputFor,
  proposal,
} from "./helpers.js";

const rng = new SeededRng("validation");

function rejected(state: EngineState, input: unknown): ReturnType<typeof apply> & { ok: false } {
  const result = apply(state, input, rng);
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("Expected rejection.");
  expect(result.newState).toBe(state);
  return result;
}

describe("5.11 failure cases", () => {
  it("returns NO_PATH when move_to cannot reach its target", () => {
    const base = kitchenState();
    const decision = issue(base);
    const blocked = [{ x: 6, y: 9 }, { x: 8, y: 9 }, { x: 7, y: 8 }, { x: 7, y: 10 }];
    const configured = {
      ...decision.state,
      worldConfig: {
        ...decision.state.worldConfig,
        scene: {
          ...decision.state.worldConfig.scene,
          grid: { ...decision.state.worldConfig.scene.grid, blocked_tiles: blocked },
        },
      },
    };
    const result = rejected(configured, proposal(decision.context, outputFor("move_to")));
    expect(result.error.code).toBe("NO_PATH");
  });

  it("returns TARGET_NOT_IN_RANGE when a talk target leaves the area", () => {
    const decision = issue(kitchenState());
    const moved = {
      ...decision.state,
      world: {
        ...decision.state.world,
        characters: decision.state.world.characters.map((entry) =>
          entry.character_id === "chr_azhe"
            ? { ...entry, location_id: "loc_living", position: { x: 13, y: 8 } }
            : entry) as WorldState["characters"],
      },
    };
    const result = rejected(moved, proposal(decision.context, outputFor("talk_to")));
    expect(result.error.violations[0]?.code).toBe("TARGET_NOT_IN_RANGE");
  });

  it("accepts talk_to when the target moved but remains awake and in range", () => {
    const decision = issue(kitchenState());
    const moved = {
      ...decision.state,
      world: {
        ...decision.state.world,
        characters: decision.state.world.characters.map((entry) =>
          entry.character_id === "chr_azhe"
            ? { ...entry, position: { x: 10, y: 9 } }
            : entry) as WorldState["characters"],
      },
    };

    const result = apply(moved, proposal(decision.context, outputFor("talk_to")), rng);
    expect(result.ok).toBe(true);
  });

  it("accepts room talk when a bystander moved within the same location", () => {
    const decision = issue(kitchenState());
    const moved = {
      ...decision.state,
      world: {
        ...decision.state.world,
        characters: decision.state.world.characters.map((entry) =>
          entry.character_id === "chr_wenwen"
            ? { ...entry, position: { x: 6, y: 8 } }
            : entry) as WorldState["characters"],
      },
    };

    const result = apply(
      moved,
      proposal(decision.context, outputFor("talk_to", { target_id: "room" })),
      rng,
    );
    expect(result.ok).toBe(true);
  });

  it("rejects talking to an asleep target", () => {
    const base = kitchenState();
    const decision = issue(base);
    const asleep = {
      ...decision.state,
      world: {
        ...decision.state.world,
        characters: decision.state.world.characters.map((entry) =>
          entry.character_id === "chr_azhe"
            ? { ...entry, status: "asleep" as const }
            : entry) as WorldState["characters"],
      },
    };
    const result = rejected(asleep, proposal(decision.context, outputFor("talk_to")));
    expect(result.error.violations[0]?.code).toBe("TARGET_ASLEEP");
  });

  it("returns TARGET_BUSY when an affordance is at capacity", () => {
    const base = kitchenState();
    const decision = issue(base);
    const occupied = {
      ...decision.state,
      world: {
        ...decision.state.world,
        objects: decision.state.world.objects.map((object) =>
          object.object_id === "obj_stove"
            ? { ...object, occupied_by: ["chr_azhe"] as typeof object.occupied_by }
            : object),
      },
    };
    const result = rejected(occupied, proposal(decision.context, outputFor("interact_with")));
    expect(result.error.code).toBe("TARGET_BUSY");
    expect(result.error.violations[0]?.code).toBe("OBJECT_AT_CAPACITY");
  });

  it("returns STALE_CONTEXT when an object version changed", () => {
    const decision = issue(kitchenState());
    const changed = {
      ...decision.state,
      world: {
        ...decision.state.world,
        objects: decision.state.world.objects.map((object) =>
          object.object_id === "obj_stove"
            ? { ...object, entity_version: object.entity_version + 1 }
            : object),
      },
    };
    const result = rejected(changed, proposal(decision.context, outputFor("interact_with")));
    expect(result.error.code).toBe("STALE_CONTEXT");
  });

  it("returns AFFORDANCE_REQUIRES_ITEM when the required tag is absent", () => {
    const base = kitchenState();
    const decision = issue(base);
    const configured = {
      ...decision.state,
      worldConfig: {
        ...decision.state.worldConfig,
        scene: {
          ...decision.state.worldConfig.scene,
          objects: decision.state.worldConfig.scene.objects.map((object) =>
            object.object_id === "obj_stove"
              ? {
                  ...object,
                  affordances: object.affordances.map((affordance) => ({
                    ...affordance,
                    requires_item_tag: "cooking_tool",
                  })) as typeof object.affordances,
                }
              : object),
        },
      },
    };
    const result = rejected(configured, proposal(decision.context, outputFor("interact_with")));
    expect(result.error.violations[0]?.code).toBe("AFFORDANCE_REQUIRES_ITEM");
  });

  it("returns ITEM_NOT_HELD when a formerly offered item is no longer held", () => {
    const held = giveItem(kitchenState(), "chr_xiaoqing", "itm_pudding");
    const decision = issue(held);
    const removed = {
      ...decision.state,
      world: {
        ...decision.state.world,
        characters: decision.state.world.characters.map((entry) =>
          entry.character_id === "chr_xiaoqing"
            ? { ...entry, inventory: [] as [] }
            : entry) as WorldState["characters"],
      },
    };
    const result = rejected(removed, proposal(decision.context, outputFor("use_item")));
    expect(result.error.violations[0]?.code).toBe("ITEM_NOT_HELD");
  });

  it("returns TARGET_NOT_IN_RANGE for a distant give recipient", () => {
    const held = giveItem(kitchenState(), "chr_xiaoqing", "itm_pudding");
    const decision = issue(held);
    const moved = {
      ...decision.state,
      world: {
        ...decision.state.world,
        characters: decision.state.world.characters.map((entry) =>
          entry.character_id === "chr_azhe"
            ? { ...entry, position: { x: 10, y: 11 } }
            : entry) as WorldState["characters"],
      },
    };
    const output = outputFor("use_item", { target_id: "chr_azhe", item_mode: "give" });
    const result = rejected(moved, proposal(decision.context, output));
    expect(result.error.violations[0]?.code).toBe("TARGET_NOT_IN_RANGE");
  });

  it("returns ITEM_MODE_INVALID when a non-consumable item is consumed", () => {
    const held = giveItem(kitchenState(), "chr_xiaoqing", "itm_umbrella");
    const offered = {
      ...held,
      runtime: {
        ...held.runtime,
        items: {
          ...held.runtime.items,
          itm_umbrella: {
            ...held.runtime.items["itm_umbrella"]!,
            definition: {
              ...held.runtime.items["itm_umbrella"]!.definition,
              consumable: true,
            },
          },
        },
      },
    };
    const decision = issue(offered);
    const nonConsumable = {
      ...decision.state,
      runtime: {
        ...decision.state.runtime,
        items: {
          ...decision.state.runtime.items,
          itm_umbrella: {
            ...decision.state.runtime.items["itm_umbrella"]!,
            definition: {
              ...decision.state.runtime.items["itm_umbrella"]!.definition,
              consumable: false,
            },
          },
        },
      },
    };
    const output = outputFor("use_item", { item_id: "itm_umbrella", item_mode: "consume" });
    const result = rejected(nonConsumable, proposal(decision.context, output));
    expect(result.error.violations[0]?.code).toBe("ITEM_MODE_INVALID");
  });

  it("returns WAIT_OUT_OF_RANGE outside 1 through 60", () => {
    const decision = issue(kitchenState());
    const result = rejected(decision.state, proposal(decision.context, outputFor("wait", { wait_minutes: 61 })));
    expect(result.error.violations[0]?.code).toBe("WAIT_OUT_OF_RANGE");
  });
});

describe("common checks", () => {
  it("rejects an asleep actor", () => {
    const decision = issue(kitchenState());
    const asleep = {
      ...decision.state,
      world: {
        ...decision.state.world,
        characters: decision.state.world.characters.map((entry) =>
          entry.character_id === "chr_xiaoqing"
            ? { ...entry, status: "asleep" as const }
            : entry) as WorldState["characters"],
      },
    };
    expect(rejected(asleep, proposal(decision.context, outputFor("wait"))).error.violations[0]?.code)
      .toBe("ACTOR_ASLEEP");
  });

  it("rejects an actor in an uninterruptible action", () => {
    const decision = issue(kitchenState());
    const current: CurrentAction = {
      action_type: "wait", target_id: "none", started_tick: 1080, end_tick: 1110,
      interruptible: false, started_event_id: "evt_sleeping",
    };
    const busy = {
      ...decision.state,
      world: {
        ...decision.state.world,
        characters: decision.state.world.characters.map((entry) =>
          entry.character_id === "chr_xiaoqing"
            ? { ...entry, current_action: current }
            : entry) as WorldState["characters"],
      },
    };
    expect(rejected(busy, proposal(decision.context, outputFor("wait"))).error.violations[0]?.code)
      .toBe("ACTOR_BUSY");
  });

  it("rejects IDs and targets not present in legal_actions", () => {
    const decision = issue(kitchenState());
    const badTarget = outputFor("talk_to", { target_id: "chr_unknown" });
    expect(rejected(decision.state, proposal(decision.context, badTarget)).error.violations[0]?.code)
      .toBe("OPTION_NOT_OFFERED");
  });

  it("rejects an affordance not offered for the target", () => {
    const decision = issue(kitchenState());
    const output = outputFor("interact_with", { affordance_id: "aff_watch_tv" });
    expect(rejected(decision.state, proposal(decision.context, output)).error.violations[0]?.code)
      .toBe("OPTION_NOT_OFFERED");
  });

  it("returns UNKNOWN_FIELD for additional properties", () => {
    const decision = issue(kitchenState());
    const input = proposal(decision.context, outputFor("wait")) as ActionProposal & { unexpected: boolean };
    input.unexpected = true;
    expect(rejected(decision.state, input).error.code).toBe("UNKNOWN_FIELD");
  });

  it("returns SCHEMA_INVALID for malformed input", () => {
    expect(rejected(kitchenState(), {}).error.code).toBe("SCHEMA_INVALID");
  });
});

describe("field-combination checks", () => {
  const cases: ReadonlyArray<readonly [string, (output: ModelOutput) => ModelOutput, string]> = [
    ["utterance on non-talk", (output) => ({ ...output, utterance: "不該出現" }), "UTTERANCE_NOT_ALLOWED"],
    ["tone on non-talk", (output) => ({ ...output, tone: "warm" }), "FIELD_COMBINATION"],
    ["shared fact on non-talk", (output) => ({ ...output, share_fact_id: "fact_xq_illustrator" }), "FIELD_COMBINATION"],
    ["affordance on non-interact", (output) => ({ ...output, affordance_id: "aff_cook" }), "FIELD_COMBINATION"],
    ["item id on non-use", (output) => ({ ...output, item_id: "itm_pudding" }), "FIELD_COMBINATION"],
    ["item mode on non-use", (output) => ({ ...output, item_mode: "consume" }), "FIELD_COMBINATION"],
    ["wait value on non-wait", (output) => ({ ...output, wait_minutes: 2 }), "FIELD_COMBINATION"],
    ["half-filled appraisal", (output) => ({ ...output, appraisal: { target_id: "chr_azhe", feeling: "none" } }), "FIELD_COMBINATION"],
  ];

  it.each(cases)("rejects %s", (_label, mutate, expected) => {
    const decision = issue(kitchenState());
    const result = rejected(decision.state, proposal(decision.context, mutate(outputFor("move_to"))));
    expect(result.error.violations[0]?.code).toBe(expected);
  });

  it("requires an utterance for talk_to", () => {
    const decision = issue(kitchenState());
    const result = rejected(decision.state, proposal(decision.context, outputFor("talk_to", { utterance: "" })));
    expect(result.error.violations[0]?.code).toBe("UTTERANCE_REQUIRED");
  });

  it("requires item id and mode for use_item", () => {
    const held = giveItem(kitchenState(), "chr_xiaoqing", "itm_pudding");
    const decision = issue(held);
    const output = outputFor("use_item", { item_id: "none", item_mode: "none" });
    expect(rejected(decision.state, proposal(decision.context, output)).error.violations[0]?.code)
      .toBe("FIELD_COMBINATION");
  });

  it("requires consume to target none", () => {
    const held = giveItem(kitchenState(), "chr_xiaoqing", "itm_pudding");
    const decision = issue(held);
    const output = outputFor("use_item", { target_id: "chr_azhe", item_mode: "consume" });
    expect(rejected(decision.state, proposal(decision.context, output)).error.violations[0]?.code)
      .toBe("FIELD_COMBINATION");
  });

  it("requires give and place to have a target", () => {
    const held = giveItem(kitchenState(), "chr_xiaoqing", "itm_pudding");
    const decision = issue(held);
    const output = outputFor("use_item", { target_id: "none", item_mode: "give" });
    expect(rejected(decision.state, proposal(decision.context, output)).error.violations[0]?.code)
      .toBe("FIELD_COMBINATION");
  });
});

describe("content checks", () => {
  it("rejects utterances longer than 280 characters", () => {
    const decision = issue(kitchenState());
    const result = rejected(decision.state, proposal(decision.context, outputFor("talk_to", { utterance: "字".repeat(281) })));
    expect(result.error.code).toBe("CONTENT_REJECTED");
  });

  it.each(["（低頭）我不知道。", "*嘆氣*我不知道。"])("rejects stage direction %s", (utterance) => {
    const decision = issue(kitchenState());
    const result = rejected(decision.state, proposal(decision.context, outputFor("talk_to", { utterance })));
    expect(result.error.code).toBe("CONTENT_REJECTED");
    expect(result.error.violations[0]?.code).toBe("STAGE_DIRECTION");
  });

  it("rejects control characters", () => {
    const decision = issue(kitchenState());
    const result = rejected(decision.state, proposal(decision.context, outputFor("talk_to", { utterance: "你\u0000好" })));
    expect(result.error.code).toBe("CONTENT_REJECTED");
  });

  it("rejects zero-width characters", () => {
    const decision = issue(kitchenState());
    const result = rejected(decision.state, proposal(decision.context, outputFor("talk_to", { utterance: "你\u200b好" })));
    expect(result.error.code).toBe("CONTENT_REJECTED");
  });
});
