已完成單次修正，只修改 `map/`，未使用 Git。

1. 重做三時段照明：白天日光、傍晚藍灰暮色與初亮暖燈、雨夜冷藍雨窗與暖燈池。計算取樣 L*：白天 57–58、傍晚 43–44、雨夜約 31；焦點廚房始終最亮，角色最低對比 3.05:1。
2. 門改成相鄰較暗地坪、窄門檻、細門片及四分之一圓開門弧；不再是亮棕色方塊。
3. 內牆縮成置中的 37.8% 窄牆體，其餘以兩側房間地板陰影填充；外牆保留於舞台邊界。
4. 走廊新增長跑毯、鞋櫃、洗衣籃、兩張北牆相片、夜間燈池，以及雨天玄關至廚房的濕腳印。
5. 客廳沙發、地毯、茶几及 `(16,11)` 電視全部改為正交排列並互相朝向；南側雨窗保留。
6. 事件標籤移至外牆上方舞台留白，不再遮住房間。
7. 阿哲姓名牌移至頭頂上方並保留間距。
8. 場景摘要已移除「62.5% luminance」等開發術語。

同步更新了 [map-spec.md](</D:/Softwares/Claude/second brain system/workspace/cog-ux/map/map-spec.md>) 與 [scene-art.proposed.json](</D:/Softwares/Claude/second brain system/workspace/cog-ux/map/scene-art.proposed.json>)。

驗證：JSON、ID 唯一性、HTML 結構、三個精確按鈕文字、無外部資源、reduced-motion 與亮度／對比計算皆通過；CSS 掃描 exit 0、0 項結構問題。新增的主要 token 包含 `--scene-dim: #000`、`--scene-dusk-tint: #596d80` 及角色／焦點角色色彩 token；移除滿格 `.wall`、`.threshold`、非焦點角色透明度與失效膚色 token。系統權限阻擋本輪重新啟動或接管 Chrome，因此未能重拍瀏覽器截圖，1440×900 的實際水平溢位仍需下一次可用瀏覽器環境確認。