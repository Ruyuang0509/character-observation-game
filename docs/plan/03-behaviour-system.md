# 角色行為系統

**建議先試「日常由規則決定，有戲才問模型」（方案 A，待裁決）。** 小晴可以自己從畫桌走到廚房，看到爐子有人用就改拿點心。值得把決定交給她的模型，是阿哲當面問起一件她知道、卻未必願意說的事。每次呼叫只問一人，不同角色可以同時想答話。角色也可以轉身或回房，後果由引擎裁決。以下標「推論」的節奏、分數與預算情境是試玩提案。步驟 3 的真模型版本已交付，屋主的 30 分鐘試玩仍在進行，這份方案供下一輪比較。OC Studio 欄位對照留在步驟 4。[docs/plan/_prompts/factsheet.md，步驟與待決案][fact] [docs/character-observation-game-spec.md，§4.2、§5.2、§5.13][spec]

## 從研究取用的機制

RimWorld 先依固定順序處理不能耽擱的狀況，再讓日常需求和作息競爭。排名第一的工作若找不到可用目標，角色會試下一個。工作開始後，有專責流程負責預留、抵達、執行與清理。常做的娛樂會變得較少被選中。敘事者另有時鐘，到了事件機會點，仍須有符合條件的事件才會發生。研究 §9 對觀察屋的套用屬於設計推論。[cog-research/rimworld/reverse-engineering.md，§1–3、§7–9][research]

**推論。** 公寓沿用這個分工。需求分數回答「我現在想做什麼」，固定順序的選擇樹回答「現在輪得到嗎」，行動執行器回答「到得了、做得完嗎」。規則導演提交環境事件（`source=director`）、檢查故事條件與期限。要對誰開口、是否願意透露知道的事，留給角色自己決定。模型只收到其中一位當事人知道的事，交回一個合法行動的提案。這五層共用一條已提交事件序列。[docs/character-observation-game-spec.md，§5.1、§5.4、§5.6、§5.9][spec]

## 現在的引擎做到哪裡

| 入口 | 目前可從程式查到的行為 |
|---|---|
| 時鐘與日常 | `advance` 每個 tick 先 `updateNeeds`、推進和結算進行中的行動，再派工給可活動的空閒角色。急需直接走規則。距上次模型決定未滿 30 tick 也走規則，滿 30 或從未問過則排 `idle`。`computePendingDecisions` 另有同一個 30 tick 分支，後端 `/advance` 實際呼叫的是 `advance`。只改其中一處會留下兩套說法。[packages/engine/src/advance.ts，advance][advance] [packages/engine/src/triggers.ts，computePendingDecisions][triggers] [apps/server/src/server.ts，/advance][serverAdvance] |
| 例行與備援 | `startRoutine` 只看缺口最大的一項，篩用途、容量和必要持物，最高分並列時可用種子抽。它只替第一名找路，跨房先移動，到不了就等 5 分鐘。`fallbackOutputFor` 的候選更少，只找同房能緩解最高急需（>85）的用途，否則等 10 分鐘。`applyFallback` 走既有裁決，互動失敗再試等待，改記 `fallback` 並保留上次模型決定的 tick。[packages/engine/src/advance.ts，startRoutine][routine] [packages/engine/src/fallback.ts，fallbackOutputFor、applyFallback][fallback] |
| 行動與私有資訊 | 已有 `move_to / talk_to / interact_with / use_item / wait`。`legalActionsFor` 僅列當地物件的互動，但可列遠處的移動目的地。`validateProposal` 重查路徑、容量、持物、對象及知識，`apply` 開始行動，`completeAction` 結算。`buildDecisionContext` 只取本人的知識與記憶、看見的事件和當地狀態。帶 `share_fact_id` 的台詞須通過說話者知情檢查。[packages/engine/src/context.ts][context] [packages/engine/src/validation.ts，validateProposal][validation] [packages/engine/src/apply.ts][apply] [packages/engine/src/advance.ts，completeAction][complete] |
| 誰值得開口 | `addPending` 依角色與原因去重，`eventImportance` 把物品移轉、行動中斷和環境事件評為 6，關係與知識事件為 8。程式裡連繞路都可記成 `environment_event`，單看分數會把走路問題算成戲。`createEngineState` 已初始化 `threads` 與 `next_director_tick`，樣本已有事件牌組。逐 tick 的 `advance` 尚未抽牌或跑故事線期限，P2 工單把完整導演留在 P3。[packages/engine/src/mutations.ts，addPending、eventImportance][mutations] [packages/engine/src/advance.ts，progressPath、advance][pathprogress] [packages/engine/src/state.ts，createEngineState][init] [packages/engine/src/sample.ts，event_deck][sample] [docs/p2/brief.md，範圍][p2] |
| 付費入口 | `SimulationScheduler` 依角色排隊，`/decisions` 會重用有效租約。但未找到已到可派時間的 `pending` 時，端點仍可發租約，而 `buildDecisionContext` 會把缺少的觸發原因補成 `idle`。因此即使前端停止排閒置，直接取情境或舊佇列仍可能繞過新規則。[apps/web/src/scheduler.ts，enqueuePending、resolveDecision][schedQ] [apps/server/src/server.ts，/decisions][serverDec] [packages/engine/src/context.ts，buildDecisionContext][context] |

## 需求、選擇順序與行動執行（推論）

`Needs` 是 0–100 的整數**缺口**。沿用既有四項與漂移速度，先不另外要求角色卡填作息表。[docs/contracts/cog-contracts.v1.schema.json，Needs][schema] [packages/engine/src/advance.ts，updateNeeds][drift]

