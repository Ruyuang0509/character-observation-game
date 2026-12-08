# M9 早期草案：OC Studio → 觀察屋 角色／世界匯入格式

狀態：**早期草案（m9-draft.3）**，2026-12-06。路線圖把 M9 排在 M8 簽收之後；這份是提前做的版本，只有文件與範例，沒有匯入器程式。§7 的三題已有顧問共識（[consensus.md](consensus.md)），本版已把結論寫進 §3、§4、§5。

**結論。** OC Studio 的帳號匯出檔（`app: "oc-studio"`，版本 2）可以直接當來源。三位角色加一個世界，能轉成一份通過 `cog.v1` 契約、也能被 apt4.0 場景美術載入的 `{world_config, profiles, seed}`。可直接或轉換帶過去的有：名字、簡介、個性、背景、願望、秘密、喜惡、世界簡介與設定條目、角色之間的關係。OC Studio 沒有的：**口吻、底線、開場情境、關係數值**，這幾項要作者補，或先用預設值。觀察屋這邊也有缺口，最大的是建局時不能指定誰住哪間房，而且角色顏色、預設台詞都綁死內建三人的 ID（見 §5）。

| 檔案 | 內容 |
|---|---|
| [README.md](README.md) | 這份：來源、對照表、匯入格式、缺口 |
| [examples/oc-import.example.json](examples/oc-import.example.json) | 正例：OC Studio 範例備份裡的朔夜、灰鷺、澄明 + 霧海群島，轉成匯入包 |
| [examples/negative-*.json](examples/) | 三個反例：缺必填欄、名字太長、關係指向不存在的角色 |
| [check-examples.mjs](check-examples.mjs) | 範例檢查（不是匯入器）：契約、交叉引用、apt4.0 場景美術 |

檢查方式（repo 根目錄）：

```
node --experimental-transform-types --experimental-loader ./apps/server/scripts/typescript-loader.mjs docs/m9/check-examples.mjs
```

2026-12-06 併入最新 `claude/project-thread-o34b9u`（含 M5、M6 修正）後的結果：6 項全部 PASS。前端場景美術用了 TypeScript 參數屬性，所以要用 `--experimental-transform-types`，只剝型別的模式載入不了。

---

## 1. 來源與目標（已查證）

**來源：OC Studio `integrate` 分支 `82310a7`。**

- 匯出：`GET /api/export`（`server/src/OcStudio.Api/Transfer/TransferService.cs` `ExportAsync`）回傳一個 zip，內含 `library.json`，外層是 `{ app: "oc-studio", version: 2, exportedAt, library }`，圖片原檔放在 `images/`。舊版原型的單檔 JSON 備份是 `version: 1`，圖片用 data URL 內嵌。
- `library` 的形狀：`web/src/model/types.js` 的 `Library` typedef，以及 `server/src/OcStudio.Api/Docs/Dtos.cs` 的 `CharacterDto / WorldDto / RelationDto`。`library` 另外附帶 `profile`（顯示名稱、自介、站外聯絡方式）、`signups`、`social`、`posts`、`daily`、`crossRelations`、`makers`、`favorites`、`feedback`，每個角色和世界也帶 `listing`，這些觀察屋都不讀。
- 去識別樣本：`server/tests/OcStudio.Tests/Fixtures/sample-backup.json`（由 `scripts/export-sample.mjs` 從 `web/src/model/sample-library.js` 產生，全部是虛構資料）。正例就是用這份。
- 新角色的預設欄位（`web/src/model/templates.js`）：身分、年齡、外觀、性格、喜歡與討厭、能力、背景故事（公開），秘密（不公開）。欄位是 `{key, label, value, tier, format, sectionId}` 的自由清單，作者可以改名、刪掉或自己加，**欄名不是固定 schema**。

**目標：觀察屋 `cog.v1`。** 來源是 `docs/contracts/cog-contracts.v1.schema.json` 的 `CharacterProfile`、`WorldConfig`、`Relationship`，建局入口是 `POST /v1/runs` 的 `{world_config, profiles (1–8), seed?}`（`apps/server/src/server.ts`）。場景、物件、物品、時間、事件牌組取 apt4.0 範本（`packages/engine/src/sample.ts` 的 `BUILT_IN_WORLD_CONFIG`）。

## 2. 處置代號

