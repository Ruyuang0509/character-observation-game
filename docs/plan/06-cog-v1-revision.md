# 觀察屋｜M7 前的 cog.v1 契約修訂

修訂：第 4 版（2026-12-06），已回應三輪相容性與 QA 審查。

> **收斂狀態（主持人註，2026-12-06）**　四輪審查的阻擋數依序是 16、4、2、1–2，第 4 版的兩位複核仍判 REVISE。剩下的問題集中在同一處：沒有原始交易帶、本來可以單獨匯入的舊存檔，續玩後新增的結案紀錄要怎麼一起帶走；QA 另指出升級前就有多段歷史的舊局，不應被要求補寫當時沒記錄的派送資料。每修一輪又冒出更邊緣的情況，所以審查迴圈停在這裡，改交主持人裁決。2026-12-06 已經 3 位 GPT 顧問一輪共識定案，見文末「主持人裁決」；最後一項採 A。其餘各節照第 4 版實作，與裁決衝突處以裁決為準。複核紀錄在 `docs/plan/_reviews/06-confirm-*.md`。

**提案基準**　開發分支 `claude/project-thread-o34b9u`，指定快照 `2870695`。本文是交給契約、引擎、後端及前端實作者的修訂規格。M7 驗收的是在同一候選版上實際建局、存讀、匯入及回放的結果。依據為 `docs/p2/m6-brief.md:44–48`、`docs/plan/04-roadmap-milestones.md:79–87`、`docs/plan/02-spec-revision.md:88–96,125–146,189–200`。六項主持人裁決以 `docs/plan/README.md:38–47` 為準。

## 1　交換版本與相容方向

**採 cog.v1 的次修訂 1.1。** 保留 `schema_version: "cog.v1"`、bundle 的 `$id`、原必填欄及原事件位元內容。新存檔在 `versions.contract_revision` 寫 `"1.1"`。未帶修訂專屬欄的快照走舊讀法。匯入後保留來源版本，只有具備全部新寫檔證據才可聲稱是 1.1。新讀者須接受舊資料；舊 Ajv 對封閉物件會拒收新欄，故先升讀者再開寫者。舊格式可驗證、可看事件、可驗鏈、可逐版驗證及可等價續玩分別報結果。修改既有必填值的含義、刪欄或改變交易版號算法，須另提 v2。

| 修訂內容 | 分類與相容條件 |
|---|---|
| 分開場景／世界／角色／規則版，封存實際起點 | 新增選填欄與 1.1 寫者規約。舊 `content_version` 仍可同時解出兩個鍵 |
| 建局 `starts` | 既有 HTTP 封包正式命名，加選填欄；省略沿用舊開局 |
| `state_version`／測試用 `world_hash` | 裁決 (C) 撤案，沒有資料遷移 |
| 舊計畫完成、路徑承諾、物主與持有人 | 還原錯誤修復，加可攜證據及診斷，均排在 M7 前；保留原始歷史事件 |
| 決策紀錄、完成事件內容 | 新增存檔側錄及有識別碼的 payload 分支；保留舊事件與 `source` 值 |
| 204、預扣、結算、預算狀態、舊用量 | 補訂傳輸契約與新增狀態資訊，沿用既有錯誤包；硬停履行已裁決的 §10.3 |
| M9 | `cog.oc-import.v0` 繼續用 `target_schema: "cog.v1"`。角色卡封存、升 `profile_version`；選房 UI 留到匯入器。見 `docs/m9/consensus.md:17–29`、`docs/m9/README.md:137–174,203–207` |

相容方向分三層。既有檔與獨立事件保留原結構及位元，舊讀者須先升級才能讀封閉物件的新欄。1.1 對新建局拒重複卡及非法引用，對證據不足的精確續玩回 422，對硬停的新派工回 429 並凍鐘，均是可觀察的 API 行為改動。原 schema 對 CommittedEvent 與 SaveSnapshot.events 的「只折疊事件即可得世界」描述（schema:718–721,913–915）與無事件加版的實作不符（packages/engine/src/advance.ts:805–823,1023–1035）。兩處 description 應保留舊消費端可讀取、排序、驗鏈的保證，說明完整逐版重建需要初態及交易輸入；這是更正文義及新增能力。若主持人認定事件單獨重建是既有必須履行的語義，須另訂 v2，不能以 1.1 撤銷。

下列 JSON 片段內的具名定義併入同一 bundle 的 `$defs`。對既有物件註明「合入 properties」時須合併原定義，保留 `additionalProperties: false`。除明列選填外，封閉物件的 `required` 即線上必備欄。新增欄、名稱、演算法與驗例屬本案提議（推論）；標「現行」者為指定快照的讀碼結果。所有樣本檔名相對於 `docs/contracts/examples/`。

## 2　按原版開局、保存與回放

**現行。** `docs/contracts/cog-contracts.v1.schema.json:137–148,177–185,888–915`（下文簡稱「schema」）要求世界 `content_version`、每張卡 `profile_version` 及存檔五個版本。`apps/server/src/server.ts:719–742` 每次固定寫 `rs_m6.1`；同檔 `1139–1155` 把 `rs_core.1` 與 `rs_m6.1` 導到同一還原程式。`apps/web/src/scene-art.ts:928–929,1144,1222,1442–1447` 用世界內容版挑圖與驗圖。例 07 的 `apt3.1 / rs_core.1` 要保留。M9 已定案將世界內容版與場景範本分開。

**版本鍵。** `world_config.content_version` 保留為作者世界內容版。`scene_template_version` 與 `scene.scene_id` 一起定位幾何與美術。每角以 `character_id + profile_version` 定位檔內封存的卡；`versions.profile_versions` 是這些卡的索引。行為、路徑仲裁及觸發依 `versions.ruleset_version`，建局由伺服器選已支援版本並釘在 run 上；世界的敘事規則 `world_rules` 隨世界內容。引擎、提示及日誌版本各自保留。續存複製該局版本，換分頁、換目前預設版及重新匯出皆遵守相同規則。

合入 `WorldConfig.properties` 的新欄是 `scene_template_version: {$ref: "#/$defs/ContentVersionKey"}`。下列第一項為新定義，後一片段合入 `SaveSnapshot.versions.properties`。

```json
{"ContentVersionKey":{"type":"string","pattern":"^[a-z0-9_.-]{1,40}$"}}
```

```json
{
  "contract_revision": {"const":"1.1"},
  "scene_template_version": {"$ref":"#/$defs/ContentVersionKey"},
  "profile_versions": {
    "type": "object",
    "propertyNames": {"$ref":"#/$defs/CharacterId"},
    "additionalProperties": {"type":"integer","minimum":1}
  }
}
```

1.1 寫者將 `world_config.scene_template_version` 與 `versions.scene_template_version` 寫為同值，兩處 `content_version` 也須相等。卡表鍵恰為本局角色集合，每一值等於該卡版本；拒重複角色 ID。新增的必備集合用標記存在且等於 1.1 的 `if/then` 限定，不能套在歷史資料。`rs_*` 通過格式檢查仍須有對應的規則實作。舊局缺場景鍵才從原世界的 `content_version` 讀取；卡表從檔內角色卡讀；規則取檔內既有值。舊兩處版本互相矛盾時列診斷，保留原檔。找不到 `apt3.1` 美術時顯示缺哪一版，可看歷史文字；缺規則實作時禁止冒用現行規則續玩，回 `400 VERSION_UNSUPPORTED`。

版本遷移依來源判定。新局原子保存整組版本、初始化器識別與封存內容。舊 DB 有來源檔時，須能按 run、切點、原鏈及寫者來源串回該檔。只有 runs 列時，由可追溯建局紀錄識別每個鍵；曾被 snapshotFor 重寫時必須追到重寫前，僅看到 rs_m6.1 不足。只要某鍵無法唯一辨識就指出該鍵，保留可驗歷史；已知鍵無執行器用 400 VERSION_UNSUPPORTED，缺來源證據用 §5 的 422。重啟、load、import、續存皆以同一版本組選初始化、引擎、規則、提示及日誌。現行只 switch ruleset；前端另查 engine，內建美術只提供 apt4.0，缺 apt3.1 已可確認（apps/server/src/database.ts:294–305、apps/server/src/server.ts:719–735,1139–1155、apps/web/src/replay.ts:37–42、packages/engine/src/context.ts:278–291、apps/web/src/scene-art.ts:1435–1457、apps/web/src/scene-art.v1.json:1–5）。

**逐版驗法。** `apps/server/src/server.ts:700–716` 檢原鏈與末態；`apps/web/src/replay.ts:37–95,98–130` 依目前的內建／通用開局重建，拿 checkpoint 自身附的摘要比較，且只列有事件的版本加末版。M7 #6 改用原始開局、原規則及原交易邊界，涵蓋空事件的推進。每次成功提交時另存 `(state_version, state_hash)` 作對照。在乾淨分頁用另一份材料逐筆執行權威轉移：封存初態（含起點）、seed、已提交的推進 tick 數、實際提交次序、錄下的模型／備援選擇與識別碼。租約依原時點與當時情境重建；無須呼叫供應商。用重建世界算摘要；不能把欲比對的末態或該版 checkpoint 本身當作該版轉移。維持每版的 expected/actual 與首個歧異，分列原鏈、狀態與畫面。M7 歷史基準以唯讀驗收 fixture 封存原交易帶與原執行時另存的摘要；1.1 續玩證據見 §3、§5。單一舊檔若只有末態與事件且缺交易邊界，列出不可驗的版號，不補造交易。`docs/plan/04-roadmap-milestones.md:95–103`。

**範例與驗證。** 保留 `07-save-snapshot.json:7–18,705` 為結構例，不當作實跑的逐版 golden。另加 `08-versioned-save.json`（同 scene、不同世界內容、兩張不同版卡）與 `negative/08-profile-mismatch.json`（單一索引與卡片不合）。`validate.py:110–117,259–265` 擴驗新舊兩路讀取、索引集合、版本一致性；保留 01–07 的原雜湊。`packages/contracts/test/examples.test.ts` 驗兩種 reader 分支，`apps/server/test/server.test.ts` 驗連續 load/import → save 版本不漂移，`apps/web/src/world-compatibility.test.ts` 驗相同世界／場景 ID 改內容仍可配原圖及缺圖明確拒載。`tests/acceptance/src/p1.spec.ts` 加舊局逐版獨立對照及中途路徑竄改定位，驗 #5、#6、#8。

QA 在改 reader 前取得原寫者可執行產物、提交或雜湊、開局輸入、交易帶、獨立擷取的逐版摘要與對應美術。p1.spec.ts 從乾淨分頁比較**實際版號集合恰等於清冊**，包括無事件批。故意派錯到現行規則，須在事先指定的一版失敗。只改事件並重算鏈，核首個事件差異；只改轉移輸入，核首個世界摘要差異。兩名非內建角色、同世界／場景 ID 不同內容，從提交的發話追回封存卡姓名、逐字泡泡、事件列與初始房格；同頁與冷匯入均完整播放、seek，實際 provider POST 增量為零。例 07 不作成功續玩證據。

## 3　建局 API 與實際出生格

`apps/server/src/server.ts:95–99,173–187,489–537,1397–1411` 目前只收世界、1–8 張卡和選填的 16 碼 seed。內建分支沿用樣板起點；通用局依 profiles 順序從第一個 location 的bounds 內未列 blocked_tiles 的格子依 y、x 取不同格。`apps/web/src/api.ts:42–46,91–99` 只傳世界與卡。新增下列定義與 `SaveSnapshot.properties.initial_starts`（`array`，元素為 `ResolvedStart`，1–8 筆）。1.1 建局時即保存**全部人**的實際位置；每次存檔帶出原初值，不能用存檔當下位置覆蓋。

```json
{
  "Start": {
    "type": "object",
    "additionalProperties": false,
    "required": ["character_id","location_id"],
    "properties": {"character_id":{"$ref":"#/$defs/CharacterId"},"location_id":{"$ref":"#/$defs/LocationId"}}
  },
  "ResolvedStart": {
    "type": "object",
    "additionalProperties": false,
    "required": ["character_id","location_id","position"],
    "properties": {
      "character_id": {"$ref":"#/$defs/CharacterId"},
      "location_id": {"$ref":"#/$defs/LocationId"},
      "position": {"$ref":"#/$defs/Position"}
    }
  },
  "CreateRunRequest": {
    "type": "object",
    "additionalProperties": false,
    "required": ["world_config","profiles"],
    "properties": {
      "world_config": {"$ref":"#/$defs/WorldConfig"},
      "profiles": {"type":"array","items":{"$ref":"#/$defs/CharacterProfile"},"minItems":1,"maxItems":8},
      "seed": {"type":"string","pattern":"^[0-9a-f]{16}$"},
      "scheduler_mode": {"enum":["paid","mock"]},
      "starts": {"type":"array","items":{"$ref":"#/$defs/Start"},"minItems":1,"maxItems":8}
    }
  },
  "CreateRunResponse": {
    "type": "object",
    "additionalProperties": false,
    "required": ["schema_version","run_id","state_version","sim_tick","state","events","event_chain_head"],
    "properties": {
      "schema_version": {"$ref":"#/$defs/SchemaVersion"},
      "run_id": {"$ref":"#/$defs/RunId"},
      "state_version": {"$ref":"#/$defs/StateVersion"},
      "sim_tick": {"$ref":"#/$defs/Tick"},
      "state": {"$ref":"#/$defs/WorldState"},
      "events": {"type":"array","items":{"$ref":"#/$defs/CommittedEvent"}},
      "event_chain_head": {"$ref":"#/$defs/Sha256"}
    }
  }
}
```

**分房規則（推論，部分指派待裁決）。** 省略 starts 的舊局回放用原初始化器。新建局先查卡 ID 唯一、關係兩端在局內且不同、全卡 fact_id 唯一。給 starts 時先驗地圖 bounds、房型與靜態可走格（排除 blocked_tiles 及物件 anchor，見 packages/engine/src/movement.ts:16–31），再配置全員，最後才建立角色、道具、初態及摘要。內建起點只適用已辨識的模板及完全相符的卡集合。依 profiles 順序先保留所有指定角色的房間／格，再處理未指定者；先試舊預設房格，否則依 locations 順序找可用房，房內依 y、x。臥室至多一人，公共房可多人但格位互異。已知模板採版本化房型清冊（apt4.0 見 packages/engine/src/sample.ts:35–42），自訂房可寫 room_kind，與清冊矛盾即拒絕；未知房型只允許單人。房不存在、局外角色、重複角色（含同房重複）、臥室衝突及無空格均先拒絕再建局，422 SCHEMA_INVALID，error.request_issue 的 FIELD_COMBINATION 及 request_pointer 指到本次輸入的失敗列；欄名不合法沿用 422 UNKNOWN_FIELD。成功 201，無冪等鍵。

**範例與驗證。** `09-run-starts.json` 使用非內建角色指定兩間臥室；另測省略、共用公共房及舊 seed。`negative/09-*.json` 各獨立改為未知房、局外人、一人兩房、兩人同臥室，另測部分指定成功與無空格拒絕。`validate.py` 在 schema 驗證後核對集合與房型，驗 `initial_starts` 恰等於初態角色資料。`apps/server/test/server.test.ts` 從 `POST /v1/runs` 驗四個拒絕原因、無局落盤、201 回應位置與 seed 決定性；存檔前移動角色、重開匯入後仍讀到初始格。舊檔用已確定的舊初始化版本與原 profiles 順序重建，材料不足則標示起點未知。`apps/web/src/replay.test.ts`、`tests/acceptance/src/p1.spec.ts` 驗 #1、#6、#8；M7 驗 API，M9 才驗選房操作。

固定通用母例的 profiles 為 A、B，依序有一格臥室 (1,1) 與公共房可走格 (3,1)、(4,1)。B 指定第一房時預期 A=(3,1)、B=(1,1)；兩人指定公共房時 A=(3,1)、B=(4,1)。另用首房放得下的母例驗省略欄的舊結果。加入家具漏列 blocked_tiles、房界超出 grid、四種單錯各自的 pointer 與 run 數不增。先呼叫建局，再移動、冷匯入，對照事件前的所有位置與 initial_starts。

**M9 v0 轉接（推論）。** 讀取 envelope.room_assignment，依 profiles 順序產生 starts，先檢查原 map 的局外鍵；若已有 run_request.starts，同時驗唯一性並按角色比對兩者，衝突拒絕。M9 單獨要求全員各一間已知臥室。以 scene_template_version 配對範本，僅舊包從 content_version 取場景鍵。seed 已是 16 碼小寫十六進位就逐字保留，省略則沿用 API 預設；v0 其他文字取原字串 UTF-8（不修剪、不正規化）的 SHA-256 前 16 碼小寫，例如 oc-m9-example-1 → b209d735a5817700。直接 API 仍只收 16 碼。M9 作者同步修示範輸出及四份反例：轉接後整個 CreateRunRequest 經 Ajv，再查全員、臥室及引用；每個負例只觸發指定層的一個原因。三份原來只測角色／關係而省略分房的反例，製作完整 envelope 時從同角色的正例複製分房。另驗同模板不同世界版、懸空／自指關係與重複事實。來源為 docs/m9/examples/oc-import.example.json:219,1205、docs/m9/check-examples.mjs:13–56,79–88、docs/m9/README.md:155–182。

自訂地點的 `Location.properties` 增補片段如下。

```json
{"room_kind":{"type":"string","enum":["bedroom","shared"]}}
```

### 3.1　1.1 存檔擴充欄的接線方式

以下合入 `SaveSnapshot.properties`。為了讓乾淨分頁獨立取得歷史，建議以 `replay_trace` 保存開局與權威轉移輸入；M7 舊局可從獨立保存的歷史測試檔讀同形狀資料。對同一局讀舊時間線，任何證據皆只保留到該份存檔的切點。這些資料不得擴進送給角色的 DecisionContext。

```json
{
  "initial_starts": {"type":"array","items":{"$ref":"#/$defs/ResolvedStart"},"minItems":1,"maxItems":8},
  "resume_evidence": {"$ref":"#/$defs/ResumeEvidence"},
  "decision_records": {"type":"array","items":{"$ref":"#/$defs/DramaticDecisionRecord"}},
  "replay_trace": {"$ref":"#/$defs/ReplayTrace"}
}
```

修訂專屬欄由 SaveSnapshot 根物件的 allOf 管制（下列物件合入根物件）。無標記時禁止半套側錄。含歷史開放 payload 的舊檔可繼續原格式輸出，可攜續玩所需旁證依 §5.1 隨封套輸出，只有全檔歷史符合 1.1 寫者條件、證據齊備才升格，禁止為升格修改舊事件。

未標記快照的 world_config.scene.locations 每列沿用 schema:76–89 的封閉舊形狀。以原 bundle 驗每份宣稱沿用舊格式的輸出；例 07 單加 room_kind 應被新舊 reader 同時拒絕，同房型仍可在新建局請求及完整 1.1 快照使用。

```json
{
  "allOf": [
    {
      "if": {
        "type": "object",
        "required": ["versions"],
        "properties": {
          "versions": {
            "type": "object",
            "required": ["contract_revision"],
            "properties": {"contract_revision":{"const":"1.1"}}
          }
        }
      },
      "then": {
        "type": "object",
        "required": ["initial_starts","resume_evidence","decision_records","replay_trace"],
        "properties": {
          "initial_starts": true,
          "resume_evidence": true,
          "decision_records": true,
          "replay_trace": true,
          "versions": {
            "type": "object",
            "required": ["profile_versions","scene_template_version"],
            "properties": {"profile_versions":true,"scene_template_version":true}
          },
          "world_config": {
            "type": "object",
            "required": ["scene_template_version"],
            "properties": {"scene_template_version":true}
          },
          "events": {"type":"array","items":{"$ref":"#/$defs/WriterEvent11"}}
        }
      },
      "else": {
        "properties": {
          "initial_starts": false,
          "resume_evidence": false,
          "decision_records": false,
          "replay_trace": false,
          "replay_segments": false,
          "versions": {"type":"object","properties":{"scene_template_version":false,"profile_versions":false}},
          "world_config": {"type":"object","properties":{
            "scene_template_version":false,
            "scene":{"type":"object","properties":{"locations":{"type":"array","items":{"type":"object","properties":{"room_kind":false}}}}}
          }}
        }
      }
    }
  ]
}
```

`ReplayTrace` 的初態可從已釘版的初始化器產生；`initial_starts` 是其位置輸入。另存下列逐批索引與有序操作，回放器只消費已提交輸入。`checks` 是執行當時獨立觀測的權威摘要，不能當轉移輸入。測試從另一份封存基準核對它們；可攜檔上的 SHA-256 用於查錯，沒有簽章的檔案不能證明來源真實。