| 缺口 | 現行每遊戲分鐘的更新邊界 | 本案可選的日常 |
|---|---|---|
| `hunger` 飢餓 | 每 10 tick +1 | 冰箱點心、煮飯、到餐桌吃東西，或吃身上可食用的物品 |
| `energy` 疲倦 | 清醒每 20 tick +1，狀態為 `asleep` 時每 5 tick −1 | 自己的床、沙發、短暫梳洗。床的用途效果在完成時另結算 |
| `social` 想有人作伴 | 每 20 tick +1 | 共用餐桌、玄關椅、雨窗。社交效果在用途或交談完成時結算 |
| `fun` 無聊 | 每 30 tick +1 | 自己的書桌、電視、看雨或煮飯 |

先查資格，再算分。日常候選的需求分數取 `floor(Σ 缺口 × 實際可減少的缺口 / 100)`，用途會增加的缺口以同一尺度扣回。另加個人偏好 0 或 6 分、適合時段或天氣 0 或 4 分，再減 `ceil(步數 / 4)` 和近期重複扣分。時段取 `sim_tick % 1440`，試算先給晚餐 18:00–20:00 的廚房用餐、深夜 23:00–06:00 的個人休息加分，雨天則給喜歡雨的角色靠窗加分。同一候選的時段與天氣加分合計最多 4 分。例如文文想找人、又有點餓，餐桌同時改善兩項，已經滿座就改選下一件。`>85` 先獨立處理，不能靠偏好分壓過急需。在各版本的公寓內容裡列出個人的床、桌和興趣，未知角色用中性權重。想找人時，從同區醒著的人當中，依本人對對方的熟悉度和近期互動選對象。選擇只讀本人的感受、已知事實、屋內固定配置和當地所見。舊地圖沒有書桌或餐桌就略過該候選，改試內容包實際提供的用途。[packages/engine/src/sample.ts，BUILT_IN_PROFILES][sample] [cog-research/rimworld/reverse-engineering.md，§4、§6][research] [docs/ux/map/map-spec.md，物件表][mapObjects] [packages/engine/src/context.ts，buildDecisionContext][context]

下列固定順序適用方案 A。只有遇到足以打斷手邊工作的事，才嘗試換工作。若沒有合法的接手動作，繼續手上那件。只在行動結束、跨過急需線、有效事件到來或等待到期時重選，角色經過一格不必重選一次。

每個模擬分鐘先更新缺口、推進在途行動、結算效果或中斷並釋放席位，再檢查到期故事線與導演時點。依穩定的角色 ID 順序，讓有新原因的人各走一次下列節點。擬碼中的「可做」包含當下路徑、動作與佔位檢查。

```text
choose(actor, causes, tick)
    1. 若角色離場、睡眠、正在說話、工作不可中斷或已有租約，保留現況及仍有效的點名，回傳 defer
    2. 若 addressed 已到可派時間且符合本場資格，回傳該角色的 spotlight
       若仍在等別人回答、未收到回話且 tick < untilTick，回傳 defer
    3. 對所有 > 85 的缺口由大到小查找，有可做的緩解工作就回傳 job
    4. 從其他已到可派時間的原因找第一個符合聚光條件者，找到就回傳 spotlight
    5. 若原工作或上一步的目的地仍可續做，回傳 continue，到達時重新查容量
    6. 依分數逐一試日常候選，遇到可做且分數為正的第一項就回傳 job
    7. 回傳前往近期少去且可達的公共區的 move_to，無合適目的地則 wait(10)
```

**行動執行器。** 一次派一個契約動作。跨房要用爐子，先 `move_to(obj_stove)`，不遠端佔爐。抵達時用同一房間的可走鄰格、當下容量和必要持物再驗一次，再開 `interact_with`。在局鎖內預留，發出含路徑、用途及佔用的 `action_started`，真正到位並做滿用途時間才套效果。途中被擋先重算，仍無路才記中斷，只釋放自己的預留。選擇器、模型提案及備援共用這段規則。尤其要核對現有 `progressPath` 改道後只按剩餘路程重設 `end_tick` 的分支，避免尚未走到冰箱就算吃完，或繞路後縮短工作時間。[packages/engine/src/validation.ts，validateProposal][validation] [packages/engine/src/advance.ts，progressPath、completeAction][pathprogress] [packages/engine/src/apply.ts，releaseAction、apply][apply]

**防重複。** 每人只取最近 90 個遊戲分鐘內最後 3 次完成的用途，同類每次扣 6 分。書桌工作和看螢幕各自成類，床與沙發共屬休息。普通活動連續兩次選同一用途及目標後，有正分替代就先換一件。急需只剩唯一解時照做。從 `action_completed.cause_event_ids` 找原本的 `action_started`，走去家具、被打斷、等待都不算「已做過」。同一目的地剛因堵路失敗，10 tick 內優先試其他門路或目標，避免兩扇門之間來回。等分時先穩定排列，再用本局 `SeededRng` 抽一次。回放直接取已提交選擇。[packages/engine/src/advance.ts，interruptNoPath、completeAction][pathprogress] [packages/engine/src/rng.ts][rng] [docs/character-observation-game-spec.md，§12.1 重複行為][spec]

## 哪些時刻可以問模型（推論，依賴方案 A）