| 代號 | 意思 |
|---|---|
| **直映** | 原值照搬，最多截長度 |
| **轉換** | 依規則改寫、拆句、合併或改人稱 |
| **預設** | 來源沒有，用範本或固定值，在 `issues` 標出 |
| **待補** | 來源沒有，也沒有合理預設；留空並在 `issues` 請作者補 |
| **作者決定** | 能帶，但帶了可能違反作者本意，預設不帶或先帶再請作者確認 |
| **略過** | 不帶 |

## 3. 欄位對照

### 3.1 角色：`characters[]` → `CharacterProfile`

欄位依 **欄名（label）** 對應，不靠 key，因為 key 是隨機 ID。下表的欄名是預設範本的名字；§3.4 列別名。

| 觀察屋欄位（上限） | OC Studio 來源 | 處置與規則 |
|---|---|---|
| `character_id`（`chr_[a-z0-9_]{1,40}`） | `id`（`c_` + 22 位大小寫英數） | **轉換**：`chr_oc_` + `sha256("oc-studio:" + id)` 前 12 碼。不能直接轉小寫，大小寫不同的兩個 ID 會撞在一起。同一個來源 ID 每次都得到同一個結果，所以改名後重匯還認得。 |
| `profile_version`（≥1） | `updatedAt` | **轉換**：第一次匯入是 1；之後只要來源的 `updatedAt` 比上次匯入的新，就 +1。上次的 `updatedAt` 記在匯入包的 `source.source_updated_at`。 |
| `name`（1–20 字） | `name`（≤200） | **直映**，超過 20 字截斷並標 `issues`。 |
| `summary`（≤400） | `tagline` + 身分 + 年齡 + 外觀 | **轉換**：依序串成短段落，超出 400 字從外觀開始截。 |
| `traits`（≤8 項，每項 ≤20） | 性格；`tags` 備選 | **轉換**：性格欄用 `，、。；` 切句，每句一項。超過 20 字的句子改進 `backstory_facts` 並標 `issues`。`tags` 多半是作者的分類（例：「袖口記事」），預設不進 traits。 |
| `speech_style`（≤200） | 無；`interaction.lines` 可參考 | **待補**，可留白。OC Studio 沒有口吻欄。作者可以自己寫，或先勾選幾句台詞（`interaction.lines` 或自己貼）再按「請 GPT 擬稿」：只送出勾選的台詞，草稿旁標「推論」，作者按「採用」才寫進角色卡（改過也一樣）。不自動擬稿。[共識第 1 題](consensus.md) |
| `backstory_facts`（≤12 項，每項 ≤200） | 背景故事、能力、其他沒對到的公開／劇透欄、關係的 `note / noteA / noteB` | **轉換**：背景故事按句號切；能力寫成「能力：…」；關係寫成「關於{對方}：{label}，{note}」（有 `noteA/noteB` 時用該方向的那句）。`fact_id` = `fact_oc_<character_id 的 12 碼雜湊>_<n>`，秘密用 `sec_oc_<同一雜湊>_<n>`（不能拿來源 ID 轉小寫，理由同 `character_id`）。超過 12 項，依上列順序保留前 12 項並標 `issues`。 |
| `long_term_goals`（≤4，`priority` 1–3） | 「真正的願望／願望／目標」等自訂欄 | **轉換**：每個欄一個目標，priority 依欄位順序 1、2、3。預設範本沒有這欄，所以多數角色會是**待補**。 |
| `hard_limits`（≤6，每項 ≤120） | 無 | **待補**，只由作者寫，只帶作者明寫的內容，可為空陣列。不請模型擬稿，因為模型可能把一句玩笑寫成永久禁忌。[共識第 1 題](consensus.md) |
| `secrets`（≤4，每項 ≤200） | 秘密 | **轉換 + 作者決定**：改成對角色本人說的第二人稱（內建卡的寫法：「你喜歡文文。」）。每條**預設不勾**，作者逐條勾「角色本人知道這件事，我也同意讓本局模型讀取」才帶入，見 §5.1 的第 2 點。 |
| `likes / dislikes`（各 ≤8，每項 ≤30） | 喜歡與討厭 | **轉換**：以「喜歡…討厭…」切成兩半，再用 `和、與、，` 拆項。拆不出來就整段放 `backstory_facts` 並標 `issues`。 |
| `sprite_key`（`[a-z0-9_]{1,40}`） | 無（`pictures[].recipe` 有髮型、髮色、膚色、衣服） | **預設** `oc_placeholder_v1`。前端目前完全不讀 `sprite_key`，見 §5.2。 |
| `locked` | — | 固定 `true`。 |
| 年齡、外觀 | 同名欄 | 併入 `summary`。 |
| `birthday` | `{month, day, tier}` | **略過**（觀察屋沒有日曆）。 |
| `pictures / coverId / forms / referenceSheets / watermark` | 圖片 | **略過**。圖片搬運不在 M9 範圍。 |
| `sections` | 模組（欄位分組） | 不影響對照，欄位一律依欄名處理。 |
| `rating / warnings / aiUse` | 分級、警語、AI 標示 | **作者決定**：`rating = "sensitive"` 的角色或世界，匯入時要在 `issues` 警告，觀察屋目前沒有分級處理。 |
| `share / listing / shareToken / takenDown` | 分享與上架 | **略過**。 |

