import { describe, expect, it } from "vitest";
import type { SaveSnapshot, WorldState } from "@cog/contracts";

import {
  SeededRng,
  advance,
  apply,
  resumeEvidenceFromState,
  stateFromSnapshotAndResumeEvidence,
  withStateHash,
  type EngineState,
} from "../src/index.js";
import {
  character,
  giveItem,
  issue,
  kitchenState,
  outputFor,
  proposal,
} from "./helpers.js";

function snapshot(state: EngineState): SaveSnapshot {
  return {
    schema_version: "cog.v1",
    save_id: "sav_resumeevidence01",
    run_id: state.world.run_id,
    created_at: "2030-01-01T00:00:00.000Z",
    label: "resume evidence test",
    versions: {
      engine_version: "0.1.0",
      ruleset_version: state.runtime.rulesetVersion ?? "rs_m6.3",
      content_version: state.worldConfig.content_version,
      prompt_template_version: "pt_char_action.1",
      log_template_version: "lt_zh_tw.1",
    },
    seed: "resume-evidence-seed",
    world_config: state.worldConfig,
    profiles: state.profiles as SaveSnapshot["profiles"],
    state: state.world,
    memories: state.memories,
    events: state.events,
    event_chain_head: state.eventChainHead,
  };
}

function restore(state: EngineState): EngineState {
  return stateFromSnapshotAndResumeEvidence(snapshot(state), resumeEvidenceFromState(state), {
    rulesetVersion: state.runtime.rulesetVersion ?? "rs_m6.3",
    worldConfig: state.worldConfig,
  });
}

function start(
  state: EngineState,
  actorId: string,
  output: ReturnType<typeof outputFor>,
): EngineState {
  const issued = issue(state, actorId);
  const result = apply(
    issued.state,
    proposal(issued.context, output),
    new SeededRng(issued.state.world.rng_state),
  );
  expect(result.ok, JSON.stringify(result.ok ? null : result.error)).toBe(true);
  if (!result.ok) throw new Error("Expected action to start.");
  return result.newState;
}

function expectContinuationEqual(left: EngineState, right: EngineState, ticks: number): void {
  const live = advance(left, ticks, new SeededRng(left.world.rng_state));
  const resumed = advance(right, ticks, new SeededRng(right.world.rng_state));
  expect(resumed.events).toEqual(live.events);
  expect(resumed.newState.world).toEqual(live.newState.world);
  expect(resumed.newState.pendingDecisions).toEqual(live.newState.pendingDecisions);
  expect(resumed.newState.runtime.inFlight).toEqual(live.newState.runtime.inFlight);
  expect(resumed.newState.runtime.items).toEqual(live.newState.runtime.items);
  expect(resumed.newState.runtime.awaitingReply).toEqual(live.newState.runtime.awaitingReply);
}

