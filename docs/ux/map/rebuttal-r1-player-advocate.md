C1 — **ACCEPT WITH AMENDMENT**：20×12 可接受，但 720 px 時每格 36 px，提案的 0.75 格角色僅 27 px，未達紅線。角色身體須至少 32 px（0.89 格）、外框 2 px、各自輪廓差異至少 4 px；相鄰角色仍留 4 px。4×、隱藏姓名時，觀眾須在 1 秒內以 ≥90% 正確率辨認「誰／哪房／做什麼」，否則回退 16×10。

C2 — **ACCEPT WITH AMENDMENT**：兩格 hall 與 kitchen–living 側門保留；所有 cap≥2 物件必須有相應可站鄰格，不能讓相遇設計變成 `NO_PATH` 排隊。

C3 — **ACCEPT**：`scene-art.v1.json` 正確；載入驗證須同時檢查 footprint、門可達性及 capacity-neighbour，失敗即拒載，不能只警告。

C4 — **ACCEPT WITH AMENDMENT**：可共用 `work_desk` key，但 P1 必須由 prop 清楚區分畫筆／鍵盤／翻頁，動作幅度至少 6 px；若只換靜態桌面，4× 看不出「做什麼」，三種姿勢須升回 P1。

C5 — **ACCEPT**：以 committed event history 推導 0–3 段痕跡可取代 flags。第 1 分鐘讀懂房主與雨夜；10 分鐘看見占用、燈與物品移動；30 分鐘累積碗盤、稿紙、翻頁；60 分鐘由時段與物品去向形成該局獨有畫面。回放必須完全重建。

C6 — **ACCEPT WITH AMENDMENT**：非焦點維持 60–65% luminance，但角色對地板對比至少 3:1。淡化採 160–200 ms 真實時間、reduced-motion 為 0；焦點每秒最多切一次，短事件不閃動搶焦。

VERDICT: 接受 20×12 折衷，但 27 px 角色不過關；32 px、可辨姿勢與 4× 無標籤盲測是放行條件。