**導演管間距，角色管選擇。** 先試全屋兩場新戲至少相隔 60 遊戲分鐘，第一場從開局就可依真實起因發生。同一件事從第一個已提交原因起算，每場最多開 4 個新角色決策，平均值另用試玩校準。開場留一個回合給直接被點名的人，其餘可供回話或第三人插話，每筆只屬於一人。已有租約先佔一個名額，重新取同一回合的情境仍算同一個名額。上一場收束且冷卻已過才可開新場，空窗不累積名額，不補發呼叫。若 8 tick 無回話且已無待處理的當事人，或事情已解決，就停止為這場開新回合。已在想的角色仍可提交，由正常過期與合法性檢查裁決。[packages/engine/src/mutations.ts，REPLY_WAIT_TICKS][reply] [docs/character-observation-game-spec.md，§5.7–5.10][spec]

環境機會另用 `next_director_tick` 排定。起步可沿用開局後 120 tick 的首檢，之後每 60 tick 檢查一次。只從冷卻已滿、效果已支援且當下可發生的牌依 `weight` 抽一張，空池就排下次。玄關有包裹，只有當時在玄關收到消息的人取得感知。太久沒戲可以提高下一次合法環境事件的優先度，時鐘本身不構成付費理由。故事線的條件與期限照常結算，角色要有親身感知或已知線索才會收到轉折。apt4.0 的包裹牌冷卻 720 tick，單靠它最快也要 12 遊戲小時才可再抽。若前 60 個遊戲分鐘要看出不同開局，得讓真正發生的物品轉交或爐位爭用也能開場。第一輪只需跑通這樣的一場，完整故事線另接 P3。[packages/engine/src/state.ts，createEngineState][init] [docs/ux/map/world_config.proposed.json，event_deck][mapData] [docs/character-observation-game-spec.md，§5.4、§5.9–5.10、§11][spec]

| 觸發原因 | 可以交給哪一人 | 留給規則的情況 |
|---|---|---|
| `addressed` | 被直接點名、能回應的人優先。同一場內的反問或插話可用剩餘名額。新場須能回接到共同目睹的利害衝突、本人知道的未解事件，或對方剛透露的新事實。 | 日常招呼、同一句反覆招呼、單純進入同一房間。每次點名仍交付當事人判斷，冷卻中可用日常回應收尾。 |
| `interrupted` | 真正打斷其行動，且打斷涉及當事人看得見的爭用、衝突或既有故事線。點名同時造成中斷只排一回。 | 人擋住門、一般 `NO_PATH`、自己換工作，交給執行器重選。 |
| `perceived_event` | `eventImportance ≥ 6`、該人在 `perceived_by`，且事件有實際後果，例如目睹關鍵物品易手或收到有關包裹的通知。只挑直接受影響者，其他人保有見聞。 | 路徑重算、重複通知、沒人感知的關係數值更新。不能用物品主人的秘密說明為什麼掉好感。 |
| `thread_beat` | 本人是參與者、已知這條線，而且有新的可感知線索或到期後可行動的後果。附本人知道的原因，這一類走關鍵思考。 | 光是全知狀態中 `thread_progressed` 或期限數字已到，不能把未知線索送進情境。 |
| `plan_complete` | 先前已提交的打算有可核對的結果，又遇到本人知道的新轉折，例如答應交還的東西已當面轉交，對方剛追問來源。 | 行動做完、走到目的地、等回話逾期都可回到日常。不能靠解讀自由文字生出事實。 |
| `need_urgent / idle` | 全部由角色樹處理，無模型呼叫。 | 包含開局無事可做、冷卻滿 30 分鐘、一般移動與家具使用。 |

觸發名稱沿用現有契約。若同一人同時有多個合格的戲劇原因，採現有順序 `addressed → interrupted → perceived_event → thread_beat → plan_complete`，合併原因、保留一張租約。用最後選出的原因決定思考模式。一般回話走 Haiku 5.5 關思考、低 effort，選到已知故事線的 `thread_beat` 才在同一模型用自動思考、中 effort。現有轉接器已接受 `importance`，預設關鍵原因是 `thread_beat`。共用世界與輸出規則排在人物設定前，快取前綴沿用 Haiku 的 512 token 門檻。P5 盲測再比較模型等級。[docs/contracts/cog-contracts.v1.schema.json，PendingDecision][schema] [packages/engine/src/triggers.ts，PRIORITY][triggers] [packages/provider-anthropic/src/request.ts，determineImportance、buildAnthropicRequest][request] [docs/dev/briefs/provider-anthropic.md，§1、§3][providerBrief] [docs/ux/open-questions.md，第 8 題][uxQ]

```text
route(e, actor)
    將 e 與可見的起因依角色歸併，排除已處理的「人、起因、回合」
    若 tick < not_before_tick 或工作仍受保護，暫存到可行動時重評
    有效點名遇上同一人的在途決策 → 保留原租約，點名留給下一次選擇
    否則，能接在同一場或有資格開新場，才在局鎖下保留名額
    沒有名額或沒有戲劇原因 → 走角色樹
    有名額 → 開一人份的私有情境，瀏覽器取得付費許可後才直連供應商
    收到一個提案 → 依 read_set、當下合法動作及每局提交順序裁決
```

**能從純規則日常開始的一場戲。** 試玩案例讓小晴先佔爐，阿哲已向爐子移動，抵達時她仍在煮。兩人的已提交行動與同房感知足以讓阿哲的規則選一句「妳還要用多久？」（中性語氣、`share_fact_id="none"`），句子連回佔爐與抵達事件。點名先依現有規則打斷可中斷的烹飪，釋放爐位。小晴收到 `addressed` 後可以答話，也可以在爐位仍空著時重新開始煮。剛被中斷的那餐不結算效果。文文若在另一房，就不知道兩人說了什麼。這個開場可用 mock 驗收，不必等全套故事線完成。事後阿哲與文文在走廊擦肩，單憑擦肩不會另開一場。[packages/engine/src/apply.ts，startTalk][talk] [packages/engine/test/rules.test.ts，perception、interruption][ruleTest] [docs/ux/map/map-spec.md，物件表][mapObjects]

