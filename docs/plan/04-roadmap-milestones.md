修訂：第 2 輪（2026-12-05），已併入閒置觸發共識與插話邊界裁決。

# 觀察屋推進計畫與里程碑

**M8 由如願簽收第一個可玩原型，M9 才開始做 OC Studio 匯入格式草案。** M1 接住正在進行的試玩。M2–M5 沿用 apt4.0 工單的四次交付。M6 必須把規則日常、事件觸發與預算硬停接到實際遊玩路徑。M7 把地圖和行為合在同一候選版驗收，再交給如願。下列排程與派工為推論，各關是否通過以該版證據為準。[四步交付與試玩狀態](./_prompts/factsheet.md#L17) · [產品階段](./01-project-plan.md) · [第 2 輪裁決](./_prompts/round2.md#L7)

## 起點與階段對照

| 產品階段（依 01） | 原規格 §11 | 交付狀態 |
|---|---|---|
| 1　框架與瀏覽器探測 | P0 本機部分 | 如願已在 localhost 用 Haiku 5.5 測兩組、各 5 次。關思考、低 effort 的完整回應中位數 2.15 秒，依探測當時牌價估 US$0.00041／次。正式 HTTPS 與真實 429 留到階段 7。[docs/p0/results.md〈結果〉、〈對規格假設的結論〉](../p0/results.md#L5) |
| 2　無金鑰的完整循環 | P1，含 P4 的基本存讀與回放 | `a165917` 已交付三人範例的決策、裁決、播放、存讀與回放。M7 在新候選重驗 §12 的 1、3、4、5、6、8。[步驟 2 交接](./_prompts/factsheet.md#L19) · [docs/p1/brief.md〈目標〉](../p1/brief.md#L5) |
| 3　真模型與第一個可玩原型 | P2，加上地圖與行為修訂 | `87c5eda` 是如願的試玩基線。201 項測試是該版交接紀錄。預算欄位重疊已修，地圖單調、看久累眼是這次改版的起因。內建地圖已在開發分支 `703ed01` 換成 `apt4.0`。apt4.0 其餘各次實作的最新進度、候選版測試結果與如願的驗收結論均為**未查證**。[試玩交接](./_prompts/factsheet.md#L21) · [packages/engine/src/sample.ts](../../packages/engine/src/sample.ts#L6) · [docs/p2/map-brief.md〈背景〉](../p2/map-brief.md#L5) |
| 4　OC Studio 格式草案 | 四步計畫新增的交付 | M8 接受後，M9 對照角色卡與世界欄位，交付可驗證的開局範例。[產品計畫〈OC Studio 匯入準備〉](./01-project-plan.md) · [規格 §5.3、§5.14、§11](../character-observation-game-spec.md#L661) |
| 5–7　故事與長局、角色盲評、公開前驗證 | 依序為 P3／P4、P5、P6 | #7、#10 與長局、正式環境的擴驗列在 M9 後的驗收歸屬表。[產品計畫〈階段與放行條件〉](./01-project-plan.md) · [規格 §11–12](../character-observation-game-spec.md#L665) |

## 關鍵路徑與工作樹

| 可從何時開始 | 工作與交接順序 |
|---|---|
| 現在，兩條線並行 | **M1 → M8** 留下舊局可追溯的紀錄。**M2 → M3 → M4 → M5 → M7** 依地圖工單順序交付。QA 現在可招募盲測者、準備計分表，正式片段取自 M7 的候選版。[docs/p2/map-brief.md〈里程碑〉](../p2/map-brief.md#L21) · [docs/ux/map/map-spec.md〈驗收檢查 18〉](../ux/map/map-spec.md#L522) |
| 裁決已定，可同步起草 M6 契約 | M6 的契約工單先單獨整合。**M2 交還 `packages/engine` 後**，M6 的引擎、後端與供應商工作樹各從已定介面開工，可與 M3–M5 並行。若 M2 要調整後端測例，也等 M2 交還 `apps/server` 才寫。**M5 交還 `apps/web` 後**，M6 前端接預扣、硬停與回放。地圖系列只換範例內容與前端，沿用 `cog.v1`。整合版沿用 React／PixiJS，瀏覽器以自寫 `fetch` 直連 Claude，後端裁決提案並保存事件。其他遊戲內供應商留待後續。[產品範圍與選型](./01-project-plan.md#L47) · [P2 轉接器決議](../p2/brief.md#L18) · [開發流程 §2–3](../dev/workflow.md#L13) · [地圖工單〈不可違反〉](../p2/map-brief.md#L38) · [閒置觸發共識 §4](inputs/idle-trigger-consensus.md#L54) |
| 兩條工程線會合 | **M5 ＋ M6 → M7 → M8 → M9**。M7 重驗兩條線合併後的同一提交。退回地圖或行為就標出第一個失敗的 seed、tick／seq 與負責套件，修正後回 M7。M1 的舊局可供比較，M8 的 30 分鐘由已通過 M7 的候選版取得。[QA〈首次可玩原型的 30 分鐘試玩〉](./05-verification-and-risks.md) · [規格 §11 P2](../character-observation-game-spec.md#L669) |

**交件方式。** Claude 在工單列出基準、可寫套件與出口。每個 Codex 用獨立 worktree，同一套件同時只有一位寫入者。`tests/acceptance/` 依 M2（若需更新舊座標）→ M5（地圖腳本）→ M7（整合驗收）交接。Codex 寫實作與測試，先提交、推工作分支，失敗也留 WIP、結束碼與 `.codex-run/<任務>/status.json`。Claude 於 30／60／120 分鐘查進度、審 diff 與測試輸出，安排 Codex 交叉審查後合入整合分支。每個地圖里程碑各有英文提交及 `npm run typecheck`、`npm test` 的結果。修正先跑失敗項，再跑全套。Claude 在本機另跑 `npm run test:acceptance`，自動化一律用 mock、攔截端點或錄製回應。[docs/dev/workflow.md §1–4](../dev/workflow.md#L5) · [地圖工單〈測試〉](../p2/map-brief.md#L21) · [package.json scripts](../../package.json#L12)

## M1　留下進行中試玩的基線

**交付與依賴。** 如願沿用自己瀏覽器裡的金鑰與舊局。QA 在 `docs/p2/` 留一份紀錄，寫下提交、內容／規則版本、seed、實際前景時間、速度、預算與疲勞出現的時點或事件編號。這一關可與 M2、M6 的契約準備並行，無產品套件寫入。[試玩交接](./_prompts/factsheet.md#L19) · [docs/p2/brief.md〈目標〉](../p2/brief.md#L5) · [QA 試玩紀錄](./05-verification-and-risks.md)

**出口。** QA 能對回如願看的那一局、已看多久、哪些請求與用量取得到。舊局若缺逐次耗時或呼叫原因，該欄標「未查證」。現行 `/usage` 傳累計數字，供應商回應另有逐次用量與延遲。紀錄只留必要數字、事件 ID 與觀察。**§12** 本關提供 #9 與 §10 的舊版對照，沒有新結案項目。[用量契約](../contracts/cog-contracts.v1.schema.json#L824) · [packages/provider-anthropic/src/provider.ts](../../packages/provider-anthropic/src/provider.ts#L160)

## M2–M5　apt4.0 的四次地圖交付

方向沿用「雨夜劇場 × 公寓手記」。四關均由地圖 Codex 實作、Claude 與 QA 查驗，可全程免金鑰，如願無須到場。現有 1440／1024 Chromium 截圖驗的是樣稿。下表的數字都是實作版的出口。[UX 共識 §2、§5](../ux/decisions/consensus.md#L9) · [UX 稽核〈第二輪〉](../ux/review.md#L3) · [docs/p2/map-brief.md〈里程碑〉](../p2/map-brief.md#L29)

| 里程碑、依賴 | 交付與可寫範圍 | 出口與 §12 歸屬 |
|---|---|---|
| **M2　載入新公寓**。接進行中的地圖工單。 | `packages/engine/src/sample.ts` 換內建資料，三人從各自房內可走格開局，包裹到玄關。`apps/web/src/scene-art.v1.json`、`scene-art.ts`、`animation-registry.ts` 接載入器與 `sleep / work_desk / wash`。舊座標測例隨本次提交列明。 | 對遊戲實際載入的資料跑地圖檢查 1–10、18 條載入驗證。20×12、8 區、14 物件、68 阻擋格，172/172 可走格、10/10 扇門及 23 個依序占用的席位可達。錯版、未知欄位、堵門或缺動畫應拒載並顯示原因。地圖腳本原讀兩份 `proposed.json` 且 schema 路徑不適用這份 checkout，須接正式資料與契約入口。**#3、4、5 在新圖先驗，M7 複驗。** [地圖規格〈載入時 validator〉、〈驗收檢查〉](../ux/map/map-spec.md#L439) · [check_map.py](../ux/map/_check/check_map.py#L9) · [地圖工單第 1 關](../p2/map-brief.md#L31) |
| **M3　畫出已播放到的狀態**。依賴 M2。 | 地圖工作樹續管 `apps/web/src/player.ts`、`replay.ts`、`scene-art.ts`。直播、跳轉與回放從該局初態及已播放事件前綴取得同一份顯示資料。 | 同一 `seq` 的房內占用、物品持有人、天氣與 `sim_tick` 相同。地圖檢查 12、13 讓完成、中斷、缺起因的煮飯各發生一次，只有可回接開始事件的完成動作加碗，最多三段。用 apt3.1 與新局各驗一次內容配對。缺對應美術版本就顯示原因並保留原檔。**支援 #6、8。** [地圖工單〈範圍〉](../p2/map-brief.md#L13) · [地圖規格〈生活痕跡〉](../ux/map/map-spec.md#L250) · [舊局範例](../contracts/examples/07-save-snapshot.json) |
| **M4　看清楚人、房間與動作**。依賴 M3。 | `apps/web/src/scene.tsx`、`app.tsx`、`styles.css`。交付九層場景、四時段 × 晴雨、靜態層快取、角色輪廓與 DOM 台詞泡泡。 | 地圖檢查 16 用假時鐘驗單一焦點、最快每秒換一次、淡換 180 ms、減少動態時 0 ms。720 px 舞台角色至少 32 px，非焦點亮度 62.5%，三位角色各自與地板的對比 ≥3:1。泡泡限兩行，對應紀錄可讀全文。鏡頭只改畫面。**支援 #8 與 (a) 的鏡頭對照。** [地圖規格〈Focus 規則〉](../ux/map/map-spec.md#L241) · [角色與效能](../ux/map/map-spec.md#L483) · [UX 共識 §5](../ux/decisions/consensus.md#L45) |
| **M5　證明長跑與回放可用**。依賴 M4。 | 地圖工作樹負責 `tests/acceptance/` 的地圖腳本、`docs/ux/map/_check/impl/` 實作截圖與 `apps/web` 修正。處理白天廚房過亮、小晴衣色、姓名牌對比與浴室陳設。 | 檢查 14 驗逐事件播放、seek、重載在同 `seq` 的痕跡雜湊相同，回放零呼叫。檢查 19 固定 seed，以 0.5×／1×／4× 各跑 **30 遊戲分鐘**，另跑 **8 小時 headless** 並記實際與模擬時長。每位 active 角色在規定的 30 遊戲分鐘內有行動開始或完成，同角色同門連敗三次為 0。留 `NO_PATH`、中斷、動作起訖與占用紀錄。檢查 11、15、17、20–22 留畫面與人工結果，含中階筆電 1440 寬、4× 觀看 **30 現實分鐘**、動態 Graphics ≤30、每幀動態 draw calls ≤20、逐幀 React commit 為 0，暫停／背景停 ticker。**交 #1、6、8 的地圖證據。** [地圖工單〈測試〉](../p2/map-brief.md#L21) · [地圖檢查 11–22](../ux/map/map-spec.md#L515) · [樣稿已知問題](../ux/map/README.md#L21) |

M5 如遇永久停滯或同門連敗，回交資料或尋路責任人修正。有引擎規則變更時另開引擎工單，與 M6 引擎寫入者協調。若 45 tick 的桌前活動或 120 tick 的睡眠跨過檢查窗，QA 保存原判與最後結果，依文末裁決項處理。20×12 的人工辨識安排在 M7。[地圖規格〈物件表〉](../ux/map/map-spec.md#L124) · [地圖規格〈待決問題〉](../ux/map/map-spec.md#L538) · [QA 地圖長跑口徑](./05-verification-and-risks.md)

## M6　讓日常靠規則運作，戲劇決策才花玩家的預算

**M6 是 M7 的必要條件。** 三位顧問已決定移除 `advance.ts` 與 `triggers.ts` 的兩處 30 遊戲分鐘閒置計時。每人、全戶的 `idle` 模型呼叫皆為 **0**。模型只接既有戲劇觸發，優先序為 `addressed > interrupted > perceived_event > thread_beat > plan_complete`。鏡頭焦點留在前端，沒有聚光升級。未來若設「關注某人」，須另設可記錄的玩家指令，原型不含此功能。RimWorld 研究提供日常選職、工作執行與敘事者分工的依據，觀察屋的門檻採本次共識。[閒置觸發共識 §1–3](inputs/idle-trigger-consensus.md#L9) · [RimWorld 研究 §1–3、§7–9](https://claude.ai/artifact/73gP6p4EhMRhw3WLmxWQ54) · [advance.ts](../../packages/engine/src/advance.ts#L598) · [triggers.ts](../../packages/engine/src/triggers.ts#L80)

**按套件交付。** 下列是派工與驗法（推論）。02 負責資料與契約，03 負責選擇器與計價。Claude 收齊各工作樹的提交及離線測試才簽 M6。如願無須提供金鑰。[各稿分工](./_prompts/round2.md#L21) · [開發流程 §2–4](../dev/workflow.md#L22)

| 可寫套件、開工條件 | 工單交付與可檢查的結果 |
|---|---|
| **契約**　`docs/contracts/`、`packages/contracts/` 先整合 | 02 約定已到期的戲劇觸發如何帶非空且可回查的 `source_event_id`、如何按 `ruleset_version` 重建決策，以及預扣與結算交換哪些數字。沿用可表達的既有欄位。有新增契約就同步 schema、產生型別、範例與 `validate.py`，正反例及舊存檔相容檢查通過後，下游才從該提交開工。現版 `PendingDecision` 容許空來源，`UsageReport` 只含累計數字，不能拿它當預扣證明。[觸發契約](../contracts/cog-contracts.v1.schema.json#L746) · [用量契約](../contracts/cog-contracts.v1.schema.json#L824) · [契約驗證器](../../packages/contracts/src/validators.ts#L25) |
| **引擎**　M2 交還 `packages/engine/` 且契約就緒 | 移除 `advance.ts`、`triggers.ts` 的閒置派工，`context.ts` 要求明確戲劇原因。`advance.ts` 與 `fallback.ts` 共用一個有種子的選擇器，`types.ts` 定義可重建的行為狀態。角色與候選按 ID 穩定排序，抽籤後的 `rng_state` 每次提交只寫一次。先保護睡眠、待處理的戲劇決策與等候中的回話。需求 **>85** 優先，其餘按需求 × 時段作息評分。遇占用、無路或缺物就試下一個目標，沒有合適用途時先找可達處散步，最後才 `wait`。固定種子測需求 85／86、爐位被占改拿點心、有可達路線時能離開原地。至少兩種娛樂從畫面可分辨，例如看電視與在書桌畫稿。每人每類的定點數耐受值依完成活動時實得的 `fun` 降幅增加，依遊戲 tick 消退，與排除旗標均可從已提交事件重建。`action_started` 的文字說出活動與目標。健康日常記 `source: rule`，模型決策失敗或放棄後的代決才記 `source: fallback`。[閒置觸發共識 §3](inputs/idle-trigger-consensus.md#L42) · [現有日常與活動文字](../../packages/engine/src/advance.ts#L403) · [現有備援](../../packages/engine/src/fallback.ts#L31) · [地圖用途](../ux/map/map-spec.md#L130) |
| **租約與保存**　`apps/server/` 及其測試，與引擎共用已定介面 | 只讓已到 `not_before_tick` 的合法戲劇觸發開私有租約，同一角色同一原因去重，選最高優先序並保留來源事件。每人最多一張有效租約，重取沿用同一決策。在沒有合格事件時直接索取、原因缺失或尚未到期，皆開不出新租約。保存每筆決策的角色、原因、來源事件、tick、次序及結果。讀回時恢復等候回話、有效的待處理觸發與物件預留。舊版待處理的 `idle` 在遷移時交規則接手，歷史已提交事件可照原版本回放，讀檔不重發舊請求。以短局在新分頁重建各版權威狀態，供 M7 查 #5、6。[既有發租約入口](../../apps/server/src/server.ts#L608) · [情境預設值](../../packages/engine/src/context.ts#L204) · [快照版本與還原](../../apps/server/src/server.ts#L253) · [閒置觸發共識 §4](inputs/idle-trigger-consensus.md#L54) |
| **逐次預扣**　同一位 `apps/server/` 寫入者管單局帳，另一工作樹只改 `packages/provider-anthropic/` | 每一筆實際發送前，在局鎖內以可去重的請求識別預扣 **1 次與該請求的最高可能金額**，涵蓋輸入、最貴適用的快取計價與本次輸出上限。格式修復、截斷加倍重送等若另發一通，必須另取許可。取得許可後瀏覽器才發送。在途預扣暫時占滿餘額時等待結算，釋放差額後才允許下一筆。剩餘金額不足以涵蓋下一筆上界時不發出，介面區分「可用餘額不足」與「額度已耗盡」。收到用量按實際 token 與定價結算差額，一筆只結一次。已送出而用量不明的請求保留占額。金鑰只在瀏覽器送往 Claude，後端核准數字。現行 `tryStartCall` 只預扣次數、`/usage` 寫入事後回報，此項須有新增的並行與重整測例。[預算實作](../../apps/web/src/budget-guard.ts#L84) · [後端用量端點](../../apps/server/src/server.ts#L869) · [截斷重送](../../packages/provider-anthropic/src/provider.ts#L118) · [UX 共識 §5](../ux/decisions/consensus.md#L54) · [閒置觸發共識 §2](inputs/idle-trigger-consensus.md#L21) |
| **瀏覽器遊玩路徑**　M5 後由 M6 接管 `apps/web/` | 從實際送件入口取得許可。任一額度先到 **80%（480 次或 US$0.40）**，只警告並同時顯示剩餘次數與美元，所有合法戲劇事件及有限修復仍依原速率處理。任一額度先到 **100%（600 次或 US$0.50）**，停止新請求、凍結世界時鐘，在控制帶下方點出耗盡的額度，存檔與回放可用。在途請求可以結清，硬停期間 `sim_tick` 不動。若次數與美元同時耗盡，兩項都列出。每現實分鐘預設補 12 次，可調 6–12，連發 2、同時最多 2 筆、發送間隔至少 0.5 秒，各速度相同。`87c5eda` 另設 2,000,000 token 上限。保留玩家既有設定，另驗 token 先達限也具名停止，再分驗次數先到、美元先到。場景、角色摘要與回放只消費已提交的資料。[閒置觸發共識 §2](inputs/idle-trigger-consensus.md#L23) · [原預算預設值](../../apps/web/src/budget-guard.ts#L37) · [實際限流入口](../../apps/web/src/scheduler.ts#L610) · [UX 規格 §3.6](../ux/ux-spec.md#L149) |

**M6 出口。** 安靜局從開局到跨過 30 遊戲分鐘，角色持續生活，新增租約及供應商請求均為 0。另從正常內建三人局、固定種子追到第一場戲。依 03 建議先驗自然發生的工作中斷。若無法穩定引出回應，可為既有玄關包裹牌補最小的出牌時機，由引擎提交環境事件，在場目擊者才取得 `perceived_event`。QA 從 `/advance → /decisions → mock → 提交 → 播放` 追每一通的來源，另驗包裹通知無人在場時不發租約。模擬一次普通／關鍵請求逾時，各在 8／20 秒後只代決一次，遲到回應不能再提交。熔斷只看最近 20 個已結案的模型決策，6 次備援不觸發，7 次才暫停，插入健康日常不改分子或分母。這些提供 **#1、3、5、6、8、9** 的候選證據，M7 從遊玩入口複驗。[行為稿〈需要主持人裁決〉](./03-behaviour-system.md#L145) · [規格 §5.6–5.8、§9](../character-observation-game-spec.md#L259) · [apt4.0 包裹牌](../ux/map/world_config.proposed.json#L114) · [舊閒置測例](../../packages/engine/test/rules.test.ts#L368) · [熔斷計數](../../apps/web/src/scheduler.ts#L752) · [閒置觸發共識 §3–4](inputs/idle-trigger-consensus.md#L44)

| 新增 §12 驗收 | M6 的具體判準（M7 在整合版重跑） |
|---|---|
| **(a) 分段等價** | 2026-12-05 裁決 (C)：不改契約，`state_version` 照舊是每筆交易加 1 的並行計數器，跨切法比的是世界內容。從同一局、同一快照與固定種子出發，固定決策 ID、結果、提交 tick 與次序；四路沿用錄下的 `proposal_id` 與決策輸出，`base_state_version`、`context_digest` 由各路當下的租約填入。比 `advance(240)`、240 次單步、不規則分段及中途存檔再同局讀回，到同一 tick 時：事件逐筆依序比對，只略過事件頂層的 `state_version`，其他欄位（含 `payload`）全比；`world_hash` 相等（對 `WorldState` 的 `schema_version`、`sim_tick`、`last_event_seq`、`rng_state`、`characters`、`relationships`、`objects`、`items`、`conversations`、`threads`、`knowledge`、`environment` 共 12 欄組成的物件取 canonical JSON 的 SHA-256，只排除頂層 `run_id`、`state_version`、`state_hash`，保留巢狀 `entity_version` 與陣列順序）；`rng_state`、耐受值與排除旗標、待處理決策清單、物件與格位預留及持有人逐項相同。各路仍各自驗完整事件鏈與逐版 `state_hash`，每筆提交仍是「版本 + 1、事件版號等於提交版號」；同一切法的存讀照舊比完整事件、原鏈與原雜湊；交易邊界相同時，完整事件、鏈頭與 `state_hash` 仍須一致。四路都要在換鏡頭、0.5×／1×／4× 播放下於同一 tick 重驗。讀檔目前會清空待處理決策（M6-S 處理），所以待決清單要單獨比，不靠雜湊。匯入另開新局會重編 `run_id` 與鏈頭，另列 #6 的重建測例。[裁決與理由](../p2/state-version-note.md) · [beginBatch 與事件鏈](../../packages/engine/src/mutations.ts#L30) · [匯入新局](../../apps/server/src/server.ts#L845) |
| **(b) 娛樂耐受跨存讀檔** | 同類耐受嚴格 **>0.50** 才排除，嚴格 **<0.30** 才恢復。以已越線、回落到 **0.40 且仍排除** 的角色存檔，讀回後仍避開該類娛樂。同為 0.40 但從未越線的對照角色仍可選。恰在 0.50／0.30 時旗標維持原值。[共識 §3 第 4 點、§4 驗收 (b)](inputs/idle-trigger-consensus.md#L47) |
| **(c) 點頭與插話** | 同一個例行動作各跑有／無擦身點頭兩版。點頭只寫在活動描述，新增 `utterance`、對話句數、`addressed` 及待回話均為 0。在途 `talk_to` 的 `STALE_CONTEXT` 結果兩版相同。固定同一對話、其餘讀取版本有效，快照後多 2 或 **恰 3 句可交，第 4 句才過期**。別人開口或點名不會單獨撤掉原回應。保留既有比較式與測試，補驗非對話動作不受句數影響。[packages/engine/src/state.ts](../../packages/engine/src/state.ts#L145) · [interjection.test.ts](../../packages/engine/test/interjection.test.ts#L55) · [共識 §3 第 6 點](inputs/idle-trigger-consensus.md#L50) |

### 戲劇事件的呼叫量與費用試算

**推論，戲劇觸發與額外送件的實際頻率均未查證。** 沿用議會的比較假設，每人每 120 遊戲分鐘有一次戲劇決策（含回話），修復等額外送件為首次決策數的 10%。逾時依原裁決不重試。令 `N` 為人數、`G` 為實際推進的遊戲分鐘。`C戲劇 = N × G ÷ 120 × 1.10`。日常、點頭、看誰與回放的付費次數均為 0。原型的摘要請求為 0。日後若啟用每人每遊戲日一份摘要，另加 `C摘要 ≈ N × G ÷ 1440` 並用摘要自己的用量計價。因此三人一遊戲日期望 39.6 次戲劇請求，加未來摘要才是 42.6 次（議會表四捨五入為 43）。[閒置觸發共識 §2 試算](inputs/idle-trigger-consensus.md#L32) · [P2 延後記憶摘要](../p2/brief.md#L35) · [規格 §5.1、§5.5](../character-observation-game-spec.md#L147)

| 三名角色，觀看 30 現實分鐘，假設無屏障、無暫停 | `G` | 戲劇請求期望值（含修復） | 平均每現實分鐘 | 全採 P0 關思考的每次估價 |
|---|---:|---:|---:|---:|
| 1× | 1,800 | 49.5 次 | 1.65 次 | 約 US$0.0203 |
| 4× | 7,200 | 198 次 | 6.60 次 | 約 US$0.0812 |

固定速度以 `G = 30 × 60 × 速度` 計。M8 若採 20 分鐘 1× 加 10 分鐘 4×，同一假設下 `G = 3,600`，約 99 次、每分鐘 3.30 次、US$0.0406。若玩家調到每分鐘 6 次，4× 的名義均速 6.60 已高於限速。實測改用局末與局初的 `sim_tick` 差，並記錄實際 POST 數。若關鍵思考占已送戲劇請求比例為 `q`，P0 參考費用為 `C戲劇 × [(1−q) × 0.00041 + q × 0.00066]` 美元。原型沿用 Haiku 5.5，只有關鍵時刻開思考。共用世界／輸出規則在個人設定之前，512 token 是 Haiku 前綴門檻。M8 對每通的輸入、快取寫／讀、輸出分別乘該版每百萬 token 單價，加總再除以 1,000,000。缺用量就標未知。樣本均價只用來估費，送件預扣仍採該筆最高可能成本。[docs/p0/results.md〈結果〉](../p0/results.md#L5) · [供應商工單 §1、§3–4](../dev/briefs/provider-anthropic.md#L14) · [packages/provider-anthropic/src/usage.ts](../../packages/provider-anthropic/src/usage.ts#L19)

**M7 之前的 `cog.v1` 契約修訂（2026-12-05 主持人裁決，三位顧問一致）。** 與 M6 同期、在 M7 驗收前做一次，照 [02](./02-spec-revision.md) 的修訂清單寫說明並同步 `validate.py`：
1. **拆 `content_version`**：場景、角色、規則各自標版本；舊存檔照原版本載入與回放。M7 逐個 `state_version` 比對舊局的 `state_hash`。
2. **建局可選帶 `starts`**：指定每名角色的起始房間。房間不存在、指派局外角色、一人兩房、兩人同一間臥室都拒絕。M7 用建局 API 驗；選房介面留到 M9 匯入器再驗。
3. ~~`state_version` 改為每 tick 遞增~~：2026-12-05 依裁決 (C) 撤銷，不改契約；M6 出口 (a) 改比世界內容與 `world_hash`。見 [docs/p2/state-version-note.md](../p2/state-version-note.md)。
4. **從 M6 移過來的匯入與舊檔升級問題（2026-12-05 三位顧問一致）**：每一項都要附測試，而且必須在 M7 驗收前修好。
   - **讀舊版存檔（`rs_core.1`）會漏掉 `plan_complete`**：舊版寫出存檔時不會附 `plan_completed` 旗標。修法是依現有的歷史證據重建；舊存檔無法還原的情況，要明確標示出來。
   - **可攜匯入後移動結果不同**：匯入時把存檔當下的占用者，當成路徑承諾當下的占用者，又把所有歷史改道都標成「避障改道」，結果續玩時少了一個 `path_rerouted`。修法是保留承諾當下的占用者和實際的改道旗標，原局和匯入局續玩後的事件要逐筆相同。
   - **可攜匯入時把物主和持有人混在一起**（例如內建布丁的物主變成 `null`）。修法是原物主、動作開始時的物主、目前持有人分開還原。（同一局讀檔時把無主物品的 `null` 改成持有人，這部分留在 M6 修。）
   - **存檔當下有未結束的租約時，三種續玩的派工順序不同**（2026-12-06 鏈上限工單第三次交叉審查找到，鏈上限之前就存在）：同一角色先拿到第一筆停電閃爍並開了租約，第二筆才送到，接著存檔。不中斷續玩依序派 001、002；同局讀檔變成 002、001；可攜匯入派完 001 就回 204，第二筆不見。修法是三條路徑對「已核發的來源」和「之後到達的同類來源」用同一套保留與排序規則。測試要比對派工的**先後順序**和 204，不能只比來源集合。
   - **未結束的租約在存檔前提交，匯入會丟掉第二筆閃爍**（同一次審查）：同上的情境，但 001 在 002 送到後、存檔前提交。不中斷續玩和同局讀檔都保留 002，可攜匯入回 201 但佇列是空的；重播推斷租約時把兩次停電閃爍排除在外，001 被消費後就沒有依據救回 002。測試要在三種續玩下比對完整的待決佇列與之後的派工。
   - M7 驗收前，要在乾淨的分頁裡逐項驗證：待處理決策的起因、續玩的事件，以及每個版本的 `state_hash`。

M9 匯入的另兩題已定：底線只由作者寫，口吻的 GPT 擬稿標「推論」且作者按「採用」才寫入；M9 先做本機讀 OC Studio 匯出 zip，「匯出到觀察屋」按鈕之後再做。[M9 顧問共識](../m9/consensus.md)

## M7　驗收整合候選，決定能否保留 20×12

**依賴與交付。** M5 與 M6 都交件後，Claude 指定同一個候選提交、seed、地圖、引擎、規則與提示模板版本。QA 接管 `tests/acceptance/`，彙整 M2–M6 的套件測試、實裝畫面和盲測原始答卷。Claude 重跑型別、單元、契約與完整 Playwright。QA 對 `87c5eda` 的第一輪核讀為 6 項有直接斷言、#6 與 #8 僅部分覆蓋、#7 與 #10 尚缺評測成果。下表是本次候選**要取得**的證據。此關由 Claude、QA 與觀眾完成，免如願金鑰。[QA〈規格 §12 的十項驗收〉](./05-verification-and-risks.md) · [規格 §12](../character-observation-game-spec.md#L677) · [開發流程 §4](../dev/workflow.md#L41)

| M7 關閉的 §12 項目 | 同版出口 |
|---|---|
| **#1　無金鑰全循環** | 正常建局入口、真排程器與 mock，以 4× 跑足 **10 現實分鐘**。推進 ≥1,500 遊戲分鐘、≥100 件已提交事件、≥10 次有真實戲劇起因的 mock 請求，且有移動與台詞，完成存檔、讀檔、回放。外網請求、未處理錯誤皆為 0。若新規則讓內建局開不出第一場戲，回 M6 修正事件起因，保留原時長與門檻。[acceptance-1.spec.ts](../../tests/acceptance/src/acceptance-1.spec.ts#L13) · [地圖工單〈測試〉](../p2/map-brief.md#L21) |
| **#2　金鑰邊界** | 假金鑰從遊玩入口抵達攔截的 Claude 端點至少一次。遊戲後端請求標頭／本文、應用與存取紀錄、SQLite（含存在的 WAL／SHM）、匯出、Web Storage、IndexedDB 與 cookie 掃描均 0 筆，正控必須命中。預扣端點也列入掃描。[acceptance-2.spec.ts](../../tests/acceptance/src/acceptance-2.spec.ts#L175) · [規格 §4.2、§8.1](../character-observation-game-spec.md#L117) |
| **#3、4、5　拒案、重送、續玩** | 1,000 份混合提案有接受也有拒絕，所有拒案的 `state_hash`、版號及世界內容不變。同一提案並行 5 次再依序 5 次，只提交 1 次，其餘回 `replayed: true`，異內容同 ID 回 409。存檔後繼續玩到分歧，再重啟後端讀回，核對雜湊、事件數、每角記憶數，下一份情境含存前記憶。另測行動途中、占位與等回話時還原。[引擎模糊測試](../../packages/engine/test/determinism-fuzz.test.ts#L550) · [後端冪等](../../apps/server/test/server.test.ts#L490) · [重啟續玩](../../apps/server/test/server.test.ts#L566) |
| **#6　回放與權威狀態** | 同頁回放及乾淨分頁匯入多版本存檔都要做。從該規則版的已知初態與已提交轉移重建，含無台詞時的時鐘、需求推進，逐版對照獨立保存的權威 `state_hash`。改動一筆中途路徑的反例能指出第一個歧異版本。台詞與紀錄逐字相同，傳輸邊界的供應商請求增量為 0。現有 `prepareReplay` 會對 checkpoint 本身重算雜湊，M5 的痕跡雜湊則只驗畫面，兩者各自保留為輔助證據。[apps/web/src/replay.ts](../../apps/web/src/replay.ts#L18) · [p1.spec.ts](../../tests/acceptance/src/p1.spec.ts#L43) · [規格 §5.14](../character-observation-game-spec.md#L362) |
| **#8　玩家當下實際看到的內容** | 從舞台找可見的發話泡泡與說者，逐一查對應紀錄列的 `data-event-id`、`seq`、台詞及停格位置。場景、摘要、事件列同一播放前綴。暫停、單步、seek 和重開都驗走位與改道，拒案內容不出現在畫面。含長台詞、1440／1024／360 寬下的預算欄與硬停操作。若只查已帶 ID 的 DOM，可能漏掉沒渲染的泡泡，故另從已提交的發話事件反查舞台。用遊戲自己的資料開局，分驗兩名非內建角色、相同 `world_id`／`scene_id` 但不同 `content_version`。姓名、位置、房間、摘要與回放均須取自該局。[階段 3 的資料建局](./01-project-plan.md#L87) · [原舞台測例](../../tests/acceptance/src/p1.spec.ts#L105) · [UX 規格 §3.3–3.6](../ux/ux-spec.md#L122) · [UX 共識 §5](../ux/decisions/consensus.md#L45) |
| **#9　預算與錯誤會停** | 以假端點數實際 POST。次數設 5，第 4 次只警告且可送第 5 次，第 6 次未送出。另驗預設次數先到、美元先到與獨立 token 上限先到的停因。次數或美元達 80% 時顯示兩種餘額，合法的 `perceived_event` 仍可派。模擬兩筆在途且餘額只夠一筆、重複結算、截斷重送、缺 usage、重整及第二分頁接手，總預扣加已結金額均不得越額。100% 顯示正確停因，玩家在上限內無可用額度時再次要求推進，仍零新增請求且世界 tick 不動，存檔與零呼叫回放可用。模擬供應商額度錯誤、連續 3 次逾時、10 分鐘內 3 次拒答及只計模型決策的熔斷，逐項核停因與送件數。[acceptance-9.spec.ts](../../tests/acceptance/src/acceptance-9.spec.ts#L53) · [P2 工單〈範圍〉](../p2/brief.md#L24) · [共識 §2–3](inputs/idle-trigger-consensus.md#L23) |
| **(a)、(b)、(c)　分段、存讀與插話** | 重跑 M6 三個正反例，含同局跨存讀、0.40 仍排除、點頭有無與固定第 3／4 句。QA 可從提交記錄重建結果。**(d)** 在本關先用固定種子與錄製回應排演，真人觀看的結論記入 M8。[閒置觸發共識 §4](inputs/idle-trigger-consensus.md#L65) · [插話裁決](./_prompts/round2.md#L17) |

**地圖尺寸由觀眾辨識決定。** 協調者找至少 10 位未參與設計者。每人每輪看 30 段隨機、無姓名的實裝片段，每段 1 秒，每名角色 10 段，含走路、桌前與共享物件。720 px **舞台**與 1440 px **頁面**各做 1×、4×，共四輪。QA 先以事件前綴封存答案，空答計錯。每一輪「誰」「哪一房」「做什麼」及三題全對率都須 **≥90%**，剛好 10 人時每格至少 270／300 答對。任一格未達就退回 16×10 重排，若桌前動作混淆，畫畫、打字、閱讀三姿勢一起提前做。回退版以自己的內容版號重驗可達性、辨識與受影響的整局驗收。缺受試者時，20×12 記「未查證」，保留 M7 待驗。M7 的證據齊備後才送如願。[地圖規格檢查 18、待決問題](../ux/map/map-spec.md#L522) · [地圖共識 §3.6、§5](../ux/map/consensus.md#L81) · [QA 地圖盲測](./05-verification-and-risks.md)

## M8　如願簽收第一個可玩原型

**依賴、責任與交付。** 用 M7 放行的內容與規則新開一局，M1 只提供舊版對照。QA 在 `docs/p2/` 留候選提交、seed、版本、裝置、速度與事前預算。如願在自己瀏覽器直連 Haiku 5.5，正常觀看三位室友。**§11 P2 要一局 30 個前景現實分鐘，§12 (d) 要固定速度的無操作觀看。** 真模型局依 05 的試玩方式記各速度，例如前 20 分鐘 1×、後 10 分鐘 4×。系統等待計入觀看，手動暫停、背景、存讀與回放另計。QA 另備下表 (d) 的同種子樣本。若如願的真模型局全程 1× 且不操作，可共用這 30 分鐘的 1× 觀察。兩種測試都保留各自的起訖與事件序號。[產品計畫〈玩家怎麼度過這 30 分鐘〉](./01-project-plan.md) · [QA 試玩流程](./05-verification-and-risks.md) · [規格 §11 P2](../character-observation-game-spec.md#L669) · [共識 §4 驗收 (d)](inputs/idle-trigger-consensus.md#L65)

| 誰查 | M8 的出口 |
|---|---|
| **QA 與觀眾核 (d)** | 以 M7 候選、同一 seed，預先設好 1× 或 4×，各連看 30 現實分鐘，期間不碰遊戲。QA 可用該版錄製回應或足長的已提交事件準備兩場，保留指定播放速度與無事發生的時段，記明供應商與樣本來源。1× 由 QA 在畫面外標出觀眾能描述的**全屋選擇或後果**，逐項附時戳與事件 `seq`。相鄰間隔中位數 **20–40 秒**，**至少 90% 在 60 秒內**。看完能說出**每名角色一個習慣與一次例外**。4× 請觀眾辨明**誰打斷誰**，留下雙方與對應序號，回放零付費。1× 的節奏、4× 的插話與 M7 的一秒辨識分別計分。以上是目標，結果未查證。[共識 §4–5](inputs/idle-trigger-consensus.md#L65) · [QA〈如何判讀這一場〉](./05-verification-and-risks.md) |
| **QA 核對用量與因果** | 至少一通真 Haiku 回應經後端提交並在舞台呈現。按速度分列實際送出、結案、作廢、備援。報 `POST 數 ÷ 前景分鐘`、四類 token、估算美元、快取、普通／關鍵成功回應的 p50／p95 及樣本數，另列逾時、屏障秒數、重複與空白段。依去重的 `action_started` 分列 `rule / model / fallback`。作廢率列分子與分母，歷史 27% → 21% → 11% 的原始分母未查證。離線觀看樣本另表計分。如願觀看結束後能暫停、存讀、從頭回放，指回一段「甲做了什麼、乙為何回應」的事件。[QA 試玩取樣與分母](./05-verification-and-risks.md) · [交接的作廢率](./_prompts/factsheet.md#L29) · [供應商用量回報](../../packages/provider-anthropic/src/provider.ts#L160) |
| **如願簽收** | 如願指出想繼續看或想停的原因、長看是否累眼，對**這個候選版本**明記「接受」或「退回」。收齊 M7 的 **#1–6、8、9、(a)–(c)**、本關 **(d)** 與 30 分鐘真人紀錄，才關閉階段 3。未滿 30 分鐘或沒有足夠可辨事件，保留實際時長、原因與首個失敗序號。若屋內太安靜，行為方只調導演事件牌組與故事線節奏，保留閒置零呼叫。若有戲卻看不清，回地圖線修畫面。修後回 M7，再驗受影響的 M8 項目。完整 P3 導演仍屬階段 5。[共識 §5 第 2 點](inputs/idle-trigger-consensus.md#L69) · [地圖回饋](../ux/map/consensus.md#L10) · [規格 §11、§13](../character-observation-game-spec.md#L665) |

**M8 另報（2026-12-06 AI 介入會議與如願裁決）。** 除上表，M8 另報：首場戲時間；最長沉默（分列冷場原因）；按用途與原因分列的送件數；每人出句與重複次數；接龍上限的實際呼叫數（預設 R=13、B=24、N=12 是 mock 下選定，依真 Haiku 重調）。**D38-b**：每條故事線從開線到有人取得謎底代幣隔了幾遊戲分鐘，只量測、不設門檻。**待辦：D38-a**（帶謎底代幣的牌不排在該線第一張升級牌）如願已決定延後，牌序目前不鎖；拿到 D38-b 數字後再回頭決定。（共識全文在專案檔案 ai-intervention-council/consensus.md）

## M9　交付 OC Studio 匯入格式草案

**M8 接受後才開工。** 產品與技術顧問唯讀對照 OC Studio 可取得的具版本匯出定義或去識別樣本。可寫範圍為 `docs/plan/` 的一份格式草案，內容是來源與目標版本、欄位對照、缺值處理及內嵌開局 JSON。來源欄名目前**未查證**。若來源僅如願能取用，由如願指定版本或提供樣本。交付範圍止於文件與範例。[產品計畫〈OC Studio 匯入準備〉](./01-project-plan.md) · [四步交付](./_prompts/factsheet.md#L17)

**出口。** Claude 能沿對照表把兩名非內建 ID 的角色、一項秘密、一條單向關係與一個世界的開場資料，組成 `{world_config, profiles, seed?}`。逐欄標明來源位置、直映／轉換／預設／待作者補／略過。公寓場景與物件取有版本的範本。QA 將兩張卡各送 `validateContract("CharacterProfile", …)`，世界送 `validateContract("WorldConfig", …)`，另核角色、關係及物件引用。刪去必填欄須被契約拒絕，懸空的關係 ID 在交叉核對時須被指出。範例描述一個新故事的起點。**§12** 本關無新增結案項目，簽收物是階段 4 草案。[建局輸入](../../apps/server/src/server.ts#L101) · [WorldConfig 與 CharacterProfile](../contracts/cog-contracts.v1.schema.json#L137) · [packages/contracts/src/validators.ts](../../packages/contracts/src/validators.ts#L37) · [產品計畫的正反例](./01-project-plan.md)

### 後續階段的 §12 歸屬

| 階段 | 何時結案 |
|---|---|
| 5　故事因果與長局（P3／P4） | **#7** 用相同設定、五個不同種子，每局 60 遊戲分鐘，mock 與真模型各一組。各組的事件類型序列兩兩平均編輯距離 >30% 序列長度，故事線組合不能五局全同。試玩至少留一條從開啟到結束的因果鏈。兩小時長局再驗 **#5、6** 與版本遷移，分開記錄 M6 本次必需的舊 `idle` 遷移。[規格 §11 P3／P4、§12 #7](../character-observation-game-spec.md#L670) · [QA 十項驗收](./05-verification-and-risks.md) |
| 6　角色盲評（P5） | **#10** 每個受評設定用 3 組角色 × 8 情境 × 5 次，Batch API 跑外部評測，逐指標盲評、比較前版，人工判定角色、因果、重複與私密資訊。`tools/eval-batch` 可先 dry-run。P5 前維持 Haiku 5.5，P5 後由如願定預設模型。[規格 §12.1](../character-observation-game-spec.md#L692) · [UX 第 8 題](../ux/open-questions.md#L15) · [Batch 工具](../../tools/eval-batch/src/cli.ts#L145) |
| 7　公開前驗證（P6） | 正式 HTTPS 的探測與實際 429／`retry-after` 留待有授權與可觀察的環境，和本機模擬分開記。部署版本另擴驗 **#2**、CSP 與外部安全審閱。[P0 待補測項目](../p0/results.md#L19) · [規格 §11 P6、§15](../character-observation-game-spec.md#L673) |

## 只有如願能處理的事

| 最早受影響的里程碑 | 如願的動作 |
|---|---|
| **M1** | 在自己的瀏覽器用自己的金鑰試玩，指出舊局的累眼或無聊片段。QA 可沿用已有紀錄，工程兩線照常推進。[試玩交接](./_prompts/factsheet.md#L21) · [P2 工單〈目標〉](../p2/brief.md#L5) |
| **M8** | 在通過 M7 的候選完成自己的 30 分鐘真模型局，留下觀看感受與版本，明確接受或退回。M7 盲測的招募和計分由協調者與 QA 承接。[產品階段 3](./01-project-plan.md) · [P2 退出條件](../character-observation-game-spec.md#L669) · [地圖人工測試](../p2/map-brief.md#L21) |
| **M9，僅來源私有且團隊無可讀定義時** | 提供去識別樣本或指定可核對的來源版本，使來源欄位能列明出處。[產品計畫〈OC Studio 匯入準備〉](./01-project-plan.md) |
| **M9 之後或首次提出該動作時** | P5 盲測後選預設模型。合併 `master`、部署及其他不可逆操作要如願對該次行動明示授權。日常技術選擇、開工與整合分支審查依三位 GPT 顧問共識由主持人決定。[規格 §11、§15](../character-observation-game-spec.md#L726) · [議會權責](./_prompts/factsheet.md#L25) |

## 與其他角色的介面

| 角色 | 本路線圖採用的輸入 | 交還的結果 |
|---|---|---|
| 產品計畫（[01](./01-project-plan.md)） | 依階段 1–7 排範圍，先三人原型，再做角色卡與世界格式草案。 | M8 的候選版、如願可複述的因果與簽收原話。M9 的來源版本、兩張卡與一個世界的欄位覆蓋及缺口。 |
| 技術規格（[02](./02-spec-revision.md)） | 02 定契約、跨存讀的規則版本、事件重建與伺服器預扣介面。 | M6 的合法租約與並行預扣反例，M7 的冷回放首個歧異版及硬停結果，M8 的實測用量，供修訂 §5、§9、§10。 |
| 行為系統（[03](./03-behaviour-system.md)） | 03 定共用選擇器、娛樂分類、嚴格的耐受界線與戲劇呼叫試算。 | M6 按種子取得的來源事件、(a)–(c) 的逐項差異與 M8 可回查的冷場片段。以五類起因分列每人每 120 遊戲分鐘的初次決策、額外送件率及全屋總數，交回 03 取代頻率假設。 |
| QA 與風險（[05](./05-verification-and-risks.md)） | 05 定義覆蓋、試玩採樣、各指標分母及風險。 | M2–M7 各提交的實跑輸出、版本與地圖四輪原始計分。M8 分交 1× 無操作 30 分鐘、同種子 4× 插話、真實送件紀錄及如願簽收。05 的真模型局可記錄不同速度，(d) 另需完整固定速度樣本。[05 試玩流程](./05-verification-and-risks.md) · [共識 §4](inputs/idle-trigger-consensus.md#L65) |

主規格 v0.1 §5.2 的 `idle` 列仍准許冷卻後詢問模型，§10.3 仍寫前端主控、後端鏡像。02 併回規格時須改為閒置零呼叫、送件前預扣與硬停凍結。交給 QA 的插話界線採現行程式的「恰三句可交，第四句才過期」。技術稿已備妥替換條文，與產品、行為第二輪稿一致。[技術稿 §5.2、§5.8、§10.3](./02-spec-revision.md#L42) · [v0.1 §5.2](../character-observation-game-spec.md#L171) · [v0.1 §10.3](../character-observation-game-spec.md#L654) · [產品稿〈保留插話〉](./01-project-plan.md#L42) · [行為稿〈保留插話〉](./03-behaviour-system.md#L35) · [裁決 A、B](./_prompts/round2.md#L7)

## 需要主持人裁決

1. **M5 的長動作如何判讀。** 地圖檢查 19 要求 active 角色在 30 遊戲分鐘內開始或完成動作，內容卻有 45 tick 的書桌工作與 120 tick 的整段睡眠。選項一是照原判逐窗記失敗。選項二是保留原始計數，另標記跨窗的合法在途行動，追到預定結束或具因中斷並確認釋放占位，才判定它有進展。**建議選二，作為對檢查 19 判讀方式的明示修訂**。裁定前照原門檻記錄，逾期無進展、永久停滯與同角色同門連敗三次仍擋 M5。[地圖規格〈物件表〉](../ux/map/map-spec.md#L128) · [地圖檢查 19](../ux/map/map-spec.md#L523) · [QA〈地圖實作的長跑驗收〉](./05-verification-and-risks.md)
2. **M6 已送出卻沒有用量回報時，預扣如何結帳。** 兩個可執行做法都保留該次呼叫及金額占額。其一是顯示「待結算」，跨重整保留最高可能金額，拿到可核對用量後才釋放差額。其二是先按最高額列為保守估計，日後有可核對用量再列更正。**建議選一**，讓如願分得清實際用量與仍被占用的額度。此決定只影響未回報項目的帳務與文案，兩種做法都須通過 M7 的雙請求、結算去重與硬停測試。[閒置觸發共識 §2](inputs/idle-trigger-consensus.md#L25) · [P2 逾時決議](../p2/brief.md#L16) · [現行用量契約](../contracts/cog-contracts.v1.schema.json#L824)
