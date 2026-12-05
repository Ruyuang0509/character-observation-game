import { describe, expect, it } from "vitest";

import {
  SeededRng,
  advance,
  apply,
  buildDecisionContext,
  computeReadSet,
  createBuiltInSample,
  isReadSetStale,
  selectMemories,
  withStateHash,
  type CharacterState,
  type CurrentAction,
  type EngineState,
  type InFlightAction,
  type Memory,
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

function moveOthersAway(state: EngineState): EngineState {
  return withStateHash({
    ...state,
    world: {
      ...state.world,
      characters: state.world.characters.map((entry) => {
        if (entry.character_id === "chr_azhe") return { ...entry, location_id: "loc_living", position: { x: 13, y: 8 } };
        if (entry.character_id === "chr_wenwen") return { ...entry, location_id: "loc_room_wenwen", position: { x: 12, y: 3 } };
        return entry;
      }) as WorldState["characters"],
    },
  });
}

describe("perception, knowledge, and memories", () => {
  it("creates sec_ate_pudding only for an actor who consumes the owned pudding alone", () => {
    const held = giveItem(moveOthersAway(kitchenState()), "chr_xiaoqing", "itm_pudding");
    const decision = issue(held);
    const committed = apply(
      decision.state,
      proposal(decision.context, outputFor("use_item")),
      new SeededRng("secret"),
    );
    expect(committed.ok).toBe(true);
    if (!committed.ok) return;
    const completed = advance(committed.newState, 1, new SeededRng("secret-advance"));
    const knowers = completed.newState.world.knowledge
      .filter((entry) => entry.fact_id === "sec_ate_pudding")
      .map((entry) => entry.character_id);
    expect(knowers).toEqual(["chr_xiaoqing"]);
    const secretEvent = completed.events.find((event) =>
      event.type === "knowledge_gained" && event.payload["fact_id"] === "sec_ate_pudding");
    expect(secretEvent?.perceived_by).toEqual(["chr_xiaoqing"]);
  });

  it("does not create a secret with a witness and writes the witness observation", () => {
    const base = kitchenState();
    const witnessed = {
      ...base,
      world: {
        ...base.world,
        characters: base.world.characters.map((entry) =>
          entry.character_id === "chr_azhe"
            ? { ...entry, location_id: "loc_living", position: { x: 13, y: 8 } }
            : entry) as WorldState["characters"],
      },
    };
    const held = giveItem(witnessed, "chr_xiaoqing", "itm_pudding");
    const decision = issue(held);
    const committed = apply(decision.state, proposal(decision.context, outputFor("use_item")), new SeededRng("witness"));
    expect(committed.ok).toBe(true);
    if (!committed.ok) return;
    const completed = advance(committed.newState, 1, new SeededRng("witness-advance"));
    expect(completed.newState.world.knowledge.some((entry) => entry.fact_id === "sec_ate_pudding")).toBe(false);
    expect(completed.newState.memories.some((memory) =>
      memory.owner_id === "chr_wenwen" &&
      memory.epistemic === "witnessed" &&
      memory.source_event_ids.some((id) => completed.events.some((event) => event.event_id === id && event.type === "action_completed"))))
      .toBe(true);
  });

  it("shares a known fact as told knowledge and hearsay", () => {
    const base = kitchenState();
    const knowing = {
      ...base,
      world: {
        ...base.world,
        knowledge: [...base.world.knowledge, {
          character_id: "chr_xiaoqing",
          fact_id: "sec_ate_pudding",
          via: "witnessed" as const,
          event_id: null,
        }],
      },
      runtime: {
        ...base.runtime,
        factTexts: { ...base.runtime.factTexts, sec_ate_pudding: "小晴吃掉了布丁。" },
      },
    };
    const decision = issue(knowing);
    const output = outputFor("talk_to", { share_fact_id: "sec_ate_pudding" });
    const result = apply(decision.state, proposal(decision.context, output), new SeededRng("share"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.newState.world.knowledge).toContainEqual(expect.objectContaining({
      character_id: "chr_azhe",
      fact_id: "sec_ate_pudding",
      via: "told",
    }));
    expect(result.newState.memories).toContainEqual(expect.objectContaining({
      owner_id: "chr_azhe",
      epistemic: "hearsay",
    }));
  });

  it("rejects share_fact_id when the speaker does not know the fact", () => {
    const decision = issue(kitchenState());
    const result = apply(
      decision.state,
      proposal(decision.context, outputFor("talk_to", { share_fact_id: "sec_ate_pudding" })),
      new SeededRng("unknown-fact"),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.violations[0]?.code).toBe("FACT_NOT_KNOWN");
  });

  it("selects at most 12 memories ordered by the 5.5 score", () => {
    const memories: Memory[] = Array.from({ length: 15 }, (_, index) => ({
      memory_id: "mem_" + String(index).padStart(2, "0"),
      owner_id: "chr_xiaoqing",
      kind: "observation",
      epistemic: "witnessed",
      text: "記憶 " + index,
      importance: index === 0 ? 10 : index % 10,
      created_tick: 100 + index,
      source_event_ids: ["evt_" + String(index).padStart(6, "0")],
      about_ids: (index % 3 === 0 ? ["chr_azhe"] : []) as Memory["about_ids"],
      derived: false,
    }));
    const selected = selectMemories(memories, { currentTick: 200, relevantIds: ["chr_azhe"] });
    expect(selected).toHaveLength(12);
    const scores = selected.map((memory) => {
      const elapsed = 200 - memory.created_tick;
      const relevance = (memory.about_ids as readonly string[]).includes("chr_azhe") ? 1 : 0;
      return 0.995 ** elapsed + memory.importance / 10 + 1.5 * relevance;
    });
    expect(scores).toEqual([...scores].sort((left, right) => right - left));
    expect(selected[0]?.about_ids).toContain("chr_azhe");
  });
});

describe("relationships and interruption", () => {
  it("changes relationships only through reason-coded rule events with bounded deltas", () => {
    const decision = issue(kitchenState());
    const output = outputFor("talk_to", {
      tone: "apologetic",
      appraisal: { target_id: "chr_azhe", feeling: "warmer" },
    });
    const result = apply(decision.state, proposal(decision.context, output), new SeededRng("relationship"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const events = result.events.filter((event) => event.type === "relationship_changed");
    expect(events.length).toBeGreaterThanOrEqual(2);
    for (const event of events) {
      expect(event.payload["reason_code"]).toMatch(/^rr_/u);
      const delta = event.payload["delta"] as Record<string, number>;
      expect(Object.values(delta).every((value) => Math.abs(value) <= 10)).toBe(true);
      expect(event.perceived_by).toEqual([]);
    }
  });

  it("interrupts an interruptible target, releases its object, and schedules interrupted", () => {
    const base = kitchenState();
    const current: CurrentAction = {
      action_type: "interact_with", target_id: "obj_stove", affordance_id: "aff_cook",
      path: [{ x: 9, y: 9 }, { x: 9, y: 10 }, { x: 9, y: 11 }, { x: 8, y: 11 }, { x: 7, y: 11 }, { x: 6, y: 11 }], started_tick: 1075, end_tick: 1090,
      interruptible: true, started_event_id: "evt_existing",
    };
    const output = outputFor("interact_with");
    const inFlight: InFlightAction = {
      output, proposalId: null, decisionId: null, source: "rule",
      destination: { x: 6, y: 11 }, targetLocationId: "loc_kitchen",
      reservedObjectIds: ["obj_stove"], itemOwnerAtStart: null, pathIndex: 0,
    };
    const working = {
      ...base,
      world: {
        ...base.world,
        characters: base.world.characters.map((entry) =>
          entry.character_id === "chr_azhe" ? { ...entry, current_action: current } : entry) as WorldState["characters"],
        objects: base.world.objects.map((object) =>
          object.object_id === "obj_stove"
            ? { ...object, occupied_by: ["chr_azhe"] as typeof object.occupied_by }
            : object),
      },
      runtime: { ...base.runtime, inFlight: { chr_azhe: inFlight } },
    };
    const decision = issue(working);
    const result = apply(decision.state, proposal(decision.context, outputFor("talk_to")), new SeededRng("interrupt"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.events.some((event) => event.type === "action_interrupted" && event.actor_id === "chr_azhe")).toBe(true);
    expect(result.newState.world.objects.find((object) => object.object_id === "obj_stove")?.occupied_by).not.toContain("chr_azhe");
    expect(result.newState.pendingDecisions).toContainEqual(expect.objectContaining({
      actor_id: "chr_azhe",
      reason: "interrupted",
    }));
  });

  it("records the call but does not interrupt an uninterruptible target", () => {
    const base = kitchenState();
    const current: CurrentAction = {
      action_type: "wait", target_id: "none", started_tick: 1075, end_tick: 1110,
      interruptible: false, started_event_id: "evt_sleep",
    };
    const working = {
      ...base,
      world: {
        ...base.world,
        characters: base.world.characters.map((entry) =>
          entry.character_id === "chr_azhe" ? { ...entry, current_action: current } : entry) as WorldState["characters"],
      },
    };
    const decision = issue(working);
    const result = apply(decision.state, proposal(decision.context, outputFor("talk_to")), new SeededRng("no-interrupt"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.events.some((event) => event.type === "utterance")).toBe(true);
    expect(result.events.some((event) => event.type === "action_interrupted" && event.actor_id === "chr_azhe")).toBe(false);
    expect(character(result.newState, "chr_azhe").current_action?.started_event_id).toBe("evt_sleep");
  });
});

describe("time, routine scheduling, reservations, and read sets", () => {
  it("keeps bystanders out while tracking actor, local objects, inventory, and conversation", () => {
    const held = giveItem(kitchenState(), "chr_xiaoqing", "itm_pudding");
    const contextual = withStateHash({
      ...held,
      world: {
        ...held.world,
        characters: held.world.characters.map((character) =>
          character.character_id === "chr_xiaoqing"
            ? { ...character, conversation_id: "cnv_readset" }
            : character) as WorldState["characters"],
        conversations: [{
          conversation_id: "cnv_readset",
          participant_ids: ["chr_xiaoqing", "chr_azhe"],
          location_id: "loc_kitchen",
          started_tick: held.world.sim_tick,
          turn_count: 2,
          last_speaker_id: "chr_azhe",
          status: "open",
        }] as WorldState["conversations"],
      },
    });
    const context = buildDecisionContext(contextual, {
      actorId: "chr_xiaoqing",
      decisionId: "dec_readset0001",
      turnId: 1,
      leaseExpiresAt: "2030-01-01T00:00:00Z",
      trigger: {
        actor_id: "chr_xiaoqing",
        reason: "perceived_event",
        source_event_id: "evt_900006",
        not_before_tick: contextual.world.sim_tick,
      },
    });

    expect(context.read_set).toMatchObject({
      chr_xiaoqing: 1,
      obj_stove: 1,
      obj_fridge: 1,
      itm_pudding: 1,
      cnv_readset: 1, // structure_version, not turn_count (spec 5.8)
    });
    expect(context.read_set).not.toHaveProperty("chr_azhe");
    expect(context.read_set).not.toHaveProperty("chr_wenwen");
  });

  it("starts a rules-only routine for every initially free built-in character", () => {
    const base = createBuiltInSample("initial-idle");
    const progressed = advance(base, 2, new SeededRng("initial-idle-advance"));

    for (const actor of base.world.characters) {
      const hasRuleRoutine = progressed.events.some((event) =>
        event.type === "action_started" && event.actor_id === actor.character_id && event.source === "rule");
      expect(hasRuleRoutine).toBe(true);
    }
    expect(progressed.newState.pendingDecisions.some((pending) => pending.reason === "idle")).toBe(false);
  });

  it("protects dramatic work and open leases without creating idle decisions", () => {
    const base = createBuiltInSample("idle-dedup");
    const withPending = withStateHash({
      ...base,
      pendingDecisions: [{
        actor_id: "chr_xiaoqing",
        reason: "perceived_event" as const,
        source_event_id: "evt_900007",
        not_before_tick: base.world.sim_tick,
      }],
    });
    const leased = issue(withPending, "chr_azhe").state;
    const once = advance(leased, 2, new SeededRng("idle-dedup-once"));
    const twice = advance(once.newState, 2, new SeededRng("idle-dedup-twice"));

    expect(twice.newState.pendingDecisions.filter((pending) =>
      pending.actor_id === "chr_xiaoqing")).toHaveLength(1);
    expect(Object.values(twice.newState.runtime.decisions).some((decision) =>
      decision.actorId === "chr_azhe")).toBe(true);
    expect(twice.newState.events.some((event) =>
      event.type === "action_started" && event.actor_id === "chr_wenwen" && event.source === "rule")).toBe(true);
    expect(twice.newState.pendingDecisions.some((pending) => pending.reason === "idle")).toBe(false);
  });

  it("starts a rule routine regardless of the last model-decision tick", () => {
    const base = createBuiltInSample("initial-idle-cooldown");
    const cooling = withStateHash({
      ...base,
      world: {
        ...base.world,
        characters: base.world.characters.map((entry) =>
          entry.character_id === "chr_xiaoqing"
            ? entry
            : { ...entry, status: "asleep" as const }) as WorldState["characters"],
      },
      runtime: {
        ...base.runtime,
        lastModelDecisionTick: { chr_xiaoqing: base.world.sim_tick },
      },
    });
    const progressed = advance(cooling, 2, new SeededRng("initial-idle-cooldown-advance"));

    expect(progressed.events).toContainEqual(expect.objectContaining({
      type: "action_started",
      actor_id: "chr_xiaoqing",
      source: "rule",
    }));
    expect(progressed.newState.pendingDecisions.some((pending) =>
      pending.actor_id === "chr_xiaoqing")).toBe(false);
  });

  it("advances one game-minute tick and schedules an urgent need through rules", () => {
    const base = kitchenState();
    const urgent = withStateHash({
      ...base,
      world: {
        ...base.world,
        characters: base.world.characters.map((entry) =>
          entry.character_id === "chr_xiaoqing"
            ? { ...entry, needs: { ...entry.needs, hunger: 90 } }
            : entry) as WorldState["characters"],
      },
    });
    const result = advance(urgent, 1, new SeededRng("routine"));
    expect(result.newState.world.sim_tick).toBe(urgent.world.sim_tick + 1);
    expect(result.events).toContainEqual(expect.objectContaining({
      type: "action_started",
      source: "rule",
      actor_id: "chr_xiaoqing",
    }));
    expect(result.newState.pendingDecisions.some((pending) =>
      pending.actor_id === "chr_xiaoqing" && pending.reason === "need_urgent")).toBe(false);
  });

  it("awards same-tick routine capacity by character id even when the array is reversed", () => {
    const base = kitchenState();
    const reversed = withStateHash({
      ...base,
      world: {
        ...base.world,
        characters: [...base.world.characters]
          .map((entry) => entry.character_id === "chr_wenwen"
            ? { ...entry, status: "asleep" as const }
            : { ...entry, status: "active" as const, needs: { ...entry.needs, hunger: 90 } })
          .sort((left, right) => right.character_id.localeCompare(left.character_id)) as WorldState["characters"],
      },
      pendingDecisions: [],
      runtime: {
        ...base.runtime,
        decisions: {},
        inFlight: {},
      },
    });

    const result = advance(reversed, 1, new SeededRng("routine-id-order"));
    expect(result.newState.world.objects.find((entry) => entry.object_id === "obj_stove")?.occupied_by)
      .toEqual(["chr_azhe"]);
    expect(character(result.newState, "chr_azhe").current_action).toMatchObject({
      action_type: "interact_with",
      target_id: "obj_stove",
    });
  });

  it("starts a rule routine after a model action completes", () => {
    const decision = issue(kitchenState());
    const committed = apply(
      decision.state,
      proposal(decision.context, outputFor("wait", { wait_minutes: 1 })),
      new SeededRng("idle-cooldown"),
    );
    expect(committed.ok).toBe(true);
    if (!committed.ok) return;
    const progressed = advance(committed.newState, 1, new SeededRng("idle-cooldown-advance"));
    expect(progressed.events).toContainEqual(expect.objectContaining({
      type: "action_completed",
      actor_id: "chr_xiaoqing",
    }));
    expect(progressed.events).toContainEqual(expect.objectContaining({
      type: "action_started",
      actor_id: "chr_xiaoqing",
      source: "rule",
    }));
    expect(character(progressed.newState, "chr_xiaoqing").current_action).not.toBeNull();
  });

  it("continues with rules past the former 30-minute boundary", () => {
    const decision = issue(kitchenState());
    const committed = apply(
      decision.state,
      proposal(decision.context, outputFor("wait", { wait_minutes: 1 })),
      new SeededRng("idle-provider"),
    );
    expect(committed.ok).toBe(true);
    if (!committed.ok) return;
    const cooled = {
      ...committed.newState,
      runtime: {
        ...committed.newState.runtime,
        lastModelDecisionTick: {
          ...committed.newState.runtime.lastModelDecisionTick,
          chr_xiaoqing: committed.newState.world.sim_tick - 31,
        },
      },
    };
    const progressed = advance(cooled, 1, new SeededRng("idle-provider-advance"));
    expect(progressed.newState.pendingDecisions.some((pending) => pending.reason === "idle")).toBe(false);
    expect(progressed.events).toContainEqual(expect.objectContaining({
      type: "action_started",
      actor_id: "chr_xiaoqing",
      source: "rule",
    }));
    expect(character(progressed.newState, "chr_xiaoqing").current_action).not.toBeNull();
  });

  it("reserves an object and exposes its entity version to staleness helpers", () => {
    const decision = issue(kitchenState());
    const readSet = computeReadSet(decision.state, ["chr_xiaoqing", "obj_stove"]);
    expect(isReadSetStale(decision.state, readSet)).toBe(false);
    const result = apply(
      decision.state,
      proposal(decision.context, outputFor("interact_with")),
      new SeededRng("reserve"),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.events[0]?.payload["reserved_object_ids"]).toEqual(["obj_stove"]);
    expect(result.newState.world.objects.find((object) => object.object_id === "obj_stove")?.occupied_by)
      .toContain("chr_xiaoqing");
    expect(isReadSetStale(result.newState, readSet)).toBe(true);
  });
});

describe("provider-agnostic context privacy", () => {
  it("includes only perceived events, own memories and knowledge, and visible public state", () => {
    const base = kitchenState();
    const privateState = {
      ...base,
      world: {
        ...base.world,
        knowledge: [...base.world.knowledge, {
          character_id: "chr_wenwen",
          fact_id: "sec_wenwen_private",
          via: "profile" as const,
          event_id: null,
        }],
        characters: base.world.characters.map((entry) =>
          entry.character_id === "chr_wenwen"
            ? {
                ...entry,
                mood: { valence: -90, arousal: 99, label: "angry" as const },
                short_term_intent: { text: "不公開的打算", set_tick: 1080, set_by_event_id: "evt_private" },
              }
            : entry) as WorldState["characters"],
      },
      runtime: {
        ...base.runtime,
        factTexts: { ...base.runtime.factTexts, sec_wenwen_private: "文文不公開的秘密" },
      },
    };
    const context = buildDecisionContext(privateState, {
      actorId: "chr_xiaoqing",
      decisionId: "dec_privacy",
      turnId: 1,
      leaseExpiresAt: "2030-01-01T00:00:00Z",
      trigger: {
        actor_id: "chr_xiaoqing",
        reason: "perceived_event",
        source_event_id: "evt_900008",
        not_before_tick: privateState.world.sim_tick,
      },
    });
    const serialized = JSON.stringify(context);
    expect(serialized).not.toContain("sec_wenwen_private");
    expect(serialized).not.toContain("文文不公開的秘密");
    expect(serialized).not.toContain("不公開的打算");
    expect(context.visible_state.characters_present.find((entry) =>
      entry.character_id === "chr_wenwen")).toBeDefined();
  });
});
