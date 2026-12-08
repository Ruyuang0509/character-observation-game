import { describe, expect, it } from "vitest";
import type { CommittedEvent, PersonaSetup, WorldState } from "@cog/contracts";

import {
  BUILT_IN_PERSONA_SETUP,
  CURRENT_RULESET_VERSION,
  SeededRng,
  advance,
  brushPastCharacter,
  canonicalJson,
  createBuiltInSample,
  createEngineState,
  createPersonaSetup,
  greetingStyleTail,
  isAwake,
  neutralPersonaSetup,
  personaContentHash,
  personaLevelMultiplier,
  personaScheduleShiftMinutes,
  personaSetupIssues,
  rebuildEntertainmentTolerance,
  routineScoreForTesting,
  selectAmbientLine,
  stateHash,
  withStateHash,
  type CanonicalJsonValue,
  type EngineState,
} from "../src/index.js";
import { recordEntertainmentCompletion } from "../src/entertainment.js";

function withoutStateVersion(events: readonly CommittedEvent[]): unknown[] {
  return events.map(({ state_version: _stateVersion, ...event }) => event);
}

function cloneFixture<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function personaState(
  setup: PersonaSetup = BUILT_IN_PERSONA_SETUP,
  tick = 1_080,
): EngineState {
  const base = createBuiltInSample("persona-unit-seed", "rs_m7.1", {
    startTick: tick,
    personaSetup: setup,
  });
  return withStateHash({
    ...base,
    world: {
      ...base.world,
      sim_tick: tick,
      characters: base.world.characters.map((actor) => actor.character_id === "chr_azhe"
        ? {
            ...actor,
            status: "active" as const,
            location_id: "loc_living",
            position: { x: 17, y: 10 },
            current_action: null,
          }
        : {
            ...actor,
            status: "active" as const,
            current_action: null,
          }) as WorldState["characters"],
    },
    pendingDecisions: [],
    runtime: { ...base.runtime, decisions: {}, inFlight: {}, awaitingReply: {} },
  });
}

function withParams(
  base: PersonaSetup,
  actorId: string,
  changes: Partial<PersonaSetup["packs"][number]["params"]>,
): PersonaSetup {
  const packs = base.packs.map((pack) => pack.character_id === actorId
    ? { ...pack, params: { ...pack.params, ...changes } }
    : pack) as PersonaSetup["packs"];
  const opening_hook = base.opening_hook;
  return {
    ...base,
    packs,
    content_hash: personaContentHash({ packs, opening_hook }),
  };
}

