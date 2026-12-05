# 任務說明：新公寓地圖（apt4.0）

給實作者（Codex）。完整規格在 [docs/ux/map/map-spec.md](../ux/map/map-spec.md)，以它為準。這份只說範圍、順序與不可違反的事。資料檔：`docs/ux/map/world_config.proposed.json`、`docs/ux/map/scene-art.proposed.json`；樣稿 `docs/ux/map/map-mockup.html`；色票 `docs/ux/visual-directions.md`；樣稿已知瑕疵在 `docs/ux/map/README.md`，實作時一併修正。

## 背景

試玩回饋：16×10 五個色塊的地圖太單調、看久了累眼。新地圖 20×12、八區、真牆真門、14 個物件、燈光時段與生活痕跡。**P1 不改契約（cog.v1）、不改引擎規則**，只換內容與前端。

## 範圍（只做規格「P1」那一欄；P2 一律不做）

依規格「改動分層」表：

1. **內容**：`packages/engine/src/sample.ts` 的內建範例改用 `world_config.proposed.json`（apt4.0）；三位角色初始位置重選在各自房內的可走格；`env_package_arrives.location_id` 改 `loc_genkan`。
2. **`apps/web/src/scene-art.v1.json`** 與 **`apps/web/src/scene-art.ts`**：介面、runtime parser（每層 additionalProperties:false）、規格列的 18 條載入 validator（任一失敗就拒載並顯示可讀錯誤，不得只 console.warn）、生活痕跡純 reducer。
3. **`animation-registry.ts`**：加 `sleep`、`work_desk`、`wash`；未登錄 key 仍拒載。
4. **顯示投影**（`player.ts`／`replay.ts`）：從初始 state＋已播放的事件前綴算出當下的 sim_tick、物件 occupied_by、物品 holder、環境天氣；場景只讀這一份，播放與回放共用，不可混用最新伺服器狀態。
5. **`scene.tsx`**：照九層順序畫；靜態層（地板、牆影、家具、裝飾）快取成 1–2 張 RenderTexture；角色 silhouette 照「角色可讀性」一節；燈光四時段×晴雨、單一 focus、非 focus 62.5% 亮度、180 ms 切換、reduced-motion 0 ms、focus 最快 1 秒換一次；對話泡泡改 DOM overlay；**移除 ticker 每幀 setRendered**，動態只改 Pixi ref。
6. **`app.tsx`**：把顯示投影傳進場景。
7. **`styles.css`**：場景周邊配色改用 visual-directions 的 token，沿用現有 CSS custom property 系統。不重做整個版面；設定面板剛修好的版面不要弄壞。

## 測試

- 規格「驗收檢查」第 1–10、12、13、16 條寫成自動測試（script 或 vitest）。
- 第 14（回放重建 trace hash 一致、零模型呼叫）、第 19（長跑死鎖：固定 seed 0.5×／1×／4× 各 30 遊戲分鐘，加 8 小時 headless；統計 NO_PATH、同門連續 3 次失敗）寫成 Playwright 或 Node 腳本；Playwright 由協調者在本機跑。
- 第 11、15、17、20、21、22 能自動化就自動化（截圖存 `docs/ux/map/_check/impl/`），不能的列在 commit 訊息。
- 第 18（10 人盲測）是人工，不做；在 README 註明待辦。
- 既有測試全部仍須通過，**包括驗收 1（10 分鐘、1500 遊戲分鐘門檻）**。新地圖路比較長，若驗收 1 變慢，回報數字，不准調低門檻。

## 里程碑

每個結束時 typecheck、`npm test` 通過，commit（英文訊息）。

1. 內容換成 apt4.0 ＋ scene-art 載入器與 validator ＋ 動畫登錄表；引擎測試與驗收 3–5 在新地圖上照樣過（舊測試若寫死 16×10 座標，改用新地圖的對應位置，並在 commit 訊息列出改了哪些）。
2. 顯示投影與生活痕跡 reducer（含單元測試 12、13）。
3. 場景渲染、燈光、focus、DOM 泡泡、效能（含 16）。
4. 長跑死鎖腳本、回放重建、截圖；修正樣稿已知瑕疵（白天廚房太亮、小晴衣色固定、姓名牌對比、浴室補裝飾）。

## 不可違反

- 不改 `docs/contracts/`、不改 `packages/engine` 的規則（只動 `sample.ts` 內容）。
- 生活痕跡不得用亂數、當地時間或未提交資料；不得反向影響權威狀態。
- 不跳過、停用或刪除測試；驗收門檻不准調低。
- 不碰 API 金鑰；測試不呼叫真 API。
