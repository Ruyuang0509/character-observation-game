# 觀察屋｜裁決 10「續玩起點」的契約形狀

修訂：第 2 版（2026-12-06，DSH 主持人）。補 [06](./06-cog-v1-revision.md) 裁決 10 沒有給出的 schema。第 1 版經力（geburah）覆核，4 項阻擋（前綴鏈頭隨匯入改變、封套不足以冷重建前綴末態、續玩段規則版未記、規則版 pattern 錯）與 6 項非阻擋已在本版處理。

**對 06 的修改只有兩處**：`ImportBody`（06:394）由二選一改三選一；06:11「新存檔在 `versions.contract_revision` 寫 "1.1"」對本文這類局的適用方式見下方〈決定〉第 1 點。其餘 06 條文不變；與 06 末節「主持人裁決（2026-12-06）」衝突時以裁決為準。

## 問題

裁決 10 採 A：沒有原始交易帶、本來可以單獨匯入的舊存檔，用新寫者續玩時寫一個 1.1 的「續玩起點」標記。起點以前的舊歷史當作不透明前綴，照舊版驗鏈，標明未驗證的版號，不補寫結案紀錄；起點以後的交易一律帶完整結案紀錄，可攜封套同時帶前綴和續玩段（06:1418、06:1433）。

06 沒有給這個標記的 schema。若把它放進快照的 `versions.contract_revision = "1.1"`，會觸發 06 §3.1 的 then 分支（06:158–178）：全部事件都要是 `WriterEvent11`，`initial_starts`、`replay_trace` 也變成必填，和「不透明前綴」及 06:139「禁止為升格修改舊事件」互相矛盾。

## 決定

1. **快照維持未標記，標記放外層封套。** 依 06:375「保留舊事件 payload 和原版本，側錄放外層」與 06:377「含這些新列的未標記局即使裸檔足以推進，portable 仍須回封套」。06:11 同句後段「只有具備全部新寫檔證據才可聲稱是 1.1」：這類局的歷史不具備全部證據，所以快照本身不聲稱 1.1，1.1 只出現在 `resume_start.contract_revision`。
2. **前綴末態隨檔。** 封套帶 `prefix_snapshot`：續玩起點那一刻的未標記快照，但 `events` 為空陣列（前綴事件不重複存，從外層 `snapshot.events` 取，避免檔案大小翻倍撞上裁決 9 的 1 MiB 上限）。冷匯入時伺服器把它和外層前綴事件組回一份裸快照，走現行裸匯入的驗證與還原，得到續玩段的起始狀態。
3. **只有「單獨就能裸匯入」的前綴可以寫續玩起點。** 組回的裸快照必須能用現行可攜還原規則還原且沒有任何 `restore_issues`。做不到（例如只靠同一 DB 的私有狀態才能 load）就不寫續玩起點；該局的 portable 匯出照 06:379 回 `422 SCHEMA_INVALID`、`REPLAY_EVIDENCE_MISSING`。原地 load 後續玩同樣適用這條。
4. **規則版不切換。** 續玩段沿用前綴的規則版（06:31「續存複製該局版本」、06:51「缺規則實作時禁止冒用現行規則續玩」）。「新寫者」指 1.1 的側錄寫法，不是新規則。所以 `snapshot.versions.ruleset_version`、`prefix_snapshot.versions.ruleset_version`、`resume_start.prefix_ruleset_version` 三者必須相等，續玩段就照這個規則版重演。
5. **鏈頭隨匯入重綁。** 現行可攜匯入會把所有事件的 `run_id` 改成新局並重算鏈（`apps/server/src/server.ts` 匯入路徑）。`prefix_event_chain_head` 定義為「用封套輸出局別（`snapshot.run_id`）序列化、截至 `prefix_through_seq` 的鏈頭」，每次匯入／匯出都重綁，比照 06:283「末段重綁 … event_chain_head」。`resume_start` 的其他欄位原樣保留。

