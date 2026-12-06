# 觀察屋｜M7 前的 cog.v1 契約修訂

**提案基準**　開發分支 `claude/project-thread-o34b9u`，指定快照 `2870695`。本文是交給契約、引擎、後端及前端實作者的修訂規格。M7 驗收的是在同一候選版上實際建局、存讀、匯入及回放的結果。依據為 `docs/p2/m6-brief.md:44–48`、`docs/plan/04-roadmap-milestones.md:79–87`、`docs/plan/02-spec-revision.md:88–96,125–146,189–200`。六項主持人裁決以 `docs/plan/README.md:38–47` 為準。

## 1　交換版本與相容方向

**採 cog.v1 的次修訂 1.1。** 保留 `schema_version: "cog.v1"`、bundle 的 `$id`、原必填欄及原事件位元內容。新存檔在 `versions.contract_revision` 寫 `"1.1"`。缺標記走舊讀法。匯入後保留來源版本，只有具備全部新寫檔證據才可聲稱是 1.1。新讀者須接受舊資料；舊 Ajv 對封閉物件會拒收新欄，故先升讀者再開寫者。舊格式可驗證、可看事件、可驗鏈、可逐版驗證及可等價續玩分別報結果。修改既有必填值的含義、刪欄或改變交易版號算法，須另提 v2。

| 修訂內容 | 分類與相容條件 |
|---|---|
| 分開場景／世界／角色／規則版，封存實際起點 | 新增選填欄與 1.1 寫者規約。舊 `content_version` 仍可同時解出兩個鍵 |
| 建局 `starts` | 既有 HTTP 封包正式命名，加選填欄；省略沿用舊開局 |
| `state_version`／測試用 `world_hash` | 裁決 (C) 撤案，沒有資料遷移 |
| 舊計畫完成、路徑承諾、物主與持有人 | 還原錯誤修復，加可攜證據及診斷，均排在 M7 前；保留原始歷史事件 |
| 決策紀錄、完成事件內容 | 新增存檔側錄及有識別碼的 payload 分支；保留舊事件與 `source` 值 |
| 204、預扣、結算、預算狀態、舊用量 | 補訂傳輸契約與新增狀態資訊，沿用既有錯誤包；硬停履行已裁決的 §10.3 |
| M9 | `cog.oc-import.v0` 繼續用 `target_schema: "cog.v1"`。角色卡封存、升 `profile_version`；選房 UI 留到匯入器。見 `docs/m9/consensus.md:17–29`、`docs/m9/README.md:137–174,203–207` |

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

**逐版驗法。** `apps/server/src/server.ts:700–716` 檢原鏈與末態；`apps/web/src/replay.ts:37–95,98–130` 依目前的內建／通用開局重建，拿 checkpoint 自身附的摘要比較，且只列有事件的版本加末版。M7 #6 改用原始開局、原規則及原交易邊界，涵蓋空事件的推進。每次成功提交時另存 `(state_version, state_hash)` 作對照。在乾淨分頁用另一份材料逐筆執行權威轉移：封存初態（含起點）、seed、已提交的推進 tick 數、實際提交次序、錄下的模型／備援選擇與識別碼。租約依原時點與當時情境重建；無須呼叫供應商。用重建世界算摘要；不能把欲比對的末態或該版 checkpoint 本身當作該版轉移。維持每版的 expected/actual 與首個歧異，分列原鏈、狀態與畫面。M7 歷史基準以唯讀驗收 fixture 封存原交易帶與原執行時另存的摘要；1.1 續玩證據見 §3、§5。單一舊檔若只有末態與事件且缺交易邊界，列出不可驗的版號，不補造交易。`docs/plan/04-roadmap-milestones.md:95–103`。

**範例與驗證。** 保留 `07-save-snapshot.json:7–18,705` 為結構例，不當作實跑的逐版 golden。另加 `08-versioned-save.json`（同 scene、不同世界內容、兩張不同版卡）與 `negative/08-profile-mismatch.json`（單一索引與卡片不合）。`validate.py:110–117,259–265` 擴驗新舊兩路讀取、索引集合、版本一致性；保留 01–07 的原雜湊。`packages/contracts/test/examples.test.ts` 驗兩種 reader 分支，`apps/server/test/server.test.ts` 驗連續 load/import → save 版本不漂移，`apps/web/src/world-compatibility.test.ts` 驗相同世界／場景 ID 改內容仍可配原圖及缺圖明確拒載。`tests/acceptance/src/p1.spec.ts` 加舊局逐版獨立對照及中途路徑竄改定位，驗 #5、#6、#8。

## 3　建局 API 與實際出生格

`apps/server/src/server.ts:95–99,173–187,489–537,1397–1411` 目前只收世界、1–8 張卡和選填的 16 碼 seed。內建分支沿用樣板起點；通用局依 profiles 順序從第一個 location 的可走格依 y、x 取不同格。`apps/web/src/api.ts:42–46,91–99` 只傳世界與卡。新增下列定義與 `SaveSnapshot.properties.initial_starts`（`array`，元素為 `ResolvedStart`，1–8 筆）。1.1 建局時即保存**全部人**的實際位置；每次存檔帶出原初值，不能用存檔當下位置覆蓋。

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

**分房規則（推論）。** `starts` 採陣列以保留重複指派供拒絕。省略整欄就完全沿用原規則（包括通用局的第一間房）。給定時可只指定部分角色；先保留所有明確指派的房間與格位，再按 profiles 順序處理未指定者。先試其舊版預設房／格；如臥室已保留或格位不夠，依場景 locations 順序選第一個可用房與合法格。整份配置都找不到容納位置才拒絕。以所選場景版本的臥室 ID 清單辨識私人房，apt4.0 的三個 ID 見 `packages/engine/src/sample.ts:35–42`；已知模板採版本註冊表，不從可改的顯示名推測。`Location` 現無房型（schema:76–90）；自訂模板可在 `Location.properties` 加選填 `room_kind`（下列片段），與已知模板清單矛盾時拒收；沒有分類的舊地點可單人指派，只有要共用而無法判定房型時回 422 並指出缺少 `room_kind`。公共房可共用，仍須各占不同合法格。房間須存在、人在局內、每人只出現一次（同房重複也拒絕）、每間臥室至多一人。先依原開局產生角色需求與道具，僅更換指定角色位置與 location；按 profiles 順序在房內依 y 再 x 選界內、可走、未占格。格不足或交叉引用錯回 `422 SCHEMA_INVALID`，在 `violations` 用 `FIELD_COMBINATION` 和出錯列的 JSON Pointer。未知欄 `422 UNKNOWN_FIELD`，成功 `201 CreateRunResponse`。一次驗完才建局；POST 無冪等鍵。M9 envelope 的 `room_assignment` 轉成 `run_request.starts`，保留 `target_schema`。M9 示例規則要求每人一間臥室，建局 API 亦容許公共房。`docs/m9/check-examples.mjs:45–53`。

