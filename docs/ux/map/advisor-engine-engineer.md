## 1. 現況診斷

目前房間、物件、人物分別只有矩形、同款方塊、圓形，且 `ApartmentScene` 只接收位置與台詞，沒有時間、天氣、物件狀態；因此第 1 與第 60 分鐘幾乎同畫面（`apps/web/src/scene.tsx:24-115,147-179`）。三間臥室雖有 bounds，卻沒有物件；而模型只能互動同房 `ObjectDef.affordances`，所以也是行為空間（`packages/engine/src/sample.ts:20-43`；`context.ts:79-90`）。

## 2. 版面提案

採 **24×15＝360 tiles**，維持 16:10。A* 每步重排 open set，且前往 location 會對房內每格試路；360 格仍屬可接受上限，再大應先換 priority queue（`pathfinding.ts:21-72`；`validation.ts:64-79`）。

```text
########################
#KKKKKKKKK#HH#XXXXXXXXX#
#KKKKKKKKK#HH#XXXXXXXXX#
#KKKKKKKKK#HHdXXXXXXXXX#
#KKKKKKKKKdHH#XXXXXXXXX#
#KKKKKKKKK#HH###########
###########HH#AAAAAAAAA#
#LLLLLLLLL#HH#AAAAAAAAA#
#LLLLLLLLL#HHdAAAAAAAAA#
#LLLLLLLLLdHH#AAAAAAAAA#
#LLLLLLLLL#HH###########
#LLLLLLLLL#EE#WWWWWWWWW#
#LLLLLLLLL#EEdWWWWWWWWW#
#LLLLLLLLL#EE#WWWWWWWWW#
########################
```

`#` blocked_tiles；`d` 一格門洞；K廚房 `(1,1,9,5)`、L客廳 `(1,7,9,7)`、H走廊 `(11,1,2,10)`、E玄關 `(11,11,2,3)`、X/A/W 三房 `(14,1,9,4)/(14,6,9,4)/(14,11,9,3)`。`connects_to` 只供語意；真正碰撞必須由 `blocked_tiles` 保證（`advance.ts:49-63`）。

## 3. 各房間的互動物件

效果縮寫 H/E/S/F；負值代表滿足需求。

| object_id／名稱 | tile | affordance_id：標籤；ticks/cap；effects；animation |
|---|---:|---|
| `obj_stove` 瓦斯爐 | 3,2 | `aff_cook`：煮東西；15/1；H-40,F-5；`cook` |
| `obj_fridge` 冰箱 | 8,2 | `aff_get_snack`：拿點心；2/1；H-15；`open_fridge` |
| `obj_sofa` 沙發 | 4,10 | `aff_sit`：坐著休息；20/3；E-10；`sit` |
| `obj_tv` 電視 | 4,12 | `aff_watch_tv`：看電視；30/3；F-30；`watch_screen` |
| `obj_table` 餐桌 | 8,9 | `aff_share_table`：一起坐坐；20/3；S-8,E-3；`sit` |
| `obj_entry_bench` 穿鞋椅 | 12,12 | `aff_wait_here`：坐著等；10/2；E-3,S-3；`sit` |
| `obj_bed_xq/az/ww` 床 | 18,2／18,7／18,12 | 各 `aff_rest_*`：休息；60/1；E-35；`sleep` **NEW** |
| `obj_desk_xq/az/ww` 書桌 | 15,3／15,8／15,12 | 各 `aff_work_*`：畫圖／寫程式／讀論文；45/1；F-15,E+5；`work_desk` **NEW** |

新 key 必須先登錄，否則內容包直接拒載（`apps/web/src/animation-registry.ts:3-20`）。大型床、沙發仍只有單格 anchor；視覺 footprint 放 scene-art，佔用格同步列入 `blocked_tiles`，因 `ObjectDef` 沒有 footprint（schema `:92-101`）。

## 4. 裝飾與生活痕跡

| 房間 | 常駐 | 事件／狀態變化 |
|---|---|---|
| 玄關 | 鞋、傘架、濕痕 | `weather=rain` 顯濕痕；雨傘依 `ItemState.holder` 移動 |
| 廚房 | 杯盤、調味罐、冰箱便條 | cook 後增碗盤；布丁依 holder 消失 |
| 客廳 | 毛毯、充電線、杯子 | TV 使用時亮屏；包裹事件出現紙箱 |
| 小晴房 | 畫稿、色票、橡皮屑 | `aff_work_xq` 後換稿面 |
| 阿哲房 | 線材、馬克杯、整齊書架 | 工作時螢幕亮 |
| 文文房 | 論文、便利貼、未鋪平床 | 工作後增加翻開頁 |

靜態資料放獨立 `scene-art.v1.json`，以 `scene_id + content_version` 鍵結；不要塞入 `ObjectState.flags`。燈開、髒盤等權威狀態未來才放 flags：目前 state 只初始化空 flags，`apply` 只改 `occupied_by`，沒有 affordance→flag 機制（`state.ts:31-36`；`apply.ts:344-355`）。

## 5. 燈光

18–20 時為冷暮色、20–23 暖室內、23 後只留有人房間；雨窗冷藍固定。每房預繪一個硬邊燈池，依人物所在／目前事件離散切換；事件焦點亮一處，其餘覆暗。TV、爐火可動畫；雨紋、shader、模糊延後。`power_off` 雖有模板，`apply/advance` 尚未套用 `sets_flag`，真正停電需 engine 改動（`sample.ts:59-61`；`apply.ts:320-445`）。

## 6. 長時間觀看的變化

以 committed event、`sim_tick`、weather、holder、occupancy 驅動畫面；禁止 `Math.random`。30–60 分鐘內會有時段換色、事件焦點輪替、門／螢幕／爐火狀態、物品位置與生活痕跡累積。視覺 reducer 必須能由事件序列重建；事件已保存 path、affordance、animation（`apply.ts:358-370`），符合 seeded RNG、canonical hash 的回放邊界（`rng.ts:21-68`；`hash.ts:152-170`）。

## 7. MVP 取捨

- **P1**：24×15、版本化 scene-art、靜態雨窗／燈池、物品 holder、事件焦點、`sleep/work_desk`。
- **P1**：公寓殼與靜態 decor 合成 1–2 個 `RenderTexture`／`cacheAsTexture`；動態 Graphics 控制約 30 個、目標動態 draw calls <20。
- **P1**：改以 Pixi ref 直接更新座標；目前 ticker 每幀 `setRendered` 必須移除（`scene.tsx:80-96`）。4× 已每約 30ms 更新 React 播放狀態，不可再疊逐幀 render（`app.tsx:373-387`）。
- **P2**：動畫雨、門片碰撞、真正多格 ObjectDef、燈與髒污的 flags/state effects、`sets_flag` engine 支援。
- **P2**：通過 30 分鐘中階筆電、4×、背景分頁、reduced-motion 後才啟用環境動畫；目前尚未實測。

## 8. 三點不可退讓

1. 視覺 footprint 與 `blocked_tiles` 必須自動驗證，所有門保持可達。
2. ticker 絕不逐幀寫 React state；靜態層必須快取。
3. 所有變化由 committed state/event 決定，回放可重建。

我預期美術顧問會反對 24×15 與靜態雨的上限；玩家顧問會要求首版就能切燈、累積髒盤。但在 engine 尚不能提交 flags 前，假互動比延後更傷可信度。未改檔；未執行樣式 scanner或視覺效能測試。

VERDICT: 以24×15版本化場景美術層先做豐富但可重建的雨夜公寓，權威生活狀態與動態雨留待引擎及效能門檻完成後加入。