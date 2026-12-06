# M7 前 cog.v1 修訂規格｜QA 審查

審查基準為指定快照 `2870695`。以下行號均指該快照。本次以原始碼、測試斷言與驗收文件交叉核對，未執行測試。下列測例是要求實作者或 M7 補交的證據。

就條文本身，未發現規格推翻 `docs/plan/README.md:38–47` 的六項裁決或裁決 (C)。待結算、204、娛樂完成與分段等價的缺口在驗法。規格 §7.4 行 857 採局擁有者可晚到結算，確與 `docs/plan/02-spec-revision.md:142` 的雙 epoch 草案有差異；規格行 909 已列為待裁決，執行前須確定使用哪一種權限預期。

1. **阻擋｜舊版規則可被現行規則冒充而通過。** 規格 §2 行 23–49、§3.1 行 191–197、「未查證」行 899。規格要求獨立舊局基準，卻尚無實際舊版產物、取得負責人及缺件時的放行條件。兩個規則鍵目前指向同一還原器；把舊版號抄回匯出檔仍會通過「版本不漂移」。例 07 只有格式用途。依據為 `apps/server/src/server.ts:719–739,1139–1145`、`docs/contracts/examples/07-save-snapshot.json:7–14,705`、`docs/plan/04-roadmap-milestones.md:79–80,100`。
   
   **修正**　由 QA 在更動 reader 前封存可追溯的舊寫者版本、開局輸入、原交易帶，以及舊執行時獨立擷取的每版摘要。挑一段新舊規則產生不同結果的歷史，包含無事件但有加版的一批。在 `tests/acceptance/src/p1.spec.ts` 從乾淨頁匯入，斷言實際比較的版號集合恰等於清單、每版摘要及正確場景版本吻合。故意改派目前規則須在預定版失敗。另將「只改事件並重算鏈」的首個事件差異，與「改中途轉移輸入」的首個世界摘要差異分開斷言。若拿不到舊寫者或獨立摘要，#6 舊局逐版項保留未通過。

2. **阻擋｜三種「無法完整還原」尚無一致的公開入口驗收。** 規格 §5.1 行 219–223、269–275、306，§5.2 行 349–351，§5.3 行 368–370。計畫的模稜例指定 Python 核診斷；路徑的越界、錯 ID、翻旗標測到的是壞資料；物品的缺列可能在 1.1 完整性檢查便遭拒。三者都可能在真實舊檔仍默認空佇列、末態占位或 null 時亮綠燈。現有計畫正例用當前寫者匯出再匯入；同局又可直接取私有狀態。依據為 `docs/plan/04-roadmap-milestones.md:83–87`、`apps/server/src/server.ts:1054–1065,1153–1155,1209–1223,1831–1837,1849–1855`、`apps/server/test/server.test.ts:1545–1574`。
   
   **修正**　在 `apps/server/test/server.test.ts` 及 `tests/acceptance/src/p1.spec.ts` 用三份通過舊 schema、原鏈和末態摘要的檔，分別只讓完成時意圖、路徑承諾、物主來源不可判定；匯入環境不得持有原局私有資料。逐案驗 HTTP 422、`SCHEMA_INVALID`、對應的 `PLAN_EVIDENCE_MISSING / PATH_EVIDENCE_MISSING / OWNER_EVIDENCE_MISSING` 及可定位的事件、角色或物品；前端可看原文、無可推進新局，run/save 筆數不增。同局沒有足夠私有資料時，拒載前後比原局版號、鏈頭、待決與帳目。有可信證據時，同一入口必須成功。計畫正例另用真正無旗標的 `rs_core.1`，預先釘死 actor、reason、完成事件 ID、到期 tick；已消耗或已回話為零筆，無人回話到期恰一次，向 `/decisions` 取到對應起因。