**範例與驗證。** `09-run-starts.json` 使用非內建角色指定兩間臥室；另測省略、共用公共房及舊 seed。`negative/09-*.json` 各獨立改為未知房、局外人、一人兩房、兩人同臥室，另測部分指定成功與無空格拒絕。`validate.py` 在 schema 驗證後核對集合與房型，驗 `initial_starts` 恰等於初態角色資料。`apps/server/test/server.test.ts` 從 `POST /v1/runs` 驗四個拒絕原因、無局落盤、201 回應位置與 seed 決定性；存檔前移動角色、重開匯入後仍讀到初始格。舊檔用已確定的舊初始化版本與原 profiles 順序重建，材料不足則標示起點未知。`apps/web/src/replay.test.ts`、`tests/acceptance/src/p1.spec.ts` 驗 #1、#6、#8；M7 驗 API，M9 才驗選房操作。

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

`ReplayTrace` 的初態可從已釘版的初始化器產生；`initial_starts` 是其位置輸入。另存下列逐批索引與有序操作，回放器只消費已提交輸入。`checks` 是執行當時獨立觀測的權威摘要，不能當轉移輸入。測試從另一份封存基準核對它們；可攜檔上的 SHA-256 用於查錯，沒有簽章的檔案不能證明來源真實。

```json
{
  "ReplayTrace": {
    "type": "object",
    "additionalProperties": false,
    "required": ["origin_run_id","initial_state_hash","steps","checks"],
    "properties": {
      "origin_run_id": {"$ref":"#/$defs/RunId"},
      "initial_state_hash": {"$ref":"#/$defs/Sha256"},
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
          "order": {"type":"integer","minimum":1},
          "lease_expires_at": {"type":"string","format":"date-time"},
          "max_model_calls": {"type":"integer","minimum":1,"maximum":3}
        }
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

紀錄每個成功的世界 batch、同 tick 的 lease 開／撤及是否將真實起因排回。`advance.ticks` 是該批**實際**推進量，無事件也必記；回 204 或 0 tick 時若有清理租約，只記相應租約操作。`issue` 的 tick 由當前重建世界決定，使用原 ID、順序、到期時間與原版本提示產生相同快照。`model` 是經後端核准的提交，不保存 provider 原始回應；`fallback` 帶引擎當時使用的內部 proposal ID。從 replay trace 回放沒有任何送件／核准付款的權限。原局所有步驟依原 run_id 計算 digest 與回放，匯入新局要保留原執行身分作比對：以 `ReplayTrace.origin_run_id` 記錄各段原局別，歷史提案與歷史檢查依此解讀。續玩另起一段時，為存檔另加選填 `replay_segments`：元素沿用相同的 ReplayTrace，以各段自己的局別、初態摘要與實際步驟依序銜接，不改寫舊提案的 digest。`replay_trace` 為首段，後段第一個初態摘要必等於上一段末態摘要；在兩段交界套用已驗證的 portable 還原規則、清租約、重映 run_id 與鏈。可攜匯入在新局第一次續存時才開新段；同局回溯應截斷尾段。

```json
{"replay_segments":{"type":"array","items":{"$ref":"#/$defs/ReplayTrace"}}}
```

`checks` 含該段初版與每個確實加版的 batch，逐版連續、同版 lease 操作不製造額外版。按 seq 比較重建的事件與檔內事件後再比 checks；任一不一致就回報第一筆。`validate.py` 核對版本索引、同段 ID、段界與終態，另由引擎跑實際步驟。`08-versioned-save.json` 增加無事件批、同 tick 發兩租約的原序及移動中的可攜存檔；反例單改中途 movement 路徑（即使測試重算了鏈頭也要由獨立重播抓到）。舊檔缺 trace 仍可驗證結構、鏈及可核對的部分；僅缺歷史逐版摘要且另有足夠續玩證據時，只標記逐版驗證「未查證」，不阻斷可證實的續玩。只有無法確定未來轉移時才套用 §5.1 的還原失敗回應。

## 4　同一交易邊界與不同切法的比較

裁決 (C) 已撤回「每 tick 加一版」。schema:22–24、`docs/contracts/validate.py:215–225`、`packages/engine/src/mutations.ts:30–61` 定義的是每筆**提交世界變更的 batch** 恰加一版，該批事件共用版號。查詢、租約記帳或回 204 不能單憑 SQLite 有寫入就增加世界版號。下列原定義維持；本項不新增契約欄、驗證分支或舊檔預設。

```json
{
  "StateVersion": {"type":"integer","minimum":0,"description":"Increments by exactly 1 per committed batch (one DB transaction)."}
}
```

`packages/engine/src/state.ts:18–26` 的 `state_hash` 排除頂層 `run_id/state_hash`，仍含 `state_version`。同局、同交易邊界驗完整事件、每版摘要與鏈頭。可攜匯入另建 run，先驗原鏈，再替換事件局別重算新鏈（`apps/server/src/server.ts:1166,1849–1870`），兩條鏈各自有效。同切法比較續玩事件只正規化局別，保留 seq、事件與因果 ID、版號、payload、順序及文字。

只有跨切法的 §12(a) 用 `world_hash`：取 `schema_version, sim_tick, last_event_seq, rng_state, characters, relationships, objects, items, conversations, threads, knowledge, environment` 的 canonical JSON UTF-8 算 SHA-256；保留陣列順序與巢狀 `entity_version`。它只出現在測試。四路為 240 tick 整批、240 次單步、不規則切段、同局中途存讀；固定 seed、決策 ID、proposal ID、結果、提交 tick 與次序，各路取自己租約的 digest/base。只在跨切法忽略事件頂層 `state_version`。另比 pending、預留、持有人、RNG、耐受與排除旗標，並在切鏡與 0.5×／1×／4× 驗同 tick。正例沿用 03/04 與 `packages/engine/test/m6e.test.ts:130,893–928`；反例在測試副本改嵌套版本或 payload 要失敗，向封閉 `WorldState` 注入 `world_hash` 應遭 Ajv／Python 拒絕。保留 `validate.py:215,223` 原斷言。依 `docs/p2/state-version-note.md:9–22`，跨切法的內容比較不能替代 M7 #6。

## 5　三個 M7 前必修的存讀差異

以 server 建檔時刻的一致快照為界。`apps/server/src/database.ts:1271–1302` 同局可另讀 `engine_state_json`，可攜檔只有 `snapshot_json`；`apps/server/src/server.ts:920–928,1149–1155,1209–1223` 已有檢查及兩條還原路徑。建議 1.1 寫者將以下三份證據共同放入 `SaveSnapshot.resume_evidence`，不納入 `WorldState` 或歷史事件雜湊。在接受精確續玩前驗相符的局、版、末態摘要、鏈頭、起因、行動與引用；不可只憑一個形狀正確的物件覆蓋有矛盾的歷史。旁證同樣是玩家上傳的遊戲資料，不能產生租約或付款權限。

### 5.1　缺 plan_completed 的舊檔

**現行與判準。** `apps/server/src/server.ts:975–1017,1054–1065,1139–1145` 在重建佇列時只看 `plan_completed === true`。`packages/engine/src/advance.ts:495,578–598,644–658,1056–1069` 的條件是完成當下有短期意圖，對人說話則先等回話；無人答覆到期另有一條 `plan_complete` 路徑。`packages/engine/src/apply.ts:416–438,470–476` 的開始事件沒有意圖文字，空的新意圖還可能保留先前的意圖。不能把所有 model 開始或所有完成一律補成有計畫。

**還原順序。** 依原規則與 seq，優先採同一時間線、通過摘要核對的先前引擎狀態／私有待決資料；可攜檔讀下列確切佇列或從已知初態及已提交轉移重建。舊 `rs_core.1` 無旗標時，查相符決策結果 `CommitResult.changed.characters[].short_term_intent`（schema:756–782）、其 `set_by_event_id` 及後續替換／清除；可確認完成前仍有意圖才排回該角色，`source_event_id=完成事件 ID`、`not_before_tick=完成 tick`，忙碌時按原規則延後。對人發話走候答期限，回話則取消；檢查後續 `action_started/decision_fallback` 的原因引用，已消耗的起因不重派。已發租約只恢復可受理的起因，舊租約、舊 `idle` 不產生付費權限。若多種過去狀態都符合舊檔，記下角色、完成事件及缺哪一段證據；保留原檔、文字及可驗部分，禁止標示精確續玩成功。此為修復讀者，禁止把推測旗標補寫到原事件。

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
        "enum": ["PLAN_EVIDENCE_MISSING","PATH_EVIDENCE_MISSING","OWNER_EVIDENCE_MISSING","REPLAY_EVIDENCE_MISSING"]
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
    "required": ["state_version","state_hash","event_chain_head","pending_decisions","awaiting_reply","in_flight","item_owners"],
    "properties": {
      "state_version": {"$ref":"#/$defs/StateVersion"},
      "state_hash": {"$ref":"#/$defs/Sha256"},
      "event_chain_head": {"$ref":"#/$defs/Sha256"},
      "pending_decisions": {"type":"array","items":{"$ref":"#/$defs/PendingDecision"}},
      "awaiting_reply": {"type":"array","items":{"$ref":"#/$defs/ReplyWait"}},
      "in_flight": {"type":"array","items":{"$ref":"#/$defs/SavedAction"}},
      "item_owners": {"type":"array","items":{"$ref":"#/$defs/SavedItemOwner"}}
    }
  }
}
```