```json
{
  "ReplayTrace": {
    "type": "object",
    "additionalProperties": false,
    "required": ["origin_run_id","initial_state_hash","steps","checks","origin_event_chain_head","order_high_water"],
    "properties": {
      "origin_run_id": {"$ref":"#/$defs/RunId"},
      "initial_state_hash": {"$ref":"#/$defs/Sha256"},
      "decision_records": {"type":"array","items":{"$ref":"#/$defs/DramaticDecisionRecord"}},
      "origin_event_chain_head": {"$ref":"#/$defs/Sha256"},
      "order_high_water": {"type":"integer","minimum":0},
      "steps": {"type":"array","items":{"$ref":"#/$defs/ReplayStep"}},
      "checks": {
        "type": "array",
        "items": {
          "type": "object",
          "additionalProperties": false,
          "required": ["state_version","state_hash"],
          "properties": {"state_version":{"$ref":"#/$defs/StateVersion"},"state_hash":{"$ref":"#/$defs/Sha256"}}
        }
      }
    }
  },
  "ReplayStep": {
    "oneOf": [
      {
        "type": "object",
        "additionalProperties": false,
        "required": ["op","ticks"],
        "properties": {"op":{"const":"advance"},"ticks":{"type":"integer","minimum":1,"maximum":240}}
      },
      {
        "type": "object",
        "additionalProperties": false,
        "required": ["op","decision_id","trigger","order","lease_expires_at","max_model_calls"],
        "properties": {
          "op": {"const":"issue"},
          "decision_id": {"$ref":"#/$defs/DecisionId"},
          "trigger": {"$ref":"#/$defs/PendingDecision"},
          "issue_profile": {"enum":["legacy","dramatic"]},
          "semantic_attempt_limit": {"type":"integer","minimum":1,"maximum":3},
          "order": {"type":"integer","minimum":1},
          "lease_expires_at": {"type":"string","format":"date-time"},
          "max_model_calls": {"type":"integer","minimum":1,"maximum":3}
        },
        "if": {"required":["issue_profile"],"properties":{"issue_profile":{"const":"legacy"}}},
        "then": {"properties":{"semantic_attempt_limit":false}},
        "else": {"properties":{"trigger":{"$ref":"#/$defs/DramaticPending"}}}
      },
      {
        "type": "object",
        "additionalProperties": false,
        "required": ["op","decision_id","requeue"],
        "properties": {"op":{"const":"close_lease"},"decision_id":{"$ref":"#/$defs/DecisionId"},"requeue":{"type":"boolean"}}
      },
      {
        "type": "object",
        "additionalProperties": false,
        "required": ["op","proposal"],
        "properties": {"op":{"const":"model"},"proposal":{"$ref":"#/$defs/ActionProposal"}}
      },
      {
        "type": "object",
        "additionalProperties": false,
        "required": ["op","decision_id","proposal_id"],
        "properties": {"op":{"const":"fallback"},"decision_id":{"$ref":"#/$defs/DecisionId"},"proposal_id":{"$ref":"#/$defs/ProposalId"}}
      }
    ]
  }
}
```

紀錄每個成功的世界 batch、同 tick 的 lease 開／撤及是否將真實起因排回。`advance.ticks` 是該批**實際**推進量，無事件也必記；回 204 或 0 tick 時若有清理租約，只記相應租約操作。`issue` 的 tick 由當前重建世界決定，使用原 ID、順序、到期時間與原版本提示產生相同快照。`model` 是經後端核准的提交，不保存 provider 原始回應；`fallback` 帶引擎當時使用的內部 proposal ID。從 replay trace 回放沒有任何送件／核准付款的權限。原局所有步驟依原 run_id 計算 digest 與回放，匯入新局要保留原執行身分作比對：以 `ReplayTrace.origin_run_id` 記錄各段原局別，歷史提案與歷史檢查依此解讀。續玩另起一段時，為存檔另加選填 `replay_segments`：元素沿用相同的 ReplayTrace，以各段自己的局別、初態摘要與實際步驟依序銜接，不改寫舊提案的 digest。`replay_trace` 為首段，後段第一個初態摘要必等於上一段末態摘要；在兩段交界套用已驗證的 portable 還原規則、清租約、重映 run_id 與鏈。import 在建立新 run/save 的同一交易就開新段，可立即再匯出。同局回溯取存點的 (段索引, steps.length)，即使 tick、版、鏈頭相同亦可區分發件前後。

每張 issue 的來源以原寫者、規則版及發件紀錄核實。轉錄舊規則時標 issue_profile=legacy，trigger 逐欄沿用當時 PendingDecision（含 idle/null）；戲劇派工寫 dramatic，省略 profile 亦驗 DramaticPending。validate.py 核對來源清冊，引擎依原規則驗候選與提交；只改標籤不能放寬新派工。未協商的 issue 省略 semantic_attempt_limit；paid_dispatch.v1 成功時必錄回應本文的實值。欄位存在性即該張租約的協商結果，與 max_model_calls 各自保存。重取不得改寫。以原局別、order 作 turn_id 及該次原欄位重建完整 context，再算 context_digest，逐張比獨立保存的原摘要並驗原提案。缺協商紀錄又無法由原情境唯一辨識時，標明該租約不可驗；精確還原依賴該步時依 §5.1 拒載，不以現行預設補欄。

```json
{"replay_segments":{"type":"array","items":{"$ref":"#/$defs/ReplayTrace"}}}
```

`checks` 含該段初版與每個確實加版的 batch，逐版連續、同版 lease 操作不製造額外版。按 seq 比較重建的事件與檔內事件後再比 checks；任一不一致就回報第一筆。`validate.py` 核對版本索引、同段 ID、段界與終態，另由引擎跑實際步驟。`08-versioned-save.json` 增加無事件批、同 tick 發兩租約的原序及移動中的可攜存檔；反例單改中途 movement 路徑（即使測試重算了鏈頭也要由獨立重播抓到）。舊檔缺 trace 仍可驗證結構、鏈及可核對的部分；僅缺歷史逐版摘要且另有足夠續玩證據時，只標記逐版驗證「未查證」，不阻斷可證實的續玩。只有無法確定未來轉移時才套用 §5.1 的還原失敗回應。

每段 origin_event_chain_head 是截至段末、整個有效事件前綴用該段原局別序列化的鏈頭。逐段執行，先在段內用原局別驗決策 digest、原事件與原鏈，再將該前綴的頂層 run_id 轉為下段局別重算；整檔輸出事件及內嵌結果統一屬輸出局，驗原段時逆映其局別，保留原 proposal／digest。末段重綁 resume_evidence.event_chain_head 與 save.event_chain_head。以 steps 陣列長度定切點，取檔時的完整前綴，load 丟棄後續操作、事件、結案；新段／load 邊界先依原 order 對每張開租記 close_lease，再依原規則將有效起因與原佇列合併，同一 actor/reason/source_event_id 只留一次，經過的發件次序不倒退。重驗同 actor 同 reason 異來源仍各有一筆，沿用原 not_before_tick 或原版的忙碌遞延。段首延續上一段已驗的 runtime，只有首段走初始化器。order 在有效時間線唯一，order_high_water 保存已發（含已撤）最大序號，import 恢復歷史及高水位；同局 load 取前綴和 DB 已發高水位的最大值防撞，允許跳號，撤去分支的紀錄不輸出。

server.test.ts、p1.spec.ts 必測同 tick 開租前／後兩份存檔、兩張租約反序結案、帶開放租約回溯、匯入立即重匯出、再匯入及續發。逐筆對 actor、來源、原 order、結果事件、每段 digest 與交界摘要；新 order 高於已發高水位，舊租約不可使用。依據為 apps/server/src/database.ts:1113–1118,1304–1356,1368–1384、apps/server/src/server.ts:1191–1223,1849–1870。

例 08 在同一段依序發三張租約，max_model_calls 均為 3，semantic_attempt_limit 依序省略、明寫 3、明寫 2。apps/server/test/server.test.ts 的 `replay_preserves_negotiated_limit`（M7 #6）封存三張原發件本文、各自的原 digest 與已接受的原 proposal。冷重演逐張比對欄位有無、實值及原摘要，三份原提案均須通過。反例分別只在第一張補 3、第二張刪欄、第三張把 2 改為 3；保持原摘要與提案不動，各次首差必在被改的租約，該張原提案驗證須回 CONTEXT_DIGEST_MISMATCH。validate.py 逐張對照獨立封存的值。引擎將整份情境納入摘要並於提交核對，見 packages/engine/src/context.ts:278–291,378–384、packages/engine/src/validation.ts:170–177。

## 4　同一交易邊界與不同切法的比較

裁決 (C) 已撤回「每 tick 加一版」。schema:22–24、`docs/contracts/validate.py:215–225`、`packages/engine/src/mutations.ts:30–61` 定義的是每筆**提交世界變更的 batch** 恰加一版，該批事件共用版號。查詢、租約記帳或回 204 不能單憑 SQLite 有寫入就增加世界版號。下列原定義維持；本項不新增契約欄、驗證分支或舊檔預設。

```json
{
  "StateVersion": {"type":"integer","minimum":0,"description":"Increments by exactly 1 per committed batch (one DB transaction)."}
}
```

`packages/engine/src/state.ts:18–26` 的 `state_hash` 排除頂層 `run_id/state_hash`，仍含 `state_version`。同局、同交易邊界驗完整事件、每版摘要與鏈頭。可攜匯入另建 run，先驗原鏈，再替換事件局別重算新鏈（`apps/server/src/server.ts:1166,1849–1870`），兩條鏈各自有效。同切法比較續玩事件只正規化局別，保留 seq、事件與因果 ID、版號、payload、順序及文字。

只有跨切法的 §12(a) 用 `world_hash`：取 `schema_version, sim_tick, last_event_seq, rng_state, characters, relationships, objects, items, conversations, threads, knowledge, environment` 的 canonical JSON UTF-8 算 SHA-256；保留陣列順序與巢狀 `entity_version`。它只出現在測試。四路為 240 tick 整批、240 次單步、不規則切段、同局中途存讀；固定 seed、決策 ID、proposal ID、結果、提交 tick 與次序，各路取自己租約的 digest/base。只在跨切法忽略事件頂層 `state_version`。另比 pending、預留、持有人、RNG、耐受與排除旗標，並在切鏡與 0.5×／1×／4× 驗同 tick。正例沿用 03/04 與 `packages/engine/test/m6e.test.ts:130,893–928`；反例在測試副本改嵌套版本或 payload 要失敗，向封閉 `WorldState` 注入 `world_hash` 應遭 Ajv／Python 拒絕。保留 `validate.py:215,223` 原斷言。依 `docs/p2/state-version-note.md:9–22`，跨切法的內容比較不能替代 M7 #6。

第四路必經 apps/server/test/server.test.ts 的 HTTP save/load，存點同時有待決及占位。另以同切法不中斷者作對照；故意漏還原一筆待決，即使公開摘要相同也要失敗。引擎 JSON 往返只作單元測試（packages/engine/test/m6e.test.ts:864–899）。

## 5　三個 M7 前必修的存讀差異

以 server 建檔時刻的一致快照為界。`apps/server/src/database.ts:1271–1302` 同局可另讀 `engine_state_json`，可攜檔只有 `snapshot_json`；`apps/server/src/server.ts:920–928,1149–1155,1209–1223` 已有檢查及兩條還原路徑。建議 1.1 寫者將以下三份證據共同放入 `SaveSnapshot.resume_evidence`，不納入 `WorldState` 或歷史事件雜湊。在接受精確續玩前驗相符的局、版、末態摘要、鏈頭、起因、行動與引用；不可只憑一個形狀正確的物件覆蓋有矛盾的歷史。旁證同樣是玩家上傳的遊戲資料，不能產生租約或付款權限。

### 5.1　缺 plan_completed 的舊檔

**現行與判準。** apps/server/src/server.ts:1054–1065 的非對人發話分支只看 plan_completed；929–957 另從對人發話及候答期限補排。現行引擎在非發話完成時依完成前意圖，對人發話則先等回覆。期限已到仍須角色 active、手上無行動、無其他戲劇待辦或開放租約，才於該 tick 產生起因；回覆會取消候答。開始事件缺意圖、空意圖可以保留前值，不能用曾由模型開始斷定。依據為 packages/engine/src/apply.ts:416–435,470–476、packages/engine/src/advance.ts:644–658,1049–1069。歷史版本的條件須由原寫者驗明。

**可用證據。** 裸 SaveSnapshot 只有末態、事件、卡片、記憶及版本（schema:888–915）。在已辨識的原規則下，能由完成及其後明確消耗同來源的事件判定已消耗，或由發話／回覆判定該候答已取消，就不重派；起因是否仍有效及何時到期亦須判明。非發話、無旗標且完成前意圖可能有或無時報 PLAN_EVIDENCE_MISSING，末態空意圖不足以區分。第二條路是有同局 DB：以切點、原鏈、寫者及逐欄來源核對私有狀態／提案結果；CommitResult.changed.characters、set_by_event_id 只在這些旁證實際存在、可追到完成前且沒有中途替換／清除時採用。第三條路是另附原交易帶與初態，以固定舊規則重演，核每版摘要後直接用其 runtime 續玩。三條路都先排除已消耗者、保留候答，對唯一可證者恢復 (actor_id, plan_complete, 完成事件 ID, 真正到期 tick)。對不能區分的歷史保留原檔與可驗部分。不可往原事件補旗標。apps/server/src/database.ts:1218–1236,1271–1301。

合入 `$defs`；`ResumeEvidence` 下兩節補齊。`RestoreIssue` 供載入／匯入診斷及文字回放，`event_id` 未知可省略。1.1 寫者從引擎封存 pending（含已租出尚未完成的戲劇起因，按原序去重）與候答。

```json
{
  "ReplyWait": {
    "type": "object",
    "additionalProperties": false,
    "required": ["actor_id","source_event_id","until_tick"],
    "properties": {
      "actor_id": {"$ref":"#/$defs/CharacterId"},
      "source_event_id": {"$ref":"#/$defs/EventId"},
      "until_tick": {"$ref":"#/$defs/Tick"}
    }
  },
  "RestoreIssue": {
    "type": "object",
    "additionalProperties": false,
    "required": ["code","detail"],
    "properties": {
      "code": {
        "type": "string",
        "enum": ["PLAN_EVIDENCE_MISSING","PATH_EVIDENCE_MISSING","OWNER_EVIDENCE_MISSING","REPLAY_EVIDENCE_MISSING","VERSION_EVIDENCE_MISSING","FACT_TEXT_EVIDENCE_MISSING","ENTERTAINMENT_EVIDENCE_MISSING","PAYLOAD_VERSION_UNSUPPORTED"]
      },
      "actor_id": {"$ref":"#/$defs/CharacterId"},
      "event_id": {"$ref":"#/$defs/EventId"},
      "item_id": {"$ref":"#/$defs/ItemId"},
      "detail": {"type":"string","minLength":1,"maxLength":200}
    }
  },
  "ResumeEvidence": {
    "type": "object",
    "additionalProperties": false,
    "required": ["state_version","state_hash","event_chain_head","pending_decisions","awaiting_reply","in_flight","item_owners","fact_texts"],
    "properties": {
      "state_version": {"$ref":"#/$defs/StateVersion"},
      "state_hash": {"$ref":"#/$defs/Sha256"},
      "event_chain_head": {"$ref":"#/$defs/Sha256"},

      "fact_texts": {"type":"object","propertyNames":{"$ref":"#/$defs/FactId"},"additionalProperties":{"type":"string"}},
      "pending_decisions": {"type":"array","items":{"$ref":"#/$defs/DramaticPending"}},
      "awaiting_reply": {"type":"array","items":{"$ref":"#/$defs/ReplyWait"}},
      "in_flight": {"type":"array","items":{"$ref":"#/$defs/SavedAction"}},
      "item_owners": {"type":"array","items":{"$ref":"#/$defs/SavedItemOwner"}}
    }
  }
}
```

**對外呈現（推論）。** 歷史材料不足時，建議以 `422 SCHEMA_INVALID` 加選填的 `error.restore_issues`（下列 properties 片段）拒絕精確還原，原地讀檔須保持原局不變，匯入不建立可推進的局；前端可用原檔播放文字並顯示「無法完整還原」。未知引擎／規則版本另用 `400 VERSION_UNSUPPORTED`。成功的同局 load 仍回 200，import 回 201。`apps/server/src/server.ts:1828–1870`。

證據不足時 retryable=false、retry_hint={kind:"stop",attempts_left:0}、violations=[]；以 restore_issues 的 actor_id／event_id／item_id 和 detail 定位。顯示原文，可改用附證據的原檔；不要呼叫模型修提案。一般 JSON／結構錯誤沿用原政策。私有 state_hash 與鏈頭吻合只證明公共部分，舊選填欄、曾近似匯入的檔均要逐欄驗寫者、產生步驟及值；缺值與明記 []、false、null 各自判斷。apps/server/src/server.ts:818–825,920–926、packages/engine/src/types.ts:40–64。

```json
{"restore_issues":{"type":"array","items":{"$ref":"#/$defs/RestoreIssue"},"minItems":1}}
```

成功回應沿用目前欄位（`apps/server/src/server.ts:1838–1845,1868–1870`）。同局 load 接受現有客戶端的空物件、查 owned 與 epoch；portable import 輸入 `SaveSnapshot`。前者沒有客戶端冪等鍵，後者每次成功建立新 run 與新 save。若缺推進證據而拒載，不能執行原地回溯。

第三條證據路徑建議仍走同一 POST /v1/saves/import，新增封閉的上傳封套如下。裸檔、旁證及獨立預期值在測例庫分檔；送出時才把原檔及歷史轉移組為 RestoreWithEvidence。伺服器以原檔的版本／seed 從已釘版初態及原轉移重演，核對每版、終態與原事件鏈；失配即拒絕。只有同局 load 可取可信 DB 私有資料。不得因上傳了預期摘要便信任未經重演的私有狀態。旁證不需把裸檔改標為 1.1。

可攜匯出與匯入共用 ImportBody。GET /v1/saves/:saveId/export?format=portable 回 200 application/json；需要外附證據的舊局必回 RestoreWithEvidence，其餘可回自足的 SaveSnapshot。未指定 format 沿用 200 裸快照供舊讀者看歷史；新版下載／再匯入一律選 portable。import 在同一交易保存初始格、已核實首段、後續段及新局交界；GET 依所取存點輸出這些資料。snapshot 是該切點、依 §3.1 重映局別與鏈頭的快照，保留舊事件 payload 和原版本，側錄放外層；內外如重列證據必逐欄一致。validate.py 驗封套、切點、分段鏈與高水位；截短必要段或錯接局別，精確匯入回 422，無 run/save 落盤。

未標記舊局首次以新寫者續玩時（含原地 load）另開續玩段。封套的 replay_trace 是原歷史；舊首段缺 decision_records 表示未記錄。每個 replay_segments 元素都帶該段截至存點的 decision_records，依 §6.2 寫完整結案列，尚無結案時寫 []。validate.py 與匯入器逐段按 decision_id 配對每個已提交的 model／fallback 步驟，核對發件起因、order、outcome、重演結果及內嵌事件；缺列、多列、重複或錯段即拒絕。截點與捨棄分支沿用 §3.1。匯入在建局交易內保存已驗的列，依 §6.2 重映結果及事件的 run_id，原樣保留 abandon_reason、attempts_used 的有無與值、dispatch_kind 及有序 dispatch_ids。派送識別只作歷史紀錄，不轉移預扣或送件權。含這些新列的未標記局即使裸檔足以推進，portable 仍須回封套。

若裸檔缺必要證據、只有同局私有狀態足以 load，且無可供冷重演的交易帶，指定 portable 回 422 SCHEMA_INVALID，依上列格式在 restore_issues 以 REPLAY_EVIDENCE_MISSING 指出存點與缺少的交易邊界。apps/server/test/server.test.ts 的 `private_only_save_export` 對同一存點驗原地 load 200、普通 GET 200 且本文等於原快照、portable GET 為上述 422（retryable=false），最後再下載原檔，逐欄核對存點仍與原快照相同。現行存點僅存 snapshot_json 與 engine_state_json，GET 只回前者，見 apps/server/src/database.ts:1271–1282、apps/server/src/server.ts:1820–1837。

