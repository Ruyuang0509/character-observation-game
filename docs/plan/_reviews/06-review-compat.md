# M7 前 cog.v1 修訂審查｜契約與向後相容性

審查基準為委託指定的 2870695 工作副本。下列章節與行號均指 docs/plan/06-cog-v1-revision.md。

**驗證範圍。** 23 個 JSON 程式區塊均可解析。依指定位置在記憶體合入 bundle，所有本地 $ref 均能解析，Draft 2020-12 的 meta-schema 檢查通過。採用鎖檔版本 Ajv 8.20.0、ajv-formats 3.0.1 及專案的 strict 設定後，原提案編譯失敗。僅在記憶體修正第 1 項的兩處宣告後，01–07 全部通過各自的結構驗證，包含 rs_core.1 的 07；真實舊局逐版回放仍缺獨立基準。完整 Python 驗證器因環境缺 jsonschema 以退出碼 2 結束；另以原檔的憑證欄位檢查函式核對合併結果。預算算例使用記憶體 SQLite，未啟動服務或呼叫供應商。

### 1. 【阻擋】兩個條件式讓嚴格 Ajv 無法載入整個契約套件

**規格位置**　§6.2 第 425–430 行、§6.3 第 465–471 行、§8 第 890 行。

實際逐一編譯合併後的定義，DramaticDecisionRecord 的 then.required 找不到同分支宣告的 abandon_reason，PayloadActionCompletedM6 的 if.required 找不到 entertainment_kind，均報 strictRequired。後者連帶使 CommittedEvent、CommitResult、AdvanceResponse、SaveSnapshot、CreateRunResponse 無法編譯。模組初始化就遍歷所有定義，因此連只驗舊存檔的服務也會失敗。

**原始證據**　packages/contracts/src/validators.ts:16–35、apps/server/src/server.ts:10–16。

**修正**　在相應 then 與 if 的 properties 內各宣告該欄，例如使用布林 schema true 並沿用父層的值域。記憶體實測這兩處修改已使全部具名定義通過嚴格編譯。CI 應直接匯入完整 validators 模組。

### 2. 【阻擋】現行憑證檢查會拒絕許可回應的 authorization

**規格位置**　§7.3 第 748、765 行、§8 第 890 行。

Python 會遞迴掃描整個 bundle 的 properties，名稱 authorization 本身就命中，即使值只有價格、模型及數字也會失敗。規格只要求把掃描擴至反例，未處理這個必然失敗。線上首次與重送回應均已使用此名稱。

**原始證據**　docs/contracts/validate.py:267–290、apps/server/src/server.ts:417–435、apps/server/src/server.ts:443–462。

**修正**　保留線上名稱，將唯一豁免限定在 BudgetPermitResponse 的這個屬性及其封閉 BudgetAuthorization 引用，繼續檢查其子欄和所有實例值。加入其他位置同名、巢狀金鑰字串與合法回應三個控制。

### 3. 【阻擋】全域收緊既有完成事件，破壞 v1 向後讀取

**規格位置**　§1 第 7、15 行、§6.3 第 442–491 行。

舊 CommittedEvent 在 action_completed 只要求 payload 為物件，M6 寫者已使用相同 marker。用含合法 action_type、target_id、現行 marker，另有 legacy_note 的事件驗證，舊契約接受，提案拒絕。即使裝入沒有 contract_revision 的 rs_core.1 存檔，仍會走新的全域 allOf。舊例 01–07 剛好都沒觸發這個反例。

**原始證據**　docs/contracts/cog-contracts.v1.schema.json:718–744、packages/engine/src/advance.ts:578–595、docs/contracts/cog-contracts.v1.schema.json:908–915。

**修正**　保留通用 v1 讀者，在有明確修訂背景的新寫者／完整 1.1 快照內使用較嚴格的事件定義。獨立傳輸 DTO 也要區分新寫者與相容讀者。若要全面拒收舊合法資料，另發破壞性版本。反例須同時放進舊存檔與獨立事件測。

### 4. 【阻擋】M9 的正式正例無法通過建局請求

**規格位置**　§1 第 17 行、§3 第 79–81、101–103 行、§8 第 884、894 行。

實驗直接驗證整份 run_request，唯一錯誤是 /seed。正例和四份反例都用 oc-m9-example-1，線上與擬議 API 都要 16 位小寫十六進位。即使先轉好 room_assignment，也仍失敗。現行 M9 檢查只驗世界與卡片，漏掉這一層。

**原始證據**　docs/m9/examples/oc-import.example.json:219、docs/m9/examples/oc-import.example.json:1205、docs/m9/examples/negative-room-missing.json:996、docs/m9/check-examples.mjs:13–24、docs/m9/check-examples.mjs:79–85、apps/server/src/server.ts:173–187。

**修正**　明定舊 v0 中間檔的轉接規則，將文字 seed 以版本固定的方式轉成 16 碼，或在取得作者同意的相容規則下省略；同步修正示範輸出及全部反例。以完整 CreateRunRequest 驗證。記憶體換成合法 seed 並轉換分房後，正例即通過。

### 5. 【阻擋】舊可攜檔沒有規格指定查詢的決策結果

**規格位置**　§5.1 第 219–223、269、306 行、§2 第 47–49 行。