**對外呈現（推論）。** 只有歷史材料不足時，建議以 `422 SCHEMA_INVALID` 加選填的 `error.restore_issues`（下列 properties 片段）拒絕精確還原，原地讀檔須保持原局不變，匯入不建立可推進的局；前端可用原檔播放文字並顯示「無法完整還原」。未知引擎／規則版本另用 `400 VERSION_UNSUPPORTED`。成功的同局 load 仍回 200，import 回 201。`apps/server/src/server.ts:1828–1870`。

```json
{"restore_issues":{"type":"array","items":{"$ref":"#/$defs/RestoreIssue"},"minItems":1}}
```

成功回應沿用目前欄位（`apps/server/src/server.ts:1838–1845,1868–1870`）。同局 load 接受現有客戶端的空物件、查 owned 與 epoch；portable import 輸入 `SaveSnapshot`。前者沒有客戶端冪等鍵，後者每次成功建立新 run 與新 save。若缺推進證據而拒載，不能執行原地回溯。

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

**範例與測試。** `10-legacy-plan.json` 配已封存舊初態與提案結果，能還原唯一 pending；`negative/10-ambiguous-plan.json` 為結構合法、精確還原應失敗的例，不能當成格式錯。`validate.py` 對可確認者比完整四元組，對未知者核診斷 code 與事件；同一組證據移除意圖、改為已消耗或回話只改對應結果。`apps/server/test/server.test.ts:1416–1576` 擴充無旗標、曾有／從未有意圖、曾消耗、已回話、逾期五種分支；存檔讀回與新分頁可攜匯入都驗待決清單與後續事件。支援 #5、#6、§12(a)。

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
      "item_owner_at_start": {"anyOf":[{"$ref":"#/$defs/CharacterId"},{"type":"null"}]}
    }
  }
}
```

`occupied_tiles_at_commit` 以 (y,x) 排序寫出，還原成引擎的格位集合。`null` 預留格表示已失去／釋放，最後獨占格未知與引擎未記錄須分清；新建動作依實際初值封存，`last_exclusive_position: null` 只代表從未有獨占格。依開始事件、在途動作與現行 path 還原其餘公開值，物件預留以 `state.objects[].occupied_by` 為準（server.ts:841–846）。舊檔先驗同局私有資料，否則用原初態與每次移動轉移重演最後一次路徑承諾與失敗的避障嘗試；無法區分就報 `PATH_EVIDENCE_MISSING`。無進行中行動可確定寫 `[]`。

**範例與測試。** `11-mid-path.json` 保存非避障的讓位改道後、另一人剛走進前方格的狀態；`negative/11-path-evidence.json` 分別以越界格、錯開始 ID、和有獨立歷史可揭露的旗標翻轉為單錯控制。`validate.py` 核對每個在途行動恰有一列、承諾格不重複且在地圖內、index 與路徑／現格相符、獨占預留不重複，語義控制交給重播。`packages/engine/test/movement.test.ts`、`apps/server/test/server.test.ts:1577–1732` 加原局與可攜匯入雙路：相同輸入／提交邊界逐 tick 核對下一個 `path_rerouted`、位置、路徑、end_tick、預留、**全部**續玩事件及逐版 state_hash；反向設已嘗試但無路，兩路都不再避障。用固定 ID 的錄製回應或比較存前已開始的行動，依 §4 處理新局識別。支援 #5、#6、§12(a)。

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
        "properties": {"status":{"const":201},"body":{"$ref":"#/$defs/DecisionContext"}}
      },
      {"type":"object","additionalProperties":false,"required":["status"],"properties":{"status":{"const":204}}}
    ]
  }
}
```

