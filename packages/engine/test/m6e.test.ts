import { describe, expect, it } from "vitest";
import { validateContract, validatorFor } from "@cog/contracts";

import {
  ACTION_COMPLETED_PAYLOAD_VERSION,
  SeededRng,
  advance,
  apply,
  applyFallback,
  buildDecisionContext,
  computePendingDecisions,
  createBuiltInSample,
  entertainmentKindForAffordance,
  entertainmentToleranceFor,
  isDecisionStale,
  movementReservationSnapshot,
  rebuildEntertainmentTolerance,
  selectRoutine,
  withStateHash,
  type CommittedEvent,
  type EngineState,
  type EntertainmentToleranceEntry,
  type WorldState,
} from "../src/index.js";
import {
  character,
  issue,
  kitchenState,
  outputFor,
  proposal,
} from "./helpers.js";

function isolatedKitchen(
  hunger: number,
  fun = 0,
  simTick = 1_320,
): EngineState {
  const base = kitchenState();
  return withStateHash({
    ...base,
    world: {
      ...base.world,
      sim_tick: simTick,
      characters: base.world.characters.map((entry) =>
        entry.character_id === "chr_xiaoqing"
          ? {
              ...entry,
              status: "active" as const,
              needs: { hunger, energy: 0, social: 0, fun },
            }
          : { ...entry, status: "away" as const }) as WorldState["characters"],
      objects: base.world.objects.map((entry) => ({ ...entry, occupied_by: [] })),
    },
    pendingDecisions: [],
    runtime: {
      ...base.runtime,
      decisions: {},
      inFlight: {},
      awaitingReply: {},
    },
  });
}

function completedEntertainment(
  seq: number,
  tick: number,
  actualFunReduction: number,
  kind = "watch_tv",
): CommittedEvent {
  return {
    event_id: "evt_" + String(seq).padStart(6, "0"),
    run_id: "run_builtinsample",
    seq,
    state_version: 1,
    tick,
    type: "action_completed",
    actor_id: "chr_xiaoqing",
    payload: {
      payload_version: ACTION_COMPLETED_PAYLOAD_VERSION,
      action_type: "interact_with",
      target_id: "obj_tv",
      entertainment_kind: kind,
      actual_fun_reduction: actualFunReduction,
    },
    source: "rule",
    decision_id: null,
    proposal_id: null,
    cause_event_ids: [],
    perceived_by: [],
    log_text: "小晴看完電視。",
  } as CommittedEvent;
}

function withTvTolerance(
  entry: EntertainmentToleranceEntry,
): EngineState {
  const base = isolatedKitchen(0, 80, entry.updatedTick);
  return withStateHash({
    ...base,
    world: {
      ...base.world,
      characters: base.world.characters.map((actor) =>
        actor.character_id === "chr_xiaoqing"
          ? {
              ...actor,
              location_id: "loc_living",
              position: { x: 17, y: 11 },
            }
          : actor) as WorldState["characters"],
    },
    runtime: {
      ...base.runtime,
      entertainmentTolerance: {
        chr_xiaoqing: { watch_tv: entry },
      },
    },
  });
}

function withoutBatchIdentity(state: EngineState): Omit<
  WorldState,
  "state_version" | "state_hash"
> {
  const {
    state_version: _stateVersion,
    state_hash: _stateHash,
    ...world
  } = state.world;
  return world;
}