describe("resume evidence", () => {
  it("round-trips both mid-path arbitration cut points and their next hashes", () => {
    const started = start(
      kitchenState(),
      "chr_xiaoqing",
      outputFor("move_to", { target_id: "loc_living", intent: "去客廳看看" }),
    );
    const progressed = advance(
      started,
      1,
      new SeededRng(started.world.rng_state),
    ).newState;
    const mover = character(progressed, "chr_xiaoqing");
    const current = mover.current_action;
    const inFlight = progressed.runtime.inFlight["chr_xiaoqing"];
    if (current === null || inFlight === undefined) throw new Error("Expected a mid-path action.");

    const occupiedVacatedTile = withStateHash({
      ...progressed,
      world: {
        ...progressed.world,
        characters: progressed.world.characters.map((entry) =>
          entry.character_id === "chr_azhe"
            ? { ...entry, position: current.path?.[0] ?? entry.position }
            : entry) as WorldState["characters"],
      },
    });
    const firstRestore = restore(occupiedVacatedTile);
    expect(firstRestore.runtime.inFlight["chr_xiaoqing"]).toEqual(
      occupiedVacatedTile.runtime.inFlight["chr_xiaoqing"],
    );
    expectContinuationEqual(occupiedVacatedTile, firstRestore, 2);

    const failedRerouteCut = {
      ...occupiedVacatedTile,
      runtime: {
        ...occupiedVacatedTile.runtime,
        inFlight: {
          ...occupiedVacatedTile.runtime.inFlight,
          chr_xiaoqing: {
            ...inFlight,
            pathIndex: occupiedVacatedTile.runtime.inFlight["chr_xiaoqing"]?.pathIndex ?? 0,
            occupiedTilesAtCommit:
              occupiedVacatedTile.runtime.inFlight["chr_xiaoqing"]?.occupiedTilesAtCommit ?? [],
            rerouteAttempted: true,
          },
        },
      },
    };
    const secondRestore = restore(failedRerouteCut);
    expect(secondRestore.runtime.inFlight["chr_xiaoqing"]?.rerouteAttempted).toBe(true);
    expectContinuationEqual(failedRerouteCut, secondRestore, 2);
  });

  it("keeps the non-owner captured at the start of an in-flight consume", () => {
    const holding = giveItem(kitchenState(), "chr_xiaoqing", "itm_pudding");
    const consuming = start(
      holding,
      "chr_xiaoqing",
      outputFor("use_item", {
        item_id: "itm_pudding",
        item_mode: "consume",
        intent: "把布丁吃完",
      }),
    );
    expect(consuming.runtime.inFlight["chr_xiaoqing"]?.itemOwnerAtStart).toBe("chr_wenwen");
    const resumed = restore(consuming);
    expect(resumed.runtime.inFlight["chr_xiaoqing"]?.itemOwnerAtStart).toBe("chr_wenwen");
    expect(resumed.runtime.items["itm_pudding"]?.ownerId).toBe("chr_wenwen");
    expectContinuationEqual(consuming, resumed, 2);
  });

  it("preserves a full ordered pending list and requeues an open lease once", () => {
    const firstIssued = issue(kitchenState(), "chr_xiaoqing");
    const secondIssued = issue(firstIssued.state, "chr_azhe");
    const evidence = resumeEvidenceFromState(secondIssued.state);
    expect(evidence.pending_decisions.map((pending) => pending.actor_id))
      .toEqual(["chr_azhe", "chr_xiaoqing"]);
    const resumed = stateFromSnapshotAndResumeEvidence(
      snapshot(secondIssued.state),
      evidence,
      { rulesetVersion: "rs_m6.3", worldConfig: secondIssued.state.worldConfig },
    );
    expect(resumed.runtime.decisions).toEqual({});
    expect(resumed.pendingDecisions).toEqual(evidence.pending_decisions);
    expect(new Set(resumed.pendingDecisions.map((pending) =>
      pending.actor_id + ":" + pending.source_event_id)).size)
      .toBe(resumed.pendingDecisions.length);
  });

  it("restores an awaiting reply and a pending plan completion exactly", () => {
    const talking = start(
      kitchenState(),
      "chr_xiaoqing",
      outputFor("talk_to", {
        target_id: "chr_azhe",
        utterance: "你等等會回答嗎？",
        intent: "等待回答",
      }),
    );
    const waiting = advance(
      talking,
      10,
      new SeededRng(talking.world.rng_state),
      { stopWhen: (state) => state.runtime.awaitingReply?.["chr_xiaoqing"] !== undefined },
    ).newState;
    expect(waiting.runtime.awaitingReply?.["chr_xiaoqing"]).toBeDefined();
    const waitingRestore = restore(waiting);
    expect(waitingRestore.runtime.awaitingReply).toEqual(waiting.runtime.awaitingReply);
    expectContinuationEqual(waiting, waitingRestore, 1);

    const planned = start(
      kitchenState(),
      "chr_wenwen",
      outputFor("wait", { wait_minutes: 1, intent: "完成眼前安排" }),
    );
    const completed = advance(
      planned,
      10,
      new SeededRng(planned.world.rng_state),
      { stopWhen: (state) => state.pendingDecisions.some((pending) =>
        pending.actor_id === "chr_wenwen" && pending.reason === "plan_complete") },
    ).newState;
    expect(completed.pendingDecisions.some((pending) => pending.reason === "plan_complete")).toBe(true);
    const completedRestore = restore(completed);
    expect(completedRestore.pendingDecisions).toEqual(completed.pendingDecisions);
    expectContinuationEqual(completed, completedRestore, 1);
  });
});
