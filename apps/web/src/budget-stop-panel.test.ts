import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { BudgetStopPanel } from "./budget-stop-panel.js";

describe("BudgetStopPanel", () => {
  it("renders the conservative reconciliation warning next to its confirm action", () => {
    const html = renderToStaticMarkup(createElement(BudgetStopPanel, {
      stop: {
        kind: "stopped",
        reason: "budget_hard_stop",
        message: "本局曾達預算硬停。",
      },
      canClear: true,
      awaitingReconciliation: true,
      onClear: vi.fn(),
    }));

    expect(html).toContain("確認後，花費以舊紀錄與新帳本相加計算，可能比實際多。");
    expect(html).toContain(">確認並解除停止</button>");
  });

  it("renders the exact over-cap stop text in the visible alert", () => {
    const html = renderToStaticMarkup(createElement(BudgetStopPanel, {
      stop: {
        kind: "stopped",
        reason: "paid_dispatch",
        message: "修復內容超過上限，已停止送出。",
      },
      canClear: true,
      awaitingReconciliation: false,
      onClear: vi.fn(),
    }));

    expect(html).toContain('role="alert"');
    expect(html).toContain("修復內容超過上限，已停止送出。");
  });
});
