# 觀察屋｜個性零呼叫：cog.v1 契約修訂草案（1.2）

修訂：第 2 版（2026-12-08）。第 1 版送三位顧問審契約形狀，三位都同意進入實作並列出修訂；主持人裁定照十項一致修訂改寫後實作（契約 → 引擎 → 內容）。開場鉤的謎底部分**待如願裁決**（第 2.4 節）。顧問原文在 PC 的 `cog-advisors/2026-12-08-persona/`。

**依據**　AI 介入顧問會議共識（2026-12-06）的 D2′（每人行為參數）、D3″（日常小反應庫）、D4′ 的開場鉤、D26 實作順序第 1 點、D27 契約安排、D28″ 驗收；原文在 PC 的 `cog-advisors/2026-12-06-ai-intervention/consensus.md`。主持人 2026-12-08 核可的範圍：手寫的每人參數、`ambient_line`、小反應庫、開場鉤，全程 0 次模型呼叫；目標盲配 ≥80%、活動分布兩兩 JS 散度 ≥0.1。開局生成（M9）、說書人（P3 之後）、`run_setup` 的生成出處欄位與 `storyteller_plan` 都不在本案。

**提案基準**　整合分支 `claude/project-thread-o34b9u` @ `185e36c`，現行規則版本 `rs_m6.3`（`packages/engine/src/rulesets.ts:1`）。以下欄位名、數值與演算法都是本案提議（推論），標「現行」者是讀碼結果。

## 1　相容方向

- 次修訂 **1.2**：保留 `schema_version: "cog.v1"`，新存檔 `versions.contract_revision` 寫 `"1.2"`。全部新增欄位都是**選填**；缺欄位等於現行行為。
- 新行為只在新規則版本 **`rs_m7.1`** 生效。`rs_core.1`、`rs_m6.1`、`rs_m6.2`、`rs_m6.3` 的局即使帶著本案欄位，也照原規則推進與回放；M7 #6 的 6,375 筆逐版摘要必須全部不變。
- 舊讀者讀不到封閉物件的新欄位，所以先升讀者：1.2 讀者讀新舊存檔，1.1 以下的存檔照舊讀法。
- `RULESETS` 明列保留 `rs_m6.3`；只有新建局預設 `rs_m7.1`。舊規則版本的局即使帶著參數包也略過，不把空包、空冷卻或任何新欄位補進狀態或雜湊；點頭等既有文字只在 `rs_m7.1` 改，否則會改到事件鏈。
- `validate.py` 現行約第 713 行遇到非 1.1 的修訂會跳過語義檢查；1.2 必須沿用 1.1 的全部語義檢查，再加本案的檢查。
- 本案不改資料庫 schema：新資料放在既有的 `state_json`（引擎狀態）與存檔 JSON 裡。

## 2　新增的定義（併入 `$defs`）

### 2.1　`PersonaParams`：每人 11 項行為參數（D2′）

D2′ 列的項目共 11 項（作息偏移、四項需求權重、三類娛樂偏好、愛熱鬧／愛獨處、娛樂膩的快慢、招呼方式）。除招呼方式外都是 −2 到 +2 的整數序數，由規則表換算。

```json
"PersonaLevel": { "type": "integer", "minimum": -2, "maximum": 2 },
"PersonaParams": {
  "type": "object", "additionalProperties": false,
  "required": ["schedule_shift", "need_weight", "entertainment_pref", "sociability", "boredom_rate", "greeting_style"],
  "properties": {
    "schedule_shift": { "$ref": "#/$defs/PersonaLevel" },
    "need_weight": { "type": "object", "additionalProperties": false,
      "required": ["hunger", "energy", "social", "fun"],
      "properties": { "hunger": {"$ref": "#/$defs/PersonaLevel"}, "energy": {"$ref": "#/$defs/PersonaLevel"},
                      "social": {"$ref": "#/$defs/PersonaLevel"}, "fun": {"$ref": "#/$defs/PersonaLevel"} } },
    "entertainment_pref": { "type": "object", "additionalProperties": false,
      "required": ["watch_tv", "desk_work", "watch_rain"],
      "properties": { "watch_tv": {"$ref": "#/$defs/PersonaLevel"}, "desk_work": {"$ref": "#/$defs/PersonaLevel"},
                      "watch_rain": {"$ref": "#/$defs/PersonaLevel"} } },
    "sociability": { "$ref": "#/$defs/PersonaLevel" },
    "boredom_rate": { "$ref": "#/$defs/PersonaLevel" },
    "greeting_style": { "type": "string", "enum": ["nod", "wave", "verbal", "glance", "none"] }
  }
}
```