`POST R/decisions` 沿用 schema:806–813 的 `DecisionRequest`，必填 `schema_version, actor_id, kind`。現行 `apps/server/src/server.ts:572–624,1535–1645` 在局鎖內選最高優先且已到期、來源已提交、屬本局的戲劇起因。依序為 `addressed > interrupted > perceived_event > thread_beat > plan_complete`；普通 idle 與 need_urgent 交給規則。核發新租約，或重取同角色仍有效的開放租約，均回 `201 DecisionContext`（同 ID 與 digest）；無 request_id 型冪等鍵。尚未到期、無起因、角色忙碌／睡眠、或目前不提供的 `memory_summary` 回 **204 空本文**，允許整理失效租約，沒有新租約、扣款或供應商請求。局外角色回 `404 DECISION_NOT_FOUND`。硬停時仍准完成在途工作，對本來可新開的戲劇租約回 `429 RUN_BUDGET_EXHAUSTED`（新增行為）。`apps/web/src/api.ts:53–77,145–155` 已能讀空本文。

相鄰收尾路由保留 `POST R/decisions/:decisionId/proposals` 的 `ActionProposal → 200 CommitResult`，`(run_id,proposal_id)` 同內容回 `replayed:true`，異內容 409；`POST …/:decisionId/abandon` 為 `AbandonRequest → 200 CommitResult`，忙碌而重新排程則 204 空本文，沒有備援結果。abandon 沒有獨立冪等鍵，已結案再送按租約狀態回錯。兩者共用 epoch；另有 `404 DECISION_NOT_FOUND`、`410 DECISION_EXPIRED`、`409 DECISION_ALREADY_RESOLVED/STALE_CONTEXT`；提案可回 `409 IDEMPOTENCY_CONFLICT/CONTEXT_DIGEST_MISMATCH/ATTEMPTS_EXHAUSTED/TARGET_BUSY`、`422 ILLEGAL_ACTION/NO_PATH/CONTENT_REJECTED`；備援套用失敗沿用引擎對應錯誤。見 `apps/server/src/server.ts:1648–1739,1743–1789`。共通錯誤見 §7.1。

**驗證。** `13-decision-http.json` 包含 201 新建、重取、204 三種案例；`negative/13-body-on-204.json` 是 `{"status":204,"body":null}`，Python 驗封套拒收。`apps/server/test/server.test.ts:554–618,2105–2263` 驗原 ID 重取及無工作後租約數、帳本數均未增加；`apps/web/src/api.test.ts` 驗空本文從不呼叫 `response.json()`，`tests/acceptance/src/acceptance-1.spec.ts` 驗無起因不送件。舊租約的付費資格不隨存檔移轉。支援 #1、#5、#9。

### 6.2　決策紀錄與來源

`apps/server/src/database.ts:29–48,320–327,1113–1118,1218–1224,1246,1340–1345` 已記錄發件次序與租約狀態。`apps/server/src/server.ts:1609–1643,1723–1738,1771–1786` 的 model 結果含 `actor_id/reason/source_event_id/issued_tick/order/result`，fallback 另記 `abandon_reason` 及可省略的 `attempts_used`。`order` 是發租約次序，同 tick 可有多筆；提交次序由 `result.state_version` 與事件 seq 表示。schema:718–743 已有 `source` 六種值，schema:746–755 僅描述 pending，均不能完整表示結案歷史。

新增 `SaveSnapshot.decision_records`，值為 `array<DramaticDecisionRecord>`，1.1 寫者輸出當前時間線已實際提交的模型／備援輪次，空陣列亦明記。未結案起因另存 §5.1；`expired/load_invalidated` 留在稽核帳，沒有虛構的 CommitResult。以下定義之 `outcome` 對應 DB 同名欄位。

```json
{
  "DramaticReason": {"type":"string","enum":["addressed","interrupted","perceived_event","thread_beat","plan_complete"]},
  "DramaticDecisionRecord": {
    "type": "object",
    "additionalProperties": false,
    "required": ["decision_id","actor_id","reason","source_event_id","issued_tick","order","outcome","result"],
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
      "result": {"$ref":"#/$defs/CommitResult"}
    },
    "allOf": [
      {
        "if": {"properties":{"outcome":{"const":"fallback"}}},
        "then": {"required":["abandon_reason"]},
        "else": {"properties":{"abandon_reason":false,"attempts_used":false}}
      }
    ]
  }
}
```

正常日常動作記 `source:"rule"`；已交模型但失敗、放棄後由規則代決的開始動作記 `source:"fallback"`；核准的模型動作保留 `source:"model"`。其他後果仍按實際事件來源寫。日常規則、發件重試與僅過期的租約不計入已結案的模型決策分母；同決策結案唯一。見 `docs/plan/02-spec-revision.md:60–62`、`packages/engine/src/advance.ts:578–598`、`packages/engine/src/fallback.ts:96–101,151–178`。不對規則日常偽造決策紀錄。每列 actor/決策/開始原因/結果引用須能在本時間線找到，來源 tick ≤ issued_tick ≤ result.sim_tick，結果及內嵌 events 屬本局；model 有 proposal ID，fallback 的 `result.proposal_id=null`。依 order 排序，唯一但可斷號。匯入可攜新局時對內嵌的 run_id 一併重映，原始證據可另查；截斷時間線不得混入讀檔後捨棄的決策。

