import { describe, expect, it } from "vitest";

import { createBuiltInSample, issueDecision } from "@cog/engine";

import { MockProvider } from "./mock-provider.js";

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
