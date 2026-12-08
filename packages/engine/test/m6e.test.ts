import { describe, expect, it } from "vitest";
import { validateContract, validatorFor } from "@cog/contracts";

import {
  ACTION_COMPLETED_PAYLOAD_VERSION,
  EMPTY_EVENT_CHAIN_HASH,
  SeededRng,
  advance,
  apply,
  applyFallback,
  buildDecisionContext,
  canonicalJson,
  computePendingDecisions,
  createBuiltInSample,
  entertainmentKindForAffordance,
  entertainmentToleranceFor,
  isDramaticPendingDecision,
  isDecisionStale,
  issueDecision,
  movementReservationSnapshot,
  nextEventChainHash,
  readyPendingDecisions,
  rebuildEntertainmentTolerance,
  selectRoutine,
  sha256,
  stateHash,
  withStateHash,
  type CanonicalJsonValue,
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
  withCommittedDramaticTrigger,
} from "./helpers.js";

const M6E_RULESETS = ["rs_m6.3", "rs_m7.1"] as const;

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

function worldHash(world: WorldState): string {
  const content = {
    schema_version: world.schema_version,
    sim_tick: world.sim_tick,
    last_event_seq: world.last_event_seq,
    rng_state: world.rng_state,
    characters: world.characters,
    relationships: world.relationships,
    objects: world.objects,
    items: world.items,
    conversations: world.conversations,
    threads: world.threads,
    knowledge: world.knowledge,
    environment: world.environment,
  };
  return "sha256:" + sha256(canonicalJson(content as unknown as CanonicalJsonValue));
}

function eventsWithoutStateVersion(
  events: readonly CommittedEvent[],
): Array<Omit<CommittedEvent, "state_version">> {
  return events.map(({ state_version: _stateVersion, ...event }) => event);
}

function verifyEventChain(state: EngineState): void {
  const head = state.events.reduce(
    (previous, event) =>
      nextEventChainHash(previous, event as unknown as CanonicalJsonValue),
    EMPTY_EVENT_CHAIN_HASH,
  );
  expect(state.eventChainHead).toBe(head);
}

function verifyCommit(
  before: EngineState,
  after: EngineState,
  events: readonly CommittedEvent[],
): void {
  expect(after.world.state_version).toBe(before.world.state_version + 1);
  expect(events.every((event) =>
    event.state_version === after.world.state_version)).toBe(true);
  expect(after.world.state_hash).toBe(stateHash(after.world));
}

