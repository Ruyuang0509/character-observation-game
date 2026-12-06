import type { SchedulerStopState } from "./scheduler.js";

export interface BudgetStopPanelProps {
  readonly stop: SchedulerStopState;
  readonly canClear: boolean;
  readonly onClear: () => void;
}

export function BudgetStopPanel({
  stop,
  canClear,
  onClear,
}: BudgetStopPanelProps) {
  return (
    <div className="scheduler-stop" role="alert">
      <p><strong>{stop.kind === "stopped" ? "已停止" : "已暫停"}</strong>：{stop.message}</p>
      <button
        type="button"
        onClick={onClear}
        disabled={!canClear}
      >解除停止</button>
      {!canClear && (
        <p>{stop.reason === "auth" ? "請先更正金鑰。" : "請先提高已用完的預算上限。"}</p>
      )}
    </div>
  );
}

export interface BudgetReconciliationPanelProps {
  readonly onConfirm: () => void;
}

export function BudgetReconciliationPanel({
  onConfirm,
}: BudgetReconciliationPanelProps) {
  return (
    <div className="scheduler-stop" role="alert">
      <p>確認後，花費以舊紀錄與新帳本相加計算，可能比實際多。</p>
      <button type="button" onClick={onConfirm}>確認並繼續</button>
    </div>
  );
}