3. **阻擋｜「已避障但無路」的反例不能證明旗標真的還原了。** 規格 §5.2 行 310、349–351。避障找不到路也會置旗，只有找到路才發 `path_rerouted`；如果續玩仍然無路，清掉旗標再試一次也看不到事件。現有測試手填改道事件和 true，匯入後只查欄位就結束。依據為 `packages/engine/src/advance.ts:313–323,415–429`、`apps/server/test/server.test.ts:1622–1640,1688–1695,1715–1732`、`docs/plan/04-roadmap-milestones.md:85–87`。
   
   **修正**　在 `packages/engine/test/movement.test.ts` 和 `apps/server/test/server.test.ts` 設兩個可分辨的切點。讓位改道後，有人走進承諾時空出的前方格且有側路，原局下一次必出現指定 actor、tick、因果 ID 的改道。另一局先確實避障失敗，存後再遇有側路的新障礙；正確旗標抑制第二次嘗試，單獨清掉旗標即多出一筆。另單獨將承諾時格集合換成存檔時集合，第一案必少一筆。兩路以相同提交切法推過該 tick，只正規化匯入的局別，比全部後續事件、每版摘要與預留。

4. **應修｜物主測試缺少能排除「兩邊都沒產生秘密」的前提。** 規格 §5.3 行 353–370。偷吃只有在開始時有別的物主、無旁人目擊且食用者尚不知秘密時才寫知識；只比較原局與匯入局可能得到兩份空清單。既存的無主測例使用同局私有備份。依據為 `packages/engine/src/sample.ts:187–191`、`packages/engine/src/apply.ts:413–415`、`packages/engine/src/advance.ts:604–631`、`apps/server/test/server.test.ts:1257–1297`。
   
   **修正**　在 `apps/server/test/server.test.ts` 走可攜匯入，先驗冰箱布丁原物主文文，再於另一角色持有、即將吃完時封存，逐欄驗原物主、開始物主及當前 holder。讓該角色獨處且未知秘密，完成後斷言 holder 為 consumed、恰一筆 `knowledge_gained` 指向該完成事件，雙路逐事件相符。再以角色持有的已知無主物品驗兩個 owner 都是明確 null 且不生秘密；對無證據舊物品驗第 2 項的拒載。保留同局 null 修正的 M6 歸屬。

5. **應修｜四種分房拒絕已有規劃，部分指派的 201 缺少可辨認的補位結果。** 規格 §3 行 101–103、「需要主持人裁決」行 906。若忽略部分指派仍可能成功建局；若先照舊開局再搬人，首房容量不足會過早失敗。現行白名單也會對所有含 starts 的請求一律拒收。依據為 `apps/server/src/server.ts:173–187,504–519,1397–1411`、`docs/plan/04-roadmap-milestones.md:81,101`。
   
   **修正**　在 `apps/server/test/server.test.ts` 固定房間、阻擋格與 profiles 順序。從同一合法母例各製造未知房、局外角色、一人兩房、兩人同臥室；各驗 422、`FIELD_COMBINATION`、出錯列的 pointer 及無建局。部分指派讓後順位角色指定前順位者的預設臥室，預先列出全員預期房間與座標；另測首房格數少於人數但全圖足以補位、同公共房不同格、省略 starts 保留舊結果。在 `tests/acceptance/src/p1.spec.ts` 以 HTTP 建局，移動後冷匯入比對 `initial_starts` 與事件零的實際位置。將部分指派的建議選項定案後交給 contracts。

6. **應修｜裁決 (C) 的第四路仍可能只測記憶體複製。** 規格 §4 行 199–211、§8 行 885、894。版號維持每個已提交 batch 加一，十二欄的 `world_hash` 僅供測試，與裁決一致。缺口是引用的引擎四路測試對完整 `EngineState` 做 JSON 往返，繞過真實讀檔時的失效租約與待決重建。依據為 `docs/p2/state-version-note.md:9–21`、`packages/engine/test/m6e.test.ts:864–899`、`apps/server/src/database.ts:1304–1322,1340–1345`。
   
   **修正**　在 `apps/server/test/server.test.ts` 對同切法設不中斷與原局 HTTP save/load 對照，讓切點確實有待決／占位。四路各自驗每批 +1、批內事件版號、各自完整鏈與逐版摘要；跨切法只略過事件頂層版號，同切法存讀則比完整事件、鏈頭與原摘要。在 `tests/acceptance/src/p1.spec.ts` 指定鏡頭和三種播放速度的同 tick 檢查。讓還原器漏一筆待決時，此測試必須失敗，即使公開世界摘要仍相同。