```json
{
  "RestoreWithEvidence": {
    "type": "object",
    "additionalProperties": false,
    "required": ["snapshot","initial_starts","replay_trace"],
    "properties": {
      "snapshot": {"$ref":"#/$defs/SaveSnapshot"},
      "initial_starts": {"type":"array","items":{"$ref":"#/$defs/ResolvedStart"},"minItems":1,"maxItems":8},
      "replay_trace": {"$ref":"#/$defs/ReplayTrace"},
      "replay_segments": {"type":"array","items":{"$ref":"#/$defs/ReplayTrace","type":"object","required":["decision_records"],"properties":{"decision_records":true}}}
    }
  },
  "ImportBody": {"oneOf":[{"$ref":"#/$defs/SaveSnapshot"},{"$ref":"#/$defs/RestoreWithEvidence"}]}
}
```

```json
{
  "LoadSaveResponse": {
    "type": "object",
    "additionalProperties": false,
    "required": ["schema_version","run_id","state_version","sim_tick","state_hash","event_count"],
    "properties": {
      "schema_version": {"$ref":"#/$defs/SchemaVersion"},
      "run_id": {"$ref":"#/$defs/RunId"},
      "state_version": {"$ref":"#/$defs/StateVersion"},
      "sim_tick": {"$ref":"#/$defs/Tick"},
      "state_hash": {"$ref":"#/$defs/Sha256"},
      "event_count": {"type":"integer","minimum":0}
    }
  },
  "ImportSaveResponse": {
    "type": "object",
    "additionalProperties": false,
    "required": ["schema_version","run_id","save_id","state_hash"],
    "properties": {
      "schema_version": {"$ref":"#/$defs/SchemaVersion"},
      "run_id": {"$ref":"#/$defs/RunId"},
      "save_id": {"$ref":"#/$defs/SaveId"},
      "state_hash": {"$ref":"#/$defs/Sha256"}
    }
  }
}
```

**共用出口（#5、#6、§12(a)）。** 10-legacy-plan.json 是真正 rs_core.1 寫者的無旗標裸檔；DB 及交易帶另列 fixture，分別用同一檔測有無證據。在 apps/server/test/server.test.ts、tests/acceptance/src/p1.spec.ts 分別匯入三個舊檔：schema、原鏈及末態摘要先通過，每檔恰缺完成前意圖、路徑承諾或物主來源其中一項。乾淨分頁和資料庫沒有原局私有狀態；驗 422 SCHEMA_INVALID、對應 PLAN／PATH／OWNER_EVIDENCE_MISSING 與定位，原文可讀、run/save 筆數不增。原地 load 缺私有欄與曾近似匯入再存的檔亦須拒載，逐比原版號、鏈頭、待決及帳目不變。有充分材料的對照檔用同一入口成功；裸檔外附交易帶由 §5.1 的 RestoreWithEvidence 封套提供，不把 CommitResult 當舊檔欄位。預先記錄 actor、reason、事件及 tick，從 /decisions 取到預期起因；已消耗／已回覆為零，無人回話且可行動時恰一次，期限遇其他待辦延後。Python 核 fixture 對應與原因，HTTP 結果由 server 及冷匯入驗。

10 的成功對照須有摘要正確的舊檔、原寫者發出的 idle/null 租約、原提案及獨立錄下的提交結果（舊形狀見 schema:746–754、apps/server/test/server.test.ts:1300–1313，該測試只模擬舊列）。空 DB A 附證匯入後立即 GET portable，將回應本文原樣 POST 到空 DB B，不另補 fixture；再測續玩一段後的同一往返。逐段核原 digest、CommitResult、各版摘要、各段鏈頭、撤租與 order 高水位；對照不中斷路徑的下一事件與待決，已提交的 idle 不再派發。裸檔省證的對照仍依上列缺證規則拒載。

apps/server/test/server.test.ts 的 `portable_preserves_resumed_decision_records`（例 10、M7 #5、#6）用保留舊開放 payload 的同一無標記存點跑兩組 A→空 DB B。固定原世界、租約與內部 proposal ID，在 A 實際派送 mock 後分別以 timeout／1 次／一個派送 ID、refused／2 次／兩個不同的派送 ID 呼叫 abandon，確認兩組備援世界事件及 CommitResult 在局別正規化後相同。從 A 的已提交結案列獨立取預期，先核原因、次數與實際派送 ID，再將各自的 portable GET 本文原樣交給 B。兩組均須 201；查 B 已落盤的該段恰一列，並再匯出，僅正規化結果中的局別後逐欄比 A，包含 dispatch_kind、dispatch_ids 的順序與完整 result。只刪後段該列而保留步驟與事件，須 422 且無新增局／存檔。現行備援的輸入不含放棄原因，原因與次數另寫 outcome_json（apps/server/src/server.ts:1764–1785、apps/server/src/database.ts:1218–1224）。

### 5.2　路徑承諾與真正的避障嘗試

`packages/engine/src/movement.ts:109–113` 的承諾是「最後一次採用這條 path 時，其他非 away 角色所占的格子集合」；比較的是格位，角色換名不改集合。`packages/engine/src/apply.ts:412,489–497` 建立集合，`packages/engine/src/advance.ts:169–229,313–322,415–429` 每次承諾新路徑重取集合。目的地讓位沿用原 `rerouteAttempted`；遇新障礙即置 true，找不到新路也算嘗試。`apps/server/src/server.ts:814–817,868–909` 以存檔時的位置代替承諾時位置，且見過任何 `environment_event.payload.kind="path_rerouted"` 就當已避障，續玩會少一次真正的改道。

新增 `SavedAction`，逐名進行中角色保存（含 §5.3 的開始物主）。沿用 `CurrentAction` 的現行 path/end_tick/started_event_id，逐項保存引擎仲裁與續走需用的值，避免重新遍歷路徑猜 index；引擎資料見 `packages/engine/src/types.ts:40–64`。

```json
{
  "SavedAction": {
    "type": "object",
    "additionalProperties": false,
    "required": [
      "actor_id",
      "started_event_id",
      "occupied_tiles_at_commit",
      "obstacle_reroute_attempted",
      "path_index",
      "original_destination",
      "reserved_tile",
      "reservation_started_tick",
      "destination_wait_ticks",
      "last_exclusive_position",
      "target_location_id",
      "item_owner_at_start"
    ],
    "properties": {
      "actor_id": {"$ref":"#/$defs/CharacterId"},
      "started_event_id": {"$ref":"#/$defs/EventId"},
      "occupied_tiles_at_commit": {"type":"array","items":{"$ref":"#/$defs/Position"},"uniqueItems":true},
      "obstacle_reroute_attempted": {"type":"boolean"},
      "path_index": {"type":"integer","minimum":0},
      "original_destination": {"$ref":"#/$defs/Position"},
      "reserved_tile": {"anyOf":[{"$ref":"#/$defs/Position"},{"type":"null"}]},
      "reservation_started_tick": {"$ref":"#/$defs/Tick"},
      "destination_wait_ticks": {"type":"integer","minimum":0},
      "last_exclusive_position": {"anyOf":[{"$ref":"#/$defs/Position"},{"type":"null"}]},

      "target_location_id": {"$ref":"#/$defs/LocationId"},
      "item_owner_at_start": {"anyOf":[{"$ref":"#/$defs/CharacterId"},{"type":"null"}]}
    }
  }
}
```

`occupied_tiles_at_commit` 以 (y,x) 排序寫出，還原成引擎的格位集合。`null` 預留格表示已失去／釋放，最後獨占格未知與引擎未記錄須分清；新寫者須先驗起始格只有本人（現行 apply.ts:481–497 直接記起點），其後依 advance.ts:238–251 更新；`last_exclusive_position: null` 只代表從未有獨占格。依開始事件、在途動作與現行 path 還原其餘公開值，物件預留以 `state.objects[].occupied_by` 為準（server.ts:841–846）。舊檔先驗同局私有資料，否則用原初態與每次移動轉移重演最後一次路徑承諾與失敗的避障嘗試；無法區分就報 `PATH_EVIDENCE_MISSING`。無進行中行動可確定寫 `[]`。

**範例與測試。** `11-mid-path.json` 保存非避障的讓位改道後、另一人剛走進前方格的狀態；`negative/11-path-evidence.json` 分別以越界格、錯開始 ID、和有獨立歷史可揭露的旗標翻轉為單錯控制。`validate.py` 核對每個在途行動恰有一列、承諾格不重複且在地圖內、index 與路徑／現格相符、獨占預留不重複，語義控制交給重播。`packages/engine/test/movement.test.ts`、`apps/server/test/server.test.ts:1577–1732` 加原局與可攜匯入雙路：相同輸入／提交邊界逐 tick 核對下一個 `path_rerouted`、位置、路徑、end_tick、預留、**全部**續玩事件及逐版 state_hash；反向設已嘗試但無路，兩路都不再避障。用固定 ID 的錄製回應或比較存前已開始的行動，依 §4 處理新局識別。支援 #5、#6、§12(a)。

兩個切點都用引擎實際走出。讓位改道後有人進入承諾時空出的前格且旁有側路，釘住原局下一次改道的 actor、tick、cause ID；只換成存點占位集合就必少一筆。另一局先遇新障礙且當時無側路，存後再遇有側路的新障礙；真旗標抑制再試，單獨清成 false 就必多一筆。另在房界或改道中存檔，從已承諾的 target_location_id 還原選格與包裹見證者，勿用末格反推目的房。採用經比對的完整重演 runtime 或逐欄驗明的側錄，把結果交給真正的 stateFromSnapshot 續玩入口（packages/engine/src/validation.ts:219–237、movement.ts:282–295、advance.ts:924–927）。

### 5.3　道具的三種事實

schema:103–113,343–355 只有物品定義與 `ItemState.holder`。`packages/engine/src/sample.ts:187–192` 中布丁在冰箱，物主是文文；通用開局 `packages/engine/src/state.ts:38–42,93–96` 的物主可為 null。`apps/server/src/server.ts:884–896,1175–1186` 可攜還原把動作開始物主與原物主都從末態 holder 反推。`packages/engine/src/apply.ts:412–415` 讀的卻是開始時的 owner，`advance.ts:604–643` 用它決定偷吃他人物品取得的秘密。

```json
{
  "SavedItemOwner": {
    "type": "object",
    "additionalProperties": false,
    "required": ["item_id","owner_id"],
    "properties": {"item_id":{"$ref":"#/$defs/ItemId"},"owner_id":{"anyOf":[{"$ref":"#/$defs/CharacterId"},{"type":"null"}]}}
  }
}
```

`resume_evidence.item_owners` 為全物品表，顯式 null 表示已知無主；`in_flight[].item_owner_at_start` 為該次動作捕捉的物主，可為 null；當前持有人仍讀 `state.items[].holder.{kind,id}`（character/object/location/consumed）。各值依自己的來源保存、驗證、還原，移交／食用不能改寫開始證據。舊檔依同版已封存的開局物主與其後權威轉移復原；已證實的內建布丁可取文文，已證實的通用無主開局可取 null。缺從開局到動作開始的必要證據就報 `OWNER_EVIDENCE_MISSING`，不要把未知存成 null。同局私有紀錄中已明記 null 的 M6 修正另有 `apps/server/test/server.test.ts:1257–1299`，本案只擴可攜還原。

**範例與測試。** `12-pudding-owner.json` 及 `negative/12-owner-missing.json` 用冰箱布丁、換手、角色持有無主物品三種資料；缺 owner 列與顯式 null 要有不同結果。`validate.py` 核物品集／在途列完整、ID 唯一、非 null 物主與適用的 holder 都引用正確實體，拒絕以容器 ID 充作角色物主。`apps/server/test/server.test.ts` 新增以 `/saves/import` 讀入進食中存檔，驗三個值、食用後 holder、`knowledge_gained/sec_ate_pudding` 的條件與逐事件逐版摘要；對照已知無主者不多得知識。支援 #5、#6、§12(a)。

分兩局驗。內建局只驗冰箱 holder=obj_fridge、物主文文；偷吃局用測例專屬、釘版可重演的初始化器，開局即指定布丁物主為文文、holder 與 inventory 均指向另一名食用者（packages/engine/src/sample.ts:187–191、validation.ts:311–319）。由合法 consume 開始、在即將吃完時封存並走真正的 portable import；食用者獨處且還不知道秘密。完成後 holder=consumed，恰一筆 knowledge_gained 的 fact_id=sec_ate_pudding，cause 指向該完成事件。對照角色持有的已知無主物品，兩個 owner 均明記 null 且沒有新增秘密。再於偷吃完成後封存，fact_texts 由已釘版卡文及動態生成轉移取得，驗每個已知 fact 的原文，缺動態來源報 FACT_TEXT_EVIDENCE_MISSING。原局與匯入局下一份情境逐字比 known_facts，僅對各自局別及租約識別作一致映射後重算 digest；各原始 digest 仍各自驗。原事件只存 fact_id/via，直接拿 ID 當文字會改變情境（packages/engine/src/advance.ts:614–641、context.ts:244–250、apps/server/src/server.ts:1156–1165）。

## 6　戲劇租約、決策結果與生活事件

### 6.1　租約有工作才回 201

下文 `R=/v1/runs/:runId`。傳輸層將「HTTP 狀態 → body 定義或無本文」列為路由表；204 為零位元組，客戶端可映成 null。下列片段是**測例封套**，`status` 與 `body` 不在線上另包一層。

```json
{
  "DecisionHttpCase": {
    "oneOf": [
      {
        "type": "object",
        "additionalProperties": false,
        "required": ["status","body"],
        "properties": {
          "status":{"const":201},"body":{"$ref":"#/$defs/DramaticContext"},
          "headers":{"type":"object","additionalProperties":false,"required":["X-COG-Paid-Dispatch","X-COG-Cause-Id"],"properties":{"X-COG-Paid-Dispatch":{"const":"1"},"X-COG-Cause-Id":{"$ref":"#/$defs/Sha256"}}}
        },
        "if":{"required":["headers"],"properties":{"headers":true}},
        "then":{"properties":{"body":{"type":"object","required":["semantic_attempt_limit"],"properties":{"semantic_attempt_limit":true}}}},
        "else":{"properties":{"body":{"type":"object","properties":{"semantic_attempt_limit":false}}}}
      },
      {"type":"object","additionalProperties":false,"required":["status"],"properties":{"status":{"const":204}}}
    ]
  }
}
```

`POST R/decisions` 沿用 schema:806–813 的 `DecisionRequest`，必填 `schema_version, actor_id, kind`。現行 `apps/server/src/server.ts:572–624,1535–1645` 在局鎖內選最高優先且已到期、來源已提交、屬本局的戲劇起因。依序為 `addressed > interrupted > perceived_event > thread_beat > plan_complete`；普通 idle 與 need_urgent 交給規則。核發新租約，或重取同角色仍有效的開放租約，均回 `201 DecisionContext`（同 ID 與 digest）；無 request_id 型冪等鍵。尚未到期、無起因、角色不 active 或正在做不可中斷動作、或目前不提供的 `memory_summary` 回 **204 空本文**，memory_summary 在整理租約前直接返回，character_action 可整理失效租約，沒有新租約、扣款或供應商請求。局外角色回 `404 DECISION_NOT_FOUND`。硬停時仍准完成在途工作，對本來可新開的戲劇租約回 `429 RUN_BUDGET_EXHAUSTED`（新增行為）。`apps/web/src/api.ts:53–77,145–155` 已能讀空本文。

協商成功的 201（含重取）同時回 X-COG-Paid-Dispatch: 1、X-COG-Cause-Id: <Sha256> 及含 semantic_attempt_limit 的原情境。起因 ID 在發租時由 server 按 §7.3 計算並保存；兩個標頭均在本文與 digest 之外。重取依原租約的協商形狀，未協商的租約維持原本文，不授付費能力；204 不帶這兩個標頭。

相鄰收尾路由保留 `POST R/decisions/:decisionId/proposals` 的 `ActionProposal → 200 CommitResult`，`(run_id,proposal_id)` 同內容回 `replayed:true`，異內容 409；`POST …/:decisionId/abandon` 為 `AbandonRequest → 200 CommitResult`，忙碌而重新排程，或符合 §6.2 的零送件預算撤租，均回 204 空本文，沒有備援結果。abandon 沒有獨立冪等鍵，已結案再送按租約狀態回錯。兩者共用 epoch；另有 `404 DECISION_NOT_FOUND`、`410 DECISION_EXPIRED`、`409 DECISION_ALREADY_RESOLVED/STALE_CONTEXT`；提案可回 `409 IDEMPOTENCY_CONFLICT/CONTEXT_DIGEST_MISMATCH/ATTEMPTS_EXHAUSTED/TARGET_BUSY`、`422 ILLEGAL_ACTION/NO_PATH/CONTENT_REJECTED`；備援套用失敗沿用引擎對應錯誤。見 `apps/server/src/server.ts:1648–1739,1743–1789`。共通錯誤見 §7.1。

**驗證。** `13-decision-http.json` 包含 201 新建、重取、204 三種案例；`negative/13-body-on-204.json` 是 `{"status":204,"body":null}`，Python 驗封套拒收。`apps/server/test/server.test.ts:554–618,2105–2263` 驗原 ID 重取及無工作後租約數、帳本數均未增加；`apps/web/src/api.test.ts` 驗空本文從不呼叫 `response.json()`，`tests/acceptance/src/acceptance-1.spec.ts` 驗無起因不送件。舊租約的付費資格不隨存檔移轉。支援 #1、#5、#9。

新戲劇發件、戲劇側錄及 201 測例採下列具名定義；通用 v1 DTO 照舊。這些新發件由 Python／服務核 source_event_id 已在本局提交、actor 可感知且起因按原規則到期，issue 與當下候選相符；pending 可尚未到期。可中斷的 active 角色仍可回 201。server.test.ts 量 HTTP 204 的原始 body 長度為 0、無新增租約與預扣，硬停且無工作仍 204。同一觀測器先取一次有戲劇起因的 201；acceptance-1.spec.ts 從已提交事件追回該次派工，再量安靜段的零 POST 增量。用同局雙 addressed 測例加一條 portable 對照。參見 apps/server/test/server.test.ts:1213–1254、packages/engine/src/context.ts:37–56。

```json
{
  "DramaticPending": {
    "allOf": [
      {"$ref":"#/$defs/PendingDecision"},
      {
        "type": "object",
        "properties": {"reason":{"$ref":"#/$defs/DramaticReason"},"source_event_id":{"$ref":"#/$defs/EventId"}}
      }
    ]
  },
  "DramaticContext": {
    "allOf": [
      {"$ref":"#/$defs/DecisionContext"},
      {
        "type": "object",
        "properties": {
          "kind": {"const":"character_action"},
          "trigger": {
            "type": "object",
            "properties": {"reason":{"$ref":"#/$defs/DramaticReason"},"source_event_id":{"$ref":"#/$defs/EventId"}}
          }
        }
      }
    ]
  }
}
```

### 6.2　決策紀錄與來源

`apps/server/src/database.ts:29–48,320–327,1113–1118,1218–1224,1246,1340–1345` 已記錄發件次序與租約狀態。`apps/server/src/server.ts:1609–1643,1723–1738,1771–1786` 的 model 結果含 `actor_id/reason/source_event_id/issued_tick/order/result`，fallback 另記 `abandon_reason` 及可省略的 `attempts_used`。`order` 是發租約次序，同 tick 可有多筆；提交次序由 `result.state_version` 與事件 seq 表示。schema:718–743 已有 `source` 六種值，schema:746–755 僅描述 pending，均不能完整表示結案歷史。

新增 `SaveSnapshot.decision_records`，值為 `array<DramaticDecisionRecord>`，1.1 寫者輸出當前時間線已實際提交的模型／備援輪次，空陣列亦明記。未結案起因另存 §5.1；`expired/load_invalidated` 留在稽核帳，沒有虛構的 CommitResult。以下定義之 `outcome` 對應 DB 同名欄位。

```json
{
  "DramaticReason": {"type":"string","enum":["addressed","interrupted","perceived_event","thread_beat","plan_complete"]},
  "DramaticDecisionRecord": {
    "type": "object",
    "additionalProperties": false,
    "required": ["decision_id","actor_id","reason","source_event_id","issued_tick","order","outcome","result","dispatch_kind","dispatch_ids"],
    "properties": {
      "decision_id": {"$ref":"#/$defs/DecisionId"},
      "actor_id": {"$ref":"#/$defs/CharacterId"},
      "reason": {"$ref":"#/$defs/DramaticReason"},
      "source_event_id": {"$ref":"#/$defs/EventId"},
      "issued_tick": {"$ref":"#/$defs/Tick"},
      "order": {"type":"integer","minimum":1},
      "outcome": {"type":"string","enum":["model","fallback"]},
      "abandon_reason": {"type":"string","enum":["aborted","timeout","refused","parse_failed","budget"]},
      "attempts_used": {"type":"integer","minimum":0,"maximum":3},

      "dispatch_kind": {"type":"string","enum":["paid","mock","none"]},
      "dispatch_ids": {"type":"array","items":{"$ref":"#/$defs/BudgetRequestId"},"uniqueItems":true},
      "result": {"allOf":[{"$ref":"#/$defs/CommitResult"},{"type":"object","properties":{"events":{"type":"array","items":{"$ref":"#/$defs/WriterEvent11"}}}}]}
    },
    "allOf": [
      {
        "if": {"properties":{"outcome":{"const":"fallback"}}},
        "then": {"required":["abandon_reason"],"properties":{"abandon_reason":true}},
        "else": {"properties":{"abandon_reason":false,"attempts_used":false}}
      }
    ]
  }
}
```

