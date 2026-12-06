import { describe, expect, it } from "vitest";
import { validatorFor, type BudgetState } from "@cog/contracts";

import { BudgetGuard, type BudgetDimension } from "./budget-guard.js";

describe("BudgetGuard", () => {
  it("五次上限在第四次警告、第五次仍允許，第六次才拒絕", () => {
    const warnings: BudgetDimension[] = [];
    const guard = new BudgetGuard({
      limits: { maxCalls: 5 },
      onWarning: (warning) => { warnings.push(warning.dimension); },
    });

    expect([guard.tryStartCall(), guard.tryStartCall(), guard.tryStartCall()]).toEqual([
      true,
      true,
      true,
    ]);
    expect(warnings).toEqual([]);
    expect(guard.tryStartCall()).toBe(true);
    expect(warnings).toEqual(["calls"]);
    expect(guard.tryStartCall()).toBe(true);
    expect(guard.tryStartCall()).toBe(false);
  });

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

  it.each([
    ["calls", { calls: 600, settled_usd: 0.1, reserved_usd: 0, settled_tokens: 10, reserved_tokens: 0 }],
    ["usd", { calls: 10, settled_usd: 0.5, reserved_usd: 0, settled_tokens: 10, reserved_tokens: 0 }],
    ["tokens", { calls: 10, settled_usd: 0.1, reserved_usd: 0, settled_tokens: 2_000_000, reserved_tokens: 0 }],
  ] as const)("權威帳本能分辨 %s 先耗盡", (dimension, used) => {
    const state: BudgetState = {
      limits: { calls: 600, usd: 0.5, tokens: 2_000_000 },
      used,
      available: {
        calls: Math.max(0, 600 - used.calls),
        usd: Math.max(0, 0.5 - used.settled_usd - used.reserved_usd),
        tokens: Math.max(0, 2_000_000 - used.settled_tokens - used.reserved_tokens),
      },
      thresholds: {
        warning_limits: dimension === "calls" ? ["calls"] : dimension === "usd" ? ["usd"] : [],
        exhausted_limits: [dimension],
        awaiting_resume: false,
        waiting_for_settlement: false,
        hard_stopped: true,
      },
    };
    expect(validatorFor<BudgetState>("BudgetState")(state)).toBe(true);
    const guard = new BudgetGuard();

    guard.applyAuthoritativeState(state);

    expect(guard.stopReasons).toEqual([dimension]);
    expect(guard.view.exhaustedLimits).toEqual([dimension]);
  });

  it("美元警告以已結算加預留計算，但預留占滿只顯示等待結算", () => {
    const state: BudgetState = {
      limits: { calls: 600, usd: 0.5, tokens: 2_000_000 },
      used: {
        calls: 20,
        settled_usd: 0.3,
        reserved_usd: 0.2,
        settled_tokens: 100,
        reserved_tokens: 300,
      },
      available: { calls: 580, usd: 0, tokens: 1_999_600 },
      thresholds: {
        warning_limits: ["usd"],
        exhausted_limits: [],
        awaiting_resume: false,
        waiting_for_settlement: true,
        hard_stopped: false,
      },
    };
    expect(validatorFor<BudgetState>("BudgetState")(state)).toBe(true);
    const guard = new BudgetGuard();

    guard.applyAuthoritativeState(state);

    expect(guard.stopReason).toBeNull();
    expect(guard.view).toMatchObject({
      settledUsd: 0.3,
      reservedUsd: 0.2,
      warningLimits: ["usd"],
      exhaustedLimits: [],
      waitingForSettlement: true,
      hardStopped: false,
    });
  });

  it("independently exposes pending ledger reconciliation without inventing a hard stop", () => {
    const guard = new BudgetGuard();
    guard.setPendingReconciliation(true);

    expect(guard.view).toMatchObject({
      pendingReconciliation: true,
      hardStopped: false,
      awaitingResume: false,
    });

    guard.setPendingReconciliation(false);
    expect(guard.view.pendingReconciliation).toBe(false);
  });
});
