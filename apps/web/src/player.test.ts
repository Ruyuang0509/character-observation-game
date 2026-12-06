import { describe, expect, it } from "vitest";

import type { CommittedEvent, PendingDecision } from "@cog/contracts";
import {
  SeededRng,
  advance,
  apply,
  createBuiltInSample,
  issueDecision,
  nextEventChainHash,
  withStateHash,
  type ActionProposal,
  type CanonicalJsonValue,
  type DecisionContext,
  type EngineState,
  type ModelOutput,
  type WorldState,
} from "@cog/engine";

import { pathIndexAtTick, PrefixPlayer } from "./player.js";

function event(
  seq: number,
  options: {
    readonly tick?: number;
    readonly endTick?: number;
    readonly path?: Array<{ x: number; y: number }>;
  } = {},
): CommittedEvent {
  const tick = options.tick ?? seq;
  return {
    event_id: `evt_${String(seq).padStart(6, "0")}`,
    run_id: "run_01playerprefix",
    seq,
    state_version: seq,
    tick,
    type: "action_started",
    actor_id: "chr_xiaoqing",
    payload: {
      action_type: "move_to",
      target_id: "loc_living",
      end_tick: options.endTick ?? tick + 1,
      path: options.path ?? [],
      reserved_object_ids: [],
    },
    source: "rule",
    decision_id: null,
    proposal_id: null,
    cause_event_ids: [],
    perceived_by: ["chr_xiaoqing"],
    log_text: `事件 ${seq}`,
  };
}

let integrationSequence = 0;

function withDramaticTrigger(state: EngineState, actorId: string): {
  readonly state: EngineState;
  readonly trigger: PendingDecision;
} {
  const stateVersion = state.world.state_version + 1;
  const seq = state.world.last_event_seq + 1;
  const event: CommittedEvent = {
    event_id: `evt_${String(seq).padStart(6, "0")}`,
    run_id: state.world.run_id,
    seq,
    state_version: stateVersion,
    tick: state.world.sim_tick,
    type: "environment_event",
    actor_id: null,
    payload: { kind: "test_dramatic_trigger" },
    source: "rule",
    decision_id: null,
    proposal_id: null,
    cause_event_ids: [],
    perceived_by: [actorId],
    log_text: "測試用的戲劇事件發生了。",
  };
  const trigger: PendingDecision = {
    actor_id: actorId,
    reason: "perceived_event",
    source_event_id: event.event_id,
    not_before_tick: state.world.sim_tick,
  };
  return {
    state: withStateHash({
      ...state,
      world: {
        ...state.world,
        state_version: stateVersion,
        last_event_seq: seq,
      },
      events: [...state.events, event],
      pendingDecisions: [
        ...state.pendingDecisions.filter((entry) =>
          entry.actor_id !== actorId || entry.reason !== trigger.reason),
        trigger,
      ],
      eventChainHead: nextEventChainHash(
        state.eventChainHead,
        event as unknown as CanonicalJsonValue,
      ),
    }),
    trigger,
  };
}

function engineOutput(
  actionType: "move_to" | "interact_with" | "talk_to",
  overrides: Partial<ModelOutput> = {},
): ModelOutput {
  const target = actionType === "move_to"
    ? "loc_living"
    : actionType === "interact_with" ? "obj_stove" : "chr_azhe";
  return {
    action_type: actionType,
    target_id: target,
    affordance_id: actionType === "interact_with" ? "aff_cook" : "none",
    item_id: "none",
    item_mode: "none",
    utterance: actionType === "talk_to" ? "先等一下。" : "",
    tone: actionType === "talk_to" ? "neutral" : "none",
    share_fact_id: "none",
    wait_minutes: 0,
    intent: "",
    appraisal: { target_id: "none", feeling: "none" },
    desired_but_unavailable: "",
    ...overrides,
  };
}