### 插話的邊界

保留同一場內多人同時思考、依局鎖取得順序落句。`startTalk` 把被點名者的 `addressed` 排在台詞提交後的下一個 tick。說話者講完等回應最多 8 個遊戲分鐘，直接被回話便解除，其他人在想的內容保留。沿用對話結構版本及個別 `conversationSnapshot.turnCount`，同房旁人不加入 `read_set`。換了對話、角色或相關物件版本真有變動，仍走原本的過期檢查。場內名額只約束**新決策**。歷史浪費比例 27% → 21% → 11% 是任務單的既有紀錄，本方案的比例未查證。[packages/engine/src/state.ts，conversationStructureVersion、isDecisionStale][stale] [packages/engine/src/context.ts，issueDecision][context] [packages/engine/src/apply.ts，startTalk][talk] [packages/engine/test/turn-taking.test.ts][turnTest] [docs/plan/_prompts/factsheet.md，插話裁定][fact]

**剛好多出三句有兩份不同依據。** 任務單寫「3+」，本案目標按字面取 `Δ ≥ 3`。若其他讀取版本均有效，新增 0、1、2 句時仍可插話，第 3、4 句時 `talk_to` 過期。現行 `MAX_LINES_SINCE_SNAPSHOT = 3` 用的是 `>`，規格 §5.8 和具名測試都明定第 3 句通過、第 4 句才退。請主持人確認後同步一處共用判斷與邊界測試。兩種口徑都只對有對話快照的發言提案計句數，無動作類型的租約重用與放棄檢查沿用同一門檻，移動等提案只檢查讀取集合。[docs/plan/_prompts/factsheet.md，第 29 行][factSpeech] [docs/character-observation-game-spec.md，§5.8][spec] [packages/engine/src/state.ts，isDecisionStale][stale] [packages/engine/test/interjection.test.ts，exactly MAX_LINES][interject] [apps/server/src/server.ts，/decisions、/proposals、/abandon][serverDec]

## apt4.0 怎麼讓日常有變化（推論，兩方案共用）

目前 `BUILT_IN_WORLD_CONFIG` 是 apt3.1、16×10、五區四物件。下表用的是 apt4.0 **提案資料**，三名角色、20×12、八區十四件家具。地圖工單分四個里程碑，限內容和前端。以下派工改動要獨立驗收。地圖的第四人與沙發床另排後續。[packages/engine/src/sample.ts，BUILT_IN_WORLD_CONFIG][sample] [docs/p2/map-brief.md，範圍、里程碑][mapBrief] [docs/ux/map/map-spec.md，目標與範圍、物件表][mapObjects]

| 區域 | 物件 | 日常如何用 |
|---|---|---|
| 小晴房 | `obj_bed_xiaoqing`、`obj_desk_xiaoqing` | 小晴可深夜畫稿，疲倦時從畫桌換到自己的床。 |
| 阿哲房 | `obj_bed_azhe`、`obj_desk_azhe` | 白天用電腦桌，餓了下廚。 |
| 文文房 | `obj_bed_wenwen`、`obj_desk_wenwen` | 在桌前讀論文，想找人時到餐桌或雨窗。三張床的用途都是 120 tick、全程不可打斷，途中記下的點名須等可回應時才處理。 |
| 浴室 | `obj_bath_sink` | 梳洗只佔一席。已有人用就改做別件事。 |
| 兩格寬的走廊 | 無互動物件 | 往返各房時會相遇，門洞只供通行，等待與交談選房內或通暢的格子。 |
| 玄關 | `obj_entry_bench` | 穿鞋椅可坐兩人。包裹通知可以讓本來就在這裡的人有事處理。 |
| 廚房 | `obj_fridge`、`obj_stove`、`obj_dining_table` | 冰箱與爐各一席。趕著吃可拿點心，想吃飯也想找人可到四人餐桌。 |
| 客廳 | `obj_sofa`、`obj_tv`、`obj_rain_window` | 沙發、電視各三席，雨窗兩席。下雨時愛雨的人加偏好分，其他人仍可選看電視或休息。 |

容量、用途、需求效果及天氣取權威 `world_config` 與 `WorldState`。A* 使用 `blocked_tiles` 和動態人位，玄關到廚房、廚房到客廳有側門可繞行。九個室內門洞可走且不屬任何區，前門門檻屬玄關。門口暫時沿用上一個 `location_id` 的引擎行為，不能藉此跨牆搭話。互動終點要在物件所在區的可走鄰格。人在門洞被擋時先嘗試讓進鄰接房內的空格，再短等或重選。`stand_tiles`、燈光、桌燈與碗盤是畫面的資料，行為樹不讀它們。回放在同一事件前綴應重見當時的時段、雨窗和爐火。20×12 的放行條件沿用無姓名盲測「誰、在哪、做什麼」每項和全對率皆 ≥90%，含 4×。任一規定輪次未過就依地圖規格回退 16×10，派工按用途重新取候選。[docs/ux/map/world_config.proposed.json][mapData] [docs/ux/map/map-spec.md，門、燈光狀態、生活痕跡、驗收 14／18／19][mapChecks] [docs/ux/map/consensus.md，§3.1–3.6][mapCons] [packages/engine/src/pathfinding.ts，findPath、pathToRange][pathfind] [packages/engine/src/advance.ts，progressPath][pathprogress]