7. **阻擋｜草案仍無法用一次 M7 遊玩證明預扣約束到每一通實際 POST。** 規格 §7.3 行 778–784、§8 行 893–894、「未查證」行 900。兩個 HTTP 核發結果可證明帳本原子性，無法發現另一分頁拿到重送結果仍送件、或 provider 在同一布林許可下多送一次。現有 adapter 的許可回呼無參數且可省略，截斷會改寫請求並將輸出加倍；既有跨頁接手與競逐測例都只走遊戲端。依據為 `packages/provider-anthropic/src/provider.ts:111–130,179–187`、`packages/provider-anthropic/src/request.ts:144–165`、`apps/server/test/server.test.ts:2307–2353,2634–2653`、`docs/plan/05-verification-and-risks.md:56–61`。
   
   **修正**　指定 `packages/provider-anthropic/test/provider.test.ts` 驗普通、關鍵、格式修復、截斷加倍的最終請求與授權上界；刻意給過小上界或 `dispatch_authorized:false`，傳輸次數必為零。`tests/acceptance/src/acceptance-9.spec.ts` 用同一玩家兩個真正頁面、真排程器與攔截端點，記錄每次核准、POST、結算的順序，逐筆配對。相同 key 同本文重送只占一列且不重送 POST，異本文 409；截斷另取新 key，含父 ID，未獲下一張許可不能發第二通。分開驗同一有效 epoch 下兩請求競最後餘額，及接手後舊 epoch 被拒；只遇到局鎖 423 不能算通過預算競逐。許可回應若根本沒抵達瀏覽器，該次 POST 應為零。在 `acceptance-2.spec.ts` 也要求預扣、結算兩路各確實被擷取過才判探針零命中（既有傳輸正控制見 `tests/acceptance/src/acceptance-2.spec.ts:181–210`）。

8. **應修｜80% 與 100% 的具名測例只在少數維度抵達玩家畫面。** 規格 §7.2 行 675–686。已有 4/5/6 次、單維及多維硬停、最後一通可結算的要求。仍可只讓後端 JSON 正確，前端美元永不警告、同時耗盡只列一項，或靠本來就存在的決策屏障凍鐘。現有五次測例查 mock 計數；實際攔截 POST 的案例只驗 402。依據為 `tests/acceptance/src/acceptance-9.spec.ts:53–61,77–96`、`apps/server/src/server.ts:1472–1492`、`docs/plan/05-verification-and-risks.md:60–62`。
   
   **修正**　在 `tests/acceptance/src/acceptance-9.spec.ts` 分別跨 479→480、US$0.40 前一個 nano→正好到線，另一額度充足。驗線下無警告、到線兩種餘額皆可見；同一組戲劇輸入含 `perceived_event` 與合法修復，在警告前後順序、送件速率與推進不變。分驗 600 次先到、US$0.50 先到、兩者同時、token 單獨先到，核對畫面及 `exhausted_limits` 的精確集合。在原可推進的狀態按單步並直接打 advance，須回 `stopped_by:"budget"`、原 tick/版/摘要、空事件；實際 POST 無增量，存檔及回放播放頭仍可操作。

9. **阻擋｜讀舊存檔必須發生在用量仍未知的時候。** 規格 §7.2 行 684、§7.4 行 855–859。規格點到重整、晚到結算與原局 load；引用的 server 測試先證實重啟保留 hold，接著已取得實數並結清，最後才讀舊檔。只在 load 清掉 `usage_unknown` 的實作可通過這個順序，違反主持人裁決 2。依據為 `apps/server/test/server.test.ts:2366–2377,2392–2425,2436–2452,2480–2487`、`docs/plan/README.md:43`。
   
   **修正**　在 `apps/server/test/server.test.ts` 與 `tests/acceptance/src/acceptance-9.spec.ts` 固定順序為先存檔、核准並實送一通、缺 usage、重整、同局 load 到核發前、分頁接手、最後才補實數。每一步查同一 request ID、一次 calls、全額 reserved 美元與 token、`actual_usd:null`、可用額及「待結算」；餘額只夠一通時中途再索取應為零 POST。依 §7.4 採用的 owner-only 方案，原頁晚到的實數只釋放一次差額，同 key 同本文再送不改帳。可攜匯入另建帳，不可用來代替這一項。

