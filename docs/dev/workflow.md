# 開發流程：GPT 寫、Claude 收尾

這份是給協調開發的 Claude 和實作者（Codex）的工作規則。目標有三個：工作不會因為某一步中斷而默默停住、你已付費的 GPT 算力能同時跑好幾份工作、Claude 的用量集中在判斷而不是打字。

## 1. 先提交，再審查

昨晚的停擺是因為「審查」那一步在等待時中斷，前端早就寫好卻一直沒提交，十一小時沒人發現。規則：

- **Codex 一跑完就提交並推上去**，不論成功或失敗。`scripts/dev/codex-task.ps1` 會自動做：跑完後 `git add -A`、提交訊息標 `WIP(codex)` 與結束碼、推到這個 worktree 的分支。審查是之後的另一步，中斷了也不會丟東西。
- **每次執行都寫狀態檔** `.codex-run/<任務>/status.json`（開始時間、結束時間、結束碼、提交編號）。`.codex-run/` 不進 git。
- **協調的 Claude 要排定回報。** 開一個 Codex 任務時，同時用排程提醒自己在 30、60、120 分鐘後檢查狀態檔與分支上的最新提交；兩次檢查之間沒有新提交、也沒有結束紀錄，就當作卡住，直接回報給使用者，不要再等。

## 2. 多個 Codex 同時做，各用一個 worktree

一個資料夾一次只給一個 Codex。要並行時用 `scripts/dev/new-worktree.ps1` 開獨立的工作資料夾：

```powershell
.\scripts\dev\new-worktree.ps1 -Name provider -Base claude/project-thread-h7n99l
# 建立 ..\cog-wt\provider，分支 codex/provider
```

切工作的原則：

- **以套件為界**：`packages/engine`、`packages/contracts`、`apps/server`、`apps/web`、新套件各歸一份工作。兩份工作不改同一個套件。
- **契約先行**：要改 `packages/contracts` 的工作先單獨做完並合併，其他工作再從它開分支。
- **各自安裝**：每個 worktree 都要自己安裝（node_modules 不共用）。在你的 Windows 電腦上用 `npm ci --ignore-scripts`：一般的 `npm install` 會讓 better-sqlite3 去編譯原生模組，而電腦上沒有 Visual Studio（套件本身附 Windows 預編檔，不需要編譯）。`new-worktree.ps1 -Install` 已經這樣做。
- **Codex 參數**：模型用 `gpt-5.6-sol`，沙箱加 `-c windows.sandbox=unelevated`；兩支腳本已內建。
- 做完、審完、合併後用 `git worktree remove ..\cog-wt\<名稱>` 收掉。

## 3. 分工

| 誰 | 做什麼 |
|---|---|
| Codex（GPT） | 依任務說明寫程式與測試、跑測試、第二輪交叉審查（`codex-review.ps1`） |
| Claude | 寫任務說明（`docs/dev/briefs/`）、看 diff 與測試結果、修小問題、合併、對使用者回報 |

- 任務說明要寫清楚：範圍（可以改哪些資料夾）、驗收條件（哪些測試要過）、不能做的事。範例：[briefs/provider-anthropic.md](briefs/provider-anthropic.md)。
- Claude 審查時只讀 `git diff` 與測試輸出，不要整個檔案重讀。
- 交叉審查：`.\scripts\dev\codex-review.ps1 -Base <基準分支>` 讓 GPT 看同一份 diff，結果寫到 `.codex-run/review-*.md`。Claude 再判斷哪些要修。

## 4. 測試

- 修失敗時只重跑失敗的測試（`npx vitest run <檔案>`），全部通過後再跑一次完整的 `npm test`。
- 不需要金鑰的測試永遠用模擬供應商或錄好的回應（`packages/provider-anthropic` 的 replay 模式），不在測試裡花真錢。

## 5. 無交易帶的舊存檔還原

- **M7 書面例外（乙，2026-12-07）：**版號範圍為 `rs_core.1`（writer `87c5eda`）的未標記／contract 1.0 前綴。只要沒有完整交易帶，即使公開快照看似能自行重建，也一律標為「前綴未逐版驗證」；bare 或 portable 匯入必須在新增 run／save 前回 422，能定位時由 `restore_issues` 逐一指出缺少租約證據的角色。這類前綴不得寫成 07 規格的可攜續玩起點；只有同一局原地讀檔可使用下列、能對回存點的私有證據。
- 同機原地讀檔可以使用與寫者、存點及來源相符的私有狀態。未結租約必須用該規則版的 `enqueuePendingDecision` 依原到期 tick 放回佇列；同 tick 依角色 ID 排序，不可只把租約接在私有佇列尾端。
- `rs_core.1` 的 idle 租約若只有到期 tick 缺失，採本機續玩例外：只把該租約的到期 tick 設成存點 tick，同 tick 仍依角色 ID 排序，並在本局留下 `local_continuation_exception`。這個標記不可清除、不可產生續玩起點，也不可作為 portable 證據；原存檔列不得改寫。
- 裸檔若容許兩種會改變下一位角色的租約歷史，匯入回 422，`restore_issues` 逐一列出缺少租約證據的角色，且不得新增 run 或 save。兩條路徑都有完整證據時，完整有序佇列必須相同；只有本機證據充分時，允許原地 200、裸檔 422。
- 本機例外應向玩家顯示「已依存點重排，下一位角色可能與原局不同」。目前既有 load 回應與前端沒有可承載此訊息的玩家通知欄位；本票禁止契約變更，因此只保存內部例外標記，未新增回應欄位或自訂標頭。