舊檔缺此欄表示缺紀錄，與確知零輪有別；由匹配的 DB 紀錄、提案及歷史可確定多少便報多少，不以 event 序號推算發件 order 或失敗類別。`14-decisions.json` 放同 tick 兩角色逆序完成、一次正常日常和一次 timeout 備援；`negative/14-wrong-cause.json` 指到他局／未提交事件。`validate.py` 核因果、order、result ID 與 fallback 欄；`apps/server/test/server.test.ts:554–618` 加存讀、branch、重送不重複及匯入不恢復舊租約。`tests/acceptance/src/acceptance-9.spec.ts` 驗最近 20 個已結案模型決策，6 筆備援未熔斷、7 筆暫停，插入 rule 不影響比例（路線圖:60）。支援 #1、#4、#6、#8、#9。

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
    "allOf": [{"if":{"required":["entertainment_kind"]},"then":{"properties":{"action_type":{"const":"interact_with"}}}}]
  }
}
```

合入 `CommittedEvent.allOf` 的條件片段。只對有該版本標記的完成事件啟用封閉欄位；無標記舊事件保留原狀。未知版本可驗封套與原鏈，還原器須回不支援或標資料不足。新寫者每次完成必帶版本，有娛樂類才寫一對娛樂欄，零降幅也保留。

```json
{
  "if": {
    "properties": {
      "type": {"const":"action_completed"},
      "payload": {
        "type": "object",
        "required": ["payload_version"],
        "properties": {"payload_version":{"const":"action_completed.m6e.v1"}}
      }
    }
  },
  "then": {"properties":{"payload":{"$ref":"#/$defs/PayloadActionCompletedM6"}}}
}
```

`15-joy-completed.json` 含實降小於名目、降幅零、無娛樂欄的普通動作；`negative/15-missing-drop.json` 只刪配對欄，再測負數、錯種類。`validate.py` 由事件 seq 及 tick 重建定點耐受（每點實降加 10，上限 1000，每 tick 減 1，下限 0；>500 排除，<300 恢復），與封存基準比。只有同版規則的完整證據才可為舊事件導出收益；歷史規則若本來沒有耐受就依原版處理，缺資料不能把所有收益當零。`packages/engine/test/m6e.test.ts:650–715` 及 `apps/server/test/server.test.ts` 驗 0.40 的兩條不同歷史、0.50/0.30 邊界、動作中斷無收益、存讀及匯入重建結果。支援 #6、#8、§12(a)(b)。

## 7　預算 API 與伺服器帳本

### 7.1　端點、授權與錯誤

以下是這次須發佈的 HTTP 對照。`owned` 查 session 的玩家與局；`epoch` 另須已 claim 且送目前的 `X-Run-Lock-Epoch`，在局鎖內處理。所有 JSON 寫入拒絕未知欄。成功的兩個 PUT 許可路由一律 200，包含第一次預扣。`apps/server/src/server.ts:1268–1301,1352–1395,1873–2077`。

| 路由 | 權限、輸入 → 成功 | 個別失敗（共通項列於下方） |
|---|---|---|
| GET R/budget | owned；無 body → 200 BudgetReport | 查無局 |
| PUT R/budget/limits | epoch；BudgetLimitsRequest → 200 BudgetLimitsResponse；整組取代，不需 request ID，同值設定不累加 | 驗欄、局鎖 |
| PUT R/budget/requests/:requestId | epoch；BudgetPermitRequest → 200 BudgetPermitResponse；鍵為 (run_id, requestId) | 400 VERSION_UNSUPPORTED；404 DECISION_NOT_FOUND；410 DECISION_EXPIRED；409 DECISION_ALREADY_RESOLVED／IDEMPOTENCY_CONFLICT／ATTEMPTS_EXHAUSTED；429 RATE_LIMITED／RUN_BUDGET_EXHAUSTED |
| PUT R/budget/requests/:requestId/settlement | owned；BudgetSettlementRequest → 200 BudgetSettlementResponse；同一預扣鍵 | 404 DECISION_NOT_FOUND（該局沒有這筆 request）；409 IDEMPOTENCY_CONFLICT |
| POST R/usage | epoch；UsageReport → 204 空本文；累計量逐欄取最大值 | 驗欄、局鎖 |
| POST R/advance | epoch；原 AdvanceRequest → 200 AdvanceResponse | 硬停須用已定義的 stopped_by=budget；允許讀取、存檔、回放 |
| POST R/decisions | epoch；見 §6.1 的 201／204 | 除該節錯誤另有驗欄、局鎖 |

**共通錯誤表。** 回應皆為 schema:838–883 的 `ErrorResponse`（含 `schema_version, request_id, error.{code,http_status,message,retryable,retry_hint,violations}`）。未擁有／不存在皆 `404 RUN_NOT_FOUND`；需 epoch 者的無／舊 epoch 為 `423 RUN_LOCKED`；本文／路徑 ID 格式不符 `422 SCHEMA_INVALID`，未知欄 `422 UNKNOWN_FIELD`；伺服器自檢或未預期錯誤 `500 INTERNAL`。既有 `ErrorCode` 已列足本組所有實際代碼，缺的是分路由定義、可機讀停因及對應驗例。核准後變忙或租約不新鮮回 `410 DECISION_EXPIRED`；既有許可 replay 在驗新租約之前處理。`429 RATE_LIMITED` 的 hint 是 `wait_and_retry`；`429 RUN_BUDGET_EXHAUSTED` 是 `stop`。後者現以 `violations=[{code:"FIELD_COMBINATION",path:"/budget/status",detail:"exhausted" 或 "insufficient_balance"}]` 分兩種。此 path 是狀態位置，並非 proposal 中存在的 pointer；保留舊表示法，新增下列**選填**錯誤詳情，1.1 產生相關錯誤時填入。`apps/server/src/errors.ts:20–39,64–91`、`apps/server/src/server.ts:1314–1349,1982–2005`。

合入 `ErrorResponse.error.properties` 的欄位及新定義如下。`blocked_by` 列出這筆申請卡在哪些額度；`exhausted_limits`（下節）只列真正用盡的項目。checked requestId 與伺服器產生的 `ErrorResponse.request_id`（追蹤 HTTP 錯誤）是兩種不同 ID。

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
{"budget_failure":{"$ref":"#/$defs/BudgetFailure"}}
```

### 7.2　上限、餘額與硬停