10. **應修｜「證實未送出」只有拒絕退款的反例。** 規格 §7.3 行 778–784、「需要主持人裁決」行 909。現行協定在同一交易落盤即視為已授權，假 abort 或失落 200 不能退款；交易未提交的 rollback 也沒有一張已核發的許可可撤。原要求限定可撤銷的條件，未指定公開 cancel 路由。依據為 `docs/p2/m6-brief.md:25–26`、`docs/plan/05-verification-and-risks.md:61`、`apps/server/src/database.ts:936–958,974–984`。
   
   **修正**　在 `apps/server/test/server.test.ts` 沿用行 770–803 的交易故障注入手法，令核發交易在 commit 前失敗，驗無授權回應、無帳列、三種餘額不變，同 key 重試僅成功一次；對照 commit 後遺失回應仍保留全額。在裁決與測試表標明這測的是核發失敗回滾。若選擇支援撤銷已預留未授權的許可，再為該狀態增設正例：撤銷與取得送件權並行只能一方成功、只退款一次、已授權者不能退款。

11. **阻擋｜舊費率遷移的既有測試要求與修訂相反的結果。** 規格 §7.4 行 857–859、§7.5 行 876–878、差異清單行 922。現行回填只以 model 查價。測試故意把版本改成 `legacy-private-table` 再降級，升級後要求固定四個單價且結算 200。照原斷言跑綠不能證明「無從查證則保留未結」；照新規則修，既有斷言反會失敗。依據為 `apps/server/src/database.ts:613–635`、`apps/server/src/server.ts:354–363`、`apps/server/test/server.test.ts:3081–3107,3125–3149`。
    
    **修正**　在同一 `apps/server/test/server.test.ts` 將舊遷移案例拆成有歷史價表、已有釘價、兩者皆缺三案。有價表者用與現價不同的預期金額，已釘價者改預設價也不漂移；缺價者即使收到四種 token 仍顯示缺哪版、保留 hold，第二次重啟也不改帳。補定該情況的 GET 與 settlement 回應，替換衝突的舊預期並保留重啟／只遷移一次的覆蓋。另在未結期間送較高、較低及省略快取欄的舊 `/usage`，驗 204 的實際空本文、累計單調、原 request 未被結清或再次計入。

12. **應修｜決策歷史匯入後的發件次序可能撞號。** 規格 §3.1 行 191–197、§6.2 行 402–404、436–438。規格要求整條時間線的 `order` 唯一，又保留不同 origin 的分段；現有新局從本局 decisions 表的最大值產號，匯入只寫事件、記憶與存檔。單驗「舊租約沒有復活」無法抓到匯入後第一個新決策重用 1，或前綴決策被漏匯。依據為 `apps/server/src/database.ts:1113–1118,1368–1385`、`apps/server/src/server.ts:1609–1619`、`docs/p2/m6-brief.md:25–27`。
    
    **修正**　定義跨段 order 的唯一範圍。若沿用全時間線唯一，匯入時恢復發件序號上界，另存已結案歷史而不重開舊租約。在 `apps/server/test/server.test.ts` 走兩租約同 tick 發件、反序結案、匯入、再結一輪、續存、再匯入；驗每筆 actor、起因、原 order、結果事件及新 order，並驗同局回溯不含捨棄分支。在 `p1.spec.ts` 重演兩個 origin，核各段原 digest、事件 ID 與交界前後每版摘要；同局在開放租約時讀回，也須記錄撤約及重新排入起因這個同版操作。

