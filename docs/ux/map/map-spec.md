# 觀察屋公寓地圖重設規格（apt4.0）

文件語言：繁體中文（zh-TW）  
資料版本：`scene_id=scn_apartment`、`content_version=apt4.0`  
規格狀態：P1 可直接實作；除「待決問題」列出的條件式回退外，不需再向設計端補問。

## 目標與範圍（P1／P2）

### P1

1. 把現行 16×10、無實牆的五個色塊，換成 20×12、八區、牆格真正阻擋、門洞真正可走的公寓。
2. 保留唯一浴室、唯一冰箱、兩格寬共用走廊、玄關及南側雨窗；以走廊、冰箱、餐桌與雨窗穩定製造擦肩、等待與聚集。
3. 建立 14 個互動物件；保留 `obj_stove`、`obj_fridge`、`obj_sofa`、`obj_tv`、`aff_cook`、`aff_get_snack`、`aff_sit`、`aff_watch_tv` 的語意與 id。
4. 不改 `cog.v1`；牆、門、地板材質、家具 footprint、裝飾、燈池、雨窗及生活痕跡規則由 `scene-art.v1.json` 描述並在載入時拒絕不合法資料。
5. 新增 `sleep`、`work_desk`、`wash` 動畫；`sleep` 整段 `interruptible:false`。三個 `work_desk` 以至少 6 px 的桌面道具動作區分畫畫、打字、翻頁。
6. 生活痕跡只讀取已存在且可回放的資料：`occupied_by`、`ItemState.holder`、`environment.weather`、`sim_tick`、完成事件前綴。痕跡不得反向影響 legal action 或權威狀態。
7. 實作四時段×晴雨、單一事件焦點、非焦點 62.5% luminance、180 ms 切換及 reduced-motion 0 ms。
8. 角色在 720 px 舞台上身體至少 32 px、2 px 外框、無常駐姓名，並以 4× 無姓名盲測決定是否回退 16×10。
9. 靜態層快取、動態 Graphics／draw calls 設預算，Pixi ticker 不逐幀寫 React state。

### P2

1. 引擎提供 affordance 完成時寫入 `ObjectState.flags` 的規則後，再做會被洗掉的碗盤、累積床鋪凌亂度等權威狀態。
2. 引擎真正套用 `EnvironmentEventTemplate.sets_flag` 後，再做 `power_off` 停電視覺。
3. 通過 30 分鐘中階筆電、背景分頁與 reduced-motion 測試後，才提供預設關閉的低速雨動畫；聲音不在本輪。
4. 第四名角色與客廳沙發床。
5. 若 `work_desk` 的 4× 盲測不過，畫畫／打字／閱讀三種角色姿勢由 P2 升回 P1。
6. 任一 location bounds 若未來超過 40 tiles，先把 `pathToLocation` 改為一次多目標 BFS，再擴圖。

## 格線與 ASCII 圖

座標為 0-based，`x` 向右、`y` 向下。格線內不放外圈牆；格線邊緣即外牆，外牆畫在格線外 18 px 留白。以下房型字元逐列與設計共識相同；上方兩行與左側兩碼是座標尺，不是地圖資料。

```text
    x 00000000001111111111
      01234567890123456789
y=00 XXXX#AAAA#WWWWW#BBBB
y=01 XxXX#AaAA#WwWWW#BbBB
y=02 XXxX#AAaA#WWWwW#BBBB
y=03 XXXX#AAAA#WWWWW#BBBB
y=04 ##+####+####+####+##
y=05 HHHHHHHHHHHHHHHHHHHH
y=06 HHHHHHHHHHHHHHHHHHHH
y=07 ##+####+#######+####
y=08 GGGG#KKKKKK#LLLLLLLL
y=09 GGgG+kKKKKK+LLLLLLlL
y=10 GGGG#KkKkKK#LLLlLLLL
y=11 GDGG#KKKKKK#LLLLlLLL
```

圖例：`X` 小晴房、`A` 阿哲房、`W` 文文房、`B` 浴室、`H` 走廊、`G` 玄關、`K` 廚房、`L` 客廳；`#` 為不屬於任何 location 的牆；`+` 為不屬於任何 location 的門洞；`D` 是屬於玄關的前門門檻；小寫字母是物件 anchor。南側格線外 `x=12–19` 是落地雨窗牆。

### `blocked_tiles` 推導與完整清單

唯一合法的推導式是：

```text
blocked_tiles = sceneArt.walls.interior_tiles ∪
                ⋃ sceneArt.object_art[*].footprint_tiles
```

- 牆格 51 格。
- 14 個 anchor 加三張床向北延伸的三格，共 17 個互不重疊的家具 footprint 格。
- 合計 `51 + 17 = 68` 個 blocked tiles；`240 - 68 = 172` 個 walkable tiles。
- `blocked_tiles` 必須恰好等於上述聯集：少一格會穿牆／穿家具，多一格會產生未被美術解釋的碰撞，兩者都拒載。
- 完整 row-major 清單（同一列的數字是 blocked `x`）：

| y | blocked x | 數量 |
|---:|---|---:|
| 0 | 1, 4, 6, 9, 11, 15 | 6 |
| 1 | 1, 4, 6, 9, 11, 15, 17 | 7 |
| 2 | 2, 4, 7, 9, 13, 15 | 6 |
| 3 | 4, 9, 15 | 3 |
| 4 | 0, 1, 3, 4, 5, 6, 8, 9, 10, 11, 13, 14, 15, 16, 18, 19 | 16 |
| 5 | — | 0 |
| 6 | — | 0 |
| 7 | 0, 1, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14, 16, 17, 18, 19 | 17 |
| 8 | 4, 11 | 2 |
| 9 | 2, 5, 18 | 3 |
| 10 | 4, 6, 8, 11, 15 | 5 |
| 11 | 4, 11, 16 | 3 |
| **總計** |  | **68** |

### 內牆畫法