正常日常動作記 `source:"rule"`；已實際派給模型／mock 的輪次失敗或放棄後，由規則代決的開始動作（若有）記 `source:"fallback"`；核准的模型動作保留 `source:"model"`。其他後果仍按實際事件來源寫。日常規則、發件重試與僅過期的租約不計入已結案的模型決策分母；同決策結案唯一。見 `docs/plan/02-spec-revision.md:60–62`、`packages/engine/src/advance.ts:706–726`、`packages/engine/src/fallback.ts:96–101,151–178`。不對規則日常偽造決策紀錄。每列 actor/決策/開始原因/結果引用須能在本時間線找到，來源 tick ≤ issued_tick ≤ result.sim_tick，結果及內嵌 events 屬本局；model 有 proposal ID，fallback 的 `result.proposal_id=null`。依 order 排序，唯一但可斷號。匯入可攜新局時對內嵌的 run_id 一併重映，原始證據可另查；截斷時間線不得混入讀檔後捨棄的決策。

1.1 的 result.events 同時受 WriterEvent11 約束。validate.py 與 server 在同一輸出局別下按 seq 唯一查到頂層原事件，逐欄比整個物件。14 的反例只改內嵌 knowledge_gained 加 legacy_note，或只刪內嵌完成事件的 payload_version，應於 schema 拒絕；只改內嵌合法 log_text 則於副本比對拒絕。通用 CommitResult 仍可讀舊例 04。

舊檔缺此欄表示缺紀錄，與確知零輪有別；由匹配的 DB 紀錄、提案及歷史可確定多少便報多少，不以 event 序號推算發件 order 或失敗類別。`14-decisions.json` 放同 tick 兩角色逆序完成、一次正常日常和一次 timeout 備援；`negative/14-wrong-cause.json` 指到他局／未提交事件。`validate.py` 核因果、order、result ID 與 fallback 欄；`apps/server/test/server.test.ts:554–618` 加存讀、branch、重送不重複及匯入不恢復舊租約。`tests/acceptance/src/acceptance-9.spec.ts` 驗最近 20 個已結案模型決策，6 筆備援未熔斷、7 筆暫停，插入 rule 不影響比例（路線圖:60）。支援 #1、#4、#6、#8、#9。

成功提案重播前核 URL、本文、記錄的 run/decision/proposal 皆一致，換 decision 路徑回 404 DECISION_NOT_FOUND；同身分異本文 409。現行先依 (run,proposal) 命中即回 200，失敗重送可再扣 attempts（apps/server/src/server.ts:1648–1688,1698–1726）。建議持久化已計次的合法身分／本文及拒絕結果，重送回原錯不再計次；修正本文另用新 proposal_id。起因採初次提交時不可重用的身分（原段、分支及來源事件、actor、reason），讀舊檔重用 seq 不得繼承另一事件次數，原起因重發才繼承。錢帳仍以 run 為界。最近 20 筆依實際結案版／seq，不按發件 order；加入第 20 筆窗界的反序結案控制。

分開記錄語義嘗試、實際傳輸、付費許可與熔斷分母。舊 max_model_calls 依 schema:441–446 限首次與修復；目前 maxModelCalls=1 仍准截斷另扣一通（apps/server/test/server.test.ts:2493–2497,2526–2550）。建議 1.1 在協商新派工能力後另發 semantic_attempt_limit（1–3，首次與語義修復合計）、每個語義嘗試最多一次截斷加倍，已確認可重試的供應商錯誤另受 §7.3 的傳輸次序與上限約束；舊能力不越原上限。每次 POST 取一次權，未知照扣。決策紀錄另保存 dispatch_kind（paid/mock/none）與已觀測的邏輯呼叫身分；付費許可遭遺失不能自證已 POST。熔斷計入確有送模型或測試 mock 且已結案的決策，每個決策一次，分子為其中 fallback。零送件預算放棄、mock 成功及只有 routine_protected 沒有 action_started 的備援分別測來源、計數與分母（packages/engine/src/fallback.ts:86–108、apps/web/src/scheduler.ts:343–356）。

已開租但硬停、尚無任何付費 claim 或 mock 派送時，POST …/abandon（reason=budget、attempts_used=0）在局鎖內回 204 空本文。交易撤租，仍有效的戲劇起因依原身分去重排回，記 close_lease 與獨立稽核 outcome=budget_deferred、dispatch_kind=none、dispatch_ids=[]。沒有世界 batch、CommitResult 或 decision_records 列；已 claim 而回應遺失依 §7.3 待結算。以可正常行動且未受 routine_protected 保護的角色驗無新動作／事件，tick、版號、摘要、呼叫數與熔斷分母不變；硬停期間不再發租，玩家恢復後同起因恰派一次。舊檔已有的 fallback 仍照原事件播放。現行一般 abandon 會套用備援，見 apps/server/src/server.ts:1743–1788、schema:756–768。

### 6.3　版本化 action_completed

schema:718–744 的完成事件 payload 只驗為物件。現行 `packages/engine/src/entertainment.ts:10–26,61–89` 已定義版本與分類；`packages/engine/src/advance.ts:514–530,577–599` 寫入實際 `max(0, fun_before − fun_after)`，有下限截斷時會小於內容表標稱值。沿用裁決 4（`docs/plan/README.md:45`）。新增定義如下。

```json
{
  "PayloadActionCompletedM6": {
    "type": "object",
    "additionalProperties": false,
    "required": ["payload_version","action_type","target_id"],
    "properties": {
      "payload_version": {"const":"action_completed.m6e.v1"},
      "action_type": {"$ref":"#/$defs/ActionType"},
      "target_id": {"type":"string","maxLength":50},
      "item_id": {"$ref":"#/$defs/ItemId"},
      "item_mode": {"type":"string","enum":["consume","give","place"]},
      "entertainment_kind": {
        "anyOf": [
          {"type":"string","enum":["watch_tv","desk_work","watch_rain"]},
          {"type":"string","pattern":"^affordance:aff_[a-z0-9_]{1,40}$"}
        ]
      },
      "actual_fun_reduction": {"type":"integer","minimum":0,"maximum":100},
      "plan_completed": {"const":true}
    },
    "dependentRequired": {
      "item_id": ["item_mode"],
      "item_mode": ["item_id"],
      "entertainment_kind": ["actual_fun_reduction"],
      "actual_fun_reduction": ["entertainment_kind"]
    },
    "allOf": [
      {
        "if": {"required":["entertainment_kind"],"properties":{"entertainment_kind":true}},
        "then": {"properties":{"action_type":{"const":"interact_with"}}}
      },
      {
        "if": {"properties":{"action_type":{"const":"use_item"}}},
        "then": {"required":["item_id","item_mode"],"properties":{"item_id":true,"item_mode":true}},
        "else": {"properties":{"item_id":false,"item_mode":false}}
      }
    ]
  }
}
```

只新增下列寫者定義。通用 CommittedEvent、CommitResult、AdvanceResponse、CreateRunResponse、EventsPage 保留原事件讀法。1.1 寫出這些 DTO 時另用 WriterEvent11 驗其中每個新事件，含決策結果內嵌事件；完整 1.1 快照由 §3.1 選擇嚴格分支。相容 reader 對已有相同 marker 及額外欄的舊事件照收。未知 marker 可驗鏈及看原文，若影響精確續玩回 PAYLOAD_VERSION_UNSUPPORTED；可支援版本缺必要收益證據回 ENTERTAINMENT_EVIDENCE_MISSING。

```json
{
  "WriterEvent11": {
    "allOf": [
      {"$ref":"#/$defs/CommittedEvent"},
      {
        "type": "object",
        "if": {"properties":{"type":{"const":"action_completed"}}},
        "then": {"properties":{"payload":{"$ref":"#/$defs/PayloadActionCompletedM6"}}}
      },
      {
        "type": "object",
        "if": {"properties":{"type":{"const":"environment_event"}}},
        "then": {
          "properties": {"payload":{"oneOf":[{"$ref":"#/$defs/MovementBody"},{"$ref":"#/$defs/DirectorBody"}]}}
        }
      },
      {
        "type": "object",
        "if": {"properties":{"type":{"const":"action_interrupted"}}},
        "then": {"properties":{"payload":{"$ref":"#/$defs/InterruptionBody"}}}
      },
      {
        "type": "object",
        "if": {"properties":{"type":{"const":"item_transferred"}}},
        "then": {"properties":{"payload":{"$ref":"#/$defs/TransferBody"}}}
      },
      {
        "type": "object",
        "if": {"properties":{"type":{"const":"knowledge_gained"}}},
        "then": {"properties":{"payload":{"$ref":"#/$defs/KnowledgeBody"}}}
      },
      {
        "type": "object",
        "if": {"properties":{"type":{"const":"decision_fallback"}}},
        "then": {"properties":{"payload":{"$ref":"#/$defs/FallbackBody"}}}
      }
    ]
  },
  "MovementBody": {
    "type": "object",
    "additionalProperties": false,
    "required": ["kind","position","path","end_tick","ticks_per_tile","destination"],
    "properties": {
      "kind": {"enum":["movement_timing","path_rerouted","movement_waited"]},
      "position": {"$ref":"#/$defs/Position"},
      "path": {"type":"array","items":{"$ref":"#/$defs/Position"}},
      "end_tick": {"$ref":"#/$defs/Tick"},
      "ticks_per_tile": {"type":"number","exclusiveMinimum":0,"maximum":5},
      "destination": {"$ref":"#/$defs/Position"}
    }
  },
  "DirectorBody": {
    "type": "object",
    "additionalProperties": false,
    "required": ["kind","template_id","location_id"],
    "properties": {
      "kind": {"type":"string","pattern":"^env_[a-z0-9_]{1,40}$"},
      "template_id": {"type":"string","pattern":"^env_[a-z0-9_]{1,40}$"},
      "location_id": {"$ref":"#/$defs/LocationId"},
      "phase": {"const":"noticed"}
    }
  },
  "InterruptionBody": {
    "oneOf": [
      {
        "type": "object",
        "additionalProperties": false,
        "required": ["action_type","position","path","end_tick","ticks_per_tile"],
        "properties": {
          "action_type": {"$ref":"#/$defs/ActionType"},
          "position": {"$ref":"#/$defs/Position"},
          "path": {"type":"array","items":{"$ref":"#/$defs/Position"}},
          "end_tick": {"$ref":"#/$defs/Tick"},
          "ticks_per_tile": {"type":"number","exclusiveMinimum":0,"maximum":5},
          "reason": {"enum":["NO_PATH","TARGET_BUSY"]}
        }
      },
      {
        "type": "object",
        "additionalProperties": false,
        "required": ["action_type","reason"],
        "properties": {"action_type":{"$ref":"#/$defs/ActionType"},"reason":{"const":"TARGET_BUSY"}}
      }
    ]
  },
  "TransferBody": {
    "type": "object",
    "additionalProperties": false,
    "required": ["item_id","from_id","to_id"],
    "properties": {
      "item_id": {"$ref":"#/$defs/ItemId"},
      "from_id": {"$ref":"#/$defs/CharacterId"},
      "to_id": {"$ref":"#/$defs/CharacterId"}
    }
  },
  "KnowledgeBody": {
    "oneOf": [
      {
        "type": "object",
        "additionalProperties": false,
        "required": ["fact_id","via","from_id"],
        "properties": {
          "fact_id": {"$ref":"#/$defs/FactId"},
          "via": {"const":"told"},
          "from_id": {"$ref":"#/$defs/CharacterId"}
        }
      },
      {
        "type": "object",
        "additionalProperties": false,
        "required": ["fact_id","via"],
        "properties": {"fact_id":{"$ref":"#/$defs/FactId"},"via":{"const":"witnessed"}}
      }
    ]
  },
  "FallbackBody": {
    "type": "object",
    "additionalProperties": false,
    "required": ["reason","trigger_reason","trigger_not_before_tick"],
    "properties": {
      "reason": {"const":"routine_protected"},
      "trigger_reason": {"$ref":"#/$defs/DramaticReason"},
      "trigger_not_before_tick": {"$ref":"#/$defs/Tick"}
    }
  }
}
```

`15-joy-completed.json` 含實降小於名目、降幅零、無娛樂欄的普通動作；`negative/15-missing-drop.json` 只刪配對欄，再測負數、錯種類。`validate.py` 由事件 seq 及 tick 重建定點耐受（每點實降加 10，上限 1000，每 tick 減 1，下限 0；>500 排除，<300 恢復），與封存基準比。只有同版規則的完整證據才可為舊事件導出收益；歷史規則若本來沒有耐受就依原版處理，缺資料不能把所有收益當零。`packages/engine/test/m6e.test.ts:650–715` 及 `apps/server/test/server.test.ts` 驗 0.40 的兩條不同歷史、0.50/0.30 邊界、動作中斷無收益、存讀及匯入重建結果。支援 #6、#8、§12(a)(b)。

正反例含舊合法 marker 加 legacy_note 的獨立事件及未標記快照（通用 reader 接受），另驗新寫者漏 marker、wait 帶物品、use_item 缺欄。語義驗證從開始事件、凍結 affordance 與原規則算分類；已知看電視同刪兩娛樂欄仍應失敗。固定完成前 fun 小於標稱收益及恰為零，先用權威前後值預算唯一降幅，再驗 marker、kind、實降與獨立耐受；把非零偽成零亦失敗。不能只用事件自報的降幅當預期。

## 7　預算 API 與伺服器帳本

### 7.1　端點、授權與錯誤

以下是這次須發佈的 HTTP 對照。`owned` 查 session 的玩家與局；`epoch` 另須已 claim 且送目前的 `X-Run-Lock-Epoch`，在局鎖內處理。有封閉本文 DTO 的寫入會拒絕未知欄；claim 與 load 忽略本文。成功的兩個 PUT 許可路由一律 200，包含第一次預扣。`apps/server/src/server.ts:1268–1301,1352–1395,1873–2077`。

| 路由 | 權限、輸入 → 成功 | 個別失敗（共通項列於下方） |
|---|---|---|
| GET R/budget | owned；無 body → 200 BudgetReport | 查無局 |
| PUT R/budget/limits | epoch；BudgetLimitsRequest → 200 BudgetLimitsResponse；整組取代，不需 request ID，同值設定不累加 | 驗欄、局鎖 |
| PUT R/budget/requests/:requestId | epoch；BudgetPermitRequest → 200 BudgetPermitResponse；鍵為 (run_id, requestId) | 400 VERSION_UNSUPPORTED；404 DECISION_NOT_FOUND；410 DECISION_EXPIRED；409 DECISION_ALREADY_RESOLVED／IDEMPOTENCY_CONFLICT／ATTEMPTS_EXHAUSTED；429 RATE_LIMITED／RUN_BUDGET_EXHAUSTED |
| PUT R/budget/requests/:requestId/settlement | owned；BudgetSettlementRequest → 200 BudgetSettlementResponse；同一預扣鍵 | 404 DECISION_NOT_FOUND（該局沒有這筆 request）；409 IDEMPOTENCY_CONFLICT |
| POST R/usage | epoch；UsageReport → 204 空本文；累計量逐欄取最大值 | 驗欄、局鎖 |
| POST R/advance | epoch；原 AdvanceRequest → 200 AdvanceResponse | 硬停須用已定義的 stopped_by=budget；允許讀取、存檔、回放 |
| POST R/decisions | epoch；見 §6.1 的 201／204 | 除該節錯誤另有驗欄、局鎖 |
| POST /v1/runs | session；CreateRunRequest → 201 CreateRunResponse，每次新建 | 422 SCHEMA_INVALID／UNKNOWN_FIELD，見 §3 |
| GET R、GET R/state | owned；無本文 → 200 RunSummary、WorldState | 404 RUN_NOT_FOUND |
| POST R/claim | owned；不查舊 epoch，忽略本文 → 200 ClaimResponse，每次成功遞增 epoch | 404 RUN_NOT_FOUND |
| GET R/events | owned；after_seq 預設 0（非負整數），limit 預設 100（1–500）→ 200 EventsPage；空頁沿用 after_seq | owner 後驗查詢，422 SCHEMA_INVALID |
| POST R/decisions/:decisionId/proposals、…/abandon | epoch；ActionProposal／AbandonRequest → 200 CommitResult，abandon 另有 204 | 身分、租約、冪等及引擎錯誤依 §6.1–2 |
| POST R/saves | epoch；CreateSaveRequest → 201 CreateSaveResponse，每次新建 | 422 SCHEMA_INVALID／UNKNOWN_FIELD |
| GET /v1/saves/:saveId/export | owner；無本文 → 200 SaveSnapshot；format=portable 回 200 ImportBody，附證舊局必用 §5.1 封套 | 404 RUN_NOT_FOUND，portable 缺還原證據 422 SCHEMA_INVALID（restore_issues 見 §5.1），自檢失敗 500 INTERNAL |
| POST /v1/saves/:saveId/load | owner 查存檔與形狀，再查對應局 epoch、鏈與末態；忽略本文 → 200 LoadSaveResponse，每次成功切換時間線 | 404、423、422，版本不支援 400 |
| POST /v1/saves/import | session；現行 SaveSnapshot，提議 ImportBody → 201 ImportSaveResponse，每次成功另建局與存檔 | 先形狀再歷史再還原，422／400；容量見 §8 |

**失敗順序。** 現行錯誤沿用 ErrorResponse（schema:838–883）。先解析 HTTP JSON，再依路由查 owner（查無局／他人 404 RUN_NOT_FOUND），需寫入的既有局另查 epoch（423 RUN_LOCKED）。claim、load 不驗本文鍵；只有 budget requestId 有顯式路徑格式 422，其他壞 ID 通常在查詢時回 404。封閉本文未知欄 422 UNKNOWN_FIELD，形狀或預算 schema_version 錯回 422 SCHEMA_INVALID；permit 模型／價表不支援回 400 VERSION_UNSUPPORTED，現行 settlement 缺釘價且查不到 model 也可回 400。新 permit 查租約才有忙碌或失效回 410；既有帳 replay 在前，proposal stale 為 409，abandon 忙碌為 204。伺服器未預期錯誤 500 INTERNAL。429 RATE_LIMITED 用 wait_and_retry，429 RUN_BUDGET_EXHAUSTED 用 stop。舊預算錯誤的 violations.path=/budget/status 是相容例外；新錯誤以 budget_failure／restore_issues／request_issue 表達，保留 proposal violations.path 原義。apps/server/src/server.ts:194–224,291–304,1289–1301,1314–1349,1648–1707,1747–1763,1913–1946,2020–2030、apps/server/src/errors.ts:20–39,64–91。

合入 `ErrorResponse.error.properties` 的欄位及新定義如下。`blocked_by` 列出這筆申請卡在哪些額度；`exhausted_limits`（下節）只列真正用盡的項目。checked requestId 與伺服器產生的 `ErrorResponse.request_id`（追蹤 HTTP 錯誤）是兩種不同 ID。

通用 HTTP 定義如下（apps/server/src/server.ts:1414–1442,1792–1870）。label 可空，另驗 JS UTF-16 長度 ≤60；事件按 seq 升序。Python 與套件測例各以一個 DTO 驗空頁、空 label、缺必填及長度超限，服務測重送副作用。

```json
{
  "ClaimResponse": {
    "type": "object",
    "additionalProperties": false,
    "required": ["schema_version","run_id","run_lock_epoch"],
    "properties": {
      "schema_version": {"$ref":"#/$defs/SchemaVersion"},
      "run_id": {"$ref":"#/$defs/RunId"},
      "run_lock_epoch": {"type":"integer","minimum":1}
    }
  },
  "EventsPage": {
    "type": "object",
    "additionalProperties": false,
    "required": ["schema_version","events","next_after_seq"],
    "properties": {
      "schema_version": {"$ref":"#/$defs/SchemaVersion"},
      "events": {"type":"array","items":{"$ref":"#/$defs/CommittedEvent"}},
      "next_after_seq": {"type":"integer","minimum":0}
    }
  },
  "CreateSaveRequest": {
    "type": "object",
    "additionalProperties": false,
    "required": ["label"],
    "properties": {"label":{"type":"string","maxLength":60}}
  },
  "CreateSaveResponse": {
    "type": "object",
    "additionalProperties": false,
    "required": ["schema_version","save_id"],
    "properties": {"schema_version":{"$ref":"#/$defs/SchemaVersion"},"save_id":{"$ref":"#/$defs/SaveId"}}
  }
}
```

