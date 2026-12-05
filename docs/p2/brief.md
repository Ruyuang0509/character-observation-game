# P2 任務說明：接上真模型、預算與錯誤處理

給實作者（Codex 或其他 AI 代理）。規格是 [docs/character-observation-game-spec.md](../character-observation-game-spec.md)，契約是 [docs/contracts/](../contracts/)。兩者有衝突時以規格為準，並在 commit 訊息裡寫出來。

## 目標

玩家在設定面板選「Claude」、貼上自己的金鑰，就能用真模型玩；預算、限流與各種錯誤都照規格第 9 節與第 10.3 節處理。模擬供應商照舊可用，驗收 1 不受影響。

完成條件：規格第 12 節驗收 **2、9** 有自動化測試並通過；原有測試（目前 137 項單元測試、驗收 1、3、4、5、6、8）全部仍通過。30 分鐘真模型試玩由使用者本人在自己的電腦上做，不在這份任務裡。

## 已有的東西

- `packages/provider-anthropic`（PR #3 合併進來）：請求建構（快取友善的提示詞版面、固定輸出 schema）、`AnthropicProvider`、用量與費用 `UsageMeter`、錄製重播、`tools/eval-batch`。說明在 [docs/dev/briefs/provider-anthropic.md](../dev/briefs/provider-anthropic.md)。
- `apps/web/src/provider.ts` 的 `ProposalProvider` 介面、`mock-provider.ts` 模擬供應商、`scheduler.ts` 排程器。

## 已定的決定

- **不用官方 SDK。** 規格第 8.1 節：自寫 `fetch` 轉接器，錯誤一律重新建構，只留白名單欄位（`category`、`status`、`retryAfterMs`、`providerRequestId`），不保留原始例外物件。`AnthropicProvider` 本來就接受注入的 `client`，所以新增一個 `fetch` 版的 `AnthropicMessagesClient`，把預設 client 換成它，並從 `packages/provider-anthropic` 移除 `@anthropic-ai/sdk`。`tools/eval-batch` 是開發者在 Node 跑的工具，可以保留 SDK，但相依要放在它自己的 `package.json`。請求格式參考 `tools/p0-probe/src/adapter.ts`（標頭 `anthropic-version`、`anthropic-dangerous-direct-browser-access: true`）。
- **逾時**：例行決策 8 秒、關鍵時刻 20 秒（P0 實測思考關閉中位數 2.2 秒、思考開啟 4.2 秒）。**逾時不重試**：第一次逾時就放棄這個決策（`/abandon`，原因 `timeout`），改由引擎的規則備援行動；中止請求不保證供應商停止計算，重試可能重複付費，也會讓角色空站。格式、規則、過期失敗仍沿用 3 次上限。逾時計入連續逾時暫停（第 12 節第 9 項）。規格第 5.7、9 節同步改寫。（2026-12-05 顧問輪，三方同意）
- 例行用 `claude-haiku-5-5` 思考關閉；關鍵時刻同模型、思考開啟。不預設 Sonnet。

## 範圍

**要做：**

