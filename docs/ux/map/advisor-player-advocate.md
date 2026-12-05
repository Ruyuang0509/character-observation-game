## 1. 現況診斷

`scene.tsx` 將房間畫成同色矩形、物件畫成相同棕色方塊，角色則是靠顏色與姓名辨識的圓點。1 分鐘尚能理解布局；10 分鐘後只剩圓點往四個物件移動；30 分鐘開始依賴文字判斷行動；60 分鐘時空間與物件仍是同一張圖，只改變圓點位置。4× 下無法從姿勢看出誰在煮飯、休息或看電視。

大面積亮米色、等權邊框、無主次照明造成視覺疲勞；持續 lerp 又逐幀觸發 React state，掉幀時會形成惱人的抖動。`connects_to` 不限制移動，A* 只讀 `blocked_tiles`，所以角色還會穿越房間邊界，進一步破壞「家」的可信度。

## 2. 版面提案

保留 **16×10**：符合既定 16:10 舞台，也比擴至 24×15 更能在 720px 舞台保持角色輪廓。新增第六區 `loc_entry`，讓門廳具有正確位置語意。

| Location | bounds `(x,y,w,h)` | connects_to |
|---|---|---|
| `loc_room_xiaoqing` | `(0,0,4,4)` | `loc_entry` |
| `loc_room_azhe` | `(5,0,4,4)` | `loc_entry` |
| `loc_room_wenwen` | `(10,0,6,4)` | `loc_entry` |
| `loc_entry` | `(0,4,16,3)` | 三房、廚房、客廳 |
| `loc_kitchen` | `(0,7,6,3)` | `loc_entry` |
| `loc_living` | `(7,7,9,3)` | `loc_entry` |

```text
XXXX#AAAA#WWWWWW
XXXX#AAAA#WWWWWW
XXXX#AAAA#WWWWWW
XXXX#AAAA#WWWWWW
##d###d#####d###
HHHHHHHHHHHHHHHH
###d#######d####
KKKKKK#LLLLLLLLL
KKKKKK#LLLLLLLLL
KKKKKK#LLLLLLLLL
```

圖例：`X/A/W` 三人房、`H` 玄關走廊、`K` 廚房、`L` 客廳、`#` blocked wall、`d` 一格寬可通行門。固定家具所在格也列入 `blocked_tiles`，互動時停在鄰格，避免穿過床與沙發。

## 3. 各房間的互動物件

效果縮寫：H 飢餓、E 精力、S 社交、F 娛樂；負值代表舒緩需求。

| P | object_id／名稱 | tile | affordance：id／標籤／ticks／cap／effects／animation |
|---|---|---:|---|
| P1 | `obj_stove` 瓦斯爐 | 1,8 | `aff_cook`／煮東西／15／1／H-40,F-5／`cook` |
| P1 | `obj_fridge` 冰箱 | 4,8 | `aff_get_snack`／拿點心／2／1／H-15／`open_fridge` |
| P2 | `obj_sink` 水槽 | 2,9 | `aff_wash_dishes`／洗碗／12／1／E+2,F+3／`wash_dishes` **NEW** |
| P1 | `obj_sofa` 沙發 | 9,8 | `aff_sit`／坐著休息／20／3／E-10／`sit` |
| P1 | `obj_tv` 電視 | 14,8 | `aff_watch_tv`／看電視／30／3／F-30／`watch_screen` |
| P2 | `obj_coffee_table` 茶几 | 11,9 | `aff_linger`／圍桌坐坐／15／3／S-6,F-4／`sit` |
| P2 | `obj_entry_bench` 穿鞋椅 | 14,5 | `aff_sit_entry`／坐著換鞋／5／1／E-2／`sit` |
| P1 | `obj_xq_desk` 畫桌 | 1,1 | `aff_draw`／畫稿／45／1／E+8,F-20／`draw` **NEW** |
| P1 | `obj_xq_bed` 小晴的床 | 2,2 | `aff_sleep_xq`／睡覺／60／1／E-35／`sleep` **NEW** |
| P1 | `obj_az_desk` 電腦桌 | 6,1 | `aff_work`／處理工作／45／1／E+12,F+5／`type_keyboard` **NEW** |
| P1 | `obj_az_bed` 阿哲的床 | 7,2 | `aff_sleep_az`／睡覺／60／1／E-35／`sleep` **NEW** |
| P1 | `obj_ww_desk` 閱讀桌 | 11,1 | `aff_read`／讀論文／35／1／E+4,F-18／`read` **NEW** |
| P1 | `obj_ww_bed` 文文的床 | 14,2 | `aff_sleep_ww`／睡覺／60／1／E-35／`sleep` **NEW** |