function reservationAndHolderSnapshot(state: EngineState): Record<string, unknown> {
  return {
    movement: movementReservationSnapshot(state),
    objects: state.world.objects.map((object) => ({
      object_id: object.object_id,
      occupied_by: object.occupied_by,
    })),
    items: state.world.items.map((item) => ({
      item_id: item.item_id,
      holder: item.holder,
    })),
  };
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

  it("requires the exact in-run source event and matching pending trigger", () => {
    const prepared = withCommittedDramaticTrigger(
      kitchenState(),
      "chr_xiaoqing",
    );
    const options = {
      actorId: "chr_xiaoqing",
      decisionId: "dec_m6econtext002",
      turnId: 2,
      leaseExpiresAt: "2030-01-01T00:00:00Z",
      trigger: prepared.trigger,
    };

    expect(buildDecisionContext(prepared.state, options).trigger).toMatchObject({
      reason: prepared.trigger.reason,
      source_event_id: prepared.event.event_id,
    });
    expect(() => buildDecisionContext({
      ...prepared.state,
      events: [],
    }, options)).toThrow(/not committed in this run/u);
    expect(() => buildDecisionContext({
      ...prepared.state,
      events: prepared.state.events.map((event) =>
        event.event_id === prepared.event.event_id
          ? { ...event, run_id: "run_wrongsource" }
          : event),
    }, options)).toThrow(/not committed in this run/u);
    expect(() => buildDecisionContext({
      ...prepared.state,
      pendingDecisions: [],
    }, options)).toThrow(/does not match pending work/u);
    expect(() => buildDecisionContext(prepared.state, {
      ...options,
      trigger: {
        ...prepared.trigger,
        not_before_tick: prepared.trigger.not_before_tick + 1,
      },
    })).toThrow(/does not match pending work/u);
  });

  it.each(M6E_RULESETS)("crosses the former 30-minute boundaries using rules and creates no idle work under %s", (rulesetVersion) => {
    const base = createBuiltInSample("m6e-no-idle", rulesetVersion);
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

  it.each(M6E_RULESETS)("reaches a witnessed, cause-backed dramatic trigger within 600 ticks under %s", (rulesetVersion) => {
    let state = createBuiltInSample(undefined, rulesetVersion);
    const initialTick = state.world.sim_tick;
    const triggers = new Map<string, typeof state.pendingDecisions[number]>();
    let firstPackageTrigger: typeof state.pendingDecisions[number] | undefined;
    let firstPackageTriggerTick: number | undefined;
    let firstPackageWasReady = false;
    for (let tick = 0; tick < 1_500; tick += 1) {
      const stepped = advance(state, 1, new SeededRng(state.world.rng_state));
      state = stepped.newState;
      for (const pending of state.pendingDecisions) {
        if (!isDramaticPendingDecision(pending)) continue;
        triggers.set([
          pending.actor_id,
          pending.reason,
          pending.source_event_id,
          pending.not_before_tick,
        ].join("::"), pending);
        const source = state.events.find((event) =>
          event.event_id === pending.source_event_id &&
          event.run_id === state.world.run_id);
        if (firstPackageTrigger === undefined &&
            pending.reason === "perceived_event" &&
            source?.type === "environment_event" &&
            source.payload["kind"] === "env_package_arrives" &&
            source.perceived_by.some((actorId) => actorId === pending.actor_id)) {
          firstPackageTrigger = pending;
          firstPackageTriggerTick = state.world.sim_tick;
          firstPackageWasReady = readyPendingDecisions(state).some((ready) =>
            ready.actor_id === pending.actor_id &&
            ready.reason === pending.reason &&
            ready.source_event_id === pending.source_event_id &&
            ready.not_before_tick === pending.not_before_tick);
        }
      }
    }

    expect(triggers.size).toBe(2);
    for (const pending of triggers.values()) {
      const source = state.events.find((event) =>
        event.event_id === pending.source_event_id &&
        event.run_id === state.world.run_id);
      expect(source).toBeDefined();
    }
    expect(firstPackageTrigger).toBeDefined();
    expect(firstPackageTriggerTick).toBeLessThanOrEqual(initialTick + 600);
    expect(firstPackageWasReady).toBe(true);
    const witnessed = state.events.find((event) =>
      event.event_id === firstPackageTrigger?.source_event_id);
    expect(witnessed).toMatchObject({
      type: "environment_event",
      source: "director",
      payload: {
        kind: "env_package_arrives",
        phase: "noticed",
      },
    });
    expect(witnessed?.perceived_by).toContain(firstPackageTrigger?.actor_id);
    expect(witnessed?.cause_event_ids).toHaveLength(1);
    const delivery = state.events.find((event) =>
      event.event_id === witnessed?.cause_event_ids[0]);
    expect(delivery).toMatchObject({
      type: "environment_event",
      source: "director",
      payload: { kind: "env_package_arrives" },
      perceived_by: [],
    });
  });

  it.each(M6E_RULESETS)("keeps one unwitnessed package across multiple cooldowns without dramatic work under %s", (rulesetVersion) => {
    const base = createBuiltInSample("m6e-empty-genkan", rulesetVersion);
    const packageTemplate = base.worldConfig.event_deck.find((entry) =>
      entry.template_id === "env_package_arrives");
    expect(packageTemplate).toBeDefined();
    if (packageTemplate === undefined) return;
    const empty = withStateHash({
      ...base,
      world: {
        ...base.world,
        characters: base.world.characters.map((actor) => ({
          ...actor,
          status: "away" as const,
        })) as WorldState["characters"],
        environment: {
          ...base.world.environment,
          next_director_tick: base.world.sim_tick + 1,
        },
      },
    });
    const dealt = advance(empty, 1, new SeededRng(empty.world.rng_state));
    const packageEvent = dealt.events.find((event) =>
      event.type === "environment_event" &&
      event.payload["kind"] === "env_package_arrives");

    expect(packageEvent).toMatchObject({
      actor_id: null,
      source: "director",
      perceived_by: [],
    });
    expect(dealt.newState.world.environment.flags["package_waiting_event_id"])
      .toBe(packageEvent?.event_id);
    expect(dealt.newState.pendingDecisions.filter(isDramaticPendingDecision)).toEqual([]);
    expect(Object.keys(dealt.newState.runtime.decisions)).toEqual([]);

    const stayedEmpty = advance(
      dealt.newState,
      packageTemplate.cooldown_ticks * 3,
      new SeededRng(dealt.newState.world.rng_state),
    );
    const packageEvents = stayedEmpty.newState.events.filter((event) =>
      event.type === "environment_event" &&
      event.payload["kind"] === "env_package_arrives");
    expect(packageEvents).toHaveLength(1);
    expect(stayedEmpty.newState.world.environment.flags["package_waiting_event_id"])
      .toBe(packageEvent?.event_id);
    expect(stayedEmpty.newState.pendingDecisions.filter(isDramaticPendingDecision)).toEqual([]);
    expect(Object.keys(stayedEmpty.newState.runtime.decisions)).toEqual([]);
  });

  it.each(M6E_RULESETS)("lets reply deadlines and urgent needs outrank waiting for a co-witness under %s", (rulesetVersion) => {
    const base = createBuiltInSample("m6e-package-priority", rulesetVersion);
    const allAway = withStateHash({
      ...base,
      world: {
        ...base.world,
        characters: base.world.characters.map((actor) => ({ ...actor, status: "away" as const })) as WorldState["characters"],
        environment: { ...base.world.environment, next_director_tick: base.world.sim_tick + 1 },
      },
    });
    const delivered = advance(allAway, 1, new SeededRng(allAway.world.rng_state)).newState;
    const deliveryId = delivered.world.environment.flags["package_waiting_event_id"];
    expect(typeof deliveryId).toBe("string");
    if (typeof deliveryId !== "string") return;

    const activeAtGenkan = (urgent: boolean): EngineState => withStateHash({
      ...delivered,
      world: {
        ...delivered.world,
        characters: delivered.world.characters.map((actor) => actor.character_id === "chr_xiaoqing"
          ? {
              ...actor,
              status: "active" as const,
              location_id: "loc_genkan",
              position: { x: 1, y: 8 },
              needs: { ...actor.needs, hunger: urgent ? 86 : actor.needs.hunger },
            }
          : actor.character_id === "chr_azhe"
            ? { ...actor, status: "active" as const }
            : actor) as WorldState["characters"],
      },
      runtime: {
        ...delivered.runtime,
        planCompleteChains: {
          ...(delivered.runtime.planCompleteChains ?? {}),
          chr_xiaoqing: {
            count: 0,
            deadlineUsed: false,
            lastResetEventSeq: delivered.events.find((event) =>
              event.event_id === deliveryId)?.seq ?? 0,
            starterEventId: deliveryId,
            threadResetCauseEventIds: [],
          },
        },
        planCompleteSourceOwners: {
          ...(delivered.runtime.planCompleteSourceOwners ?? {}),
          [deliveryId]: deliveryId,
        },
        awaitingReply: urgent
          ? {}
          : {
              chr_xiaoqing: {
                untilTick: delivered.world.sim_tick + 1,
                sourceEventId: deliveryId,
              },
            },
      },
    });

    const replyState = activeAtGenkan(false);
    const replyProgress = advance(replyState, 1, new SeededRng(replyState.world.rng_state)).newState;
    expect(replyProgress.pendingDecisions).toContainEqual({
      actor_id: "chr_xiaoqing",
      reason: "plan_complete",
      source_event_id: deliveryId,
      not_before_tick: replyProgress.world.sim_tick,
    });
    expect(replyProgress.world.characters.find((actor) =>
      actor.character_id === "chr_xiaoqing")?.current_action).toBeNull();

    const urgentState = activeAtGenkan(true);
    const urgentProgress = advance(urgentState, 1, new SeededRng(urgentState.world.rng_state)).newState;
    expect(urgentProgress.world.characters.find((actor) =>
      actor.character_id === "chr_xiaoqing")?.current_action).not.toBeNull();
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

  it("keeps fallback inside the decision options when the actor occupies a full stove", () => {
    const base = isolatedKitchen(96);
    const cookingDecision = issue(base);
    const cooking = apply(
      cookingDecision.state,
      proposal(cookingDecision.context, outputFor("interact_with")),
      new SeededRng("m6e-fallback-cooking"),
    );
    expect(cooking.ok).toBe(true);
    if (!cooking.ok) return;
    const tableFull = withStateHash({
      ...cooking.newState,
      world: {
        ...cooking.newState.world,
        objects: cooking.newState.world.objects.map((object) =>
          object.object_id === "obj_dining_table"
            ? {
                ...object,
                occupied_by: [
                  "chr_azhe",
                  "chr_wenwen",
                  "chr_guest1",
                  "chr_guest2",
                ] as typeof object.occupied_by,
              }
            : object),
      },
    });
    const fallbackDecision = issue(tableFull);
    const offeredStove = fallbackDecision.context.legal_actions.some((action) =>
      action.action_type === "interact_with" &&
      action.options.some((option) =>
        option.target_id === "obj_stove" &&
        (option.affordance_ids as readonly string[] | undefined)
          ?.includes("aff_cook") === true));
    expect(offeredStove).toBe(false);

    const fallback = applyFallback(
      fallbackDecision.state,
      fallbackDecision.context.decision_id,
      "prp_m6efallback002",
      fallbackDecision.context.context_digest,
    );
    expect(fallback.ok).toBe(true);
    if (!fallback.ok) return;
    const started = fallback.events.find((event) => event.type === "action_started");
    expect(started).toMatchObject({
      actor_id: "chr_xiaoqing",
      source: "fallback",
      payload: {
        action_type: "interact_with",
        target_id: "obj_fridge",
        affordance_id: "aff_get_snack",
      },
    });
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

  it.each(M6E_RULESETS)("keeps events and world content equivalent across whole, split, and save/load advances under %s", (rulesetVersion) => {
    const initial = createBuiltInSample("m6e-split-advance", rulesetVersion);
    const prepared = withCommittedDramaticTrigger(initial, "chr_xiaoqing");
    const base = prepared.state;
    expect(base.world.state_version).toBe(initial.world.state_version + 1);
    expect(prepared.event.state_version).toBe(base.world.state_version);
    expect(base.world.state_hash).toBe(stateHash(base.world));
    verifyEventChain(base);

    const recordedProposalId = "prp_m6esplit0001";
    const recordedOutput = outputFor("move_to", { target_id: "loc_genkan" });
    const resolveRecordedDecision = (state: EngineState): EngineState => {
      const trigger = state.pendingDecisions.find((pending) =>
        pending.actor_id === prepared.trigger.actor_id &&
        pending.reason === prepared.trigger.reason &&
        pending.source_event_id === prepared.trigger.source_event_id &&
        pending.not_before_tick === prepared.trigger.not_before_tick);
      expect(trigger).toBeDefined();
      if (trigger === undefined) return state;
      const issued = issueDecision(state, {
        actorId: trigger.actor_id,
        decisionId: "dec_m6esplit0001",
        turnId: 1,
        leaseExpiresAt: "2030-01-01T00:00:00Z",
        trigger,
      });
      const recordedProposal = proposal(
        issued.context,
        recordedOutput,
        { proposal_id: recordedProposalId },
      );
      expect(recordedProposal.base_state_version).toBe(issued.context.base_state_version);
      expect(recordedProposal.context_digest).toBe(issued.context.context_digest);
      const committed = apply(
        issued.newState,
        recordedProposal,
        new SeededRng(issued.newState.world.rng_state),
      );
      expect(committed.ok).toBe(true);
      if (!committed.ok) return state;
      verifyCommit(issued.newState, committed.newState, committed.events);
      return committed.newState;
    };
    const runChunks = (
      chunks: readonly number[],
      saveAfterIndex: number | null = null,
    ): EngineState => {
      let state = resolveRecordedDecision(base);
      for (const [index, ticks] of chunks.entries()) {
        const before = state;
        const progressed = advance(
          state,
          ticks,
          new SeededRng(state.world.rng_state),
        );
        verifyCommit(before, progressed.newState, progressed.events);
        state = progressed.newState;
        if (index === saveAfterIndex) {
          const beforeLoad = state;
          const loaded = JSON.parse(JSON.stringify(beforeLoad)) as EngineState;
          expect(loaded.events).toEqual(beforeLoad.events);
          expect(loaded.eventChainHead).toBe(beforeLoad.eventChainHead);
          expect(loaded.world.state_hash).toBe(beforeLoad.world.state_hash);
          expect(loaded.world.run_id).toBe(beforeLoad.world.run_id);
          expect(loaded.world.state_hash).toBe(stateHash(loaded.world));
          verifyEventChain(loaded);
          state = loaded;
        }
      }
      verifyEventChain(state);
      return state;
    };

    const whole = runChunks([240]);
    const single = runChunks(Array.from({ length: 240 }, () => 1));
    const irregular = runChunks([17, 61, 5, 157]);
    const saved = runChunks([113, 127], 0);
    const paths = [single, irregular, saved];

    for (const path of paths) {
      expect(eventsWithoutStateVersion(path.events))
        .toEqual(eventsWithoutStateVersion(whole.events));
      expect(worldHash(path.world)).toBe(worldHash(whole.world));
      expect(path.world.rng_state).toBe(whole.world.rng_state);
      expect(path.runtime.entertainmentTolerance)
        .toEqual(whole.runtime.entertainmentTolerance);
      expect(path.runtime.planCompleteChains)
        .toEqual(whole.runtime.planCompleteChains);
      expect(path.runtime.planCompleteBudget)
        .toEqual(whole.runtime.planCompleteBudget);
      expect(path.pendingDecisions).toEqual(whole.pendingDecisions);
      expect(reservationAndHolderSnapshot(path))
        .toEqual(reservationAndHolderSnapshot(whole));
    }
  });

  it.each(M6E_RULESETS)("moves a fresh sample identically in one 240-tick batch and 240 single ticks under %s", (rulesetVersion) => {
    const initial = createBuiltInSample(undefined, rulesetVersion);
    const startingPositions = Object.fromEntries(initial.world.characters.map((actor) => [
      actor.character_id,
      actor.position,
    ]));
    const whole = advance(initial, 240, new SeededRng(initial.world.rng_state)).newState;
    let single = initial;
    for (let tick = 0; tick < 240; tick += 1) {
      single = advance(single, 1, new SeededRng(single.world.rng_state)).newState;
    }

    for (const actor of whole.world.characters) {
      expect(actor.position).not.toEqual(startingPositions[actor.character_id]);
    }
    expect(single.world.characters.map((actor) => ({
      actor_id: actor.character_id,
      position: actor.position,
      current_action: actor.current_action,
    }))).toEqual(whole.world.characters.map((actor) => ({
      actor_id: actor.character_id,
      position: actor.position,
      current_action: actor.current_action,
    })));
    expect(eventsWithoutStateVersion(single.events)).toEqual(eventsWithoutStateVersion(whole.events));
    expect(worldHash(single.world)).toBe(worldHash(whole.world));
    expect(single.world.rng_state).toBe(whole.world.rng_state);
    expect(single.pendingDecisions).toEqual(whole.pendingDecisions);
    expect(single.runtime.planCompleteChains).toEqual(whole.runtime.planCompleteChains);
    expect(reservationAndHolderSnapshot(single)).toEqual(reservationAndHolderSnapshot(whole));
  });
});