```json
{
  "BudgetDimension": {"type":"string","enum":["calls","usd","tokens"]},
  "BudgetFailure": {
    "type": "object",
    "additionalProperties": false,
    "required": ["reason","blocked_by"],
    "properties": {
      "reason": {"type":"string","enum":["exhausted","insufficient_balance","pending"]},
      "blocked_by": {"type":"array","items":{"$ref":"#/$defs/BudgetDimension"},"uniqueItems":true,"minItems":1}
    }
  }
}
```

```json
{
  "request_issue": {
    "type": "object",
    "additionalProperties": false,
    "required": ["code","request_pointer"],
    "properties": {"code":{"const":"FIELD_COMBINATION"},"request_pointer":{"type":"string","pattern":"^/"}}
  },
  "budget_failure": {"$ref":"#/$defs/BudgetFailure"}
}
```

### 7.2　上限、餘額與硬停

`apps/server/src/server.ts:128–138,237–252,378–404,1873–1908` 的 GET 多 `requests`、設定上限的 PUT 沒有。`GET R` 的摘要也含 `usage, memory_counts, budget`（同檔:1414–1431），前端本機型別 `apps/web/src/api.ts:30–40` 漏列後兩者。以下形狀將數字與 threshold 原因分開；`thresholds` 為提議新增的選填物件，1.1 讀者可從舊數字重算當刻閾值，舊回應無從證明曾硬停或已由玩家恢復，須向已升級的權威帳重新取值。所有傳輸金額是美元，SQLite 以十億分之一美元的整數記帳，PUT 上限取 `round(max_usd × 10⁹)`。

```json
{
  "BudgetAmounts": {
    "type": "object",
    "additionalProperties": false,
    "required": ["calls","usd","tokens"],
    "properties": {
      "calls": {"type":"integer","minimum":0},
      "usd": {"type":"number","minimum":0},
      "tokens": {"type":"integer","minimum":0}
    }
  },
  "BudgetUsed": {
    "type": "object",
    "additionalProperties": false,
    "required": ["calls","settled_usd","reserved_usd","settled_tokens","reserved_tokens"],
    "properties": {
      "calls": {"type":"integer","minimum":0},
      "settled_usd": {"type":"number","minimum":0},
      "reserved_usd": {"type":"number","minimum":0},
      "settled_tokens": {"type":"integer","minimum":0},
      "reserved_tokens": {"type":"integer","minimum":0}
    }
  },
  "BudgetThresholds": {
    "type": "object",
    "additionalProperties": false,
    "required": ["warning_limits","exhausted_limits","hard_stopped","awaiting_resume","waiting_for_settlement"],
    "properties": {
      "warning_limits": {"type":"array","items":{"type":"string","enum":["calls","usd"]},"uniqueItems":true},
      "exhausted_limits": {"type":"array","items":{"$ref":"#/$defs/BudgetDimension"},"uniqueItems":true},
      "awaiting_resume": {"type":"boolean"},
      "waiting_for_settlement": {"type":"boolean"},
      "hard_stopped": {"type":"boolean"}
    }
  },
  "BudgetState": {
    "type": "object",
    "additionalProperties": false,
    "required": ["limits","used","available"],
    "properties": {
      "limits": {"$ref":"#/$defs/BudgetAmounts"},
      "used": {"$ref":"#/$defs/BudgetUsed"},
      "available": {"$ref":"#/$defs/BudgetAmounts"},
      "thresholds": {"$ref":"#/$defs/BudgetThresholds"}
    }
  },
  "BudgetLimitsRequest": {
    "type": "object",
    "additionalProperties": false,
    "required": ["schema_version","max_calls","max_usd","max_tokens"],
    "properties": {
      "schema_version": {"$ref":"#/$defs/SchemaVersion"},
      "max_calls": {"type":"integer","minimum":0,"maximum":10000000},
      "max_usd": {"type":"number","minimum":0,"maximum":1000000},
      "max_tokens": {"type":"integer","minimum":0,"maximum":1000000000}
    }
  },
  "BudgetRequestId": {"type":"string","pattern":"^[a-z0-9][a-z0-9._:-]{7,99}$"},
  "RequestVariant": {"type":"string","enum":["initial","truncation_retry","provider_retry"]},
  "BudgetEntry": {
    "type": "object",
    "additionalProperties": false,
    "required": [
      "request_id",
      "decision_id",
      "request_variant",
      "retry_of_request_id",
      "state",
      "reserved_usd",
      "actual_usd"
    ],
    "properties": {
      "request_id": {"$ref":"#/$defs/BudgetRequestId"},
      "decision_id": {"$ref":"#/$defs/DecisionId"},
      "request_variant": {"$ref":"#/$defs/RequestVariant"},
      "retry_of_request_id": {"anyOf":[{"$ref":"#/$defs/BudgetRequestId"},{"type":"null"}]},
      "state": {"type":"string","enum":["reserved","usage_unknown","settled"]},
      "reserved_usd": {"type":"number","minimum":0},
      "dispatch": {"$ref":"#/$defs/PaidDispatch"},
      "pricing_evidence": {"$ref":"#/$defs/PricingEvidence"},
      "reserved_tokens": {"type":"integer","minimum":0},
      "actual_usd": {"anyOf":[{"type":"number","minimum":0},{"type":"null"}]}
    },
    "allOf": [
      {
        "if": {"properties":{"state":{"const":"settled"}}},
        "then": {"properties":{"actual_usd":{"type":"number","minimum":0}}},
        "else": {"properties":{"actual_usd":{"type":"null"}}}
      },
      {
        "if": {"properties":{"request_variant":{"const":"initial"}}},
        "then": {"properties":{"retry_of_request_id":{"type":"null"}}},
        "else": {"properties":{"retry_of_request_id":{"$ref":"#/$defs/BudgetRequestId"}}}
      }
    ]
  },
  "BudgetLimitsResponse": {
    "type": "object",
    "additionalProperties": false,
    "required": ["schema_version","run_id","limits","used","available"],
    "properties": {
      "schema_version": {"$ref":"#/$defs/SchemaVersion"},
      "run_id": {"$ref":"#/$defs/RunId"},
      "limits": {"$ref":"#/$defs/BudgetAmounts"},
      "used": {"$ref":"#/$defs/BudgetUsed"},
      "available": {"$ref":"#/$defs/BudgetAmounts"},
      "thresholds": {"$ref":"#/$defs/BudgetThresholds"}
    }
  },
  "BudgetReport": {
    "type": "object",
    "additionalProperties": false,
    "required": ["schema_version","run_id","limits","used","available","requests"],
    "properties": {
      "schema_version": {"$ref":"#/$defs/SchemaVersion"},
      "run_id": {"$ref":"#/$defs/RunId"},
      "limits": {"$ref":"#/$defs/BudgetAmounts"},
      "used": {"$ref":"#/$defs/BudgetUsed"},
      "available": {"$ref":"#/$defs/BudgetAmounts"},
      "thresholds": {"$ref":"#/$defs/BudgetThresholds"},
      "requests": {"type":"array","items":{"$ref":"#/$defs/BudgetEntry"}}
    }
  },
  "RunSummary": {
    "type": "object",
    "additionalProperties": false,
    "required": [
      "schema_version",
      "run_id",
      "state_version",
      "sim_tick",
      "state_hash",
      "event_count",
      "world_config",
      "state",
      "memory_counts",
      "usage",
      "budget"
    ],
    "properties": {
      "schema_version": {"$ref":"#/$defs/SchemaVersion"},
      "scheduler_mode": {"enum":["paid","mock"]},
      "run_id": {"$ref":"#/$defs/RunId"},
      "state_version": {"$ref":"#/$defs/StateVersion"},
      "sim_tick": {"$ref":"#/$defs/Tick"},
      "state_hash": {"$ref":"#/$defs/Sha256"},
      "event_count": {"type":"integer","minimum":0},
      "world_config": {"$ref":"#/$defs/WorldConfig"},
      "state": {"$ref":"#/$defs/WorldState"},
      "memory_counts": {
        "type": "object",
        "propertyNames": {"$ref":"#/$defs/CharacterId"},
        "additionalProperties": {"type":"integer","minimum":0}
      },
      "usage": {"$ref":"#/$defs/UsageReport"},
      "budget": {"$ref":"#/$defs/BudgetState"}
    }
  }
}
```

**計算方式。** `apps/server/src/database.ts:842–846,1069–1110` 的 calls 是舊基線加已核准列數；settled 含舊基線，reserved 是所有未結上界，available 各維度最少為 0。GET 逐筆依建立次序列出，`reserved/usage_unknown` 的 actual_usd 為 null。顯示已花、預留、可用次數與美元，另顯示 token 上限。以下決策以整數最小單位比較，順序固定 calls、usd、tokens。

| 判準 | 行為 |
|---|---|
| 次數或美元正上限達 80%（預設 480／US$0.40） | 建議美元警告用已結加預留，UI 顯示兩者；warning_limits 列已達 80% 的主額度，硬停顯示優先。維持發送頻率與戲劇種類 |
| calls 已核准數 ≥ 上限、美元已結 ≥ 上限、或已結 token ≥ 上限 | exhausted_limits 可同列多項；該維度上限為 0 立即算耗盡。hard_stopped 表示本刻確有維度耗盡，另鎖存 awaiting_resume。最後一筆已核准者可完成／結算；凍結世界，advance 回原 tick、版號、state_hash 與空 events，保留到期待辦，禁止新租約與新許可 |
| 已結未達限，暫時占額釋放後容得下這筆 | 等待結算，許可回 429 RATE_LIMITED、reason=pending；不能再送，暫占滿任一維度時 waiting_for_settlement=true，直接 advance 回 stopped_by=budget、原 tick／版／摘要與空事件 |
| 已結未達限，釋放全部占額仍容不下這筆上界 | 429 RUN_BUDGET_EXHAUSTED、reason=insufficient_balance；顯示不足的維度，保留真實餘額，不把 exhausted_limits 填滿 |

硬停後仍可存檔、看事件與回放；玩家調整上限或結算出現可用額度且明確恢復時才繼續跑。暫停中的保留額不得因重新整理而消失。`docs/plan/02-spec-revision.md:195–200`、`docs/plan/04-roadmap-milestones.md:57–58,102`。歷史玩家上限保留；同一局 load 僅回溯模擬時間線。可攜 import 建新局與獨立帳，不移轉舊局可送件的權利或在途債務，舊局持續可對帳。`apps/server/src/database.ts:1304–1356,1360–1375`。

提議將付費／mock 模式釘在 run 的排程設定，伺服器按該模式決定 advance 所讀帳；mock 另帳預設不限，不能替真 POST 核准。付費上限清空不可把空字串送成 0：取消編輯或明確恢復預設值；0 為明確硬停。token 保留獨立 80% 提示，warning_limits 只列兩項主額度。hard_stopped、awaiting_resume、waiting_for_settlement 三旗分開；前者或後兩者任一為真均禁止世界推進。在途占滿顯示等待，結算後若未曾硬停可恢復；確實硬停的 awaiting_resume 在同局 DB 持久化，調高限額只更新數字。GET budget／claim 後重新取狀態。提議新增 POST R/budget/resume（epoch，空物件 → 200 BudgetLimitsResponse，同狀態可重送）；在交易內檢查三項尚有可用及已知下一通上界容得下，未滿足按本表 429，滿足才清旗。同局 load 不回溯帳及旗標。portable import 明示按新局預設限額另起帳，即使來源有更低自訂額或已硬停；原鍵只能在原局晚結，二次匯入仍為新帳。依據為 apps/web/src/app.tsx:218–225、budget-guard.ts:136–159、apps/server/src/database.ts:747–772,1368–1375。

建局 POST /v1/runs 的 scheduler_mode 為選填，升級的 web 明送玩家選的 paid 或 mock。目前兩種選擇的請求相同（apps/web/src/app.tsx:184,507,581、api.ts:91–98）。省略時採 paid，以原局付費帳為限；舊 DB 無模式亦如此，已升級的 mock 局明記 mock。import 新局預設 paid。建立局時一併落盤，第一個 advance 即生效，同局 load、重啟與換頁沿用；新 server 的 GET R 必回 scheduler_mode，舊回應可缺。mock 局不得領付費許可（409 IDEMPOTENCY_CONFLICT）。用同世界、卡、seed 建兩局，重啟後 GET 核所選模式，將付費額度設為零，在無戲劇屏障的同一切點，paid 的 advance 凍結、mock 恰推進要求的 tick，兩者無付費 POST。

apps/server/test/server.test.ts 的 `omitted_scheduler_mode_uses_paid_budget` 另送舊 web 原樣的 {world_config, profiles}（apps/web/src/api.ts:91–98），重啟後 GET R 必為 paid。將付費 max_calls 設為 0，在無戲劇屏障的切點首次 advance 必回 stopped_by=budget，tick 與 state_version 不變。

**驗證。** `16-budget-report.json` 放自訂上限、臨界 80%、雙項耗盡及未知用量；`negative/16-false-stop.json` 暫時保留全額卻報已花光。`validate.py` 用整數 nanos 重算三項餘額、閾值與停止原因，另驗 GET／PUT 的不同回應及負數。`apps/server/test/server.test.ts:2611–2740,2888–3010` 加零上限、三維度單獨與同時硬停、無額時直接呼叫 advance/decisions，並驗已核准的最後一筆可結算。`tests/acceptance/src/acceptance-9.spec.ts` 驗上限 5 次時第 4 次警告、第 5 次可送、第 6 次供應商 POST 為零，硬停點名、tick 不變、存檔與回放可用。對應 #8、#9。

acceptance-9.spec.ts 在可推進且沒有決策屏障的世界，逐項跨 479→480 次及 399,999,999→400,000,000 nanos，另一項充足。479 次及 399,999,999 nanos 時分別斷言畫面無該維度警告、warning_limits 不含它，到線才出現並列入；比較警告前後 perceived_event、合法修復、次序與送件間隔，畫面同時列兩種餘額。另驗 600 次、500,000,000 nanos、兩者同到與 token 單獨先到，逐一對畫面及 exhausted_limits 精確集合。硬停按單步並直接呼叫 advance 均不動，POST 零增量；玩家仍可存檔、移動播放頭。調高限額／重整／換頁仍待明確恢復。

### 7.3　預扣許可與唯一的送件權

`apps/server/src/server.ts:194–235,291–351,406–464,1911–2011` 定義 URL 上的 requestId 與下列封包，欄位採現行名稱。request 中的兩個 token 數必填但現行只驗範圍並納入冪等 hash，沒有與權威值比較，採用的上界以回應 `authorization` 為準。沿用現行對 `request_variant:null` 的相容讀法（正規化為 initial）；新寫者只送字串或省略。初次／語義修復用 initial，需截斷加倍才用 truncation_retry；收到有回執的限流或過載用 provider_retry。

```json
{
  "BudgetAuthorization": {
    "type": "object",
    "additionalProperties": false,
    "required": [
      "model",
      "price_table_version",
      "request_variant",
      "retry_of_request_id",
      "input_tokens_upper_bound",
      "max_output_tokens"
    ],
    "properties": {

      "dispatch": {"$ref":"#/$defs/PaidDispatch"},
      "model": {"type":"string","minLength":1,"maxLength":100},
      "price_table_version": {"type":"string","pattern":"^[a-z0-9][a-z0-9._-]{0,79}$"},
      "request_variant": {"$ref":"#/$defs/RequestVariant"},
      "retry_of_request_id": {"anyOf":[{"$ref":"#/$defs/BudgetRequestId"},{"type":"null"}]},
      "input_tokens_upper_bound": {"type":"integer","minimum":0,"maximum":10000000},
      "max_output_tokens": {"type":"integer","minimum":1,"maximum":100000}
    }
  },
  "BudgetPermitRequest": {
    "type": "object",
    "additionalProperties": false,
    "required": ["schema_version","decision_id","model","price_table_version","input_tokens_upper_bound","max_output_tokens"],
    "properties": {
      "schema_version": {"$ref":"#/$defs/SchemaVersion"},

      "dispatch": {"$ref":"#/$defs/PaidDispatch"},
      "decision_id": {"$ref":"#/$defs/DecisionId"},
      "model": {"type":"string","minLength":1,"maxLength":100},
      "price_table_version": {"type":"string","pattern":"^[a-z0-9][a-z0-9._-]{0,79}$"},
      "request_variant": {"anyOf":[{"$ref":"#/$defs/RequestVariant"},{"type":"null"}]},
      "retry_of_request_id": {"anyOf":[{"$ref":"#/$defs/BudgetRequestId"},{"type":"null"}]},
      "input_tokens_upper_bound": {"type":"integer","minimum":0,"maximum":10000000},
      "max_output_tokens": {"type":"integer","minimum":1,"maximum":100000}
    },
    "allOf": [
      {
        "if": {"required":["request_variant"],"properties":{"request_variant":{"enum":["truncation_retry","provider_retry"]}}},
        "then": {"required":["retry_of_request_id"],"properties":{"retry_of_request_id":{"$ref":"#/$defs/BudgetRequestId"}}},
        "else": {"properties":{"retry_of_request_id":{"type":"null"}}}
      }
    ]
  },
  "BudgetPermitResponse": {
    "type": "object",
    "additionalProperties": false,
    "required": [
      "schema_version",
      "status",
      "dispatch_authorized",
      "request_id",
      "decision_id",
      "reserved_calls",
      "reserved_usd",
      "reserved_tokens",
      "authorization",
      "remaining_calls",
      "remaining_usd",
      "budget"
    ],
    "properties": {
      "schema_version": {"$ref":"#/$defs/SchemaVersion"},
      "status": {"type":"string","enum":["reserved","dispatch_claimed","settled","usage_unknown"]},
      "dispatch_authorized": {"type":"boolean"},
      "request_id": {"$ref":"#/$defs/BudgetRequestId"},
      "decision_id": {"$ref":"#/$defs/DecisionId"},
      "reserved_calls": {"const":1},
      "reserved_usd": {"type":"number","minimum":0},
      "reserved_tokens": {"type":"integer","minimum":0},
      "authorization": {"$ref":"#/$defs/BudgetAuthorization"},
      "remaining_calls": {"type":"integer","minimum":0},
      "remaining_usd": {"type":"number","minimum":0},
      "budget": {"$ref":"#/$defs/BudgetState"}
    },
    "allOf": [
      {
        "if": {"properties":{"status":{"const":"reserved"}}},
        "then": {"properties":{"dispatch_authorized":{"const":true}}},
        "else": {"properties":{"dispatch_authorized":{"const":false}}}
      }
    ]
  }
}
```

新能力的附加定義如下。props.dispatch 在 permit、authorization、GET requests 列共用；相容讀者可省略，paid_dispatch.v1 的新核發三處必備且值相同。cause_id 由 server 對原局、來源事件第一次提交的分支識別與鏈雜湊、actor、reason 取 canonical SHA-256，保存後重發沿用；import 另建局產新身分。semantic_attempt_limit 合入 DecisionContext.properties（integer 1–3，舊者選填），協商方式為派工要求的 X-COG-Paid-Dispatch: 1 及 §6.1 的兩個 201 回應標頭。瀏覽器以 X-COG-Cause-Id 作 dispatch.cause_id；server 核對該租約原值，不合回 409 IDEMPOTENCY_CONFLICT。缺任一標頭、格式不合或缺協商上限即停止申請；只有雙向確認才可送付費流量。伺服器只接收識別、摘要與數字。私有修復文字採 §7.3 的全模型硬上限路徑，缺可證上限就停送。

```json
{
  "PaidDispatch": {
    "type": "object",
    "additionalProperties": false,
    "required": ["cause_id","semantic_attempt","transport_order","body_digest"],
    "properties": {
      "cause_id": {"$ref":"#/$defs/Sha256"},
      "semantic_attempt": {"type":"integer","minimum":1,"maximum":3},
      "transport_order": {"type":"integer","minimum":1,"maximum":4},
      "body_digest": {"$ref":"#/$defs/Sha256"}
    }
  },
  "PricingEvidence": {
    "type": "object",
    "additionalProperties": false,
    "required": ["price_table_version","rate_source","token_source"],
    "properties": {
      "price_table_version": {"type":"string"},
      "rate_source": {"enum":["pinned","historical_table","unverified"]},
      "token_source": {"enum":["reported","estimated","unknown"]}
    }
  }
}
```