CommitResult 確有 changed.characters，但舊 SaveSnapshot 僅有末態、卡片、記憶、事件與版本，沒有 CommitResult、原提案或逐版意圖。伺服器把成功結果和私有引擎狀態另存在 SQLite。action_started 不帶 intent，空意圖會保留前值，完成時又可清除；直接拿 rs_m6.1 的程式行號也無法證明每個 rs_core.1 寫者語義相同。把舊檔和外加結果綁成正例會掩蓋這個缺口。 第 219 行所引 current rebuild 另含候答期限路徑，詳第 15 項。

**原始證據**　docs/contracts/cog-contracts.v1.schema.json:756–782、docs/contracts/cog-contracts.v1.schema.json:888–915、apps/server/src/server.ts:719–741、apps/server/src/database.ts:1218–1236、apps/server/src/database.ts:1271–1301、packages/engine/src/apply.ts:416–435、packages/engine/src/apply.ts:470–476、packages/engine/src/advance.ts:644–658。

**修正**　分別規定裸檔、同局且可核對的 DB、另附歷史轉移三條證據路徑。列出裸檔足以判定和必須報 PLAN_EVIDENCE_MISSING 的條件。同一個實際舊寫者生成的檔分別以三種輸入測試；為舊規則釘住可執行版本及獨立逐版摘要。07 的末態摘要重算不符，僅能列為格式通過，不能代替成功匯入的舊局。

### 6. 【阻擋】同局回溯或匯入後，租約順序與回放起點無法完整銜接

**規格位置**　§3.1 第 191–197 行、§5.1 第 223、255–263 行、§6.2 第 436–438 行。

同局 load 會清除開放租約，把起因放回佇列並切換時間線。只截斷 trace 會讓停在存檔切點的 issue 仍開著；同版同 tick 的兩次存檔可有不同租約，世界雜湊無法判別。可攜匯入沒有匯入 decisions 表，新局第一張租約的 order 從 1 起跳，會與檔內保留的歷史 order 衝突。匯入當下已經建了可立即再匯出的新 save，不能直到「第一次續存」才處理局別與鏈頭。

**原始證據**　apps/server/src/server.ts:1166–1174、apps/server/src/server.ts:1191–1223、apps/server/src/server.ts:1849–1870、apps/server/src/database.ts:1113–1118、apps/server/src/database.ts:1304–1356、apps/server/src/database.ts:1368–1384、packages/engine/src/state.ts:18–26。

**修正**　以 trace 操作索引保存切點，定義 load／import 邊界的清租約、重新入列及去重順序；逐段驗原局事件，再按明定規則換成輸出局別。order 按原局／段限定唯一，或同步保存發件高水位。加入同 tick 開租前後兩個存點、帶租約回溯、匯入立即重匯出及二次匯入再開租的測例。 正規化本段比較用的 run_id，不以新匯出鏈頭去驗歷史原鏈；重綁 resume_evidence.event_chain_head，另保留原段驗證材料。

### 7. 【阻擋】末態摘要相同仍會丟失動態事實文字及在途目的房

**規格位置**　§5.2 第 312–351 行、§5.3 第 355–370 行、§3.1 第 197 行。

偷吃事件只記 fact_id 與 via，完整句子寫入 runtime.factTexts。可攜還原只從卡片及可選私有狀態取文字；沒有私有狀態時下一份 DecisionContext 會把 fact ID 當文字。另一方面，SavedAction 沒有 target_location_id，引擎會用承諾的目的房選可讓位格、計算包裹見證者；依末端格所在房重猜會在房界或改道後產生不同結果。只比食用當下的知識 ID／state_hash 會漏掉這兩種分歧。

**原始證據**　packages/engine/src/advance.ts:604–641、packages/engine/src/context.ts:244–250、apps/server/src/server.ts:831–840、apps/server/src/server.ts:888–896、apps/server/src/server.ts:1156–1165、packages/engine/src/validation.ts:219–237、packages/engine/src/movement.ts:282–295、packages/engine/src/advance.ts:924–927。

**修正**　指定可驗證的生成文字與目的房來源，或由完整重播直接採用重建出的 runtime；讓這個 runtime 進入真正續玩的初始化。另驗明記 null 的無主物、合法的起點物主表、開始物主與 holder。存於偷吃完成後及房界改道中，再比較下一張情境的文字、正規化 digest、路徑及見證事件。

### 8. 【阻擋】舊累計量與預扣同時存在時，結算會把已花額度還給玩家

**規格位置**　§7.2 第 675–686 行、§7.5 第 876–878 行。

updateUsage 用累計量扣掉所有逐筆承諾，未結列用上界；settleBudget 縮小該列後只重算 budgetStatus，沒有用已保存的 usage_json 重算基線。例如同單位的舊花費 70、本次實花 30、預留 60，累計 100 先到會把基線設為 40。結算 30 後只剩 70 入帳，下一次核發看見多出的 30。美元、token 都會發生；同局 load 保留的就是這本帳。 以原查詢在記憶體 SQLite 重算，累計 1,000,000 nanos、預留 600,000、結算 300,000 後，帳面確為 700,000 nanos。

**原始證據**　apps/server/src/database.ts:638–659、apps/server/src/database.ts:795–828、apps/server/src/database.ts:995–1037、apps/server/src/database.ts:1069–1109、apps/server/src/database.ts:1311–1322。

