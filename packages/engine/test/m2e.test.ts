import { describe, expect, it } from "vitest";

import {
  SeededRng,
  advance,
  apply,
  applyFallback,
  canActorDecideNow,
  createBuiltInSample,
  issueDecision,
  readyPendingDecisions,
  withStateHash,
  type EngineState,
  type LegalAction,
  type ModelOutput,
  type PendingDecision,
  type WorldState,
} from "../src/index.js";
import {
  giveItem,
  kitchenState,
  outputFor,
  proposal,
  withCommittedDramaticTrigger,
} from "./helpers.js";

function issued(
  state: EngineState,
  decisionId: string,
  trigger?: PendingDecision,
) {
  const prepared = trigger === undefined
    ? withCommittedDramaticTrigger(state, "chr_xiaoqing")
    : { state, trigger };
  return issueDecision(prepared.state, {
    actorId: "chr_xiaoqing",
    decisionId,
    turnId: 1,
    leaseExpiresAt: "2030-01-01T00:00:00.000Z",
    trigger: prepared.trigger,
  });
}

function outputForOption(
  action: LegalAction,
  option: LegalAction["options"][number],
): ModelOutput {
  const base = outputFor(action.action_type);
  if (action.action_type === "talk_to") {
    return { ...base, target_id: option.target_id, utterance: "你現在還好嗎？" };
  }
  if (action.action_type === "interact_with") {
    return {
      ...base,
      target_id: option.target_id,
      affordance_id: option.affordance_ids?.[0] ?? "none",
    };
  }
  if (action.action_type === "use_item") {
    return {
      ...base,
      target_id: option.target_id,
      item_id: option.item_ids?.[0] ?? "none",
      item_mode: option.item_modes?.[0] ?? "none",
    };
  }
  return {
    ...base,
    target_id: option.target_id,
    wait_minutes: action.action_type === "wait" ? 5 : 0,
  };
}