**冪等與順序。** 伺服器先驗局與 epoch，正規化選填欄（父 ID 缺值 → null），對 canonical JSON 取 SHA-256，以 SQLite 主鍵 `(run_id, request_id)` 查重。同 ID 異本文 409；相同本文只讀現有帳與當前餘額，不重發送權。首次驗租約與 actor、模型與價表，在局鎖內以同一 DB 交易檢查次數、美元、token 及租約嘗試數，扣 **1 次＋最高費用＋token 上界**，固定四種費率，記 `dispatch_claimed_at`。成功回 reserved/true 一次。重送若仍 reserved，回 dispatch_claimed/false；已結／未知回相應狀態/false。只有初次回 true 才能對供應商 POST。`apps/server/src/database.ts:496–527,855–985`。

上述先查舊帳再驗新模型是修訂順序。現行 validateBudgetPermit 在查重前已 priceForModel（apps/server/src/server.ts:224,1913–1925），退役模型的成功請求可能無法重播。

**現行與替換條件。** 指定快照用 canonical context 的 UTF-8 bytes + 4096、普通輸出 400／thread_beat 1500，截斷再加固定文字並把輸出加倍。provider 實際另組 system、可變 repair.details、output_config.schema、effort／thinking，逐次 POST 前只選用無參數布林回呼；scheduler 舊路徑只在本機預扣（apps/server/src/server.ts:319–350、packages/provider-anthropic/src/request.ts:109–167、types.ts:5–7,42–43、provider.ts:118–131,160–186、apps/web/src/scheduler.ts:583–605）。固定 4096 不能作最高可能費用的證據。

**提議的付費能力。** 在新 reader／server／provider／web 都到位後才啟用 paid_dispatch.v1。每次 POST 前先由 adapter 凍結即將傳送的完整 UTF-8 JSON 本文；adapter 計算本文 SHA-256 並綁定模型、max_tokens（含思考）與模板。逐本文估價時，server 須用同版純函式、租約及已記錄的修復明細重建本文並核 digest；若長修復只有瀏覽器知道，可改用對該模型所有合法輸入皆成立的硬上限授權，server 不須接收內容。兩條路徑都由 adapter 在送出前核對已凍結 bytes、模型及實際 max_tokens 與權威授權完全相符。上界由註冊的模型版本提供：可用已證實的模型整次輸入 token 硬上限作保守值，或可驗的 tokenizer 加完整訊息封裝／隱含指令上界；若模型、修復或隱含成本無法界定，暫停付費送件。不得以若干成功樣本替代上界證明。預留 1 次，tokens=輸入上界＋實際 max_tokens，nanos=輸入上界×最高適用輸入／快取單價＋max_tokens×輸出單價，其他收費項不能界定即停。價表、模型與模板釘版；response.authorization 回綁相同本文摘要，adapter 必須比對後才送凍結的同一份 bytes，每次授權最多消費一次，SDK 自動重試關閉。實價超額仍全額入帳並停用該上界；該案例判 #9 失敗。

**跨頁接手。** 首次 PUT 前將 run、不可重用的起因 ID、語義嘗試序號（從 1）、傳輸次序、variant／父 ID、request_id、正規化許可本文及本文摘要原子寫入共用持久佇列。server 同時對 (run,cause_id,semantic_attempt,transport_order) 與 (run,request_id) 設唯一約束；不同 request_id 冒領同次回 409 IDEMPOTENCY_CONFLICT。接手先讀佇列及 GET budget 的相同身分；已 claim、回應遺失、結果未明一律保留待結算，不能用尚餘語義額度另編號重送。新語義修復只由已確認拒絕／解析結果開啟。語法錯（initial 帶父或 retry 缺父）422 SCHEMA_INVALID；父不存在、跨決策、已分支、回執不符或次序／上限不合回 409 ATTEMPTS_EXHAUSTED。新租約不得清除同一起因的已授權紀錄。

每個語義嘗試由 initial（transport_order=1、無父）開始。後續子項須引用同 decision、同起因及語義序號的上一筆，次序恰加一，父鍵最多一子。truncation_retry 需父回執 max_tokens 且此前未加倍；provider_retry 需父回執 rate_limited（HTTP 429）或 overloaded（HTTP 529／503），沿用父的凍結本文、模型與輸出上限。每個語義嘗試最多兩次 provider_retry 及一次截斷加倍，共至多四次 POST；每次另鍵且全額預扣，遵守 Retry-After 與排程退避。缺可關聯的供應商回應 ID 或結果不明，保留原 hold，不開子項；重送同一許可仍無第二次送件權。現行重試見 apps/web/src/scheduler.ts:538–578，逐通預扣見 docs/plan/02-spec-revision.md:195。

舊 budget_requests 的 CHECK 只收 initial、truncation_retry，ensureColumn 不會改寫既有 CHECK（apps/server/src/database.ts:497–530,562–577）。server 開庫升級須在同一 SQLite 交易重建該表，放寬 variant、複製原列並重建主外鍵、父子與冪等唯一索引；保留原鍵、本文雜湊、預扣、費率、claim 及結算資料。遷移可重開，缺乏可核實的派送關聯時仍保留 hold，依 §7.3 停止重試。apps/server/test/server.test.ts 的 `migrate_pending_permit_then_retry` 以原 DDL 建舊庫，留下有效租約的未結 initial 父單及可核對的原派送證據。升級、重開後，同鍵同本文仍回原許可識別且無送件權；登錄可關聯的 429／usage_unknown 回執後，新鍵 provider_retry 須寫入一次並只核一次送件權。再重送父、子鍵，均不再扣款；父單的美元、token hold 與原費率逐欄不變，總呼叫數與預扣只增加一張子單。

每筆傳輸建立 request_id→provider 回應身分／摘要與四種用量的對應，落盤後才排 settlement。只有原呼叫的回應可結該列，缺欄一律 unknown，不能把 GET 列表、空值或另一通回應當零用量。BYOK 數字由玩家端回報，server 驗關聯與重送一致性，不能獨立證明供應商帳單真實。能力升級前停舊排程並排清／標未知在途，要求所有既開分頁重載，舊協定只能讀歷史及送既有對帳；達不到此切換條件就不宣稱舊分頁具伺服器預扣保證。遊戲後端無法阻止外部程式直接使用玩家金鑰。

**撤銷邊界。** 唯有可由伺服器證實尚未授出送件權才可撤回預扣，核發交易 commit 前故障是整筆 rollback，屬核發失敗，不是撤銷既發許可。此協定把預扣與授權合為同一筆交易，已落盤的 claimed 許可沒有可證實未送出的狀態，沒有公開 cancel 路由。網路錯誤、分頁關閉、回應遺失、client 聲稱 aborted 均不能釋額或重領。曖昧結果列為待結算；若日後需撤回已預留但未授權者，須另訂兩階段狀態及可驗證證據。

**驗證。** `17-permit.json` 放首發、原 ID 重送與不同 ID 的截斷子請求；`negative/17-permit.json` 分別測不合法父 ID、篡改金額上界、重播仍授權。`validate.py` 比對預留公式、remaining=available、variant 與父 ID、同 ID 正規化後參數是否相同。`apps/server/test/server.test.ts:2264,2490,2611,2741,2888` 擴測兩分頁爭最後一筆、遺失 200 後接手及重啟、異內容、已無權的舊 epoch、假未送證明，斷言只有一次送件權且不超發；`tests/acceptance/src/acceptance-2.spec.ts` 掃遊戲後端 request/response、DB/WAL、匯出及瀏覽器儲存均無測試金鑰，正控制必命中。支援 #2、#4、#9。

17 的首發由空共用佇列、GET budget.requests=[] 開始，經真實協商 201，讀回 cause 標頭才寫佇列、PUT，取得一次 200/true 與一次 POST。相同租約重取及同一起因換租約皆得原 cause_id；換頁重送原鍵無送件權，來源分支不同則鍵不同。另測 429 有回應 ID 與 Retry-After：先對父鍵送 usage_unknown＋rate_limited 回執，等待後新鍵預扣再送第二通；原 hold 仍在。回應遺失、越序、重用父鍵或超上限皆不得再 POST。

packages/provider-anthropic/test/provider.test.ts 核普通、關鍵、長格式修復、截斷加倍的最終 bytes／模型／費率與上界；回 false、不匹配或低於必要上界時零 POST。acceptance-9.spec.ts 用兩個真分頁、真排程器及攔截端點逐筆配對 permit→POST→settlement；同 key 重送不再 POST、異本文 409，回應未達頁面時 0 POST。競額測例用同一有效 epoch、兩張不同起因的有效租約、各自新鍵；從同一初態各自單送均可核准，calls／tokens 充足、美元只夠一筆。併發恰一筆 200/true 且一次 POST，另一筆 429 RATE_LIMITED、reason=pending、blocked_by=["usd"] 且零 POST，DB 恰一列；換頁後 423 另測（apps/server/test/server.test.ts:2611–2649 原例共用同一決策）。已送頁面關閉、新頁尚有兩個語義名額仍不重送，截斷沒有新許可也不能送。acceptance-2.spec.ts 預扣與結算兩種後端流量都需有正樣本再判 canary 零命中。server.test.ts 注入 commit 前故障（參照 :770–803）驗無帳列、三種餘額不變、重試只成功一次；commit 後遺失回應仍全額占用。採兩階段選項才需驗未授權撤銷與領權競逐恰一方成功、只退一次。

### 7.4　依許可結算，未知用量保留全額

`apps/server/src/server.ts:253–288,354–364,466–487,2014–2068` 現行的 `usage_unknown` 本文只能有版本與狀態；後端正規化用的內部零值不能作為已知用量。`settled` 要四種實際 token 數，合法的零值要明寫。

```json
{
  "BudgetSettlementRequest": {
    "oneOf": [
      {
        "type": "object",
        "additionalProperties": false,
        "required": ["schema_version","status"],
        "properties": {"schema_version":{"$ref":"#/$defs/SchemaVersion"},"status":{"const":"usage_unknown"},"receipt":{"$ref":"#/$defs/DispatchReceipt"}}
      },
      {
        "type": "object",
        "additionalProperties": false,
        "required": ["schema_version","status","input_tokens","output_tokens","cache_read_input_tokens","cache_write_input_tokens"],
        "properties": {
          "schema_version": {"$ref":"#/$defs/SchemaVersion"},

          "receipt": {"$ref":"#/$defs/DispatchReceipt"},
          "status": {"const":"settled"},
          "input_tokens": {"type":"integer","minimum":0,"maximum":10000000},
          "output_tokens": {"type":"integer","minimum":0,"maximum":10000000},
          "cache_read_input_tokens": {"type":"integer","minimum":0,"maximum":10000000},
          "cache_write_input_tokens": {"type":"integer","minimum":0,"maximum":10000000}
        }
      }
    ]
  },
  "BudgetSettlementResponse": {
    "type": "object",
    "additionalProperties": false,
    "required": [
      "schema_version",
      "status",
      "request_id",
      "decision_id",
      "reserved_usd",
      "actual_usd",
      "released_usd",
      "overrun_usd",
      "remaining_calls",
      "remaining_usd",
      "budget"
    ],
    "properties": {
      "schema_version": {"$ref":"#/$defs/SchemaVersion"},
      "status": {"type":"string","enum":["settled","usage_unknown"]},
      "request_id": {"$ref":"#/$defs/BudgetRequestId"},
      "decision_id": {"$ref":"#/$defs/DecisionId"},

      "pricing_evidence": {"$ref":"#/$defs/PricingEvidence"},
      "reserved_usd": {"type":"number","minimum":0},
      "actual_usd": {"anyOf":[{"type":"number","minimum":0},{"type":"null"}]},
      "released_usd": {"type":"number","minimum":0},
      "overrun_usd": {"type":"number","minimum":0},
      "remaining_calls": {"type":"integer","minimum":0},
      "remaining_usd": {"type":"number","minimum":0},
      "budget": {"$ref":"#/$defs/BudgetState"}
    },
    "allOf": [
      {
        "if": {"properties":{"status":{"const":"usage_unknown"}}},
        "then": {"properties":{"actual_usd":{"type":"null"},"released_usd":{"const":0},"overrun_usd":{"const":0}}},
        "else": {"properties":{"actual_usd":{"type":"number","minimum":0}}}
      }
    ]
  }
}
```

新能力的 settled 本文另須 receipt，節錄關聯資料如下。server 比對 body_digest 與該鍵保存的 permit，provider_response_id 在同一玩家／供應商不可跨列重用；同鍵異回應或異數字 409，未知列不接受虛構收據。截斷與格式修復先保存對應邏輯嘗試的可辨識結果；有實際傳輸結果但缺 usage，可另送同一 request 的觀測回執（見下），仍保留全額。新能力使用的擴充須先協商，舊 DTO 的歷史重播保留原形。

```json
{
  "DispatchReceipt": {
    "type": "object",
    "additionalProperties": false,
    "required": ["body_digest","provider_response_id","outcome"],
    "properties": {
      "body_digest": {"$ref":"#/$defs/Sha256"},
      "provider_response_id": {"type":"string","minLength":1,"maxLength":200},
      "outcome": {"enum":["complete","max_tokens","invalid_output","refused","rate_limited","overloaded"]}
    }
  }
}
```

**對帳算例（推論，金額是本例的測試值）。** 若上限為 US$0.50、已結 US$0.30、本次合法上界為 US$0.10，授權後三欄依序為已結 0.30、預留 0.10、可用 0.10。缺 usage 仍是這三數並顯示待結算。實際結算 US$0.04 後變成 0.34、0、0.16，釋放 US$0.06，次數不變。把同一 settlement 送兩次，第二次回原結果。實作測例須用固定四種費率與 token 數導出金額。

建議沿用現行權限（須主持人選定）：只有擁有該局的玩家能結算已存在的 claim，**不要求當前 epoch**；舊分頁發出的最後一通在新分頁接手後仍可對帳。無持有既有許可就無法藉此增加送件。SQLite 交易依原許可固定費率加總四項 token 的實價，`released_usd=max(預留−實價,0)`，`overrun_usd=max(實價−預留,0)`；token 同步由預留轉為實數，次數只算一次。實價高於上界仍全額入帳、可用額最低零並檢討該上界。缺 usage 則 `reserved → usage_unknown`，顯示「待結算」，保留整筆最高金額及 token，占用的次數也保留。重整與原地讀舊檔均沿用帳目。收到可核對的實數後可 `usage_unknown → settled`，也可直接 `reserved → settled`。同狀態、同本文重送回首次結算保存的 200 本文（其中餘額是當時快照，要看最新值請 GET）；已 settled 改數字或退回未知都回 409。`apps/server/src/database.ts:987–1038`。

**舊帳與測試。** `apps/server/src/database.ts:605–635,664–716` 有舊列補值與已遷移旗標；保留已釘單價，舊列需從可識別的歷史價表取價，不能查證則保留未結並告知缺哪一版，不以今日模型價重估。`18-settlement.json` 放 unknown → 重整 → 實數 → 同本文重送，另含超預留數；`negative/18-settlement.json` 含 unknown 偷帶零 token、已結改值及缺快取欄。`validate.py` 對兩分支、四費率、釋額／超額、餘額與不變次數逐步驗算。`apps/server/test/server.test.ts:2264–2489,2741–2887` 驗晚到回報成功、他人 404、同 key 僅結一次、無 usage 的 hold 重啟仍在；`apps/web/src/api.test.ts` 與 `tests/acceptance/src/acceptance-9.spec.ts` 驗畫面「待結算」、後續釋出差額、原局 load 不退款。支援 #4、#5、#8、#9。

GET BudgetEntry.pricing_evidence 回原 price_table_version、rate_source 與 token_source。新寫者每列必帶這三項及 reserved_tokens。切勿把先前按 model 回填的四個正數視為已釘價；依寫者／遷移來源辨識。重播先依當時 wire 正規化規則驗形狀和已存 hash，已結同本文回保存的 200（含舊餘額），只有新授權才查現行模型名單。缺可信價表的未結列收到完整四數時持久保存待對帳的本文及收據，回 200 BudgetSettlementResponse(status=usage_unknown, actual_usd=null, released_usd=0, overrun_usd=0, pricing_evidence.rate_source=unverified)，GET 同樣標原價表；保持 hold，可以原本文重試，找回原費率才結算一次。已結列的缺失 token 標 estimated／unknown，保留歷史現金結算與原回應。

替換 apps/server/test/server.test.ts:3081–3107,3125–3149 的 legacy-private-table 斷言：歷史價表與現價不同者按歷史價、已有可信四種釘價者改預設價也不漂移、兩者皆缺者兩次重啟仍未結。保留原本「只遷移一次」測項。另按序做實際存檔 → 核准並 POST → 缺 usage → 重整 → 同局 load 到核發前 → 第二頁接手 → 原回應晚到補結。每一步驗同 request ID、calls=1、原美元／token hold、actual_usd=null、可用額與畫面「待結算」，接手頁取得當前 epoch、另一個有效起因的新租約與新 request_id，calls／tokens 充足，美元尚有正餘額但僅原 hold 使下一通上界放不下。PUT 必得 429 RATE_LIMITED、reason=pending、blocked_by=["usd"]，零 POST、零新帳列；維持租約有效，原鍵晚結釋額後，同頁同鍵同本文重試得 200/true、恰一次 POST。重送原 settlement 只釋額一次。依裁決採 owner-only 或由接手頁代理，兩者都須保留晚結能力。

### 7.5　既有 /usage 的累計相容路徑

沿用 schema:824–835。此例為 HTTP 測例封套，重用既有 DTO。

```json
{
  "LegacyUsageCase": {
    "type": "object",
    "additionalProperties": false,
    "required": ["request","status"],
    "properties": {"request":{"$ref":"#/$defs/UsageReport"},"status":{"const":204}}
  }
}
```

`schema_version, calls, input_tokens, output_tokens` 必填；`cache_read_input_tokens, cache_write_input_tokens` 選填，四類 token 與 calls 都是非負整數。成功回 204 空本文，沒有 request ID。`apps/server/src/server.ts:2071–2077`、`apps/web/src/api.ts:217–243`。`apps/server/src/database.ts:277–290,795–829` 對各累計欄保留歷來最大值，現行帳本扣除逐筆承諾（含未結上界）後補基線；省略的快取欄不能抹去較大的歷史數。結算縮小 hold 時並未重算基線，因此現行交錯順序會少計。無法從總數拆出逐筆用量，不能用 /usage 結清指定 request、解除 hold 或授權下一通。舊 DB 基線遷移只做一次，既有客戶端仍可回報。

**驗證。** `19-usage.json` 先傳較大再傳較小的累計值，並插入一筆已由 ledger 計入的請求；`negative/19-usage.json` 測負值或多塞 request_id。`validate.py` 比合併後各值、無重複加總、204 無 body；`apps/server/test/server.test.ts:2914–3010,3010–3170` 及 `apps/web/src/api.test.ts` 驗重啟遷移只計一次、不同步驟交錯與 timeout 後保留原 hold。支援 #5、#9。

**修訂演算法。** 切換時停止舊發件，清點各舊客戶端截至切點的累計與涵蓋請求，將可證明尚未列在逐筆帳的 calls、各類 token 與按原價折算的 nanos 存為不可回溯基線 B。之後逐筆帳只加切點外或已明確剔除的列。已確認花費=B＋已結逐筆；承諾總額再加所有未結上界。新客戶端逐筆結算，舊 /usage 仍以各欄 max 接收作鏡像，不扣除未結上界。對已知涵蓋關係的累計只把可辨認、未入帳的舊增量加回 B；無法區分舊漏報與已涵蓋的新用量時記未對清的鏡像、暫停新許可，直到取得獨立水位或可核對的逐筆涵蓋清單；不虛報有可用額度。鏡像、涵蓋水位、基線、結算與可用額在同一 SQLite 交易讀改，重送／重啟不重計。

固定切點舊花 700,000 nanos、新預留 600,000、實付 300,000、涵蓋兩者的鏡像 1,000,000。授權後承諾 1,300,000，結算後已花 1,000,000、預留 0；先鏡像後結算、反序、重送、重啟、同局 load 的可用額皆為上限減 1,000,000。token 以 70/60/30/100 重做，calls 只算一次。使用沒有預先填好的基線的舊 DB 另驗不明重疊不能繼續發件。未結期間送高、低及省略快取欄的 /usage，實際 204 零位元組，不能結清原鍵或以鏡像重複入帳。apps/server/src/database.ts:638–659,795–828,995–1037,1069–1109。

