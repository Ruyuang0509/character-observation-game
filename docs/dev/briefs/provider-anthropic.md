# 任務說明：Claude 供應商轉接器（省錢版）

> **決策更新：** 本文件原先要求使用官方 SDK 的內容，已由 [P2 任務說明](../../p2/brief.md)與規格第 15 節取代。瀏覽器端改用自寫的 `fetch` client，不使用官方 SDK；`tools/eval-batch` 仍保留自己的 SDK。

給實作者（Codex）。規格見 [docs/character-observation-game-spec.md](../../character-observation-game-spec.md) 第 5、10 節，契約見 [docs/contracts/](../../contracts/)。P0 的實測程式 [tools/p0-probe/src/adapter.ts](../../../tools/p0-probe/src/adapter.ts) 可參考請求格式（思考關閉的寫法）。

## 範圍

**只能新增或修改：** `packages/provider-anthropic/`、`tools/eval-batch/`、根目錄 `package-lock.json`（因新增套件）。
**不能改：** `packages/engine`、`packages/contracts`、`apps/server`、`apps/web`。接進排程器與預算守門是 P2（另一條工作線）的事；本套件只要在型別上符合 `apps/web/src/provider.ts` 的 `ProposalProvider` 介面（`id`、`request(context, repair?) => Promise<ProviderResult>`），用結構型別相容即可，不要從 `apps/web` import。

用官方 SDK `@anthropic-ai/sdk`（最新版），瀏覽器端 `dangerouslyAllowBrowser: true`。金鑰只從建構參數傳入，絕不寫進日誌、錯誤訊息或錄製檔。

## 1. 提示詞版面：讓快取一定命中

Anthropic 的提示快取是「前綴比對」，順序是 system → messages，`output_config.format` 改變也會讓快取失效（官方文件：Changing the `output_config.format` parameter invalidates any prompt cache）。Haiku 5.5 最短可快取前綴是 512 token。

- **system 第 1 段（全部角色共用）**：遊戲框架說明 + `output_rules` + `world_rules`，加 `cache_control: { type: "ephemeral" }`。
- **system 第 2 段（每個角色一份）**：`persona`，加 `cache_control`。
- **user 訊息（每次變動）**：`trigger`、`visible_state`、`relationships_view`、`memories`、`known_threads`、`conversation`、`known_facts`、`legal_actions`。
- **不要放進提示詞**：`run_id`、`decision_id`、`turn_id`、`base_state_version`、`sim_tick`、`lease_expires_at`、`read_set`、`context_digest`、`max_model_calls`。這些每次都不同，對角色沒有意義。
- 所有 JSON 用**固定鍵順序**序列化（自己寫 stable stringify），不放時間戳記或亂數。
- **固定的輸出格式**：不要用 `DecisionContext.response_schema`（它每次決策的列舉都不同，會讓快取永遠不命中，也讓文法每次重新編譯）。改用一份依 `prompt_template_version` 固定的 schema：欄位與 `ModelOutput` 相同，id 類欄位是一般字串、不列舉；`action_type`、`tone`、`item_mode`、`appraisal.feeling` 這些全域固定的列舉可以保留。合法 id 已經在 `legal_actions` 裡列給模型看，錯的 id 由後端規則擋下、走修復。
- 修復呼叫：在原本的 user 訊息後面**追加**一則 user 訊息說明錯誤，不要改動前面的內容。

## 2. 輸出要短

輸出單價是輸入的 5 倍。

- 提示詞要求台詞一到兩句、`intent` 一句短話；`desired_but_unavailable` 沒有就空字串。
- 例行決策 `max_tokens` 預設 400（P0 實測思考關閉時平均輸出 232 token）；關鍵時刻預設 1500。遇到 `stop_reason: "max_tokens"` 時把上限加倍重試一次（規格第 9 節）。
- 數值都做成可設定的選項。

## 3. 模型與思考的分流