## 模型失敗時，角色接著做什麼（推論，兩方案共用）

日常派工記 `source=rule`。原本合格的模型回合需要代決時，用相同的候選、合法性檢查與執行器，再記 `source=fallback`。兩者分開計數，日常做得愈多不會把失敗率稀釋。迷你選擇樹的順序如下。[docs/contracts/cog-contracts.v1.schema.json，CommittedEvent、AbandonRequest][schema] [packages/engine/src/fallback.ts，applyFallback][fallback] [apps/web/src/scheduler.ts，abandonFresh、noteDecisionResult][schedResult]

```text
fallback(decision, latestState)  # 這次選擇關閉模型分支
    依最新可見狀態確認租約，已結案就取既有結果
    有受保護的工作 → 收束原租約並保留原工作，點名等可行動時重評
    有可緩解的急需 → 試最急項的可達用途，再試下一項
    正被點名且現場仍合適 → 可用一句無秘密、無承諾的中性答話收尾
    否則 → 續做合法目標，或依日常分數改選
    都無解 → wait 10
    以原回合為單位結案一次，遲到的模型結果不得再產生第二個行動
```

中性答話只收尾一次。對方仍聽得到，這句本身不能再觸發付費回合或另一句模板。一般模型若又說了同一句，已提交的台詞照播，單憑重複不另開一場或付費重寫。若已重複說過，改採可見行動。格式、規則及舊情境修復依現有額度處理，逾時則在一般 8 秒／關鍵 20 秒的第一次直接 `/abandon(timeout)`，拒答直接 `/abandon(refused)`。網路與限流沿既有退避或暫停流程。冷卻內沒有開場資格只是普通日常，無須故意開一份租約來放棄。[docs/p2/brief.md，已定的決定][p2] [packages/provider-anthropic/src/provider.ts，requestDetailed][provider] [apps/web/src/scheduler.ts，resolveDecision、requestProviderWithRecovery][schedQ]

**全局預算耗盡仍硬停。** 已送出的有效回覆照常裁決。已開租約且無法取得下一次許可時，以 `budget` 為由收尾一次。尚未派出的角色停在最後提交處。無金鑰時玩家可選既有 mock。已選真模型遇認證錯誤或供應商額度耗盡，保留停因，等玩家操作。三個連續逾時、十分鐘內三次拒答、最近二十個已結案的供應商決策中備援超過三成，沿用暫停。超額後若要讓整屋繼續自行生活，需要另行改訂「停止推進」的產品決定。硬停期間仍可存檔和回放。[docs/character-observation-game-spec.md，§9、§10.3][spec] [docs/ux/ux-spec.md，§3.6][uxBudget] [apps/web/src/scheduler.ts，syncBudgetStop、setProviderStop][schedStop] [tests/acceptance/src/acceptance-9.spec.ts][accept9]

**玩家辨認來源。** 在角色詳情「這次行動」旁，按來源顯示「日常規則」、「AI 決定」或「規則備援」。備援可展開查看例如「這次回應逾時」。模擬供應商產出的提案也經過 `apply`，其動作來源目前同樣是 `model`。即時可配合當時的供應商顯示「模擬」，舊檔若沒有供應商資料就只寫「角色決策」，不能拿目前設定推算歷史花費。顯示以**已播放的 `action_started`** 為準，衍生的關係事件不改寫行動來源。目前 `lastFallbackByActor` 遇 `model` 才清記號，接一個 `rule` 可能仍顯示上次備援。一般事件列照故事順序播放，技術原因留在詳情，硬停訊息依「雨夜劇場 × 公寓手記」放在舞台前。UX 稽核驗證的是樣稿，新版行為在實際場景的辨識度未查證。[apps/web/src/app.tsx，lastFallbackByActor][appMarker] [packages/engine/src/apply.ts，apply][apply] [docs/ux/decisions/consensus.md，§2–3][uxDecision] [docs/ux/review.md，第二輪][uxReview] [docs/ux/ux-spec.md，§3.6、§7][uxBudget]

## 一個遊戲小時與 30 分鐘試玩的預算（推論，依賴方案 A）

P0 用同一個布丁情境，各模式各 5 次。Haiku 5.5 關思考、低 effort 的完整回應中位數為 **2.15 秒**，約 **US$0.00041／次**，輸入約 2,976、平均輸出 232 token。自動思考、中 effort 為 **4.23 秒**、**US$0.00066／次**，輸入約 2,977、平均輸出 733 token。費用是該次牌價估算。互動局的上下文、快取命中與思考占比未查證，這裡不預扣快取或 Batch 折扣。[docs/p0/results.md，結果、對規格假設的結論][p0]

試算用三人屋，按**全屋**計，不再乘角色數。取每遊戲小時平均 **0.5 場**有合格起因的戲，每場平均 **2 個**一人份決策（連同回話、插話），額外請求比例 `r=0`。0.5 是校準用的發生率，空窗可以整小時零呼叫。另列四分之一請求為關鍵思考的混合情境 `q=0.25`。若這輪只發一般對答，可直接讀全關思考欄。日常、規則導演、回放、摘要在本案的即時付費呼叫數均為零。規格 §5.5 原列每日模型摘要，方案 A 先沿用角色私有記憶與規則挑選，若要恢復付費摘要須另列頻率及預算。[docs/character-observation-game-spec.md，§5.1、§5.5、§10.1][spec] [docs/p1/brief.md，記憶範圍][p1] [apps/web/src/scheduler.ts，clockPulse][schedClock]