describe("M6-E rules-only routine selection", () => {
  it("requires an explicit dramatic trigger and rejects idle contexts", () => {
    const base = kitchenState();
    const options = {
      actorId: "chr_xiaoqing",
      decisionId: "dec_m6econtext001",
      turnId: 1,
      leaseExpiresAt: "2030-01-01T00:00:00Z",
    };

    expect(() => buildDecisionContext(base, options)).toThrow(/dramatic decision trigger/u);
    expect(() => buildDecisionContext(base, {
      ...options,
      trigger: {
        actor_id: "chr_xiaoqing",
        reason: "idle",
        source_event_id: "evt_900010",
        not_before_tick: base.world.sim_tick,
      },
    })).toThrow(/dramatic decision trigger/u);
  });

  it("crosses the former 30-minute boundaries using rules and creates no idle work", () => {
    const base = createBuiltInSample("m6e-no-idle");
    const progressed = advance(base, 61, new SeededRng(base.world.rng_state));

    expect(progressed.events.some((event) => event.type === "action_started" && event.source === "rule"))
      .toBe(true);
    expect(progressed.events.some((event) => event.source === "model" || event.source === "fallback"))
      .toBe(false);
    expect(progressed.newState.pendingDecisions.some((pending) => pending.reason === "idle"))
      .toBe(false);
    expect(computePendingDecisions(progressed.newState, progressed.events).some((pending) =>
      pending.reason === "idle"))
      .toBe(false);
  });

  it("treats hunger 85 as scheduled routine work and hunger 86 as urgent", () => {
    const at85 = selectRoutine(
      isolatedKitchen(85, 85),
      "chr_xiaoqing",
      new SeededRng("m6e-need-85"),
    );
    const at86 = selectRoutine(
      isolatedKitchen(86, 85),
      "chr_xiaoqing",
      new SeededRng("m6e-need-86"),
    );

    expect(at85.kind).toBe("activity");
    expect(at85.kind === "protected" ? null : at85.output.target_id).toBe("obj_tv");
    expect(at86.kind).toBe("activity");
    expect(at86.kind === "protected" ? null : at86.output.target_id).toBe("obj_stove");
  });

  it("uses the fridge snack when the stove and shared table are unavailable", () => {
    const base = isolatedKitchen(91);
    const busy = withStateHash({
      ...base,
      world: {
        ...base.world,
        objects: base.world.objects.map((object) => {
          if (object.object_id === "obj_stove") {
            return { ...object, occupied_by: ["chr_azhe"] as typeof object.occupied_by };
          }
          if (object.object_id === "obj_dining_table") {
            return {
              ...object,
              occupied_by: [
                "chr_azhe",
                "chr_wenwen",
                "chr_guest1",
                "chr_guest2",
              ] as typeof object.occupied_by,
            };
          }
          return object;
        }),
      },
    });

    const selected = selectRoutine(
      busy,
      "chr_xiaoqing",
      new SeededRng("m6e-stove-busy"),
    );
    expect(selected.kind).toBe("activity");
    if (selected.kind === "protected") return;
    expect(selected.output).toMatchObject({
      action_type: "interact_with",
      target_id: "obj_fridge",
      affordance_id: "aff_get_snack",
    });
  });

  it("leaves its current spot for a reachable stroll before waiting", () => {
    const base = isolatedKitchen(0, 0);
    const selected = selectRoutine(
      base,
      "chr_xiaoqing",
      new SeededRng("m6e-stroll"),
    );

    expect(selected.kind).toBe("stroll");
    if (selected.kind === "protected") return;
    expect(selected.output.action_type).toBe("move_to");
    expect(selected.targetLocationId).not.toBe(character(base, "chr_xiaoqing").location_id);
    expect(selected.path.length).toBeGreaterThan(1);
  });

  it("protects sleep, dramatic work, and reply waits from routine replacement", () => {
    const active = isolatedKitchen(40, 40);
    const asleep = withStateHash({
      ...active,
      world: {
        ...active.world,
        characters: active.world.characters.map((actor) =>
          actor.character_id === "chr_xiaoqing"
            ? { ...actor, status: "asleep" as const }
            : actor) as WorldState["characters"],
      },
    });
    const dramatic = {
      ...active,
      pendingDecisions: [{
        actor_id: "chr_xiaoqing",
        reason: "perceived_event" as const,
        source_event_id: "evt_900011",
        not_before_tick: active.world.sim_tick,
      }],
    };
    const waiting = {
      ...active,
      runtime: {
        ...active.runtime,
        awaitingReply: {
          chr_xiaoqing: {
            untilTick: active.world.sim_tick + 8,
            sourceEventId: "evt_900012",
          },
        },
      },
    };

    for (const [state, seed] of [
      [asleep, "m6e-protect-sleep"],
      [dramatic, "m6e-protect-drama"],
      [waiting, "m6e-protect-reply"],
    ] as const) {
      expect(selectRoutine(state, "chr_xiaoqing", new SeededRng(seed)).kind)
        .toBe("protected");
    }
  });

  it("marks healthy routines as rule and failed-model replacements as fallback", () => {
    const base = isolatedKitchen(90);
    const healthy = advance(base, 1, new SeededRng("m6e-healthy-rule"));
    const healthyStart = healthy.events.find((event) => event.type === "action_started");
    expect(healthyStart).toMatchObject({ source: "rule", actor_id: "chr_xiaoqing" });
    expect(healthyStart?.log_text).toContain("煮東西");
    expect(healthyStart?.log_text).toContain("瓦斯爐");
    expect(healthy.events.every((event) => validateContract("CommittedEvent", event)),
      JSON.stringify(validatorFor("CommittedEvent").errors, null, 2)).toBe(true);

    const decision = issue(base);
    const fallback = applyFallback(
      decision.state,
      decision.context.decision_id,
      "prp_m6efallback001",
      decision.context.context_digest,
    );
    expect(fallback.ok).toBe(true);
    if (!fallback.ok) return;
    const fallbackStart = fallback.events.find((event) => event.type === "action_started");
    expect(fallbackStart).toMatchObject({
      source: "fallback",
      actor_id: "chr_xiaoqing",
      proposal_id: null,
    });
    expect(fallbackStart?.log_text).toContain("煮東西");
    expect(fallbackStart?.log_text).toContain("瓦斯爐");
  });
});

