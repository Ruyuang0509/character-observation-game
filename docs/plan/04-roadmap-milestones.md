# 觀察屋推進計畫與里程碑

**2026-12-05｜如願在 M8 驗收第一個可玩原型，M9 才開始對照 OC Studio 欄位。** 工程已交出可試玩的版本。如願正在看的那一局、程式測試和地圖辨識盲測，各回答不同的問題。下列 M1–M9 是本次排程提案，通過與否都記在受測版本上。依據為 [docs/plan/_prompts/factsheet.md:17–34](_prompts/factsheet.md#L17) 及 [docs/character-observation-game-spec.md](../character-observation-game-spec.md) §11–12。

## 現在從哪裡接手

| 如願的四步 | 對應 v0.1 §11 | 截至 12 月 5 日的狀態與下一關 |
|---|---|---|
| 1　框架與自帶金鑰探測 | P0 本機部分 | 如願在 localhost 的 Chrome 完成探測。Haiku 5.5 關思考、低 effort 的 5 次呼叫，中位數 2.15 秒，每次依當時牌價估約 US$0.00041。正式 HTTPS 與真實 429 留待有部署時補證。[docs/p0/results.md](../p0/results.md)〈結果〉、〈對規格假設的結論〉 |
| 2　無金鑰的完整循環 | P1，含 P4 的基本存讀、匯出入與回放 | `a165917` 已交付三人公寓的決策、裁決、播放與存讀循環。新版地圖須在 M2–M7 重驗 §12 的 1、3、4、5、6、8。[docs/plan/_prompts/factsheet.md:19–23](_prompts/factsheet.md#L19)、[docs/p1/brief.md](../p1/brief.md)〈目標〉與〈里程碑〉 |
| 3　真模型、預算、30 分鐘觀看 | P2，加上本輪地圖修正 | `87c5eda` 是試玩基線。交接記錄為 201 項測試，本次未重跑。預算欄位重疊已修。如願回報地圖單調、看久累眼，apt4.0 正在另一條工作線實作。本 checkout 的內建資料仍為 apt3.1，地圖工單各關最新提交與如願最終結論均**未查證**。M8 才能簽收。[docs/plan/_prompts/factsheet.md:14–23](_prompts/factsheet.md#L14)、[packages/engine/src/sample.ts:6–32](../../packages/engine/src/sample.ts#L6)、[docs/p2/map-brief.md](../p2/map-brief.md)〈背景〉 |
| 4　OC Studio 匯入格式草案 | 原規格 P0–P6 沒有對應階段 | M9 只交角色卡與世界欄位對照、範例及未決欄位。原規格 P4 的主題是長局存檔與版本。[docs/plan/_prompts/factsheet.md:17–19](_prompts/factsheet.md#L17)、[docs/character-observation-game-spec.md](../character-observation-game-spec.md) §5.14、§11 |

前端用 React／PixiJS。瀏覽器以自寫 `fetch` 直連 Claude，金鑰只在瀏覽器記憶體與送往供應商的請求標頭，後端裁決提案。P5 盲測前用 Haiku 5.5，只有關鍵時刻開思考。共用世界與輸出規則排在個別角色之前，Haiku 快取前綴門檻為 512 tokens。例行／關鍵逾時為 8／20 秒，逾時一次即交規則備援。真模型以 token bucket 限流，預設每分鐘 12 次，可調 6–12。單局預設 600 次、200 萬 tokens、US$0.50。這些數值記入試玩紀錄，後續比較才知道是哪個版本、哪一種設定。[docs/character-observation-game-spec.md](../character-observation-game-spec.md) §4.2、§5.7、§10.3、§15，[docs/dev/briefs/provider-anthropic.md](../dev/briefs/provider-anthropic.md) §1、§3，[packages/provider-anthropic/src/request.ts:115–132](../../packages/provider-anthropic/src/request.ts#L115)、[packages/provider-anthropic/src/provider.ts:38–63](../../packages/provider-anthropic/src/provider.ts#L38)、[apps/web/src/budget-guard.ts:37–43](../../apps/web/src/budget-guard.ts#L37)。

## 關鍵路徑與工作樹

- **地圖與簽收**　M2 → M3 → M4 → M5 → M7 → M8 → M9。M2–M5 對應地圖工單原定的四次提交。地圖文件自稱的「P1」是這四關的內容與前端範圍。地圖的「P2」擴充留待以後。[docs/p2/map-brief.md](../p2/map-brief.md)〈範圍〉、〈里程碑〉，[docs/ux/map/map-spec.md](../ux/map/map-spec.md)〈目標與範圍〉。
- **現在可並行**　M1 接續如願既有試玩，與 M2 同時進行，紀錄直接交 M8。三位 GPT 顧問此時即可整理 M6 兩種路線。M2 合入整合分支並交還 `packages/engine` 後，若採新行為，M6 的引擎可與 M3–M5 的前端平行。M6 若需改 `apps/web`，等 M5 交還該套件。M7 等兩條線會合。QA 可提早安排盲測者，M4 有畫面即可備片，計分用最後候選版。[docs/dev/workflow.md](../dev/workflow.md) §2–3、[docs/plan/_prompts/factsheet.md:25–34](_prompts/factsheet.md#L25)。
- **派工與收件**　Claude 開工單時列可寫目錄、測試與基準提交。每個 Codex 用獨立 worktree，同一時間一個套件只有一個寫入者，跨層驗收共用的 `tests/acceptance` 也依此交接。需要改正式契約時，先單獨整合 `docs/contracts/` 與 `packages/contracts`，下游再開分支。地圖四關沿用 `cog.v1`。[docs/dev/workflow.md](../dev/workflow.md) §1–3、[docs/p2/map-brief.md](../p2/map-brief.md)〈不可違反〉。
- **每次交件**　Codex 先提交並推工作分支，中斷或失敗也保留 WIP、結束碼及 `.codex-run/<任務>/status.json`。Claude 按 30／60／120 分鐘檢查進度，看 diff 與測試輸出，安排 Codex 交叉審查，再合入整合分支。修正時先重跑失敗項，再跑一次全套。每個地圖里程碑都要 `npm run typecheck`、`npm test` 通過並以英文提交。正式 Playwright 由 Claude 在本機另跑 `npm run test:acceptance`，自動測試用 mock 或錄製回應。[docs/dev/workflow.md](../dev/workflow.md) §1–4、[docs/p2/map-brief.md](../p2/map-brief.md)〈測試〉與〈里程碑〉、[package.json:12–20](../../package.json#L12)。

## M1　接續進行中的如願試玩

**交付與責任**　從 `87c5eda` 的既有局開始。如願在自己的瀏覽器使用自己的金鑰。QA 記錄版本、局／種子、時間、速度、模型、實際預算與限流，以及回報預算欄位、地圖疲勞時對應的畫面或事件。記錄可放 `docs/p2/` 的試玩紀錄，無產品套件寫入。M2 的開工與 M1 的結果互相獨立。[docs/plan/_prompts/factsheet.md:21–23](_prompts/factsheet.md#L21)、[docs/p2/brief.md](../p2/brief.md)〈目標〉、[docs/ux/ux-spec.md](../ux/ux-spec.md) §3.2–3.3。

**過關**　QA 和如願能指出是哪一局、已看多久、哪些數字能從該局取回、還缺哪段。用量只留數字。延遲可在如願本機記錄每次請求耗時，觀察筆記用事件編號對照。現行 `/usage` 傳累計呼叫與 token，單次 `latencyMs` 在轉接器回呼，缺少的舊資料標「未查證」。M1 交出可接續的紀錄即過關，30 分鐘完成與體驗決定記在 M8。**§12** 本關沒有新結案，提供 #9 及 §10 實測的基線。[apps/web/src/app.tsx:166–173](../../apps/web/src/app.tsx#L166)、[apps/web/src/api.ts:216–235](../../apps/web/src/api.ts#L216)、[packages/provider-anthropic/src/provider.ts:160–170](../../packages/provider-anthropic/src/provider.ts#L160)、[docs/character-observation-game-spec.md](../character-observation-game-spec.md) §8.1–8.2、§11 P2。

## M2–M5　apt4.0 地圖的四次提交

四關由地圖 Codex 實作，Claude 與 QA 驗收，無須如願提供金鑰或到場。M2–M5 的輸出是「雨夜劇場 × 公寓手記」實作版。既有 1440／1024 截圖的證據限於樣稿，360 寬與實機觀看仍須另驗。[docs/ux/decisions/consensus.md](../ux/decisions/consensus.md) §2、§5，[docs/ux/review.md](../ux/review.md)〈第二輪／已驗證、尚未驗證〉、[docs/p2/map-brief.md](../p2/map-brief.md)〈里程碑〉。

| 里程碑與依賴 | 交付與可寫範圍 | 如何過關、對應 §12 |
|---|---|---|
| **M2　載入新公寓並驗證地圖資料**。接續進行中的地圖工單。 | `packages/engine/src/sample.ts` 換成 apt4.0，三人各從自己房間可走格起步，包裹到玄關。`apps/web/src/scene-art.v1.json`、`scene-art.ts` 與 `animation-registry.ts` 接載入器及 `sleep`、`work_desk`、`wash`。若有舊座標，地圖工作樹一併認領相應的 `packages/engine/test/`、`apps/server/test/` 或 `tests/acceptance/` 測例，並在提交列明。 | 對**實際內建資料**跑地圖檢查 1–10 與 18 條載入驗證。20×12、8 區、14 個物件，68 格阻擋、172/172 可走、10/10 扇門可達、23 個席位依次佔用仍可達。壞版本、未知欄位或動畫要拒載並顯示原因。新圖重驗 **#3、4、5**。[docs/p2/map-brief.md:11–16,29–35](../p2/map-brief.md#L11)、[docs/ux/map/map-spec.md](../ux/map/map-spec.md)〈載入時 validator〉、〈驗收檢查〉1–10。 |
| **M3　讓畫面跟著已播放的事件**。依賴 M2。 | 地圖工作樹獨佔 `apps/web`，由 `src/player.ts`、`src/replay.ts`、`src/scene-art.ts` 建立播放與回放共用的投影與生活痕跡。 | 同一起點、同一 `seq` 的物件佔用、物品持有人、天氣與 `sim_tick` 一致。地圖檢查 12、13 餵入完成、中斷、缺起因的煮飯事件，只計已完成且能回接起因者，碗盤最多三段。**#6、8 的前置證據**，兩項都在 M7 做端對端驗證。[docs/p2/map-brief.md:14–18,33–35](../p2/map-brief.md#L14)、[docs/ux/map/map-spec.md](../ux/map/map-spec.md)〈生活痕跡規則〉、〈驗收檢查〉12–14。 |
| **M4　看得清楚誰在做什麼**。依賴 M3。 | 地圖工作樹續管 `apps/web/src/scene.tsx`、`app.tsx`、`styles.css`。交九層場景、四時段 × 晴雨、角色輪廓、DOM 台詞泡泡及靜態層快取。 | 地圖檢查 16 用假時鐘驗每秒至多換一次焦點、淡換 180 ms、減少動態時 0 ms。720 px 舞台上角色至少 32 px，非焦點亮度 62.5%。ticker 直接更新 Pixi 物件。Claude 對照實際泡泡、所指角色與事件列，長台詞的全文可從事件紀錄讀取。M7 再以整合版複驗 **#8**。[docs/p2/map-brief.md:16–19,33–36](../p2/map-brief.md#L16)、[docs/ux/map/map-spec.md](../ux/map/map-spec.md)〈角色可讀性〉、〈效能預算〉、〈驗收檢查〉16–17，[docs/ux/decisions/consensus.md](../ux/decisions/consensus.md) §5。 |
| **M5　驗證長跑與回放，交付實作截圖**。依賴 M4。 | 地圖工作樹負責 `tests/acceptance/` 的 Playwright 或 Node 長跑腳本、`docs/ux/map/_check/impl/` 截圖，並在 `apps/web` 修白天廚房過亮、小晴衣色、姓名牌對比、浴室陳設。 | 地圖檢查 14 同存檔從頭播放、跳轉、重新載入，相同 `seq` 的痕跡雜湊相同、模型請求 0。檢查 19 用固定種子在 0.5×／1×／4× 各跑 **30 遊戲分鐘**，另跑 **8 小時 headless**。留 `NO_PATH`、中斷與同門失敗統計。每名 active 角色在 30 遊戲分鐘內有行動開始或完成，同角色同門連續三次失敗為 0。Claude 核看檢查 11、15、17、20–22 的實作圖或人工結果，含 1440 px 頁面、4× 在中階筆電觀看 30 分鐘、動態 Graphics ≤30、draw calls ≤20、暫停／背景停 ticker。重驗 **#1、6、8 的地圖部分**。[docs/p2/map-brief.md:21–36](../p2/map-brief.md#L21)、[docs/ux/map/map-spec.md](../ux/map/map-spec.md)〈驗收檢查〉11–22，[docs/ux/map/README.md](../ux/map/README.md)〈樣稿已知問題〉。 |

M2 的檢查腳本要能在這份 checkout 解析 [docs/contracts/cog-contracts.v1.schema.json](../contracts/cog-contracts.v1.schema.json)。現有 [docs/ux/map/_check/check_map.py:9–12,57–81](../ux/map/_check/check_map.py#L9) 讀的是兩份 `proposed.json`，且組出的 schema 路徑多了 `character-observation-game/docs`。可在地圖工作樹修正檢查入口，或直接以正式 schema 驗內建設定。

M3、M5 各驗一份新圖與舊圖存檔，依各檔 `scene_id` 和 `content_version` 選圖。QA 要能以 M1 的 apt3.1 存檔副本重現當時的座標與事件，遇到未知版本則在載入時說明原因並保留原檔。這項回歸可用 [docs/contracts/examples/07-save-snapshot.json](../contracts/examples/07-save-snapshot.json) 的 apt3.1 範例與候選版新局驗證。[docs/ux/map/map-spec.md](../ux/map/map-spec.md)〈載入時 validator〉第 2 條、[apps/web/src/app.tsx:195–196,534–550](../../apps/web/src/app.tsx#L195)。

M5 若發現門口永久停滯，就交回資料／尋路責任人修正並重跑。涉及引擎規則時另外立工單，維持地圖工單只改內容與前端的範圍。**真人盲測是 M7 的放行條件**，地圖 Codex 只須備妥可測版本。[docs/p2/map-brief.md:21–27,38–43](../p2/map-brief.md#L21)、[docs/ux/map/map-spec.md](../ux/map/map-spec.md)〈待決問題〉。

## M6　決定哪些時刻值得問模型（條件式）

**依賴與交付**　三位 GPT 顧問先就兩種路線達成共識，由主持人記下結論、適用版本與可派工範圍。如願這一關無須提供金鑰。RimWorld 的研究把固定順序的選擇樹、需求分數、負責執行工作的 job driver 與控制事件節奏的敘事者分開。「推論」觀察屋可在保留五種現有動作與提交規則下借用這個分工。研究的觀察屋方案仍是提案。依據為 `D:\Softwares\Claude\second brain system\workspace\cog-research\rimworld\reverse-engineering.md` §1–3、§8–9，及 [docs/plan/_prompts/factsheet.md:29–34](_prompts/factsheet.md#L29)。

| 決議 | 可寫範圍與交付 | Codex 和 QA 如何驗 |
|---|---|---|
| **A　若採納（建議路線）** | M2 交還 `packages/engine` 後，在該工作樹統一 `src/advance.ts`、`triggers.ts` 兩處的閒置路由，讓角色閒下來或需求告急時，由規則挑選可執行的動作。只有列入觸發表的戲劇時刻才開模型租約。模型不可用時，`src/fallback.ts` 中的小型決策樹挑可行替代。行為顧問交付觸發與冷卻表，事件節奏由規則導演負責，動作由角色自己選。預算耗盡時依下列裁決收尾或只用規則續看。若需改租約處理，`apps/server` 單獨派工。停止、續看及計數顯示由 `apps/web` 在 M5 後接手。 | 固定種子的安靜情境跨過 30 遊戲分鐘仍有合法生活動作，`idle` 的模型請求為 0。另用可辨識的戲劇事件，實際進入 mock 供應商一次。安排該請求逾時，只提交一次 `fallback`、無逾時重試。預算用完後新增付費呼叫為 0，普通 `rule` 行動不計成備援熔斷。內建局亦要自然觸發台詞和移動，通過 M7 的 #1。[packages/engine/src/advance.ts:576–615](../../packages/engine/src/advance.ts#L576)、[packages/engine/src/triggers.ts:27–98](../../packages/engine/src/triggers.ts#L27)、[packages/engine/src/fallback.ts:31–69](../../packages/engine/src/fallback.ts#L31)、[docs/character-observation-game-spec.md](../character-observation-game-spec.md) §5.2、§5.7、§9–10，[docs/contracts/cog-contracts.v1.schema.json](../contracts/cog-contracts.v1.schema.json) 的 `CommittedEvent.source`。 |
| **B　若否決** | 維持現行 `need_urgent` 與 30 遊戲分鐘冷卻內的 `idle` 走規則，冷卻期滿的 `idle` 可排模型決策，失敗走現有備援。撤下 A 專用的引擎、前端續看及計量變更。QA 只需唯讀檢查這條路線，M7 直接整合地圖。 | 固定情境驗冷卻內外、逾時不重試、額度／預算停止，並驗證插話。M8 的呼叫數、花費、空白時間用 B 版實測，A 的省費假設留待以後。[docs/character-observation-game-spec.md](../character-observation-game-spec.md) §5.2、§5.8、§9–10，[packages/engine/src/advance.ts:598–613](../../packages/engine/src/advance.ts#L598)、[apps/web/src/scheduler.ts:345–353,389–392,773–795](../../apps/web/src/scheduler.ts#L345)。 |

**§12**　M6 對 #3、6、8、9 提供行為回歸樣本，M7 在整合版判定。M6 的 A／B 會改變 M7 的測例與 M8 的用量基準，M9 的角色卡與世界欄位對照可沿用兩條路線。若議會仍在討論，地圖照走。到 M7 仍未決，主持人需明記「本候選沿用 B」或「等 A」，再由 QA 按記錄的路線評估。變更契約或引擎規則另依工作樹流程排入。地圖工單與 P3 完整故事系統各有自己的出口。[docs/dev/workflow.md](../dev/workflow.md) §2–3、[docs/character-observation-game-spec.md](../character-observation-game-spec.md) §11、[docs/p2/map-brief.md](../p2/map-brief.md)〈不可違反〉。

## M7　驗收整合版，決定能否保留 20×12

**依賴與交付**　M5 地圖與 M6 選定路線就緒，Claude 記下候選的提交編號、`content_version`、`ruleset_version` 及固定種子。QA 接管 `tests/acceptance/`，留測試輸出、失敗情境、實作截圖及盲測原始計分於該版本的驗收紀錄。產品缺陷回交原套件唯一寫入者。此關由 Claude、QA 與未參與設計的受試者完成，如願無須輸入金鑰。

**先驗程式。** Claude 在候選版跑型別、單元和本機 Playwright。§12 曾通過的項目要在本版重驗。某項只有部分證據時，列出缺口、交回修正並重跑該項與完整測試。基準為 [docs/character-observation-game-spec.md](../character-observation-game-spec.md) §5.14、§12，及 [docs/dev/workflow.md](../dev/workflow.md) §4。

| §12 | 候選版必須留下的證據 |
|---|---|
| #1　無金鑰全循環 | 正常排程、mock、4× 跑足 **10 現實分鐘**，至少推進 1,500 遊戲分鐘、100 個已提交事件、10 次 mock 請求，含台詞及移動，再完成存檔、讀檔、回放。全程零外連、無未處理錯誤。正式成績用預設時長。[tests/acceptance/src/acceptance-1.spec.ts:5–18,172–235,268–277](../../tests/acceptance/src/acceptance-1.spec.ts#L5) |
| #2　金鑰邊界 | 用探針經攔截的供應商端點至少成功一次。遊戲後端請求標頭／本文、紀錄、SQLite、匯出檔及瀏覽器儲存掃描皆 0，故意寫入的正控能命中。[tests/acceptance/src/acceptance-2.spec.ts:175–246](../../tests/acceptance/src/acceptance-2.spec.ts#L175) |
| #3、4、5　拒絕、重送與續玩 | 1,000 份模糊提案中，被拒者的狀態雜湊、版號均不變。同提案並發 5 次、間隔 5 次只提交一次，換內容回 409。存檔、後端重啟、讀回後雜湊、事件數、各人記憶數相同，下一情境仍引用舊記憶。[packages/engine/test/determinism-fuzz.test.ts:551–580,614–660](../../packages/engine/test/determinism-fuzz.test.ts#L551)、[apps/server/test/server.test.ts:490–511,566–720](../../apps/server/test/server.test.ts#L490) |
| #6、8　回放與當下畫面 | 回放時供應商請求增量為 0，逐版狀態雜湊、台詞與紀錄吻合。補一個獨立對照，從初始狀態套用已提交事件，刻意改動一筆會影響位置的中途事件時，能定位第一個偏差版。現有 `prepareReplay` 對保存的 checkpoint 本身重算雜湊，M5 的痕跡雜湊也只涵蓋顯示層。將每個可見泡泡與紀錄列逐一對照已提交事件前綴的 `data-event-id` 和 `seq`，並比對暫停位置，避免只選到本來就有 ID 的元素。[apps/web/src/replay.ts:18–50](../../apps/web/src/replay.ts#L18)、[tests/acceptance/src/p1.spec.ts:43–103,119–146,167–181](../../tests/acceptance/src/p1.spec.ts#L43)、[docs/ux/map/map-spec.md](../ux/map/map-spec.md)〈驗收檢查〉14 |
| #9　硬上限與停止 | 將呼叫上限設 5，檢查 80% 提示與第 6 次未送出。模擬額度錯誤、連續逾時與連續拒答後計數不再增加。若 M6 採 A，另驗硬停後的玩家操作與既有租約收尾。[tests/acceptance/src/acceptance-9.spec.ts:53–121](../../tests/acceptance/src/acceptance-9.spec.ts#L53)、[docs/p2/brief.md](../p2/brief.md)〈範圍〉5–6 |

**再驗人能否看懂。** QA 招募至少 10 位未參與設計者，隱藏姓名，每人每輪看 30 個隨機 1 秒片段，每個角色 10 個，含走路、桌前與共享物件。在 720 px 舞台、1440 px 頁面各測 1×、4×。每一輪「誰」「哪一房」「在做什麼」各自及三項全對率都要 **≥90%**。QA 保留各輪分子、分母供 Claude 複算。任一輪未過，回到 16×10 重做版面，保留照明、對比與輪廓的改善。若問題在桌前動作，畫畫、打字、閱讀三姿勢一併升為本輪。回退版以其實際內容版本重驗適用的地圖、可讀性及 §12 回歸後才送 M8。招募未齊時，20×12 記為待驗，主持人也可先送改良過且已驗的 16×10 候選。這項判定已有共識，工程截圖與如願個人喜好均不能代填。[docs/ux/map/map-spec.md](../ux/map/map-spec.md)〈驗收檢查〉18、〈待決問題〉，[docs/ux/map/consensus.md](../ux/map/consensus.md) §3.6、§5，[docs/p2/map-brief.md:21–27](../p2/map-brief.md#L21)。

## M8　如願簽收第一個可玩原型

**依賴與交付**　以 M7 通過的候選版及 M1 試玩紀錄送驗。QA 在 `docs/p2/` 整理試玩摘要，由技術顧問用 token 與延遲實測更新 §10 試算依據。建議 QA 先比對兩版的差異。若只有顯示變動，模型路由與負擔相同，沿用已完成的一局 30 分鐘，加上如願親看候選的新地圖。若換圖改變碰面頻率、M6 換了路由，或原局未能代表候選的成本與觀看節奏，舊局作對照，由如願在候選完成一局 30 現實分鐘。各版本分開記，保留同一局的起訖。[docs/character-observation-game-spec.md](../character-observation-game-spec.md) §1.1、§10–13，[docs/p2/brief.md](../p2/brief.md)〈目標〉、[docs/ux/map/consensus.md](../ux/map/consensus.md) §2–3。

**過關由如願決定。** QA 附上實際觀看時間與速度、呼叫總數與每現實分鐘次數、輸入／輸出與快取 token、估算美元、延遲 p50／p95 與樣本數、無事可看的片段、重複動作、逾時／備援及作廢比例（附分子、分母）。將 `rule`、`model`、`fallback` 的行動數與占比分列。歷史作廢比例 27% → 21% → 11% 僅在分母相同時拿來比較。請如願指出一段看得懂的互動、長看會不會累、想繼續看或想停下的原因，並確認能暫停、存檔、讀回及看回放。她記下「接受」與候選版本，才關閉步驟 3。若退回，記下事件或時點，交回對應的地圖或行為工作樹。其餘阻斷問題交原套件負責人，修完重過 M7，再由如願確認。**§12** 承接 #1–6、8、9，補齊 §11 P2 真人試玩。#7、10 另有專門評測。[docs/plan/_prompts/factsheet.md:19–29](_prompts/factsheet.md#L19)、[docs/ux/ux-spec.md](../ux/ux-spec.md) §1.1–1.3、§3.3–3.6，[docs/character-observation-game-spec.md](../character-observation-game-spec.md) §10–13。

## M9　交 OC Studio 匯入格式草案

**依賴與範圍**　M8 簽收後，產品與技術顧問從已接受的角色卡、世界設定與內容版本出發，以唯讀方式對照 OC Studio 可取得的匯出樣本或版本化型別。建議落點 `docs/plan/`，只寫欄位表、內嵌 JSON 範例及待補資料。可執行的匯入器、帳號串接、兩站 API 與正式資料遷移另案。本次未查證 OC Studio 來源欄名。[docs/plan/_prompts/factsheet.md:17–19](_prompts/factsheet.md#L17)、[docs/character-observation-game-spec.md](../character-observation-game-spec.md) §5.3–5.4、§8.2。

**過關**　Claude 能用文件走完一張角色卡及一個世界。草案標出格式版號、來源版本及目標 `cog.v1`。每個來源欄列出出處，逐欄標直映、轉換、預設、待作者補或略過。範例說清楚名稱、口吻、秘密與公開背景的區別，以及世界摘要、規則、開局、關係和公寓範本如何對應。QA 把範例中的角色與世界分別交給既有 `validateContract("CharacterProfile", …)` 與 `validateContract("WorldConfig", …)`，兩個正例通過，刪去必填欄的反例會被拒絕。列出未能在來源樣本核對的欄位，不宣稱已能互通。通常有可讀型別即可起草，來源僅如願能存取時才需要她提供去識別樣本。**§12** 本關無新增項目，交付物是可審閱的步驟 4 草案。[docs/contracts/cog-contracts.v1.schema.json:137–218](../contracts/cog-contracts.v1.schema.json#L137)、[docs/contracts/examples/07-save-snapshot.json](../contracts/examples/07-save-snapshot.json) 的 `world_config` 與 `profiles`、[packages/contracts/src/validators.ts:25–47](../../packages/contracts/src/validators.ts#L25)。

## 原規格 P3–P6 的驗收歸屬

| 後續階段 | 何時才能結案 |
|---|---|
| P3 故事系統，#7 | 同設定、不同種子各開 5 局、各跑 60 遊戲分鐘，mock 與真模型各做一組。事件類型序列兩兩平均編輯距離須大於序列長度的 30%，5 局開過的故事線組合不能全同。試玩記錄另有一條線從開啟走到結束。M5 的長跑沒有量這件事。[docs/character-observation-game-spec.md](../character-observation-game-spec.md) §5.10、§11 P3、§12 #7。 |
| P4 長局與版本，擴驗 #5、6 | P1 之後即可另排。2 小時長局驗存讀續玩、回放逐版一致，另驗版本遷移，與 M5 的 8 小時尋路長跑各自留證。待使用同一套件的工單交還後才排寫入。[docs/character-observation-game-spec.md](../character-observation-game-spec.md) §5.14、§11 P4。 |
| P5 角色評測，#10 | P3 後以 3 組角色 × 8 情境 × 每情境 5 次做盲評，檢查個性、因果、重複與私密資訊，出具與前版比較的報告，再由如願決定預設模型。`tools/eval-batch` 可先 dry-run 算請求數與費用。P5 用 Message Batches API 取得兩個模型的結果，人工盲評核對是否比前版退步。[docs/character-observation-game-spec.md](../character-observation-game-spec.md) §11 P5、§12.1，[docs/ux/open-questions.md](../ux/open-questions.md) 第 8 題，[docs/dev/briefs/provider-anthropic.md](../dev/briefs/provider-anthropic.md) §6、[tools/eval-batch/src/cli.ts:145–189](../../tools/eval-batch/src/cli.ts#L145)。 |
| P6 上線前，擴驗 #2 | 第一次獲准部署時補正式 HTTPS 探測，依 P6 做瀏覽器金鑰探針、CSP 與外部安全審閱。真實 429 與已做的模擬分欄記載。M8 本機原型與 M9 文件可先交付。[docs/p0/results.md](../p0/results.md)〈對規格假設的結論〉、[docs/character-observation-game-spec.md](../character-observation-game-spec.md) §11 P0、P6、§15。 |

## 只有如願能處理的關卡

| 最早會擋住哪一關 | 需要如願做什麼 |
|---|---|
| **M1　真模型試玩取樣** | 在自己的瀏覽器輸入自己的金鑰，使用她接受的單局預算觀察，可沿用進行中的局。金鑰只送 Claude，QA 收數字與觀察。[docs/p2/brief.md](../p2/brief.md)〈目標〉、〈不可違反〉，[docs/character-observation-game-spec.md](../character-observation-game-spec.md) §8.1–8.2。 |
| **M8　原型接受或退回** | 完成／確認一局 30 現實分鐘，親看候選地圖能否久看，對該版本留下接受或退回的決定。M7 的 10 位受試者由 QA 安排，行為與技術派工由主持人依三顧問共識決定。[docs/plan/_prompts/factsheet.md:19–34](_prompts/factsheet.md#L19)、[docs/ux/map/map-spec.md](../ux/map/map-spec.md)〈驗收檢查〉18。 |
| **M9　僅在來源是私有且無其他可讀依據時** | 如願提供可用的去識別匯出片段或指定可引用的欄位版本，足以核對角色與世界。未取得之前，文件可留待確認欄，實際來源相容性仍為「未查證」。此為草案的條件性依賴。[docs/plan/_prompts/factsheet.md:17–19](_prompts/factsheet.md#L17)。 |
| **M1–M9 之外** | P5 盲測後的預設模型由如願定。日後第一次要合併 `master`、部署或執行其他不可逆操作時，須有她對該次動作的明示授權。[docs/character-observation-game-spec.md](../character-observation-game-spec.md) §11、§15，[docs/plan/_prompts/factsheet.md:25–32](_prompts/factsheet.md#L25)。 |

## 與其他角色的介面

| 角色 | 承接的輸入 | 推進端交還的結果 |
|---|---|---|
| 產品計畫（`01-project-plan.md`） | 步驟 3 的觀看目標、步驟 4 的草案範圍 | M8 的版本、如願原話與簽收結果，以及 M9 的角色／世界欄位覆蓋及缺口。 |
| 技術規格（`02-spec-revision.md`） | §5、§9、§10 的觸發、硬停、版本與金鑰邊界，及 §12 的證據定義 | M7 的逐項結果、插話臨界案例、回放獨立對照，與 M8 用量／延遲摘要。請將已採用的路線與實測值納入規格修訂。 |
| 行為系統（`03-behaviour-system.md`） | M6 的觸發表、可行備援、規則與模型行動的辨識方式，以及否決時的路線 | 內建地圖上的固定種子結果、安靜／戲劇兩種情境、作廢比例與如願覺得單調的片段，供下次調整對照。 |
| QA 與風險（`05-verification-and-risks.md`） | 覆蓋缺口、計量分母、盲測題本、真人試玩與離線測試方法 | M2–M7 的提交、測試輸出、地圖版號、盲測各輪結果，以及 M8 的同局紀錄。未執行或無法重建的項目保持「未查證」。 |

## 需要主持人裁決

1. **M6 是否把規則日常納入本次簽收。** A 為閒置全由規則處理、少數戲劇時刻才問模型，模型失效交小型決策樹。B 沿用冷卻期滿可呼叫。建議 A，先要求內建局同時證明「安靜時零呼叫」與「自然碰面仍有戲」。若未及形成共識，明列是否先送 B 候選。M2–M5 可持續。[docs/plan/_prompts/factsheet.md:29–34](_prompts/factsheet.md#L29)、[packages/engine/src/advance.ts:598–613](../../packages/engine/src/advance.ts#L598)。
2. **若採 A，超過預算時世界如何繼續。** 選項一為先顯示硬停，保留存檔與回放，玩家明選「只用規則繼續」後才免費推進。選項二為自動轉純規則並繼續推進。建議一，將免費續看列為須核准的行為變更。單次模型逾時仍立即備援，連續錯誤仍暫停，兩案在硬上限後都不得再發付費請求。技術顧問另須釐清 UX 所寫的伺服器拒絕第 N+1 次與現有瀏覽器守門、後端用量鏡像的責任，M7 分別記錄證據。[docs/character-observation-game-spec.md](../character-observation-game-spec.md) §9、§10.3，[docs/ux/ux-spec.md](../ux/ux-spec.md) §3.6，[apps/web/src/budget-guard.ts:80–101](../../apps/web/src/budget-guard.ts#L80)、[apps/web/src/scheduler.ts:773–795](../../apps/web/src/scheduler.ts#L773)、[apps/server/src/server.ts:869–875](../../apps/server/src/server.ts#L869)。
3. **插話的第三句如何判定。** 任務事實表寫新增 3 句以上會作廢。§5.8、`isDecisionStale` 與既有測試則容許恰好 3 句，新增第 4 句才作廢。建議按本次交辦的 **≥3** 對齊規格、程式與測試。若要沿用 **>3**，請明確提案重開這一個臨界值。兩案均保留插話，M7 前由引擎責任人測 `talk_to` 新增 2／3／4 句與非對話行動，核對租約重用和提交判定。[docs/plan/_prompts/factsheet.md:29](_prompts/factsheet.md#L29)、[docs/character-observation-game-spec.md](../character-observation-game-spec.md) §5.8 第 5–7 點、[packages/engine/src/state.ts:145–177](../../packages/engine/src/state.ts#L145)、[packages/engine/test/interjection.test.ts:55–98](../../packages/engine/test/interjection.test.ts#L55)。
4. **M1 的既有局能否用於 M8。** 可依版本差異保留已完成的 30 分鐘並對候選補看，或一律以最後候選重跑整局。建議採前者的有條件認列，路由、碰面頻率、花費或實際觀看節奏改變就採後者。QA 列差異，如願對最後候選簽收。[docs/character-observation-game-spec.md](../character-observation-game-spec.md) §10–11、[docs/p2/brief.md](../p2/brief.md)〈目標〉、[docs/plan/_prompts/factsheet.md:21–23](_prompts/factsheet.md#L21)。