`interior_tiles` 仍整格不可走，但畫面不把整格塗成牆。每格中央只畫 **17/45（約 37.8%）** 厚的牆體；牆體兩側剩餘區域各自取相鄰房間地板色，再混入 48% 黑作為踢腳板／接縫陰影。水平牆分上下兩側、垂直牆分左右兩側；窄牆體維持置中。外牆不套這項規則，仍畫在 18 px 舞台留白內。

### 門

門洞本身可走；除 `d_front` 外不屬於任何 location。門格底色取兩側中較暗的相鄰地板色，只加 5/45 寬的門檻條、細門片與四分之一圓開門弧線；整格任何部分都不得亮於較暗側地板。門片只畫在 scene-art，不加入碰撞。

| door_id | tile | 連接 | 朝向／樣式 |
|---|---:|---|---|
| `d_xq` | (2,4) | 小晴房 ↔ 走廊 | 南北／木門 |
| `d_az` | (7,4) | 阿哲房 ↔ 走廊 | 南北／木門 |
| `d_ww` | (12,4) | 文文房 ↔ 走廊 | 南北／木門 |
| `d_bath` | (17,4) | 浴室 ↔ 走廊 | 南北／霧面門 |
| `d_genkan` | (2,7) | 走廊 ↔ 玄關 | 南北／木門 |
| `d_kitchen` | (7,7) | 走廊 ↔ 廚房 | 南北／開放門框 |
| `d_living` | (15,7) | 走廊 ↔ 客廳 | 南北／開放門框 |
| `d_gk` | (4,9) | 玄關 ↔ 廚房 | 東西／開放門框 |
| `d_kl` | (11,9) | 廚房 ↔ 客廳 | 東西／開放門框 |
| `d_front` | (1,11) | 玄關 ↔ 室外 | 南北／前門；tile 屬玄關 |

## 區域表

`tile count` 是 bounds 面積，不扣家具；這正是現行 `pathToLocation` 會逐格嘗試的上限依據。`connects_to` 必須雙向列出。

| location_id | 名稱 | bounds `(x,y,w,h)` | tile count | connects_to | floor material |
|---|---|---:|---:|---|---|
| `loc_room_xiaoqing` | 小晴的房間 | (0,0,4,4) | 16 | `loc_hall` | 顏料斑點軟木地 `paint_speckled_cork` |
| `loc_room_azhe` | 阿哲的房間 | (5,0,4,4) | 16 | `loc_hall` | 深色格毯 `dark_grid_rug` |
| `loc_room_wenwen` | 文文的房間 | (10,0,5,4) | 20 | `loc_hall` | 淺木地 `light_wood` |
| `loc_bathroom` | 浴室 | (16,0,4,4) | 16 | `loc_hall` | 冷色磁磚 `cool_tile` |
| `loc_hall` | 走廊 | (0,5,20,2) | **40** | 三房、浴室、玄關、廚房、客廳 | 長織毯 `long_woven_runner` |
| `loc_genkan` | 玄關 | (0,8,4,4) | 16 | `loc_hall`, `loc_kitchen` | 深石地 `dark_stone` |
| `loc_kitchen` | 廚房 | (5,8,6,4) | 24 | `loc_hall`, `loc_genkan`, `loc_living` | 小方格磚 `small_checker_tile` |
| `loc_living` | 客廳 | (12,8,8,4) | 32 | `loc_hall`, `loc_kitchen` | 暖木地 `warm_wood` |

## 物件表

### 欄位與共同規則

- `tile` 是 WorldConfig 的單格 anchor；`footprint` 與 `stand_tiles` 只存在 scene-art。
- 每個 footprint tile 都不可走且必須在 `blocked_tiles`；stand tile 必須可走、互異、在自己的 location、在 anchor Manhattan range 1。
- 下表 `effects` 只使用 `hunger`、`energy`、`social`、`fun`。負值滿足需求、正值提高需求。
- `requires_item_tag`、`produces_item_template` 均為「—」，所以輸出的 WorldConfig 省略這兩個 optional 欄位，不輸出 `null`。
- 每個 affordance 均明列 `interruptible`。三個睡眠是整段 120 ticks 不可中斷；這是 P1 接受的引擎簡化，不是只鎖前半段。

| object_id／名稱／location | anchor；footprint | stand tiles（依序） | affordance 完整欄位 |
|---|---|---|---|
| `obj_bed_xiaoqing` 小晴的床／`loc_room_xiaoqing` | (1,1)；[(1,0),(1,1)] | [(0,1)] | `aff_sleep_xiaoqing`；睡一下；120 ticks；cap 1；`{energy:-35}`；requires —；produces —；`interruptible:false`；`sleep` |
| `obj_desk_xiaoqing` 小晴的畫桌／`loc_room_xiaoqing` | (2,2)；[(2,2)] | [(3,2)] | `aff_work_xiaoqing`；畫稿；45；cap 1；`{energy:6,fun:-12}`；—；—；true；`work_desk` |
| `obj_bed_azhe` 阿哲的床／`loc_room_azhe` | (6,1)；[(6,0),(6,1)] | [(5,1)] | `aff_sleep_azhe`；睡一下；120；cap 1；`{energy:-35}`；—；—；false；`sleep` |
| `obj_desk_azhe` 阿哲的電腦桌／`loc_room_azhe` | (7,2)；[(7,2)] | [(8,2)] | `aff_work_azhe`；寫程式；45；cap 1；`{energy:6,fun:-12}`；—；—；true；`work_desk` |
| `obj_bed_wenwen` 文文的床／`loc_room_wenwen` | (11,1)；[(11,0),(11,1)] | [(10,1)] | `aff_sleep_wenwen`；睡一下；120；cap 1；`{energy:-35}`；—；—；false；`sleep` |
| `obj_desk_wenwen` 文文的閱讀桌／`loc_room_wenwen` | (13,2)；[(13,2)] | [(14,2)] | `aff_work_wenwen`；讀論文；45；cap 1；`{energy:6,fun:-12}`；—；—；true；`work_desk` |
| `obj_bath_sink` 洗手台／`loc_bathroom` | (17,1)；[(17,1)] | [(18,1)] | `aff_wash`；梳洗；8；cap 1；`{energy:-4}`；—；—；true；`wash` |
| `obj_entry_bench` 穿鞋椅／`loc_genkan` | (2,9)；[(2,9)] | [(1,9),(3,9)] | `aff_sit_entry`；坐著換鞋；10；cap 2；`{energy:-3,social:-3}`；—；—；true；`sit` |
| `obj_fridge` 冰箱／`loc_kitchen` | (5,9)；[(5,9)] | [(6,9)] | `aff_get_snack`；拿點心；2；cap 1；`{hunger:-15}`；—；—；true；`open_fridge` |
| `obj_stove` 瓦斯爐／`loc_kitchen` | (6,10)；[(6,10)] | [(6,11)] | `aff_cook`；煮東西；15；cap 1；`{hunger:-40,fun:-5}`；—；—；true；`cook` |
| `obj_dining_table` 餐桌／`loc_kitchen` | (8,10)；[(8,10)] | [(7,10),(9,10),(8,9),(8,11)] | `aff_share_table`；一起吃東西；20；cap 4；`{hunger:-20,social:-12}`；—；—；true；`sit` |
| `obj_sofa` 沙發／`loc_living` | (15,10)；[(15,10)] | [(14,10),(16,10),(15,9)] | `aff_sit`；坐著休息；20；cap 3；`{energy:-10}`；—；—；true；`sit` |
| `obj_tv` 電視／`loc_living` | **(16,11)**；[(16,11)] | [(15,11),(16,10),(17,11)] | `aff_watch_tv`；看電視；30；cap 3；`{fun:-30}`；—；—；true；`watch_screen` |
| `obj_rain_window` 落地雨窗／`loc_living` | **(18,9)**；[(18,9)] | [(17,9),(19,9)] | `aff_watch_rain`；靠窗看雨；12；cap 2；`{social:-4,fun:-8}`；—；—；true；`idle` |