describe("M2-E decision availability", () => {
  it("does not postpone an existing due trigger when a later duplicate arrives", () => {
    const base = kitchenState();
    const original: PendingDecision = {
      actor_id: "chr_azhe",
      reason: "addressed",
      source_event_id: "evt_original",
      not_before_tick: base.world.sim_tick,
    };
    const lease = issued(
      { ...base, pendingDecisions: [original] },
      "dec_m2ededup0001",
    );
    const spoken = apply(
      lease.newState,
      proposal(lease.context, {
        ...outputFor("talk_to"),
        target_id: "chr_azhe",
        utterance: "你現在還好嗎？",
      }),
      new SeededRng("m2e-dedup"),
    );

    expect(spoken.ok).toBe(true);
    if (!spoken.ok) return;
    expect(spoken.newState.pendingDecisions.filter((pending) =>
      pending.actor_id === "chr_azhe" && pending.reason === "addressed"),
    ).toEqual([original]);
  });

  it("keeps an addressed decision through non-interruptible sleep and issues it once after waking", () => {
    const base = createBuiltInSample("m2e-sleep-queue");
    const prepared = withCommittedDramaticTrigger(
      base,
      "chr_xiaoqing",
      "addressed",
    );
    const original = prepared.trigger;
    const queued = prepared.state;
    const sleepLease = issued(queued, "dec_m2esleep0001");
    const sleep = apply(
      sleepLease.newState,
      proposal(sleepLease.context, {
        ...outputFor("interact_with"),
        target_id: "obj_bed_xiaoqing",
        affordance_id: "aff_sleep_xiaoqing",
      }),
      new SeededRng("m2e-sleep-apply"),
    );

    expect(sleep.ok).toBe(true);
    if (!sleep.ok) return;
    const sleepingActor = sleep.newState.world.characters.find((character) =>
      character.character_id === "chr_xiaoqing");
    const endTick = sleepingActor?.current_action?.end_tick;
    expect(endTick).toBe(base.world.sim_tick + 120);
    expect(sleep.newState.pendingDecisions).toEqual([{
      ...original,
      not_before_tick: endTick,
    }]);
    expect(readyPendingDecisions(sleep.newState)).not.toContainEqual(
      expect.objectContaining({ actor_id: "chr_xiaoqing" }),
    );
    expect(() => issued(sleep.newState, "dec_m2ebusy00001", original)).toThrow(
      "Decision actor cannot decide now.",
    );

    const oldLease = issued(queued, "dec_m2eoldlease1");
    const secondLease = issued(oldLease.newState, "dec_m2esleep0002");
    const sleepWithOldLease = apply(
      secondLease.newState,
      proposal(
        secondLease.context,
        {
          ...outputFor("interact_with"),
          target_id: "obj_bed_xiaoqing",
          affordance_id: "aff_sleep_xiaoqing",
        },
      ),
      new SeededRng("m2e-old-lease"),
    );
    expect(sleepWithOldLease.ok).toBe(true);
    if (sleepWithOldLease.ok) {
      const fallback = applyFallback(
        sleepWithOldLease.newState,
        oldLease.context.decision_id,
        "prp_m2ebusyfall1",
        oldLease.context.context_digest,
      );
      expect(fallback.ok).toBe(false);
      expect(fallback.events).toEqual([]);
    }

    const beforeWake = advance(
      sleep.newState,
      119,
      new SeededRng(sleep.newState.world.rng_state),
    ).newState;
    expect(readyPendingDecisions(beforeWake).some((pending) =>
      pending.actor_id === "chr_xiaoqing")).toBe(false);
    const woke = advance(
      beforeWake,
      1,
      new SeededRng(beforeWake.world.rng_state),
    ).newState;
    const ready = readyPendingDecisions(woke).filter((pending) =>
      pending.actor_id === "chr_xiaoqing" && pending.reason === "addressed");
    expect(ready).toEqual([{
      ...original,
      not_before_tick: endTick,
    }]);

    const afterWake = issued(woke, "dec_m2eafterwake", ready[0]);
    expect(afterWake.context.trigger).toEqual({
      reason: "addressed",
      source_event_id: original.source_event_id,
    });
    expect(afterWake.newState.pendingDecisions.some((pending) =>
      pending.actor_id === "chr_xiaoqing" && pending.reason === "addressed")).toBe(false);
    const committed = apply(
      afterWake.newState,
      proposal(afterWake.context, outputFor("wait")),
      new SeededRng("m2e-after-wake"),
    );
    expect(committed.ok).toBe(true);
    if (!committed.ok) return;
    const progressed = advance(
      committed.newState,
      2,
      new SeededRng(committed.newState.world.rng_state),
    );
    expect(progressed.newState.world.sim_tick).toBe(woke.world.sim_tick + 2);
  });

  it.each([
    { status: "active", interruptible: null, expected: true },
    { status: "active", interruptible: true, expected: true },
    { status: "active", interruptible: false, expected: false },
    { status: "asleep", interruptible: null, expected: false },
    { status: "away", interruptible: null, expected: false },
  ] as const)("requires active status and no non-interruptible action: $status/$interruptible", ({
    status,
    interruptible,
    expected,
  }) => {
    const base = createBuiltInSample("m2e-availability");
    const state = {
      ...base,
      world: {
        ...base.world,
        characters: base.world.characters.map((character) =>
          character.character_id !== "chr_xiaoqing"
            ? character
            : {
                ...character,
                status,
                current_action: interruptible === null
                  ? null
                  : {
                      action_type: "wait" as const,
                      target_id: "none",
                      started_tick: base.world.sim_tick,
                      end_tick: base.world.sim_tick + 10,
                      interruptible,
                      started_event_id: "evt_availability",
                    },
              }) as WorldState["characters"],
      },
    };
    expect(canActorDecideNow(state, "chr_xiaoqing")).toBe(expected);
  });
});

describe("M2-E offered actions", () => {
  it("submits every offered talk, room, move, and give option successfully at offer time", () => {
    const held = giveItem(kitchenState(), "chr_xiaoqing", "itm_pudding");
    const asleepFixture = withStateHash({
      ...held,
      world: {
        ...held.world,
        characters: held.world.characters.map((character) =>
          character.character_id === "chr_azhe"
            ? { ...character, status: "asleep" as const }
            : character) as WorldState["characters"],
      },
    });
    const context = issued(asleepFixture, "dec_m2eoptions001");
    const talk = context.context.legal_actions.find((action) =>
      action.action_type === "talk_to");
    expect(talk?.options.map((option) => option.target_id)).not.toContain("chr_azhe");
    expect(talk?.options.map((option) => option.target_id)).toContain("room");
    for (const option of talk?.options ?? []) {
      const result = apply(
        context.newState,
        proposal(context.context, outputForOption(talk!, option)),
        new SeededRng("m2e-talk-" + option.target_id),
      );
      expect(result.ok, option.target_id).toBe(true);
      if (result.ok && option.target_id === "room") {
        const utterance = result.events.find((event) => event.type === "utterance");
        expect(utterance?.payload["addressee_ids"]).not.toContain("chr_azhe");
      }
    }

    const useItem = context.context.legal_actions.find((action) =>
      action.action_type === "use_item");
    const giveOptions = useItem?.options.filter((option) =>
      (option.item_modes as readonly string[] | undefined)?.includes("give")) ?? [];
    expect(giveOptions.map((option) => option.target_id)).not.toContain("chr_wenwen");
    for (const option of giveOptions) {
      const result = apply(
        context.newState,
        proposal(context.context, outputForOption(useItem!, option)),
        new SeededRng("m2e-give-" + option.target_id),
      );
      expect(result.ok, option.target_id).toBe(true);
    }

    const actor = asleepFixture.world.characters.find((character) =>
      character.character_id === "chr_xiaoqing");
    if (actor === undefined) throw new Error("missing actor");
    const blockedAroundActor = [
      { x: actor.position.x - 1, y: actor.position.y },
      { x: actor.position.x + 1, y: actor.position.y },
      { x: actor.position.x, y: actor.position.y - 1 },
      { x: actor.position.x, y: actor.position.y + 1 },
    ];
    const unreachableFixture: EngineState = {
      ...asleepFixture,
      worldConfig: {
        ...asleepFixture.worldConfig,
        scene: {
          ...asleepFixture.worldConfig.scene,
          grid: {
            ...asleepFixture.worldConfig.scene.grid,
            blocked_tiles: [
              ...asleepFixture.worldConfig.scene.grid.blocked_tiles,
              ...blockedAroundActor,
            ],
          },
        },
      },
    };
    const movement = issued(unreachableFixture, "dec_m2eoptions002");
    const move = movement.context.legal_actions.find((action) =>
      action.action_type === "move_to");
    expect(move?.options.map((option) => option.target_id)).not.toContain("loc_living");
    for (const option of move?.options ?? []) {
      const result = apply(
        movement.newState,
        proposal(movement.context, outputForOption(move!, option)),
        new SeededRng("m2e-move-" + option.target_id),
      );
      expect(result.ok, option.target_id).toBe(true);
    }
  });
});

