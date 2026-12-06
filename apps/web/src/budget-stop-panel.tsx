import type { SchedulerStopState } from "./scheduler.js";

export interface BudgetStopPanelProps {
  readonly stop: SchedulerStopState;
  readonly canClear: boolean;
  readonly awaitingReconciliation: boolean;
  readonly onClear: () => void;
}

export function BudgetStopPanel({
  stop,
  canClear,
  awaitingReconciliation,
  onClear,
}: BudgetStopPanelProps) {
  return (
    <div className="scheduler-stop" role="alert">
      <p><strong>{stop.kind === "stopped" ? "已停止" : "已暫停"}</strong>：{stop.message}</p>
      {awaitingReconciliation && (
        <p>確認後，花費以舊紀錄與新帳本相加計算，可能比實際多。</p>
      )}
      <button
        type="button"
        onClick={onClear}
        disabled={!canClear}
      >{awaitingReconciliation ? "確認並解除停止" : "解除停止"}</button>
      {!canClear && (
        <p>{stop.reason === "auth" ? "請先更正金鑰。" : "請先提高已用完的預算上限。"}</p>
      )}
    </div>
  );
}