數值邊界：舊 UsageReport 的 schema 仍允非負整數。新 API 做精確計帳，JSON 解析前保留整數字面值，採整數運算；凡欄值、費率乘積或加總超過可精確交換的 2^53−1，422 SCHEMA_INVALID，交易無副作用。這是線上輸入範圍收緊，舊格式仍可讀。以最大值、加一與單欄未超界但費率乘積超界測試。美元上限以十進位非負字面值乘十億，半個 nano 向上取整（0.0000000005 → 1）。Python 與 JS 用同一組向量；雜湊用引擎的 ECMAScript 數字表示及 UTF-16 code unit 鍵序，測 1.0、1e-7、補充平面字元與 BMP 高位字元混排，保留原例摘要。docs/contracts/validate.py:47–65 的 json.dumps 與 Python round 均不足以替代。

## 8　實作順序與工作樹分工

| 修訂 | contracts 合併後的寫入者與交界 |
|---|---|
| §2–3 場景／角色／規則版、起點與回放 | engine 共用初始化與重演；server 保存實際版本及交易資料；web 依版配圖與播放；M9 範例由匯入器作者接手 |
| §4 交易版號 | engine 作者獨寫套件測試；QA 審斷言並負責跨路驗收 |
| §5.1 舊計畫、§5.2 路徑、§5.3 物品 | engine 提供三種版本化證據；server 分別實作 load/import 並驗忠實度；web 顯示拒載時的具體原因 |
| §6 決策與事件 | engine 產生事件、標記來源；server 公開結案紀錄與 204 語義；web 依播放中的事件顯示 |
| §7 預算與舊用量 | server 單獨寫 SQLite 帳本及路由；web 依許可與結算結果運作，provider 套件核對實際送件；engine 不接觸帳目 |


主持人先定會改 DTO、拒載及支出結果的選項，QA 同時封存獨立舊局。contracts 寫入者獨占來源、產物、套件測試。各包從同一契約提交開工，由各包作者寫自己的測試；引擎介面定稿後 server、provider 分工，QA 在 M5 交回後獨寫 acceptance。
1. **contracts PR 先行。** 同一人更新 `docs/contracts/cog-contracts.v1.schema.json`、`docs/contracts/validate.py` 與 `docs/contracts/examples/`。完成 §2–7 每個 schema 片段、封套與正反例。明確區分「形狀拒絕」「需局資料才拒絕」「結構合法但還原不可證」；反例只改一項並斷言錯誤欄位與原因。1.1 寫者的 `versions`、`initial_starts`、`resume_evidence`、`decision_records`、`replay_trace` 用條件約束，未標記的舊存檔依原 required 驗證。`validate.py:74–85,102–125,207–229,259–290` 依清單載入新例，將 canary 搜尋改為包含反例子目錄；保留原 01–07 及其 digest。以 `npm run generate --workspace @cog/contracts` 重產 `packages/contracts/src/generated/cog-contracts.v1.schema.json` 與 `contract-types.ts`，勿手改產物。`packages/contracts/scripts/generate-types.mjs:7–37`、`packages/contracts/src/validators.ts:14–48`、`packages/contracts/src/index.ts:1–13`（現有型別位置見 `packages/contracts/src/generated/contract-types.ts:446,5429–5461,7848`）。以 Python、嚴格 Ajv、共用範例與套件型別檢查確認一致才交給下游。
2. **engine PR。** 單一寫入者處理 `packages/engine`：按規則版本選初始化器／轉移、實際起點、§5.1–5.3 決定性證據、娛樂完成 payload 與來源。保留 `beginBatch` 及原雜湊；對舊版證據不足回傳有事件定位的診斷。用行動中、偷吃與改道 fixture 做成對回歸。
3. **server PR。** 單一寫入者負責 `apps/server` 的建局、版本封存、同局讀取、可攜匯入、決策紀錄、權威預算狀態、硬停與錯誤回應。使用已產生的 DTO 與 validators 替換私有重複定義，測路由與 SQLite 交易，涵蓋失敗時無半套局／帳。補足 replay 的原初資料及原交易邊界，與 QA 的獨立基準對照。
4. **web PR。** 待 M6-W 作者釋出 `apps/web` 工作樹，再接生成型別、場景版本解析、204、按許可送件、額度與還原診斷。房間選擇器留 M9。沿用 `apps/web/src/api.ts`、`world-compatibility.ts`、`replay.ts` 的正常遊玩路徑，驗收以 mock 或已錄回應計數。provider 改造是 #9 必交項，由 `packages/provider-anthropic` 的寫入者獨立對齊許可的輸出／輸入上界。
5. **M7 同版驗收。** QA 獨占 `tests/acceptance`；固定候選 SHA、原局規則、場景／世界／角色版本、seed、原始交易與獨立摘要。乾淨分頁逐項驗舊檔的待決起因、原局／匯入局續玩的每筆事件、每個 state_version（含無事件版），以及 #2 金鑰邊界、#9 跨分頁帳本。輸出首個差異的版／seq／欄位。M9 再將匯入包分房對應到建局欄並驗 zip 與 UI。

同一候選 SHA 分別記 Python、完整 validators 模組匯入（逐一編譯所有具名定義）、型別、單元、完整時長 Playwright 的結果。缺獨立舊局材料時 #6 舊局逐版未過；缺逐 POST 配對時 #9 未過。

**驗例清單。** 文中 08–19 是案例組，實體檔每份只裝一個指定 DTO。manifest 每列列 path、definition、schema 預期與錯誤位置、獨立前置狀態／旁證路徑、操作順序、HTTP 與語義預期；多次交換用多列引用同一 run，不把陣列交給單一封套。以完整 1.1 母例逐欄刪 required 且保留 marker，拒絕明確缺欄；只刪 marker 也拒絕；世界／場景雙寫不合、卡索引少／多鍵由語義層拒絕。來源為 packages/contracts/test/examples.test.ts:11–35、docs/contracts/validate.py:74–84,102–125。

**憑證檢查。** validate.py:267–291 僅在 bundle 的 /$defs/BudgetPermitResponse/properties/authorization，且該值恰為單一 $ref 指向封閉 BudgetAuthorization 時，略過這個屬性名的禁用判定。不可略過子定義、其他位置同名或實例值；所有 fixture 遞迴掃 canary，實例 authorization 仍須通過該 DTO。三項控制為合法價量回應通過、他處同名失敗、合法位置的巢狀測試金鑰被攔。負控制在記憶體注入，避免故意將金鑰樣式的 fixture 納入正例掃描。

**檔案容量（推論）。** Fastify 預設 bodyLimit=1,048,576 bytes，現行 import 以單一 JSON POST，parser 的過大錯誤會進通用 500（apps/server/src/server.ts:1261–1262,1368–1395,1849–1855、apps/web/src/api.ts:206–211、package-lock.json:1615–1618）。提議將單次直傳門檻與可攜檔支援範圍分開：小檔保留原端點；過門檻採同一玩家分塊暫存（每塊 ≤1 MiB，upload ID、序號、長度與 SHA-256，重送同塊去重，完成時驗全檔順序、長度與摘要），串流驗全檔成功才建局。預檢磁碟／大小，資源不足或超出協商上限於輸出前顯示，保留歷史及本機存檔。若採有限容量，匯出與匯入必用同一明示上限；直傳超限映為 413 SCHEMA_INVALID（擴充 http_status，提示改分塊），不建半套局。驗舊格式及 1.1 在門檻前一 byte、等於、超過及超出容量時的可逆性與錯誤；具體容量／協定待裁決。

門檻計整份 portable 回應的 UTF-8 bytes（含旁證）。既存超限檔須保留原件，容量方案定案時以同一封套走分塊遷入並驗總長、全檔摘要與冷匯入；若選有限上限而無歷史遷入通道，超限部分列未支援。

## 未查證

- 未執行 M7 整合驗收，屋主 PC 的 M6-W、候選服務與畫面行為未查證。下列實測僅涵蓋指定快照與記憶體中的修訂片段。
- 尚無以真實舊局產生、包含原交易邊界、完整初態、每版獨立摘要的驗收證據。例 07 僅可作格式與文件一致性例。舊規則的可執行產物與 apt3.1 歷史美術能否取得，須由實作者以版本清冊證實。
- 付費能力對真實模型與全部模板的可證上界、歷史費率來源、舊分頁切換及長局分塊往返未查證。候選版須交假端點逐通證據。

### 修訂片段實測（2026-12-06）

| 第 2 版已執行的檢查（保留原紀錄） | 結果與邊界 |
|---|---|
| python -B docs/contracts/validate.py | 現行契約 101 項通過。另以 Python Draft202012Validator 檢查合併後的 schema；使用原 walk_props／正規式會命中 authorization，套用 §8 的精確豁免後通過，其他位置同名及巢狀 canary 兩個負控制均被攔下；合法含 authorization 的許可本文也通過嚴格 Ajv |
| Node 讀本文件 JSON 區塊，依標示合入來源 bundle，套 validators.ts:16–35 的設定逐一取具名 validator | 使用本機既有 Ajv 8.20.0 與 ajv-formats 3.0.1。29 個 JSON 片段合併後，121 個具名定義全部嚴格編譯，還原原來兩處條件可分別重現 strictRequired。原例 01–07 通過結構驗證；舊 marker 加 legacy_note 的獨立事件及未標記存檔皆可讀，同一事件交新寫者拒絕。單加 marker、保留 marker 逐一刪四個證據欄／版本索引／兩處場景版、反向只刪 marker 均遭拒絕 |
| Node 重算 07 的 state_hash；記憶體轉接 M9 正例及四份反例 | 07 的末態重算為 sha256:15ddcb5d848901c4d4c387a71f2f158bd6dd1e8c32382cefa2ecac07baa92b22，與檔內值不同。M9 原正例整份建局本文只錯 /seed；轉接後通過，四份反例分別只剩懸空關係、缺 sprite_key、名稱過長、房間不存在 |
| Node 內建 SQLite 記憶體庫，擷取 database.ts:644–655 的承諾加總 SQL | 在舊基線未確定時，鏡像先到再結算實得 700,000 nanos，反序為 1,000,000。套 §7.5 已知切點基線後，兩種順序及其重送均得 1,000,000 nanos、100 tokens 與一筆新請求。此為算例，重啟、load、跨頁及每個真實 POST 仍列 M7 驗收 |

**第 3 版實測。** 在 Node REPL 讀取本文件全部 29 個 JSON 片段，按各節指定位置合入 docs/contracts/cog-contracts.v1.schema.json，另接上 WorldConfig.scene_template_version、DecisionContext.semantic_attempt_limit 及錯誤狀態 413。在記憶體載入相鄰 character-observation-game/node_modules 的 Ajv 8.20.0（ajv/dist/2020.js）與 ajv-formats 3.0.1，使用 validators.ts:16–35 的 allErrors、allowUnionTypes、strict、x-origin、formats、addSchema 與逐一定義 getSchema／compile。121 個具名定義全部編譯成功。依 packages/contracts/test/examples.test.ts:11–35 的映射逐檔驗 01–07，7/7 通過結構驗證，含依 ActionProposal 驗 05。

另以記憶體測例驗 legacy idle/null、同一戲劇 issue 省略／明寫協商上限、雙段 ImportBody、201 兩個標頭、provider_retry 父鍵、未標記 room_kind 及 1.1 內嵌事件。就例 01 移除 context_digest 後按引擎 canonical JSON 重算，原摘要為 fc0d015d…，只加 semantic_attempt_limit=3 即為 d519472a…。以上是結構與雜湊檢查；第 3 版未重跑 Python、HTTP 冷匯入或 M7 整合驗收。

**第 4 版實測。** 以本機既有 Ajv 8.20.0 與 ajv-formats 3.0.1 重跑上述合併與嚴格編譯：29 個 JSON 片段、121 個具名定義均通過，原例 01–07 依套件映射全數通過。以未標記例 07 組封套測結構，第 3 版拒收後段的決策列，第 4 版接受 timeout 與 refused 兩組列，單刪後段 decision_records 或備援列 abandon_reason 均遭拒絕。依引擎的 canonical JSON 重算例 01，max_model_calls=3 時，省略協商值、明寫 3、明寫 2 的 SHA-256 依序以 fc0d015d、d519472a、c432fc3e 開頭。以 database.ts:497–530 的原 DDL 建 SQLite 記憶體庫，留一張 reserved 父單後再執行放寬條件的 CREATE TABLE IF NOT EXISTS，子單 provider_retry 仍觸發舊 CHECK。未執行 HTTP 冷匯入、實作後的資料庫遷移或 M7 驗收。

## 需要主持人裁決

| 尚待拍板的實作選擇 | 建議 |
|---|---|
| 部分指定如何補位，未知模板如何認定臥室？ | 建議先保留指定房，再依舊預設與可用格補位；另一選項是給 starts 時須全員填齊。已知模板採固定房型，自訂地點可明記 room_kind |
| 每版比對證據如何隨檔？ | 建議存 §3.1 的原交易輸入及獨立記錄的摘要，支援乾淨分頁重演；另一方案是版本化檢查點加完整轉移，仍須能以獨立基準定位首個歧異 |
| 原始材料不足時，允許標記有誤差的續玩分支，或僅提供原檔文字播放及可驗證範圍？ | 採後者，回傳可定位的 restore_issues。這能保留原局及 M7「等價續玩」的可測含義 |
| 遲到結算沿用 owner-only，或要求新分頁代理轉交當前 epoch？是否增設兩階段可撤銷許可？ | 沿用已實作的 owner-only 結算與一次性送件權。核發仍需當前 epoch，既有 claim 不接受無證據退款 |
| 美元 80% 警告如何計入在途額？ | 以已結加預留提前警告並分列兩數；美元／token 的永久耗盡以已結為準，在途占滿顯示等待。已定案的 80% 警告、100% 硬停與未知用量保留全額照行 |
| 誰交舊版基準，缺件能否過 M7？ | 建議主持人指定舊寫者維護人交付可執行版本與資產，QA 在改 reader 前獨立錄交易、每版摘要與預期首差；缺件則 #6 舊局逐版未過，M7 不放行。若接受延期／縮減範圍，須主持人另立書面例外並列未驗版本，不得登記通過 |
| 舊 fold(events) 是否為不可撤的承諾？ | 建議按 §1 更正兩處 description 並在 1.1 增加可重演條件；若須維持字面語義，另案 v2 並保留舊讀者 |
| 新付費能力何時切換？舊帳無法拆分時如何處理？ | 建議先停止舊付費排程、排清或標記在途、核切點水位及舊分頁升級；證據不足的局暫停核發，仍可查帳及補結。另一選項是延後整批付費啟用。兩者都不能把未知重疊計為可用額度 |
| 長檔支援與容量？ | 建議保留小檔直傳，長檔用 §8 分塊匯入，按資源設定可匯出的對稱上限；另一選項是先限同一公開上限，只讓範圍內的檔宣告可攜。需交代既存超限檔的遷移入口 |
| **（審查迴圈未收斂的一項）** 沒有原始交易帶的自足舊存檔續玩後，新結案紀錄怎麼隨檔匯出？升級前的多段舊歷史要不要補寫派送資料？ | 主持人建議 **A**：續玩時寫一個 1.1 的「續玩起點」標記，起點以前的舊歷史當作不透明前綴，照舊版驗鏈，不要求補寫結案紀錄；起點以後的交易一律帶完整結案紀錄，可攜封套同時帶前綴和續玩段。**B**：讀檔時就把舊檔整份升成 1.1，舊歷史標「無法驗證」。**C**：這類續玩後的舊局到 M9 前只能同機續玩，不宣告可攜。A 同時解決兩位複核的阻擋，改動也只在續玩段 |

## 主持人裁決（2026-12-06）

上表 10 題由 3 位 GPT 顧問（引擎與契約、遊戲設計與玩家體驗、成本與驗收；Astra，effort high，各自獨立作答）一輪取得共識，主持人照共識定案。原始回覆在 `docs/plan/_runs/cogv1-council-r1/final-council-*.md`。以下依上表順序；本節與上表的「建議」衝突時，以本節為準。

1. **部分指定 `starts`**：先保留指定的房間，其餘角色依舊預設與可用格做確定性補位。已知模板沿用固定房型，自訂地點可用 `room_kind` 指明；房型不明的房間只能住一人。只指定一名角色也能開局。
2. **每版比對證據**：隨檔保存原交易輸入，加上獨立記錄的逐版摘要，讓乾淨分頁不用金鑰也能重演，沒有事件的推進也能找出第一個歧異的版本。
3. **原始材料不足**：只開放原檔文字播放和可驗證範圍，用可定位的 `restore_issues` 說明缺哪項證據，不提供有誤差的續玩分支。
4. **遲到結算**：沿用已實作的 owner-only 結算和一次性送件權。新送件須有當前 epoch；換頁後，原請求仍可憑回執結算。
5. **美元 80% 警告**：以「已結算＋預留」計算，畫面分列兩個數字。在途占滿時顯示等待結算；已結算達上限才顯示預算用盡。
6. **舊版基準由誰交付**：可執行的舊版寫檔程式和配套資產，由實作討論串「Build the first playable 觀察屋 prototype」在 M7 準備期交付；QA 在修改讀檔程式之前，獨立錄下交易、逐版摘要和預期的首個歧異。缺件就判 M7 #6（舊局逐版）未通過，M7 不放行。要縮減範圍，主持人須另立書面例外並列出未驗證的版本，不得登記為通過。
7. **`fold(events)` 的描述**：在 1.1 更正兩處 description，舊事件照原鏈驗證，不另開 v2。
8. **付費能力切換**：先停止舊的付費排程，排清或標記在途請求，核對切點水位、確認分頁已升級，再逐局啟用。舊帳拆不清的局暫停新送件，仍可查帳和補結，未知金額繼續預留。
9. **長存檔**：可攜封套採單一公開、匯入匯出對稱的上限，按含旁證的整份檔案計算，數值沿用後端現行的單次請求上限 1 MiB（成本顧問明列此值，另兩位未提數值，也沒有反對）。匯出前顯示檔案大小和上限。既有的超限存檔保留原件，另提供一次性的分塊遷入入口。這一題推翻了上表原本「小檔直傳、長檔分塊」的建議。
10. **未收斂的一項（自足舊存檔續玩後的紀錄）**：採 **A**。續玩時寫入 1.1 的「續玩起點」標記；起點以前的舊歷史當作不透明前綴，照舊版驗鏈，標明未驗證的版號，不要求補寫結案紀錄；起點以後的交易一律帶完整結案紀錄，可攜封套同時帶前綴和續玩段。驗收：以「兩段舊歷史＋續玩後一次備援」的存檔匯入空資料庫，備援原因、次數和派送 ID 都要保留。

三位顧問都附帶同一個前提：M7 放行前，要在同一個候選版取得舊局逐版比對、續玩封套冷匯入空資料庫，以及逐通扣款的證據。

## M7 書面例外（2026-12-07）

M7 #6 的修正審查進行到第三輪，問題都出在「沒有交易帶的 rs_core.1 舊存檔」的待決佇列還原。為此另請 3 位 GPT 顧問（資料完整性、玩家體驗、交付；Astra，effort high）一輪作答，三位一致採「乙」。主持人依上一節裁決 6 的要求，在此立書面例外。顧問原文在 PC 的 `cog-advisors/2026-12-07-m7-gating-3/consensus.md`。

1. **本版範圍縮減。** 沒有交易帶的 rs_core.1 舊歷史，一律不提供可攜續玩起點，能自證的裸檔也一樣。純匯入在寫入任何資料前回 422，能指出缺哪個角色的證據就指出來。這比裁決 3 和裁決 10 更嚴，只適用於本版 M7。
2. **原地讀檔不倒退。** rs_core.1 存檔的原地讀檔逐字沿用 bec591a 的程式路徑，行為（包含待決佇列的順序）與 bec591a 完全相同：bec591a 能原地讀的存檔一律回 200，包括 87c5eda 寫出、沒有 `engine_state_json` 的舊局，局往前推進之後讀較早的存檔也一樣。到期 tick 遺失或可由私有紀錄追回時的還原精確度，列為已知限制，不在本版處理。（2026-12-07 修訂：前四輪修正每次改動原地讀檔路徑都帶出新的回歸，主持人裁定止損，改為逐字恢復 bec591a。）
3. **M7 #6 通過條件不變。** 整條交易帶的 6,375 筆逐版摘要必須全部零差異。沒有交易帶的舊局標「前綴未逐版驗證」，不登記為通過。
4. **未驗證、延到 M7 之後的項目。**
   - 能自證的 rs_core.1 裸檔改為精確匯入；
   - 啟動時重新掃描新建的局；
   - 讀檔回應選填的 `notices` 欄位，用來提示「已依存點重排，下一位角色可能與原局不同」。這項要改契約，走修訂流程。
   - 沒有 cookie 的請求在 `onRequest` 就先建立 session，所以被拒的匯入仍會多寫一筆 session（局與存檔維持 0）。這是原有的共通行為，M7 之後再評估是否讓匯入路徑在驗證通過後才建立 session。

