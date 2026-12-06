import { Children, createElement, isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { BudgetReconciliationPanel, BudgetStopPanel } from "./budget-stop-panel.js";

describe("BudgetStopPanel", () => {
  it("does not render reconciliation wording for an ordinary hard stop", () => {
    const html = renderToStaticMarkup(createElement(BudgetStopPanel, {
      stop: {
        kind: "stopped",
        reason: "budget_hard_stop",
        message: "本局曾達預算硬停。",
      },
      canClear: true,
      onClear: vi.fn(),
    }));

    expect(html).not.toContain("確認後，花費以舊紀錄與新帳本相加計算，可能比實際多。");
    expect(html).toContain(">解除停止</button>");
  });

  it("renders an independent reconciliation confirm control with the exact warning", () => {
    const onConfirm = vi.fn();
    const panel = BudgetReconciliationPanel({ onConfirm });
    const html = renderToStaticMarkup(panel);

    expect(html).toContain('role="alert"');
    expect(html).toContain("確認後，花費以舊紀錄與新帳本相加計算，可能比實際多。");
    expect(html).toContain(">確認並繼續</button>");

    const button = Children.toArray(panel.props.children).find((child) =>
      isValidElement(child) && child.type === "button") as ReactElement<{ onClick: () => void }> | undefined;
    expect(button).toBeDefined();
    button?.props.onClick();
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it("renders the exact over-cap stop text in the visible alert", () => {
    const html = renderToStaticMarkup(createElement(BudgetStopPanel, {
      stop: {
        kind: "stopped",
        reason: "paid_dispatch",
        message: "修復內容超過上限，已停止送出。",
      },
      canClear: true,
      onClear: vi.fn(),
    }));

    expect(html).toContain('role="alert"');
    expect(html).toContain("修復內容超過上限，已停止送出。");
  });
});