**分級（tier）規則。** OC Studio 的 `public / spoiler / private` 是「讀者看不看得到」，不是「角色本人知不知道」。所以：

- `public`、`spoiler` 的欄位照上表帶入（作者匯入自己的作品，劇透不是問題）。
- `private` 的欄位只有「秘密」會列為候選（仍要作者逐條勾選）；其他 `private` 欄（例：朔夜的「最怕的事」）預設**不帶**，標 `作者決定`，因為作者常把筆記放在不公開欄。
- 富文字（`format: "rich"` 或 `"markdown"`）一律先轉純文字。

### 3.2 世界：`worlds[]` → `WorldConfig`

| 觀察屋欄位（上限） | OC Studio 來源 | 處置與規則 |
|---|---|---|
| `world_id`（`wld_[a-z0-9_]{1,40}`） | `id` | **轉換**：`wld_oc_` + 雜湊 12 碼（同角色）。 |
| `content_version` | — | **預設**：沿用範本的 `apt4.0`。前端的場景美術要求 `content_version` 等於美術檔的版本，所以這裡**不能**放世界內容的版本，見 §5.2。世界內容的版本記在匯入包的 `source.source_updated_at`。 |
| `title`（≤60） | `name` | **直映**，超長截斷。 |
| `setting_summary`（≤2000） | `hook` + 非 private 的 `entries[].body` + 舞台說明 | **轉換**：hook 開頭，接條目內文，最後加一句「舞台」：這間公寓在你的世界裡的哪裡。舞台這句 OC Studio 沒有，先用預設句並標**待補**。 |
| `world_rules`（≤20 項，每項 ≤300） | `entries[]` | **轉換 + 作者決定**：設定條目和「規則」不是同一件事。草案做法是列出所有非 private 條目讓作者勾選哪幾條是規則，每條取前 300 字。範本的 `rule_fridge` 保留，`rule_no_supernatural`（「沒有超自然事件」）在非現代世界要拿掉。 |
| `opening_situation`（≤1000） | 無 | **待補**。先放範本開場改寫成新角色的版本，標 `issues`。 |
| `initial_relationships` | `relations[]` | 見 §3.3。 |
| `scene / items / time / event_deck` | — | **預設**：apt4.0 範本原樣。只改三間臥室和裡面床、桌的**顯示名稱**（例：「小晴的房間」→「朔夜的房間」），ID 不動，因為美術用 ID 對位。 |
| `entries[].tier = private` | 例：「作者筆記」 | **略過**，作者的草稿不是世界事實。 |
| `eras / events` | 時代、年表 | **轉換**：`characterIds` 含本局角色、且非 private 的事件，寫進該角色的 `backstory_facts`（「{when}，{title}：{body}」），佔上限的位置排在最後。其他略過。 |
| `categories / factionMap / cover` | 條目分類、勢力圖、封面 | **略過**。 |

### 3.3 關係：`relations[]` → `Relationship[]`

OC Studio 的關係是**無向**的一條（`a`、`b`、`label`、`note`，可選 `noteA` = a 怎麼看 b、`noteB` = b 怎麼看 a）。觀察屋是**有向**的兩條，各有 `affinity`（-100–100）、`trust`、`familiarity`（0–100）和最多 3 個標籤，沒有文字欄。

- 每條 OC 關係拆成 a→b、b→a 兩條。數值不能從文字推出來，先用下表的標籤預設，標 `預設`，請作者調。
- 文字（`note / noteA / noteB`）沒有地方放，改寫進雙方的 `backstory_facts`（§3.1）。
- 所有本局角色都是室友，所以每條都加 `roommate` 標籤（佔 3 個之一）。
- 兩人在 OC Studio 沒有關係的，補一對室友預設 `{affinity: 10, trust: 20, familiarity: 20, labels: ["roommate"]}`。
- 另一方不在這局的關係，**略過**並標 `issues`（例：範例裡的 r-03、r-04、r-05、r-07）。
- `private` 的關係照帶（它是兩人之間的事實），但它的 note 可能是秘密，標 `作者決定`。