**修正**　以明確的切換水位或已知逐筆涵蓋範圍分隔舊基線與新請求，避免用未結上界抵扣已花量。把鏡像與逐筆結算納入同一交易重算，維持已確認支出的下界。實測累計先到、結算先到、重送、重啟及讀檔各順序的最終可用餘額相同。

### 9. 【阻擋】「最高可能費用」與逐次送件權尚未接到真實請求

**規格位置**　§7.3 第 778–784 行、§7.4 第 855–859 行、§8 第 893、900 行。

伺服器用情境位元組加固定 4096 估上界，只替截斷加上固定文字。實際送件另組 system、輸出 schema、可變的 repair.details、思考與輸出上限。現行 provider 在每次 POST 前只呼叫無參數、只回布林的 acquireCallPermit；無法藉此核對最終本文、父 ID 或逐筆回綁 usage。原始測試明確容許 US$0.01 上限的局入帳 US$0.06。另一路舊網頁只在分頁本機預扣、事後打 /usage，與新讀者共存時沒有伺服器預扣保證。

**原始證據**　apps/server/src/server.ts:319–350、packages/provider-anthropic/src/request.ts:109–167、packages/provider-anthropic/src/types.ts:5–7、packages/provider-anthropic/src/types.ts:42–43、packages/provider-anthropic/src/provider.ts:118–131、packages/provider-anthropic/src/provider.ts:160–186、apps/web/src/scheduler.ts:583–605、apps/web/src/api.ts:217–243、apps/server/test/server.test.ts:2741–2799。

**修正**　把 provider 適配改列為本次必要工作。對最終模型、模板、修復本文、輸出與快取費率建立可證明的保守上界，無法界定就停送；把每次 HTTP POST、其許可與結算綁在一起。規定舊客戶端何時停止付費送件。以假端點驗長修復、截斷、最後餘額和舊分頁接手。超額實帳應保留並回報上界失效，不能計為通過「從不越額」。

### 10. 【阻擋】同鍵只核發一次，無法防止接手分頁把同一次呼叫當成新嘗試

**規格位置**　§7.3 第 778–784 行、§7.4 第 855–859 行。

新分頁可能重取原 decision；只要尚有 semantic allowance，不同 request_id 的 initial 都可拿到新的 true。重整時只記累計用量的舊佇列沒有逐筆識別；上一頁已拿 true 後關閉、回應遺失或 settlement 延遲時，規格沒有定義新頁如何找到原邏輯嘗試。GET budget 又能列出所有 request_id，owner-only settlement 接受四個自報整數（含零），未核對哪一筆實際回應；錯配或把缺值補零會釋放有成本的 hold，之後真正結算反而回 409。 這是不同邏輯鍵／回報關聯的缺口，同一 SQLite 主鍵的重送本身沒有多扣。

**原始證據**　apps/server/src/server.ts:1568–1582、apps/server/src/server.ts:1873–1888、apps/server/src/server.ts:2017–2035、apps/server/src/database.ts:887–898、apps/server/src/database.ts:998–1016、apps/server/test/server.test.ts:2801–2818、apps/web/src/usage-report-queue.ts:114–143。

**修正**　第一次 PUT 前持久化 run、原始起因、邏輯嘗試編號、request_id 與正規化本文；接手先讀 ledger，曖昧狀態保留待結算，只有已確認的新修復才能取得另一個鍵。逐筆保存 provider 回應與 request 的關聯，缺完整用量一律 unknown，明定 BYOK 數字由客戶端回報的信任邊界。用假端點驗前頁已送、新頁尚有兩個名額仍不重送，晚到結算只釋放對應列。

### 11. 【應修】修訂標記的條件只寫在散文，實際片段接受殘缺的 1.1

**規格位置**　§1 第 7–16 行、§2 第 27–45 行、§8 第 890 行。

合入所有刊出的片段後，在 07 的 versions 只加 contract_revision 就可宣告 1.1，完全沒有 initial_starts、resume_evidence 或 replay_trace；反向只刪 marker 又會走舊讀法。舊版 versions.content_version 原只要求字串，世界欄才有 pattern，兩者相等也從未是舊資料的結構門檻。線上新開局拒重複卡、開始因證據不足回 422、硬停改回 429／不再推進，還有舊讀者拒絕新欄，均應列明行為相容方向。

**原始證據**　docs/contracts/cog-contracts.v1.schema.json:137–148、docs/contracts/cog-contracts.v1.schema.json:888–915、apps/server/src/server.ts:173–187、apps/server/src/server.ts:1481–1523、apps/server/src/server.ts:1849–1869。

**修正**　給出可直接編譯、在 versions 及其內層都檢查存在性的 SaveSnapshot.if/then。明定新欄缺 marker 如何處理，不能用它繞過精確續玩驗證。只有新寫者要求索引、唯一性及兩處版本相等；列出舊讀新、舊寫新讀、舊有效但拒精確還原與線上行為改變的預期。

### 12. 【應修】缺少對既存 run、引擎、提示與日誌版本的遷移判定

**規格位置**　§2 第 23–49 行、§5.1 第 269–275 行、差異表第 917 行。

現有 runs 讀出的資料沒有逐局版本組。舊檔匯入當下保留版本，但後來 snapshotFor 固定把四個鍵寫成目前值，並非只有 ruleset。只看現有 rs_m6.1 標籤也無法判斷它是否為 rs_core.1 的二次存檔。伺服器還原只 switch ruleset，未知 engine 並沒有如文中暗示在目前 load/import 回 400；前端能拒絕 replay 的 engine 是另一條路。 本快照的美術載入器只供應單一內建 apt4.0 檔；缺 apt3.1 是可核對的現況，歷史執行器及未來候選資產才是未查證。