- **例行**：`claude-haiku-5-5`，`thinking: { type: "disabled" }`，`output_config.effort: "low"`。
- **關鍵時刻**：呼叫端傳 `importance: "key"`，或 `trigger.reason` 落在可設定的集合（預設 `["thread_beat"]`；契約的列舉是 idle、addressed、interrupted、perceived_event、plan_complete、thread_beat、need_urgent）。預設仍用 `claude-haiku-5-5`，思考改 adaptive（省略 `thinking`）、effort `"medium"`。模型可設定（例如 `claude-sonnet-5-5`，它關思考要用 `{ type: "between_tools" }`），但**預設不要用 Sonnet**，要等 P5 評測後由使用者決定。
- `stop_reason: "refusal"` → `{ kind: "refusal" }`；逾時（`AbortController`，預設 8 秒）→ `{ kind: "timeout" }`；JSON 解析失敗或不是物件 → `{ kind: "bad_output" }`；成功 → `{ kind: "success", output, latencyMs }`。不要重複 SDK 已經做的重試；`maxRetries` 設 0，重試交給排程器。

## 4. 用量與費用紀錄

- 建構參數 `onUsage(entry)`；每次呼叫回報：model、importance、latencyMs、`input_tokens`、`cache_creation_input_tokens`、`cache_read_input_tokens`、`output_tokens`、估算美元。
- 價格表做成可覆寫的設定。預設值（每百萬 token，2026-11 牌價）：Haiku 5.5 輸入 $0.10、輸出 $0.50；Sonnet 5.5 輸入 $2、輸出 $10、快取讀取 $0.10。快取寫入 = 輸入 × 1.25（5 分鐘）；Haiku 5.5 的快取讀取預設以輸入 × 0.1 計，註明「待官方價格頁確認」。
- 提供 `UsageMeter`：累計各項 token、總費用、快取命中率（`cache_read / (cache_read + cache_creation + input)`）。同一角色連續 3 次呼叫 `cache_read_input_tokens` 都是 0 時，呼叫 `onWarning("cache_miss", …)`，代表有東西讓前綴每次不同。

## 5. 錄製與重播（開發測試不花錢）

- `FixtureStore` 介面：`get(key)`、`set(key, value)`；附一個記憶體版和一個 Node 用的 JSON 檔版（`fixtures/*.json`）。
- `RecordingProvider(inner, store)`：成功的回應連同用量存起來。鍵是「實際送出的請求內容」的 SHA-256（已經排除了易變欄位，所以同一情境會得到同一鍵）。
- `ReplayProvider(store, { onMiss: "error" | "bad_output" })`：只讀錄好的回應，不呼叫網路。

## 6. 評測批次工具（`tools/eval-batch`）

給 P5 比較 Haiku 與 Sonnet 用，用 Message Batches API（全部 token 五折，含快取）。

- 輸入：一個資料夾的 `DecisionContext` JSON（可用 `docs/contracts/examples/01-decision-context.json` 測），`--models claude-haiku-5-5,claude-sonnet-5-5`，`--repeat N`。
- 用第 1 節同一個請求建構函式產生請求（`custom_id` = 檔名 + 模型 + 次數），送 `client.messages.batches.create`，輪詢到 `ended`，結果依 `custom_id` 對應（不是依順序）。
- 輸出 `results.jsonl` 與 `summary.md`：每個模型的格式通過率、token、五折後費用。
- **預設是 `--dry-run`**：只印出請求數與預估費用，不呼叫 API。要加 `--submit` 才真的送出。金鑰用 SDK 預設的憑證解析（`ANTHROPIC_API_KEY` 或 `ant auth login`）。

## 驗收（全部不需要網路、不需要金鑰）

在 `packages/provider-anthropic/test/` 用 vitest，SDK 用假的 client 注入：

1. 同一角色、只有變動欄位不同的兩個情境：system 兩段與 `output_config.format` 逐位元組相同。
2. 不同角色：system 第 1 段相同、第 2 段不同。
3. 第 1 節列出的易變欄位都不出現在請求裡。
4. 例行與關鍵時刻的模型、思考、effort、`max_tokens` 正確；`max_tokens` 截斷會加倍重試一次。
5. refusal、逾時、壞 JSON 對應到正確的 `ProviderResult`。
6. 費用計算與快取命中率正確；連續 3 次沒命中會發警告。
7. 錄製後重播得到相同輸出，重播時沒有呼叫 client。
8. 修復呼叫只在尾端追加訊息，前面的內容不變。
9. `tools/eval-batch` 的 dry-run 對範例情境印出正確的請求數。

`npm test`（根目錄）、`npm run typecheck` 都要通過，且原有的 115 項測試不受影響。
