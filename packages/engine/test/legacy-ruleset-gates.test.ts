import { describe, expect, it } from "vitest";

import {
  SeededRng,
  advance,
  apply,
  applyFallback,
  createBuiltInSample,
  issueDecision,
  withStateHash,
  type DecisionContext,
  type EngineState,
  type PendingDecision,
  type WorldState,
} from "../src/index.js";
import { character, outputFor, proposal, withCommittedDramaticTrigger } from "./helpers.js";

function coreIssue(
  state: EngineState,
  actorId: string,
  sequence: number,
  trigger: PendingDecision = {
    actor_id: actorId,
    reason: "idle",
    source_event_id: null,
    not_before_tick: state.world.sim_tick,
  },
): { readonly state: EngineState; readonly context: DecisionContext } {
  const issued = issueDecision(state, {
    actorId,
    decisionId: "dec_coregate" + String(sequence).padStart(6, "0"),
    turnId: sequence,
    leaseExpiresAt: "2030-01-01T00:00:00.000Z",
    trigger,
    issueProfile: "legacy",
  });
  return { state: issued.newState, context: issued.context };
}

function coreLivingRoom(fun = 99): EngineState {
  const base = createBuiltInSample("core-gating", "rs_core.1");
  const positions: Readonly<Record<string, { readonly x: number; readonly y: number }>> = {
    chr_azhe: { x: 15, y: 11 },
    chr_wenwen: { x: 17, y: 11 },
  };
  return withStateHash({
    ...base,
    world: {
      ...base.world,
      characters: base.world.characters.map((actor) => actor.character_id === "chr_xiaoqing"
        ? { ...actor, status: "away" as const }
        : {
            ...actor,
            status: "active" as const,
            location_id: "loc_living",
            position: positions[actor.character_id] ?? actor.position,
            current_action: null,
            needs: { ...actor.needs, fun },
          }) as WorldState["characters"],
      objects: base.world.objects.map((object) => ({ ...object, occupied_by: [] })),
    },
    pendingDecisions: [],
    runtime: { ...base.runtime, decisions: {}, inFlight: {} },
  });
}

describe("legacy ruleset gates", () => {
  it("rs_core.1 fallback chooses the 87c5eda need target and retries with wait when unreachable", () => {
    const selected = coreIssue(coreLivingRoom(), "chr_azhe", 1);
    const committed = applyFallback(
      selected.state,
      selected.context.decision_id,
      "prp_coregate000001",
      selected.context.context_digest,
    );
    expect(committed.ok).toBe(true);
    if (!committed.ok) return;
    expect(character(committed.newState, "chr_azhe").current_action).toMatchObject({
      action_type: "interact_with",
      target_id: "obj_tv",
      affordance_id: "aff_watch_tv",
    });

    const trappedBase = coreLivingRoom();
    const trapped = withStateHash({
      ...trappedBase,
      world: {
        ...trappedBase.world,
        characters: trappedBase.world.characters.map((actor) => actor.character_id === "chr_azhe"
          ? { ...actor, position: { x: 12, y: 8 } }
          : actor) as WorldState["characters"],
      },
      worldConfig: {
        ...trappedBase.worldConfig,
        scene: {
          ...trappedBase.worldConfig.scene,
          grid: {
            ...trappedBase.worldConfig.scene.grid,
            blocked_tiles: [
              ...trappedBase.worldConfig.scene.grid.blocked_tiles,
              { x: 11, y: 8 },
              { x: 13, y: 8 },
              { x: 12, y: 7 },
              { x: 12, y: 9 },
            ],
          },
        },
      },
    });
    const trappedIssue = coreIssue(trapped, "chr_azhe", 2);
    const waited = applyFallback(
      trappedIssue.state,
      trappedIssue.context.decision_id,
      "prp_coregate000002",
      trappedIssue.context.context_digest,
    );
    expect(waited.ok).toBe(true);
    if (!waited.ok) return;
    expect(character(waited.newState, "chr_azhe").current_action?.action_type).toBe("wait");
  });

  it("rs_core.1 keeps commit-order reservations and does not defer queued work", () => {
    const base = coreLivingRoom(40);
    const wenwen = coreIssue(base, "chr_wenwen", 3);
    const first = apply(
      wenwen.state,
      proposal(wenwen.context, outputFor("interact_with", {
        target_id: "obj_tv",
        affordance_id: "aff_watch_tv",
      })),
      new SeededRng("core-reservation-first"),
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const azhe = coreIssue(first.newState, "chr_azhe", 4);
    const second = apply(
      azhe.state,
      proposal(azhe.context, outputFor("interact_with", {
        target_id: "obj_tv",
        affordance_id: "aff_watch_tv",
      })),
      new SeededRng("core-reservation-second"),
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.newState.world.objects.find((object) => object.object_id === "obj_tv"))
      .toMatchObject({
        entity_version: 3,
        occupied_by: ["chr_wenwen", "chr_azhe"],
      });

    const roomBase = createBuiltInSample("core-deferral", "rs_core.1");
    const queued: PendingDecision = {
      actor_id: "chr_xiaoqing",
      reason: "addressed",
      source_event_id: "evt_core_queued",
      not_before_tick: roomBase.world.sim_tick,
    };
    const withQueue = withStateHash({ ...roomBase, pendingDecisions: [queued] });
    const sleep = coreIssue(withQueue, "chr_xiaoqing", 5);
    const sleeping = apply(
      sleep.state,
      proposal(sleep.context, outputFor("interact_with", {
        target_id: "obj_bed_xiaoqing",
        affordance_id: "aff_sleep_xiaoqing",
      })),
      new SeededRng("core-no-deferral"),
    );
    expect(sleeping.ok).toBe(true);
    if (!sleeping.ok) return;
    expect(sleeping.newState.pendingDecisions).toContainEqual(queued);
  });

  it("rs_m6.1 completes an inherited short-term intent", () => {
    const base = createBuiltInSample("m61-inherited-intent", "rs_m6.1");
    const inherited = withStateHash({
      ...base,
      world: {
        ...base.world,
        characters: base.world.characters.map((actor) => actor.character_id === "chr_xiaoqing"
          ? {
              ...actor,
              short_term_intent: {
                text: "把原本的事做完。",
                set_tick: base.world.sim_tick - 1,
                set_by_event_id: "evt_inherited_intent",
              },
            }
          : actor) as WorldState["characters"],
      },
    });
    const prepared = withCommittedDramaticTrigger(inherited, "chr_xiaoqing");
    const issued = issueDecision(prepared.state, {
      actorId: "chr_xiaoqing",
      decisionId: "dec_m61inherit0001",
      turnId: 1,
      leaseExpiresAt: "2030-01-01T00:00:00.000Z",
      trigger: prepared.trigger,
    });
    const started = apply(
      issued.newState,
      proposal(issued.context, outputFor("wait", { wait_minutes: 1, intent: "" })),
      new SeededRng("m61-inherited-start"),
    );
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const completed = advance(started.newState, 1, new SeededRng("m61-inherited-complete"));
    const completion = completed.events.find((event) => event.type === "action_completed");
    expect(completion?.payload["plan_completed"]).toBe(true);
    expect(character(completed.newState, "chr_xiaoqing").short_term_intent).toBeNull();
    expect(completed.newState.pendingDecisions).toContainEqual({
      actor_id: "chr_xiaoqing",
      reason: "plan_complete",
      source_event_id: completion?.event_id,
      not_before_tick: completed.newState.world.sim_tick,
    });
  });
});