**原始證據**　apps/server/src/database.ts:294–305、apps/server/src/server.ts:719–735、apps/server/src/server.ts:1139–1155、apps/server/src/server.ts:1855–1868、apps/web/src/replay.ts:37–42、packages/engine/src/context.ts:278–291、apps/web/src/scene-art.ts:1435–1457、apps/web/src/scene-art.v1.json:1–5、apps/web/src/world-compatibility.test.ts:18–33。

**修正**　分別定義新局、來源檔仍在、只有舊 runs 列、曾被舊寫者覆寫四種升級來源；存下版本組並跨重啟選同一初始化、轉移、提示和日誌實作。無法唯一辨識要報哪個鍵未知；將新增的拒載行為與實際現況分開，保留可讀歷史。

### 13. 【應修】舊首房選格與新分房演算法混用，會拒絕整張地圖放得下的局

**規格位置**　§3 第 53、101–103 行、差異表第 916 行。

現行通用初始化只排除 blocked_tiles，在第一間房的 bounds 內掃描，不檢查地圖尺寸或未寫入 blocked_tiles 的家具 anchor；故「可走格」的現況引用過強。若先跑舊開局再搬人，第一間只剩一格、第二間有空位的兩人局會先在第 513 行失敗。第 101 行一處說補位可移動未指定者，另一處又說只移動指定者。內建分支只檢長度與 ID 屬於集合，連三張重複 ID 的卡都可能選到三人模板。

**原始證據**　apps/server/src/server.ts:489–519、packages/engine/src/movement.ts:16–31、docs/contracts/cog-contracts.v1.schema.json:82–89、docs/contracts/cog-contracts.v1.schema.json:151–159、packages/engine/src/sample.ts:34–42。

**修正**　省略 starts 的舊局重播釘舊初始化器。帶 starts 的新局先驗卡集合、房間與全圖靜態可走格，再一次解出全員出生格，最後建立狀態、初始設定和摘要。補首房格不足但全圖足、家具漏列、局外 bounds、部分指定需移動未指派者四例。

### 14. 【應修】M9 只搬分房欄，會讓分版及交叉引用驗收失真

**規格位置**　§1 第 17 行、§3 第 101–103 行、§8 第 884、894 行。

M9 檢查仍強制作者世界 content_version 等於美術模板，且只在 envelope.room_assignment 存在時驗房；改成 starts 後反倒跳過此驗證。第 101 行引到 45–53，但真正的全員覆蓋在第 55 行。M9 還要求建局端拒懸空及自指關係，檢查器也抓 fact_id 重複；規格未將這些列入後端建局驗例。

**原始證據**　docs/m9/check-examples.mjs:27–56、docs/m9/README.md:155–174、docs/m9/README.md:180–182、docs/m9/consensus.md:23–34、apps/server/src/server.ts:173–187。

**修正**　同時支援舊 envelope 與新 run_request.starts，兩者同在時比對或拒絕矛盾。M9 層執行全員、各自臥室，通用 API 另可部分指派／共用公共房。以 scene_template_version 選模板，舊包才回退；加一個世界版不同／同模板的正例與懸空、自指、重複事實的單錯控制。

### 15. 【應修】待決欄與有工作回應仍容許 idle、空來源和錯誤的候答期限

**規格位置**　§5.1 第 219–223、260、306 行、§3.1 第 158–165 行、§6.1 第 378–394 行。

新 evidence／issue 與 201 封套直接引用舊 PendingDecision 或 DecisionContext，容許 idle、need_urgent、空來源及非 character_action。現行發件需要 active 且非不可中斷，可以中斷的忙碌角色仍可拿 201。memory_summary 在整理租約前便回 204。第 219 行所稱「只看旗標」僅適用於非對人發話的完成分支；另一支 restore 直接採期限，實際引擎待角色可行動、無其他戲劇待辦／開放租約，才在當下 tick 產生 plan_complete。

**原始證據**　docs/contracts/cog-contracts.v1.schema.json:435–452、docs/contracts/cog-contracts.v1.schema.json:746–754、packages/engine/src/state.ts:112–126、packages/engine/src/context.ts:37–56、packages/engine/src/advance.ts:1049–1069、apps/server/src/server.ts:929–957、apps/server/src/server.ts:1535–1552。

**修正**　對新 201、issue、pending 使用細化分支，保留舊 DTO。檢查事件屬局、真正到期、候答來源與消耗；規定已租出與排隊的同角色同原因異來源如何恢復，避免按 actor/reason 一次去掉兩筆。加入可中斷忙碌仍 201、候答期限遇待辦延後，以及現有同局雙 addressed 案的可攜對照（apps/server/test/server.test.ts:1213–1254）。

### 16. 【應修】提案、發件與結案使用不同的冪等與排序範圍

**規格位置**　§6.1 第 396 行、§6.2 第 402–438 行、§7.3 第 780 行。

成功提案先按 run/proposal 與本文 hash 重播，再核對 URL 上的 decision_id。因此換 decision 路徑仍可能取到原 200；失敗提案則沒有快取，每次可再增 attempts。讀檔後舊世界事件 seq 可重用，決策失敗與 initial 次數卻以 actor/reason/source_event_id 聚合，沒有時間線或來源事件內容條件，會把不同起因算成同一個。資料列 order 是發件次序，最近 20 個「已結案」則需依結案次序；單用 order 排列會算錯熔斷。第 436 行引用的 advance:578–598 是完成事件，日常開始的直接來源在 706–726。