1. **錯誤分類**（`packages/provider-anthropic` 與 `apps/web/src/provider.ts` 兩邊的 `ProviderResult` 一起擴充）：新增 `{ kind: "provider_error", category, status, retryAfterMs, latencyMs }`，`category` 是 `auth`（401、403）、`quota`（402、400 的花費上限錯誤、不帶 `retry-after` 的花費上限 429）、`rate_limited`（429 帶或不帶 `retry-after`）、`overloaded`（529、5xx）、`network`（`fetch` 拋錯）。現在這些全被當成 `bad_output`，會白白進入格式修復。
2. **排程器照第 9 節處理**：`auth`、`quota` 立即停止，之後不再發出任何供應商請求，直到玩家在畫面上手動解除；`rate_limited` 照 `retry-after` 等（沒有就 5 秒起跳加倍），單次等超過 60 秒或連續 3 次限流超過 60 秒就暫停；`network` 依第 9 節退避；逾時不重試，直接 `/abandon`（原因 `timeout`）並交給規則備援，計入連續逾時暫停；拒答 10 分鐘內 3 次就暫停；熔斷（最近 20 個決策規則備援超過 30%）暫停並顯示原因。這些都不算 `max_model_calls` 的嘗試次數，除非第 9 節表格說算。
3. **預算守門**（第 10.3 節）：前端一個 `BudgetGuard`，在每次供應商請求**之前**檢查：單局呼叫次數、token 總數、美元三個上限任一到了就硬停；到 80% 顯示提示。每局每分鐘 6 次、兩次呼叫最短 0.5 秒、同時 2 個（已有）。**速率限制只套用在真模型供應商**（供應商物件宣告自己的限制即可），模擬供應商照舊不限速，驗收 1 才跑得動。用量數字送後端 `/usage`（端點已存在，只收數字）。
4. **設定面板**：供應商選「模擬」或「Claude」。選 Claude 時顯示金鑰輸入框（`type="password"`、`autocomplete="off"`）、預算三個欄位（預設：600 次、2,000,000 token、US$0.50）、目前用量與快取命中率、停止原因與「解除停止」按鈕、一行提示「建議建立本遊戲專用、有花費上限的金鑰」。金鑰放在 `KeyVault`（第 8.1 節：閉包、不寫任何儲存、`toJSON()` 與 `toString()` 回 `"[redacted]"`）。介面文字繁體中文。
5. **驗收 2（金鑰探針）**：照第 12 節第 2 項。模擬供應商加一個「探針」模式，只接受 `sk-ant-CANARY-<隨機>` 金鑰；Playwright 跑一局後，搜尋後端紀錄、SQLite 檔案位元組、匯出的存檔、瀏覽器 Web Storage／IndexedDB／cookie、所有送往遊戲後端的請求標頭與本文，探針必須 0 筆；正控照寫。
6. **驗收 9（成本上限與錯誤會停）**：照第 12 節第 9 項，用模擬供應商：預算設 5 次，第 6 次不得送出；模擬額度錯誤、連續逾時、連續拒答各自觸發停止或暫停，之後供應商請求計數不再增加。模擬供應商需要能模擬 `auth`、`quota`、`rate_limited` 錯誤。
7. 根目錄 `package.json` 的 workspaces 加上 `tools/eval-batch`（只加這一個，`tools/p0-probe` 有自己鎖定的版本，不要納入）。
8. 規格同步：第 5.7、9 節逾時數字；第 6.4 節註明真模型送出的是依 `prompt_template_version` 固定的 schema（不含 `minLength`、`maxLength`、`minimum`、`maximum` 等關鍵字，結構化輸出遇到這些會回 400）；第 15 節記下「不用 SDK、逾時 8／20 秒」兩項決定。

**不做：** 故事線與導演（P3）、記憶摘要、OpenRouter、CSP 與上線（P6）、30 分鐘試玩本身。

## 里程碑

每個里程碑結束時：`npm run typecheck`、`npm test` 通過，做一次 commit（英文訊息，說明做了什麼、怎麼驗證）。

1. `fetch` client、錯誤分類、移除 SDK、逾時分流，`packages/provider-anthropic` 的測試涵蓋每種錯誤分類與錯誤物件不帶金鑰。
2. 排程器錯誤處理與 `BudgetGuard`，單元測試涵蓋第 9 節表格每一列與第 10.3 節每個上限。
3. 設定面板、`KeyVault`、`/usage` 回報。
4. 驗收 2、9 的 Playwright 測試；workspaces；規格同步。

## 不可違反

- 金鑰只能出現在 `KeyVault` 與送往 `https://api.anthropic.com` 的請求標頭。任何程式、紀錄、存檔、測試資料都不得出現真的金鑰；測試只用探針字串。
- 前端只顯示已提交事件，不顯示任何提案內容（第 5.6 節）。
- 不跳過、停用或刪除測試來讓它通過；驗收 1 的門檻不准調低。
- 不改動 `docs/contracts/` 的既有定義；真的需要改時，另寫說明並同步更新 `validate.py`。
- 測試全程不得呼叫真的 Anthropic API。
