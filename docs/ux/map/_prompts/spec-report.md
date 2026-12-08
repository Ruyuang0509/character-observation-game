完成，且未執行 Git、未修改 `character-observation-game`。

交付檔案：

- [map-spec.md](</D:/Softwares/Claude/second brain system/workspace/cog-ux/map/map-spec.md>)
- [world_config.proposed.json](</D:/Softwares/Claude/second brain system/workspace/cog-ux/map/world_config.proposed.json>)
- [scene-art.proposed.json](</D:/Softwares/Claude/second brain system/workspace/cog-ux/map/scene-art.proposed.json>)
- [map-mockup.html](</D:/Softwares/Claude/second brain system/workspace/cog-ux/map/map-mockup.html>)
- 自檢腳本：[check_map.py](</D:/Softwares/Claude/second brain system/workspace/cog-ux/map/_check/check_map.py>)

自檢結果：

- 兩份 JSON 解析：PASS
- `cog.v1` WorldConfig schema：PASS
- 51 牆格＋17 家具 footprint＝68 blocked
- 172/172 walkable tiles 全部可達
- 10/10 門可達
- 8 locations，最大 40 tiles
- 14 objects、23 個容量席位依序測試：PASS
- scene-art 跨資料不變量：PASS
- HTML 與 inline SVG 解析：PASS
- standalone／三個指定燈光按鈕文字：PASS
- CSS scanner：exit 0、0 structural findings
- 實際瀏覽器截圖未檢視：Computer Use 未獲 Chrome 使用核准

規格自行決定的主要細節：

- 三張床使用 1×2 footprint，因此實際可走格由共識的 anchor-only 175 格調整為 172 格。
- `obj_tv` 移至 `(16,11)`，`obj_rain_window` 使用 `(18,9)`，讓沙發、電視與觀看席形成合理視線。
- 固定新增物件的 affordance ids、效果、時長、燈池尺寸、八種晴雨時段狀態及 decor 座標。
- 容量驗證固定從 `(0,5)` 依序 BFS。
- 盲測固定為四輪、每輪 10 人×30 片段；任一輪低於 90% 即回退 16×10。