**換算表**（隨 `rs_m7.1` 封存在引擎，不進存檔）：
- 倍率：−2→0.6、−1→0.8、0→1.0、+1→1.25、+2→1.5（D2′ 的「±2 約 0.6／1.5」）。
- `schedule_shift`：−2→−120、−1→−60、0→0、+1→+60、+2→+120 遊戲分鐘。

**接到選擇器的位置**（現行 `packages/engine/src/routine-selector.ts:200–245`）：
- `schedule_shift`：**正值是夜貓（晚睡晚起），負值是早鳥**（2026-12-08 主持人裁定）。`scheduleWeight` 判斷時段時用「目前分鐘 − 偏移分鐘」：+120 的人在實際 23:00 照 21:00 的時段權重行動，所以睡得較晚、起得較晚。
- `need_weight.<need>`：乘在該需求的時段權重上。
- `entertainment_pref.<kind>`：乘在該娛樂種類對 `fun` 的權重上。
- `sociability`：**不**再乘 `social` 需求（那由 `need_weight.social` 負責）。只對「目的地所在區有其他醒著角色」的候選調分一次：分數乘上該級倍率（−2 乘 0.6、+2 乘 1.5）。愛獨處者因此在人多處的分數變低，不會反而偏向人群（第 1 版的除法會造成這個錯誤）。
- `boredom_rate`：乘在娛樂耐受的累積量 `ENTERTAINMENT_GAIN_PER_FUN_POINT` 上（`entertainment.ts:15`）。
- `greeting_style`：決定擦身與打招呼時的模板句（現行只有「點了點頭」，`advance.ts:786–812`）。
- **不動**：需求增長率；睡眠保護、需求 >85 的緊急順序、可達性、占用、娛樂耐受排除與恢復的門檻。倍率只改 `normalScore` 的比較與耐受累積。
- **取整時點**：每個倍率乘完立即以 `Math.trunc` 取整，順序固定為「時段權重 × 需求倍率 × 娛樂倍率」→ 加總 → 個人物件 ×1.25 → 社交倍率。娛樂耐受的即時累積與從事件重建耐受（`rebuildEntertainmentTolerance`）共用同一個函式，確保讀檔後一致。

### 2.2　`ReactionLibrary`：每人 9 格 30 句（D3″）

```json
"ReactionLine": { "type": "object", "additionalProperties": false, "required": ["line_id", "text"],
  "properties": { "line_id": { "type": "string", "pattern": "^rl_[a-z0-9_]{1,40}$" },
                  "text": { "type": "string", "minLength": 1, "maxLength": 40 } } },
"ReactionLibrary": { "type": "object", "additionalProperties": false,
  "required": ["brush_past_stranger", "brush_past_familiar", "same_table_stranger", "same_table_familiar",
               "greeted_stranger", "greeted_familiar", "someone_left", "came_home", "alone"],
  "properties": {
    "brush_past_stranger": { "type": "array", "items": {"$ref": "#/$defs/ReactionLine"}, "minItems": 3, "maxItems": 3 },
    "…其餘 7 格同上，各 3 句…": {},
    "alone": { "type": "array", "items": {"$ref": "#/$defs/ReactionLine"}, "minItems": 6, "maxItems": 6 }
  } }
```

- 每句是動作描述，不加引號、不算台詞；模板上限 **20 個 Unicode 碼點**（`maxLength: 40` 只是 UTF-16 保險上限，真正的 20 由 `validate.py` 與引擎驗證器以碼點數檢查）。只准 `{name}` 一種佔位，不得有其他大括號、引號或換行。包內 `line_id` 不得重複。
- 「生／熟」以**反應者對對方的 `familiarity` ≥60** 判斷，不用好感（內建局小晴與阿哲的熟悉度是 70，好感只有 45／40）；門檻隨 `rs_m7.1` 封存。

