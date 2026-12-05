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
});
