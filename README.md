# AI 角色觀察屋（暫名）

玩家觀察角色在 2D 公寓裡生活、移動與對話，故事由角色動機、規則裁決和已提交事件推進。P1 已完成可離線遊玩的基本循環：模擬時間推進、模擬供應商決策、後端裁決、前端播放，以及存檔、讀檔與逐事件回放。

- 規格：[docs/character-observation-game-spec.md](docs/character-observation-game-spec.md)
- 資料契約：[docs/contracts/](docs/contracts/)
- P0 實測頁：[tools/p0-probe](tools/p0-probe/README.md)（獨立的早期供應商連線量測工具，不是 P1 遊戲流程的一部分）

這個專案和 `workspace/oc-house`（小屋觀察）是不同專案，只借用設計做法，見規格第 14 節。

## 事前需求

- Node.js 24
- npm
- Google Chrome（Playwright 驗收測試使用已安裝的 Chrome）
- Python 3.10 以上與 `jsonschema` 4.18 以上（只用於契約驗證器）

安裝所有 npm workspace 相依套件：

```bash
npm install
```

若 Python 環境尚未安裝契約驗證器的相依套件，可執行：

```bash
python -m pip install "jsonschema>=4.18"
```

## 在本機開始遊玩

```bash
npm run dev
```

接著開啟 <http://127.0.0.1:5173>。這個命令會同時啟動：

- Web：`127.0.0.1:5173`
- API：`127.0.0.1:8790`（預設連接埠；可用後端的 `PORT` 與 Web 的 `COG_SERVER_URL` 覆寫）

後端預設把 SQLite 資料庫寫在專案根目錄的 `cog.sqlite`；可用 `COG_DATABASE_PATH` 指定其他位置。

## 遊玩方式

1. 按「載入範例」建立雨夜公寓新局。P1 的世界與角色編輯器目前是唯讀範例。
2. 用「開始」「暫停」「單步」控制模擬；速度可選 0.5×、1×、2× 或 4×。1× 代表現實 1 秒推進 1 遊戲分鐘。
3. 觀察公寓畫面、角色狀態與事件紀錄。畫面只會顯示後端已提交的事件。
4. 用「儲存」「讀檔」「匯出」「匯入」管理進度；「從頭回放」會先驗證每個保存版本的狀態雜湊，再依序播放事件。回放中可按「跳到結尾」。

「模擬供應商設定」有四種模式：

- 正常：依決策情境提出合法行動。
- 亂來：先提出違規行動，測試修復與規則拒絕流程。
- 拒答：模擬供應商拒絕回應，改走規則備援。
- 逾時：模擬回應逾時與重試／備援流程。

P1 不需要任何 AI 金鑰，也不會呼叫真實 AI 供應商或外部 AI 網路服務；所有角色提案都由瀏覽器內的模擬供應商產生。

## 執行檢查

```bash
npm run typecheck
npm test
npm run test:acceptance
python docs/contracts/validate.py
```

`npm run test:acceptance` 會在測試期間啟動 API `127.0.0.1:8791` 與 Vite `127.0.0.1:5175`，並使用暫存 SQLite 資料庫。驗收 1 預設讓真實 scheduler 跑滿 10 分鐘；快速檢查完整流程時，可用環境變數 `COG_ACCEPTANCE_1_DURATION_MS` 暫時縮短等待時間，正式驗收仍應使用預設值。

若要另外確認正式 Web 建置：

```bash
npm run build --workspace @cog/web
```

## 診斷伺服器錯誤

設定 `COG_DEBUG_ERRORS=1` 後再啟動開發環境，伺服器會把未預期錯誤與回應契約失敗的路徑寫到終端機；不會記錄請求本文或標頭。

PowerShell：

```powershell
$env:COG_DEBUG_ERRORS = "1"
npm run dev
```

macOS／Linux shell：

```bash
COG_DEBUG_ERRORS=1 npm run dev
```

## P1 已知限制

- 尚無真實模型轉接器，只有模擬供應商。
- 尚無呼叫預算與停止條件。
- 尚無記憶摘要。
- 尚無故事線與導演系統。
- 尚無資料庫 schema migration。若資料庫建立於 `proposals` 表加入 `(run_id, proposal_id)` 複合鍵之前，必須停止伺服器並刪除舊資料庫後重建；預設檔案是 `cog.sqlite`，也要一併清除同名的 WAL／SHM sidecar。
- 每局的寫入鎖目前只在單一伺服器程序內生效，不支援跨程序或多節點協調。
- 同一段對話的兩個人會同時開決策，先提交的人會讓另一人的情境過期（`STALE_CONTEXT`）。P1 實測約占模擬供應商請求的 30%，換成真模型就是白付的呼叫。P2 要讓對話逐句輪流（規格第 5.2 節）：同一段對話一次只有一人持有決策租約。驗收 1 目前只印出這個比例，還沒有設上限。