### 2.3　`PersonaPack` 與本局封存

```json
"PersonaPack": { "type": "object", "additionalProperties": false,
  "required": ["character_id", "pack_id", "pack_version", "for_profile_version", "params", "reactions"],
  "properties": { "character_id": {"$ref": "#/$defs/CharacterId"},
                  "pack_id": { "type": "string", "pattern": "^pp_[a-z0-9_]{1,40}$" },
                  "pack_version": { "type": "integer", "minimum": 1 },
                  "for_profile_version": { "type": "integer", "minimum": 1 },
                  "params": {"$ref": "#/$defs/PersonaParams"},
                  "reactions": {"$ref": "#/$defs/ReactionLibrary"} } },
"PersonaSetup": { "type": "object", "additionalProperties": false,
  "required": ["setup_version", "packs", "opening_hook", "content_hash"],
  "properties": { "setup_version": { "const": "persona_setup.v1" },
                  "packs": { "type": "array", "items": {"$ref": "#/$defs/PersonaPack"}, "maxItems": 8 },
                  "opening_hook": { "oneOf": [ {"$ref": "#/$defs/OpeningHook"}, {"type": "null"} ] },
                  "content_hash": {"$ref": "#/$defs/Sha256"} } }
```

- 每個角色最多一包；建局與讀檔都核對 `character_id` 存在於本局、`for_profile_version` 等於該角色卡的 `profile_version`；`packs` 與 `content_hash` 必須成對存在。
- 內建三人的手寫參數包放在引擎內容（與 `sample.ts` 同層），以 `(character_id, profile_version)` 對應。建局時若規則版本是 `rs_m7.1`，伺服器把對應的包複製進本局的 `PersonaSetup`，封存在引擎狀態裡，之後不再讀內容檔；角色卡（`CharacterProfile`）不動（D1：本局物件與作者卡分開）。
- `content_hash` 是以既有的正規 JSON（`canonicalJson`）對 `{packs, opening_hook}` 算的 SHA-256；`SaveSnapshot` 選填 `persona_setup`，`versions` 選填 `persona_setup_hash`。讀檔、匯入時重算比對，不符回 422。
- 沒有對應包的角色（匯入角色、M9 前）照現行行為，不出小反應。

### 2.4　`OpeningHook`：開場鉤（D4′ 的子集）

```json
"OpeningHook": { "type": "object", "additionalProperties": false,
  "required": ["template_id", "due_within_ticks"],
  "properties": { "template_id": { "type": "string", "pattern": "^env_[a-z0-9_]{1,40}$" },
                  "due_within_ticks": { "type": "integer", "minimum": 1, "maximum": 30 },
                  "mystery": { "$ref": "#/$defs/OpeningHookMystery" } } },
"OpeningHookMystery": { "type": "object", "additionalProperties": false,
  "description": "保留的擴充點：1.2 寫者不得寫入，validate.py 與伺服器在 1.2 遇到就拒收。日後若採用，只把它改成可寫，不動其他欄位。",
  "required": ["seed_id", "answer_token", "reveal_template_id", "dry_run"],
  "properties": { "seed_id": { "type": "string", "pattern": "^seed_[a-z0-9_]{1,40}$" },
                  "answer_token": { "type": "object", "additionalProperties": false, "required": ["kind", "value"],
                    "properties": { "kind": { "enum": ["owner"] }, "value": {"$ref": "#/$defs/CharacterId"} } },
                  "reveal_template_id": { "type": "string", "pattern": "^env_[a-z0-9_]{1,40}$" },
                  "dry_run": { "type": "object", "additionalProperties": false, "required": ["reachable_by_tick"],
                    "properties": { "reachable_by_tick": {"$ref": "#/$defs/Tick"} } } } }
```

