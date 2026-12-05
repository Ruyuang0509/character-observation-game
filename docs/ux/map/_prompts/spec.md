You are the spec writer for the 觀察屋 apartment map redesign. The design council has reached consensus. Your working directory is D:\Softwares\Claude\second brain system\workspace\cog-ux. You may write ONLY inside workspace\cog-ux\map\. NEVER modify anything under workspace\character-observation-game (read only). Do not run git.

Read first:
- map/consensus.md (BINDING: implement it exactly; where you must decide something it leaves open, decide, and list the decision in a 「規格自行決定的細節」 section)
- map/_prompts/factsheet.md, map/moderation-round1.md, map/rebuttal-r1-*.md, map/advisor-*.md
- ../character-observation-game/docs/contracts/cog-contracts.v1.schema.json, ../character-observation-game/docs/contracts/examples/07-save-snapshot.json, ../character-observation-game/apps/web/src/scene.tsx, animation-registry.ts, app.tsx, styles.css, ../character-observation-game/packages/engine/src/*.ts
- decisions/consensus.md and visual-directions.md (palette tokens, 雨夜劇場 × 公寓手記), mockups/main-observation.html (the agreed page style)

Produce four files:

1. map/map-spec.md — Traditional Chinese, implementable by another engineer without asking questions. Sections:
   - 目標與範圍（P1/P2）
   - 格線與 ASCII 圖（20×12, the consensus map verbatim, plus coordinate ruler rows/cols), full blocked_tiles list derivation rule and count, door list with ids and tiles
   - 區域表（location_id, name, bounds, connects_to, floor material, tile count ≤40）
   - 物件表：every object with object_id, name, location_id, anchor tile, visual footprint (tiles, drawn in scene-art only), stand tiles (seats) proving the capacity-neighbour rule inside its own location, affordances with ALL contract fields (affordance_id, label, duration_ticks, capacity, effects, interruptible, requires_item_tag/produces_item_template if any, animation_key). Keep existing ids (obj_stove, obj_fridge, obj_sofa, obj_tv, aff_cook, aff_get_snack, aff_sit, aff_watch_tv) so saves/tests keep meaning. The TV should face the sofa; seats for aff_watch_tv should be plausible viewing spots (you may move obj_tv's anchor within the living room if the map stays valid, and say so).
   - 動畫 key：list registry additions (sleep, work_desk, wash) and per-key visual description; work_desk per-owner prop motion ≥6 px.
   - 裝飾層：layer order (floor → wall shadow → furniture → decor → life traces → lamp pools/dim overlay → characters → focus marker → DOM bubbles), per-room decor list with tile/px positions.
   - 燈光狀態：time bands from sim_tick % 1440 (白天 06–17, 傍晚 17–19, 夜 19–23, 深夜 23–06) × weather (rain/clear), per-room lamp pools, window colour, focus rules (one focus, non-focus 62.5% luminance, 180 ms fade, 0 ms under reduced motion, max one focus change per second, contrast ≥3:1), with exact colour values from the visual-directions tokens.
   - 生活痕跡規則：a table: trace, room, data source (occupied_by / ItemState.holder / environment.weather / sim_tick / completed-event count via action_completed.cause_event_ids → action_started.affordance_id, excluding interrupted), states, visual.
   - scene-art.v1.json 格式：a precise TypeScript interface + the load-time validator rules (reject on failure): footprint⊆blocked, doors reachable, capacity seats distinct/walkable/reachable/in-location tested sequentially, location ≤40 tiles, every tile in ≤1 location, wall tiles in no location.
   - 改動分層：exactly what changes in world_config JSON vs engine vs scene.tsx/app.tsx/animation-registry (file-level task list), P1/P2 per item.
   - 角色可讀性：body ≥32 px at 720 px stage (≈0.89 tile), 2 px outline, silhouette differences ≥4 px, 4 px gap, names only on select/focus; per-character silhouette description for 小晴/阿哲/文文.
   - 效能預算：static layers cached to 1–2 RenderTextures, ≤30 dynamic Graphics, ≤20 dynamic draw calls, no React state per frame.
   - 驗收檢查：numbered, each testable (scripted or a stated manual procedure), including the 4× no-name blind test (≥90% in 1 s, else fall back to 16×10), long-run deadlock observation, replay reconstruction of life traces.
   - 規格自行決定的細節 and 待決問題.

2. map/world_config.proposed.json — a complete WorldConfig object (not a save snapshot) for this map that validates against the cog.v1 WorldConfig definition. Base it on world_config in 07-save-snapshot.json (keep world_id, rules, items, time, opening_situation, initial_relationships, event_deck; bump content_version to "apt4.0"; move env_package_arrives to loc_genkan). Every non-walkable tile (walls, object anchors, furniture footprint tiles) must be in blocked_tiles. Use only the four NeedEffects keys. If anything cannot be expressed in cog.v1, say so in map-spec.md under a 「schema 需要的變更」 heading (none are expected for P1).

3. map/scene-art.proposed.json — the scene-art.v1 data for this map matching your interface (walls, doors, floors, footprints, decor, lamps, window, traces).

4. map/map-mockup.html — ONE standalone HTML file, no external resources at all (no web fonts, no CDN, no images by URL; inline SVG/CSS/JS only), rendering the new map in the agreed 雨夜劇場 × 公寓手記 style at 1440 px width: page frame like mockups/main-observation.html (control band, stage-first, side summary) but the focus is the stage. Draw the 20×12 apartment with outer walls in a margin, interior walls, doors, floor materials per room, all 14 objects with recognisable geometric furniture, decor and life traces (wet umbrella + water mark at genkan, dishes, drawings, cables, plants, papers, messiness per room), the rain window, the three characters (小晴, 阿哲, 文文) drawn ≥0.89 tile with distinct silhouettes and NO name labels except the focused one, one event focus (e.g. 阿哲 at the fridge looking at the pudding while 小晴 passes in the hall) with non-focus rooms at 62.5% luminance. Provide a visible toggle with three buttons whose text is exactly 白天, 傍晚, 雨夜 that switches lighting (window colour, lamp pools on/off, overall tint, rain streak visibility static). Respect prefers-reduced-motion. All UI text in Traditional Chinese. No horizontal overflow at 1440.

When done, run a self-check: parse both JSON files; check world_config.proposed.json against the schema using any tool available offline (python jsonschema if installed, or the repo's docs/contracts validate.py by reading it, without modifying the repo); recompute reachability of all walkable tiles and the capacity-seat rule with a small script you write inside map/_check/ ; report results. Your final message: list of files written, self-check results, and any decision you made that the consensus did not specify.
