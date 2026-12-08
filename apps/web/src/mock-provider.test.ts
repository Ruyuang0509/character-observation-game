import { describe, expect, it } from "vitest";

import type {
  CommittedEvent,
  DecisionContext,
  ModelOutput,
  PendingDecision,
} from "@cog/contracts";
import {
  createBuiltInSample,
  issueDecision,
  nextEventChainHash,
  withStateHash,
  type CanonicalJsonValue,
  type EngineState,
} from "@cog/engine";

import { MockProvider } from "./mock-provider.js";
import { whitelistModelOutput, type ProviderResult } from "./provider.js";

function successfulOutput(result: ProviderResult): ModelOutput {
  if (result.kind !== "success") throw new Error(`預期成功，實際為 ${result.kind}`);
  const output = whitelistModelOutput(result.output);
  if (output === null) throw new Error("mock 輸出未通過白名單解析");
  return output;
}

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

function contextFor(
  state: EngineState,
  actorId: string,
  decisionId: string,
): DecisionContext {
  const prepared = withDramaticTrigger(state, actorId);
  return issueDecision(prepared.state, {
    actorId,
    decisionId,
    turnId: 1,
    leaseExpiresAt: "2030-01-01T00:00:00.000Z",
    maxModelCalls: 3,
    trigger: prepared.trigger,
  }).context;
}

function context(): DecisionContext {
  return contextFor(createBuiltInSample(), "chr_xiaoqing", "dec_01testcontext");
}

describe("MockProvider", () => {
  it("正常模式對相同情境產生相同合法選項並逐次計數", async () => {
    const provider = new MockProvider("normal");
    const first = await provider.request(context());
    const second = await provider.request(context());
    expect(first).toEqual(second);
    expect(first.kind).toBe("success");
    expect(provider.requestCount).toBe(2);
  });

  it("亂來模式先回傳刻意違規內容，修復時改回正常內容", async () => {
    const provider = new MockProvider("chaotic");
    const first = await provider.request(context());
    const repaired = await provider.request(context(), { kind: "rules", details: ["物品不在手上"] });
    expect(first.kind).toBe("success");
    if (first.kind === "success") {
      expect((first.output as { item_id: string }).item_id).toBe("itm_pudding");
    }
    expect(repaired.kind).toBe("success");
    expect(repaired).not.toEqual(first);
  });

  it("規則拒絕後仍只從權威端提供的選項重選，不強制改用 wait", async () => {
    const provider = new MockProvider("normal");
    const original = context();
    const move = original.legal_actions.find((action) => action.action_type === "move_to");
    const option = move?.options[0];
    if (move === undefined || option === undefined) throw new Error("測試情境缺少 move_to");
    const moveOnly = {
      ...original,
      legal_actions: [{ ...move, options: [option] }],
    } as DecisionContext;
    const repaired = await provider.request(moveOnly, {
      kind: "rules",
      details: ["The action or target was not offered."],
    });
    expect(successfulOutput(repaired)).toMatchObject({
      action_type: "move_to",
      target_id: option.target_id,
    });
  });

  it("信任權威端的 legal_actions，不在 mock 內排除 room", async () => {
    const sample = createBuiltInSample();
    const original = contextFor({
      ...sample,
      world: {
        ...sample.world,
        characters: sample.world.characters.map((character) => character.character_id === "chr_azhe"
          ? { ...character, location_id: "loc_room_xiaoqing", position: { x: 2, y: 3 } }
          : character) as typeof sample.world.characters,
      },
    }, "chr_xiaoqing", "dec_01mockfarroom");
    const talk = original.legal_actions.find((action) => action.action_type === "talk_to");
    const room = talk?.options.find((option) => option.target_id === "room");
    if (talk === undefined || room === undefined) throw new Error("測試情境缺少 room talk_to");
    const roomOnly = {
      ...original,
      legal_actions: [{ ...talk, options: [room] }],
      visible_state: {
        ...original.visible_state,
        location: { ...original.visible_state.location, exits: ["loc_hall"] },
        characters_present: original.visible_state.characters_present.map((character) => ({
          ...character,
          distance_tiles: 3,
        })),
      },
    } as DecisionContext;

    const result = await new MockProvider("normal").request(roomOnly);
    expect(successfulOutput(result)).toMatchObject({
      action_type: "talk_to",
      target_id: "room",
    });
  });

  it("持有物不能食用時選擇合法的 place 模式", async () => {
    const original = contextFor(
      createBuiltInSample(),
      "chr_azhe",
      "dec_01mockitemmode",
    );
    const useItem = original.legal_actions.find((action) => action.action_type === "use_item");
    if (useItem === undefined) throw new Error("測試情境缺少 use_item");
    const useOnly = { ...original, legal_actions: [useItem] } as DecisionContext;

    const result = await new MockProvider("normal").request(useOnly);
    const output = successfulOutput(result);
    expect(output.action_type).toBe("use_item");
    expect(output.item_mode).toBe("place");
  });

  it("拒答與逾時模式回傳明確結果並計數", async () => {
    const refusal = new MockProvider("refusal");
    const timeout = new MockProvider("timeout");
    expect((await refusal.request(context())).kind).toBe("refusal");
    expect((await timeout.request(context())).kind).toBe("timeout");
    expect(refusal.requestCount).toBe(1);
    expect(timeout.requestCount).toBe(1);
  });

  it.each([
    {
      mode: "auth",
      category: "auth",
      status: 401,
      retryAfterMs: null,
    },
    {
      mode: "quota",
      category: "quota",
      status: 402,
      retryAfterMs: null,
    },
    {
      mode: "rate_limited",
      category: "rate_limited",
      status: 429,
      retryAfterMs: 5_000,
    },
  ] as const)("$mode 模式回傳 $category 供應商錯誤並逐次計數", async ({
    mode,
    category,
    status,
    retryAfterMs,
  }) => {
    const provider = new MockProvider(mode);

    expect(await provider.request(context())).toEqual({
      kind: "provider_error",
      category,
      status,
      retryAfterMs,
      providerRequestId: null,
      latencyMs: 0,
    });
    expect(provider.requestCount).toBe(1);
  });
});