```text
H = 現實分鐘 × 60 秒/分 × 速度 × 1 遊戲分鐘/秒 ÷ 60 遊戲分鐘/小時
C = H × 平均場數/遊戲小時 × 每場平均決策數 × (1 + r)
預估美元 = C × [(1 − q) × 0.00041 + q × 0.00066]
預估 token = C × [(1 − q) × (2,976 + 232) + q × (2,977 + 733)]
```

| 觀看期間 | 遊戲小時 H | 預期呼叫 C | 全關思考 US$ | 25% 關鍵思考 US$ | 混合情境 token 約數 |
|---|---:|---:|---:|---:|---:|
| 每 1 遊戲小時（1× 約 60 現實秒，4× 約 15 秒） | 1 | 1 | 0.00041 | 0.00047 | 3,334 |
| 1×，現實 30 分鐘 | 30 | 30 | 0.0123 | 0.0142 | 100,005 |
| 4×，現實 30 分鐘 | 120 | 120 | 0.0492 | 0.0567 | 400,020 |

在預設 **600 次／2,000,000 token／US$0.50** 內，上述 4× 情境用 20% 次數、約 20% token 與約 11% 金額。若已送出的修復、截斷續請求等多出 10%（壓力情境），兩列變成 **33／132 次，約 US$0.0156／0.0624**。`r` 用實際送出的額外 HTTP 呼叫數除以原始角色決策數。同一提案重送後端不增加 `r`，已送出的逾時可能已計費。既有 11% 浪費比例不能直接代入。發送每個請求前先預留次數，token 和美元由回報補記，仍以各上限最先達者停發。估算值不能視作帳單保證。[apps/web/src/budget-guard.ts，DEFAULT_BUDGET_LIMITS、tryStartCall、recordUsage][budget] [apps/web/src/scheduler.ts，reserveProviderCall][schedRate] [packages/provider-anthropic/src/provider.ts，requestDetailed][provider] [docs/plan/_prompts/factsheet.md，插話紀錄][factSpeech]

無停頓時，1× 平均每現實分鐘呼叫 1 次，4× 平均 4 次，均低於預設 12 次。6–12 次／分鐘的玩家設定、最多連發 2 次、間隔至少 0.5 秒、真模型同時最多 2 個，在所有速度共用。五個遊戲分鐘的決策寬限在 4× 只剩 1.25 現實秒，短於 P0 的 2.15 秒。插話集中時會遇到屏障。試玩報告應把 `H` 換成 `(結束 sim_tick − 開始 sim_tick) / 60`，並列實際 API 請求數、停在屏障的現實秒數、快取讀寫與用量。30／120 都是滿速假設下的期望，屋主這輪的實際數字未查證。[docs/character-observation-game-spec.md，§5.1、§5.7、§10.3][spec] [packages/provider-anthropic/src/provider.ts，rateLimits][provider] [apps/server/src/server.ts，/advance][serverAdvance] [docs/p0/results.md，結果][p0]

## 從現有原型接上的最小改動（推論）

| 工作與依賴 | 完成條件 |
|---|---|
| **引擎先共用選擇器與執行器。** 從 `startRoutine`、`fallbackOutputFor` 抽出同一份可行候選與排序。讓內部開始行動時直接帶 `rule / model / fallback` 及原因事件。外部提案繼續經過契約和租約驗證，知識與關係變動的來源保留為 `rule`。只在方案 A 換掉兩處 30 tick 閒置分支。 | 在同一種子下分別給 85、86 的飢餓、滿爐、無路、只有一個可行替代。85 不進急需分支，86 先找食物，選不到第一名能換下一件。兩人爭一席時只有一人佔位，中斷不套用完成效果。給定無戲劇觸發的 120 tick，角色仍完成日常工作，方案 A 的模型租約與請求均為 0。[packages/engine/src/advance.ts，startRoutine、advance][routine] [packages/engine/src/fallback.ts][fallback] [packages/engine/src/apply.ts][apply] [packages/engine/test/rules.test.ts][ruleTest] [packages/contracts/src/validators.ts][validators] |
| **接通一場可離線演完的戲。** 引擎合併 `addPending` 與 `computePendingDecisions` 的路由判斷。伺服器在每局鎖下只發「仍合格且已到 `not_before_tick`」的租約。重取舊情境或 `abandonFresh` 要能憑原回合及原因重整，不能回落成新的 `idle`。只把已到可派時間的回合交給瀏覽器。 | 用上面的爐位情境從正常 `/advance` 走到 `/decisions`、提交、播放。驗證無起因的索取、提早一個 tick、同人重送、兩人同時想插話、逾時後晚到的回覆。另比對一批與分段推進同樣的無戲分鐘，角色工作、觸發次序與 RNG 狀態要相同。零額度時只收尾一次。先驗 mock，可獨立於完整 P3 導演。[apps/server/src/server.ts，/advance、/decisions、/abandon][serverAdvance] [apps/web/src/api.ts，openDecision][apiDec] [apps/web/src/scheduler.ts，abandonFresh][schedResult] [packages/engine/test/interjection.test.ts][interject] |
| **存檔要能接續剛才的生活。** 將新行為隨 `ruleset_version` 固定。用已提交的原因、用途及完成事件重建近期偏好、目的地、上次開場與場內已結案的回合。在同一筆回合交易記錄最初的原因事件與備援原因。現在 `/abandon` 驗過理由就呼叫 `applyFallback`，沒有把理由傳進該函式。執行中的名額由現有租約暫佔，載入不重送舊的付費請求。`snapshotFor` 現在寫死 `rs_core.1`，`stateFromSnapshot` 清空 pending，亦未重建 `awaitingReply`，須補回仍有效的點名與候答截止 tick。 | 在移動中、說完等回答、以及備援結案後各存讀一次。還原到同一 tick，下一個合法選擇、佔位、候答和導演冷卻能接上。相同指令及切批下 `state_hash` 一致，重播只讀舊事件、零模型呼叫。先以既有 `cause_event_ids`、`source`、`decision_fallback` 等欄位表達。若仍需新的可攜欄位，契約先行，對舊檔保留原版本的播放與明示遷移。[apps/server/src/server.ts，snapshotFor、stateFromSnapshot][snapshot] [apps/server/src/server.ts，/abandon][serverAbandon] [docs/contracts/cog-contracts.v1.schema.json，SaveSnapshot、EventType][schema] [apps/web/src/replay.ts，prepareReplay][replay] [docs/dev/workflow.md，§1–3][workflow] |
| **地圖接入後驗證觀看體驗。** 以同一組固定種子比較兩套行為，再測不同種子。現行正常新局請求省略 `seed`，伺服器會使用固定預設值。試開局差異要明傳不同種子，正式「新局」也要能產生並保存新種子。 | 保住預設離線驗收 1 的 10 現實分鐘、≥1,500 遊戲分鐘、≥100 已提交事件、≥10 次 mock 請求及移動、發言斷言。用真正合格的場面覆蓋正例。另跑地圖驗收 18／19，記錄同門連續三次失敗與永久堵塞。交 QA 每人連續三次同動作同目標且無實質狀態變化的比例、台詞 4-gram 重複率、最長無新可辨行為的現實秒數。P3 依 §12 驗收 7 比較五個種子的事件序列與已開故事線組合。這些結果均未查證。[apps/web/src/api.ts，createRun][apiCreate] [apps/server/src/server.ts，建立新局][serverCreate] [tests/acceptance/src/acceptance-1.spec.ts][accept1] [docs/p2/map-brief.md，測試][mapBrief] [docs/character-observation-game-spec.md，§12、§13][spec] |