5. **04 §4(d)(e)（存檔時有未結租約的三條續玩路徑）尚未達成等價：可攜冷匯入與「先派完再同局讀檔」會遺失派工，不只是順序不同。** 04 第 4 項要求「不中斷續玩、同局讀檔、可攜匯入」三條路徑，對「已核發的來源」與「之後到達的同類來源」採同一套保留與排序規則。本版沒有達成。實測（下列）顯示：存檔當下有未結租約時，1.1 可攜冷匯入會丟掉那筆租約的來源（情境 D 的 060；雙角色共用來源時兩人的 109），「原局先派完再同局讀檔」（D'）在 e0244be 之前會丟掉 061（已修正，見下），玩家會看到角色少了一次反應；純匯入在 D 回 201。曾嘗試的修正（e916d68）讓 076e4d8 能匯入的有效 1.1 存檔變成讀不了，還造成跨角色、同次關租的派工遺失，因此不合併。另請 3 位顧問（資料完整性、玩家體驗、交付；Astra，effort high）一輪作答，三位一致採「丙」，原文在 PC 的 `cog-advisors/2026-12-07-resume-order/consensus.md`；當時以為差異只是先後順序，實測推翻了這個前提。
   - **暫維持現狀，待下方顧問裁決。** 1.1 可攜匯入暫時沿用 076e4d8 的接受與拒收邊界，不新增 422，因為新增拒收會讓今天能匯入的有效存檔開始失敗（P1-1）。遺失派工是否必須在 M7 前修、最小修法範圍為何，另交顧問輪裁決（`cog-advisors/2026-12-07-lost-dispatch/`），結論寫回本項。
   - **1.1 可攜冷匯入的遺失列為 M7 之後修（2026-12-07 顧問三位一致）。** 匯入可能回 201，角色卻仍少一次反應（情境 D 的 060；雙角色共用來源時兩人的 109）。後續：在匯出／匯入入口提示玩家「若角色正在回應，請等回應完成再另存一份供換機使用」。D' 同局讀檔的遺失已在 M7 前修正（2026-12-08，修正 c076ff6，併入整合分支 e0244be）：讀檔後派工為 201(060)→201(061)→204，與不中斷續玩相同。1.1 可攜冷匯入的遺失仍延到 M7 之後。
   - **已知差異（以 076e4d8 透過正式 HTTP 路徑實測；序列為「派工狀態（觸發來源）」依序到第一個 204；來源 060、061 是同一角色文文的兩次知覺事件）：**
     - 情境 D（060 的租約開著、061 到達、存檔）：不中斷 201(060)→201(061)→204；同局讀檔 201(060)→201(061)→204；1.1 可攜冷匯入 201，佇列只剩 061，派工 201(061)→204（**060 遺失**）；純匯入 201。
     - 情境 D'（同上，但原局先派完再同局讀檔）：讀檔後佇列仍有 060、061，派工 201(060)→204（**061 遺失**）。e0244be 起改為 201(060)→201(061)→204（已修正；修正後的序列由 `resume-order-characterization.test.ts` 另外鎖定）。
     - 情境 E（061 到達後、存檔前 060 已提交）：不中斷、同局讀檔、1.1 可攜冷匯入三條都是 201(061)→204；純匯入 201。
     - 雙角色共用來源（阿哲、文文都租了 109，之後 113 到達）：不中斷與同局讀檔，兩人都是 201(109)→201(113)→204；1.1 可攜冷匯入兩人都只剩 201(113)→204（**109 遺失**）；純匯入 201。
     - 同一次推進關閉兩張租約：開著的租約由 2 變 0，佇列只剩兩人的 113；之後連續兩代都是存檔 201、匯出 200、匯入 201，佇列相同。
     - 以上序列以 `apps/server/test/resume-order-characterization.test.ts` 的 `RESUME_ORDER_076E4D8` 表鎖定；任何行為改動都必須先更新本項。
   - **相容回歸。** P1-1 的原版 076e4d8 可攜匯出檔已封存（`apps/server/test/fixtures/076e4d8-p1-1-portable-export.json`，SHA-256 `1219290cb2c5c7f7af1bd7f8bf92321df315cc68d7aeda490ea07a517ce393b0`），冷匯入兩次都 201，佇列為空、派工直接 204。原有的歧義案例仍回 422，局與存檔皆零寫入。
   - **本項不登記為通過，延到 M7 之後。** 保留與結案要按（角色、原因、來源）區分的設計，以及三路等價的實作，等 M7 後另開設計顧問輪處理。8 小時長跑的結果不能代替本項的派工驗收。
   - 其餘 M7 門檻，以及前幾項的 rs_core.1 例外，照原裁決不變。

**已知風險（三位顧問共同最不確定的一點）。** 舊局保存的私有佇列，可能比玩家選的存點還新。這種情況下讀檔雖然回 200，下一位角色仍可能和原局不同。同類的風險還有：存檔之後才發出的租約，因為不改變公開狀態雜湊與事件鏈頭，讀回較早的存檔時可能被當成第一輪。目前沒有資料顯示實際多常發生；M7 之後處理第 4 項時，一併補上存點與私有佇列的對應檢查。

## 現行 server 與本案的差異清單

| 位置 | 需要刻意對齊的行為 |
|---|---|
| `apps/server/src/server.ts:173–187,489–537,1397–1411` | 拒絕 starts，內建開局只比 ID、通用開局全部進首房。須在建局落盤 scheduler_mode，GET R 回報選帳；改為版本化開局、後端分房複驗與封存實際起點 |
| `server.ts:708–742,1139–1155,1849–1870` | 只驗原鏈與末態；新寫檔固定 M6 規則，兩種舊規則共用還原器。補分版、原始證據與逐版獨立重播；匯入應連同新增紀錄一起重映局別，portable 匯出須帶舊局旁證及各段 |
| `server.ts:814–909,975–1066,1175–1223` | 旗標缺值會漏計畫完成；用末態占位及改道事件存在性重造路徑記憶；使用 holder 代入兩種物主。補三個讀檔分支與不可還原診斷；同局保留已知 null 歸 M6 |
| `server.ts:1535–1645,1723–1738,1744–1788` | 已做 201／204、DB 已存 model/fallback 結果；公開契約須補空本文與時間線紀錄，輸出檔須攜帶紀錄。新租約入口缺預算硬停、協商 201 的起因標頭及逐張協商紀錄；零送件預算撤租須回 204 |
| `server.ts:1444–1533,1873–1908,1982–2005` | advance 沒查帳，預算只回數字，錯誤只用通用 violation。補具名停因、同時耗盡維度、硬停凍鐘及 429 附帶資訊 |
| `server.ts:194–288,319–363,410–487,1911–2077` | 新預算傳輸形狀未進 bundle；UsageReport 已在 schema:824–836，缺 HTTP 204 與計帳語義；正式化 PUT /budget/limits、首次授權與重送不可再派、真實結算與舊 /usage。owner-only 結算與 02:142 的雙寫入 epoch 草案相異，建議沿用，待主持人裁決；沒有已授權後的撤銷接口 |
| `server.ts:354–363,1247–1256` | 無固定費率的舊列以目前價格查表。要能證明該價表與歷史相符或顯示未知；不得悄悄用新的單價結清 |
| packages/engine/src/advance.ts:514–530,578–599、entertainment.ts:61–89 | 保留舊開放事件；新寫者驗完成的物品／娛樂欄並以權威狀態核實降 |
| apps/server/src/server.ts:796–802,999–1009,1068–1075；packages/engine/src/advance.ts:139–149,215–229,264–279,353–363,478–485,614–623,730–744,882–889,985–995、apply.ts:95–106,325–333、fallback.ts:87–101 | §6.3 新寫者另驗行走時序／改道／等待的 path、目的地與時序，導演事件的模板、房間及 phase，中斷的原因與位置，備援起因，道具移交與知識來源。Python 核起因、地圖格、模板 kind=template_id、人物與物品引用，engine 測實際路徑與見證。每個分支取真寫者樣本與刪一必填欄的反例。歷史 path_rerouted 沒有改道原因，保留原鏈，不能推成已避障 |
| apps/server/src/database.ts:613–659,795–828,855–915,995–1037,1113–1118；apps/server/src/server.ts:1648–1675,1913–1925 | 改切點基線、歷史費率與正文重播順序，分離不可重用起因及發件高水位；舊累計量查不到逐筆涵蓋，不能釋放未結上界 |
| packages/provider-anthropic/src/provider.ts:118–131,179–187、apps/web/src/scheduler.ts:583–605 | 最終本文與送件權尚未綁定。須封住正常遊玩、重試與跨頁接手的每次付費 POST；保留讀取及舊帳對帳 |

## 審查回應

| 審查者 | 編號 | 等級 | 判定 | 回應 |
|---|---:|---|---|---|
| 相容性 | 1 | 阻擋 | 採納 | 兩個 strictRequired 分支就地宣告欄位，§6.2–3 與完整 bundle 編譯。 |
| 相容性 | 2 | 阻擋 | 採納 | §8 僅豁免指定封閉引用的屬性名，保留巢狀值及他處負控制。 |
| 相容性 | 3 | 阻擋 | 採納 | §6.3 以寫者／快照背景分流，同 marker 的歷史額外欄仍可讀。 |
| 相容性 | 4 | 阻擋 | 採納 | §3 保留文字 seed 的確定性，採固定轉換及整份建局驗證。 |
| 相容性 | 5 | 阻擋 | 採納 | §5.1 裸檔、私有 DB、原交易帶各有證據界線，07 只驗格式。 |
| 相容性 | 6 | 阻擋 | 採納 | §3.1 以操作切點清租約、接原鏈，匯入當下保存新段及發件高水位。 |
| 相容性 | 7 | 阻擋 | 採納 | §5.2–3 封存目的房及事實原文，真正續玩核路徑、見證與下一情境。 |
| 相容性 | 8 | 阻擋 | 採納 | §7.5 按可核對切換水位區隔基線，鏡像與結算同交易計帳。 |
| 相容性 | 9 | 阻擋 | 採納 | §7.3 把凍結的最終本文、可證上界與一次性 POST 綁定。 |
| 相容性 | 10 | 阻擋 | 採納 | §7.3–4 持久化邏輯嘗試與收據，跨頁及晚結有逐筆對照。 |
| 相容性 | 11 | 應修 | 採納 | §1、§3.1 增加雙向標記條件、相容方向及 API 行為改動。 |
| 相容性 | 12 | 應修 | 採納 | §2 逐鍵查新局、原檔、舊列或重寫來源，區別缺美術與缺證。 |
| 相容性 | 13 | 應修 | 採納 | §3 先配置全員再建狀態，依地圖及家具阻擋測首房不足。 |
| 相容性 | 14 | 應修 | 採納 | §3 分別核 M9 全員臥室、通用 starts、版本與跨表引用。 |
| 相容性 | 15 | 應修 | 採納 | §5.1、§6.1 收窄新派工，補可中斷及遞延候答正反例。 |
| 相容性 | 16 | 應修 | 採納 | §6.2 核 URL 與保存結果，按起因計嘗試、按提交順序計視窗。 |
| 相容性 | 17 | 應修 | 採納 | §6.2、§7.3 分開語義、傳輸、付費及熔斷計數，截斷須有父項觀測。 |
| 相容性 | 18 | 應修 | 採納 | §6.3 寫者約束物品欄，娛樂實降依原狀態重算，缺證可定位。 |
| 相容性 | 19 | 應修 | 採納 | §7.1 補 claim、events、state、save 等傳輸表及 DTO。 |
| 相容性 | 20 | 應修 | 採納 | §7.1 按路由和檢查順序列錯誤，區分 /usage 已有 DTO 與缺少的語義。 |
| 相容性 | 21 | 應修 | 採納 | §5.1、§7.1 用還原診斷與請求指標，保留 proposal 指標原義。 |
| 相容性 | 22 | 應修 | 採納 | §7.2 持久停止狀態、恢復操作、在途滿額凍鐘與 mock 分帳。 |
| 相容性 | 23 | 應修 | 採納 | §7.3–4 先重播歷史，再查新資格；標費率與 token 來源。 |
| 相容性 | 24 | 應修 | 採納 | §5.1–2 逐欄驗來源、實際獨占、缺值與明確空值。 |
| 相容性 | 25 | 應修 | 採納 | §6.3 與差異表補寫者 body、引用與因果驗證。 |
| 相容性 | 26 | 應修 | 採納 | §7.2–5 分列 422／409、數值精度與匯入另帳邊界。 |
| 相容性 | 27 | 應修 | 部分採納 | §8 定短檔直傳、長檔往返及 413；支援容量交主持人。 |
| 相容性 | 28 | 應修 | 採納 | §7.5 定 ECMAScript canonical 與半 nano 向上取整向量。 |
| 相容性 | 29 | 建議 | 採納 | §8 用 manifest 分開 DTO、先決材料及執行層。 |
| 相容性 | 30 | 應修 | 採納 | §1、§3.1 更正兩處折疊描述，若屬不可撤語義須另議 v2。 |
| QA | 1 | 阻擋 | 採納 | §2、裁決表列舊寫者供應者、獨立觀測及缺件出口。 |
| QA | 2 | 阻擋 | 採納 | §5.1 三份合法裸檔走公開入口，核診斷、無副作用及有證據對照。 |
| QA | 3 | 阻擋 | 採納 | §5.2 兩個真切點及單變因負控制，強制多／少一筆改道。 |
| QA | 4 | 應修 | 採納 | §5.3 私下吃他人物品必生一筆秘密，已知無主者另驗零筆。 |
| QA | 5 | 應修 | 採納 | §3 指定補位房格與四拒絕；採 request_issue 定位，保留舊 proposal 指標含義。 |
| QA | 6 | 應修 | 採納 | §4 第四路走真實 HTTP 存讀，獨立比待決、原鏈與每版摘要。 |
| QA | 7 | 阻擋 | 採納 | §7.3 用假端點逐通配對，分開有效 epoch 競額與舊 epoch 拒絕。 |
| QA | 8 | 應修 | 採納 | §7.2 驗美元／次數臨界、各停因、凍鐘及玩家可繼續操作的功能。 |
| QA | 9 | 阻擋 | 採納 | §7.4 固定未知期間讀舊檔及接手的次序，最後才補結。 |
| QA | 10 | 應修 | 採納 | §7.3 驗 commit 前回滾；已授權的單階段許可沒有可撤銷正例。 |
| QA | 11 | 阻擋 | 採納 | §7.4 替換舊費率衝突斷言，有價、釘價與缺價各自驗。 |
| QA | 12 | 應修 | 採納 | §3.1 保存並回復高水位、雙 origin 及切點租約操作。 |
| QA | 13 | 應修 | 採納 | §6.1、§6.3 用實際零位元組與派工正控制；以權威 fun 驗降幅。 |
| QA | 14 | 建議 | 採納 | §8 固定先決裁決、各包寫入者及同 SHA 驗收證據。 |
| QA | 15 | 應修 | 採納 | §2、§8 逐欄缺值、卡表與畫面反查，含冷匯入及 seek。 |

第二輪意見來自 docs/plan/_reviews/06-rereview-compat.md（相容）與 docs/plan/_reviews/06-rereview-qa.md（QA）。編號指各檔新增發現，回查首輪的項目另標。

| 複審與編號 | 等級 | 發現 | 判定 | 依據與修訂位置 |
|---|---|---|---|---|
| 相容 1、QA 2 | 阻擋 | 舊局外附旁證在匯出時遺失 | 採納 | §5.1、§7.1 以 portable 回傳可直接再匯入的封套；同一回應送到第二個空 DB。現行 GET 只回快照（server.ts:1820–1824）。 |
| QA 1 | 阻擋 | 交易帶拒收已發的 idle/null 租約 | 採納 | §3.1 歷史發件依可信來源選舊規則，§5.1 驗原提案、結果及續玩不重派。schema:746–754 容許舊觸發，server.test.ts:1300–1313 是模擬舊列的測試。 |
| 相容 2、QA 3 | 阻擋 | 空帳首次預扣缺 cause_id | 採納 | §6.1、§7.3 在協商 201 提供 X-COG-Cause-Id，空佇列首發、換租與接手各有斷言。現行 201 只回 context（server.ts:1638–1645）。 |
| 相容 3、QA 4 | 阻擋 | 發件未保留影響 digest 的協商欄 | 採納 | §3.1 記錄每張租約原上限及欄位有無；同段兩張不同協商的租約以各自原摘要驗證。context.ts:378–384 雜湊整份本文。 |
| 相容 4 | 應修 | 明確限流／過載後無合法重試鍵 | 採納 | §7.3–4 以父回執、傳輸序號與新許可限制每次 POST，回應失落仍保留預扣；對應 scheduler.ts:538–578。 |
| 相容 5 | 應修 | 零送件硬停無可回傳的結案結果 | 採納 | §6.1–2 定 204、撤租、稽核與恢復後一次派工。一般角色走現行 abandon 會實際套用 fallback（server.ts:1764–1788）。 |
| 相容 6、QA 5 | 應修 | 內嵌結果事件漏驗 | 採納 | §6.2 對 result.events 套 WriterEvent11，再逐 seq 比對副本。通用舊 CommitResult 仍依 schema:756–770 讀取。 |
| 相容 7 | 應修 | 無標記快照可含 room_kind | 採納 | §3.1 限制 locations 每列，並以原 reader 驗舊格式輸出；原 Location 封閉（schema:76–89）。 |
| 相容 8 | 應修 | 晚結時測到的可能只是失效租約 | 採納 | §7.4 以有效 epoch、另一有效租約及新鍵，驗只有 usd pending，再驗晚結後同條件成功。load 會撤租（database.ts:1340–1345）。 |
| QA 6 | 應修 | 最後餘額競逐被同一邏輯鍵攔下 | 採納 | §7.3 設兩個各自可核准的起因，共用有效 epoch，只容一筆美元；驗 200 與 429 及各自 POST 增量。原測例共用本文（server.test.ts:2616–2649）。 |
| QA 7 | 應修 | 建局沒有 paid／mock 選帳輸入 | 採納 | §3、§7.2 定 scheduler_mode、缺省值、持久化與 GET R 讀回；重啟後以付費零額驗兩局的 advance。現行 createRun 只送世界與卡（api.ts:91–98）。 |
| QA 回查首輪 4 | 應修 | 冰箱布丁無合法轉手起點 | 採納 | §5.3 分開內建冰箱與已持有的可重演初態，後者走合法 consume、真匯入與秘密事件。 |
| QA 回查首輪 8 | 應修 | 警告常亮也可能過驗收 | 採納 | §7.2 明驗兩個門檻前無該維度警告，到線才出現；依 docs/plan/05-verification-and-risks.md:60。 |
| 相容回查首輪 27 | 應修 | 既存超限檔的遷入 | 部分採納 | §8 將旁證算入總長並列分塊遷入驗法；支援容量與上限外範圍仍待主持人裁決。 |

第三輪終審來自 docs/plan/_reviews/06-final-compat.md（相容）與 docs/plan/_reviews/06-final-qa.md（QA）。

| 終審來源 | 等級 | 發現 | 判定與驗收位置 |
|---|---|---|---|
| 相容、QA | 阻擋 | 舊局續玩後的結案列在可攜往返中遺失 | 採納。§5.1 按段輸出與驗列，兩種相同結果的備援在第二個空庫逐欄對回原結案列。 |
| QA 回查二輪 4 | 阻擋 | 抄用 max_model_calls 也能通過協商測例 | 採納。§3.1 以三張原提案驗省略、3、2，誤抄時必須定位第三張。 |
| 相容、QA | 應修 | 舊帳本的 CHECK 拒收 provider_retry | 採納。§7.3 用未結父單驗升級、重開、原 hold 與子鍵只核一次。 |
| 相容 | 應修 | 僅有私有存點時缺少 portable 匯出失敗契約 | 採納。§5.1、§7.1 同點驗原地載入、原檔下載與可攜缺證診斷。 |
| QA 回查二輪 7 | 應修 | 明送 paid／mock 的建局測例漏驗舊請求 | 採納。§7.2 以省略模式的原本文驗 paid 與零額首步凍結。 |
| 相容回查首輪 27 | 部分 | 既存超限檔的支援範圍 | 維持 §8 的分塊驗法，容量上限仍待主持人裁決。 |
