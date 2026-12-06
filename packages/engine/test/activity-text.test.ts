import { describe, expect, it } from "vitest";

import {
  withStateHash,
  type EngineState,
  type WorldState,
} from "../src/index.js";
import {
  actionCompletedText,
  actionStartedText,
} from "../src/activity-text.js";
import { kitchenState, outputFor } from "./helpers.js";

const SHARED_MEAL = outputFor("interact_with", {
  target_id: "obj_dining_table",
  affordance_id: "aff_share_table",
});

function withTableCompanions(): EngineState {
  const base = kitchenState();
  const positions: Readonly<Record<string, { readonly x: number; readonly y: number }>> = {
    chr_xiaoqing: { x: 7, y: 10 },
    chr_azhe: { x: 9, y: 10 },
    chr_wenwen: { x: 8, y: 9 },
  };
  return withStateHash({
    ...base,
    world: {
      ...base.world,
      // Reverse storage order to prove companion wording is ordered by id.
      characters: [...base.world.characters].reverse().map((character) => ({
        ...character,
        position: positions[character.character_id] ?? character.position,
        location_id: "loc_kitchen",
      })) as WorldState["characters"],
    },
  });
}

describe("shared meal activity text", () => {
  it("names companions in stable character-id order when a meal starts", () => {
    expect(actionStartedText(
      withTableCompanions(),
      "chr_xiaoqing",
      SHARED_MEAL,
    )).toBe("小晴、阿哲和文文在餐桌一起吃東西。");
  });

  it("does not claim a shared meal when the actor is alone", () => {
    const text = actionStartedText(kitchenState(), "chr_xiaoqing", SHARED_MEAL);
    expect(text).toBe("小晴在餐桌吃東西。");
    expect(text).not.toContain("一起");
  });

  it("uses the same companion and alone rules when a meal finishes", () => {
    expect(actionCompletedText(
      withTableCompanions(),
      "chr_xiaoqing",
      SHARED_MEAL,
    )).toBe("小晴、阿哲和文文一起吃完了東西。");
    expect(actionCompletedText(
      kitchenState(),
      "chr_xiaoqing",
      SHARED_MEAL,
    )).toBe("小晴吃完了東西。");
  });
});