describe("M6-E entertainment tolerance", () => {
  it("writes versioned actual fun reduction and distinguishes TV from desk work", () => {
    const base = withTvTolerance({
      valueFixed: 0,
      excluded: false,
      updatedTick: 1_080,
    });
    const decision = issue(base);
    const committed = apply(
      decision.state,
      proposal(decision.context, outputFor("interact_with", {
        target_id: "obj_tv",
        affordance_id: "aff_watch_tv",
      })),
      new SeededRng("m6e-tv-completion"),
    );
    expect(committed.ok).toBe(true);
    if (!committed.ok) return;
    const completed = advance(
      committed.newState,
      30,
      new SeededRng("m6e-tv-completion-advance"),
    );
    const event = completed.events.find((entry) =>
      entry.type === "action_completed" && entry.actor_id === "chr_xiaoqing");
    expect(completed.events.every((entry) => validateContract("CommittedEvent", entry)),
      JSON.stringify(validatorFor("CommittedEvent").errors, null, 2)).toBe(true);
    expect(event?.payload).toMatchObject({
      payload_version: ACTION_COMPLETED_PAYLOAD_VERSION,
      entertainment_kind: "watch_tv",
    });
    expect(event?.payload["actual_fun_reduction"]).toBeGreaterThan(0);
    expect(completed.newState.runtime.entertainmentTolerance?.chr_xiaoqing?.watch_tv?.valueFixed)
      .toBe(Number(event?.payload["actual_fun_reduction"]) * 10);

    const tv = base.worldConfig.scene.objects.find((object) => object.object_id === "obj_tv")
      ?.affordances[0];
    const desk = base.worldConfig.scene.objects.find((object) =>
      object.object_id === "obj_desk_xiaoqing")?.affordances[0];
    expect(tv === undefined ? null : entertainmentKindForAffordance(tv)).toBe("watch_tv");
    expect(desk === undefined ? null : entertainmentKindForAffordance(desk)).toBe("desk_work");
  });

  it("rebuilds hysteresis across save/load and keeps crossed 0.40 excluded", () => {
    const crossed = [completedEntertainment(1, 100, 60)];
    const excludedAt40 = rebuildEntertainmentTolerance(crossed, 300);
    expect(excludedAt40.chr_xiaoqing?.watch_tv).toEqual({
      valueFixed: 400,
      excluded: true,
      updatedTick: 300,
    });

    const saved = JSON.stringify({
      events: crossed,
      simTick: 300,
      tolerance: excludedAt40,
    });
    const loaded = JSON.parse(saved) as {
      events: CommittedEvent[];
      simTick: number;
      tolerance: typeof excludedAt40;
    };
    expect(loaded.tolerance.chr_xiaoqing?.watch_tv?.excluded).toBe(true);
    expect(rebuildEntertainmentTolerance(loaded.events, loaded.simTick)).toEqual(loaded.tolerance);

    const loadedState = withTvTolerance(loaded.tolerance.chr_xiaoqing!.watch_tv!);
    const { entertainmentTolerance: _cache, ...runtimeWithoutCache } = loadedState.runtime;
    const rebuiltState: EngineState = {
      ...loadedState,
      events: loaded.events,
      runtime: runtimeWithoutCache,
    };
    expect(entertainmentToleranceFor(rebuiltState, "chr_xiaoqing", "watch_tv").excluded)
      .toBe(true);
    const excludedChoice = selectRoutine(
      loadedState,
      "chr_xiaoqing",
      new SeededRng("m6e-tv-excluded"),
    );
    expect(excludedChoice.kind === "protected" ? null : excludedChoice.output.target_id)
      .not.toBe("obj_tv");

    const neverCrossed = rebuildEntertainmentTolerance(
      [completedEntertainment(1, 300, 40)],
      300,
    );
    expect(neverCrossed.chr_xiaoqing?.watch_tv).toEqual({
      valueFixed: 400,
      excluded: false,
      updatedTick: 300,
    });
    const availableChoice = selectRoutine(
      withTvTolerance(neverCrossed.chr_xiaoqing!.watch_tv!),
      "chr_xiaoqing",
      new SeededRng("m6e-tv-available"),
    );
    expect(availableChoice.kind === "protected" ? null : availableChoice.output.target_id)
      .toBe("obj_tv");

    expect(rebuildEntertainmentTolerance(crossed, 400).chr_xiaoqing?.watch_tv)
      .toMatchObject({ valueFixed: 300, excluded: true });
    expect(rebuildEntertainmentTolerance(crossed, 401).chr_xiaoqing?.watch_tv)
      .toMatchObject({ valueFixed: 299, excluded: false });
  });
});