睡覺設 `interruptible:false`。所有 NEW key 必須先加入 registry，否則現行驗證會拒絕內容包。

## 4. 裝飾與生活痕跡

| 房間 | 靜態痕跡 | 狀態變化與觸發 |
|---|---|---|
| 玄關 | 鞋列、傘架、水痕 | 雨傘 `ItemState` 放置後出現；雨天加水痕；`env_package_arrives` 出現包裹 |
| 廚房 | 掛鍋、磁磚、抹布 | `cook` 後盤碗增加；`wash_dishes` 後清空 |
| 客廳 | 地毯、歪靠墊、杯墊 | TV 依 `occupied_by` 亮滅；布丁放上茶几便直接畫出 |
| 小晴房 | 膠帶畫稿、顏料、皺毯 | `draw` 後稿紙增加；`sleep` 後床鋪更亂 |
| 阿哲房 | 排齊書本、充電線、收納盒 | 工作時螢幕亮；`power_off` 時全暗 |
| 文文房 | 論文堆、老電影明信片、茶杯 | 閱讀時攤開書；完成後書籤位置改變 |

累積狀態寫入既有 `ObjectState.flags`；現行引擎尚未於動作完成時更新 flags，需新增規則，但不必改 schema。

## 5. 燈光

06–16 時窗面冷光；16–22 為暖燈主時段；22–06 僅保留玄關低燈與有人活動的房燈。雨天降低窗光、增加靜態冷藍反射。每次已提交事件只亮一個主房間／物件，其餘房間壓暗但角色仍可辨。

牆面、雨紋、燈池皆靜態；只允許焦點切換的一次短淡化。`power_off` 直接切入暗態，不反覆閃爍；TV、螢幕與房燈一起熄滅。

## 6. 長時間觀看的變化

| 時間 | 玩家看見 |
|---|---|
| 1 分 | 雨窗、濕傘與各房輪廓立即交代人物和情境 |
| 10 分 | 房燈隨人物活動切換；姿勢即可辨識畫稿、打字、閱讀 |
| 30 分 | 碗盤、畫稿、攤書、床鋪留下可回想的生活軌跡 |
| 60 分 | sim time 改變窗色；物品去向與房間整潔度形成這一局獨有的畫面 |

任何房間都不做永久待機循環；只有正在互動的人與物件動，4× 合併例行提示，不製造滿場閃動。

## 7. MVP 取捨

**P1**：牆門與碰撞、角色放大約 30%、輪廓差異、十個核心物件、四個新房間動作、靜態材質、時段燈光、單一事件焦點、雨傘／布丁可見。

**P2**：水槽、茶几、穿鞋椅、累積式 flags、包裹持續狀態。雨動畫、聲音、動態陰影全部延後；雨動畫仍須預設關閉並通過 30 分鐘與 reduced-motion 測試。

## 8. 不可退讓的三點

1. 4×、不讀姓名也能辨認誰在哪裡做什麼。  
2. 每事件只有一個亮點；禁止全屋同亮、脈動、閃爍。  
3. 30 分鐘後房間必須留下行動痕跡，臥室不能再是空盒。

我預期美術顧問會嫌 16×10 與單格走廊太緊，工程顧問會反對新增 animation keys 與 flags 寫入；我願意刪減裝飾數量，但不接受以更大格線犧牲 720px／4× 的人物可讀性。本輪沿用既定 palette 與動態原則，未新增 CSS token 或修改檔案。

VERDICT: 保留 16×10，但把它從「五個色塊」重建成有門、有個性活動、有時間痕跡且在 4× 仍讀得懂的雨夜生活舞台。