**原始證據**　apps/server/src/server.ts:1648–1688、apps/server/src/server.ts:1698–1726、apps/server/src/database.ts:855–879、apps/server/src/database.ts:1304–1355、packages/engine/src/advance.ts:706–726、docs/plan/04-roadmap-milestones.md:60。

**修正**　訂出成功重播前 URL、本文與保存結果的識別檢查，以及失敗提案的重送政策。把金錢帳保留在 run，嘗試額度改按不可重用的起因身分；只在同起因重發時承接。保存後依實際提交版／seq 計算最近 20 筆，以跨窗逆序結案與讀檔後重用 seq 驗證。

### 17. 【應修】max_model_calls、實際 POST 數及「已交模型」是三種不同的計數

**規格位置**　§6.1 第 396 行、§6.2 第 404–438 行、§7.3 第 778–780 行。

原 DecisionContext 將 max_model_calls 說成首次加修復的額度；現行 maxModelCalls=1 的測試仍准一筆 initial 和一筆 truncation_retry，共扣兩次。資料庫以 initial 數與失敗提案數取最大值，父請求存在即可申請截斷子請求，沒有記錄截斷結果。反過來，預算不足可在 modelCalls=0 時 abandon；fallback 也可能只產生 routine_protected 事件。只憑 outcome=fallback 無法證明模型已送件或曾開始動作。

**原始證據**　docs/contracts/cog-contracts.v1.schema.json:441–446、apps/server/src/database.ts:868–914、apps/server/test/server.test.ts:2493–2497、apps/server/test/server.test.ts:2526–2550、apps/web/src/scheduler.ts:343–356、packages/engine/src/fallback.ts:86–108、apps/server/src/server.ts:1771–1785。

**修正**　分列語義嘗試、傳輸嘗試、逐筆付費次數及熔斷分母，明定舊欄的讀法。若改變既有承諾，以新能力或新版本承載。截斷重試須綁原父項及觀測到的截斷；0 次送件、mock、無 action_started 的保護性 fallback 各有一筆測例。

### 18. 【應修】完成事件可通過形狀驗證卻重建出錯的娛樂耐受

**規格位置**　§6.3 第 449–476、494 行、差異表第 923 行。

刪去 entertainment_kind 或降幅其中之一會被攔，兩個一起刪卻會通過；在已知看電視的完成事件上這會讓重建靜默少算。同一分支也接受 wait 帶 item_id/item_mode 或 use_item 完全沒帶兩欄。server.ts:719–741、1228–1237 只是存檔封裝與自檢錯誤處理，不能證明這些事件條件。

**原始證據**　packages/engine/src/advance.ts:514–530、packages/engine/src/advance.ts:578–599、packages/engine/src/entertainment.ts:61–89、packages/engine/src/validation.ts:127–146、apps/server/src/server.ts:719–742、apps/server/src/server.ts:1226–1235。

**修正**　在新寫者定義約束 use_item 與物品欄的雙向條件；透過 started_event_id、凍結的 affordance 與原規則核對娛樂分類和實降。把「兩欄一起刪」與偽造零降幅列為需重播判定的反例；未知 marker 的歷史要有明確診斷。 已有 marker 規則的收益缺失若會影響續玩，需定義相應的 RestoreIssue，不能用只描述重播缺證的模糊診斷代替。

### 19. 【應修】HTTP 對照漏列 claim、事件分頁、存檔及原始狀態／匯出路由

**規格位置**　§5.1 第 269–275 行、§6.1 第 394–396 行、§7.1 第 500–512 行、差異表第 916–923 行。

POST R/claim 無須舊 epoch，忽略本文，200 回 schema_version、run_id、run_lock_epoch，每次成功都遞增。GET R/state 是 owned → 200 WorldState。GET R/events 的 after_seq 預設 0、limit 預設 100（1–500），回 schema_version、events、next_after_seq，空頁沿用游標，無效值 422 SCHEMA_INVALID。POST R/saves 查 epoch，本文只能有必填字串 label（JS length ≤60，可空），201 回 schema_version、save_id，每次建新檔。GET /v1/saves/:saveId/export 查 owner，成功 200 SaveSnapshot，缺檔 404 RUN_NOT_FOUND。GET R 的 RunSummary、load 與 import 的成功 DTO 雖在其他章節，未收齊於路由表。

**原始證據**　apps/server/src/server.ts:1414–1442、apps/server/src/server.ts:1792–1846、apps/server/src/server.ts:1849–1870、apps/server/src/database.ts:783–792、apps/web/src/api.ts:42–51、apps/web/src/api.ts:108–133、apps/web/src/api.ts:184–213。

**修正**　補齊全部已註冊路由的 method、path、owner／epoch、本文與成功／失敗表。新增 ClaimResponse、EventsPage、CreateSaveRequest/Response 及其案例，重用既有 WorldState／SaveSnapshot；列出 claim、建檔、load、import 的重送副作用。避免把 web 型別擷取的欄位子集當作完整回應。

### 20. 【應修】共通錯誤表有四個不成立的概括