`obj_tv` 由共識討論稿的 (18,9) 移到 (16,11)，`obj_rain_window` 改用 (18,9)。沙發朝南、電視朝北，兩者與地毯、茶几都沿格線正交排列；三個 `aff_watch_tv` 席位位於螢幕前方／兩側，且與沙發形成清楚對視軸。南側實體雨窗仍跨格線外 `x=12–19`，anchor 只用來提供互動 range。

### 容量鄰格證明

載入器從 `(0,5)` 走廊起點做 4-neighbour BFS。對每個物件按上表順序測 seat `i`，測試時把 `seat[0..i-1]` 加入動態 blocked；23/23 席位都仍可達。這證明的是「指定 N 個角色依序到位」而非宣稱整個長跑模擬永不死鎖；門口被角色站住仍可能暫時 `NO_PATH`，須另做長跑觀察。

## 動畫 key

`animation-registry.ts` 在內容驗證前加入以下三個 key；未登錄仍須拒載。

| key | P | 視覺描述 |
|---|---|---|
| `sleep` | P1 | 角色平躺貼合床向，身體只有一次就位；睡眠期間不做呼吸循環。整段 affordance `interruptible:false`。完成後回 idle。 |
| `work_desk` | P1 | 角色面向桌面，手／前臂小幅操作；依 `object_id` 換 owner prop：小晴的畫筆在繪圖板上往返 **8 px**，阿哲的手在鍵盤左右位移 **6 px** 且螢幕由 `occupied_by` 點亮，文文的論文頁角翻動 **7 px**。不得只換靜態桌面。 |
| `wash` | P1 | 角色面向洗手台，雙手向水槽靠近 6 px、停留、回位；不新增水花粒子。 |

既有 `cook`、`open_fridge`、`sit`、`watch_screen`、`talk_gesture`、`walk`、`idle` 保留。若 4× 盲測無法從 owner prop 判斷畫稿／打字／讀論文，新增 `draw`、`type_keyboard`、`read` 三姿勢並升為 P1，不以文字標籤補救。

## 裝飾層

### 固定 layer order

從後到前只能是：

```text
floor → wall shadow → furniture → decor → life traces →
lamp pools / dim overlay → characters → focus marker → DOM bubbles
```

- `floor` 至 `decor` 是靜態快取候選；不把角色、occupied 狀態、focus marker 或 DOM bubble 烘進快取。
- `life traces` 依事件前綴／state 切換離散圖元；不使用 `Math.random`。
- `lamp pools / dim overlay` 的幾何固定，只改可見性／alpha；不使用 blur、glow 或動態光 shader。
- DOM bubble 永遠在 Pixi canvas 上方，以世界座標轉百分比定位；最多兩行、`overflow-wrap:anywhere`、`line-break:strict`，全文留在事件紀錄。

### 每房 decor（tile + tile 內 px offset）

offset 以該 tile 左上角為 `(0,0)`，P1 參考 tile 為 36 px；實際渲染按目前 tile 尺寸等比縮放。

| 房間 | decor_id／內容 | tile；offset px；size px |
|---|---|---|
| 小晴房 | `dec_xq_pinned_drawing` 釘牆畫、`dec_xq_color_swatches` 色票、`dec_xq_cable` 垂地充電線 | (0,0);(8,6);20×14 ／ (3,1);(3,9);24×18 ／ (3,3);(4,2);25×16 |
| 阿哲房 | `dec_az_books` 排齊書、`dec_az_controller` 控制器、`dec_az_cables` 線材束 | (5,3);(5,6);25×16 ／ (8,1);(7,9);18×10 ／ (8,3);(5,4);22×17 |
| 文文房 | `dec_ww_plant_tall` 高植物、`dec_ww_plant_small` 小植物、`dec_ww_papers` 論文堆 | (14,0);(9,4);18×27 ／ (10,3);(8,8);16×18 ／ (12,3);(3,7);26×15 |
| 浴室 | `dec_bath_mat` 濕腳墊、`dec_bath_towel` 毛巾 | (18,3);(2,9);30×18 ／ (19,0);(6,5);20×16 |
| 走廊 | `dec_hall_runner` 長跑毯、`dec_hall_shoe_console` 鞋櫃、`dec_hall_laundry_basket` 洗衣籃、`dec_hall_photo_left/right` 北牆相片 | (0,5);(16,13);688×46 ／ (0,5);(29,27);43×22 ／ (18,5);(2,25);40×27 ／ (9,4);(10,8);19×15 ＋ (10,4);(3,8);19×15 |
| 玄關 | `dec_genkan_shoes` 鞋列、`dec_genkan_rack` 傘架 | (0,10);(5,8);26×18 ／ (3,11);(7,4);18×28 |
| 廚房 | `dec_kitchen_spices` 調味罐、`dec_kitchen_towel` 抹布 | (10,8);(4,8);26×14 ／ (10,11);(6,8);20×18 |
| 客廳 | `dec_living_rug` 地毯、`dec_living_coffee_table` 茶几、`dec_living_blanket` 毯子、`dec_living_remote` 遙控器、`dec_living_cup` 杯子 | (13,9);(12,5);152×86 ／ (14,10);(20,26);56×19 ／ (15,9);(18,32);24×14 ／ (15,10);(21,31);13×5 ／ (14,10);(30,35);11×11 |

