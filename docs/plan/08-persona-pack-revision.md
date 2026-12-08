# 觀察屋｜個性零呼叫：cog.v1 契約修訂草案（1.2）

修訂：草案第 1 版（2026-12-08），送三位顧問審契約形狀，**尚未核准，不得實作**。

**依據**　AI 介入顧問會議共識（2026-12-06）的 D2′（每人行為參數）、D3″（日常小反應庫）、D4′ 的開場鉤、D26 實作順序第 1 點、D27 契約安排、D28″ 驗收；原文在 PC 的 `cog-advisors/2026-12-06-ai-intervention/consensus.md`。主持人 2026-12-08 核可的範圍：手寫的每人參數、`ambient_line`、小反應庫、開場鉤，全程 0 次模型呼叫；目標盲配 ≥80%、活動分布兩兩 JS 散度 ≥0.1。開局生成（M9）、說書人（P3 之後）、`run_setup` 的生成出處欄位與 `storyteller_plan` 都不在本案。

**提案基準**　整合分支 `claude/project-thread-o34b9u` @ `185e36c`，現行規則版本 `rs_m6.3`（`packages/engine/src/rulesets.ts:1`）。以下欄位名、數值與演算法都是本案提議（推論），標「現行」者是讀碼結果。

## 1　相容方向

- 次修訂 **1.2**：保留 `schema_version: "cog.v1"`，新存檔 `versions.contract_revision` 寫 `"1.2"`。全部新增欄位都是**選填**；缺欄位等於現行行為。
- 新行為只在新規則版本 **`rs_m7.1`** 生效。`rs_core.1`、`rs_m6.1`、`rs_m6.2`、`rs_m6.3` 的局即使帶著本案欄位，也照原規則推進與回放；M7 #6 的 6,375 筆逐版摘要必須全部不變。
- 舊讀者讀不到封閉物件的新欄位，所以 1.2 存檔要用 1.2 讀者讀；1.1 以下的存檔照舊讀法。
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
- `schedule_shift`：`scheduleWeight` 判斷時段時用「目前分鐘＋偏移」。
- `need_weight.<need>`：乘在該需求的時段權重上。
- `entertainment_pref.<kind>`：乘在該娛樂種類對 `fun` 的權重上。
- `sociability`：乘在 `social` 需求的權重上；同區有其他醒著角色的候選另乘一次（愛熱鬧）或除一次（愛獨處）。
- `boredom_rate`：乘在娛樂耐受的累積量 `ENTERTAINMENT_GAIN_PER_FUN_POINT` 上（`entertainment.ts:15`）。
- `greeting_style`：決定擦身與打招呼時的模板句（現行只有「點了點頭」，`advance.ts:786–812`）。
- **不動**：需求增長率；睡眠保護、需求 >85 的緊急順序、可達性、占用、娛樂耐受排除與恢復的門檻。倍率只改 `normalScore` 的比較與耐受累積，乘完取整數，維持決定性。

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

- 每句是動作描述，不加引號、不算台詞；以字元計 ≤20 字（`maxLength: 40` 是 UTF-16 保險上限，真正的 20 字由 `validate.py` 與引擎驗證器以 Unicode 字元數檢查）。只准 `{name}` 一種佔位，不得有其他大括號、引號或換行。
- 「生／熟」以兩人目前的關係值判斷，門檻隨 `rs_m7.1` 封存（提議：好感 ≥60 算熟）。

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

- 內建三人的手寫參數包放在引擎內容（與 `sample.ts` 同層），以 `(character_id, profile_version)` 對應。建局時若規則版本是 `rs_m7.1`，伺服器把對應的包複製進本局的 `PersonaSetup`，封存在引擎狀態裡，之後不再讀內容檔；角色卡（`CharacterProfile`）不動（D1：本局物件與作者卡分開）。
- `content_hash` 是 `packs` 與 `opening_hook` 的正規 JSON 雜湊；`SaveSnapshot` 選填 `persona_setup`，`versions` 選填 `persona_setup_hash`。讀檔、匯入時重算比對，不符回 422。
- 沒有對應包的角色（匯入角色、M9 前）照現行行為，不出小反應。

### 2.4　`OpeningHook`：開場鉤（D4′ 的子集）

```json
"OpeningHook": { "type": "object", "additionalProperties": false,
  "required": ["template_id", "due_within_ticks"],
  "properties": { "template_id": { "type": "string", "pattern": "^env_[a-z0-9_]{1,40}$" },
                  "due_within_ticks": { "type": "integer", "minimum": 1, "maximum": 30 } } }
```

