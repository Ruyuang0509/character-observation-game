C1 **ACCEPT**：採 20×12、無外圈牆格；外牆畫在格線外。

C2 **ACCEPT WITH AMENDMENT**：保留 2 格寬共用 hall，另加 genkan–kitchen 側門形成環線，避免玄關事件堵死。第四人 P2 使用 living sofa-bed。

C3 **ACCEPT**：`scene-art.v1.json` 必須驗證牆、家具 footprint、門洞可達性及 capacity。

C4 **ACCEPT**：P1 採 `sleep`、`work_desk`、`wash`；`sleep.interruptible=false`。

C5 **ACCEPT WITH AMENDMENT**：事件歷史只產生可重播的視覺投影，例如 `aff_cook` 計數截斷為 0–3；不得反向影響 legal actions 或權威狀態。

C6 **ACCEPT WITH AMENDMENT**：非焦點固定 62.5% luminance；切換 180ms，`prefers-reduced-motion` 為 0ms。

### C2 地圖

```text
XXXX#AAAA#WWWWW#BBBB
XxXX#AaAA#WwWWW#BbBB
XXxX#AAaA#WWWwW#BBBB
XXXX#AAAA#WWWWW#BBBB
##+####+####+####+##
HHHHHHHHHHHHHHHHHHHH
HHHHHHHHHHHHHHHHHHHH
##+####+#######+####
GGGG#KKKKKK#LLLLLLLL
GGgG+kKKKKK+LLLLLLlL
GGGG#KkKkKK#LLLlLLLL
GDGG#KKKKKK#LLLLlLLL
```

大寫為地板；`#` 是無 location 的牆；`+` 是可走、無 location 的門洞；`D` 是屬於 genkan 的前門門檻。小寫是所屬 location 內的 blocked object anchor。南側格線外 `x=12–19` 是雨窗牆。

| location_id | bounds | 一眼識別 |
|---|---:|---|
| `loc_room_xiaoqing` | `(0,0,4,4)` | `X` 畫稿軟木地 |
| `loc_room_azhe` | `(5,0,4,4)` | `A` 深色格毯、線材 |
| `loc_room_wenwen` | `(10,0,5,4)` | `W` 淺木、植物 |
| `loc_bathroom` | `(16,0,4,4)` | `B` 冷色磁磚 |
| `loc_hall` | `(0,5,20,2)` | `H` 長地毯 |
| `loc_genkan` | `(0,8,4,4)` | `G` 石地、水痕 |
| `loc_kitchen` | `(5,8,6,4)` | `K` 方格地 |
| `loc_living` | `(12,8,8,4)` | `L` 木地、雨窗反光 |

門：`d_xq(2,4)`、`d_az(7,4)`、`d_ww(12,4)`、`d_bath(17,4)`、`d_genkan(2,7)`、`d_kitchen(7,7)`、`d_living(15,7)`、`d_gk(4,9)`、`d_kl(11,9)`、`d_front(1,11)`。

| object anchor | tile / cap | 可用相鄰席位 |
|---|---:|---|
| `obj_bed_xiaoqing` | `(1,1)` / 1 | `(0,1)` |
| `obj_desk_xiaoqing` | `(2,2)` / 1 | `(3,2)` |
| `obj_bed_azhe` | `(6,1)` / 1 | `(5,1)` |
| `obj_desk_azhe` | `(7,2)` / 1 | `(8,2)` |
| `obj_bed_wenwen` | `(11,1)` / 1 | `(10,1)` |
| `obj_desk_wenwen` | `(13,2)` / 1 | `(14,2)` |
| `obj_bath_sink` | `(17,1)` / 1 | `(18,1)` |
| `obj_entry_bench` | `(2,9)` / 2 | `(1,9),(3,9)` |
| `obj_fridge` | `(5,9)` / 1 | `(6,9)` |
| `obj_stove` | `(6,10)` / 1 | `(6,11)` |
| `obj_dining_table` | `(8,10)` / 4 | `(7,10),(9,10),(8,9),(8,11)` |
| `obj_sofa` | `(15,10)` / 3 | `(14,10),(16,10),(15,9)` |
| `obj_tv` | `(18,9)` / 3 | `(17,9),(19,9),(18,10)` |
| `obj_rain_window` | `(16,11)` / 2 | `(15,11),(17,11)` |

逐格檢查：4-neighbour BFS 從 `(0,5)` 可達 **175/175** 個 walkable tiles；8/8 locations 可達、矩形重疊 0、牆落入 location 0、capacity 違規 0。

VERDICT: 接受 C1–C6；此版以共用 hall、單一 bathroom／fridge、玄關與雨窗雙舞台穩定製造擦肩、等待及聚集。