`apps/server/src/server.ts:128–138,237–252,378–404,1873–1908` 的 GET 多 `requests`、設定上限的 PUT 沒有。`GET R` 的摘要也含 `usage, memory_counts, budget`（同檔:1414–1431），前端本機型別 `apps/web/src/api.ts:30–40` 漏列後兩者。以下形狀將數字與 threshold 原因分開；`thresholds` 為提議新增的選填物件，1.1 讀者須能從舊數字得到同結果。所有傳輸金額是美元，SQLite 以十億分之一美元的整數記帳，PUT 上限取 `round(max_usd × 10⁹)`。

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
    "required": ["warning_limits","exhausted_limits","hard_stopped"],
    "properties": {
      "warning_limits": {"type":"array","items":{"type":"string","enum":["calls","usd"]},"uniqueItems":true},
      "exhausted_limits": {"type":"array","items":{"$ref":"#/$defs/BudgetDimension"},"uniqueItems":true},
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
  "RequestVariant": {"type":"string","enum":["initial","truncation_retry"]},
  "BudgetEntry": {
    "type": "object",
    "additionalProperties": false,
    "required": ["request_id","decision_id","request_variant","retry_of_request_id","state","reserved_usd","actual_usd"],
    "properties": {
      "request_id": {"$ref":"#/$defs/BudgetRequestId"},
      "decision_id": {"$ref":"#/$defs/DecisionId"},
      "request_variant": {"$ref":"#/$defs/RequestVariant"},
      "retry_of_request_id": {"anyOf":[{"$ref":"#/$defs/BudgetRequestId"},{"type":"null"}]},
      "state": {"type":"string","enum":["reserved","usage_unknown","settled"]},
      "reserved_usd": {"type":"number","minimum":0},
      "actual_usd": {"anyOf":[{"type":"number","minimum":0},{"type":"null"}]}
    }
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
| calls 已核准數 ≥ 上限、美元已結 ≥ 上限、或已結 token ≥ 上限 | exhausted_limits 可同列多項；該維度上限為 0 立即算耗盡。hard_stopped 為該陣列非空。最後一筆已核准者可完成／結算；凍結世界，advance 回原 tick、版號、state_hash 與空 events，保留到期待辦，禁止新租約與新許可 |
| 已結未達限，暫時占額釋放後容得下這筆 | 等待結算，許可回 429 RATE_LIMITED、reason=pending；不能再送，不當成已花光 |
| 已結未達限，釋放全部占額仍容不下這筆上界 | 429 RUN_BUDGET_EXHAUSTED、reason=insufficient_balance；顯示不足的維度，保留真實餘額，不把 exhausted_limits 填滿 |

硬停後仍可存檔、看事件與回放；玩家調整上限或結算出現可用額度且明確恢復時才繼續跑。暫停中的保留額不得因重新整理而消失。`docs/plan/02-spec-revision.md:195–200`、`docs/plan/04-roadmap-milestones.md:57–58,102`。歷史玩家上限保留；同一局 load 僅回溯模擬時間線。可攜 import 建新局與獨立帳，不移轉舊局可送件的權利或在途債務，舊局持續可對帳。`apps/server/src/database.ts:1304–1356,1360–1375`。

**驗證。** `16-budget-report.json` 放自訂上限、臨界 80%、雙項耗盡及未知用量；`negative/16-false-stop.json` 暫時保留全額卻報已花光。`validate.py` 用整數 nanos 重算三項餘額、閾值與停止原因，另驗 GET／PUT 的不同回應及負數。`apps/server/test/server.test.ts:2611–2740,2888–3010` 加零上限、三維度單獨與同時硬停、無額時直接呼叫 advance/decisions，並驗已核准的最後一筆可結算。`tests/acceptance/src/acceptance-9.spec.ts` 驗上限 5 次時第 4 次警告、第 5 次可送、第 6 次供應商 POST 為零，硬停點名、tick 不變、存檔與回放可用。對應 #8、#9。

### 7.3　預扣許可與唯一的送件權

`apps/server/src/server.ts:194–235,291–351,406–464,1911–2011` 定義 URL 上的 requestId 與下列封包，欄位採現行名稱。request 中的兩個 token 數必填但只供核對／冪等比對，採用的上界以回應 `authorization` 為準。沿用現行對 `request_variant:null` 的相容讀法（正規化為 initial）；新寫者只送字串或省略。初次／語義修復用 initial，需截斷加倍才用 truncation_retry。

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
        "if": {"required":["request_variant"],"properties":{"request_variant":{"const":"truncation_retry"}}},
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

**冪等與順序。** 伺服器先驗局與 epoch，正規化選填欄（父 ID 缺值 → null），對 canonical JSON 取 SHA-256，以 SQLite 主鍵 `(run_id, request_id)` 查重。同 ID 異本文 409；相同本文只讀現有帳與當前餘額，不重發送權。首次驗租約與 actor、模型與價表，在局鎖內以同一 DB 交易檢查次數、美元、token 及租約嘗試數，扣 **1 次＋最高費用＋token 上界**，固定四種費率，記 `dispatch_claimed_at`。成功回 reserved/true 一次。重送若仍 reserved，回 dispatch_claimed/false；已結／未知回相應狀態/false。只有初次回 true 才能對供應商 POST。`apps/server/src/database.ts:496–527,855–985`。

**定價與重試。** 本版授權 `claude-haiku-5-5`、`anthropic-2026-12-05`；伺服器用 canonical context 的 UTF-8 bytes + 4096 作輸入上界，普通輸出 400，thread_beat 1500。截斷重試加固定修復文字的 UTF-8 bytes 並將輸出上限加倍。預留 nanos = 輸入上界 × max(input, cacheRead, cacheWrite 單價) + 輸出上限 × output 單價；token 預留為兩上界之和。若瀏覽器實際要送的模型、模板、輸入或輸出超出授權，不得用該許可發送。每次真的 POST（包括修格式、截斷重送）用新 request ID。相同 actor/reason/source_event_id 的語義嘗試跨替換租約合計；每一 initial 父請求在同局同 decision 至多一個截斷子請求，不能接在另一個 retry 後。超出語義次數或不合法的父子關係回 `409 ATTEMPTS_EXHAUSTED`。

**撤銷邊界。** 唯有可由伺服器證實尚未授出送件權才可撤回預扣，例如核發交易未提交時整筆 rollback。此協定把預扣與授權合為同一筆交易，已落盤的 claimed 許可沒有可證實未送出的狀態，沒有公開 cancel 路由。網路錯誤、分頁關閉、回應遺失、client 聲稱 aborted 均不能釋額或重領。曖昧結果列為待結算；若日後需撤回已預留但未授權者，須另訂兩階段狀態及可驗證證據。

**驗證。** `17-permit.json` 放首發、原 ID 重送與不同 ID 的截斷子請求；`negative/17-permit.json` 分別測不合法父 ID、篡改金額上界、重播仍授權。`validate.py` 比對預留公式、remaining=available、variant 與父 ID、同 ID 正規化後參數是否相同。`apps/server/test/server.test.ts:2264,2490,2611,2741,2888` 擴測兩分頁爭最後一筆、遺失 200 後接手及重啟、異內容、已無權的舊 epoch、假未送證明，斷言只有一次送件權且不超發；`tests/acceptance/src/acceptance-2.spec.ts` 掃遊戲後端 request/response、DB/WAL、匯出及瀏覽器儲存均無測試金鑰，正控制必命中。支援 #2、#4、#9。

### 7.4　依許可結算，未知用量保留全額

`apps/server/src/server.ts:253–288,354–364,466–487,2014–2068` 的 `usage_unknown` 本文只能有版本與狀態；後端正規化用的內部零值不能作為已知用量。`settled` 要四種實際 token 數，合法的零值要明寫。

```json
{
  "BudgetSettlementRequest": {
    "oneOf": [
      {
        "type": "object",
        "additionalProperties": false,
        "required": ["schema_version","status"],
        "properties": {"schema_version":{"$ref":"#/$defs/SchemaVersion"},"status":{"const":"usage_unknown"}}
      },
      {
        "type": "object",
        "additionalProperties": false,
        "required": ["schema_version","status","input_tokens","output_tokens","cache_read_input_tokens","cache_write_input_tokens"],
        "properties": {
          "schema_version": {"$ref":"#/$defs/SchemaVersion"},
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

**對帳算例（推論，金額是本例的測試值）。** 若上限為 US$0.50、已結 US$0.30、本次合法上界為 US$0.10，授權後三欄依序為已結 0.30、預留 0.10、可用 0.10。缺 usage 仍是這三數並顯示待結算。實際結算 US$0.04 後變成 0.34、0、0.16，釋放 US$0.06，次數不變。把同一 settlement 送兩次，第二次回原結果。實作測例須用固定四種費率與 token 數導出金額。

只有擁有該局的玩家能結算已存在的 claim，**不要求當前 epoch**；舊分頁發出的最後一通在新分頁接手後仍可對帳。無持有既有許可就無法藉此增加送件。SQLite 交易依原許可固定費率加總四項 token 的實價，`released_usd=max(預留−實價,0)`，`overrun_usd=max(實價−預留,0)`；token 同步由預留轉為實數，次數只算一次。實價高於上界仍全額入帳、可用額最低零並檢討該上界。缺 usage 則 `reserved → usage_unknown`，顯示「待結算」，保留整筆最高金額及 token，占用的次數也保留。重整與原地讀舊檔均沿用帳目。收到可核對的實數後可 `usage_unknown → settled`，也可直接 `reserved → settled`。同狀態、同本文重送回首次結算保存的 200 本文（其中餘額是當時快照，要看最新值請 GET）；已 settled 改數字或退回未知都回 409。`apps/server/src/database.ts:987–1038`。

**舊帳與測試。** `apps/server/src/database.ts:605–635,664–716` 有舊列補值與已遷移旗標；保留已釘單價，舊列需從可識別的歷史價表取價，不能查證則保留未結並告知缺哪一版，不以今日模型價重估。`18-settlement.json` 放 unknown → 重整 → 實數 → 同本文重送，另含超預留數；`negative/18-settlement.json` 含 unknown 偷帶零 token、已結改值及缺快取欄。`validate.py` 對兩分支、四費率、釋額／超額、餘額與不變次數逐步驗算。`apps/server/test/server.test.ts:2264–2489,2741–2887` 驗晚到回報成功、他人 404、同 key 僅結一次、無 usage 的 hold 重啟仍在；`apps/web/src/api.test.ts` 與 `tests/acceptance/src/acceptance-9.spec.ts` 驗畫面「待結算」、後續釋出差額、原局 load 不退款。支援 #4、#5、#8、#9。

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

`schema_version, calls, input_tokens, output_tokens` 必填；`cache_read_input_tokens, cache_write_input_tokens` 選填，四類 token 與 calls 都是非負整數。成功回 204 空本文，沒有 request ID。`apps/server/src/server.ts:2071–2077`、`apps/web/src/api.ts:217–243`。`apps/server/src/database.ts:277–290,795–829` 對各累計欄保留歷來最大值，帳本扣除已由逐筆紀錄涵蓋的承諾後補舊基線；省略的快取欄不能抹去較大的歷史數。重傳相同累計量不會多扣，較舊數字不能降帳。無法從總數拆出逐筆用量，不能用 /usage 結清指定 request、解除 hold 或授權下一通。舊 DB 基線遷移只做一次，既有客戶端仍可回報。

**驗證。** `19-usage.json` 先傳較大再傳較小的累計值，並插入一筆已由 ledger 計入的請求；`negative/19-usage.json` 測負值或多塞 request_id。`validate.py` 比合併後各值、無重複加總、204 無 body；`apps/server/test/server.test.ts:2914–3010,3010–3170` 及 `apps/web/src/api.test.ts` 驗重啟遷移只計一次、不同步驟交錯與 timeout 後保留原 hold。支援 #5、#9。

## 8　實作順序與工作樹分工

| 修訂 | contracts 合併後的寫入者與交界 |
|---|---|
| §2–3 場景／角色／規則版、起點與回放 | engine 共用初始化與重演；server 保存實際版本及交易資料；web 依版配圖與播放；M9 範例由匯入器作者接手 |
| §4 交易版號 | engine 與 QA 保留及加強測試；契約產物無此項變更 |
| §5.1 舊計畫、§5.2 路徑、§5.3 物品 | engine 提供三種版本化證據；server 分別實作 load/import 並驗忠實度；web 顯示拒載時的具體原因 |
| §6 決策與事件 | engine 產生事件、標記來源；server 公開結案紀錄與 204 語義；web 依播放中的事件顯示 |
| §7 預算與舊用量 | server 單獨寫 SQLite 帳本及路由；web 依許可與結算結果運作，provider 套件核對實際送件；engine 不接觸帳目 |

1. **contracts PR 先行。** 同一人更新 `docs/contracts/cog-contracts.v1.schema.json`、`docs/contracts/validate.py` 與 `docs/contracts/examples/`。完成 §2–7 每個 schema 片段、封套與正反例。明確區分「形狀拒絕」「需局資料才拒絕」「結構合法但還原不可證」；反例只改一項並斷言錯誤欄位與原因。1.1 寫者的 `versions`、`initial_starts`、`resume_evidence`、`decision_records`、`replay_trace` 用條件約束，未標記的舊存檔依原 required 驗證。`validate.py:74–85,102–125,207–229,259–290` 依清單載入新例，將 canary 搜尋改為包含反例子目錄；保留原 01–07 及其 digest。以 `npm run generate --workspace @cog/contracts` 重產 `packages/contracts/src/generated/cog-contracts.v1.schema.json` 與 `contract-types.ts`，勿手改產物。`packages/contracts/scripts/generate-types.mjs:7–37`、`packages/contracts/src/validators.ts:14–48`、`packages/contracts/src/index.ts:1–13`（現有型別位置見 `packages/contracts/src/generated/contract-types.ts:446,5429–5461,7848`）。以 Python、嚴格 Ajv、共用範例與套件型別檢查確認一致才交給下游。
2. **engine PR。** 單一寫入者處理 `packages/engine`：按規則版本選初始化器／轉移、實際起點、§5.1–5.3 決定性證據、娛樂完成 payload 與來源。保留 `beginBatch` 及原雜湊；對舊版證據不足回傳有事件定位的診斷。用行動中、偷吃與改道 fixture 做成對回歸。
3. **server PR。** 單一寫入者負責 `apps/server` 的建局、版本封存、同局讀取、可攜匯入、決策紀錄、權威預算狀態、硬停與錯誤回應。使用已產生的 DTO 與 validators 替換私有重複定義，測路由與 SQLite 交易，涵蓋失敗時無半套局／帳。補足 replay 的原初資料及原交易邊界，與 QA 的獨立基準對照。
4. **web PR。** 待 M6-W 作者釋出 `apps/web` 工作樹，再接生成型別、場景版本解析、204、按許可送件、額度與還原診斷。房間選擇器留 M9。沿用 `apps/web/src/api.ts`、`world-compatibility.ts`、`replay.ts` 的正常遊玩路徑，驗收以 mock 或已錄回應計數。若 provider 的實際送件邊界須調整，由 `packages/provider-anthropic` 的寫入者獨立對齊許可的輸出／輸入上界。
5. **M7 同版驗收。** QA 獨占 `tests/acceptance`；固定候選 SHA、原局規則、場景／世界／角色版本、seed、原始交易與獨立摘要。乾淨分頁逐項驗舊檔的待決起因、原局／匯入局續玩的每筆事件、每個 state_version（含無事件版），以及 #2 金鑰邊界、#9 跨分頁帳本。輸出首個差異的版／seq／欄位。M9 再將匯入包分房對應到建局欄並驗 zip 與 UI。

## 未查證

- 本輪核對指定 clone 的文件、schema、產生器及實作，未執行 Python 驗證器、測試、伺服器或 M7 整合驗收。沒有取得屋主 PC 上尚在開發的 M6-W 結果。
- 尚無以真實舊局產生、包含原交易邊界、完整初態、每版獨立摘要的驗收證據。例 07 僅可作格式與文件一致性例。`apt3.1` 美術與舊規則實作可供哪個候選版載入，須由實作者以版本清冊證實。
- canonical context bytes 加固定 overhead 是否涵蓋 M6-W／provider 各種**實際**發送模板、思考與修復文字，尚未端到端量測。M7 用捕捉的假端點請求與權威授權核對，不能以瀏覽器自己填的上界充當證明。

## 需要主持人裁決

| 尚待拍板的實作選擇 | 建議 |
|---|---|
| 部分指定如何補位，未知模板如何認定臥室？ | 建議先保留指定房，再依舊預設與可用格補位；另一選項是給 starts 時須全員填齊。已知模板採固定房型，自訂地點可明記 room_kind |
| 每版比對證據如何隨檔？ | 建議存 §3.1 的原交易輸入及獨立記錄的摘要，支援乾淨分頁重演；另一方案是版本化檢查點加完整轉移，仍須能以獨立基準定位首個歧異 |
| 原始材料不足時，允許標記有誤差的續玩分支，或僅提供原檔文字播放及可驗證範圍？ | 採後者，回傳可定位的 restore_issues。這能保留原局及 M7「等價續玩」的可測含義 |
| 遲到結算沿用 owner-only，或要求新分頁代理轉交當前 epoch？是否增設兩階段可撤銷許可？ | 沿用已實作的 owner-only 結算與一次性送件權。核發仍需當前 epoch，既有 claim 不接受無證據退款 |
| 美元 80% 警告如何計入在途額？ | 以已結加預留提前警告並分列兩數；美元／token 的永久耗盡以已結為準，在途占滿顯示等待。已定案的 80% 警告、100% 硬停與未知用量保留全額照行 |

## 現行 server 與本案的差異清單

| 位置 | 需要刻意對齊的行為 |
|---|---|
| `apps/server/src/server.ts:173–187,489–537,1397–1411` | 拒絕 starts，內建開局只比 ID、通用開局全部進首房。須改為版本化開局、後端分房複驗與封存實際起點 |
| `server.ts:708–742,1139–1155,1849–1870` | 只驗原鏈與末態；新寫檔固定 M6 規則，兩種舊規則共用還原器。補分版、原始證據與逐版獨立重播；匯入應連同新增紀錄一起重映局別 |
| `server.ts:814–909,975–1066,1175–1223` | 旗標缺值會漏計畫完成；用末態占位及改道事件存在性重造路徑記憶；使用 holder 代入兩種物主。補三個讀檔分支與不可還原診斷；同局保留已知 null 歸 M6 |
| `server.ts:1535–1645,1723–1738,1744–1788` | 已做 201／204、DB 已存 model/fallback 結果；公開契約須補空本文與時間線紀錄，輸出檔須攜帶紀錄。新租約入口缺預算硬停 |
| `server.ts:1444–1533,1873–1908,1982–2005` | advance 沒查帳，預算只回數字，錯誤只用通用 violation。補具名停因、同時耗盡維度、硬停凍鐘及 429 附帶資訊 |
| `server.ts:194–288,319–363,410–487,1911–2077` | 現行傳輸形狀未進 bundle；正式化 PUT /budget/limits、首次授權與重送不可再派、真實結算與舊 /usage。owner-only 結算與 02:142 的雙寫入 epoch 草案相異，本案保留實作；沒有已授權後的撤銷接口 |
| `server.ts:354–363,1247–1256` | 無固定費率的舊列以目前價格查表。要能證明該價表與歷史相符或顯示未知；不得悄悄用新的單價結清 |
| `server.ts:719–741,1228–1237`，`packages/engine/src/advance.ts:578–599` | 現行完成事件已寫裁決所需資料，但 payload 缺專屬驗證。採現行 marker、欄名與適用條件，保留無 marker 的歷史分支 |