- 只能引用本世界 `event_deck` 已有的範本（內建局提議 `env_package_arrives`）；建局時乾跑確認在 30 遊戲分鐘內開得起來，開不起來就拒絕建局（內建局不會發生）。
- 規則導演 0 呼叫：開局後第一個可行 tick（最遲 `due_within_ticks`）照現行環境事件路徑提交一次；之後該範本照原 `cooldown_ticks`。
- D26 要求開場鉤「掛在帶謎底的種子上」，但故事線種子與謎底代幣（D4′、D5‴）屬 P3 的故事線系統，現行引擎沒有。**本案只做鉤本身**；掛謎底留給 P3，屆時在 `OpeningHook` 加選填 `seed_id`。這點請顧問表態。

### 2.5　`PayloadActionStarted.ambient_line`（D3″）

```json
"AmbientLine": { "type": "object", "additionalProperties": false,
  "required": ["line_id", "slot", "text"],
  "properties": { "line_id": { "type": "string", "pattern": "^rl_[a-z0-9_]{1,40}$" },
                  "slot": { "type": "string", "enum": ["brush_past_stranger", "…9 格…", "alone"] },
                  "text": { "type": "string", "minLength": 1, "maxLength": 60 } } }
```

- 合入 `PayloadActionStarted.properties`，選填。`text` 存**代入 `{name}` 之後**的成句，回放與紀錄不必再查包。
- 不產生 `utterance`、不觸發 `addressed`、不進任何角色的決策情境（D37 的說書人摘要也只用模板句，屬 P3）。
- 選句：`hash(局 seed, character_id, 事件 seq)` 取格內候選，**不動 `rng_state`**，與行動同次提交；同一人最近 5 句不重複，用過滿 180 遊戲分鐘可再用；獨處格只在同區沒有其他醒著角色、開始日常行動時才算，每人每 120 遊戲分鐘至多 1 句；沒有合格句就不帶 `ambient_line`。
- 前端以小字顯示在地圖角色旁，停留時間以現實秒計（D3″ 解讀），同時進事件紀錄。

## 3　規則版本 `rs_m7.1`

- `RULESETS` 新增 `rs_m7.1`，`planComplete` 沿用 `rs_m6.3`，另加 `persona`（換算表、生熟門檻、5 句與 180 分鐘、120 分鐘獨處冷卻）。
- 新建局預設 `rs_m7.1`；`rs_m6.3` 以下照舊。D27：「選擇器加個人參數要升 `ruleset_version`」。

## 4　範例與驗證

- `docs/contracts/examples/21-persona-setup.json`（三人包與開場鉤）、`22-action-started-ambient.json`；負例：句子 21 字、多一種佔位、序數 3、格內 2 句、開場鉤引用不存在的範本、`content_hash` 不符。`validate.py` 加：字元數、佔位、格數、雜湊重算、開場鉤引用。
- 引擎測試：同一局 `rs_m6.3` 與 `rs_m7.1` 分開跑；`rs_m6.3` 帶包也逐事件與原版相同；小反應選句不動 `rng_state`；重複與冷卻規則；開場鉤 30 分鐘內出現。
- 回放：`rs_m7.1` 局整批、逐步、分段、中途存讀四路逐版一致；6,375 筆舊摘要不變。

## 5　驗收（D28″ 個性部分）

- **盲配 ≥80%**：去名後只給 10 遊戲小時日常紀錄（含 `ambient_line`），觀眾把三人配回角色卡。觀眾人數與流程併入 M7 的盲測安排（需 ≥10 位外部觀眾，由如願安排）。
- **JS 散度 ≥0.1**：內建局 2 遊戲小時，三人活動分布兩兩 Jensen–Shannon 散度（以 2 為底）≥0.1，自動化測試，固定三個種子。
- **招呼文字各不相同**；M8 報每人每遊戲日出句次數與同句重複次數。
- **0 呼叫**：小反應、參數、開場鉤都不產生供應商請求；驗收 1 的請求數不因本案增加（以同種子 mock 對照）。

## 6　內容

內建三人的參數與 30 句由 GPT 起稿，必須合乎各自角色卡（`traits`、`speech_style`、`likes`、`dislikes`、`backstory_facts`）且不洩漏 `secrets`；先給主持人看一人份樣本，核可後才寫全部。

## 7　請顧問表態的問題

1. 封存位置：`PersonaSetup` 放引擎狀態與存檔、不放角色卡，可以嗎？
2. 參數項目、序數與換算表的形狀；`sociability` 的接法（social 權重＋同區加乘）。
3. 小反應庫的格位、字數與佔位規則；`ambient_line` 存成句的做法。
4. 開場鉤只做鉤、謎底留到 P3，可以嗎？
5. 規則版本 `rs_m7.1` 的閘門、1.2 次修訂與舊讀者的相容方向。
6. 驗收的量法（盲配流程、JS 散度的分布定義與種子）。
