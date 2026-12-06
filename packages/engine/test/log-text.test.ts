import { describe, expect, it } from "vitest";

import {
  SeededRng,
  advance,
  createBuiltInSample,
} from "../src/index.js";

const RAW_ACTION_IDS = [
  "move_to",
  "interact_with",
  "talk_to",
  "use_item",
  "wait",
] as const;

describe("event log text", () => {
  it("keeps every event readable during 600 ticks of the built-in sample", () => {
    const initial = createBuiltInSample();
    const progressed = advance(
      initial,
      600,
      new SeededRng(initial.world.rng_state),
    );
    const unreadable = progressed.events.flatMap((event) => {
      const rawActionId = RAW_ACTION_IDS.find((actionId) =>
        event.log_text.includes(actionId));
      return event.log_text.trim() === "" || rawActionId !== undefined
        ? [{
            event_id: event.event_id,
            type: event.type,
            log_text: event.log_text,
            raw_action_id: rawActionId ?? null,
          }]
        : [];
    });

    expect(progressed.newState.world.sim_tick).toBe(initial.world.sim_tick + 600);
    expect(progressed.events.length).toBeGreaterThan(0);
    expect(unreadable).toEqual([]);
  });

  it("does not describe a solo shared-meal routine as together during 600 ticks", () => {
    let state = createBuiltInSample();
    const initialTick = state.world.sim_tick;
    const invalidSoloStarts: Array<{
      readonly event_id: string;
      readonly actor_id: string;
      readonly log_text: string;
    }> = [];
    let soloSharedMealStarts = 0;

    for (let tick = 0; tick < 600; tick += 1) {
      const activeActions = new Map(state.world.characters.flatMap((character) =>
        character.current_action === null
          ? []
          : [[character.character_id, {
              targetId: character.current_action.target_id,
              affordanceId: character.current_action.affordance_id,
            }] as const]));
      const progressed = advance(state, 1, new SeededRng(state.world.rng_state));
      for (const event of progressed.events) {
        if ((event.type === "action_completed" || event.type === "action_interrupted") &&
            event.actor_id !== null) {
          activeActions.delete(event.actor_id);
        }
        if (event.type !== "action_started" || event.actor_id === null) continue;
        const targetId = event.payload["target_id"];
        const affordanceId = event.payload["affordance_id"];
        if (affordanceId === "aff_share_table" && typeof targetId === "string") {
          const hasCompanion = [...activeActions.entries()].some(([otherActorId, action]) =>
            otherActorId !== event.actor_id &&
            action.targetId === targetId &&
            action.affordanceId === "aff_share_table");
          if (!hasCompanion) {
            soloSharedMealStarts += 1;
            if (event.log_text.includes("開始一起") || event.log_text.includes("前往一起")) {
              invalidSoloStarts.push({
                event_id: event.event_id,
                actor_id: event.actor_id,
                log_text: event.log_text,
              });
            }
          }
        }
        activeActions.set(event.actor_id, {
          targetId: typeof targetId === "string" ? targetId : "none",
          affordanceId: typeof affordanceId === "string" ? affordanceId : undefined,
        });
      }
      state = progressed.newState;
    }

    expect(state.world.sim_tick).toBe(initialTick + 600);
    expect(soloSharedMealStarts).toBeGreaterThan(0);
    expect(invalidSoloStarts).toEqual([]);
  });
});