| OC Studio 標籤 | 觀察屋標籤 | 預設 affinity / trust / familiarity |
|---|---|---|
| 家人 | `family` | 50 / 60 / 80 |
| 朋友、同伴 | `friend` | 40 / 50 / 60 |
| 戀人 | `partner` | 70 / 70 / 80 |
| 宿敵 | `rival` | -40 / 10 / 60 |
| 師徒、舊識、恩人等其他自訂標籤 | `acquaintance` | 20 / 40 / 50（範例依 note 手調：師徒 40 / 60 / 70，常吵架的舊識 0 / 30 / 50） |

觀察屋還有 `crush`、`close_friend`、`ex`、`stranger`，OC Studio 的預設標籤對不到，只能由作者手選。

### 3.4 欄名別名（草案）

欄名是作者自己打的，對照時先去空白、全形轉半形再比對。

| 對照目標 | 認得的欄名 |
|---|---|
| 身分 | 身分、身份、職業 |
| 年齡 | 年齡、歲數 |
| 外觀 | 外觀、外表、長相 |
| 性格 | 性格、個性 |
| 喜歡與討厭 | 喜歡與討厭、喜好、喜歡、討厭（後兩個各自只填一邊） |
| 能力 | 能力、技能、特長 |
| 背景故事 | 背景故事、背景、經歷、過去 |
| 秘密 | 秘密 |
| 長期目標 | 真正的願望、願望、目標、夢想 |
| 口吻 | 口吻、說話方式、口頭禪 |
| 底線 | 底線、絕對不做的事、禁忌 |

對不到的欄：公開／劇透的進 `backstory_facts`（「{label}：{value}」），不公開的略過，兩種都標 `issues`。

## 4. 匯入包格式 `cog.oc-import.v0`（草案）

匯入包是**給作者審閱的中間檔**，不是新的遊戲契約。`run_request` 那一段就是要送給 `POST /v1/runs` 的內容，其他欄位只給作者和 QA 看。

```jsonc
{
  "format": "cog.oc-import.v0",
  "mapping_version": "m9-draft.3",       // 這份對照表的版本
  "target_schema": "cog.v1",
  "source": {
    "app": "oc-studio",
    "backup_version": 2,                  // 匯出 zip 外層的 version
    "library_version": 1,                 // library.version
    "exported_at": "…",
    "world_id": "w-…",                    // 來源 ID
    "character_ids": ["c-…"],             // 2–3 人（apt4.0 只有三間臥室）
    "source_updated_at": { "<來源 ID>": "…" }   // 用來決定 profile_version 要不要 +1
  },
  "template": { "world_id": "wld_taipei_apartment", "content_version": "apt4.0", "scene_id": "scn_apartment" },
  "id_map": { "<來源 ID>": "<觀察屋 ID>" },
  "room_assignment": { "<character_id>": "loc_room_…" },   // 目前 cog.v1 無處可放，見 §5.2
  "provenance": [ { "target": "…", "source": "…", "mode": "direct|transform|default|author_fill", "rule": "…" } ],
  "issues": [ { "severity": "author_fill|author_decide|default|dropped|game_gap", "target|source": "…", "message": "…" } ],
  "run_request": { "world_config": { … }, "profiles": [ … ], "seed": "…" }
}
```

**驗收規則**（`check-examples.mjs` 做的事）：

1. `run_request.world_config` 通過 `validateContract("WorldConfig")`，每張卡通過 `validateContract("CharacterProfile")`。
2. 交叉核對：`character_id`、`fact_id` 不重複；關係兩端都在 `profiles` 裡、不指向自己；`content_version`、`scene.grid`、地點與物件 ID 和範本一致；`room_assignment` 每人都有、一人一間、房間存在且是臥室。
3. 前端 `assertWorldAssetsAvailable(world_config)` 不丟錯（apt4.0 美術能載入）。

4. 匯入包的 `profile_version`：建局時角色設定封存；作者之後再改，重匯時升版（§3.1）。

反例要被擋：缺 `sprite_key` 與名字超過 20 字被契約拒絕；關係指向不在本局的角色、分房指到不存在的房間時契約會**放行**，要靠第 2 點的交叉核對抓到。每個反例檔都寫明預期的錯誤（`expect_error`），檢查時要恰好出現那一個錯才算 PASS。這表示真正的匯入器不能只跑 `validateContract`。