各房凌亂度靠構圖而非亂數：小晴是稿紙與線材向工作區外溢；阿哲床整齊、書本對齊但電子線集中；文文植物與論文堆留有生活感；浴室只留腳墊與毛巾；走廊用長跑毯、玄關門旁鞋櫃、洗衣籃及北牆相片承接共居生活，雨天另顯示玄關到廚房的濕腳印；玄關鞋尖方向不完全一致；廚房由完成事件增加碗盤；客廳靠毯子、杯子、遙控器形成使用痕跡。

## 燈光狀態

### 時段判定

令 `m = sim_tick % 1440`：

- 白天 `day`：`360 ≤ m < 1020`（06:00–16:59）。
- 傍晚 `dusk`：`1020 ≤ m < 1140`（17:00–18:59）。
- 夜 `night`：`1140 ≤ m < 1380`（19:00–22:59）。
- 深夜 `late_night`：`1380 ≤ m < 1440` 或 `0 ≤ m < 360`（23:00–05:59）。

天氣分兩類：`rain` 包含 `rain|storm`；`clear` 包含其餘 schema weather 值。色彩只用 `visual-directions.md` 已定 token；場景材質色不借作系統狀態色。

| 時段 | 天氣 | window color／opacity | ambient tint／opacity | lamp multiplier | 靜態雨紋 |
|---|---|---|---|---:|---|
| 白天 | clear | `--color-info #8CAFE0`／.88 | `#8CAFE0`／.04 | 0 | 關 |
| 白天 | rain | `#8CAFE0`／.82 | `#8CAFE0`／.06 | 0 | 開 |
| 傍晚 | clear | `#8CAFE0`／.58 | `#596D80`／.08 | .70 | 關 |
| 傍晚 | rain | `#8CAFE0`／.68 | `#596D80`／.10 | .85 | 開 |
| 夜 | clear | `--color-surface-deep #1B1F22`／.72 | `#171A1D`／.12 | 1 | 關 |
| 夜 | rain | `#8CAFE0`／.82 | `#171A1D`／.12 | 1 | 開 |
| 深夜 | clear | `#1B1F22`／.90 | `#171A1D`／.36 | .65 | 關 |
| 深夜 | rain | `#8CAFE0`／.34 | `#171A1D`／.40 | .70 | 開 |

地板取樣目標以 CIELAB L* 驗證：白天非焦點 55–65、傍晚 40–48、雨夜 25–32；同一狀態中廚房焦點必須最亮。非焦點合成仍使用 0.625 RGB 乘數，不能以三個時段共用同一層淡色遮罩取代。白天由南窗向室內投兩道 13% 白色日光帶且所有燈池關閉；傍晚開始出現暖燈；雨夜由暖燈池承擔主要照明，南側窗維持冷藍靜態雨紋。

### 每房 lamp pool

燈池中心是 tile 加 tile 內 offset；半徑為 P1 36 px tile 基準的 `(rx,ry)`。幾何固定、硬邊，不 blur。

| lamp_id／房間 | 中心 tile+offset | radius px | 色／最大 opacity | 額外條件 |
|---|---|---:|---|---|
| `lamp_xq` 小晴房 | (2,2)+(18,18) | 58×48 | `#E4B761`／.28 | `obj_desk_xiaoqing.occupied_by` 非空才亮滿 |
| `lamp_az` 阿哲房 | (7,2)+(18,18) | 58×48 | `#E4B761`／.28 | `obj_desk_azhe.occupied_by` 非空才亮滿 |
| `lamp_ww` 文文房 | (13,2)+(18,18) | 62×48 | `#E4B761`／.28 | `obj_desk_wenwen.occupied_by` 非空才亮滿 |
| `lamp_bath` 浴室 | (18,1)+(18,18) | 56×50 | `#F1EEE8`／.20 | 房間為 focus 或有人時亮 |
| `lamp_hall` 走廊 | (10,5)+(0,18) | 210×38 | `#E4B761`／.16 | 傍晚後常駐低燈 |
| `lamp_genkan` 玄關 | (2,9)+(18,18) | 58×52 | `#E4B761`／.20 | 傍晚後常駐低燈 |
| `lamp_kitchen` 廚房 | (7,9)+(18,18) | 86×62 | `#E4B761`／.32 | focus 時主燈 |
| `lamp_living` 客廳 | (15,10)+(18,18) | 112×66 | `#E4B761`／.26 | focus 或 occupied sofa/TV 時亮 |

最終 alpha = `max_opacity × lamp_multiplier × occupancy/focus multiplier`，clamp 0..1。focus room multiplier=1；非 focus room 的所有像素在合成後乘以 luminance 0.625。不可把「overlay alpha=.375」誤當精確亮度；實作以容器 RGB 乘數或等效、經像素測試可量得 62.5% 的合成方式完成。

### Focus 規則

