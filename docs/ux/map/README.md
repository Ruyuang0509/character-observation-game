# 公寓地圖重設計（docs/ux/map）

試玩回饋說地圖太簡單、看久了無聊又累眼，這一組文件是三位 GPT 顧問討論後的重設計。程式由另一條工作線實作，這裡只有規格。

## 先讀哪個

1. `consensus.md`：共識與保留意見。
2. `map-spec.md`：可直接實作的規格，含格線、物件、燈光、生活痕跡、`scene-art.v1.json` 格式、改動分層與驗收檢查。
3. `world_config.proposed.json`：新地圖的 WorldConfig（apt4.0），已用 cog.v1 schema 驗過。
4. `scene-art.proposed.json`：前端美術層資料。
5. `map-mockup.html`：離線可開的單檔樣稿，右上角可切白天、傍晚、雨夜。

討論過程：`advisor-*.md`（第 0 輪提案）、`moderation-round1.md`（主持折衷）、`rebuttal-r1-*.md`（反駁輪）。`_prompts/` 是給顧問的題目，`_check/` 是檢查腳本與截圖。

## 已驗證的部分

- `world_config.proposed.json` 通過 cog.v1 `WorldConfig` schema（Python `jsonschema`）。
- 主持人另寫腳本重算：可走 172 格全部連通，區域沒有重疊，14 個物件的站位數都不少於容量。
- 樣稿在 headless Chrome 1440×900 截圖：沒有水平溢位、沒有外部資源請求、沒有主控台錯誤，三個燈光按鈕都能切換。

## 樣稿已知問題（只做了一輪修正，留給實作時處理）

- 白天模式的焦點廚房地板 L* 約 83，比其他房間（約 55–58）亮太多，有刺眼感。
- 小晴的衣服顏色在白天是深紅（L* 約 25），傍晚和雨夜變成淺粉（L* 約 88）。角色顏色不該隨時段換，實作時要固定，只靠光線疊色變化。
- 焦點角色頭上的姓名牌底色深、字也深，對比偏低。
- 浴室只有洗手台，右半邊仍空。
- 這些都是樣稿畫法的問題，不影響 `map-spec.md` 的格線、物件與規則。

## 驗收待辦

- [ ] **檢查 18：4× 無姓名盲測**。需至少 10 位未參與設計者，依 `map-spec.md` 的四種 viewport／倍率與固定片段完成「誰／哪一房／在做什麼」測試；任一維度或全對率低於 90% 就依規格回退，不能用常駐姓名補救。
- M5 的回放重建、30 分鐘三速度長跑、截圖與 8 小時 opt-in runner 位於 `tests/acceptance/src/map-m5*`；產物與仍需實機判讀的項目列在 `_check/impl/README.md`。
