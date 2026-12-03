# P0 實測頁：瀏覽器直連 Claude

規格第 11 節 P0 階段用的小工具。它從瀏覽器直接呼叫 Anthropic Claude API，用規格範例 01 的情境（小晴被阿哲問布丁的事）讓模型做一次角色決策，記錄：

- 延遲：收到回應標頭的時間、整個回應讀完的時間，摘要列出中位數與 p95。
- 用量：每次的輸入與輸出 token，並依牌價估算每次費用。
- 結構化輸出：模型回的 JSON 是否符合範例 01 的 `response_schema`，以及後端會檢查的幾條規則。
- 錯誤處理：錯誤金鑰（401）、逾時，以及回應標頭裡瀏覽器讀得到哪些欄位（`retry-after`、限流標頭、`request-id`）。

這個工具照規格第 7.2 節的決定，不用官方 SDK，而是自寫 `fetch` 轉接器（`src/adapter.ts`），P2 會從這裡長出正式的轉接器。

## 需要準備

- Node.js 22 以上與 npm。
- 一把 Anthropic API 金鑰（在 Claude Console 建立）。建議另外建一把設了花費上限的專用金鑰，測完可以停用。用 Haiku 5.5 跑 5 次大約不到 US$0.01。

## 怎麼用

在這個資料夾執行：

```bash
npm install
npm run dev
```

打開 http://localhost:5180 ，貼上金鑰，按「開始正常呼叫」。再按「測試錯誤金鑰」與「測試逾時處理」，最後按「下載結果 JSON」。下載的檔案不含金鑰，可以直接交回來整理成實測紀錄。

金鑰只存在這個分頁的記憶體裡：不寫入 localStorage、cookie 或任何檔案，重新整理頁面就會消失。頁面的內容安全政策（CSP）只允許連到 `api.anthropic.com` 與本機。

## 規格要求但這頁還沒涵蓋的

- **正式 https 網域：** P0 的完成條件要在 localhost 與一個正式 https 網域各跑一次。這頁可以 `npm run build` 後把 `dist/` 放到任何靜態主機再跑一次。
- **真實的 429：** 很難安全地觸發，這頁只在自我測試裡用模擬伺服器驗證 `retry-after` 讀得到。真實的 401 回應會顯示瀏覽器讀得到的標頭清單，可以從那裡確認。

## 自我測試（不需要金鑰）

```bash
npm run selftest
```

會啟動一個模擬 Anthropic 的本機伺服器（`scripts/mock-anthropic.mjs`），用無頭 Chromium 操作頁面，檢查正常呼叫、401、429、拒答、逾時、思考模式的請求格式、匯出檔不含金鑰、金鑰不進瀏覽器儲存空間，以及頁面沒有連到其他主機。需要本機有 Playwright 能用的 Chromium（`npx playwright install chromium`）。