**分房。** 共識決定在 M7 前的 `cog.v1` 修訂加入建局選填欄位 `starts`。在那之前，匯入包用頂層的 `room_assignment` 記分房；修訂上線後改放 `run_request.starts`，欄位形狀以修訂後的契約為準。拒絕條件一樣：房間不存在、指派局外角色、一人兩房、兩人同一間臥室。M9 只驗分房範例，選房介面等匯入器再驗。

**讀 zip 的規則（M9 入口 A：在本機讀 OC Studio 匯出檔，不串帳號）。**

1. 只讀 zip 裡唯一的 `library.json`，其他檔（`images/`、`posts/`）不解壓；限制實際解壓後的大小，防解壓炸彈。
2. 核對 `app == "oc-studio"`、外層 `version` 是 1 或 2；不認得就拒絕。
3. 備份裡的 `profile`（含聯絡方式）、私人筆記（`notes`）和社交紀錄，一律不讀。
4. 建局前，原文和轉換結果並排給作者看，被截短的設定要看得出來；只送出作者勾選的欄位。
5. 建局端重新驗 `run_request` 的契約和交叉引用（局外指派、一人兩房、懸空關係、自己指向自己），不信任前端的檢查。

「匯出到觀察屋」按鈕（入口 B）之後再做，不屬於 M9，產生的也是同一份經作者確認的 `run_request`。

**提示詞放置。** 匯入的角色文字和 `world_rules` 放進使用者訊息，標明是遊戲資料，不放進系統提示。作者確認過的文字仍然可能被拿來做提示注入。

**`issues` 的嚴重度**：`author_fill`（要作者補）、`author_decide`（帶或不帶要作者選）、`default`（用了預設值）、`dropped`（略過了）、`game_gap`（觀察屋這邊還做不到）。只要還有 `author_fill`，介面就應該先讓作者看過再建局；但這些欄位在契約上都可以是空的，所以不擋建局。

## 5. 缺口

### 5.1 OC Studio 這邊（來源缺的資料）

1. **沒有口吻、底線、開場情境、關係數值。** 觀察屋的角色扮演很依賴口吻和底線。M9 之後可考慮：在 OC Studio 加選填欄位，或在匯入畫面讓作者補（也可以請 GPT 依台詞和性格先擬一版，標明是推論，作者確認後才寫入）。
2. **「秘密」是作者的秘密，不一定是角色的秘密。** 範例的朔夜，秘密欄寫「他燒掉的第一段記憶，是關於親姊姊的一切」，他本人不記得。照搬進 `secrets` 會讓模型以為他在藏這件事。草案做法是每條秘密都要作者勾「角色本人知道」才帶入。灰鷺和澄明的秘密是本人知道的，可直接帶。
3. **欄位是自由清單。** 作者改了欄名、或把好幾件事塞在同一欄，就只能靠別名表和拆句猜。對不到的都會出現在 `issues`，不會靜默消失。
4. **關係是無向的。** 只有填了 `noteA / noteB` 才分得出兩邊的看法；多數關係只有一句 `note`，兩邊會拿到一樣的內容。
5. **世界條目沒分「規則」和「設定」。** 要作者勾。
6. **長度單位不同。** OC Studio 用 UTF-16 單位算長度；觀察屋契約（Ajv）用字元算。中文差不多，但含 emoji 或罕用字時兩邊會算出不同結果，截斷要以觀察屋的算法為準。

### 5.2 觀察屋這邊（目標缺的能力）