1. 同一 committed event 最多一個 focus；來源優先序是事件明列 object／location → actor 所在 location → 保留上一 focus。
2. 非 focus 固定 62.5% luminance，不壓黑；角色對其腳下地板對比至少 3:1。
3. 切換 180 ms，僅 transition `alpha`／`tint`；`prefers-reduced-motion:reduce` 為 0 ms。
4. focus 最快 1000 ms 才可變一次；短於此窗口的事件保留上一 focus，不閃動搶焦。
5. Pixi display object/ref 直接更新；不得為每幀 alpha 寫 React state。
6. `power_off` 不在 P1：現行引擎未套用 `sets_flag`，不得用模板存在就假裝停電。

## 生活痕跡規則

事件次數 reducer：先取回放當下 `CommittedEvent[]` 前綴；只看 `type=action_completed`；以其 `cause_event_ids` 回接 `type=action_started`，確認 `payload.affordance_id`；若 started action 曾有相同 `started_event_id` 對應的 `action_interrupted`，不計。`aff_cook` 計數 clamp 0..3。

| trace | 房間 | data source | states | visual |
|---|---|---|---|---|
| 小晴桌燈 | 小晴房 | `ObjectState(obj_desk_xiaoqing).occupied_by` | empty／nonempty | 滅／`#E4B761` 暖桌燈 |
| 阿哲螢幕 | 阿哲房 | `ObjectState(obj_desk_azhe).occupied_by` | empty／nonempty | 深屏／`#8CAFE0` 亮屏 |
| 文文翻頁 | 文文房 | `ObjectState(obj_desk_wenwen).occupied_by` | empty／nonempty | 論文疊起／攤開且頁角移 7 px |
| TV 螢幕 | 客廳 | `ObjectState(obj_tv).occupied_by` | empty／nonempty | 深屏／`#8CAFE0` 低亮畫面 |
| 濕雨傘 | 玄關或 holder 所在處 | `ItemState(itm_umbrella).holder` | location genkan／character／object／consumed | 傘架濕傘／角色手上／物件上／隱藏 |
| 布丁 | 冰箱、角色、餐桌或其他 holder | `ItemState(itm_pudding).holder` | object fridge／character／object table／location／consumed | 冰箱開門時可見／手持／桌上／地點／隱藏 |
| 玄關水痕 | 玄關 | `environment.weather` | rain|storm／other | 三段冷藍水痕／隱藏 |
| 走廊濕腳印 | 走廊 | `environment.weather` | rain|storm／other | 玄關門到廚房門的冷藍足跡／隱藏 |
| 雨窗雨紋 | 客廳 | `environment.weather` | rain|storm／other | `#8CAFE0` 靜態雨紋／清玻璃 |
| 雨窗時色 | 客廳 | `sim_tick % 1440` | day／dusk／night／late_night | 依燈光表 window color |
| 完成烹飪碗盤 | 廚房 | completed-event count：`action_completed.cause_event_ids → action_started.payload.affordance_id=aff_cook`，排除 interrupted | 0／1／2／≥3 | 無／一碗／碗＋盤／三件疊放 |

所有 trace 是純視覺投影：同一 WorldState＋同一事件前綴必須產生同一結果；不得使用當地時間、亂數、未提交提案或 DOM 留存狀態。

## `scene-art.v1.json` 格式

以下介面是完整 P1 格式；實作使用 JSON Schema 或等價 runtime parser，`additionalProperties:false` 套用到每一層。`HexColor` 必須是 6 位大寫或小寫 hex；載入後可正規化成大寫。

```ts
type HexColor = `#${string}`;
type Facing = "north" | "east" | "south" | "west" |
  "north_west" | "north_east" | "south_west" | "south_east";
type Layer = "floor" | "wall_shadow" | "furniture" | "decor" |
  "life_traces" | "lamp_pools_dim_overlay" | "characters" |
  "focus_marker" | "dom_bubbles";
type Position = { readonly x: number; readonly y: number };
type PixelPoint = { readonly x: number; readonly y: number };
type PixelSize = { readonly w: number; readonly h: number };