describe("M6-E nod and deterministic stepping", () => {
  it("keeps a passing nod out of utterances, replies, addressed work, and staleness", () => {
    const base = kitchenState();
    const prepared = withStateHash({
      ...base,
      world: {
        ...base.world,
        characters: base.world.characters.map((actor) =>
          actor.character_id === "chr_xiaoqing"
            ? { ...actor, needs: { hunger: 0, energy: 0, social: 0, fun: 0 } }
            : actor) as WorldState["characters"],
      },
      pendingDecisions: [{
        actor_id: "chr_azhe",
        reason: "perceived_event",
        source_event_id: "evt_900013",
        not_before_tick: base.world.sim_tick,
      }],
    });
    const thinking = issue(prepared, "chr_wenwen");
    expect(thinking.context.legal_actions.some((action) => action.action_type === "talk_to"))
      .toBe(true);
    const record = thinking.state.runtime.decisions[thinking.context.decision_id];
    expect(record).toBeDefined();
    if (record === undefined) return;

    const staleBefore = isDecisionStale(thinking.state, record, "talk_to");
    const utterancesBefore = thinking.state.events.filter((event) => event.type === "utterance").length;
    const turnsBefore = thinking.state.world.conversations.reduce((sum, conversation) =>
      sum + conversation.turn_count, 0);
    const addressedBefore = thinking.state.pendingDecisions.filter((pending) =>
      pending.reason === "addressed").length;
    const replyWaitsBefore = Object.keys(thinking.state.runtime.awaitingReply ?? {}).length;

    const progressed = advance(
      thinking.state,
      1,
      new SeededRng("m6e-passing-nod"),
    );
    const routine = progressed.events.find((event) =>
      event.type === "action_started" && event.actor_id === "chr_xiaoqing");
    expect(routine?.log_text).toContain("點了點頭");
    expect(routine?.log_text).toContain("散步");
    expect(progressed.newState.events.filter((event) => event.type === "utterance").length)
      .toBe(utterancesBefore);
    expect(progressed.newState.world.conversations.reduce((sum, conversation) =>
      sum + conversation.turn_count, 0)).toBe(turnsBefore);
    expect(progressed.newState.pendingDecisions.filter((pending) =>
      pending.reason === "addressed").length).toBe(addressedBefore);
    expect(Object.keys(progressed.newState.runtime.awaitingReply ?? {}).length)
      .toBe(replyWaitsBefore);
    expect(staleBefore).toBe(false);
    expect(isDecisionStale(progressed.newState, record, "talk_to")).toBe(staleBefore);
  });

  it("keeps world content, RNG, tolerance, pending work, and reservations equal across chunks", () => {
    const base = createBuiltInSample("m6e-split-advance");
    const whole = advance(base, 120, new SeededRng(base.world.rng_state)).newState;

    let chunked = base;
    for (const [index, ticks] of [17, 43, 5, 55].entries()) {
      chunked = advance(
        chunked,
        ticks,
        new SeededRng(chunked.world.rng_state),
      ).newState;
      if (index === 1) {
        chunked = JSON.parse(JSON.stringify(chunked)) as EngineState;
      }
    }

    expect(withoutBatchIdentity(chunked)).toEqual(withoutBatchIdentity(whole));
    expect(chunked.world.rng_state).toBe(whole.world.rng_state);
    expect(chunked.runtime.entertainmentTolerance).toEqual(whole.runtime.entertainmentTolerance);
    expect(chunked.pendingDecisions).toEqual(whole.pendingDecisions);
    expect(movementReservationSnapshot(chunked)).toEqual(movementReservationSnapshot(whole));
  });
});