describe("rs_m7.1 persona setup and legacy isolation", () => {
  it("is current, seals approved built-in content, and hashes only packs plus hook", () => {
    expect(CURRENT_RULESET_VERSION).toBe("rs_m7.1");
    const state = createBuiltInSample("persona-content", "rs_m7.1");
    expect(state.personaSetup).toEqual(BUILT_IN_PERSONA_SETUP);
    expect(BUILT_IN_PERSONA_SETUP.packs.map((pack) => [
      pack.character_id,
      pack.pack_id,
      pack.pack_version,
      pack.for_profile_version,
    ])).toEqual([
      ["chr_xiaoqing", "pp_xq_v1", 1, 2],
      ["chr_azhe", "pp_az_v1", 1, 1],
      ["chr_wenwen", "pp_ww_v1", 1, 1],
    ]);
    expect(BUILT_IN_PERSONA_SETUP.opening_hook).toEqual({
      template_id: "env_package_arrives",
      due_within_ticks: 30,
    });
    expect(BUILT_IN_PERSONA_SETUP.content_hash).toBe(personaContentHash({
      packs: BUILT_IN_PERSONA_SETUP.packs,
      opening_hook: BUILT_IN_PERSONA_SETUP.opening_hook,
    }));
    expect(canonicalJson(BUILT_IN_PERSONA_SETUP as unknown as CanonicalJsonValue))
      .not.toContain("reasons");
  });

  it("never adds persona state to legacy runs and ignores an injected setup event-for-event", () => {
    const plain = createBuiltInSample("legacy-persona-ignore", "rs_m6.3");
    expect("personaSetup" in plain).toBe(false);
    expect("personaSeed" in plain).toBe(false);
    const injected = {
      ...plain,
      personaSetup: BUILT_IN_PERSONA_SETUP,
      personaSeed: "legacy-persona-ignore",
    } as EngineState;

    const expected = advance(plain, 240, new SeededRng(plain.world.rng_state)).newState;
    const actual = advance(injected, 240, new SeededRng(injected.world.rng_state)).newState;
    expect(withoutStateVersion(actual.events)).toEqual(withoutStateVersion(expected.events));
    expect(actual.world).toEqual(expected.world);
    expect(actual.world.state_hash).toBe(stateHash(actual.world));
    expect(actual.runtime).toEqual(expected.runtime);
  });

  it("keeps current at rs_m7.1 without silently selecting it for new engine states", () => {
    expect(CURRENT_RULESET_VERSION).toBe("rs_m7.1");
    expect(createBuiltInSample("implicit-ruleset").runtime.rulesetVersion).toBe("rs_m6.3");

    const source = createBuiltInSample("implicit-state-source", "rs_m6.3");
    const implicit = createEngineState({
      worldConfig: source.worldConfig,
      profiles: source.profiles,
      runId: "run_implicitruleset",
      seed: "implicit-state",
      characters: source.world.characters,
      itemHolders: Object.fromEntries(source.world.items.map((item) => [item.item_id, item.holder])),
    });
    expect(implicit.runtime.rulesetVersion).toBe("rs_m6.3");
    expect(implicit.personaSetup).toBeUndefined();
  });

  it("resolves roster packs independently from the world-specific opening hook", () => {
    const source = createBuiltInSample("custom-world-packs", "rs_m6.3");
    const custom = createEngineState({
      worldConfig: { ...source.worldConfig, world_id: "wld_same_roster_other_world" },
      profiles: source.profiles,
      runId: "run_customworldpacks",
      seed: "custom-world-packs",
      characters: source.world.characters,
      itemHolders: Object.fromEntries(source.world.items.map((item) => [item.item_id, item.holder])),
      rulesetVersion: "rs_m7.1",
    });
    expect(custom.personaSetup?.packs.map((pack) => pack.character_id)).toEqual([
      "chr_xiaoqing",
      "chr_azhe",
      "chr_wenwen",
    ]);
    expect(custom.personaSetup?.opening_hook).toBeNull();
  });

  it("keeps the built-in opening hook when a fourth valid character joins the roster", () => {
    const source = createBuiltInSample("built-in-fourth-character", "rs_m6.3");
    const guestProfile = {
      ...cloneFixture(source.profiles[2]!),
      character_id: "chr_guest",
      name: "訪客",
    };
    const guestCharacter = {
      ...cloneFixture(source.world.characters[2]!),
      character_id: "chr_guest",
      position: { x: 13, y: 4 },
      inventory: [],
    };
    const state = createEngineState({
      worldConfig: source.worldConfig,
      profiles: [...source.profiles, guestProfile],
      runId: "run_builtinwithguest",
      seed: "built-in-fourth-character",
      characters: [...source.world.characters, guestCharacter] as WorldState["characters"],
      itemHolders: Object.fromEntries(source.world.items.map((item) => [item.item_id, item.holder])),
      rulesetVersion: "rs_m7.1",
    });

    expect(state.personaSetup?.packs.map((pack) => pack.character_id)).toEqual([
      "chr_xiaoqing",
      "chr_azhe",
      "chr_wenwen",
    ]);
    expect(state.personaSetup?.opening_hook).toEqual(BUILT_IN_PERSONA_SETUP.opening_hook);
    const progressed = advance(state, 30, new SeededRng(state.world.rng_state)).newState;
    expect(progressed.events.filter((event) =>
      event.type === "environment_event" &&
      event.payload["template_id"] === "env_package_arrives" &&
      event.payload["phase"] === undefined)).toHaveLength(1);
  });
});

