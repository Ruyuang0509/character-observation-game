# M6 任務說明：日常靠規則、戲劇才花預算

給實作者（Codex）。依據（有衝突時依序為準）：
1. [docs/plan/04-roadmap-milestones.md〈M6〉](../plan/04-roadmap-milestones.md) 與文末主持人裁決；
2. [docs/plan/inputs/idle-trigger-consensus.md](../plan/inputs/idle-trigger-consensus.md)；
3. [docs/plan/03-behaviour-system.md](../plan/03-behaviour-system.md)（選擇器、娛樂、耐受）；
4. [docs/plan/02-spec-revision.md](../plan/02-spec-revision.md)（契約與資料）。

## 分三張工單，各用獨立 worktree，同一套件同時只有一人寫

### M6-E 引擎（`packages/engine/`），等 M2 合入後開工

- 移除 `advance.ts`、`triggers.ts` 兩處 30 遊戲分鐘閒置派工；`idle` 一律規則處理，模型呼叫 0。
- `context.ts` 不得在沒給觸發原因時預設 `idle`；沒有戲劇原因就拋錯。
- 新模組：有種子的共用選擇器，`advance.ts` 的日常與 `fallback.ts` 的備援都用它；角色與候選按 ID 穩定排序；`rng_state` 每次提交只寫一次。
- 順序：保護睡眠、待處理戲劇決策、等候回話 → 需求 >85 → 需求 × 時段作息評分；目標被占、無路、缺物就試下一個；沒合適用途先散步到可達處，最後才 `wait`。
- 娛樂耐受：每人每類定點數耐受值，完成時依實得 `fun` 降幅增加、依 tick 衰減，>0.50 排除、<0.30 恢復；娛樂種類與實際 `fun` 降幅寫進版本化的 `action_completed` 資料（裁決 4），可從已提交事件重建。至少兩種畫面上可分辨的娛樂（看電視、桌前工作）。
- 擦身點頭寫進例行活動描述，不算對話句、不開等候、不產生 `addressed`，不影響 `STALE_CONTEXT`。
- `action_started` 文字說出活動與目標。健康日常 `source: rule`，模型失敗代決才 `source: fallback`。
- 對話插話規則（`MAX_LINES_SINCE_SNAPSHOT = 3`、`isDecisionStale`）不動。
- 測試：需求 85／86、爐位被占改拿點心、可達時會離開原地、耐受跨存讀（0.40 已排除仍排除）、點頭與 STALE 無關、分段等價依裁決 (C)，判準見 [04 的 M6 出口 (a)](../plan/04-roadmap-milestones.md) 與 [state-version-note](state-version-note.md)：四路比事件（只略過頂層 `state_version`）、`world_hash`、`rng_state`、耐受與旗標、待決清單、預留；不改契約、不改 `state_version` 編號。

### M6-S 後端（`apps/server/`），與 M6-E 共用介面，M6-E 介面定了就開工

- `/decisions`：只有已到 `not_before_tick` 的合法戲劇觸發才開租約；同角色同原因去重，取最高優先序 `addressed > interrupted > perceived_event > thread_beat > plan_complete` 並保留 `source_event_id`；每人最多一張有效租約，重取沿用。沒有到期戲劇工作回 **204**，不核發、不預扣（裁決 3）。
- **預扣在伺服器端，原子操作**（[02 §10.3 表](../plan/02-spec-revision.md)第 195 行附近）：每筆實際付費 POST 之前，前端向伺服器取一張單次許可；伺服器在局鎖內原子預扣 1 次＋該筆最大可能金額，「已結算＋在途預留」容不下本筆就拒發。許可與結算都帶冪等鍵，重送不重扣；只有可證實尚未送出的許可能撤銷；回應後按實際用量結清並釋出差額；用量未知就保留占額到可對帳。多分頁、重新整理都不能讓總額超過上限。
- 保存每筆決策的角色、原因、來源事件、tick、次序、結果。讀回時恢復等候回話、待處理觸發與物件預留。舊版待處理 `idle` 遷移時交規則接手；歷史事件照原版本回放；讀檔不重發舊請求。

### M6-W 前端（`apps/web/`），等地圖 M5 合入後開工

- 每次實際送件前向伺服器取許可（M6-S 的預扣），沒拿到就不送；回應後回報實際用量結算。送出後沒回用量顯示「待結算」，保留最高金額，跨重整與讀檔有效，拿到可核對用量才釋出差額（裁決 2）。
- 80%（480 次或 US$0.40，先到者）只提示並顯示兩種餘額，不節流。100%（600 次或 US$0.50）停止新請求、**凍結世界時鐘**（`sim_tick` 不動），在控制帶下方點出耗盡的額度（兩項同時耗盡兩項都列）；在途請求可結清；存檔、回放可用。token 上限 2,000,000 照舊，先到也具名停止。
- 排程器處理 `/decisions` 回 204（沒戲就不問）。
- 熔斷只看最近 20 個已結案的模型決策：6 次備援不觸發、7 次暫停；`source: rule` 不計入。
- 逾時：普通 8 秒、關鍵 20 秒後只代決一次，遲到回應不能再提交。

## 出口（M6）

- 安靜局從開局跨過 30 遊戲分鐘：角色持續生活，新增租約與供應商請求都是 0。
- 內建三人局固定種子追到第一場戲，先驗自然工作中斷；不穩定才為玄關包裹牌補最小出牌時機，只有在場目擊者拿到 `perceived_event`；包裹通知無人在場時不發租約。
- 從 `/advance → /decisions → mock → 提交 → 播放` 追每一通的來源。
- 既有測試全部通過；驗收 1 的門檻（1,500 遊戲分鐘、≥10 次有真實戲劇起因的 mock 請求）不得調低，若新規則開不出第一場戲，回頭修事件起因。

## 不可違反

- 不改 `docs/contracts/` 既有定義；真要改照 02 的修訂清單另寫說明並同步 `validate.py`。
- 不跳過、停用、刪除測試；門檻不調低。
- 不碰 API 金鑰；測試不呼叫真 API。
- 每張工單結束：typecheck、`npm test` 通過，英文 commit，推工作分支。
