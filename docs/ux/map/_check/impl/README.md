# M5 實作驗收證據

這個目錄由 M5 的 Playwright／Node 腳本寫入實際證據。測試不呼叫真實 API，也不讀取 API key；範例局固定使用 seed `5f2c9a7e13b40d68`。

## 協調者執行

一般 M5 瀏覽器驗收（回放 trace hash、0.5×／1×／4× 各 30 遊戲分鐘、視覺截圖）：

```powershell
npm run test:acceptance -- --grep "地圖 M5"
```

8 小時 headless 長跑是獨立 opt-in 腳本；預設 8 小時、4×，可用分鐘參數做短流程檢查：

```powershell
node tests/acceptance/src/map-m5-long-run.mjs --duration-hours 8
node tests/acceptance/src/map-m5-long-run.mjs --duration-minutes 1
```

若機器只安裝 Playwright bundled Chromium，可另設 `COG_PLAYWRIGHT_CHANNEL=bundled`。

## 產物

- `14-replay-trace-hashes.json`：逐事件 prefix、逆序 seek 與重新載入的 trace hash；另驗證回放／reload 期間零模型呼叫。
- `19-deadlock-30m.json`：三種速度的 `NO_PATH`、`action_interrupted`、30 遊戲分鐘進展與同角色同門三連敗統計。
- `19-deadlock-long-run.json`、`19-deadlock-long-run-final.png`：參數化 headless 長跑結果與結束畫面。
- `11-*.png`、`15-*.png`、`17-*.png`、`20-*.png`、`21-*.png`、`22-*.png`：規格指定的視覺證據。
- `m5-visual-manifest.json`：截圖清單、自動斷言與人工餘項。

## 仍需人工／實機

- 檢查 11 的沙發、三席 TV 視線與雨窗辨識須看 1440／720 stage 截圖裁決。
- 檢查 18 的 10 人盲測仍是 TODO，詳見上層 README。
- 檢查 20 的中階筆電連續 30 分鐘、draw calls≤20、背景分頁與回前景行為，需用協調者實機 profiler 驗證；腳本只自動驗證靜態 cache=1、動態 Graphics≤30 並留圖。
- 檢查 21 仍需在作業系統 reduced-motion 實機確認資訊完整性；腳本會模擬 media preference 並截圖。
- 檢查 22 的「場景最亮」是視覺判讀；水平 overflow、場景面積與三個參考稿燈光按鈕文字由腳本自動驗證。
