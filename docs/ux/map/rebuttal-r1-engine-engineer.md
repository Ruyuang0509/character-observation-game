## Rebuttal Round 1

**B 查核：大致正確，但需兩項修正。** `pathToLocation` 確實對 bounds 每格各呼叫一次 `findPath`，但不一定跑完整張 grid；A* 到達目標即停止，open set 則每輪重排（`validation.ts:64-79`；`pathfinding.ts:21-72`）。`pathToRange(...,1)` 包含 anchor 與四鄰格，且其他角色當下位置會阻擋；然而 engine **不要求站位位於 object 所屬房間**，甚至會直接把結果標成該 `location_id`（`pathfinding.ts:75-93`；`validation.ts:50-60,288-292`）。因此「房內站位」是新驗證器必須補的約束。`weather`、environment flags、四種 Needs 均正確；目前 `event_deck/sets_flag` 根本未被 `apply/advance` 消費（schema `:51-58,123-134,399-404`）。

- **C1 — ACCEPT WITH AMENDMENT：**採 20×12、無外圈 blocked tiles；每個 location bounds 面積上限 40，加入 `pathToLocation` benchmark。超標才將 multi-goal BFS 列 P1。
- **C2 — ACCEPT WITH AMENDMENT：**兩格 hall 只降低堵塞，不能保證無死鎖；一格門被占時 reroute 仍可能 `NO_PATH`（`advance.ts:137-176`）。每個 capacity=N 物件須驗證 N 個互異、房內、可達站位，並以先前站位已占用的順序測試；大型 footprint 不得吃掉這些站位。
- **C3 — ACCEPT WITH AMENDMENT：**採版本化 `scene-art.v1.json`；載入驗證另須檢查 anchor 的 range-1 站位，因視覺 footprint 不會擴大互動範圍。
- **C4 — ACCEPT WITH AMENDMENT：**採 `sleep/work_desk/wash`。現行 `interruptible:false` 會鎖住整段，不只前半段（`apply.ts:378-386`；`validation.ts:186-188`）；P1 應明記為整段不可中斷的簡化。
- **C5 — ACCEPT WITH AMENDMENT：**可由事件史推導，但只能計算成功完成者：以 `action_completed.cause_event_ids` 回接含 `affordance_id` 的 `action_started`，排除 interrupted（`apply.ts:358-370`；`advance.ts:307-321`）。前端須把 replay 當下的 event prefix、items、environment 傳入 scene；目前只傳 positions/utterance（`scene.tsx:16-22`；`app.tsx:702-708`）。
- **C6 — ACCEPT：**以 `sim_tick % 1440` 決定時段；200ms 淡化直接改 Pixi ref，reduced-motion 時瞬切，不寫 React frame state。

VERDICT: 接受 20×12 折衷，但以 bounds 成本、房內 capacity 站位及完成事件回接作為 P1 驗收門檻。