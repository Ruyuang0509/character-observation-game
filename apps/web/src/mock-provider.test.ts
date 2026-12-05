import { describe, expect, it } from "vitest";

import type { DecisionContext, ModelOutput } from "@cog/contracts";
import { createBuiltInSample, issueDecision } from "@cog/engine";

import { MockProvider } from "./mock-provider.js";
import { whitelistModelOutput, type ProviderResult } from "./provider.js";

function successfulOutput(result: ProviderResult): ModelOutput {
  if (result.kind !== "success") throw new Error(`預期成功，實際為 ${result.kind}`);
  const output = whitelistModelOutput(result.output);
  if (output === null) throw new Error("mock 輸出未通過白名單解析");
  return output;
}

function context() {
  return issueDecision(createBuiltInSample(), {
    actorId: "chr_xiaoqing",
    decisionId: "dec_01testcontext",
    turnId: 1,
    leaseExpiresAt: "2030-01-01T00:00:00.000Z",
    maxModelCalls: 3,
  }).context;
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

  it("規則拒絕後改用 wait，不會重送相同違規選項", async () => {
    const provider = new MockProvider("normal");
    const repaired = await provider.request(context(), {
      kind: "rules",
      details: ["The action or target was not offered."],
    });
    expect(successfulOutput(repaired).action_type).toBe("wait");
  });

  it("不會選 room 或超出兩格的談話對象", async () => {
    const sample = createBuiltInSample();
    const original = issueDecision({
      ...sample,
      world: {
        ...sample.world,
        characters: sample.world.characters.map((character) => character.character_id === "chr_azhe"
          ? { ...character, location_id: "loc_room_xiaoqing", position: { x: 2, y: 3 } }
          : character) as typeof sample.world.characters,
      },
    }, {
      actorId: "chr_xiaoqing",
      decisionId: "dec_01mockfarroom",
      turnId: 1,
      leaseExpiresAt: "2030-01-01T00:00:00.000Z",
      maxModelCalls: 3,
    }).context;
    const talk = original.legal_actions.find((action) => action.action_type === "talk_to");
    const wait = original.legal_actions.find((action) => action.action_type === "wait");
    if (talk === undefined || wait === undefined) throw new Error("測試情境缺少 talk_to 或 wait");
    const farContext = {
      ...original,
      legal_actions: [talk, wait],
      visible_state: {
        ...original.visible_state,
        location: { ...original.visible_state.location, exits: ["loc_hall"] },
        characters_present: original.visible_state.characters_present.map((character) => ({
          ...character,
          distance_tiles: 3,
        })),
      },
    } as DecisionContext;

    const result = await new MockProvider("normal").request(farContext);
    expect(successfulOutput(result).action_type).toBe("wait");
  });

  it("持有物不能食用時選擇合法的 place 模式", async () => {
    const original = issueDecision(createBuiltInSample(), {
      actorId: "chr_azhe",
      decisionId: "dec_01mockitemmode",
      turnId: 1,
      leaseExpiresAt: "2030-01-01T00:00:00.000Z",
      maxModelCalls: 3,
    }).context;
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