interface SceneArtV1 {
  readonly schema_version: "scene-art.v1";
  readonly scene_id: string;
  readonly content_version: string;
  readonly grid: {
    readonly width: number;
    readonly height: number;
    readonly tile_size_reference_px: number;
    readonly outer_wall_margin_px: number;
  };
  readonly palette: Readonly<Record<
    "page" | "surface" | "surface_raised" | "surface_deep" |
    "ink" | "ink_muted" | "accent" | "info" | "warning" |
    "border" | "focus" | "xiaoqing" | "azhe" | "wenwen",
    HexColor
  >>;
  readonly layers: readonly Layer[];
  readonly walls: {
    readonly fill_color: HexColor;
    readonly edge_color: HexColor;
    readonly shadow_color: HexColor;
    readonly shadow_offset_px: PixelPoint;
    readonly interior_render: {
      readonly slab_thickness_ratio: 0.3778;
      readonly slab_alignment: "centered";
      readonly tile_remainder: "adjoining_floor_shadow";
      readonly floor_shadow_black_mix: 0.48;
    };
    readonly outer: readonly {
      readonly side: "north" | "east" | "south" | "west";
      readonly start: number;
      readonly end: number;
      readonly thickness_px: number;
    }[];
    readonly interior_tiles: readonly Position[];
  };
  readonly doors: readonly {
    readonly door_id: string;
    readonly tile: Position;
    readonly connects: readonly [string, string];
    readonly orientation: "north_south" | "east_west";
    readonly style: "wood" | "frosted" | "open_frame" | "front_door";
  }[];
  readonly door_render: {
    readonly tile_fill: "darker_adjoining_floor";
    readonly threshold_strip_ratio: 0.1111;
    readonly door_leaf: "thin_line";
    readonly swing_arc: "quarter_circle";
    readonly maximum_lightness: "darker_adjoining_floor";
  };
  readonly floors: readonly {
    readonly location_id: string;
    readonly material: string;
    readonly base_color: HexColor;
    readonly line_color: HexColor;
    readonly pattern_scale_px: number;
  }[];
  readonly object_art: readonly {
    readonly object_id: string;
    readonly visual_key: string;
    readonly facing: Facing;
    readonly footprint_tiles: readonly Position[];
    readonly stand_tiles: readonly Position[];
  }[];
  readonly decor: readonly {
    readonly decor_id: string;
    readonly location_id: string;
    readonly kind: string;
    readonly tile: Position;
    readonly offset_px: PixelPoint;
    readonly size_px: PixelSize;
    readonly layer: "furniture" | "decor" | "life_traces";
  }[];
  readonly lamps: readonly {
    readonly lamp_id: string;
    readonly location_id: string;
    readonly center_tile: Position;
    readonly offset_px: PixelPoint;
    readonly radius_px: { readonly x: number; readonly y: number };
    readonly color: HexColor;
    readonly max_opacity: number;
    readonly occupied_by_object_id?: string;
  }[];
  readonly window: {
    readonly object_id: string;
    readonly edge: "north" | "east" | "south" | "west";
    readonly tile_span: { readonly from: Position; readonly to: Position };
    readonly frame_color: HexColor;
    readonly rain_color: HexColor;
    readonly rain_streaks_static: boolean;
    readonly rain_streaks_default_animated: boolean;
    readonly daylight_wash: {
      readonly edge: "south";
      readonly opacity: 0.13;
      readonly states: readonly ["day"];
    };
  };
  readonly lighting: {
    readonly time_bands: readonly {
      readonly band: "day" | "dusk" | "night" | "late_night";
      readonly start_minute: number;
      readonly end_minute: number;
    }[];
    readonly states: readonly {
      readonly band: "day" | "dusk" | "night" | "late_night";
      readonly weather: "clear" | "rain";
      readonly window_color: HexColor;
      readonly window_opacity: number;
      readonly ambient_tint: HexColor;
      readonly ambient_opacity: number;
      readonly lamp_multiplier: number;
      readonly rain_streaks: boolean;
      readonly non_focus_floor_lstar_target?: readonly [number, number];
    }[];
    readonly focus: {
      readonly max_focuses: 1;
      readonly non_focus_luminance: 0.625;
      readonly fade_ms: 180;
      readonly reduced_motion_fade_ms: 0;
      readonly minimum_change_interval_ms: 1000;
      readonly short_event_policy: "retain_previous_focus";
      readonly character_floor_contrast_min: 3;
    };
  };
  readonly traces: readonly SceneTrace[];
}

type SceneTraceSource =
  | { readonly kind: "object_occupied_by"; readonly object_id: string }
  | { readonly kind: "item_holder"; readonly item_id: string }
  | { readonly kind: "environment_weather" }
  | { readonly kind: "sim_tick_band" }
  | {
      readonly kind: "completed_affordance_count";
      readonly affordance_id: string;
      readonly join: "action_completed.cause_event_ids_to_action_started.affordance_id";
      readonly exclude_interrupted: true;
      readonly clamp_max: number;
    };

interface SceneTrace {
  readonly trace_id: string;
  readonly location_id: string;
  readonly kind: string;
  readonly tile: Position;
  readonly offset_px: PixelPoint;
  readonly source: SceneTraceSource;
  readonly states: readonly {
    readonly when: string;
    readonly visual: string;
  }[];
}
```

### 載入時 validator（任一失敗即拒載）

1. 先做結構驗證：型別、required、enum、`additionalProperties:false`、有限數值、opacity 0..1、正數尺寸；不得只 TypeScript cast。
2. `scene_id`、`content_version`、grid width／height 必須與 WorldConfig 完全相同；版本找不到對應 scene-art 時拒載。
3. 所有位置須為整數且在 20×12 內；`window.tile_span` 可位於邊界線 `y=12`，不可超出 x=0..19。
4. `door_id`、`decor_id`、`lamp_id`、`trace_id`、`object_art.object_id` 各自唯一；每個 ref 指向存在的 location／object／item／affordance。
5. 八個 WorldConfig location 的 bounds 全在 grid 內，bounds 面積各 ≤40；每個 tile 最多屬於一個 location；每個 wall tile 不屬於任何 location。
6. scene-art 恰有每個 location 一筆 floor、每個 WorldConfig object 一筆 object_art，不多不少。
7. 每個 object anchor 必須在自己的 footprint；所有 footprint tile 在自己的 location、彼此不重疊、不可與 wall 重疊，且 `footprint ⊆ blocked_tiles`。
8. 更強的一致性：`blocked_tiles === interior wall tiles ∪ all footprint tiles`，集合不得少或多；blocked／wall／footprint 內不得有重複座標。
9. 每個 affordance 的 `capacity=N`；該 object 要有 `max(all affordance capacities)` 個互異 stand tiles。每格須可走、在自己的 location、與 anchor Manhattan distance ≤1。
10. 容量席位按 JSON 順序驗證：從 `(0,5)` BFS 到第 i 格時，把前 i−1 個 seat 當成角色動態障礙；任一無路即拒載。這直接覆蓋現行 `pathToRange(...,1)` 的交互範圍。
11. 以 WorldConfig blocked tiles 做 4-neighbour BFS，所有 walkable tile 必須從 `(0,5)` 可達；本版期望 172/172。
12. 每扇門 tile 必須 walkable 且由 `(0,5)` 可達。室內門的四鄰格必須至少各有一格屬於兩端 location；`d_front` 必須在 grid 邊界並有一端為 `outside`。
13. `connects_to` 只能引用存在 location、不得自連、必須雙向；每個室內 door 的兩端也必須出現在雙方 `connects_to`。
14. `layers` 必須與本規格九層順序逐項相同；decor 的 layer 只能出現在其宣告層。
15. 四個 time band 對 `[0,1440)` 必須不重疊且無缺口（跨午夜 band 依 start>end 解讀）；八個 `band×weather` state 必須一組一筆。
16. 所有色值符合 `^#[0-9A-Fa-f]{6}$`；lighting 內的系統色必須等於 scene-art palette，而 palette 必須等於 `visual-directions.md` token 值。
17. 每個 trace 至少兩個 state；`completed_affordance_count` 只接受固定 join 字串、`exclude_interrupted:true`、正整數 clamp；不得接受任意可執行 expression。
18. `rain_streaks_default_animated` 在 P1 必須為 false；若 true，除非已帶有效能驗收旗標，否則拒載。