## 若否決日常只用規則（方案 B，推論）

恢復規格 §5.2 的路由。`need_urgent` 仍走規則，普通 `idle` 於上次模型決定後未滿 30 遊戲分鐘走規則，滿 30 分鐘或尚無模型紀錄則可交 Haiku 關思考。原規格另列的點名、中斷、重要感知、故事轉折及打算完成依 §5.2 取得資格。方案 A 的「每場四個決策」與安靜段零租約只作對照組。方案 B 以閒置冷卻、總預算和現實時間限流守門。共用執行器、簡易備援、地圖選擇、感知和插話規則仍可獨立交付。QA 的第 30 tick 正例要保留模型決策，試玩另列 `idle` 帶來的可辨個性與重複率。[docs/character-observation-game-spec.md，§5.2、§5.8][spec] [packages/engine/src/advance.ts，advance][advance] [packages/engine/test/rules.test.ts，emits an idle provider decision][ruleTest]

預算改用 `C = H × (有戲決策數/遊戲小時 + 人數 × 每人新增閒置決策數/遊戲小時 + 其他新增觸發數/遊戲小時) × (1 + r)`，每項只計首次、互不重複。若三人平均各新增 1 次閒置決策／遊戲小時，其他新增為零，仍取前述有戲決策 1 次、`r=0`，1×／4× 的 30 分鐘原始需求是 **120／480 次**。4× 相當於每現實分鐘 16 次，會碰到預設 12 次的發送速率。應回報實際推進和實際支出。兩方案用同一批種子、同一段觀看時間比較。[apps/web/src/scheduler.ts，clockPulse、reserveProviderCall][schedRate] [packages/provider-anthropic/src/provider.ts，rateLimits][provider]