**規格位置**　§3 第 101 行、§5.1 第 269 行、§7.1 第 500–514 行、差異表第 921 行。

① claim 與同局 load 不讀本文，額外鍵也不會得到 UNKNOWN_FIELD。② 只有 budget 的 requestId 有顯式路徑格式檢查；壞 run/save/decision 路徑通常走查無資料的 404，能否走到 lookup 還受歸屬、epoch 與路由檢查順序影響。③ 使用錯誤 schema_version 的預算本文回 422；permit 的 400 是模型／價表不支援。settlement 缺歷史費率且 fallback 無法辨識模型時也有 400 路徑。④ 「核准後變忙回 410」只適用於新 permit 查租約時；同鍵 replay 先返回已有帳，abandon 忙碌回 204，proposal stale 回 409。/usage 的 DTO 早已在 bundle，差異表第 921 行把它一併寫成未入 bundle。

**原始證據**　apps/server/src/server.ts:194–224、apps/server/src/server.ts:237–269、apps/server/src/server.ts:291–304、apps/server/src/server.ts:354–363、apps/server/src/server.ts:1289–1301、apps/server/src/server.ts:1314–1337、apps/server/src/server.ts:1434–1439、apps/server/src/server.ts:1690–1707、apps/server/src/server.ts:1747–1763、apps/server/src/server.ts:1828–1837、apps/server/src/server.ts:1913–1946、apps/server/src/server.ts:2020–2030、docs/contracts/cog-contracts.v1.schema.json:824–836。

**修正**　逐路由列驗證先後與實際 status/code，區分現行與新規則。舊價表缺失定義可機讀、可重試的未結狀態。保留既有 ErrorCode 集合，將 /usage 所缺列成 HTTP 204 與計帳語義。

### 21. 【應修】沿用 proposal 的 violations.path 與 repair_output 會改變舊錯誤欄含義

**規格位置**　§3 第 101 行、§5.1 第 237–249、269–272 行、§7.1 第 512–532 行。

v1 明訂 path 是指向送來的 proposal 的 JSON Pointer；現在預算會回 /budget/status，而真正 permit 本文沒有 budget。分房也打算把 /starts 的指標塞進同一欄。另以 SCHEMA_INVALID 表示「原檔結構合法但無歷史證據」時，現行 policy 會回 retryable:true、repair_output。舊前端會得到與文字回放／禁止續玩相衝的恢復指示。

**原始證據**　docs/contracts/cog-contracts.v1.schema.json:852–875、docs/contracts/validate.py:246–257、apps/server/src/server.ts:1993–2005、apps/server/src/errors.ts:20–29、apps/server/src/errors.ts:80–90。

**修正**　保留舊 proposal 路徑語義；用新選填的錯誤範圍、請求指標、budget_failure 或 restore_issues 指向實際對象。舊預算 violation 明標相容例外。同時定義還原失敗的 retryable／hint、前端動作與格式錯誤的區別。

### 22. 【應修】硬停恢復、待結算凍鐘與 mock 分帳沒有可驗的協定

**規格位置**　§7.2 第 563–571、675–686 行、§8 第 893 行。

hard_stopped 只從已耗盡的陣列推導；上限上調後即變 false，不能表達「仍待玩家明確恢復」。預留剛好耗盡可用美元／token 時，規格只規範 permit 等結算，沒有定義此時直接 advance 的 tick。現有 scheduler 收到 advance 只把 pending 放回待派列；mock 又有獨立、預設不限的帳。若所有 /advance 都讀同一本付費帳，mock 和離線驗收也可能被凍住。舊前端的 80% 警告包含 token，新 schema 只容 calls 與 usd。

**原始證據**　docs/plan/02-spec-revision.md:195–200、docs/plan/04-roadmap-milestones.md:58、docs/plan/04-roadmap-milestones.md:102、apps/web/src/scheduler.ts:267–279、apps/web/src/app.tsx:218–225、apps/web/src/budget-guard.ts:136–159、apps/server/src/server.ts:1444–1452。

**修正**　分列 exhausted、pending、insufficient_balance 與需玩家恢復的狀態；定義取回最新狀態、必要的持久化及恢復操作，寫明待結算零餘額時 advance 的回應。對 mock／付費模式、清空上限的 UI、tokens 是否在 80% 警告給明確相容政策。測重整、跨分頁、調高上限仍未按恢復及最後一筆收尾。

### 23. 【應修】歷史帳本不能用今天的驗證器及補值當成當時的授權

**規格位置**　§7.2 第 597–609 行、§7.3 第 690–711、778–780 行、§7.4 第 857–859 行。

validateBudgetPermit 先用目前價表執行 priceForModel，再查相同鍵；退役模型的舊許可可能連 replay 都拿不到。上線舊 DB 時 backfillLegacyRates 查的是 row.model 並覆寫四種單價，沒有核對 row.price_table_version 或保存費率來源；已補過的列事後無法僅由正數單價證明原價。舊 settled 列缺 token 時還可能按鏡像涵蓋與否填零或上界。GET 的 BudgetEntry 只有美元與狀態，現有形狀也接受 settled/actual_usd:null 等矛盾組合。

**原始證據**　apps/server/src/server.ts:206–225、apps/server/src/server.ts:1913–1925、apps/server/src/server.ts:1873–1888、apps/server/src/database.ts:554–578、apps/server/src/database.ts:613–635、apps/server/src/database.ts:673–712、apps/server/src/database.ts:1069–1106。