## schema 需要的變更

P1：**無**。`WorldConfig` 只使用既有 `cog.v1` 欄位；牆、門、footprint、stand tiles、材質、燈光、窗與 traces 全在前端 `scene-art.v1.json`。不得把這些欄位塞入 `WorldConfig`，因其各層 `additionalProperties:false`。

P2 也不必為既有 `ObjectState.flags` 改 schema，但需要引擎新增「affordance 完成 → 寫 flags」的權威規則。停電需要引擎真正消費既有 `sets_flag`；兩者是行為實作，不是 contract 欄位新增。

## 改動分層（檔案級工作清單）

| 層／檔案 | P | 精確工作 |
|---|---|---|
| 內容包 WorldConfig JSON；built-in 對應 `packages/engine/src/sample.ts` | P1 | 以 `world_config.proposed.json` 取代 apt3.1 地圖：20×12、68 blocked、8 locations、14 objects、apt4.0；保留 rules／items／time／opening／relationships／event deck，只把 `env_package_arrives.location_id` 改 `loc_genkan`。built-in 初始角色位置另選三個 walkable、各自房內的 tile，不能沿用舊 16×10 座標。 |
| 新 `apps/web/src/scene-art.v1.json`（或內容包同名檔） | P1 | 使用 `scene-art.proposed.json`；以 `scene_id+content_version` 尋址。 |
| 新 `apps/web/src/scene-art.ts` | P1 | 定義上述介面、runtime parser、18 條跨資料 validator、trace 純 reducer；失敗丟可本地化錯誤並阻止建立／載入遊戲。 |
| `packages/engine/src/*.ts` | P1 | **不改**。本版每 location ≤40；現行 A* 可用。 |
| `packages/engine/src/validation.ts` | P2/條件式 | 只有未來 location >40 時，把 `pathToLocation` 多次 A* 改多目標 BFS；P1 不先做。 |
| `packages/engine/src/apply.ts`、`advance.ts` | P2 | affordance 完成寫 `ObjectState.flags`；套用環境事件 `sets_flag`。P1 不偽造。 |
| `apps/web/src/animation-registry.ts` | P1 | registry 加 `sleep`、`work_desk`、`wash`；保留未知 key 拒載。 |
| `apps/web/src/scene.tsx` | P1 | 用 scene-art 畫 floor/wall/furniture/decor/traces/lamps/window；角色改 silhouette；靜態層快取 1–2 RenderTextures；角色移動與 180 ms focus fade 直接改 Pixi ref，刪除 `useTick → setRendered`。bubble 改 DOM overlay。 |
| `apps/web/src/app.tsx` | P1 | `ApartmentScene` 除 positions 外，傳入與當前播放前綴同 committed seq 的 `simTick`、`objects`、`items`、`environment`、event prefix、focus event；不得把最新 server state 與較舊 replay prefix 混用。 |
| `apps/web/src/player.ts`／`replay.ts` | P1 | 擴充顯示投影：從初始 state＋event prefix 產生 replay 當下的物品 holder、object occupancy、environment、sim tick；trace reducer只讀這份 projection。每次 play/seek 原子更新同一 snapshot。 |
| `apps/web/src/styles.css` | P1 | 改用 `visual-directions.md` 深灰藍 token 與 stage-first 版面；DOM bubble／focus outline／reduced-motion。沿用單一 CSS custom property 系統，不新增另一套 styling system。 |
| 雨動畫資產／ticker | P2 | 預設關閉；三項效能門檻都過才載入。 |

## 角色可讀性

- 720 px 寬舞台的 grid 寬約 720 px，每 tile 約 36 px；角色身體可見 bounding box 至少 32 px（≥0.89 tile），外輪廓 2 px。1440 頁面內舞台放大時等比放大。
- 兩人站在相鄰 tile 時，各自 silhouette 不得跨越 tile 中線，最近輪廓仍留 ≥4 px；不得靠縮小其中一人達成。
- 三人最大寬／髮型突出量至少相差 4 px，且衣著下緣形狀不同：
  - **小晴**：32 px 身體、外擴連帽／寬袖、短波浪髮左側多 4 px、下緣不對稱；低飽和玫瑰 `#D78391`。
  - **阿哲**：36 px 方肩外套、短方塊髮、雙腿較直，整體最寬；低飽和藍 `#6EA4D0`。
  - **文文**：32 px 上身＋向右延伸 8 px 的長髮／側馬尾、A 字下緣、閱讀時手前伸；低飽和綠 `#87B98B`。
- 角色與地板的 luminance contrast ≥3:1；顏色只輔助，不作唯一辨識方式。
- 姓名只有 hover、鍵盤 focus、選取或事件 focus 時顯示；同一時間一般只有 focus 角色有姓名。隱藏姓名後仍須辨識誰／房間／動作。

## 效能預算

1. floor＋wall shadow＋furniture＋decor 合成 1–2 張 `RenderTexture`，或等價 `cacheAsTexture`；scene-art／內容版本變更才重建。
2. 動態 Pixi `Graphics` ≤30（角色、occupied prop、trace、lamp/focus 合計）；超過須合併同層批次。
3. 每幀動態 draw calls ≤20，以 Pixi dev profiler／Spector 類工具量測；DOM bubbles 不計 Pixi draw call。
4. 無 React state per frame；ticker 只改 Pixi ref/display object。React state 只在 committed event、播放控制或 resize 等離散邊界更新。
5. 背景分頁、暫停時停 ticker；reduced-motion 不跑 focus tween，也不載雨動畫。
6. renderer 隨容器縮放但限制 resolution；不因 dock／rail 切換重建場景或改角色世界尺寸。

## 驗收檢查