- 只能引用本世界 `event_deck` 已有的範本（內建局提議 `env_package_arrives`）；建局時乾跑確認在 30 遊戲分鐘內開得起來，開不起來就拒絕建局（內建局不會發生）。
- 規則導演 0 呼叫：期限從開局 tick 起算，開局後第一個可行 tick（最遲 `due_within_ticks`）照現行環境事件路徑提交一次；這次提交**取代**該範本原本的排程，不另外重發；冷卻照原 `cooldown_ticks` 從這次算起。是否已出鉤由已提交事件判斷，讀檔、匯入、回放後都不會再發。
- 包裹被角色看見後，會照現行規則經 `perceived_event` 產生戲劇派工。這不算開場鉤自己的呼叫，但驗收時要按起因另列，且同種子的總送件數不得因開場鉤增加。
- **謎底（種子 ID、封存收件人代幣、揭曉牌、建局乾跑）待如願裁決。** 顧問意見分歧（A1、A2 要現在做或由主持人核准延後；A3 接受只做鉤，但不算 D26 完成）。本版先照「只做鉤」實作，並用上面的 `mystery` 保留擴充點：日後採用時只是把保留欄位改成可寫、加對應的引擎規則，屬於加法，不破壞既有契約。

### 2.5　`PayloadActionStarted.ambient_line`（D3″）

```json
"AmbientLine": { "type": "object", "additionalProperties": false,
  "required": ["line_id", "slot", "text"],
  "properties": { "line_id": { "type": "string", "pattern": "^rl_[a-z0-9_]{1,40}$" },
                  "slot": { "type": "string", "enum": ["brush_past_stranger", "…9 格…", "alone"] },
                  "text": { "type": "string", "minLength": 1, "maxLength": 60 } } }
```

- 合入 `PayloadActionStarted.properties`，選填。`text` 存**代入 `{name}` 之後**的成句，回放與紀錄不必再查包。成句**不拼進** `log_text` 或任何角色情境會讀到的文字，只放在 `ambient_line`。
- 不產生 `utterance`、不觸發 `addressed`、不進任何角色的決策情境（D37 的說書人摘要也只用模板句，屬 P3）。
- 選句：`hash(局 seed, character_id, 待提交事件的 seq)` 取格內候選，**不動 `rng_state`**，與行動同次提交。先從「不在最近 5 句內」的候選選；都在最近 5 句內時，才用「上次使用已滿 180 遊戲分鐘」的；都沒有就不帶 `ambient_line`。獨處格只在同區沒有其他醒著角色、開始日常行動時才算，每人每 120 遊戲分鐘至多 1 句。最近 5 句、180 分鐘與 120 分鐘冷卻都**從存點前已提交的事件重建**，不另存狀態。
- 擦身格只在行動路徑確實經過對方所在格（或相鄰格）時才算；在 `rs_m7.1` 下，小反應取代那次的「途中向某人點了點頭」尾句（`advance.ts:786–812`），不疊加。
- 前端以小字顯示在地圖角色旁，停留時間以現實秒計（D3″ 解讀），同時進事件紀錄。

## 3　規則版本 `rs_m7.1`

- `RULESETS` 新增 `rs_m7.1`，`planComplete` 沿用 `rs_m6.3`，另加 `persona`（換算表、生熟門檻、5 句與 180 分鐘、120 分鐘獨處冷卻）。
- **盲配之前採選用（2026-12-08 合併顧問輪三位一致，`cog-advisors/2026-12-08-persona-merge/`）**：`CreateRunRequest` 新增選填 `ruleset_version`（1.2 的一部分，加法修訂），值限伺服器支援的規則版本；伺服器驗值並封存進該局。**省略時用 `rs_m6.3`**，明填 `rs_m7.1` 才開啟本案的個性行為。`rs_m6.3` 以下照舊。D27：「選擇器加個人參數要升 `ruleset_version`」。
- 驗收 1 走正式入口、省略此欄位，斷言實際版本是 `rs_m6.3`；個性另跑 `rs_m7.1` 專項。回滾時只停止開新的 `rs_m7.1` 局，保留 1.2 讀者與 7.1 引擎，已建的 7.1 局可續玩與回放。盲配（05 (e)）過關後再議是否改成預設。
- **個性可辨程度尚未驗證**：JS 門檻未過，由盲配判定（第 5 節、05 (e)）。
- **送件量門檻（合併條件第 5 項，2026-12-08 顧問三輪後三位一致，`cog-advisors/2026-12-08-calls-gate/`；先提交鎖定，再量一次）**：
  - **mock 合併門檻**：預先固定 24 個開局時刻（全天每整點，tick 0、60、…、1380），同時刻、同種子，`rs_m6.3` 與 `rs_m7.1` 個性＋開場鉤成對各跑 600 tick（引擎層完整排程迴圈、web 的 mock 供應商）。通過條件：個性版 24 組總和 ≤ `rs_m6.3` 24 組總和的 110%，**且**任一組個性版最多比 `rs_m6.3` 多 60 次。逐組列差值與起因。換種子不算新樣本（量測是決定性的）。
  - **直接送件測試**：在供應商入口逐筆計數（含修復重送），每筆對回同角色、合法起因與派工前已提交的來源事件；強制個性參數、小反應、開場鉤實際生效；包裹無人看見時零派工、有人看見時至少一筆可追回；注入一筆無來源或借用無關事件 ID 的送件，測試必須變紅；兩版都沒有包裹計數時不得判相等。
  - **M8 付費門檻**寫在 04 的 M8 段。
  - 先前用單一開局（1080）比的「145 對 137」與 5 個開局的平均比較都不再作為判準；5 個開局成對加總是個性 516 對 `rs_m6.3` 428（+20.6%），只是本門檻量測前的參考。

