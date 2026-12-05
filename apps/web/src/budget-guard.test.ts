import { describe, expect, it } from "vitest";

import { BudgetGuard, type BudgetDimension } from "./budget-guard.js";

describe("BudgetGuard", () => {
  it("呼叫次數到 80% 提示一次，到上限後拒絕下一次呼叫", () => {
    const warnings: BudgetDimension[] = [];
    const guard = new BudgetGuard({
      limits: { maxCalls: 5 },
      onWarning: (warning) => { warnings.push(warning.dimension); },
    });

    expect(Array.from({ length: 5 }, () => guard.tryStartCall())).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
    expect(guard.stopReason).toBe("calls");
    expect(guard.tryStartCall()).toBe(false);
    expect(guard.usage.calls).toBe(5);
    expect(warnings.filter((warning) => warning === "calls")).toHaveLength(1);
  });

  it("輸入、輸出與快取 token 全部計入 token 上限", () => {
    const guard = new BudgetGuard({ limits: { maxTokens: 100 } });
    guard.recordUsage({
      inputTokens: 40,
      outputTokens: 20,
      cacheReadInputTokens: 30,
      cacheCreationInputTokens: 10,
    });
    expect(guard.usage.tokens).toBe(100);
    expect(guard.stopReason).toBe("tokens");
  });

  it("估算美元到上限時硬停", () => {
    const guard = new BudgetGuard({ limits: { maxUsd: 0.5 } });
    guard.recordUsage({ estimatedUsd: 0.2 });
    expect(guard.stopReason).toBeNull();
    guard.recordUsage({ estimatedUsd: 0.3 });
    expect(guard.usage.usd).toBeCloseTo(0.5);
    expect(guard.stopReason).toBe("usd");
  });

  it("提高上限並手動解除後可繼續", () => {
    const guard = new BudgetGuard({ limits: { maxCalls: 1 } });
    expect(guard.tryStartCall()).toBe(true);
    expect(guard.tryStartCall()).toBe(false);
    guard.updateLimits({ maxCalls: 2 });
    guard.clearStop();
    expect(guard.tryStartCall()).toBe(true);
  });

  it("新遊戲可重設用量，但保留玩家設定的上限", () => {
    const guard = new BudgetGuard({ limits: { maxCalls: 2 } });
    expect(guard.tryStartCall()).toBe(true);
    guard.resetUsage();

    expect(guard.usage).toEqual({ calls: 0, tokens: 0, usd: 0 });
    expect(guard.limits.maxCalls).toBe(2);
    expect(guard.stopReason).toBeNull();
  });
});
