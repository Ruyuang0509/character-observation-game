已將 [cog.v1 修訂規格](<D:/Softwares/Claude/second brain system/workspace/cog-plan/docs/plan/06-cog-v1-revision.md>) 更新為第 3 版，僅修改這一檔，並在「審查回應」第二張表逐項記錄兩份複審的判定與依據。規格補齊了舊租約與旁證的匯出再匯入、首次付費許可所需的 `cause_id`，以及逐張租約重建原情境摘要的規則。

已用本機 Ajv 8.20.0 依專案嚴格設定合併 29 個 JSON 片段，121 個具名定義全部編譯成功，舊例 01–07 全數通過結構驗證。本輪未啟動服務，HTTP 冷匯入與 M7 整合驗收仍待實作後執行。