## 4　範例與驗證

- `docs/contracts/examples/21-persona-setup.json`（三人包與開場鉤）、`22-action-started-ambient.json`；負例：句子 21 字、多一種佔位、序數 3、格內 2 句、開場鉤引用不存在的範本、`content_hash` 不符。`validate.py` 加：字元數、佔位、格數、雜湊重算、開場鉤引用。
- 引擎測試：同一局 `rs_m6.3` 與 `rs_m7.1` 分開跑；`rs_m6.3` 帶包也逐事件與原版相同；小反應選句不動 `rng_state`；重複與冷卻規則；開場鉤 30 分鐘內出現。
- 回放：同一交易邊界下逐筆比對 6,375 筆舊摘要，零差異；`rs_m7.1` 局整批、逐步、不規則分段、中途存讀四路，跨切法時比對世界雜湊、亂數、租約、預留與每個事件（事件只略過頂層 `state_version`），同交易邊界時才逐版比完整 `state_hash`。

## 5　驗收（D28″ 個性部分）

- **盲配 ≥80%**：至少 10 位外部觀眾（由如願另行安排），每人看一份 10 遊戲小時的日常紀錄（保留小反應），紀錄匿名、亂序，遮去成句裡的姓名、專屬房名、桌名與所有 ID，逐人把三人一對一配回角色卡；10 人合計答對 ≥24/30。另提供遮掉小反應的版本，量出辨識有多少來自日常選擇。需要一個匿名紀錄的匯出工具（本案一併做）。
- **JS 散度（2026-12-08 顧問輪定案，`cog-advisors/2026-12-08-js-gate/`）**：
  - **情境**：同一種子 `5f2c9a7e13b40d68`、內建出生格與初始需求，分別在 10:00、14:00、18:00 開局（tick 600、840、1080），各取前 120 遊戲分鐘（2026-12-08 第二輪改訂，見下方「門檻改訂紀錄」）。三局的中性軌跡（逐人活動類別、相對起點、分鐘數）必須兩兩不同，同局重跑必須完全相同；任兩局相同就換鐘點。這驗的是情境覆蓋，不是亂數造成的獨立抽樣。伺服器對內建世界一律用內建開局（18:00），所以三情境在引擎層建局量測。
  - **分類**：固定對照表，不靠名稱比對：三個 `aff_work_*` 合為書桌；個人家具依用途合併（三張床合為睡覺）；移動一類、閒置一類；其餘依 affordance，缺值依動作類型。反例測試：三人全程各睡自己的床時，三對 JS₂ 必須為 0。
  - **計法**：依開始、完成、中斷事件裁切左閉右開的窗，空檔計閒置，每人恰好 120 分鐘；JS₂ 以 2 為底，用未四捨五入的值判門檻。
  - **門檻**：同一情境、同一角色對要同時達到 JS₂ ≥0.10，且比同情境、同角色對的中性值高 ≥0.05；每一對角色至少在三個情境中的兩個通過（合計至少 6 格）。中性組與個性組用同一規則版本 `rs_m7.1`、同一開場鉤與排程，只切換行為參數。0.05 是暫定的最低效果量，之後用盲配（含遮掉小反應的版本）校準。
  - **輸出**：九列（情境、角色對、中性值、個性值、差值、判定）；失敗時印兩組逐人分類分鐘、活動軌跡與貢獻最大的類別。六局共 720 遊戲分鐘，0 次付費呼叫。
  - **中性對照實測（2026-12-08，現行 `rs_m6.3`、18:00 開局、前 120 分鐘）**：小晴–阿哲 0.0948、小晴–文文 0.0045、阿哲–文文 0.0855；若把三張床分成三類，三對全部 ≥0.2，所以分類必須照上表固定。三種子在這段完全相同（開局不用亂數），因此改用三個開局情境。10:00 與 21:00 的中性基線要在引擎層重取。
  - **門檻改訂紀錄（2026-12-08，第二輪顧問三位一致，`cog-advisors/2026-12-08-js-gate-2/`）**：原門檻用 10:00、18:00、21:00。依原門檻實測，阿哲與文文只過一個情境（內容依卡片微調一輪後仍只過一個），**原門檻判定未過，紀錄保留**。改訂的理由是設計，不是這次的結果：本門檻要量清醒時的日常選擇；21:00 開局跨入夜間，22 時起床的精力權重由 45 升到 220，睡覺一旦開始就是 120 tick 不可中斷、期間沒有新的選擇，窗內大段分鐘只反映一次上床。改用 14:00–16:00：午餐加權結束後第一個完整兩小時、早於 17 時的傍晚加權，需求在兩小時內最多被動增加 12，通常輪到日常評分，偏好與同伴倍率才有機會改變首選。選窗時沒有計算任何候選窗口的數值。同時否決三情境合計（會掩蓋單一情境的趨同）與讓作息偏移挪動上床時間（推翻睡眠保護）。21:00 的原結果留作「夜間趨同」的紀錄。
  - **鎖定程序**：本改訂先寫入並提交，之後只量一次（含與不含阿哲的一輪微調各一次），九格兩組值、差值、判定照實記錄；再失敗就照實記錄，不換窗重試。
  - **改訂門檻的實測（2026-12-08，量一次，`codex/persona-engine` 511b4f7，門檻提交 1716399）**：**未過。** 前提檢查就失敗：14:00 與 10:00 兩個情境的中性軌跡完全相同（逐人逐分鐘一致，兩組九格數值也完全相同），所以三個情境只有兩個不同的樣本。原因是這兩個窗口（10:00–12:00、14:00–16:00）都落在用餐、傍晚、夜間加權之外，時段權重完全一樣，而開局不用亂數。第二輪選窗時漏看了 10:00 窗口同樣不含午餐。門檻判定（照原計法）：核可內容下，阿哲–文文在 10:00 與 14:00 都是 0.094（中性 0.249），18:00 是 0.146（中性 0.095，差 +0.051），只過一個情境；依卡片把阿哲 need_weight.social 與 sociability 調回 0 的版本，阿哲–文文 10:00 與 14:00 是 0.279（只比中性高 0.030），18:00 是 0.248（過），也只過一個情境。小晴–阿哲、小晴–文文在兩個版本都過。依鎖定程序照實記錄，不換窗重試；後續由主持人裁決。
- **招呼文字各不相同**；M8 報每人每遊戲日出句次數與同句重複次數。
- **0 呼叫**：建局、小反應、參數、出鉤、回放的直接派工與送件都是 0；開場鉤引起的 `perceived_event` 戲劇派工按起因另列，同種子總送件不得增加（以同種子 mock 對照）。

## 6　內容

內建三人的參數與 30 句由 GPT 起稿，必須合乎各自角色卡（`traits`、`speech_style`、`likes`、`dislikes`、`backstory_facts`）且不洩漏 `secrets`；先給主持人看一人份樣本，核可後才寫全部。

## 7　待決

1. **開場鉤的謎底（待如願）**：見第 2.4 節；本版只做鉤，保留 `mystery` 擴充點。
2. JS 驗收已定案（第 5 節），10:00 與 21:00 的中性基線待引擎層量測。
3. 參數值、句文、地圖小字停留秒數在實作與試玩時定，定版後隨 `rs_m7.1` 與包版本凍結。