describe("persona routine parameters", () => {
  it("applies schedule, need, entertainment, personal, and sociability multipliers in order", () => {
    const neutral = personaState(neutralPersonaSetup(BUILT_IN_PERSONA_SETUP), 1_260);
    const neutralScore = routineScoreForTesting(
      neutral,
      "chr_wenwen",
      "obj_tv",
      "aff_watch_tv",
    );
    expect(neutralScore).toBeGreaterThan(0);

    const funWeighted = personaState(withParams(neutral.personaSetup!, "chr_wenwen", {
      need_weight: { hunger: 0, energy: 0, social: 0, fun: 2 },
    }), 1_260);
    expect(routineScoreForTesting(funWeighted, "chr_wenwen", "obj_tv", "aff_watch_tv"))
      .toBeGreaterThan(neutralScore!);

    const tvWeighted = personaState(withParams(neutral.personaSetup!, "chr_wenwen", {
      entertainment_pref: { watch_tv: 2, desk_work: 0, watch_rain: 0 },
    }), 1_260);
    expect(routineScoreForTesting(tvWeighted, "chr_wenwen", "obj_tv", "aff_watch_tv"))
      .toBeGreaterThan(neutralScore!);

    const sociable = personaState(withParams(neutral.personaSetup!, "chr_wenwen", {
      sociability: 2,
    }), 1_260);
    const solitary = personaState(withParams(neutral.personaSetup!, "chr_wenwen", {
      sociability: -2,
    }), 1_260);
    expect(routineScoreForTesting(sociable, "chr_wenwen", "obj_tv", "aff_watch_tv"))
      .toBeGreaterThan(neutralScore!);
    expect(routineScoreForTesting(solitary, "chr_wenwen", "obj_tv", "aff_watch_tv"))
      .toBeLessThan(neutralScore!);

    const eveningNeutral = personaState(neutralPersonaSetup(BUILT_IN_PERSONA_SETUP), 1_080);
    const eveningScore = routineScoreForTesting(
      eveningNeutral,
      "chr_wenwen",
      "obj_tv",
      "aff_watch_tv",
    );
    const nightOwl = personaState(withParams(eveningNeutral.personaSetup!, "chr_wenwen", {
      schedule_shift: 2,
    }), 1_080);
    expect(routineScoreForTesting(nightOwl, "chr_wenwen", "obj_tv", "aff_watch_tv"))
      .toBeLessThan(eveningScore!);
  });

  it("uses the same boredom-scaled fixed-point gain for live-compatible rebuilds", () => {
    const setup = withParams(neutralPersonaSetup(BUILT_IN_PERSONA_SETUP), "chr_xiaoqing", {
      boredom_rate: 2,
    });
    const event = {
      event_id: "evt_000001",
      run_id: "run_builtinsample",
      seq: 1,
      state_version: 1,
      tick: 100,
      type: "action_completed",
      actor_id: "chr_xiaoqing",
      payload: {
        payload_version: "action_completed.m6e.v1",
        action_type: "interact_with",
        target_id: "obj_tv",
        entertainment_kind: "watch_tv",
        actual_fun_reduction: 40,
      },
      source: "rule",
      decision_id: null,
      proposal_id: null,
      cause_event_ids: [],
      perceived_by: [],
      log_text: "完成。",
    } as CommittedEvent;
    const rebuilt = rebuildEntertainmentTolerance([event], 100, setup, "rs_m7.1");
    expect(rebuilt.chr_xiaoqing?.watch_tv?.valueFixed).toBe(600);
    expect(rebuildEntertainmentTolerance([event], 100, setup, "rs_m6.3")
      .chr_xiaoqing?.watch_tv?.valueFixed).toBe(400);

    const live = personaState(setup, 100) as EngineState & {
      runtime: EngineState["runtime"] & { entertainmentTolerance: Record<string, unknown> };
    };
    recordEntertainmentCompletion(live as never, "chr_xiaoqing", "watch_tv", 40);
    expect(live.runtime.entertainmentTolerance).toEqual(rebuilt);
  });

  it("pins every level multiplier and positive night-owl shift", () => {
    expect([-2, -1, 0, 1, 2].map(personaLevelMultiplier)).toEqual([0.6, 0.8, 1, 1.25, 1.5]);
    expect([-2, -1, 0, 1, 2].map(personaScheduleShiftMinutes))
      .toEqual([-120, -60, 0, 60, 120]);
  });

  it("moves each need and entertainment contribution in the intended direction", () => {
    const neutral = neutralPersonaSetup(BUILT_IN_PERSONA_SETUP);
    const cases = [
      ["hunger", "obj_fridge", "aff_get_snack"],
      ["energy", "obj_sofa", "aff_sit"],
      ["social", "obj_rain_window", "aff_watch_rain"],
      ["fun", "obj_tv", "aff_watch_tv"],
    ] as const;
    for (const [need, objectId, affordanceId] of cases) {
      const lowParams = { hunger: 0, energy: 0, social: 0, fun: 0, [need]: -2 };
      const highParams = { hunger: 0, energy: 0, social: 0, fun: 0, [need]: 2 };
      const low = personaState(withParams(neutral, "chr_wenwen", { need_weight: lowParams }), 1_080);
      const high = personaState(withParams(neutral, "chr_wenwen", { need_weight: highParams }), 1_080);
      expect(routineScoreForTesting(high, "chr_wenwen", objectId, affordanceId))
        .toBeGreaterThan(routineScoreForTesting(low, "chr_wenwen", objectId, affordanceId)!);
    }

    const entertainment = [
      ["watch_tv", "obj_tv", "aff_watch_tv"],
      ["desk_work", "obj_desk_wenwen", "aff_work_wenwen"],
      ["watch_rain", "obj_rain_window", "aff_watch_rain"],
    ] as const;
    for (const [kind, objectId, affordanceId] of entertainment) {
      const lowPrefs = { watch_tv: 0, desk_work: 0, watch_rain: 0, [kind]: -2 };
      const highPrefs = { watch_tv: 0, desk_work: 0, watch_rain: 0, [kind]: 2 };
      const low = personaState(withParams(neutral, "chr_wenwen", { entertainment_pref: lowPrefs }), 1_080);
      const high = personaState(withParams(neutral, "chr_wenwen", { entertainment_pref: highPrefs }), 1_080);
      expect(routineScoreForTesting(high, "chr_wenwen", objectId, affordanceId))
        .toBeGreaterThan(routineScoreForTesting(low, "chr_wenwen", objectId, affordanceId)!);
    }
  });
});

