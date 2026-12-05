import { describe, expect, it } from "vitest";
import type { CurrentAction, Position, WorldState } from "@cog/contracts";

import {
  SeededRng,
  advance,
  apply,
  locationAt,
  movementReservationSnapshot,
  nearestAvailableDestination,
  positionKey,
  withStateHash,
  type EngineState,
  type InFlightAction,
} from "../src/index.js";
import { character, issue, kitchenState, outputFor, proposal } from "./helpers.js";

interface TestAction {
  readonly path: Position[];
  readonly destination: Position;
  readonly targetLocationId: string;
  readonly occupiedAtCommit?: string[];
  readonly kind?: "move" | "interact";
}

interface TestActor {
  readonly id: string;
  readonly position: Position;
  readonly action?: TestAction;
}

function movementState(actors: readonly TestActor[]): EngineState {
  const base = kitchenState();
  const actorById = new Map(actors.map((entry) => [entry.id, entry]));
  const currentActions = new Map<string, CurrentAction>();
  const inFlight: Record<string, InFlightAction> = {};
  for (const actor of actors) {
    const spec = actor.action;
    if (spec === undefined) continue;
    const interact = spec.kind === "interact";
    const output = interact
      ? outputFor("interact_with", { target_id: "obj_stove", affordance_id: "aff_cook" })
      : outputFor("move_to", { target_id: spec.targetLocationId });
    const duration = interact
      ? 15
      : Math.max(1, Math.ceil((spec.path.length - 1) * base.worldConfig.time.ticks_per_tile));
    currentActions.set(actor.id, {
      action_type: output.action_type,
      target_id: output.target_id,
      ...(interact ? { affordance_id: output.affordance_id } : {}),
      path: spec.path,
      started_tick: base.world.sim_tick,
      end_tick: base.world.sim_tick + duration,
      interruptible: true,
      started_event_id: "evt_test_" + actor.id,
    });
    inFlight[actor.id] = {
      output,
      proposalId: null,
      decisionId: null,
      source: "rule",
      destination: { ...spec.destination },
      originalDestination: { ...spec.destination },
      targetLocationId: spec.targetLocationId,
      reservedObjectIds: interact ? ["obj_stove"] : [],
      itemOwnerAtStart: null,
      pathIndex: 0,
      reservedTile: { ...spec.destination },
      reservationStartedTick: base.world.sim_tick,
      occupiedTilesAtCommit: spec.occupiedAtCommit ?? actors
        .filter((entry) => entry.id !== actor.id)
        .map((entry) => positionKey(entry.position)),
      rerouteAttempted: false,
      destinationWaitTicks: 0,
      lastExclusivePosition: { ...actor.position },
    };
  }
  return withStateHash({
    ...base,
    world: {
      ...base.world,
      characters: base.world.characters.map((entry) => {
        const setup = actorById.get(entry.character_id);
        if (setup === undefined) {
          return { ...entry, status: "away" as const, current_action: null };
        }
        return {
          ...entry,
          status: "active" as const,
          position: { ...setup.position },
          location_id: locationAt(base, setup.position) ?? entry.location_id,
          current_action: currentActions.get(entry.character_id) ?? null,
          short_term_intent: null,
          conversation_id: null,
        };
      }) as WorldState["characters"],
      objects: base.world.objects.map((object) =>
        object.object_id === "obj_stove"
          ? {
              ...object,
              occupied_by: actors
                .filter((entry) => entry.action?.kind === "interact")
                .map((entry) => entry.id) as typeof object.occupied_by,
            }
          : object),
    },
    pendingDecisions: actors.map((actor) => ({
      actor_id: actor.id,
      reason: "perceived_event" as const,
      source_event_id: "evt_900005",
      not_before_tick: base.world.sim_tick + 100,
    })),
    runtime: {
      ...base.runtime,
      inFlight,
      lastModelDecisionTick: Object.fromEntries(
        actors.map((actor) => [actor.id, base.world.sim_tick]),
      ),
    },
  });
}

function reasons(state: EngineState, reason: string): number {
  return state.events.filter((event) =>
    event.type === "action_interrupted" && event.payload["reason"] === reason).length;
}

function saveLoad(state: EngineState): EngineState {
  return JSON.parse(JSON.stringify(state)) as EngineState;
}

