# state_version 與分段推進：問題、修法、相容性待查

狀態：**已裁決 (C)，不改契約（2026-12-05）。**下面「提議的修法」這一節不做，留著當背景。來源：2026-12-05 移動規則顧問輪，引擎顧問第二、三輪的發現；三位顧問第三輪一致認為，只要不處理這個問題，「分段推進的完整事件鏈與 `state_hash` 相等」這條斷言就不可能通過。

## 裁決 (C)

三位顧問（引擎與決定性、存檔相容與契約、QA）跑了五輪，最後一輪三人一致 ACCEPT。

- **不改契約。**`state_version` 維持「每筆已提交交易恰好加 1」，是並行計數器。`cog.v1` schema、`validate.py`、規格第 5 節第 9 步和第 5.14 節、範例、既有測試全部不動，舊存檔也不用遷移。
- Codex 做相容性檢查時發現兩件事：
  - 改成每 tick 加 1 會直接違反 schema 第 23 行和 `validate.py` 約第 215 行；
  - `STALE_CONTEXT` 比的是實體的 `read_set` 版本和對話句數，不比全域版本，所以不受影響。
- **跨切法比的是世界內容**，判準寫在 [docs/plan/04 的 M6 出口 (a)](../plan/04-roadmap-milestones.md)：
  - 四路沿用錄下的 `proposal_id` 和決策輸出，`base_state_version`、`context_digest` 由各路當下的租約填入。
  - 事件逐筆依序比對，只略過事件頂層的 `state_version`，其餘欄位（包括 `payload`）全部比。
  - `world_hash` 必須相等。它是 `WorldState` 這 12 欄組成的物件，取 canonical JSON（UTF-8）後算 SHA-256：`schema_version`、`sim_tick`、`last_event_seq`、`rng_state`、`characters`、`relationships`、`objects`、`items`、`conversations`、`threads`、`knowledge`、`environment`。只排除頂層的 `run_id`、`state_version`、`state_hash`，巢狀的 `entity_version` 和陣列順序都保留。這個雜湊只給測試用。
  - 另外逐項比 `rng_state`、耐受值與排除旗標、待處理決策清單，以及物件和格位的預留與持有人。
  - 每一路仍要各自驗完整事件鏈和逐版 `state_hash`，每筆提交仍要符合「版本 + 1、事件版號等於提交版號」。
  - 同一種切法的存讀照舊比完整事件、原鏈和原雜湊；交易邊界相同時，完整事件、鏈頭和 `state_hash` 仍須一致。
  - 四路都要在換鏡頭、0.5×／1×／4× 播放下，於同一 tick 重驗。
- **要注意的缺口：**讀檔目前會清空待處理決策（`apps/server/src/server.ts` 約第 410 行），所以待決清單要單獨比，不能靠雜湊。讀回時恢復待處理決策屬於 M6-S。
- 原本排在 M7 前 `cog.v1` 修訂的第 3 項「`state_version` 改為每 tick 遞增」已經撤銷。

## 重現

- 同一份快照，執行一次 `advance(2)`，另外執行兩次 `advance(1)`，兩邊都在 tick 1082 完成同一個等待動作。
- 完成事件的 `state_version` 一邊是 2、一邊是 3，所以事件鏈不同；`state_version` 也算進 `state_hash`，雜湊因此跟著不同。
- 原因：`packages/engine/src/mutations.ts` 的 `beginBatch()` 每一批（每次呼叫 `advance`、每次提交提案）把 `state_version` 加 1，`emit()` 把當下的版本寫進事件。版本號數的是「呼叫幾次」，不是「模擬了幾個 tick」，所以同樣的模擬結果，切法不同就會得到不同的版本號。

## 提議的修法（引擎顧問提出）

`advance` 在 tick 迴圈裡，每個模擬 tick 寫事件之前先把 `state_version` 加 1，不再整批只加一次。這樣 `advance(240)`、240 次單步、不規則切段，以及中途存讀檔，得到的版本號、事件鏈和 `state_hash` 都會一樣。

## 動手前要先查的相容性

1. **規格和契約的寫法。**規格第 5 節第 9 步寫「提交……`state_version + 1`」，CommitResult 圖也寫「`state_version + 1`」。現在的程式其實照規格做：一次提交加 1。改成每 tick 加 1，等於改掉這個欄位的定義，所以要先查 `docs/contracts/` 的定義和 `validate.py`。要改的話，照 `docs/plan/02-spec-revision.md` 的修訂清單另外寫說明，不能直接改。
2. **過期判斷。**`base_state_version` 和 `read_set` 判斷 `STALE_CONTEXT` 時，都用到版本號。每 tick 都加 1 的話，租約期間版本號會一直變，要確認過期判斷看的是實體版本，而不是全域的 `state_version`，否則會大量誤判成過期。
3. **舊存檔和回放。**舊存檔裡的事件帶著舊的編號方式。回放要照原本的版本重建，雜湊鏈驗證才不會失敗。可能需要一個版本標記，例如在 `content_version` 或事件的 schema 版本上註明新舊編法。
4. **提案提交。**提交提案時也會開一批。改完以後，提案提交的版本要怎麼加，必須和 tick 的版本加法分清楚，又不能互相撞號。

## 歸屬（裁決前的安排，已由上面的裁決取代）

- **完整的「分段推進：事件鏈與 `state_hash` 相等」斷言歸 M6-E**，和這個修正一起做，附獨立的回歸測試：`advance(240)`、240 次單步、不規則切段、中途存讀，四種切法的事件、鏈頭、`state_hash`、`rng_state`、待處理決策、預留全部相同。M6-E 的出口條件本來就有這一條。
- 移動規則工單（M2 收尾）的分段與存讀測試，只逐 tick 比對移動結果（位置、路徑、`path_rerouted` 事件、`end_tick`）、預留和 `rng_state`，不斷言跨切法的事件鏈和 `state_hash` 完全相等。
- 不加任何 skip 的佔位測試。