[fact]: ./_prompts/factsheet.md#L17
[spec]: ../character-observation-game-spec.md
[research]: ../../../cog-research/rimworld/reverse-engineering.md#L13
[advance]: ../../packages/engine/src/advance.ts#L551
[triggers]: ../../packages/engine/src/triggers.ts#L6
[serverAdvance]: ../../apps/server/src/server.ts#L551
[routine]: ../../packages/engine/src/advance.ts#L403
[fallback]: ../../packages/engine/src/fallback.ts#L31
[context]: ../../packages/engine/src/context.ts
[validation]: ../../packages/engine/src/validation.ts#L170
[apply]: ../../packages/engine/src/apply.ts
[complete]: ../../packages/engine/src/advance.ts#L238
[mutations]: ../../packages/engine/src/mutations.ts#L84
[pathprogress]: ../../packages/engine/src/advance.ts#L121
[init]: ../../packages/engine/src/state.ts#L28
[sample]: ../../packages/engine/src/sample.ts
[p2]: ../p2/brief.md
[schedQ]: ../../apps/web/src/scheduler.ts#L255
[serverDec]: ../../apps/server/src/server.ts#L608
[schema]: ../contracts/cog-contracts.v1.schema.json
[drift]: ../../packages/engine/src/advance.ts#L530
[mapObjects]: ../ux/map/map-spec.md#L120
[rng]: ../../packages/engine/src/rng.ts#L21
[reply]: ../../packages/engine/src/mutations.ts#L170
[mapData]: ../ux/map/world_config.proposed.json
[request]: ../../packages/provider-anthropic/src/request.ts#L97
[providerBrief]: ../dev/briefs/provider-anthropic.md#L14
[uxQ]: ../ux/open-questions.md
[talk]: ../../packages/engine/src/apply.ts#L199
[ruleTest]: ../../packages/engine/test/rules.test.ts
[stale]: ../../packages/engine/src/state.ts#L140
[turnTest]: ../../packages/engine/test/turn-taking.test.ts
[factSpeech]: ./_prompts/factsheet.md#L29
[interject]: ../../packages/engine/test/interjection.test.ts
[mapBrief]: ../p2/map-brief.md
[mapChecks]: ../ux/map/map-spec.md#L503
[mapCons]: ../ux/map/consensus.md
[pathfind]: ../../packages/engine/src/pathfinding.ts#L21
[schedResult]: ../../apps/web/src/scheduler.ts#L507
[provider]: ../../packages/provider-anthropic/src/provider.ts#L38
[uxBudget]: ../ux/ux-spec.md#L149
[schedStop]: ../../apps/web/src/scheduler.ts#L725
[accept9]: ../../tests/acceptance/src/acceptance-9.spec.ts#L53
[appMarker]: ../../apps/web/src/app.tsx#L595
[uxDecision]: ../ux/decisions/consensus.md
[uxReview]: ../ux/review.md#L3
[p0]: ../p0/results.md#L5
[p1]: ../p1/brief.md#L19
[schedClock]: ../../apps/web/src/scheduler.ts#L305
[budget]: ../../apps/web/src/budget-guard.ts#L37
[schedRate]: ../../apps/web/src/scheduler.ts#L610
[apiDec]: ../../apps/web/src/api.ts#L144
[snapshot]: ../../apps/server/src/server.ts#L253
[replay]: ../../apps/web/src/replay.ts#L18
[workflow]: ../dev/workflow.md
[apiCreate]: ../../apps/web/src/api.ts#L90
[serverCreate]: ../../apps/server/src/server.ts#L506
[accept1]: ../../tests/acceptance/src/acceptance-1.spec.ts#L13
[serverUsage]: ../../apps/server/src/server.ts#L869
[batch]: ../../tools/eval-batch/src/cli.ts#L62
[validators]: ../../packages/contracts/src/validators.ts#L44
[serverAbandon]: ../../apps/server/src/server.ts#L766

## 與其他角色的介面

| 角色 | 這份方案採用的前提 | 交付給對方 |
|---|---|---|
| 產品計畫 | 屋主先看步驟 3 的公寓能否持續看下去，步驟 4 再談 OC Studio 匯入格式。 | 爐位相遇與點名的可玩案例、三種行動來源文案、A／B 的花費與空白時間比較。[docs/plan/_prompts/factsheet.md，屋主的四個步驟][fact] |
| 技術規格 | 權威狀態與決策租約在遊戲後端，玩家金鑰只由瀏覽器直接送供應商。 | 共用的候選與執行器、三句邊界、原因鏈、候答與冷卻還原規則。另請對齊 UX 要求的伺服器硬上限與目前瀏覽器許可、`/usage` 數字回報的分工，包含兩筆同時在途時的預算保留。[docs/ux/decisions/consensus.md，§5][uxDecision] [apps/web/src/scheduler.ts，reserveProviderCall][schedRate] [apps/server/src/server.ts，/usage][serverUsage] |
| 路線圖與里程碑 | apt4.0 四個里程碑只換內容與前端。規格 P3 才擴充故事線，P5 才對照模型等級。 | 先在舊內容以 mock 驗一場，再接新地圖與屋主試玩。引擎、伺服器及網頁按套件並行，契約變更先定。P5 交固定情境給 `tools/eval-batch`，Batch 費用另列。[docs/p2/map-brief.md][mapBrief] [docs/dev/workflow.md，§2–3][workflow] [tools/eval-batch/src/cli.ts，parseArguments][batch] |
| QA 與風險 | 測試可用 mock 或已錄回應，屋主另作真模型試玩。 | 固定種子雙路由、三句失效矩陣、無見證人與無路的反例、超額第 N+1 次零發送、讀檔及回放不重扣。分開量「已送出／已提交／過期／已代決」、4× 屏障秒數、地圖盲測與同門連續三次失敗。[docs/p2/brief.md，目標與不可違反][p2] [docs/ux/map/map-spec.md，驗收 18／19][mapChecks] [tests/acceptance/src/acceptance-9.spec.ts][accept9] |

## 需要主持人裁決

1. **閒置的付費資格。** A 為純規則日常與少數有因可追的模型回合，B 為保留每人 30 分鐘的閒置入口。建議先試 A。用同屋同種子的空白秒數、重複行為與屋主能否指出角色為何採取行動，決定是否採用 B。[docs/plan/_prompts/factsheet.md，待決案][fact] [docs/character-observation-game-spec.md，§5.2、§13][spec]
2. **剛好多出三句。** A 依任務單從第 3 句起過期，B 依目前實作從第 4 句起過期。建議 A，並在規格、共同判斷及檢查 2／3／4 句的測試中同步明文。若主持人確認當初用意是保留整輪三句，則明訂 B，兩案均保留多人插話。[docs/plan/_prompts/factsheet.md，第 29 行][factSpeech] [packages/engine/test/interjection.test.ts][interject]
3. **超額後的生活。** A 依既有硬停收尾已開租約並保留存檔、回放。B 另提產品修訂，讓玩家明確選擇以零供應商呼叫恢復規則生活。建議本輪採 A。選 B 時須另驗持續零付費、清楚揭露來源以及玩家手動恢復真模型的邊界。[docs/ux/ux-spec.md，§3.6][uxBudget] [docs/ux/open-questions.md，第 7 題][uxQ]
