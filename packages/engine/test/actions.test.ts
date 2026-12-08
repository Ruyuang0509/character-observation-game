import { describe, expect, it } from "vitest";
import { actionProposalValidator, validateContract, validatorFor } from "@cog/contracts";

import {
  SeededRng,
  advance,
  apply,
  createBuiltInSample,
  withStateHash,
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

describe("built-in sample loader", () => {
  it("loads the contract sample world, three profiles, ownership, objects, and items", () => {
    const state = createBuiltInSample();
    expect(state.worldConfig.scene.grid).toMatchObject({ width: 20, height: 12 });
    expect(state.worldConfig.scene.locations).toHaveLength(8);
    expect(state.worldConfig.scene.objects).toHaveLength(14);
    expect(state.worldConfig.items).toHaveLength(2);
    expect(state.profiles.map((profile) => profile.name)).toEqual(["小晴", "阿哲", "文文"]);
    expect(state.runtime.items["itm_pudding"]?.ownerId).toBe("chr_wenwen");
    expect(state.world.items.find((item) => item.item_id === "itm_umbrella")?.holder)
      .toEqual({ kind: "character", id: "chr_azhe" });
    expect(validateContract("WorldState", state.world), JSON.stringify(validatorFor("WorldState").errors, null, 2))
      .toBe(true);
  });
});

describe("five successful actions", () => {
  it("builds contract-valid test proposals", () => {
    const decision = issue(kitchenState());
    const input = proposal(decision.context, outputFor("wait"));
    expect(actionProposalValidator(input), JSON.stringify(actionProposalValidator.errors, null, 2)).toBe(true);
  });

  it("move_to stores a path, uses path duration, and reaches the destination", () => {
    const decision = issue(kitchenState());
    const result = apply(
      decision.state,
      proposal(decision.context, outputFor("move_to", { target_id: "loc_living" })),
      new SeededRng("move"),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const started = result.events.find((event) => event.type === "action_started");
    expect(result.events.every((event) => validateContract("CommittedEvent", event)),
      JSON.stringify(validatorFor("CommittedEvent").errors, null, 2)).toBe(true);
    const path = started?.payload["path"] as unknown[];
    expect(path.length).toBeGreaterThan(1);
    const expectedDuration = Math.max(
      1,
      Math.ceil((path.length - 1) * result.newState.worldConfig.time.ticks_per_tile),
    );
    expect(started?.payload["end_tick"]).toBe(result.newState.world.sim_tick + expectedDuration);
    const completed = advance(result.newState, expectedDuration, new SeededRng("move-advance"));
    expect(character(completed.newState, "chr_xiaoqing").location_id).toBe("loc_living");
    expect(completed.events.some((event) => event.type === "action_completed")).toBe(true);
  });

  it("re-routes an in-flight move when another character blocks the committed path", () => {
    const decision = issue(kitchenState());
    const committed = apply(
      decision.state,
      proposal(decision.context, outputFor("move_to", { target_id: "loc_living" })),
      new SeededRng("moving-reroute"),
    );
    expect(committed.ok).toBe(true);
    if (!committed.ok) return;
    const path = character(committed.newState, "chr_xiaoqing").current_action?.path ?? [];
    const blockedTile = path[1];
    expect(blockedTile).toBeDefined();
    if (blockedTile === undefined) return;
    const blocked = withStateHash({
      ...committed.newState,
      world: {
        ...committed.newState.world,
        characters: committed.newState.world.characters.map((entry) =>
          entry.character_id === "chr_azhe"
            ? { ...entry, position: blockedTile, location_id: "loc_kitchen" }
            : entry) as WorldState["characters"],
      },
    });
    const progressed = advance(blocked, 1, new SeededRng("moving-reroute-advance"));
    const reroute = progressed.events.find((event) =>
      event.type === "environment_event" && event.payload["kind"] === "path_rerouted");
    expect(reroute, JSON.stringify({ path, blockedTile, events: progressed.events }, null, 2)).toBeDefined();
    expect(reroute?.payload["path"]).not.toEqual(path);
  });

  it("talk_to uses the speech duration and reduces social need on completion", () => {
    const decision = issue(kitchenState());
    const utterance = "這是一句少於四十個字的話。";
    const result = apply(
      decision.state,
      proposal(decision.context, outputFor("talk_to", { utterance })),
      new SeededRng("talk"),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const actor = character(result.newState, "chr_xiaoqing");
    expect(actor.current_action?.end_tick).toBe(result.newState.world.sim_tick + 1);
    expect(result.events.some((event) => event.type === "utterance")).toBe(true);
    const completed = advance(result.newState, 1, new SeededRng("talk-advance"));
    expect(character(completed.newState, "chr_xiaoqing").needs.social).toBeLessThan(50);
  });

  it("interact_with uses the affordance duration and applies its effects", () => {
    const decision = issue(kitchenState());
    const result = apply(
      decision.state,
      proposal(decision.context, outputFor("interact_with")),
      new SeededRng("interact"),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const actor = character(result.newState, "chr_xiaoqing");
    expect(actor.current_action?.end_tick).toBe(result.newState.world.sim_tick + 15);
    const completed = advance(result.newState, 15, new SeededRng("interact-advance"));
    expect(character(completed.newState, "chr_xiaoqing").needs.hunger).toBeLessThan(35);
    expect(completed.newState.world.objects.find((object) => object.object_id === "obj_stove")?.occupied_by)
      .not.toContain("chr_xiaoqing");
  });

  it("use_item consume lasts one tick, consumes ownership state, and applies effects", () => {
    const held = giveItem(kitchenState(), "chr_xiaoqing", "itm_pudding");
    const decision = issue(held);
    const result = apply(
      decision.state,
      proposal(decision.context, outputFor("use_item")),
      new SeededRng("consume"),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(character(result.newState, "chr_xiaoqing").current_action?.end_tick)
      .toBe(result.newState.world.sim_tick + 1);
    const completed = advance(result.newState, 1, new SeededRng("consume-advance"));
    expect(character(completed.newState, "chr_xiaoqing").inventory).not.toContain("itm_pudding");
    expect(completed.newState.world.items.find((item) => item.item_id === "itm_pudding")?.holder.kind)
      .toBe("consumed");
    expect(character(completed.newState, "chr_xiaoqing").needs.hunger).toBeLessThan(35);
  });

  it("use_item give lasts two ticks and transfers the item", () => {
    const held = giveItem(kitchenState(), "chr_xiaoqing", "itm_pudding");
    const targetHeld = withStateHash({
      ...held,
      pendingDecisions: [{
        actor_id: "chr_azhe",
        reason: "perceived_event",
        source_event_id: "evt_900009",
        not_before_tick: held.world.sim_tick,
      }],
    });
    const decision = issue(targetHeld);
    const output = outputFor("use_item", { item_mode: "give", target_id: "chr_azhe" });
    const result = apply(decision.state, proposal(decision.context, output), new SeededRng("give"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(character(result.newState, "chr_xiaoqing").current_action?.end_tick)
      .toBe(result.newState.world.sim_tick + 2);
    const completed = advance(result.newState, 2, new SeededRng("give-advance"));
    expect(character(completed.newState, "chr_azhe").inventory).toContain("itm_pudding");
    expect(completed.events.some((event) => event.type === "item_transferred")).toBe(true);
  });

  it("wait lasts the requested minutes and restores a little energy", () => {
    const decision = issue(kitchenState());
    const result = apply(
      decision.state,
      proposal(decision.context, outputFor("wait", { wait_minutes: 5 })),
      new SeededRng("wait"),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(character(result.newState, "chr_xiaoqing").current_action?.end_tick)
      .toBe(result.newState.world.sim_tick + 5);
    const completed = advance(result.newState, 5, new SeededRng("wait-advance"));
    expect(character(completed.newState, "chr_xiaoqing").needs.energy).toBeLessThan(40);
  });
});
