# P1 任務說明：不用金鑰就能玩的完整循環

給實作者（Codex 或其他 AI 代理）的工作說明。規格是 [docs/character-observation-game-spec.md](../character-observation-game-spec.md)，契約是 [docs/contracts/](../contracts/)。兩者有衝突時以規格為準，並在 commit 訊息裡寫出來。

## 目標

跑通規格第 5.6 節的完整循環：推進模擬 → 開決策租約、取情境 → **模擬供應商**產生提案 → 後端裁決 → 前端播放 → 存檔、讀檔、回放。全程不需要任何 AI 金鑰，可以離線執行。

完成條件：規格第 12 節驗收 **1、3、4、5、6、8** 有自動化測試並通過。

## 已定的決定

- 前端 React 19 + PixiJS 8（用 `@pixi/react` 綁定），後端 Node.js + Fastify 5，資料庫 SQLite（`better-sqlite3`，WAL；若 Windows 上安裝失敗，可改用 Node 24 內建的 `node:sqlite`，並在 commit 訊息說明）。
- npm workspaces 單一 repo，TypeScript strict。
- 套件版本開工時用 `npm view <套件> version` 查，`--save-exact` 鎖定。
- 介面文字一律繁體中文。
- 真模型（Anthropic 轉接器）、預算、提示詞快取是 P2，不在這次範圍；但轉接器介面要預留，讓 P2 只需新增一個實作。P0 的 `tools/p0-probe/src/adapter.ts` 可以當參考。

## 範圍

**要做：**

- 規格第 5.1 節三種時間、1× = 現實 1 秒對遊戲 1 分鐘、播放落後模擬。
- 第 5.2 節觸發條件。`need_urgent` 與 `idle`（戲劇冷卻內）由規則挑例行行動（簡單的需求效用排程即可）；其他觸發開決策租約交給供應商。
- 第 5.3 節的資料分層與知識代幣（`share_fact_id` 寫入聽者知識）。
- 第 5.4 節感知過濾，包括「沒人在場吃掉有主物品」產生秘密代幣。
- 第 5.7 節：暫停、單步（推進到下一個已提交事件）、速度 0.5／1／2／4×、租約到期、重送冪等、分頁進背景自動暫停、`run_lock_epoch`。
- 第 5.8 節 read_set 過期判斷與物件預留。
- 第 5.11 節五種動作，含 A* 走路與中斷規則。
- 第 5.13 節驗證順序 1 到 9，錯誤碼照第 6.2 節。
- 第 5.14 節存檔、匯出、匯入成新局、事件雜湊鏈、從頭回放並逐版比對 `state_hash`、回放時不發出任何供應商請求。
- 第 6.1 節所有端點（`/usage` 可以只收不處理）。
- 記憶：只做「觀察」與「聽說」兩種，依第 5.5 節分數挑最多 12 則。摘要不做。
- 模擬供應商四種模式：正常、亂來（例如規格範例 05）、拒答、逾時，在設定面板可切換。
- 前端：2D 俯視公寓場景、角色走路與對話泡泡、事件紀錄面板、角色狀態面板（位置、目前動作、心情、需求、目前打算、關係）、開始／暫停／單步／速度、存檔／讀檔／匯出／匯入／從頭回放。每個對話泡泡與紀錄列帶 `data-event-id`。
- 角色與世界編輯器：P1 先用唯讀顯示加上「載入範例」即可，完整表單留到之後。

**不做（P2 以後）：** 真模型轉接器、預算與停止條件、故事線與導演（P3）、記憶摘要、版本遷移框架（P4）、評測（P5）、CSP 與上線（P6）。

## 內容

用 `docs/contracts/examples/07-save-snapshot.json` 裡的 `world_config` 與三位角色（小晴、阿哲、文文）當內建範例：16×10 格、5 個區域、4 個物件、布丁與雨傘兩種物品。畫面先用簡單的幾何圖形與文字標籤，不需要美術素材，但動畫登錄表要涵蓋每個 `animation_key`（第 5.12 節）。

## 建議結構

```
packages/contracts   由 cog-contracts.v1.schema.json 產生型別（json-schema-to-typescript）與 Ajv 驗證器
packages/engine      純函式規則引擎，不得匯入 DOM 或 Node 專用 API；有種子的亂數；apply(state, proposal, rng)
apps/server          Fastify API、SQLite、交易、冪等、租約、存檔
apps/web             React 面板 + PixiJS 場景、Scheduler、Player、供應商介面與模擬供應商
tests/acceptance     Playwright 驗收（驗收 1、8）與其他跨層測試
```

`packages/engine` 要有相依檢查（例如 eslint 的 no-restricted-imports 或一個簡單腳本），確保不匯入 `fs`、`node:*`、`window`、`document`。

## 里程碑

每個里程碑結束時：型別檢查、單元測試通過，做一次 commit（訊息用英文，說明做了什麼、怎麼驗證），不要 push。

1. **骨架與契約**：workspaces、TypeScript 設定、`packages/contracts` 型別與驗證器；用契約範例 01 到 07 寫測試，確認全部通過驗證。根目錄 `npm test`、`npm run typecheck` 可以跑。
2. **規則引擎**：狀態、五種動作、A*、感知、知識代幣、記憶分數、例行行動排程、`apply` 的決定性、`state_hash`。單元測試涵蓋第 5.11 節表格的每個失敗情況；驗收 3 的模糊測試（1,000 份隨機或違規提案，被拒的提交前後 `state_hash` 與 `state_version` 不變）。
3. **後端**：全部端點、SQLite 交易、提案冪等（驗收 4：同一提案並行 5 次、間隔 5 次，事件只一份，其餘 `replayed: true`；同 ID 改內容回 409）、租約、`read_set`、`run_lock_epoch`、存檔與匯出入、事件雜湊鏈。驗收 5（存檔、重啟後端、讀檔，`state_hash`、事件數、記憶數相同，下一個情境引用到存檔前的記憶）。
4. **前端與模擬供應商**：場景、播放器、面板、控制列、模擬供應商四種模式、回放。驗收 6（回放時供應商請求數為 0、逐版 `state_hash` 吻合、台詞逐字相同）與驗收 8（畫面上每個 `data-event-id` 都在已提交事件裡且順序一致）。
5. **驗收 1 與收尾**：Playwright 腳本離線開新局、4× 跑 10 分鐘、存檔、讀檔、回放，全程無錯誤。根目錄 README 寫清楚怎麼安裝、啟動、跑測試。

## 不可違反

- 任何程式、紀錄、存檔、測試資料都不得出現 AI 金鑰欄位或金鑰形狀的字串。
- 前端只顯示已提交事件，不顯示任何提案內容（第 5.6 節）。
- 不跳過、停用或刪除測試來讓它通過。
- 不改動 `docs/contracts/` 的既有定義；真的需要改時，另寫說明並同步更新 `validate.py` 讓它通過。
