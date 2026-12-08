核心提案是把公寓改為 24×15 的「共用橫廊＋下層生活舞台」：私人房門、唯一浴室、冰箱與玄關都把角色導向同一條動線，客廳窗牆則承接雨夜主戲。

## 1. 現況診斷

`scene.tsx` 將房間畫成等質矩形、物件全是同款方塊；臥室零物件，視線沒有落點。更關鍵的是 A* 只讀 `blocked_tiles`，現有房界可任意穿越，空間無法製造擦肩、堵門或等待。`talk_to` 又要求同一 location、兩格內；沒有走廊與門洞，碰面純靠偶然。全場亮度、材質、物件狀態從第 1 到第 60 分鐘不變，觀眾必須反覆讀標籤，形成視覺疲勞。

## 2. 版面提案

座標皆為 0-based。`blocked_tiles`＝ASCII 中所有 `#`、`=`；`+` 是牆上的單格門洞，`D` 是玄關外門門洞。

| location_id | bounds `(x,y,w,h)` | 身分 |
|---|---:|---|
| `loc_room_xiaoqing` | 1,1,5,5 | 畫稿房 |
| `loc_room_azhe` | 7,1,5,5 | 書架／電子物房 |
| `loc_room_wenwen` | 13,1,5,5 | 植物／唱片房；4 人局容納折疊床 |
| `loc_bathroom` | 19,1,4,5 | 唯一浴室 |
| `loc_hall` | 1,7,22,2 | 全員必經、兩格寬避免完全死鎖 |
| `loc_genkan` | 1,10,3,4 | 包裹與濕傘舞台 |
| `loc_kitchen` | 5,10,6,4 | 唯一冰箱、餐桌 |
| `loc_living` | 12,10,11,4 | 沙發、電視、雨窗主舞台 |

```text
########################
#XXXXX#AAAAA#WWWWW#BBBB#
#XXXXX#AAAAA#WWWWW#BBBB#
#XXXXX#AAAAA#WWWWW#BBBB#
#XXXXX#AAAAA#WWWWW#BBBB#
#XXXXX#AAAAA#WWWWW#BBBB#
###+#####+#####+####+###
#HHHHHHHHHHHHHHHHHHHHHH#
#HHHHHHHHHHHHHHHHHHHHHH#
##+#####+######+########
#GGG#KKKKKK#LLLLLLLLLLL#
#GGG+KKKKKK+LLLLLLLLLLL#
#GGG#KKKKKK#LLLLLLLLLLL#
#GGG#KKKKKK#LLLLLLLLLLL#
##D###########=======###
```

`X/A/W/B/H/G/K/L` 為房間地板，`=` 為封鎖的落地雨窗。玄關—廚房—客廳另有側門，讓日常可短路，但臥室、浴室仍必經橫廊。

## 3. 各房間的互動物件

`effects` 依序僅使用 schema 既有四需求。

| object_id／名稱／tile | affordance：`id, label, ticks, cap, effects, animation_key` |
|---|---|
| `obj_bed_xiaoqing/azhe/wenwen` 床 `(2,2)/(8,2)/(14,2)` | `aff_sleep, 睡一下, 120,1,{energy:-35},sleep` **NEW** |
| `[4人局] obj_bed_flex` 折疊床 `(16,2)` | 同上；3 人局不生成 |
| `obj_desk_xiaoqing/azhe/wenwen` 書桌 `(4,4)/(10,4)/(16,4)` | `aff_work_quietly, 在桌前待著,45,1,{fun:-12,energy:6},sit` |
| `obj_bath_sink` 洗手台 `(20,2)` | `aff_wash_up, 梳洗,8,1,{energy:-4},wash` **NEW** |
| `obj_shower` 淋浴 `(22,4)` | `aff_shower, 洗澡,24,1,{energy:-18,fun:-5},shower` **NEW** |
| `obj_entry_bench` 玄關椅 `(2,12)` | `aff_wait_at_door, 坐著等,12,1,{energy:-5},sit` |
| `obj_fridge` 冰箱 `(5,11)` | `aff_get_snack, 拿點心,2,1,{hunger:-15},open_fridge` |
| `obj_stove` 瓦斯爐 `(7,12)` | `aff_cook, 煮東西,15,1,{hunger:-40,fun:-5},cook` |
| `obj_dining_table` 餐桌 `(9,11)` | `aff_eat_together, 一起吃東西,20,4,{hunger:-20,social:-12},sit` |
| `obj_sofa` 沙發 `(15,12)` | `aff_sit, 坐著休息,20,3,{energy:-10},sit` |
| `obj_tv` 電視 `(20,11)` | `aff_watch_tv, 看電視,30,4,{fun:-30},watch_screen` |

新 key 必須先加入 `ANIMATION_REGISTRY`，否則內容驗證會拒載。

## 4. 裝飾與生活痕跡

- 小晴：歪斜畫稿、繪圖板、垂地充電線；桌子被占用時亮屏。
- 阿哲：密書架、控制器、整齊床角；`power_off` 時電子指示全滅。
- 文文：植物、唱片、半滿水杯；4 人局展開折疊床。
- 浴室：濕腳墊；淋浴占用時鏡面霧化。
- 玄關：鞋向隨角色在家／離家改變；`itm_umbrella` 位於此處時顯示濕傘與水痕。
- 廚房／客廳：杯盤、遙控器、毯子；布丁依 `ItemState.holder` 出現在冰箱、手上或消失。包裹事件應改指向 `loc_genkan`。

髒碗累積需新增引擎寫入 `ObjectState.flags`；目前 affordance 只改需求，列 P2。

## 5. 燈光

18–19 時冷藍暮色、19–23 時暖燈主導、23 時後降低全屋基準亮度。各房使用硬邊靜態燈池；事件所在房為唯一主焦點，其餘壓暗。`power_off` 全滅，只留雨窗冷光與角色手持光提示。雨紋、燈池本身靜態；只有角色、作用動畫及通過測試後的低速雨可動。

## 6. 長時間觀看的變化

每次已提交事件才切焦點、房燈、占用物件與生活痕跡；物品 holder、角色房間、電視／桌面占用、時間段共同形成離散構圖變化。30–60 分鐘內場景會在「私人房—橫廊擦肩—冰箱／餐桌聚集—窗邊對話—玄關事件」間輪替，不需逐幀 React state。

## 7. MVP 取捨

- **P1**：24×15、真牆門、八區、冰箱／餐桌／浴室／玄關／窗牆、靜態雨、事件焦點、`sleep` 與 `wash`。
- **P2**：淋浴動畫、髒碗旗標、鞋位變化、第四床展收、雨動畫、房間可配置裝飾 schema。首輪可由 scene skin 依 ID 繪製，不改 `WorldConfig`。

## 8. 三點不可退讓

1. 房界必須同時是視覺牆與 `blocked_tiles`，禁止再穿牆。
2. 唯一浴室、唯一冰箱與共用橫廊必須保留，否則沒有可預期的相遇。
3. 玄關與雨窗必須是兩個明確舞台，而非邊角裝飾。

我預期工程顧問會反對格數、blocked tile 與新動畫增加；玩家顧問可能擔心瓶頸過度導演。折衷應是保留兩格寬橫廊及側門，而不是移除共享節點。

VERDICT: 以真實可阻擋的門牆和三個共享 chokepoint，將公寓從背景圖變成會主動製造生活戲的舞台。