13. **應修｜204 和娛樂完成事件仍有「格式正確、遊戲行為錯誤」的驗法。** 規格 §6.1 行 394–398、§6.3 行 462–494。無工作封套不能證明線上 204 為零位元組；若整局從未成功派工，零送件也一定成立。娛樂測試以事件自己宣告的降幅乘十驗耐受；寫者和重建器同時誤用標稱降幅仍可一致。兩個娛樂欄一起漏掉也能通過配對約束。依據為 `docs/plan/README.md:44–45`、`docs/plan/05-verification-and-risks.md:43,50,120`、`apps/web/src/api.ts:60–77`、`packages/engine/test/m6e.test.ts:673–683`。
    
    **修正**　在 `apps/server/test/server.test.ts` 斷言實際 204 body 長度為零、無新增租約／預扣，硬停且無工作仍回 204；同一觀測器在有合法到期戲劇時能看到 201。在 `tests/acceptance/src/acceptance-1.spec.ts` 從已提交事件追回一次實際派工，再量安靜段的零增量。在 `packages/engine/test/m6e.test.ts` 固定完成前 fun 小於標稱收益及恰為零兩例，從權威數值預算出唯一降幅，核對版本字面值、娛樂種類、實降與獨立預期的耐受；對新寫者刪掉 marker 或同刪兩欄應失敗，舊無標記例照收。

14. **建議｜把工作樹交接落到可執行的前置條件。** 規格 §8 行 882–894、「需要主持人裁決」行 906–910。contracts 先合、一套件一位寫入者、等待 M6-W 交還 web 的順序可行。表內「engine 與 QA」都可能碰引擎測試，provider 尚列為視需要才接；部分指派、還原失敗及許可狀態的選項卻會改變第一個 contracts PR 的正反例。依據為 `docs/p2/m6-brief.md:9,23–31`、`docs/plan/04-roadmap-milestones.md:22–25,54–58,93`、`docs/plan/05-verification-and-risks.md:114–120`。
    
    **修正**　先由主持人決定會改 DTO 或成功／拒絕結果的選項，QA 同時封存獨立舊局與預期差異。contracts 寫入者獨占文件、產物及套件測試；從同一契約提交，在引擎介面定稿後讓 engine、server、provider 各自開工，web 待 M6-W 交還。套件測試由各包作者修改，QA 審斷言並在 M5 交還後獨占 `tests/acceptance`。同一候選 SHA 留契約、型別、單元與完整時長 Playwright 的各別結果；缺第 1 項舊局資料或第 7 項傳輸證據時，明列未過的出口。

15. **應修｜1.1 必備欄與角色版本尚缺逐欄反例，畫面也可能繼續讀內建資料。** 規格 §1 行 7–16、§2 行 45–49、§8 行 890。單改卡版索引只能測出那一種錯配；只驗圖能載入，也無法發現舞台或回放沿用舊角色。既有契約測例枚舉 01–07，既有舞台測例硬編三名內建角色的座標。依據為 `docs/contracts/cog-contracts.v1.schema.json:888–915`、`docs/contracts/validate.py:102–117`、`packages/contracts/test/examples.test.ts:11–32,45–54`、`tests/acceptance/src/p1.spec.ts:134–146`、`docs/plan/04-roadmap-milestones.md:100–101`。
    
    **修正**　在 `packages/contracts/test/examples.test.ts` 與 `docs/contracts/validate.py` 從同一完整 1.1 存檔逐一刪必備欄，保留標記，驗指定缺欄；原始未標記 07 仍通過結構驗證。另測世界／場景雙寫值不合、角色卡索引缺鍵及多鍵，分別驗 schema 或匯入語義錯誤。在 `tests/acceptance/src/p1.spec.ts` 用相同世界和場景 ID、不同世界內容及兩名非內建角色，對照封存卡上的名字、初始房格、逐字台詞與實際舞台泡泡；同頁與冷匯入各完整播放並 seek 一次，從已提交發話反查畫面，攔截端點的 POST 增量須為零。如此即使摘要正確，配錯圖、讀錯卡或少畫一句也會失敗。

VERDICT: REVISE

阻擋項目：1 舊版逐版獨立基準、2 三種不可還原的端到端診斷、3 避障反例的可辨識結果、7 預扣與實際送件配對、9 待結算期間的同局讀檔、11 舊費率遷移斷言衝突。