1. **建局不能指定房間。** `POST /v1/runs` 只收 `{world_config, profiles, seed}`。非內建局走通用路徑，所有人從 `scene.locations[0]`（小晴的房間）出發，需求值一律 40。匯入包先用 `room_assignment` 記下來，但目前沒有地方送。**已定案**：排入 M7 驗收前的 `cog.v1` 修訂，建局可選帶 `starts`；不帶時照現行規則，實際起點存下來給回放用（[共識第 2 題](consensus.md)、[路線圖](../plan/04-roadmap-milestones.md)）。
2. **角色外觀綁死內建 ID。** `apps/web/src/scene.tsx` 的角色顏色、`scene-art.ts` 的色票、`mock-provider.ts` 的預設台詞都以 `chr_xiaoqing` 等 ID 為鍵；`sprite_key` 前端完全沒讀。匯入的角色會落到預設顏色、沒有專屬台詞。建議改成依 `sprite_key` 或依角色順序取色。
3. **`content_version` 同時代表場景美術版本和世界內容版本。** 美術檢查要求兩者相等，所以匯入的世界只能填 `apt4.0`，世界內容改了也沒辦法用 `content_version` 區分。**已定案**：同一次 `cog.v1` 修訂拆成 `scene_template_version`（給美術）和 `content_version`（給世界內容）；舊存檔照原本的版本配美術，`apt3.1` 沒有美術時明確拒載。
4. **公寓是現代台北的。** 電視、瓦斯爐、管理員送包裹這些物件和事件不適合奇幻世界。物件可以只改顯示名稱（ID 不動），但事件牌組的 `label` 和物品（布丁、雨傘）目前都跟範本一起來。M9 可以先只允許改顯示文字。
5. **房間數。** apt4.0 只有三間臥室；API 收 1–8 人，產品目標 2–4 人。第四人要等地圖後續範圍（沙發床）。
6. **關係沒有文字欄。** 兩人之間的故事只能寫進各自的 `backstory_facts`，佔掉 12 個名額。
7. **能力沒有機制。** 「燃憶術」這類能力只會進提示詞，遊戲裡沒有對應動作；模型可能在台詞裡提到，但不會真的發生。這是設計上的取捨，要讓作者知道。

## 6. 範例說明

`examples/oc-import.example.json` 用 OC Studio 範例備份的「霧海群島」，選朔夜（c-01）、灰鷺（c-02）、澄明（c-03）三人，分到原本小晴、阿哲、文文的房間。

- 帶入：一條師徒關係（r-01）、一條舊識關係（r-02），各拆成兩條有向關係；灰鷺和澄明之間補室友預設。
- 秘密：灰鷺、澄明各一條（改成第二人稱，假設作者已勾選）；朔夜的秘密因為本人不知道而略過。
- 年表：公開的「鐘樓失火」（ev-01）寫進朔夜和澄明的背景，劇透的「封港三日」（ev-05）寫進澄明的背景；不公開的 ev-06 略過。
- 世界簡介：hook 加上四個非 private 條目的全文（含劇透的「記憶燈油的來歷」），再加一句待作者確認的舞台句。
- 略過：另一方不在局內的 r-03、r-04、r-05、r-07；朔夜不公開的「最怕的事」；世界的「作者筆記」條目。
- 來源是原型的單檔備份（外層 version 1），`source.backup_version` 照實記 1；實際匯出 zip 是 2，`library` 形狀相同。
- `speech_style`、`hard_limits` 全部留空，`opening_situation` 用預設句，都在 `issues` 裡。
- 這份範例是依 §3 的規則手工產生的，用來檢查規則和契約是否相容，不代表匯入器的實際輸出。

## 7. 還沒決定的事（交給主持人）

> 2026-12-05 已定案：下面三題都已經有顧問共識，主持人也接受了，結論見 [consensus.md](consensus.md)。

1. 口吻、底線要不要請 GPT 先擬稿（標推論，作者確認）？還是一律留給作者？→ 底線只由作者寫；口吻可選擇請 GPT 擬稿，標「推論」、按「採用」才寫入。
2. §5.2 第 1 點（建局指定房間）和第 3 點（拆 `content_version`）要不要排進 M9 正式版，還是更早？兩者都要改 `cog.v1` 契約。→ 在 M7 驗收前做一次 `cog.v1` 修訂，兩項一起改。
3. 匯入的入口放哪：觀察屋讀 OC Studio 的匯出 zip（不需要帳號串接，草案預設），還是 OC Studio 加一個「匯出到觀察屋」按鈕直接產生 `run_request`？→ M9 用讀 zip（A），按鈕（B）之後再做。

## 8. 還剩下什麼

- **`cog.v1` 修訂（M7 前，不在本 PR）**：`starts` 與 `scene_template_version`。修訂上線後，本草案的 `room_assignment` 要搬到 `run_request.starts`，範例和 `check-examples.mjs` 跟著更新。
- **匯入器（M9 正式版，M8 簽收後）**：讀 zip、並排審閱、勾選秘密、口吻擬稿與「採用」、建局端複驗。
- **還沒有人接的觀察屋缺口**：§5.2 第 2 點（角色顏色與 mock 台詞綁死內建 ID）、第 4 點（現代公寓物件與事件不適合奇幻世界）、第 6 點（關係沒有文字欄）。
- **作者側**：OC Studio 要不要加口吻、底線欄，沒有排程。