describe("ambient reactions and opening hook", () => {
  it("treats an active character's ongoing bed action as asleep", () => {
    const state = personaState();
    const wenwen = state.world.characters.find((actor) => actor.character_id === "chr_wenwen");
    expect(wenwen).toBeDefined();
    if (wenwen === undefined) return;
    expect(isAwake({
      ...wenwen,
      status: "active",
      current_action: {
        action_type: "interact_with",
        target_id: "obj_bed_wenwen",
        affordance_id: "aff_sleep_wenwen",
        path: [{ ...wenwen.position }],
        started_tick: state.world.sim_tick,
        end_tick: state.world.sim_tick + 120,
        interruptible: false,
        started_event_id: "evt_000001",
      },
    })).toBe(false);
  });

  it("emits arrival and departure slots only after an actual location transition", () => {
    const base = personaState();
    const started = (path: readonly { x: number; y: number }[], seq = 1): CommittedEvent => ({
      event_id: "evt_" + String(seq).padStart(6, "0"),
      run_id: base.world.run_id,
      seq,
      state_version: seq,
      tick: base.world.sim_tick,
      type: "action_started",
      actor_id: "chr_azhe",
      payload: {
        action_type: "move_to",
        target_id: "loc_living",
        path,
        end_tick: base.world.sim_tick + 1,
        reserved_object_ids: [],
      },
      source: "rule",
      decision_id: null,
      proposal_id: null,
      cause_event_ids: [],
      perceived_by: [],
      log_text: "移動。",
    });
    const completed = (causeId: string, seq = 2): CommittedEvent => ({
      event_id: "evt_" + String(seq).padStart(6, "0"),
      run_id: base.world.run_id,
      seq,
      state_version: seq,
      tick: base.world.sim_tick,
      type: "action_completed",
      actor_id: "chr_azhe",
      payload: { action_type: "move_to", target_id: "loc_living" },
      source: "rule",
      decision_id: null,
      proposal_id: null,
      cause_event_ids: [causeId],
      perceived_by: [],
      log_text: "抵達。",
    });
    const input = {
      actorId: "chr_xiaoqing",
      path: [{ x: 13, y: 9 }],
      output: { action_type: "wait" as const, target_id: "chr_xiaoqing", affordance_id: "none" },
      routine: false,
    };
    const placeAzhe = (state: EngineState, locationId: string, position: { x: number; y: number }) => ({
      ...state,
      world: {
        ...state.world,
        characters: state.world.characters.map((actor) => actor.character_id === "chr_xiaoqing"
          ? { ...actor, location_id: "loc_living", position: { x: 13, y: 9 }, current_action: null }
          : actor.character_id === "chr_azhe"
            ? { ...actor, location_id: locationId, position, current_action: null }
            : { ...actor, status: "away" as const, current_action: null }) as WorldState["characters"],
      },
    });

    const sameRoomStart = started([{ x: 13, y: 9 }, { x: 14, y: 9 }]);
    const sameRoom = placeAzhe({
      ...base,
      events: [sameRoomStart, completed(sameRoomStart.event_id)],
    }, "loc_living", { x: 14, y: 9 });
    expect(selectAmbientLine(sameRoom, input)).toBeUndefined();

    const leavingStart = started([{ x: 13, y: 9 }, { x: 6, y: 9 }]);
    const notLeftYet = placeAzhe({ ...base, events: [leavingStart] }, "loc_living", { x: 13, y: 9 });
    expect(selectAmbientLine(notLeftYet, input)).toBeUndefined();

    const left = placeAzhe({
      ...base,
      events: [leavingStart, completed(leavingStart.event_id)],
    }, "loc_kitchen", { x: 6, y: 9 });
    expect(selectAmbientLine(left, input)?.slot).toBe("someone_left");

    const arrivingStart = started([{ x: 6, y: 9 }, { x: 13, y: 9 }]);
    const arrived = placeAzhe({
      ...base,
      events: [arrivingStart, completed(arrivingStart.event_id)],
    }, "loc_living", { x: 13, y: 9 });
    expect(selectAmbientLine(arrived, input)?.slot).toBe("came_home");
  });

  it("substitutes names literally and enforces the resolved limit in Unicode code points", () => {
    const packs = JSON.parse(JSON.stringify(
      BUILT_IN_PERSONA_SETUP.packs,
    )) as PersonaSetup["packs"];
    const xiaoqing = packs.find((pack) => pack.character_id === "chr_xiaoqing");
    expect(xiaoqing).toBeDefined();
    if (xiaoqing === undefined) return;
    xiaoqing.reactions.brush_past_familiar = xiaoqing.reactions.brush_past_familiar.map((line) => ({
      ...line,
      text: "看向{name}",
    })) as typeof xiaoqing.reactions.brush_past_familiar;
    const setup = createPersonaSetup(packs, BUILT_IN_PERSONA_SETUP.opening_hook);
    const input = {
      actorId: "chr_xiaoqing",
      path: [{ x: 16, y: 9 }, { x: 16, y: 10 }, { x: 16, y: 11 }],
      output: { action_type: "move_to" as const, target_id: "loc_living", affordance_id: "none" },
      routine: true,
    };
    const named = (name: string): EngineState => {
      const state = personaState(setup);
      return {
        ...state,
        profiles: state.profiles.map((profile) => profile.character_id === "chr_azhe"
          ? { ...profile, name }
          : profile),
      };
    };
    expect(selectAmbientLine(named("$&"), input)?.text).toBe("看向$&");
    const astralName = "😀".repeat(31);
    expect(selectAmbientLine(named(astralName), input)?.text).toBe("看向" + astralName);
  });

  it("selects ambient text without changing rng state and omits it from log text", () => {
    const state = personaState();
    const rngBefore = state.world.rng_state;
    const line = selectAmbientLine(state, {
      actorId: "chr_xiaoqing",
      path: [{ x: 16, y: 9 }, { x: 16, y: 10 }, { x: 16, y: 11 }],
      output: { action_type: "move_to", target_id: "loc_living", affordance_id: "none" },
      routine: true,
    });
    expect(line?.slot).toBe("brush_past_familiar");
    expect(line?.text.length).toBeGreaterThan(0);
    expect(line?.text).not.toContain("{name}");
    expect(state.world.rng_state).toBe(rngBefore);

    const progressed = advance(state, 1, new SeededRng(state.world.rng_state));
    for (const event of progressed.events.filter((entry) =>
      entry.type === "action_started" && entry.payload["ambient_line"] !== undefined)) {
      const ambient = event.payload["ambient_line"] as { text: string };
      expect(event.log_text).not.toContain(ambient.text);
    }
  });

  it("uses the first physical brush and requires a real shared-table companion", () => {
    const base = personaState();
    const brushState = {
      ...base,
      world: {
        ...base.world,
        characters: base.world.characters.map((character) => ({
          ...character,
          status: "active" as const,
          current_action: null,
          position: character.character_id === "chr_wenwen"
            ? { x: 1, y: 0 }
            : character.character_id === "chr_azhe"
              ? { x: 3, y: 0 }
              : { x: 0, y: 1 },
        })) as WorldState["characters"],
      },
    };
    expect(brushPastCharacter(brushState, "chr_xiaoqing", [
      { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 },
    ])?.character_id).toBe("chr_wenwen");

    const atTable = {
      ...base,
      world: {
        ...base.world,
        characters: base.world.characters.map((character) => ({
          ...character,
          status: "active" as const,
          location_id: "loc_kitchen",
          position: character.character_id === "chr_xiaoqing" ? { x: 8, y: 10 } : { x: 6, y: 10 },
          current_action: null,
        })) as WorldState["characters"],
      },
    };
    const input = {
      actorId: "chr_xiaoqing",
      path: [{ x: 8, y: 10 }],
      output: {
        action_type: "interact_with" as const,
        target_id: "obj_dining_table",
        affordance_id: "aff_share_table",
      },
      routine: true,
    };
    expect(selectAmbientLine(atTable, input)).toBeUndefined();
    const sharing = {
      ...atTable,
      world: {
        ...atTable.world,
        characters: atTable.world.characters.map((character) => character.character_id !== "chr_azhe"
          ? character
          : {
              ...character,
              current_action: {
                action_type: "interact_with" as const,
                target_id: "obj_dining_table",
                affordance_id: "aff_share_table",
                path: [{ ...character.position }],
                started_tick: 1_079,
                end_tick: 1_100,
                interruptible: true,
                started_event_id: "evt_000001",
              },
            }) as WorldState["characters"],
      },
    };
    expect(selectAmbientLine(sharing, input)?.slot).toBe("same_table_familiar");
  });

  it("rebuilds repeat and cooldown eligibility from serialized committed events", () => {
    const base = personaState();
    const lineIds = ["rl_xq_04", "rl_xq_05", "rl_xq_06", "rl_xq_04", "rl_xq_05"];
    const events = lineIds.map((lineId, index) => ({
      event_id: "evt_" + String(index + 1).padStart(6, "0"),
      run_id: base.world.run_id,
      seq: index + 1,
      state_version: index + 1,
      tick: 1_075 + index,
      type: "action_started",
      actor_id: "chr_xiaoqing",
      payload: {
        action_type: "move_to",
        target_id: "loc_living",
        end_tick: 1_100,
        path: [],
        reserved_object_ids: [],
        ambient_line: { line_id: lineId, slot: "brush_past_familiar", text: "已使用" },
      },
      source: "rule",
      decision_id: null,
      proposal_id: null,
      cause_event_ids: [],
      perceived_by: [],
      log_text: "開始移動。",
    })) as CommittedEvent[];
    const loaded = JSON.parse(JSON.stringify({
      ...base,
      events,
      world: { ...base.world, last_event_seq: 5, sim_tick: 1_080 },
    })) as EngineState;
    const input = {
      actorId: "chr_xiaoqing",
      path: [{ x: 16, y: 9 }, { x: 16, y: 10 }, { x: 16, y: 11 }],
      output: { action_type: "move_to" as const, target_id: "loc_living", affordance_id: "none" },
      routine: true,
    };
    expect(selectAmbientLine(loaded, input)).toBeUndefined();
    const reusable = {
      ...loaded,
      world: { ...loaded.world, sim_tick: 1_257 },
    };
    expect(selectAmbientLine(reusable, input)?.line_id).toBe("rl_xq_06");
  });

  it("uses distinct greeting templates and rejects Unicode quote templates", () => {
    const state = personaState();
    expect(new Set([
      greetingStyleTail(state, "chr_xiaoqing", "chr_azhe"),
      greetingStyleTail(state, "chr_azhe", "chr_xiaoqing"),
      greetingStyleTail(state, "chr_wenwen", "chr_azhe"),
    ]).size).toBe(3);

    const packs = JSON.parse(JSON.stringify(BUILT_IN_PERSONA_SETUP.packs)) as PersonaSetup["packs"];
    packs[0]!.reactions.alone[0]!.text = "「不合法」";
    const invalid = createPersonaSetup(packs, BUILT_IN_PERSONA_SETUP.opening_hook);
    expect(personaSetupIssues(invalid, {
      profiles: state.profiles,
      worldConfig: state.worldConfig,
    }).some((issue) => issue.detail.includes("forbidden"))).toBe(true);
  });

  it("fires the sealed opening hook once within 30 ticks and never refires after reload", () => {
    const initial = createBuiltInSample("opening-hook", "rs_m7.1");
    const progressed = advance(initial, 30, new SeededRng(initial.world.rng_state)).newState;
    const hooks = progressed.events.filter((event) =>
      event.type === "environment_event" &&
      event.payload["template_id"] === "env_package_arrives" &&
      event.payload["phase"] === undefined);
    expect(hooks).toHaveLength(1);
    expect(hooks[0]!.tick).toBeLessThanOrEqual(initial.world.sim_tick + 30);

    const loaded = JSON.parse(JSON.stringify(progressed)) as EngineState;
    const continued = advance(loaded, 60, new SeededRng(loaded.world.rng_state)).newState;
    expect(continued.events.filter((event) =>
      event.type === "environment_event" &&
      event.payload["template_id"] === "env_package_arrives" &&
      event.payload["phase"] === undefined)).toHaveLength(1);
  });

  it("keeps a non-package waiting hook on its committed template, location, and delivery cooldown", () => {
    const template = {
      template_id: "env_bathroom_ping",
      label: "浴室傳來聲響",
      weight: 1,
      cooldown_ticks: 90,
      location_id: "loc_bathroom",
    };
    const setup = createPersonaSetup(BUILT_IN_PERSONA_SETUP.packs, {
      template_id: template.template_id,
      due_within_ticks: 30,
    });
    const base = createBuiltInSample("non-package-hook", "rs_m7.1", { personaSetup: setup });
    const empty = withStateHash({
      ...base,
      worldConfig: {
        ...base.worldConfig,
        event_deck: [...base.worldConfig.event_deck, template],
      },
      world: {
        ...base.world,
        characters: base.world.characters.map((actor) => ({
          ...actor,
          status: "away" as const,
          current_action: null,
        })) as WorldState["characters"],
      },
    });
    const delivered = advance(empty, 1, new SeededRng(empty.world.rng_state)).newState;
    const source = delivered.events.find((event) =>
      event.type === "environment_event" &&
      event.payload["template_id"] === template.template_id &&
      event.payload["phase"] === undefined);
    expect(source).toBeDefined();
    const deadline = delivered.world.environment.next_director_tick;
    expect(deadline).toBe((source?.tick ?? 0) + template.cooldown_ticks);

    const discovered = withStateHash({
      ...delivered,
      world: {
        ...delivered.world,
        characters: delivered.world.characters.map((actor) => actor.character_id === "chr_xiaoqing"
          ? {
              ...actor,
              status: "active" as const,
              location_id: "loc_bathroom",
              position: { x: 17, y: 1 },
              current_action: null,
            }
          : actor) as WorldState["characters"],
      },
    });
    const noticed = advance(discovered, 1, new SeededRng(discovered.world.rng_state)).newState;
    const notice = noticed.events.find((event) => event.payload["phase"] === "noticed");
    expect(notice).toMatchObject({
      payload: {
        template_id: template.template_id,
        kind: template.template_id,
        location_id: "loc_bathroom",
      },
      cause_event_ids: [source?.event_id],
      perceived_by: ["chr_xiaoqing"],
    });
    expect(noticed.world.environment.next_director_tick).toBe(deadline);
  });

  it("is deterministic across whole, single, irregular, and serialized segments", () => {
    const run = (chunks: readonly number[], serializeAt = -1): EngineState => {
      let state = createBuiltInSample("persona-segmentation", "rs_m7.1");
      for (const [index, ticks] of chunks.entries()) {
        state = advance(state, ticks, new SeededRng(state.world.rng_state)).newState;
        if (index === serializeAt) state = JSON.parse(JSON.stringify(state)) as EngineState;
      }
      return state;
    };
    const whole = run([120]);
    for (const candidate of [
      run(Array.from({ length: 120 }, () => 1)),
      run([7, 19, 1, 43, 50]),
      run([53, 67], 0),
    ]) {
      expect(withoutStateVersion(candidate.events)).toEqual(withoutStateVersion(whole.events));
      const comparableWorld = (state: EngineState): unknown => {
        const {
          state_version: _stateVersion,
          state_hash: _stateHash,
          ...world
        } = state.world;
        return world;
      };
      expect(comparableWorld(candidate)).toEqual(comparableWorld(whole));
      expect(candidate.world.rng_state).toBe(whole.world.rng_state);
      expect(candidate.pendingDecisions).toEqual(whole.pendingDecisions);
      expect(candidate.runtime.inFlight).toEqual(whole.runtime.inFlight);
    }
  });

});