function engineProposal(context: DecisionContext, output: ModelOutput): ActionProposal {
  integrationSequence += 1;
  return {
    schema_version: "cog.v1",
    run_id: context.run_id,
    decision_id: context.decision_id,
    proposal_id: "prp_player" + String(integrationSequence).padStart(6, "0"),
    base_state_version: context.base_state_version,
    context_digest: context.context_digest,
    attempt: 1,
    output,
    client_meta: {
      provider: "mock",
      model: "mock-player",
      latency_ms: 0,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  };
}

function issueFor(state: EngineState, actorId: string): ReturnType<typeof issueDecision> {
  integrationSequence += 1;
  const prepared = withDramaticTrigger(state, actorId);
  return issueDecision(prepared.state, {
    actorId,
    decisionId: "dec_player" + String(integrationSequence).padStart(6, "0"),
    turnId: integrationSequence,
    leaseExpiresAt: "2030-01-01T00:00:00Z",
    trigger: prepared.trigger,
  });
}

function initialPositions(state: EngineState): Record<string, { x: number; y: number }> {
  return Object.fromEntries(state.world.characters.map((character) => [
    character.character_id,
    { ...character.position },
  ]));
}

describe("PrefixPlayer", () => {
  it("只播放從 seq 1 起連續的 committed-event 前綴", () => {
    const player = new PrefixPlayer();
    player.enqueue([event(2)]);
    expect(player.playAvailable()).toEqual([]);
    expect(player.snapshot().displayed).toEqual([]);
    player.enqueue([event(1)]);
    expect(player.playAvailable().map((entry) => entry.seq)).toEqual([1, 2]);
  });

  it("依顯示 tick 取路徑中的精確格子，暫停會凍結 tick 與顯示前綴", () => {
    const player = new PrefixPlayer({ chr_xiaoqing: { x: 0, y: 0 } });
    player.enqueue([
      event(1, {
        tick: 10,
        endTick: 14,
        path: [
          { x: 0, y: 0 },
          { x: 1, y: 0 },
          { x: 2, y: 0 },
          { x: 3, y: 0 },
          { x: 4, y: 0 },
        ],
      }),
      event(2, { tick: 12 }),
      event(3, { tick: 14 }),
    ]);
    expect(pathIndexAtTick(5, 10, 14, 12)).toBe(2);
    player.playNext();
    player.playNext();
    expect(player.snapshot()).toMatchObject({
      displayTick: 12,
      renderedPositions: { chr_xiaoqing: { x: 2, y: 0 } },
    });

    player.pause();
    expect(player.playNext()).toBeNull();
    expect(player.snapshot()).toMatchObject({
      displayTick: 12,
      displayed: [{ seq: 1 }, { seq: 2 }],
      renderedPositions: { chr_xiaoqing: { x: 2, y: 0 } },
    });

    player.resume();
    player.playNext();
    expect(player.snapshot()).toMatchObject({
      displayTick: 14,
      displayed: [{ seq: 1 }, { seq: 2 }, { seq: 3 }],
      renderedPositions: { chr_xiaoqing: { x: 4, y: 0 } },
    });
  });

  it("依記錄的 0.5 ticks_per_tile 對齊正常路徑與重新規劃路徑", () => {
    const player = new PrefixPlayer({ chr_xiaoqing: { x: 0, y: 0 } }, 10);
    player.enqueue([
      event(1, {
        tick: 10,
        endTick: 12,
        path: [
          { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 },
        ],
      }),
      {
        ...event(2, { tick: 10 }),
        type: "environment_event",
        payload: {
          kind: "movement_timing",
          path: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }],
          end_tick: 12,
          ticks_per_tile: 0.5,
        },
      },
      { ...event(3, { tick: 11 }), type: "environment_event", payload: { kind: "clock" } },
      {
        ...event(4, { tick: 11 }),
        type: "environment_event",
        payload: {
          kind: "path_rerouted",
          path: [{ x: 2, y: 0 }, { x: 2, y: 1 }, { x: 3, y: 1 }, { x: 4, y: 1 }],
          end_tick: 13,
          ticks_per_tile: 0.5,
        },
      },
      { ...event(5, { tick: 12 }), type: "environment_event", payload: { kind: "clock" } },
    ]);

    player.playNext();
    player.playNext();
    player.playNext();
    expect(player.snapshot().renderedPositions["chr_xiaoqing"]).toEqual({ x: 2, y: 0 });
    player.playNext();
    player.playNext();
    expect(player.snapshot().renderedPositions["chr_xiaoqing"]).toEqual({ x: 3, y: 1 });
  });

  it("在半格時程的整數步進邊界暫停時不會超前 committed event 前綴", () => {
    const player = new PrefixPlayer({ chr_xiaoqing: { x: 13, y: 6 } }, 10);
    const path = [
      { x: 13, y: 6 }, { x: 14, y: 6 }, { x: 15, y: 6 },
      { x: 16, y: 6 }, { x: 17, y: 6 }, { x: 18, y: 6 },
    ];
    player.enqueue([
      event(1, { tick: 10, endTick: 13, path }),
      {
        ...event(2, { tick: 10 }),
        type: "environment_event",
        payload: {
          kind: "movement_timing",
          path,
          end_tick: 13,
          ticks_per_tile: 0.5,
        },
      },
      { ...event(3, { tick: 11 }), type: "environment_event", payload: { kind: "clock" } },
      { ...event(4, { tick: 12 }), type: "environment_event", payload: { kind: "clock" } },
    ]);

    player.playNext();
    player.playNext();
    player.playNext();
    expect(player.snapshot().renderedPositions["chr_xiaoqing"]).toEqual({ x: 15, y: 6 });
    player.pause();

    expect(player.playNext()).toBeNull();
    expect(player.snapshot()).toMatchObject({
      displayTick: 11,
      displayed: [{ seq: 1 }, { seq: 2 }, { seq: 3 }],
      renderedPositions: { chr_xiaoqing: { x: 14, y: 6 } },
    });
  });

  it("收到帶 end_tick 的 path_rerouted 後改用新路徑與新時程", () => {
    const player = new PrefixPlayer({ chr_xiaoqing: { x: 0, y: 0 } }, 10);
    const rerouted: CommittedEvent = {
      ...event(2, { tick: 11 }),
      type: "environment_event",
      payload: {
        kind: "path_rerouted",
        path: [{ x: 1, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 1 }],
        end_tick: 14,
      },
    };
    player.enqueue([
      event(1, {
        tick: 10,
        endTick: 14,
        path: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }],
      }),
      rerouted,
      { ...event(3, { tick: 12 }), type: "environment_event", payload: { kind: "clock" } },
      { ...event(4, { tick: 14 }), type: "environment_event", payload: { kind: "clock" } },
    ]);
    player.playNext();
    player.playNext();
    expect(player.snapshot().renderedPositions["chr_xiaoqing"]).toEqual({ x: 1, y: 0 });
    player.playNext();
    expect(player.snapshot().renderedPositions["chr_xiaoqing"]).toEqual({ x: 1, y: 1 });
    player.playNext();
    expect(player.snapshot().renderedPositions["chr_xiaoqing"]).toEqual({ x: 3, y: 1 });
  });

  it("以引擎事件重播 wait 後的 TARGET_BUSY，停在最後的權威位置", () => {
    const base = createBuiltInSample("player-target-busy");
    const positions = {
      chr_xiaoqing: { x: 7, y: 9 },
      chr_azhe: { x: 9, y: 9 },
    };
    const initial = withStateHash({
      ...base,
      world: {
        ...base.world,
        characters: base.world.characters.map((character) => character.character_id === "chr_wenwen"
          ? { ...character, status: "away" as const, current_action: null }
          : {
              ...character,
              status: "active" as const,
              location_id: "loc_kitchen",
              position: positions[character.character_id as keyof typeof positions],
              current_action: null,
              conversation_id: null,
            }) as WorldState["characters"],
      },
      pendingDecisions: [],
      runtime: { ...base.runtime, decisions: {}, inFlight: {} },
    });
    const highIssued = issueFor(initial, "chr_xiaoqing");
    const lowIssued = issueFor(highIssued.newState, "chr_azhe");
    const highApplied = apply(
      lowIssued.newState,
      engineProposal(highIssued.context, engineOutput("interact_with")),
      new SeededRng("player-target-busy-high"),
    );
    expect(highApplied.ok).toBe(true);
    if (!highApplied.ok) throw new Error("high-id action was rejected");
    const lowApplied = apply(
      highApplied.newState,
      engineProposal(lowIssued.context, engineOutput("interact_with")),
      new SeededRng("player-target-busy-low"),
    );
    expect(lowApplied.ok).toBe(true);
    if (!lowApplied.ok) throw new Error("low-id action was rejected");

    const committed: CommittedEvent[] = [
      ...lowIssued.newState.events.slice(initial.events.length),
      ...highApplied.events,
      ...lowApplied.events,
    ];
    let state = lowApplied.newState;
    for (let tick = 0; tick < 4; tick += 1) {
      const step = advance(state, 1, new SeededRng(state.world.rng_state));
      committed.push(...step.events);
      state = step.newState;
      if (step.events.some((entry) =>
        entry.type === "action_interrupted" && entry.payload["reason"] === "TARGET_BUSY")) break;
    }

    const waited = committed.find((entry) =>
      entry.actor_id === "chr_xiaoqing" && entry.payload["kind"] === "movement_waited");
    const interrupted = committed.find((entry) =>
      entry.actor_id === "chr_xiaoqing" &&
      entry.type === "action_interrupted" && entry.payload["reason"] === "TARGET_BUSY");
    expect(waited?.payload).toMatchObject({
      position: positions.chr_xiaoqing,
      path: [positions.chr_xiaoqing],
    });
    expect(waited?.payload["end_tick"]).toEqual(expect.any(Number));
    expect(interrupted?.payload).toMatchObject({
      position: positions.chr_xiaoqing,
      path: [positions.chr_xiaoqing],
    });

    const player = new PrefixPlayer(initialPositions(initial), initial.world.sim_tick);
    player.enqueue(committed);
    expect(player.playAvailable()).toHaveLength(committed.length);
    const authoritative = state.world.characters.find((entry) =>
      entry.character_id === "chr_xiaoqing")?.position;
    expect(player.snapshot().renderedPositions["chr_xiaoqing"]).toEqual(authoritative);
    const originalPath = highApplied.events[0]?.payload["path"];
    expect(player.snapshot().renderedPositions["chr_xiaoqing"])
      .not.toEqual(Array.isArray(originalPath) ? originalPath[originalPath.length - 1] : undefined);
  });

  it("以引擎事件重播重疊中的中斷，採用引擎安置後的位置並停止舊路徑", () => {
    const base = createBuiltInSample("player-overlap-interrupt");
    const positions = {
      chr_xiaoqing: { x: 7, y: 9 },
      chr_azhe: { x: 9, y: 9 },
      chr_wenwen: { x: 11, y: 9 },
    };
    const initial = withStateHash({
      ...base,
      world: {
        ...base.world,
        characters: base.world.characters.map((character) => ({
          ...character,
          status: "active" as const,
          location_id: "loc_kitchen",
          position: positions[character.character_id as keyof typeof positions],
          current_action: null,
          conversation_id: null,
        })) as WorldState["characters"],
      },
      pendingDecisions: ["chr_xiaoqing", "chr_wenwen"].map((actorId) => ({
        actor_id: actorId,
        reason: "idle" as const,
        source_event_id: null,
        not_before_tick: base.world.sim_tick + 100,
      })),
      runtime: { ...base.runtime, decisions: {}, inFlight: {} },
    });
    const moveIssued = issueFor(initial, "chr_azhe");
    const moved = apply(
      moveIssued.newState,
      engineProposal(moveIssued.context, engineOutput("move_to")),
      new SeededRng("player-overlap-move"),
    );
    expect(moved.ok).toBe(true);
    if (!moved.ok) throw new Error("move action was rejected");
    const overlap = advance(moved.newState, 1, new SeededRng(moved.newState.world.rng_state));
    const overlappingPosition = overlap.newState.world.characters.find((entry) =>
      entry.character_id === "chr_azhe")?.position;
    expect(overlappingPosition).toEqual(positions.chr_wenwen);

    const readyToTalk: EngineState = {
      ...overlap.newState,
      pendingDecisions: overlap.newState.pendingDecisions.filter((pending) =>
        pending.actor_id !== "chr_xiaoqing"),
    };
    const talkIssued = issueFor(readyToTalk, "chr_xiaoqing");
    const talked = apply(
      talkIssued.newState,
      engineProposal(talkIssued.context, engineOutput("talk_to")),
      new SeededRng("player-overlap-talk"),
    );
    expect(talked.ok).toBe(true);
    if (!talked.ok) throw new Error("talk action was rejected");
    const interruption = talked.events.find((entry) =>
      entry.type === "action_interrupted" && entry.actor_id === "chr_azhe");
    const authoritative = talked.newState.world.characters.find((entry) =>
      entry.character_id === "chr_azhe")?.position;
    expect(authoritative).not.toEqual(overlappingPosition);
    expect(interruption?.payload).toMatchObject({
      position: authoritative,
      path: [authoritative],
      end_tick: talked.newState.world.sim_tick,
    });

    const committed = talked.newState.events.slice(initial.events.length);
    const player = new PrefixPlayer(initialPositions(initial), initial.world.sim_tick);
    player.enqueue(committed);
    expect(player.playAvailable()).toHaveLength(committed.length);
    expect(player.snapshot().renderedPositions["chr_azhe"]).toEqual(authoritative);
  });
});