```json
{
  "RulesetVersionKey": {"type":"string","pattern":"^rs_[a-z0-9_.]{1,40}$"},
  "ResumeStart": {
    "type": "object",
    "additionalProperties": false,
    "required": ["contract_revision","prefix_through_seq","prefix_state_version","prefix_sim_tick","prefix_state_hash","prefix_event_chain_head","prefix_ruleset_version","unverified_state_versions"],
    "properties": {
      "contract_revision": {"const":"1.1"},
      "prefix_through_seq": {"type":"integer","minimum":0},
      "prefix_state_version": {"$ref":"#/$defs/StateVersion"},
      "prefix_sim_tick": {"$ref":"#/$defs/Tick"},
      "prefix_state_hash": {"$ref":"#/$defs/Sha256"},
      "prefix_event_chain_head": {"$ref":"#/$defs/Sha256"},
      "prefix_ruleset_version": {"$ref":"#/$defs/RulesetVersionKey"},
      "unverified_state_versions": {
        "type": "object",
        "additionalProperties": false,
        "required": ["from","to"],
        "properties": {"from":{"$ref":"#/$defs/StateVersion"},"to":{"$ref":"#/$defs/StateVersion"}}
      }
    }
  },
  "UnmarkedSnapshot": {
    "allOf": [
      {"$ref":"#/$defs/SaveSnapshot"},
      {"type":"object","properties":{"versions":{"type":"object","properties":{"contract_revision":false}}}}
    ]
  },
  "ResumedLegacyEnvelope": {
    "type": "object",
    "additionalProperties": false,
    "required": ["snapshot","prefix_snapshot","resume_start","replay_segments"],
    "properties": {
      "snapshot": {"$ref":"#/$defs/UnmarkedSnapshot"},
      "prefix_snapshot": {"allOf":[{"$ref":"#/$defs/UnmarkedSnapshot"},{"type":"object","properties":{"events":{"maxItems":0}}}]},
      "resume_start": {"$ref":"#/$defs/ResumeStart"},
      "replay_segments": {
        "type": "array",
        "minItems": 1,
        "items": {"$ref":"#/$defs/ReplayTrace","type":"object","required":["decision_records"],"properties":{"decision_records":true}}
      }
    }
  }
}
```

`ImportBody` 改為：`{"oneOf":[{"$ref":"#/$defs/SaveSnapshot"},{"$ref":"#/$defs/RestoreWithEvidence"},{"$ref":"#/$defs/ResumedLegacyEnvelope"}]}`。三個分支都是封閉物件，必填鍵互斥（裸快照的 `schema_version` 不在兩個封套裡；`RestoreWithEvidence` 必填 `initial_starts`／`replay_trace`，本封套不允許；本封套必填 `resume_start`，`RestoreWithEvidence` 不允許），不會同時符合兩支。`RulesetVersionKey` 與現行 bundle 的 `ruleset_version` pattern（`^rs_[a-z0-9_.]{1,40}$`）相同；contracts 寫入者可改讓既有欄位也引用它，但不得改變 pattern。這些定義依賴 06 的 `ReplayTrace`、`RestoreWithEvidence`，要等 06 片段合入後才能加。

## 語義規則（validate.py 與 server 都要驗）