describe("deterministic character movement", () => {
  it("passes through a tile that was occupied when the path was committed", () => {
    const state = movementState([
      {
        id: "chr_xiaoqing",
        position: { x: 13, y: 8 },
        action: {
          path: [{ x: 13, y: 8 }, { x: 14, y: 8 }, { x: 15, y: 8 }],
          destination: { x: 15, y: 8 },
          targetLocationId: "loc_living",
          occupiedAtCommit: ["14,8"],
        },
      },
      { id: "chr_azhe", position: { x: 14, y: 8 } },
    ]);
    const result = advance(state, 1, new SeededRng(state.world.rng_state));
    expect(character(result.newState, "chr_xiaoqing").position).toEqual({ x: 15, y: 8 });
    expect(result.events.some((event) => event.payload["kind"] === "path_rerouted")).toBe(false);
    expect(reasons(result.newState, "NO_PATH")).toBe(0);
  });

  it("reroutes once around a newly appeared blocker and records the new end tick", () => {
    const state = movementState([
      {
        id: "chr_xiaoqing",
        position: { x: 13, y: 8 },
        action: {
          path: [{ x: 13, y: 8 }, { x: 14, y: 8 }, { x: 15, y: 8 }],
          destination: { x: 15, y: 8 },
          targetLocationId: "loc_living",
          occupiedAtCommit: [],
        },
      },
      { id: "chr_azhe", position: { x: 14, y: 8 } },
    ]);
    const rerouted = advance(state, 1, new SeededRng(state.world.rng_state));
    const event = rerouted.events.find((entry) => entry.payload["kind"] === "path_rerouted");
    const action = character(rerouted.newState, "chr_xiaoqing").current_action;
    expect(event?.payload["path"]).toEqual(action?.path);
    expect(event?.payload["end_tick"]).toBe(action?.end_tick);
    expect(event?.payload["path"]).not.toEqual(
      character(state, "chr_xiaoqing").current_action?.path,
    );
    const remaining = (action?.end_tick ?? rerouted.newState.world.sim_tick) -
      rerouted.newState.world.sim_tick;
    const arrived = advance(
      rerouted.newState,
      remaining,
      new SeededRng(rerouted.newState.world.rng_state),
    );
    expect(character(arrived.newState, "chr_xiaoqing").position).toEqual({ x: 15, y: 8 });
    expect(character(arrived.newState, "chr_xiaoqing").current_action).toBeNull();
  });

  it("lets two characters cross the (15,7) doorway head-on without stopping together", () => {
    const base = movementState([
      {
        id: "chr_azhe",
        position: { x: 15, y: 5 },
        action: {
          path: [
            { x: 15, y: 5 }, { x: 15, y: 6 }, { x: 15, y: 7 },
            { x: 15, y: 8 }, { x: 15, y: 9 },
          ],
          destination: { x: 15, y: 9 },
          targetLocationId: "loc_living",
        },
      },
      {
        id: "chr_xiaoqing",
        position: { x: 15, y: 9 },
        action: {
          path: [
            { x: 15, y: 9 }, { x: 15, y: 8 }, { x: 15, y: 7 },
            { x: 15, y: 6 }, { x: 15, y: 5 },
          ],
          destination: { x: 15, y: 5 },
          targetLocationId: "loc_hall",
        },
      },
    ]);
    // Close the apartment's two other south-side openings so the occupied
    // (15,7) doorway has no occupied-tile-avoiding alternative.
    const state: EngineState = {
      ...base,
      worldConfig: {
        ...base.worldConfig,
        scene: {
          ...base.worldConfig.scene,
          grid: {
            ...base.worldConfig.scene.grid,
            blocked_tiles: [
              ...base.worldConfig.scene.grid.blocked_tiles,
              { x: 2, y: 7 },
              { x: 7, y: 7 },
            ],
          },
        },
      },
    };
    const overlap = advance(state, 1, new SeededRng(state.world.rng_state));
    expect(character(overlap.newState, "chr_azhe").position).toEqual({ x: 15, y: 7 });
    expect(character(overlap.newState, "chr_xiaoqing").position).toEqual({ x: 15, y: 7 });
    expect(character(overlap.newState, "chr_azhe").current_action).not.toBeNull();
    expect(character(overlap.newState, "chr_xiaoqing").current_action).not.toBeNull();

    const crossed = advance(
      overlap.newState,
      1,
      new SeededRng(overlap.newState.world.rng_state),
    );
    expect(character(crossed.newState, "chr_azhe").position).toEqual({ x: 15, y: 9 });
    expect(character(crossed.newState, "chr_xiaoqing").position).toEqual({ x: 15, y: 5 });
    expect(character(crossed.newState, "chr_azhe").current_action).toBeNull();
    expect(character(crossed.newState, "chr_xiaoqing").current_action).toBeNull();
    expect(reasons(crossed.newState, "NO_PATH")).toBe(0);
  });

  it("gives a same-tick destination to the lower character id without using RNG", () => {
    const state = movementState([
      {
        id: "chr_azhe",
        position: { x: 13, y: 8 },
        action: {
          path: [{ x: 13, y: 8 }, { x: 14, y: 8 }, { x: 15, y: 8 }],
          destination: { x: 15, y: 8 },
          targetLocationId: "loc_living",
        },
      },
      {
        id: "chr_xiaoqing",
        position: { x: 17, y: 8 },
        action: {
          path: [{ x: 17, y: 8 }, { x: 16, y: 8 }, { x: 15, y: 8 }],
          destination: { x: 15, y: 8 },
          targetLocationId: "loc_living",
        },
      },
    ]);
    const rng = new SeededRng(state.world.rng_state);
    const first = advance(state, 1, rng);
    expect(character(first.newState, "chr_azhe").position).toEqual({ x: 15, y: 8 });
    expect(first.newState.runtime.inFlight["chr_xiaoqing"]?.destination).toEqual({ x: 14, y: 8 });
    expect(first.newState.world.rng_state).toBe(rng.serialize());

    const settled = advance(first.newState, 1, new SeededRng(first.newState.world.rng_state));
    expect(character(settled.newState, "chr_azhe").position).toEqual({ x: 15, y: 8 });
    expect(character(settled.newState, "chr_xiaoqing").position).toEqual({ x: 14, y: 8 });
    const finalKeys = settled.newState.world.characters
      .filter((entry) => entry.status !== "away")
      .map((entry) => positionKey(entry.position));
    expect(new Set(finalKeys).size).toBe(finalKeys.length);
  });

  it("breaks equal-distance nearest-free ties by y and then x", () => {
    const state = movementState([
      {
        id: "chr_xiaoqing",
        position: { x: 13, y: 9 },
        action: {
          path: [{ x: 13, y: 9 }, { x: 14, y: 9 }, { x: 15, y: 9 }],
          destination: { x: 15, y: 9 },
          targetLocationId: "loc_living",
        },
      },
      { id: "chr_azhe", position: { x: 15, y: 9 } },
    ]);
    const action = state.runtime.inFlight["chr_xiaoqing"];
    expect(action).toBeDefined();
    if (action === undefined) return;
    expect(nearestAvailableDestination(state, "chr_xiaoqing", action)?.destination)
      .toEqual({ x: 15, y: 8 });
  });

  it("arbitrates a same-tick seat by id, waits once, then releases the full seat", () => {
    const state = movementState([
      {
        id: "chr_azhe",
        position: { x: 6, y: 11 },
        action: {
          kind: "interact",
          path: [{ x: 6, y: 11 }],
          destination: { x: 6, y: 11 },
          targetLocationId: "loc_kitchen",
        },
      },
      {
        id: "chr_xiaoqing",
        position: { x: 7, y: 11 },
        action: {
          kind: "interact",
          path: [{ x: 7, y: 11 }, { x: 6, y: 11 }],
          destination: { x: 6, y: 11 },
          targetLocationId: "loc_kitchen",
        },
      },
    ]);
    const rng = new SeededRng(state.world.rng_state);
    const waiting = advance(state, 1, rng);
    expect(waiting.newState.world.objects.find((entry) => entry.object_id === "obj_stove")?.occupied_by)
      .toEqual(["chr_azhe"]);
    expect(waiting.newState.runtime.inFlight["chr_xiaoqing"]?.destinationWaitTicks).toBe(1);
    expect(waiting.newState.world.rng_state).toBe(rng.serialize());

    const released = advance(
      waiting.newState,
      1,
      new SeededRng(waiting.newState.world.rng_state),
    );
    expect(character(released.newState, "chr_xiaoqing").current_action).toBeNull();
    expect(released.newState.runtime.inFlight["chr_xiaoqing"]).toBeUndefined();
    expect(released.newState.world.objects.find((entry) => entry.object_id === "obj_stove")?.occupied_by)
      .toEqual(["chr_azhe"]);
    expect(released.events.some((event) =>
      event.type === "action_interrupted" && event.payload["reason"] === "TARGET_BUSY"),
    ).toBe(true);
    expect(released.newState.world.rng_state).toBe(rng.serialize());
  });

  it("arbitrates reverse-order same-tick seat proposals by id", () => {
    const high = issue(kitchenState(), "chr_xiaoqing");
    const low = issue(high.state, "chr_azhe");
    const highApplied = apply(
      low.state,
      proposal(high.context, outputFor("interact_with")),
      new SeededRng("seat-high-first"),
    );
    expect(highApplied.ok).toBe(true);
    if (!highApplied.ok) return;
    const lowRng = new SeededRng("seat-low-second");
    const lowApplied = apply(
      highApplied.newState,
      proposal(low.context, outputFor("interact_with")),
      lowRng,
    );
    expect(lowApplied.ok).toBe(true);
    if (!lowApplied.ok) return;
    expect(lowApplied.newState.world.objects.find((entry) => entry.object_id === "obj_stove")?.occupied_by)
      .toEqual(["chr_azhe"]);
    expect(lowApplied.newState.runtime.inFlight["chr_azhe"]?.reservedObjectIds)
      .toEqual(["obj_stove"]);
    expect(lowApplied.newState.runtime.inFlight["chr_xiaoqing"]?.reservedObjectIds)
      .toEqual([]);
    expect(lowApplied.newState.world.rng_state).toBe(lowRng.serialize());
  });

  it("still reports NO_PATH for a truly static wall", () => {
    const state = movementState([{
      id: "chr_xiaoqing",
      position: { x: 0, y: 5 },
      action: {
        path: [{ x: 0, y: 5 }, { x: 0, y: 4 }],
        destination: { x: 0, y: 4 },
        targetLocationId: "loc_hall",
      },
    }]);
    const result = advance(state, 1, new SeededRng(state.world.rng_state));
    expect(reasons(result.newState, "NO_PATH")).toBe(1);
    expect(character(result.newState, "chr_xiaoqing").position).toEqual({ x: 0, y: 5 });
    expect(character(result.newState, "chr_xiaoqing").current_action).toBeNull();
  });

  function movementSnapshot(state: EngineState, tickEvents = state.events): unknown {
    return {
      tick: state.world.sim_tick,
      characters: state.world.characters
        .filter((entry) => entry.status !== "away")
        .sort((left, right) => left.character_id.localeCompare(right.character_id))
        .map((entry) => ({
          id: entry.character_id,
          position: entry.position,
          path: entry.current_action?.path ?? null,
          endTick: entry.current_action?.end_tick ?? null,
        })),
      inFlight: Object.fromEntries(Object.entries(state.runtime.inFlight)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([actorId, action]) => [actorId, {
          destination: action.destination,
          pathIndex: action.pathIndex,
          rerouteAttempted: action.rerouteAttempted,
          destinationWaitTicks: action.destinationWaitTicks,
        }])),
      reroutes: tickEvents
        .filter((event) => event.payload["kind"] === "path_rerouted")
        .map((event) => ({
          tick: event.tick,
          actor: event.actor_id,
          path: event.payload["path"],
          endTick: event.payload["end_tick"],
        })),
      reservations: movementReservationSnapshot(state),
      rngState: state.world.rng_state,
    };
  }

  it("keeps per-tick movement, reservations, and RNG equal across split advance", () => {
    const base = movementState([
      {
        id: "chr_xiaoqing",
        position: { x: 13, y: 8 },
        action: {
          path: [
            { x: 13, y: 8 }, { x: 14, y: 8 }, { x: 15, y: 8 },
            { x: 16, y: 8 }, { x: 17, y: 8 },
          ],
          destination: { x: 17, y: 8 },
          targetLocationId: "loc_living",
          occupiedAtCommit: [],
        },
      },
      { id: "chr_azhe", position: { x: 14, y: 8 } },
    ]);
    let split = saveLoad(base);
    for (let ticks = 1; ticks <= 4; ticks += 1) {
      const splitStep = advance(split, 1, new SeededRng(split.world.rng_state));
      split = splitStep.newState;
      const single = advance(
        saveLoad(base),
        ticks,
        new SeededRng(base.world.rng_state),
      );
      const singleTickEvents = single.events.filter((event) =>
        event.tick === base.world.sim_tick + ticks);
      expect(movementSnapshot(split, splitStep.events))
        .toEqual(movementSnapshot(single.newState, singleTickEvents));
    }
  });

  it("round-trips a mid-walk save with identical movement and replay evidence", () => {
    const base = movementState([
      {
        id: "chr_xiaoqing",
        position: { x: 13, y: 8 },
        action: {
          path: [
            { x: 13, y: 8 }, { x: 14, y: 8 }, { x: 15, y: 8 },
            { x: 16, y: 8 }, { x: 17, y: 8 },
          ],
          destination: { x: 17, y: 8 },
          targetLocationId: "loc_living",
          occupiedAtCommit: [],
        },
      },
      { id: "chr_azhe", position: { x: 14, y: 8 } },
    ]);
    const first = advance(base, 1, new SeededRng(base.world.rng_state));
    const loaded = saveLoad(first.newState);
    const live = advance(
      first.newState,
      2,
      new SeededRng(first.newState.world.rng_state),
    );
    const replayed = advance(loaded, 2, new SeededRng(loaded.world.rng_state));
    expect(movementSnapshot(replayed.newState, replayed.events))
      .toEqual(movementSnapshot(live.newState, live.events));
    expect(replayed.events).toEqual(live.events);
    expect(replayed.newState.eventChainHead).toBe(live.newState.eventChainHead);
    expect(replayed.newState.world.state_hash).toBe(live.newState.world.state_hash);
  });
});
