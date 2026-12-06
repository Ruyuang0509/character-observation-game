# 交接：DSH session 主持期間（2026-12-06 16:30–23:xx）

如願在 2026-12-06 讓 DeepSeek Harness 的 Claude session 暫時接手主持，當晚 23:00 要求停手、回到原本的環境繼續。這份記錄交還時的狀態，給接回來的主持人看。全部數字都是本 session 親自重跑的結果；Codex 與子 agent 的報告只當線索。

## 分支狀態（交還時）

| 分支 | 狀態 |
|---|---|
| `claude/project-thread-o34b9u`（整合） | 見文末〈最後一步〉。已含：PLAN-CHAIN-BUCKET（rs_m6.3）、COGV1-CONTRACTS（cog.v1 修訂 1.1，125 個定義）、07 續玩起點契約、LEGACY-BASELINE 舊寫者基準、COGV1-A（版本釘選、建局 starts）、PROVIDER-PERMIT、WEB-A |
| `codex/behaviour` | COGV1-B（§5 還原證據）+ COGV1-C（1.1 寫者）+ C 的修正，已合併（`dacef5b`）。切片 D 從這裡接著做 |
| `codex/ui` | M6-W（前端許可、80%／100%、硬停）＋修正，727 測試全過。**未合併**：要等切片 D 的後端帳本做好後一起合，否則真實遊玩路徑會對不上 |
| `codex/contracts`、`codex/qa-legacy`、`codex/provider-permit` | 已合併，可收工作樹 |

## 06 規格在引擎／後端切成四片

1. A 版本與 starts — 已合併。
2. B 還原證據（ResumeEvidence、舊檔還原診斷 restore_issues、移除匯入查私有 DB）— 已合併。
3. C 1.1 寫者（replay_trace／segments、decision_records、冷匯入重演、07 續玩起點、1 MiB）— 已合併（B 與 C 一起合，`dacef5b`）。延後的 review-bucket-3 defect 1、2 在這片解決（不中斷／同局讀檔／冷匯入／再匯出匯入四路待辦與派送順序一致）。
4. D 後端預算帳本 — **未開工**。工單已寫好：[briefs/cogv1-d-ledger.md](briefs/cogv1-d-ledger.md)（列出 M6-W 呼叫的每個端點）。

## 任務清單（剩下的）

- 派切片 D（`codex/behaviour`），審查後與 `codex/ui`（M6-W）一起合併，跑完整驗收（特別是驗收 9）。
- M7 候選版：照 `docs/plan/04-roadmap-milestones.md` §M7 固定候選提交，重跑 typecheck、單元、`python -B docs/contracts/validate.py`、完整 `npm run test:acceptance`，彙整 §12 #1–6、8、9、(a)–(c)。
- 20×12 地圖辨識需要 ≥10 位外部觀眾，只有如願能找人；沒人就記「未查證」。
- 追蹤（M7 後）：ReplayStep `issue` 與 DramaticDecisionRecord 沒有 context digest，代決與未完成租約的 `semantic_attempt_limit` 竄改在匯入時查不出（有模型回應的租約已用提案摘要核對）。
- 小尾巴：`apps/web/src/map-liveness.test.ts:534` 釘的 seed `afd9d6906cdb1637040f89d14d363d08` 是 32 碼，存檔契約只收 16 碼；要換成能真的產生過期租約的 16 碼 seed。
- 切片 D 開工前，`tests/fixtures/legacy` 還可加一個檢查：用現行引擎、照原規則版 rs_m6.1 重演 `42d04b5` 的交易帶，首個歧異應為無（M7 #6）；基準工具只量過 rs_m6.3 下的歧異（v181）。
- `tests/fixtures/legacy/` 的 `87c5eda` 沒找到「繞過占用者改道」存點（2,000 tick 內），照實記錄，沒有造假。

## 這段期間的主持人決定

- fix3 的 P1（匯入查同機私有 DB）：不再疊啟發式；舊檔分不清已租出／未租出時回 restore_issues，1.1 存檔帶 pending_decisions 才精確。
- 07（裁決 10 的格式）：快照維持未標記，1.1 標記與續玩段放外層封套；封套帶事件為空的前綴快照以便冷重建；續玩段不換規則版；前綴鏈頭每次匯入重綁。經力（geburah）覆核兩輪。
- 舊列版本不得猜：依 `tests/fixtures/legacy` 舊寫者實際寫出的版本表回填，無法辨識就標未知。
- scheduler_mode 預設 paid，mock 局不能取得付費許可。
- 1 MiB 上限以原始收到的位元組計。

## 環境注意事項（踩過的坑）

- **core.autocrlf=true**：檢出時 LF 會變 CRLF。`.gitattributes` 已把 `tests/fixtures/legacy/**` 與 `docs/contracts/examples/**` 設為 `-text`。舊工作樹第一次拉到這個設定後，要刪掉這兩個資料夾再 `git checkout --` 一次，位元組比對才會過。
- **後端用 Node 僅剝除型別模式啟動**（`npm run dev`）：TypeScript 參數屬性、enum 等非可剝除語法會讓後端起不來，但 vitest 照樣全過。engine／server／contracts 已開 `erasableSyntaxOnly`，typecheck 會擋。改後端後至少實際啟動一次。
- **Codex 偶爾留下孤兒 node 程序**，讓 `codex-task.ps1` 卡住不結束（last-message.md 已寫好但 status 還是 running）。確認輸出寫完後，結束那個子程序即可。
- **驗收固定用 8791／5175 埠**，同時只能跑一份。

## 相容性實測

用如願本機試玩資料庫的**副本**（`apps/server/cog.sqlite`，含 1,400 事件的 `run_17b4eb21df9e7ff7cfd0`）開啟切片 B 程式：讀局、存檔、匯出、原地讀檔（雜湊一致）、推進都正常；匯出檔冷匯入到別的玩家依裁決 3 回 422 PLAN_EVIDENCE_MISSING。舊局在本機可續玩，不能搬機。原始資料庫沒被改動。

## 最後一步

- 23:2x 切片 B＋C（含 C 的修正 `dda23bc`）已合併進整合分支：`dacef5b`。
- 在 `dacef5b` 上重跑：typecheck 通過、單元測試 708/708、`validate.py` 821 項、舊寫者 fixture 清單 60/60、完整驗收 13/13（驗收 1 跑滿 10 分鐘）。
- 用如願試玩資料庫副本在 `dacef5b` 的真實 dev server 上重測：舊長局讀局、存檔、原地讀檔（雜湊一致）、推進正常；portable 匯出依 06:379 回 422 REPLAY_EVIDENCE_MISSING（舊局沒有交易帶，不能搬機）。
- 交還時沒有任何 Codex 工作在跑。`codex/ui`（M6-W）未合併，等切片 D。
- 下一步：派 [briefs/cogv1-d-ledger.md](briefs/cogv1-d-ledger.md)（切片 D），之後與 `codex/ui` 一起合併並跑驗收 9。