1. **JSON parse（script）**：`python map/_check/check_map.py` 能解析兩份 JSON，無例外。
2. **cog.v1 schema（script）**：以官方 schema 的 `#/$defs/WorldConfig` 驗 `world_config.proposed.json`，0 error；content version 是 apt4.0，package event 在 `loc_genkan`。
3. **blocked derivation（script）**：51 walls、17 footprints、聯集 68；WorldConfig blocked 恰等於聯集，無重複、越界或未解釋格。
4. **全圖可達（script）**：從 `(0,5)` 4-neighbour BFS 得 172/172 walkable；任何差值失敗。
5. **location（script）**：8 個 bounds 皆在 grid、面積 ≤40、互不重疊；51 wall tiles 都不落在 location。
6. **door（script）**：10/10 door tiles walkable、可達、端點存在；室內門各鄰接兩端 location，前門鄰接玄關與外界。
7. **capacity seats（script）**：14 objects 的 23 seats 逐格檢查 distinct／walkable／range-1／in-location；前席占用後後席仍可達。容量與 seat 數不符即失敗。
8. **contract 欄位（script）**：14 objects／14 affordances 均符合 id pattern、duration、capacity、NeedEffects；只出現四種 NeedEffects key；三個 sleep 為 false，其餘明列 true。
9. **registry（unit）**：載入 apt4.0 不報 missing animation；移除任一 `sleep|work_desk|wash` 後測試應拒載並列出 key。
10. **未知 scene-art（unit）**：逐類注入未知欄位、錯色值、越界 tile、錯版本、footprint 未 blocked、門 blocked、capacity 少 seat；每個 case 都是 hard failure，不得只 `console.warn`。
11. **TV 視線（manual，1440 與 720 stage）**：沙發朝東南、TV 朝西北，三個 watch seat 都看得到螢幕且不落牆／家具；雨窗仍沿南牆可辨。
12. **生活痕跡 state table（unit）**：逐一餵 occupied、holder、weather、四時段、0–4 次 cook；畫面 state 精確匹配表格，第四次仍 clamp 3。
13. **完成事件計數（unit）**：建立一筆完成、一次中斷、一筆無 cause 的 `aff_cook`；只完成且能回接 started 的一筆計數。
14. **回放重建（scripted browser）**：同一 save 從頭逐 event prefix 記錄 trace state hash；seek 到相同 seq 及重新載入後 hash 必須相同，且零模型呼叫。
15. **燈光矩陣（visual regression）**：8 個時段×天氣 fixture 截圖；window 色／雨紋／lamp multiplier 符合表；同 event 僅一 focus。
16. **focus 節流（fake timer）**：1000 ms 內連續三個短事件只保留第一 focus；滿 1000 ms 才切；正常 180 ms，reduced-motion 0 ms。
17. **對比（script／取樣）**：三角色在各房地板、focus 與 62.5% 非 focus 下皆 ≥3:1；姓名關閉仍不影響可見輪廓。
18. **4× 無姓名盲測（manual，TODO）**：至少 10 位未參與設計者，每人看 30 個隨機 1 秒片段（10 個／角色，含走路、桌前、共享物件）。四輪都必須取樣 `(15,7)` 門口對向穿越、同方向連續數格疊行，以及兩角色短暫重疊的那一刻；問題固定為「誰／哪一房／在做什麼」。每輪的「誰」「哪一房」「在做什麼」各維正確率及三者全對率都須 ≥90%。四輪為 720 px stage@1×、720 px stage@4×、1440 px page@1×、1440 px page@4×；**任一輪任一門檻 <90% 就回退 16×10**，先重做版面，不以常駐姓名補救。
19. **長跑死鎖（scripted browser + log）**：固定 seed，0.5×／1×／4× 各跑 30 分鐘模擬時間，另跑 8 小時 headless；統計 `NO_PATH`、action_interrupted、同一角色連續 3 次同門失敗。接受門檻：無永久停滯（所有 active 角色 30 simulated minutes 內至少完成或開始一次 action），同一門連續 3 次失敗為 0；任何永久停滯阻擋 P1。
20. **30 分鐘觀看效能（manual）**：中階筆電、1440 page、4×；動態 Graphics≤30、draw calls≤20、無逐幀 React commit。切背景後 ticker 停，回前景不自動暴衝。
21. **reduced-motion（manual）**：作業系統開啟減少動態；focus 瞬切、無 prop loop／雨動畫，角色路徑仍以必要位置更新且資訊完整。
22. **版面（browser）**：1440 viewport 無水平 overflow；scene 是首屏最大、最亮元素；控制帶低對比、右側摘要 304 px，三個燈光按鈕文字精確為「白天」「傍晚」「雨夜」。

## 規格自行決定的細節

1. 三張床各採 1×2 footprint，向北多占一格；其餘家具採單格碰撞 footprint、以 scene-art 幾何在格內畫出辨識度。因此共識的 175 anchor-only walkable 更新為 172 個實際 walkable。
2. `obj_tv` 移到 (16,11)，`obj_rain_window` 互換到 (18,9)，使沙發與 TV 成對視軸，watch seats 成可觀看弧；南牆雨窗的視覺跨度不變。
3. 新物件／affordance id、label、duration、effects 與完整 interruptible 值由本規格固定；沒有 affordance 需要或產生 item template。
4. 四時段×晴雨的精確 opacity、lamp pool 中心／半徑與 occupied 條件由本規格固定；顏色沿用已定 token。
5. scene-art runtime 格式、hard-fail validator、容量順序的固定 BFS 起點 `(0,5)` 由本規格固定。
6. 靜態 decor 的 tile、px offset、size 與各房凌亂構圖由本規格固定。
7. 盲測樣本數定為每輪 10 人×30 片段，共四輪；長跑門檻定為 active 角色 30 simulated minutes 內有進展。

## 待決問題

無需工程開工前裁決。以下是驗收結果才會觸發的既定分支，不是開放設計題：

- 任一 4× 無姓名盲測 <90%：回退 16×10；若只是桌前動作辨識失敗，`draw`／`type_keyboard`／`read` 三姿勢同時升 P1。
- 長跑出現永久停滯或同門連續三次 `NO_PATH`：先修尋路／門口策略，再放行；不可用放寬牆碰撞解決。
- 雨動畫三項效能測試未全過：維持 P1 靜態雨紋，P2 不啟用。
