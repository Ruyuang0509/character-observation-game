# Legacy baseline collector

`collect.mjs` 啟動 brief 指定的兩個唯讀 legacy checkout，以各自的 localhost server API 建立 built-in sample run，並產生：

- 完整 HTTP transaction tape（依 exchange 邊界自動分段）；
- 每個 create、advance、proposal、fallback 回應當下獨立記錄的 state version/hash；
- 四類 save-point 的裸 `SaveSnapshot`（找不到時只回報，不造資料）；
- 第一個 seed 在目前 `rs_m6.3` 下重播所得的第一個 digest 差異；
- 含大小與 SHA-256 的 manifest，以及繁中產生說明。

兩個 mock provider 的 normal-mode 選擇邏輯收在 `mock-providers.mjs`。它們分別從 legacy checkout 的 `apps/web/src/mock-provider.ts` 原樣移植，只去除 TypeScript 型別與本票不會使用的錯誤模式；不可合併成一個近似版本。

## 執行

fixture 目錄必須是空的，collector 才會開始，避免覆寫既有證據。

```powershell
node tools/legacy-baseline/collect.mjs
node tools/legacy-baseline/verify-manifest.mjs
```

工具只保留 Windows 啟動 Node 所需的安全環境變數，不把 API key 傳給子程序。所有網路請求只送往動態配置的 `127.0.0.1` port；SQLite 與 server log 放在 `.codex-run/legacy-baseline-*`。

`verify-manifest.mjs` 會重算每列大小與 SHA-256、確認 snapshot ruleset、拒絕未列入 manifest 的 JSON。超過 1 MiB 的檔案會列出提醒；tape 本身會以約 850 KiB 為目標切段。