- **組回前綴裸快照：** 取 `prefix_snapshot`，把 `events` 換成外層 `snapshot.events` 中 `seq ≤ prefix_through_seq` 的事件，得到一份裸快照。它必須通過現行裸匯入的全部檢查（schema、事件 `run_id` 等於快照 `run_id`、鏈、末態摘要），且其 `state.state_hash == prefix_state_hash`、`state_version == prefix_state_version`、`sim_tick == prefix_sim_tick`、`last_event_seq == prefix_through_seq`、鏈頭 `== prefix_event_chain_head`。`prefix_snapshot.run_id` 必須等於 `snapshot.run_id`（同屬輸出局別）。
- **前綴可單獨還原：** 用可攜還原規則還原這份裸快照，不得產生 `restore_issues`；否則 422，原因照還原規則回報。
- **續玩後事件：** `seq > prefix_through_seq` 的每個事件都要通過 `WriterEvent11`。
- **銜接：** `replay_segments[0].initial_state_hash` 等於上一步「還原後重算」的摘要（不是直接抄 `prefix_state_hash`）。各段依 06 §3.1（06:273、283）銜接、重映局別與鏈；末段重演出的末態摘要與鏈頭必須等於 `snapshot.state_hash`、`snapshot.event_chain_head`。
- **規則版：** `snapshot.versions.ruleset_version == prefix_snapshot.versions.ruleset_version == prefix_ruleset_version`。伺服器沒有該規則版的實作就回 `400 VERSION_UNSUPPORTED`。
- **未驗證版號：** `to == prefix_state_version`；`from` 為前綴第一個事件的 `state_version`，前綴沒有事件時 `from == to`。這段只驗鏈與末態，不逐版重演；M7 #6 對這類局報「前綴逐版未驗證」，不能登記為逐版通過。
- **結案紀錄：** 每段按 `decision_id` 配對每個已提交的 model／fallback 步驟（照用 06:377）；缺列、多列、重複或錯段即 422，無 run／save 落盤。
- **匯出：** 存在續玩起點的局，portable GET 一律回 `ResumedLegacyEnvelope`。原地 load 從 DB 讀同一份 `resume_start`、`prefix_snapshot` 與各段。
- **再續玩：** 已有續玩起點的局再存、再匯入、再續玩，只在 `replay_segments` 後面加段；不產生第二個起點。

## 驗收

- **主案例（06:1433）：** 未標記舊存點先經兩次舊式匯入，再用新寫者續玩並觸發一次 timeout 備援。portable GET 得到 `ResumedLegacyEnvelope`，原樣 POST 到空 DB B：201；B 的結案列與 A 逐欄相同（含 `abandon_reason`、`attempts_used`、`dispatch_kind`、有序 `dispatch_ids`，只正規化局別）；B 再匯出、再匯入空 DB C 也相同。**限制（推論）：** 舊式匯入會把整條事件改成同一個局別，檔案本身看不出前綴曾經過幾次匯入；本案例證明的是「不論前綴怎麼來，都當不透明前綴處理」，不證明能分辨段數。
- **反例：** 每份只改一處，且凡是會連帶讓鏈失效的修改，都要在測試副本裡重算鏈頭，讓目標檢查成為第一個失敗點（比照 06:281）；斷言具體的錯誤欄位或 `restore_issues` 代碼，不只看 422。六份：快照加 `contract_revision`（schema 拒絕）；`prefix_event_chain_head` 錯；`replay_segments[0].initial_state_hash` 錯；續玩後某事件不符 `WriterEvent11`（重算鏈）；刪某段一筆結案列；`unverified_state_versions.to` 錯。每份 run／save 筆數不增。
- **僅私有狀態可 load 的局：** 不寫續玩起點；portable GET 回 422 `REPLAY_EVIDENCE_MISSING`（06:379）。
- **例 07：** 仍以 `ImportBody` 第一支通過 schema。它的 `state_hash` 是佔位值（06:1387、1396），不當成功匯入案例。

## 分工

- contracts：加入 `RulesetVersionKey`、`ResumeStart`、`UnmarkedSnapshot`、`ResumedLegacyEnvelope` 與 `ImportBody` 第三支，`examples/20-resumed-legacy.json` 與 `negative/20-*.json`，validate.py 的語義規則，manifest 列。
- engine／server：寫續玩起點的時機（未標記舊局第一次以新寫者推進時，含原地 load 後，且符合〈決定〉第 3 點）、DB 保存、portable 匯出與匯入、上列 HTTP 測試。