describe("M2-E fixed-seed engine liveness", () => {
  it("advances past the old sleep/decision stall with only authority-published work", () => {
    let state = createBuiltInSample("5f2c9a7e13b40d68");
    const initialTick = state.world.sim_tick;
    let sequence = 0;
    let rejected = 0;

    while (state.world.sim_tick < initialTick + 600) {
      const ticks = Math.min(10, initialTick + 600 - state.world.sim_tick);
      state = advance(state, ticks, new SeededRng(state.world.rng_state)).newState;
      while (true) {
        const next = readyPendingDecisions(state)[0];
        if (next === undefined) break;
        sequence += 1;
        const lease = issueDecision(state, {
          actorId: next.actor_id,
          decisionId: "dec_m2estall" + String(sequence).padStart(5, "0"),
          turnId: sequence,
          leaseExpiresAt: "2030-01-01T00:00:00.000Z",
          trigger: next,
        });
        const choices = lease.context.legal_actions.flatMap((action) =>
          action.options.map((option) => ({ action, option })));
        const talks = choices.filter((choice) => choice.action.action_type === "talk_to");
        const choice = talks[sequence % Math.max(1, talks.length)] ??
          choices[sequence % choices.length];
        if (choice === undefined) throw new Error("decision had no offered action");
        const committed = apply(
          lease.newState,
          proposal(lease.context, outputForOption(choice.action, choice.option)),
          new SeededRng(lease.newState.world.rng_state),
        );
        if (!committed.ok) {
          rejected += 1;
          const fallback = applyFallback(
            lease.newState,
            lease.context.decision_id,
            "prp_m2estall" + String(sequence).padStart(5, "0"),
            lease.context.context_digest,
          );
          if (!fallback.ok) throw new Error("fixed-seed fallback could not resolve");
          state = fallback.newState;
        } else {
          state = committed.newState;
        }
      }
    }

    expect(state.world.sim_tick).toBe(initialTick + 600);
    expect(rejected).toBe(0);
    expect(state.events.length).toBeGreaterThan(100);
    expect(state.events.some((event) => event.type === "utterance")).toBe(true);
    expect(state.pendingDecisions.some((pending) => pending.reason === "idle")).toBe(false);
    expect(state.events.some((event) =>
      event.type === "action_started" && event.payload["action_type"] === "move_to"),
    ).toBe(true);
  });

  it("keeps a quiet fixture silent while rules continue to move the household", () => {
    const initial = createBuiltInSample("m2e-quiet-liveness");
    const quiet = withStateHash({
      ...initial,
      worldConfig: { ...initial.worldConfig, event_deck: [] },
      world: {
        ...initial.world,
        environment: {
          ...initial.world.environment,
          next_director_tick: initial.world.sim_tick + 10_000,
        },
      },
    });
    const progressed = advance(quiet, 600, new SeededRng(quiet.world.rng_state));

    expect(progressed.newState.world.sim_tick).toBe(quiet.world.sim_tick + 600);
    expect(progressed.newState.events.filter((event) => event.type === "utterance")).toEqual([]);
    expect(progressed.newState.events.some((event) => event.type === "action_started")).toBe(true);
    expect(progressed.newState.pendingDecisions).toEqual([]);
  });
});