**修正**　區分 wire 語法、歷史資料重播與首次發件資格；按保存的 canonical hash 查舊列，只有新核發才查當前支援名單。歷史單價與 token 加上來源／估值狀態；GET 以向後可讀的欄位呈現無法核對的費率，驗 state/actual、variant/parent 配對及舊 settlement 200 快照重播。

### 24. 【應修】同一局有私有快照，不代表舊欄位都有可信的值

**規格位置**　§5.1 第 215、223、255–263 行、§5.2 第 310–351 行、§5.3 第 355–370 行。

savedStateMatchesSnapshot 只比對局別、保存的 world.state_hash、事件長度／鏈頭等；它沒有驗算私有 inFlight、owner、pending 或 factTexts。舊 InFlightAction 的承諾格、rerouteAttempted、最後獨占格均可缺。現行還原只要找到私有在途列就整列複製，舊寫者或曾經近似匯入的狀態有機會被包裝為「精確」側錄。新鮮動作甚至會將起始位置直接記為 lastExclusivePosition，沒有驗其當時是否真為獨占。

**原始證據**　apps/server/src/server.ts:818–825、apps/server/src/server.ts:920–926、packages/engine/src/types.ts:40–64、packages/engine/src/apply.ts:481–497、packages/engine/src/advance.ts:769–785、packages/engine/src/advance.ts:238–251。

**修正**　逐欄驗明資料版本、來源與存在性，分開未知、已知空集合、已知 null 與 false。舊 owner 只從可辨識的同版初始物主與原規則重建，不能靠已近似匯入的私有列證明。對缺欄私有舊檔、曾被匯入再存出的檔做相同的不可還原測試。

### 25. 【應修】用於還原的數個線上事件 payload 仍沒有型別

**規格位置**　§5.1 第 221 行、§5.2 第 310–351 行、§6.2 第 436 行、差異表第 918–923 行。

除 action_completed 外，伺服器還依環境事件 kind、destination、end_tick 及 fallback 的 trigger_reason 還原。引擎實際寫出 movement_timing、path_rerouted、movement_waited 的 position/path/destination/end_tick/ticks_per_tile；包裹事件有 template_id、location_id 與選填 phase；action_interrupted 有位置資料及依分支出現的 reason；decision_fallback 有 reason、trigger_reason、trigger_not_before_tick。item_transferred 和 knowledge_gained 的 from_id/to_id、fact_id/via 也靠自由物件傳遞。現有事件名稱雖在 enum，這些 body 欄位都未受該事件類型的 schema 驗證。

**原始證據**　docs/contracts/cog-contracts.v1.schema.json:660–666、docs/contracts/cog-contracts.v1.schema.json:730–744、apps/server/src/server.ts:796–802、apps/server/src/server.ts:999–1009、apps/server/src/server.ts:1068–1075、packages/engine/src/advance.ts:139–149、packages/engine/src/advance.ts:215–225、packages/engine/src/advance.ts:353–363、packages/engine/src/advance.ts:478–485、packages/engine/src/advance.ts:614–623、packages/engine/src/advance.ts:730–744、packages/engine/src/advance.ts:882–889、packages/engine/src/advance.ts:985–995、packages/engine/src/apply.ts:95–106、packages/engine/src/apply.ts:325–333、packages/engine/src/fallback.ts:87–101。

**修正**　在差異清單列出每種已使用的 body，區分歷史開放讀取、新寫者格式與跨事件語義驗證。把舊編碼未記錄「為何改道」明列不可從 kind 推出，不得為通過新驗證而改寫舊鏈。

### 26. 【應修】驗證順序、數值比較與帳本界線需要更精確

**規格位置**　§7.3 第 690、778–780 行、§7.4 第 857 行、§7.5 第 876–878 行。

第 690 行稱客戶端 token 數「供核對」，實作只檢範圍並把兩數納入 hash，完全不比授權數值。第 780 行的「不合法父子關係 409」限於語法合法後的 DB 查詢；初次帶非空父 ID、截斷缺父 ID 或格式錯誤先回 422。/usage 又接受無上界的非負整數，JavaScript、SQLite 及乘費率的整數精度並不等同於 JSON Schema 的任意精度整數。第 684 行所述 import 開獨立帳還會套用預設上限，包括舊局較低的自訂上限或已硬停的局。

**原始證據**　apps/server/src/server.ts:207–234、apps/server/src/server.ts:1937–1969、apps/server/test/server.test.ts:2749–2766、apps/server/src/database.ts:899–915、docs/contracts/cog-contracts.v1.schema.json:824–835、apps/server/src/server.ts:366–371、apps/server/src/database.ts:747–772、apps/server/src/database.ts:1368–1375。

**修正**　分開寫 wire 422、符合語法但不能接受的 409，以及 replay 前仍會跑的驗證。為舊累計量定義可精確處理的整數域及超界處置，測最大安全值與費率乘積；若收窄既有輸入要分類相容性。明示單局上限不跨 import，測原局仍可晚結、新局不能結原鍵、重新匯入會得到新預算，由發起新局的介面揭露。

### 27. 【應修】合法長局可匯出卻無法經原端點匯入

**規格位置**　§3.1 第 113–135、191–197 行、§6.2 第 404–423 行、§7.1 第 512 行。

