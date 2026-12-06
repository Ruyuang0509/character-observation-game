修訂：第 2 輪（2026-12-05），已併入閒置觸發共識與插話邊界裁決。

# 觀察屋角色行為系統

小晴餓了，會自己去廚房。爐子有人用，她可以改拿點心。有人問她冰箱裡的布丁去了哪裡，才輪到模型以小晴知道的事、用她的口吻作答。**日常與急需的模型呼叫都是零。每一筆角色模型決策都必須指回一件已提交的戲劇事件。** 鏡頭焦點不進引擎狀態。顧問已否決額外的聚光升級，以免觀看選擇改變回放或增加付費回話。日後若開放玩家指定關注，須另設明確指令，在局鎖內記下角色、生效 tick 與順序。原型的鏡頭選擇不會觸發這種指令。[閒置觸發共識 §1–3](inputs/idle-trigger-consensus.md#L9)、[規格 §5.2–5.4](../character-observation-game-spec.md)

本文件是產品階段 3、M6 的實作與驗收依據。`87c5eda` 是如願正在試玩的基線。M2–M5 交付 apt4.0 地圖，M7 用整合版驗行為與地圖，M8 由如願簽收第一個可玩原型，M9 才交 OC Studio 格式草案。文中的設計例和預算試算以「推論」標示。新版行為、帳單與觀看結果均**未查證**。[試玩交接](_prompts/factsheet.md#L19)、[01〈產品階段與完成條件〉](01-project-plan.md#L17)、[04〈關鍵路徑〉與 M7–M9](04-roadmap-milestones.md#L17)

## 五層各自決定什麼

RimWorld 的研究把「此刻先處理哪一類事」、「同類工作中哪件值得做」、「工作如何走到完成」分開。敘事者另外安排世界發生什麼事。觀察屋採用這個分工，以下節點、公式與案例均為本作設計（推論）。[RimWorld 研究 §1–3、§7–9](https://claude.ai/artifact/73gP6p4EhMRhw3WLmxWQ54)

| 層 | 觀察屋的職責 | 可沿用的程式與最小改動 |
|---|---|---|
| 需求與作息 | `hunger` 是飢餓，`energy` 是疲累，`social` 是想與人相處，`fun` 是無聊。四個值都是 0–100 的缺口，越高越急。 | `updateNeeds` 已按遊戲 tick 做整數變化，睡眠另有恢復。保留時鐘與用途效果，加上作息權重、個人偏好及娛樂耐受。[規格 §5.3](../character-observation-game-spec.md#L175)、[advance.ts · updateNeeds](../../packages/engine/src/advance.ts#L530) |
| 固定順序的行為樹 | 每個 tick 先保護既有承諾，再處理事件、急需與日常。在同一層才比較分數。 | `startRoutine` 已看需求、容量與物品，但只為最高需求的第一名試路。`fallbackOutputFor` 另寫一套，只替超過 85 的需求找本區用途，否則等 10 分鐘。兩個入口共用同一個以局種子決定同分次序的選擇器。[advance.ts · startRoutine](../../packages/engine/src/advance.ts#L403)、[fallback.ts · fallbackOutputFor／applyFallback](../../packages/engine/src/fallback.ts#L31) |
| 工作執行 | 執行已選定的移動、互動、說話、用物或等候。路被擋要改道，完成或中斷都要釋放本人預留的物件。 | 沿用 `validateProposal`、`apply`、`progressPath`、`completeAction` 的合法性、容量與因果事件。規則也走相同的尋路與佔位檢查，只有到達且完成用途才計效果。[validation.ts · 動作檢查](../../packages/engine/src/validation.ts#L225)、[apply.ts · 提交行動](../../packages/engine/src/apply.ts#L320)、[advance.ts · 移動、中斷、完成](../../packages/engine/src/advance.ts#L66) |
| 規則導演 | 以遊戲時鐘檢查牌組、冷卻與故事線期限，准許這輪不出牌。導演提交環境變化或故事進展，記下誰能感知，當事人各自決定反應。 | 現有世界初始值含 `next_director_tick` 與空故事線，地圖也有事件牌。目前的 `advance` 還沒有完整抽牌或推線循環。原型只需一個能從正常開局走到的真實契機，完整導演、故事線與記憶摘要歸產品階段 5（舊 P3 起）。[state.ts · 初始世界](../../packages/engine/src/state.ts#L56)、[advance.ts · 主迴圈](../../packages/engine/src/advance.ts#L551)、[規格 §5.9–5.10](../character-observation-game-spec.md#L297)、[P2 工單〈範圍〉](../p2/brief.md#L16)、[01〈產品階段與完成條件〉](01-project-plan.md#L25) |
| 角色模型 | 輪到五種戲劇事件之一時，當事人的模型只提一個合法動作。它可開口、改變打算，也可選擇繼續手邊的事。 | `buildDecisionContext` 已組合角色自己的記憶、知識及合法動作。瀏覽器直連 Claude，後端驗提案、提交事實，金鑰留在瀏覽器。沿用 Haiku 5.5 至 P5 盲評，普通決策關思考、低 effort，現行關鍵原因預設為 `thread_beat`。開思考只改已核准請求的模式。[context.ts · 私有情境](../../packages/engine/src/context.ts#L154)、[provider-anthropic/src/request.ts · 模型與關鍵原因](../../packages/provider-anthropic/src/request.ts#L4)、[P2 工單〈已定的決定〉](../p2/brief.md#L16)、[UX 裁決第 8 題](../ux/open-questions.md#L15) |

## 哪一件事可以讓誰開口

每個待決原因都由伺服器的一筆已提交事件產生。下表由高到低。同一角色、同一原因合併，保留可追溯的 `source_event_id`。同一角色的不同原因分別保留，先取已到期者中優先序最高的一個。每人同時最多一張有效租約，別人開口不會單憑這句話取消它。[閒置共識 §1–2、§4](inputs/idle-trigger-consensus.md#L9)、[triggers.ts · computePendingDecisions](../../packages/engine/src/triggers.ts#L6)、[mutations.ts · addPending／eventImportance](../../packages/engine/src/mutations.ts#L84)

| 優先序 | 收到決策的角色與理由 |
|---|---|
| 1　`addressed` | 已提交 `utterance` 的 `addressee_ids` 所列對象，最早從下一 tick 回話。旁聽或點頭都不等於被點名。[triggers.ts · utterance](../../packages/engine/src/triggers.ts#L6)、[apply.ts · startTalk](../../packages/engine/src/apply.ts#L199) |
| 2　`interrupted` | 已提交 `action_interrupted` 所指的工作當事人。例如路被堵住、改道也失敗，或室友開口打斷可中斷的工作。[triggers.ts · action_interrupted](../../packages/engine/src/triggers.ts#L6)、[advance.ts · progressPath](../../packages/engine/src/advance.ts#L66)、[apply.ts · startTalk](../../packages/engine/src/apply.ts#L199) |
| 3　`perceived_event` | 感知 dispatcher 僅排給 `perceived_by` 中除事件本人外的角色；物品轉交與一般環境事件合格，走路計時、等待與改道 telemetry 明確排除。即時派發、同局讀檔與可攜匯入共用同一判定；若造成變動的事情有人目擊，就從那件事追起。[perception.ts · isPerceivedEventStarter](../../packages/engine/src/perception.ts)、[mutations.ts · emitPerceivedTriggers](../../packages/engine/src/mutations.ts)、[apply.ts · relationship_changed](../../packages/engine/src/apply.ts#L117) |
| 4　`thread_beat` | `thread_opened` 或 `thread_progressed` 所屬故事線的參與者。情境仍依當事人的知情範圍建構。[triggers.ts · thread 事件](../../packages/engine/src/triggers.ts#L6)、[context.ts · 角色視角](../../packages/engine/src/context.ts#L154) |
| 5　`plan_complete` | 本人有短期打算的行動完成，或已對人說完話、等了 8 個遊戲 tick 仍無人回答。後者保留原完成事件的 ID。一次普通的吃點心或坐下，完成本身不會替角色創造新打算。[advance.ts · completeAction](../../packages/engine/src/advance.ts#L365)、[advance.ts · 等待回話](../../packages/engine/src/advance.ts#L576)、[mutations.ts · REPLY_WAIT_TICKS](../../packages/engine/src/mutations.ts#L169) |

**移除三個入口上的舊行為。** `advance` 與 `computePendingDecisions` 各自有「滿 30 遊戲分鐘排 `idle`」的分支，均須刪除。直接向 `POST /v1/runs/:runId/decisions` 指定角色時，即使找不到已到期原因仍能開新租約，`buildDecisionContext` 隨即補成 `idle`。M6 要在局鎖內複用有效租約，或核對五種原因、來源事件和 `not_before_tick` 才核發新租約。無到期原因即不開租約、也不預扣。02 的傳輸草案建議此時回 `204`。過期重取與放棄也要核對原決策因果，不能拿另一筆待決事件結掉這筆。舊測例改驗開局、未滿／剛滿／超過 30 分鐘及直接請領都不會替閒置開租約。[advance.ts · 冷卻分支](../../packages/engine/src/advance.ts#L576)、[triggers.ts · 第二處掃描](../../packages/engine/src/triggers.ts#L80)、[server.ts · POST /decisions](../../apps/server/src/server.ts#L608)、[context.ts · 預設原因](../../packages/engine/src/context.ts#L204)、[rules.test.ts · 舊冷卻測例](../../packages/engine/test/rules.test.ts#L368)、[02 §6.1 戲劇租約草案](02-spec-revision.md#L138)

**保留插話。** 甲思考時，乙可回話，丙也可插進同一段對話。台詞依提交順序播放。對 `talk_to`，快照後增加 **3 句仍有效，第 4 句才因句數判 `STALE_CONTEXT`**。目標離場、對話已關閉等讀取集或合法性變化仍分別檢查。若提案改為移動等非對話行動，只驗相關狀態與動作的合法性。[state.ts · isDecisionStale](../../packages/engine/src/state.ts#L140)、[interjection.test.ts · 3／4 句邊界](../../packages/engine/test/interjection.test.ts#L55)、[本輪插話裁決](_prompts/round2.md#L17)、[context.ts · read_set](../../packages/engine/src/context.ts#L177)、[validation.ts · 談話對象](../../packages/engine/src/validation.ts#L225)

**`plan_complete` 不得自己養出無限鏈。** 新局使用行為規則版 `rs_m6.3`。`addressed`、`interrupted`、`perceived_event`、以及由一筆新外部事件開啟或推進的 `thread_beat` 仍是不計數的鏈頭；沒有合格鏈頭就沒有名額，不能把缺少快取視為新鏈。同一普通來源對同一角色只重設一次；故事節點還要核對節點身分與參與者、沿節點事件解析真正外因，再按「角色＋外因 ID」去重，因此重複推線不重設，較晚才送達的另一筆外因仍可重設。每筆待決或在途 `plan_complete` 綁定自己的鏈頭；新鏈頭會淘汰舊鏈工作。每位角色在鏈頭後最多提交 **12 個**由 `plan_complete` 引起的模型行動；租約、失敗嘗試、重送與備援不計。整戶另共用一個 continuation token bucket：每遊戲小時補 **13 token**、最多累積 **24 token**、每次延續消耗一個 token；以整數定點值逐 tick 補充，不用浮點數。個人名額或全戶 token 任一用完就不再開下一筆延續，角色回到規則日常。第 12 個行動仍完整播完才清掉它自己寫入的打算，完成 tick 即可核發下一筆合格工作，不另加一 tick。完成判定比對短期打算的 `set_by_event_id` 與完成動作的開始事件，空打算留下的舊值不算。[plan-chain.ts](../../packages/engine/src/plan-chain.ts)、[advance.ts · completeAction](../../packages/engine/src/advance.ts)

**候答逾時是一般延續，不再封鏈。** 說話完成、候答視窗開啟時就先替這次等待保留一個全戶 token；bucket 不足便不開啟等待。這是量測 R = 13 時採用的行為：及時回答、等待中被新鏈頭取代，或已核發的舊截止失效，都不退還這個 token。等滿 8 tick 仍沒有人回答時，只有產生候答的原鏈仍是目前鏈且尚有個人名額，才可取得一次模型決策；該逾時決策不是鏈頭，並在模型行動成功提交時占用上述 12 次中的一個名額，不在截止時再扣第二個 token。之後若仍有名額與 token，鏈可以繼續；若新的說話行動又開啟候答，則在新等待開啟時另保留下一個 token。`deadlineUsed` 只保留給舊 ruleset 的確定性重播，不再是 `rs_m6.3` 的終止條件。即使截止已變成待決或已核發租約，新收到的 `addressed` 仍會使舊截止失效；及時回答則提交新的 `addressed`，正常重設被回答者。鏈頭、來源歸屬、計數、候答旗標與全戶 bucket 保存在私有 runtime；同局讀檔及可攜匯入依事件 `seq` 與 `action_started.cause_event_ids` 重建，回放只讀事件、模型呼叫為零。公開契約與 `state_version` 維持裁決 C 不變。[turn-taking.test.ts](../../packages/engine/test/turn-taking.test.ts)、[server.ts · stateFromSnapshot](../../apps/server/src/server.ts)

## 一個選擇器管日常，也接得住失敗

下列是觀察屋擬採的固定順序（推論）。每個遊戲 tick 先結算需求、走路、到期工作與回話，再處理這個 tick 已提交的事件。先排戲劇決策，才替空下來的角色安排生活。角色原本能不能被打斷，仍由工作本身決定。[閒置共識 §2–3](inputs/idle-trigger-consensus.md#L9)、[advance.ts · advance](../../packages/engine/src/advance.ts#L551)、[apply.ts · startTalk](../../packages/engine/src/apply.ts#L199)

~~~text
推進一個 tick
  若本局預算硬停，直接返回，維持原 tick
  結算到期工作與回話，導演有到期且合格的事件才提交
  收下可追溯至已提交事件的五種原因，同角色同原因合併並保留來源事件
  決策優先序為 addressed > interrupted > perceived_event > thread_beat > plan_complete
  在局鎖內按優先序、到期 tick、角色 ID 處理
    已有有效租約就沿用，本次不另發
    正在睡覺或有不可中斷工作就保留待決，等能行動再處理
    其餘角色若有已到期的戲劇原因，核發一張租約
  其餘可自由行動的人按角色 ID 呼叫「選日常」，來源為 rule

選日常（角色，來源，備援帶入原租約並排除該租約本身的保護）
  保護睡眠、不可中斷工作、其他待決或在途的戲劇決策、等待中的回話
  受保護時維持現況並返回，備援只記原決策失敗結案
  平日讓既有工作走完，備援若要換工作，先確認新工作合法且原工作可中斷
  列出角色可用的活動，排除容量已滿、缺物品、不可達及已排除的娛樂
  急需 = 依缺口由高到低，找第一個嚴格大於 85 且有可行對策的需求
  若有急需，只在能緩解它的候選中優先選擇實際改善量最大的活動
  否則按需求、時段與個人偏好計分，取正分最高的活動
  同分時先排除可避免的無效重複，按物件及用途 ID 排序，用種子亂數決定
  若兩層均無活動，先去另一個可達的公共位置散步，仍無路才短暫 wait
  提交前再驗路與容量，候選失效就試下一個
  在同一提交中寫入工作、預留、來源、活動文字及本次選擇後的 RNG 狀態
~~~

需求恰為 85 時照一般作息評分。以飢餓 91、疲累 88 為例，先找能解餓的用途。爐子滿了仍應試冰箱。所有食物都到不了，才試能解疲累的活動。一般評分建議就四種需求，以整數加總 `各需求缺口 × 該用途實際可減少的缺口 × 時段權重`，再乘角色對活動的偏好。減少量用當前值減去套用效果後限定在 0–100 內的值，畫稿增加的疲累也計入代價。用遊戲時鐘排早起梳洗、用餐、白天桌前工作與夜間休息。偏好、時段、權重固定於規則版本。候選試算、因保護而延後、驗證失敗都不寫亂數。同輪改試其他候選沿用這次抽樣，成功時把選中的結果及 RNG 狀態寫回一次，重送沿用原結果（推論）。[閒置共識 §3.1–3.4](inputs/idle-trigger-consensus.md#L9)、[advance.ts · 用途效果與需求](../../packages/engine/src/advance.ts#L238)、[規格 §5.1、§5.3](../character-observation-game-spec.md)

防止原地反覆做事時，先看「上回有沒有真的改善」。若同一目標上次沒有到達、需求也沒有改善，同分時先試其他可行目標。散步同分時先去上次目的地以外的公共位置。若小晴吃完點心後仍餓，再拿一份有實際收益，仍算一次有進展的行動。M8 依每人已提交的活動、目標及前後需求，區分這兩種重複（推論）。[05〈反覆做同件事、說同句話〉](05-verification-and-risks.md)、[閒置共識 §3](inputs/idle-trigger-consensus.md#L44)

**娛樂要看得出來，也會玩膩。** 至少保留兩種姿勢與目標都能辨識的娛樂。先選用桌前作業與看電視。靠窗看雨可做第三種。按 `角色 × 娛樂種類` 保存整數定點耐受值與「目前排除」旗標，種類對應與增減係數跟隨 `ruleset_version`。只在娛樂用途完成時依當下 `實得娛樂量 = max(0, 套用效果前的 fun − 套用效果後的 fun)` 增加，移動、取消與中斷不增加。按遊戲 tick 做定點數衰減（拆步不額外捨入），同一 tick 先衰減再按提交序套用完成效果。耐受 **>0.50 排除、<0.30 恢復**，等於門檻或在中間都保留原旗標。因此存檔裡的 0.40 有兩種不同歷史，不能憑數值猜可不可選。重建時用完成事件所指的已開始用途、實際降幅、事件 tick 與順序。閒置期間也要衰減到快照的 tick。執行時可快取兩欄，驗收時從事件獨立重算比對（推論）。[閒置共識 §3.4、§4(b)](inputs/idle-trigger-consensus.md#L9)、[advance.ts · completeAction](../../packages/engine/src/advance.ts#L238)、[地圖規格〈物件表〉](../ux/map/map-spec.md#L122)

**動作要有可讀的起點。** 例如記「小晴走向廚房的冰箱拿點心」或「文文坐到客廳的落地窗旁看雨」，並留下角色、動作、目標與可用的用途 ID。兩人實際在同區擦身，才在該筆例行活動文字附上「經過餐桌時向阿哲點了點頭」。點頭與無點頭版本只差這句描述，不發 `utterance`，不增 `turn_count`，不開等待、不產生 `addressed`、不多抽一次亂數，也不更動在途提案讀取的版本。玩家能看出兩人注意到彼此，真正的台詞仍各有說話人。[閒置共識 §3.6–3.7](inputs/idle-trigger-consensus.md#L9)、[advance.ts · 現行 action_started 通用文案](../../packages/engine/src/advance.ts#L479)、[state.ts · 對話版本與句數](../../packages/engine/src/state.ts#L140)

目前規則活動的開始事件已有 `target_id` 和 `affordance_id`，模型互動的開始事件則也帶 `animation_key`。M6 可沿用這個既有欄位，讓共用選擇器提交有用途的工作時，連同該用途的動畫一起寫入。畫稿在畫桌前呈現畫筆，電視用 `watch_screen`。前端播放、跳轉或重開，皆從同一筆已播事件找到相同姿勢（推論）。[advance.ts · 例行活動事件](../../packages/engine/src/advance.ts#L479)、[apply.ts · 模型行動事件](../../packages/engine/src/apply.ts#L357)、[事件契約 · animation_key](../contracts/cog-contracts.v1.schema.json#L664)、[地圖規格〈動作〉](../ux/map/map-spec.md#L159)

## apt4.0 裡的一天

行為層讀 `WorldConfig` 的區域、用途、容量、需求效果與 `blocked_tiles`，用四向可達路徑選目標。地圖工作樹負責內容與前端。M6 的選擇器不讀 `scene-art` 的椅位、門片、燈光或攝影機。地圖候選為 20×12、八區、14 件互動物件，開發分支自 `703ed01` 起 `sample.ts` 已是 apt4.0。下表是用候選資料走出的設計例（推論）。[sample.ts · 內建地圖](../../packages/engine/src/sample.ts#L6)、[地圖工單〈範圍〉](../p2/map-brief.md#L11)、[地圖共識 §4](../ux/map/consensus.md#L93)、[地圖規格〈門〉與〈物件表〉](../ux/map/map-spec.md#L88)、[pathfinding.ts · 尋路](../../packages/engine/src/pathfinding.ts#L21)

| 區域及物件數 | 規則如何使用 |
|---|---|
| 小晴房、阿哲房、文文房（各 2 件，共 6 件） | 每房一張床、一張工作桌。睡一次 120 tick、容量 1、整段不可中斷。三人的桌前用途分別是畫稿、寫程式、讀論文。挑自己的桌子作為習慣，急著吃飯時仍會離開房間。[地圖規格〈物件表〉三房](../ux/map/map-spec.md#L122) |
| 浴室（1）與走廊（0） | 洗手台梳洗一次容一人。兩格寬的走廊連三房、浴室和三個公共區。走廊可路過、碰面及點頭。散步挑可停留的空格，避開門洞。[地圖規格〈門〉與〈區域表〉](../ux/map/map-spec.md#L88)、[洗手台用途](../ux/map/map-spec.md#L122) |
| 玄關（1） | 穿鞋椅容兩人，接走廊與廚房。入口 `d_front` 屬玄關，室外沒有可散步的區域。既有包裹牌指定這裡，只有實際收到通知的人才有回應契機。[地圖規格〈門〉](../ux/map/map-spec.md#L88)、[穿鞋椅用途](../ux/map/map-spec.md#L122)、[候選世界資料 · 事件牌](../ux/map/world_config.proposed.json#L112) |
| 廚房（3） | 冰箱拿點心、爐子煮食都限一人，餐桌可坐四人。容量、走得到的相鄰格與飢餓程度一起決定改吃點心、煮飯或同桌吃飯。此版用途沒有產物，活動紀錄可以寫「煮東西」，不新增食材或菜餚。[地圖規格〈欄位與共同規則、物件表〉](../ux/map/map-spec.md#L122) |
| 客廳（3） | 沙發休息、電視解悶、落地雨窗兼顧無聊與想找人相處。可從廚房側門 `d_kl` 進客廳，或走廊繞行。玄關與廚房也有 `d_gk` 相連。看過太久的電視暫時退出娛樂候選，下一次可去畫桌或窗邊。[地圖規格〈門〉及物件表](../ux/map/map-spec.md#L88)、[電視與雨窗用途](../ux/map/map-spec.md#L122) |

跨區先 `move_to`，目的地選在物件所在區、距錨點一格且可站立的格子。即使物件還有名額，若可用格都被人堵住，就換下一個目標。抵達後再驗路與佔用才 `interact_with`（推論）。同時搶最後一個位置，只允許第一個成功提交者取得預留。後來的人換目標，釋放時只釋放自己持有的物件。白天、傍晚、夜間、深夜與晴雨由前端把同一事件前綴畫出來。回放到煮飯完成前，廚房也不該先多出那頓飯的碗盤。以觀看者能否從姿勢與地點認出活動已換種，驗收娛樂是否有足夠差異。20×12 依 M7 無姓名辨識放行，720 px 舞台與 1440 px 頁面各跑 1×、4×，任一輪的「誰／哪間房／在做什麼」各項或三項全對率低於 90% 就退回 16×10。行為樹仍從實際載入的地圖找用途與路。[advance.ts · 跨區與佔位](../../packages/engine/src/advance.ts#L403)、[validation.ts · 容量與路徑](../../packages/engine/src/validation.ts#L225)、[地圖規格〈燈光狀態〉](../ux/map/map-spec.md#L198)、[烹飪碗盤的完成事件](../ux/map/map-spec.md#L266)、[地圖驗收 12–19](../ux/map/map-spec.md#L516)

**第一場戲的起因（推論）。** 正常新局要能在零閒置呼叫下遇到真事。例如角色在玄關時，規則導演依既有包裹牌提交管理員通知，寫入 `source: director` 及在場感知者。這筆 `environment_event` 重要度為 6，可產生 `perceived_event`。如果當事人選擇向同房室友說話，室友下一 tick 才收到 `addressed`。無人在場就沒有這通角色請求。事件牌已見於資料，實際開局能否走完這條因果鏈**未查證**。M6／M7 應從正常開局查到第一張租約的起因，另用固定情境覆蓋五種原因。若 30 分鐘看來太安靜，調整導演事件牌與故事線節奏，閒置呼叫維持零。[候選世界資料 · env_package_arrives](../ux/map/world_config.proposed.json#L112)、[mutations.ts · 感知與重要度](../../packages/engine/src/mutations.ts#L84)、[閒置共識 §5.2](inputs/idle-trigger-consensus.md#L9)、[05〈30 分鐘試玩〉](05-verification-and-risks.md)

## 模型失敗時怎麼演，玩家怎麼辨認

| 狀況 | 如何結案及呈現 |
|---|---|
| 日常順利或模型提案通過 | 健康日常的開始事件是 `source: rule`，合法模型提案提交後是 `source: model`。活動文字照常演，在角色卡／事件詳情可查「日常規則」或「角色決策」及起因。模擬供應商也可產生 `model`。要認列真模型須對回實際 Claude 請求。[advance.ts · action_started](../../packages/engine/src/advance.ts#L479)、[apply.ts · 提交行動](../../packages/engine/src/apply.ts#L320)、[05〈規則／模型各做多少〉](05-verification-and-risks.md) |
| 單一決策逾時、拒答或合法修復用盡 | 普通 8 秒、關鍵 20 秒，首次逾時即放棄。可恢復的網路錯誤按既定次數退避，仍失敗才備援。同一決策交共用選擇器一次，成功動作標 `source: fallback`，在詳情寫「規則備援」與原因。若角色正睡著、還有另一筆戲劇決策或正在等人回話，維持原狀，可用既有 `decision_fallback` 記這次失敗結案，保留原 `decision_id` 與起因（推論）。現版 `applyFallback` 會在提交後改寫事件來源並重算事件鏈。新共用路徑應在建立事件時就寫對來源。現版角色記號只在下一筆 `model` 清掉，應以顯示中的 `action_started` 說明「這個動作」，上次失敗另附於該筆紀錄（推論）。[P2 工單〈已定的決定、錯誤處理〉](../p2/brief.md#L16)、[fallback.ts · applyFallback](../../packages/engine/src/fallback.ts#L31)、[app.tsx · lastFallbackByActor](../../apps/web/src/app.tsx#L595)、[契約 · EventType](../contracts/cog-contracts.v1.schema.json#L660)、[UX §3.3、§3.6](../ux/ux-spec.md#L122) |
| 連續失敗 | 熔斷看最近 **20 個已結案、實際交給模型的角色決策**。其中以備援結案的比例 >30% 才暫停，6/20 不觸發，7/20 觸發。一個決策包含多次修復或多筆衍生事件仍只計一次，`rule` 不進分子或分母。認證／供應商額度錯誤依既有流程立即停。單次備援與全局停止要顯示各自的原因。[閒置共識 §3.8](inputs/idle-trigger-consensus.md#L9)、[scheduler.ts · noteDecisionResult](../../apps/web/src/scheduler.ts#L752)、[P2 工單〈錯誤分類與停機〉](../p2/brief.md#L16) |
| 本局預算用完 | 停止所有新請求、**凍結世界時鐘**，說明先耗盡的是次數或美元，兩者同時用完就一併列出。已發出的請求可在凍結當下的 tick 收尾，已提交場景、存檔、回放仍可用。沒有發出的戲劇決策不會因硬停自動變成備援連演。回放的供應商呼叫一律為 0。[閒置共識 §2、§4](inputs/idle-trigger-consensus.md#L9)、[規格 §10.3](../character-observation-game-spec.md#L645)、[UX §3.5–3.6](../ux/ux-spec.md#L122) |

## 每個遊戲小時與現實半小時的模型預算

**試算假設（推論，觸發頻率未查證）。** 共識以「每名角色每 120 遊戲分鐘平均 1 次戲劇決策，已含回話」試算。取內建三人，有限修復、允許的重送合計多 10% 實際供應商請求。這個比例不代表逾時重試，也不能用舊的作廢率替代。純閒置、急需、點頭、散步、玩家切換鏡頭皆為 0 次。1× 是 1 現實秒推進 1 遊戲分鐘，4× 是其四倍。下表先假定全程前景、沒有等待。實際試玩改用 `H = (結束 tick − 起始 tick) / 60` 重算。[閒置共識 §2 試算](inputs/idle-trigger-consensus.md#L9)、[規格 §5.1、§10.1](../character-observation-game-spec.md)、[docs/p0/results.md〈結果〉](../p0/results.md#L5)

令 `N` 是角色數，`s` 是倍速，`T` 是現實分鐘，則固定速度的名義遊戲小時 `H = T × s`，中途換速就加總各段 `T × s`。原型角色決策 `D = N × (60 / 120) × H`。實際送件期望 `C = D × (1 + 0.10)`。P0 同一個布丁情境、每種模式各 5 筆，一般組完整回應中位數 2.15 秒、每次牌價估 US$0.00041，自動思考組 4.23 秒、估 US$0.00066。若啟用思考的請求占比為 `q`，則 `決策美元 ≈ C × [(1 − q) × 0.00041 + q × 0.00066]`。下表美元用 `q = 0` 作參照。實際組合、快取率與用量**未查證**。[P0〈結果、樣本限制〉](../p0/results.md#L5)、[provider-anthropic/src/usage.ts · 分項計價](../../packages/provider-anthropic/src/usage.ts#L3)

沿用共用世界與輸出規則在前、個人設定在後的提示順序，Haiku 最短可快取前綴為 512 token。試玩按每筆回報分列一般輸入、快取寫入、快取讀取及輸出，再用該局單價加總。P5 的 Batch API 盲評由開發工具另計，與玩家這一局的費用分開。[轉接器工單 §1](../dev/briefs/provider-anthropic.md#L14)、[盲評工具工單](../dev/briefs/provider-anthropic.md#L52)

| 內建三人，原型不送摘要 | 遊戲小時 H | 戲劇決策 D | 預期付費請求 C（含額外送件） | 全用一般模式的決策美元 |
|---|---:|---:|---:|---:|
| 任一速度，推進 1 遊戲小時 | 1 | 1.5 | 1.65 | US$0.00068 |
| 1×，看 30 現實分鐘 | 30 | 45 | 49.5（約 50） | US$0.0203 |
| 4×，看 30 現實分鐘 | 120 | 180 | 198 | US$0.0812 |
| QA 混速試玩，1× 20 分鐘、4× 10 分鐘 | 60 | 90 | 99 | US$0.0406 |

期望值可有小數，帳本只記實際整筆。全程 1×／4× 各約用掉 600 次上限的 8.25%／33%，或 US$0.50 的 4.06%／16.24%。同一假設換成兩人是每遊戲小時 1.1 次、半小時 33／132 次。四人則是 2.2 次、66／264 次（1×／4×）。按 P0 一般組每次約 2,976 輸入＋232 輸出 token，三人全程 1×／4× 各約 158,796／635,184 token。四人數字只供換算成本，apt4.0 首次試玩使用內建三人。若 600 次全用 P0 一般組的估價，合計約 US$0.246。兩個預設上限的費用分界約是 US$0.50 ÷ 600 ≈ US$0.00083／次，實際以先碰線的額度為準。[共識 §2 假設](inputs/idle-trigger-consensus.md#L9)、[P0 用量](../p0/results.md#L5)、[P2 工單〈預算三個欄位〉](../p2/brief.md#L16)、[地圖共識〈八區與第四人〉](../ux/map/consensus.md#L19)

**日後的每日摘要另計。** 若產品階段 5 啟用「每人每遊戲日一次」，長期攤提 `S = N × H / 24`，原型 `S = 0`。三人每遊戲小時另加 0.125 次。全程 1×／4× 的兩場另加 3.75／15 次，含摘要合計 **53.25／213 次**。換算每遊戲日，原型為 39.6 次角色請求，日後加 3 份摘要才是 42.6 次，與共識表的約 43 次相符。單局實際摘要須數跨日且符合條件的整筆。用 §10.1 的摘要樣本假設 4,000 輸入、400 輸出，依專案表的一般輸入／輸出價估 US$0.00060／次，兩場合計約 US$0.0225／0.0902（`q = 0`，未計快取）。摘要的單價與頻率均未實測，另列帳，不佔用角色戲劇觸發名額。[規格 §10.1 摘要參數](../character-observation-game-spec.md#L607)、[usage.ts · 專案估價表](../../packages/provider-anthropic/src/usage.ts#L3)、[P2 工單〈不做〉](../p2/brief.md#L16)、[閒置共識 §2、§4](inputs/idle-trigger-consensus.md#L9)

**守門用實際發送的請求。** 預設 12 次／現實分鐘，玩家可調 6–12，平滑補充、連發容量 2、同時最多 2 個，兩次至少隔 0.5 秒。不同倍速共用同一個桶。三人屋試算均速是 1.65／6.6 次每現實分鐘。4× 遇到連續回話仍可能等待，尤其玩家調成 6 時。4× 的 5 tick 寬限只有 1.25 秒，低於 P0 一般組中位數。M8 應並列實際前景分鐘、推進 tick、屏障等待、五個原因與每筆供應商送件。後端重送同一提案不算第二次 Claude 呼叫。[閒置共識 §2](inputs/idle-trigger-consensus.md#L9)、[provider.ts · 速率設定](../../packages/provider-anthropic/src/provider.ts#L37)、[scheduler.ts · 速率與許可](../../apps/web/src/scheduler.ts#L610)、[server.ts · advance 屏障](../../apps/server/src/server.ts#L551)、[05〈如何判讀這一場〉](05-verification-and-risks.md)

- **80% 只警示。** 預設 480 次或 US$0.40 先到就同時顯示「還可用幾次／還可用多少美元」。照原優先序接戲，包括 `perceived_event`、容許的修復及日後啟用的摘要。不另降速。現版的 2,000,000 token 上限獨立計量且可調，另欄顯示用量。如果它先到上限，具名提示 token 用完並硬停。[閒置共識 §2](inputs/idle-trigger-consensus.md#L9)、[budget-guard.ts · 預設與門檻](../../apps/web/src/budget-guard.ts#L37)、[UX §3.6](../ux/ux-spec.md#L122)
- **100%、在途預扣與伺服器現實時間上限。** 600 次或 US$0.50 先到就執行上節硬停；此外，伺服器的 `PUT /v1/runs/:runId/budget/requests/:requestId` permit 端點在 `reserveBudget` 的同一交易內，限制同一局任一滾動 30 現實分鐘最多核發 **400 張** permit，並原子預扣 **1 次及該請求的最大可能金額**。初次請求、截斷 retry、用量未知或之後失敗的已核發 permit 都各算一次；同一 request ID 的冪等重送不重複計數。第 401 筆回 `RATE_LIMITED`／429 與 `retry_after_ms`，不消耗 600 次或美元預算；提示時間以視窗內第 400 新的 permit 為準，確保到時重試便低於上限。上界涵蓋輸入、可能的快取寫入及本次最大輸出，截斷後加大上限再送也須重新獲准。已結算的金額加上所有未結的預扣合計不得超額。餘額只被在途請求佔滿時先等結算，若剩餘金額仍無法容納下一筆上界，說明可用餘額不足並維持停止。逾時但已發出仍計一次，未知費用保留待核，不當成零。重送結算不重複扣。瀏覽器排程器目前尚未在每一次供應商送件（含截斷 retry）前呼叫這個伺服器 permit；這項串接由下一張工單 **M6-W** 完成。因此本輪只保證 permit 端點與 ledger 的伺服器上限，**尚不宣稱端到端 400／30 分鐘硬上限**。[閒置共識 §2、§4](inputs/idle-trigger-consensus.md#L9)、[database.ts · reserveBudget](../../apps/server/src/database.ts)、[UX 共識 §5](../ux/decisions/consensus.md#L45)、[02〈§10 玩家預算〉](02-spec-revision.md#L187)

## M6 要補的資料與 M7、M8 的證據

**分段等價先修版本。** `advance` 現在每次呼叫只做一次 `beginBatch`，後者將 `state_version` 加一。`emit` 把該值寫進每筆事件的雜湊，`stateHash` 也涵蓋它。即使兩次結果看起來相同，批次切法仍足以改變雜湊（推論）。~~讓版本跟著實際遊戲 tick 與已接受的獨立提交遞增，網路批次只負責運送。~~（2026-12-05 裁決 (C)：不改契約；事件只略過頂層 `state_version`，`state_hash` 改比 `world_hash`，詳見 [04 M6 出口 (a)](04-roadmap-milestones.md) 與 [state-version-note](../p2/state-version-note.md)。）在同一個應對事件的 tick 交還排程器，讓一次大步和數次小步都能按相同順序處理決策。保留目前的狀態及事件雜湊檢查。[advance.ts · advance](../../packages/engine/src/advance.ts#L551)、[mutations.ts · beginBatch／emit](../../packages/engine/src/mutations.ts#L30)、[state.ts · stateHash](../../packages/engine/src/state.ts#L17)、[server.ts · advance 屏障](../../apps/server/src/server.ts#L551)

**存讀與回放。** `action_completed` 能追回開始事件，娛樂完成另帶實際降幅。新存檔寫入 `rs_m6.3`；私有 runtime 保存娛樂耐受、候答、鏈頭、完成來源歸屬、`plan_complete` 鏈與全戶 bucket 快取，但 `stateFromSnapshot` 在同局讀檔及可攜匯入都不信任鏈或 bucket 的 cached value。它按事件 `seq` 重建鏈頭、計數與來源歸屬，並從滿桶開始，依完成事件逐筆扣 token（候答是在等待開啟時扣）、逐 tick 以整數定點補充到快照 `sim_tick`；因此不中斷執行、讀檔及匯入後的 bucket、待決與後續事件必須相同。`action_started.cause_event_ids` 用來找決策起因，只計 `source = model` 的已提交行動；感知 reset 與即時 dispatcher 共用資格規則，故事線按參與者與外因 ID 去重。未消費的戲劇原因、等回話截止 tick 與來源、執行中的工作與預留亦保存或重建。同角色同原因在尚未核發、又因不可中斷工作而排隊時，還原佇列和即時 enqueue 一樣只保留先到來源；若先到來源已核發，稍後到達的來源則必須分開保留，先消費租約來源後不能丟掉後者。延續工作以完成 tick 為 `not_before_tick`。`rs_m6.2` 與相容讀取的 `rs_core.1` 仍依舊規則續玩：每角最多 2 次、候答逾時封鏈、沒有 bucket；不能在讀檔時升級成 `rs_m6.3`。400／30 現實分鐘的 permit ledger 屬於伺服器、讀檔不倒帶；瀏覽器逐次送件前取得 permit 要等 M6-W，現階段不是端到端硬上限。歷史事件依原版本只讀回放，全程零模型呼叫。公開交換契約與 `state_version` 不變。[advance.ts · 完成事件](../../packages/engine/src/advance.ts)、[plan-chain.ts · 重建](../../packages/engine/src/plan-chain.ts)、[types.ts · EngineRuntime](../../packages/engine/src/types.ts)、[server.ts · stateFromSnapshot](../../apps/server/src/server.ts)、[docs/contracts · EventType／PayloadActionStarted](../contracts/cog-contracts.v1.schema.json#L660)

四項都是**待驗收條件**。引擎與伺服器在 M6 交固定情境、紀錄與測例，M7 在整合版重驗 (a)–(c)、離線排演 (d)。M8 由 QA 與觀眾判讀 (d)，如願另依自己的真模型局簽收。離線用模擬供應商或固定錄製回應，並固定決策 ID、內容、提交 tick 與先後。光靠相同種子無法固定線上模型回話或網路延遲（推論）。[閒置共識 §4(a)–(d)](inputs/idle-trigger-consensus.md#L9)、[04〈M7、M8〉](04-roadmap-milestones.md#L79)、[05〈首次可玩原型的 30 分鐘試玩〉](05-verification-and-risks.md)

| 驗收 | 要能重現的結果 |
|---|---|
| (a) 同一段生活，不怕拆步或讀檔 | 從同一局身分、同一快照，比較 `advance(240)`、240 次單步、不規則分段、途中存檔再於原局讀回。逐一比對事件及順序（略過頂層 `state_version`）、`world_hash`（2026-12-05 裁決 (C)：不改契約；事件只略過頂層 `state_version`，`state_hash` 改比 `world_hash`，詳見 [04 M6 出口 (a)](04-roadmap-milestones.md) 與 [state-version-note](../p2/state-version-note.md)。）、`rng_state`、各娛樂耐受值與排除旗標、待決原因／來源、預留物件及持有人。換鏡頭、以 0.5×／1×／4× 推到同一 tick 也相同。純日常跨過兩處舊計時邊界，租約與供應商請求均為 0。[閒置共識 §4(a)](inputs/idle-trigger-consensus.md#L9)、[規格 §6.1 原局讀檔](../character-observation-game-spec.md#L405) |
| (b) 同為 0.40，排除狀態可不同 | 同一娛樂先超過 0.50，再衰減到 0.40 存檔，讀回仍排除。恰好 0.30 也仍排除，低於 0.30 才恢復。對照組從未跨過 0.50，在 0.40 仍可選。另核中斷、需求觸底與跨日衰減的實際完成量。[閒置共識 §3.4、§4(b)](inputs/idle-trigger-consensus.md#L9) |
| (c) 點頭不擠掉插話 | 固定相同在途 `talk_to` 及同一例行活動，分別記有／無點頭。`utterance` 數、對話輪次、`addressed` 佇列及 `STALE_CONTEXT` 結果逐項相同。再分別插入 2、3、4 句真台詞，驗兩句、三句可提交，第四句才過期。核對重用租約與提交採同一邊界。[閒置共識 §4(c)](inputs/idle-trigger-consensus.md#L9)、[interjection.test.ts · 句數與租約](../../packages/engine/test/interjection.test.ts#L55) |
| (d) 看得懂誰有習慣、誰打斷誰 | 使用相同種子、角色與地圖，預先設定 1×、4×，各連看 30 個**前景現實分鐘**，期間不操作。1× 下全屋可描述的「選擇或後果」間隔中位數目標 20–40 現實秒，至少九成間隔 ≤60 秒。觀眾能各說出每人一個習慣和一次例外，4× 能指出誰打斷誰。以可辨的活動改選或戲劇後果計時，不能把每一步路、每次點頭或每通付費請求都算一段戲。這組速度固定的觀看樣本，與 QA 混合速度、含操作的功能試玩分別報告。地圖四輪辨識率也另算。[閒置共識 §4(d)、§5.2](inputs/idle-trigger-consensus.md#L9)、[05〈怎麼跑、留下什麼〉](05-verification-and-risks.md)、[地圖驗收 18](../ux/map/map-spec.md#L516) |

另驗三條完整路徑。從正常內建局提交第一個有起因的角色回應，模擬整局保留 §12 #1 的 4×、10 現實分鐘、至少推進 1,500 遊戲分鐘、100 個已提交事件與 10 次有戲劇起因的 mock 請求，須看見移動與台詞。對供應商注入逾時，確認排程器不重試、同一決策只結案一次，並釋放該請求的預留。另從同一戲劇原因注入候答逾時，確認等待開啟時先保留 token、逾時決策提交時占一個名額、沒有封住仍有額度的鏈，且佔位能釋放。#9 另外測兩個在途請求同搶最後額度、80% 還能派戲、100% 換速度或重整都不能推進、存檔回放可用。M8 分開報 `action_started` 的三種來源、各戲劇原因、實際請求與金額、重複活動、作廢及等待。M1 舊局可對照。M6 的新路由會改變請求量，應用 M7 候選版重新完成 M8 的 30 分鐘。[P1 工單〈目標〉](../p1/brief.md#L5)、[tests/acceptance · #1](../../tests/acceptance/src/acceptance-1.spec.ts#L13)、[P2 工單〈驗收 9〉](../p2/brief.md#L16)、[04〈M8〉](04-roadmap-milestones.md#L95)、[05〈如何判讀這一場〉](05-verification-and-risks.md)

## 與其他角色的介面

| 角色 | 本文採用的前提 | 行為系統交回的內容 |
|---|---|---|
| 01 產品計畫 | 階段 3 交如願簽收可玩原型，階段 4 才開始 OC Studio 格式草案。[01〈產品階段與完成條件〉](01-project-plan.md#L17) | 提供兩段正常開局的驗收情境。一段是爐位被占，小晴改拿點心。另一段從玄關通知一路追回室友的回應。兩段都要能指出當事人、活動、目標與結果。[01〈首版範圍與取捨〉](01-project-plan.md#L39) |
| 02 技術規格 | 由 02 定義哪些觸發能開租約、無可用租約的回覆、決策記錄、快照版本及逐筆預扣結算。契約與驗證器先定。[02〈觸發、資料保存、HTTP API 與預算〉](02-spec-revision.md)、[packages/contracts/src/validators.ts](../../packages/contracts/src/validators.ts#L25)、[開發流程 §2](../dev/workflow.md#L22) | 交付五種原因的資格與排序、共用選擇器、娛樂完成的實際效果與排除旗標，以及分段、讀檔與預算的反例。核對原規格 §5.2 第 171 行仍有舊計時，正式規格要註明由本輪裁決取代。[v0.1 §5.2](../character-observation-game-spec.md#L171)、[閒置共識 §4](inputs/idle-trigger-consensus.md#L54) |
| 04 路線圖與里程碑 | M2 交還引擎後 M6 可與 M3–M5 平行，M6 的前端變更等 M5 交還套件。M7 合驗，M8 交如願。[04〈關鍵路徑與工作樹〉](04-roadmap-milestones.md#L17) | M6 的出口是日常零租約、戲劇有起因、單次失敗能結案、所有送件守預扣，以及 (a)–(c) 的對照。M8 回傳全屋與各角色的實際戲劇頻率，取代每人每 120 遊戲分鐘一次的假設。[04〈M6〉](04-roadmap-milestones.md#L46)、[04〈M8〉](04-roadmap-milestones.md#L95) |
| 05 驗收與風險 | 由 05 定採樣、分母、地圖盲測與真人試玩記錄，QA 區分目前測例、實裝證據及觀眾判讀。[05〈規格 §12 與首次可玩原型試玩〉](05-verification-and-risks.md) | 提供 (a)–(d) 正反例、三與四句邊界、`rule / model / fallback` 的行動計數，以及每筆送件的原因、用量與結案紀錄。以同一候選對照冷場片段、角色習慣與插話，M1 舊局另作基線。[插話測例](../../packages/engine/test/interjection.test.ts#L63)、[閒置共識 §4(d)、§5.2](inputs/idle-trigger-consensus.md#L65) |

## 需要主持人裁決

1. **長動作跨過 30 遊戲分鐘，地圖驗收如何認定進展？** 檢查 19 查每名 active 角色有無動作開始或完成，桌前工作一次 45 tick，睡眠用途長達 120 tick。選項一依原時間窗判定失敗。選項二保留原始計數，另查窗開始時已在做的工作是否依期完成或因真實事件中斷，並釋放佔位。**建議選二**，讓 QA 分得清楚「仍在畫稿」和「真的卡在門口」。裁決前仍報原門檻結果，同角色同門連續三次失敗照常擋 M5。[地圖規格〈物件表〉](../ux/map/map-spec.md#L128)、[地圖檢查 19](../ux/map/map-spec.md#L523)、[04〈需要主持人裁決〉](04-roadmap-milestones.md#L141)
2. **已送出、沒有用量回報的請求，玩家應看到哪個金額？** 可列「待結算」及被占用的最高額，也可先把該最高額列為保守估價、日後再更正。兩者都要把這次呼叫與金額占額保留到可核對為止。**建議前者**，讓已知花費、未結占額、可用餘額各自可查。若未知用量始終無法歸屬，就保留「未查證」。[閒置共識 §2](inputs/idle-trigger-consensus.md#L26)、[P2 工單〈逾時〉](../p2/brief.md#L19)、[04〈需要主持人裁決〉](04-roadmap-milestones.md#L142)