每個決策再存一份含事件與變更集的 CommitResult，另加完整 steps/checks。這些陣列與原 events 沒有總大小限制。web 把整檔當成單一 JSON POST；server 用 Fastify 的預設 bodyLimit（1 MiB）。超過限制會在進入 SaveSnapshot 驗證前遭 parser 拒絕；現行 error handler 只特判 400 與無效 JSON，其餘框架錯誤會映為 500 INTERNAL。

**原始證據**　docs/contracts/cog-contracts.v1.schema.json:756–781、docs/contracts/cog-contracts.v1.schema.json:911–915、apps/web/src/api.ts:206–211、apps/server/src/server.ts:1261–1262、apps/server/src/server.ts:1368–1395、apps/server/src/server.ts:1849–1855、package-lock.json:1615–1618；鎖定 Fastify 套件 docs/Reference/Server.md:295–300、lib/content-type-parser.js:251–258。

**修正**　規定可攜檔的容量與傳輸方式，使支援範圍內的匯出檔必能完整匯回；長局可用索引重用已保存的事件。對超限建立明確的 HTTP 狀態與錯誤呈現，加入接近與超過上限的舊檔及 1.1 往返測試。

### 28. 【應修】Python 與引擎的 canonical JSON 對合法小數並不相同

**規格位置**　§2 第 47–49 行、§4 第 209–211 行、§7.2 第 675–686 行、§8 第 890 行。

validate.py 對既有樣本明訂只靠整數、ASCII 鍵等條件來近似 JCS；引擎使用 JavaScript 的數字序列化。合法 ticks_per_tile 可是 1e-7，會進入 movement 事件；Python 序列化成 1e-07，JS 為 1e-7，同一事件即有不同鏈頭。擴展預算驗例時 Python round 的平手取偶也與上限轉換 Math.round 不同，0.0000000005 美元是最小反例。

**原始證據**　docs/contracts/validate.py:47–65、packages/engine/src/hash.ts:152–167、docs/contracts/cog-contracts.v1.schema.json:164–169、packages/engine/src/advance.ts:730–740、apps/server/src/server.ts:1896–1901。

**修正**　採與引擎一致的 canonical 實作／測試向量，覆蓋整數外觀的小數、指數與 Unicode 排序。以整數 nanos 定義十進位轉換及平手規則，Python 與 JS 共用正反例；保留原 01–07 位元。

### 29. 【建議】驗例要寫明單一 JSON 實體及檢查層次

**規格位置**　§3.1 第 113、197 行、§5.1 第 306 行、§7.3 第 784 行、§8 第 890 行。

規格把同一檔名用於一組 HTTP 交換、交易前後狀態或需外部歷史的控制，但 DecisionHttpCase、LegacyUsageCase 等是單一封套，validate.py 與套件現有測試也是逐檔對應單一具名定義。以現有方式直接載入一個陣列，會因封套型別錯誤就停下，沒有測到宣稱的冪等或資金不變條件。

**原始證據**　docs/contracts/validate.py:74–84、docs/contracts/validate.py:102–125、docs/contracts/validate.py:207–229、packages/contracts/test/examples.test.ts:11–35。

**修正**　為每個 fixture 定義 manifest，列出實體、DTO、預期 schema 結果、所需先前狀態、預期 HTTP／語義結果；原始 rs_core.1 樣本與獨立旁證分開載入。結構合法但資料不足應通過 schema，再於還原層得到指名診斷。

### 30. 【應修】回放的新前提和原 v1 對事件的承諾仍矛盾

**規格位置**　§1 第 7–16 行、§2 第 47 行、§3.1 第 124–145 行、§4 第 201–211 行。

既有 CommittedEvent 說 WorldState = fold(events)，SaveSnapshot.events 也說回放折疊全事件；提案實際要求初態與按交易分批的操作。引擎在有實際 ticks 的 batch 一開始就加版，時鐘和需求可變而該批沒有事件。validate.py:215–225 只核對範例 03／04 的一次提交，無法支持通用逐版回放。接受舊格式、能核對歷史鏈及能重建每版狀態，需要分別給出判準。

**原始證據**　docs/contracts/cog-contracts.v1.schema.json:718–721、docs/contracts/cog-contracts.v1.schema.json:913–915、docs/contracts/validate.py:207–225、packages/engine/src/advance.ts:805–823、packages/engine/src/advance.ts:1023–1035、packages/engine/src/mutations.ts:30–45、docs/p2/state-version-note.md:9–20。

**修正**　修訂兩處 description，明訂歷史 v1 的事件可證明何事，新增 trace 才提供的保證及獨立摘要的來源。保留每個 world batch 一版與測試專用 world_hash。若要撤銷對舊消費端既已承諾的事件單獨重建能力，應明列語義變更／版本決策，不能只標成新增選填欄。

## 阻擋項目

- 第 1 項　嚴格 Ajv 編譯失敗
- 第 2 項　憑證欄位檢查失敗
- 第 3 項　舊完成事件被新 schema 拒收
- 第 4 項　M9 正例的 seed 無法建局
- 第 5 項　舊可攜檔缺少指定的決策結果
- 第 6 項　時間線切點、租約與發件順序無法銜接
- 第 7 項　匯入遺失動態文字及承諾目的房
- 第 8 項　舊累計與結算交錯造成少計
- 第 9 項　最高費用與實際送件未綁定
- 第 10 項　分頁接手與晚到結算缺逐筆關聯

VERDICT: REVISE
