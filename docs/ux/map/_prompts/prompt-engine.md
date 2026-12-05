ROLE: 引擎／前端工程師 (engine & frontend engineer). Your lens: what the cog.v1 schema, engine (pathfinding, state, validation, apply) and PixiJS 8 + @pixi/react can support NOW vs what needs a change. Grid size vs A* cost (the open set is re-sorted every step), wall/door representation via blocked_tiles, multi-tile furniture with single-tile ObjectDef, where decor/lighting/life-trace data should live (WorldConfig schema change vs a separate client-side scene-art file keyed by scene_id/content_version vs ObjectState.flags), determinism and replay, asset budget with geometric/procedural art (draw-call/graphics count, caching static layers to a RenderTexture, cacheAsTexture), performance at 4× and on a mid laptop, and that the ticker must not drive React state per frame. Read packages/engine/src/*.ts and apps/web/src/scene.tsx carefully and cite file:line for claims.

You are one of three advisors on a design council redesigning the in-game apartment map of 觀察屋. Paths in the fact sheet starting with workspace/ are relative to D:\Softwares\Claude\second brain system\workspace (your working directory is workspace\cog-ux). Read the fact sheet below, then read the source files it lists that matter to your role (verify claims against the code; do not guess). You are in a read-only sandbox: do not try to write files; your final message is saved as your report.

Write your report in Traditional Chinese (identifiers in English), at most ~1500 Chinese characters plus tables/ASCII. Required sections:
1. 現況診斷：why the current map bores and fatigues the viewer, from your role.
2. 版面提案：grid size (W×H), rooms with tile rectangles, walls (as blocked tiles), doors (1-tile gaps), corridors/entry; include an ASCII tile map (one char per tile, legend).
3. 各房間的互動物件：object_id, name, tile, affordances (affordance_id, label, duration_ticks, capacity, effects, animation_key; note any NEW animation_key needed).
4. 裝飾與生活痕跡：non-interactive props per room, and which ones change with events/time/object state (what triggers the change).
5. 燈光：time-of-day states, rain, per-room lamps, event focus; what is static vs animated.
6. 長時間觀看的變化：how the scene avoids looking static over a 30–60 minute session.
7. MVP 取捨：what to cut or defer, with P1/P2 labels.
8. 你最在意、不可退讓的三點 (top 3 non-negotiables) and 你預期其他顧問會反對的地方.
End with a single line: VERDICT: <one-sentence position>.

--- FACT SHEET ---
# Fact sheet: 觀察屋 apartment map redesign

## The problem (playtest, 2026-12-05)
The owner playtested 觀察屋 (AI character observation game) and reported that the in-game apartment map is far too simple: boring to watch and visually fatiguing. Players watch 2–4 AI characters live in a top-down 2D apartment for 30+ minutes at 0.5×–4× speed; they observe, they do not control.

## What the current map looks like (read from apps/web/src/scene.tsx and examples/07-save-snapshot.json)
- Grid 16×10, TILE = 50 px → an 800×500 px PixiJS canvas, background 0xd8d1c4.
- 5 locations, each a plain axis-aligned rectangle filled flat cream 0xf4efe5 with a 2 px brown outline and a 13 px text label in the top-left corner:
  - loc_kitchen 廚房 (0,0,7×5), loc_living 客廳 (0,5,10×5), loc_room_xiaoqing 小晴的房間 (10,0,6×4), loc_room_azhe 阿哲的房間 (10,4,6×3), loc_room_wenwen 文文的房間 (10,7,6×3).
  - The block x 7–9, y 0–4 is not covered by any location; it is empty background.
- Walls do not exist. The only blocked tiles are (7,0) and (7,1). Rooms are not separated by walls or doors; characters can walk across any room boundary anywhere. connects_to is semantic only (used for the model's "exits" in context.ts); pathfinding ignores it.
- 4 objects total, each drawn as an identical 30×30 brown rounded square with a text label: obj_stove 瓦斯爐 (2,1) aff_cook/cook; obj_fridge 冰箱 (6,1) aff_get_snack/open_fridge; obj_sofa 沙發 (3,7) aff_sit/sit cap 3; obj_tv 電視 (3,9) aff_watch_tv/watch_screen cap 3.
- The three bedrooms contain zero objects. Nothing to do in them; nothing to see.
- Characters: flat coloured circles r=15 with a white outline and name text below (小晴 0xc36b7f, 阿哲 0x4e7fa6, 文文 0x6f9b73). Movement is lerp 0.18 per tick toward the target tile. Speech bubble: Pixi rounded rect above the speaker.
- No lighting, no time of day, no weather rendering, no decor, no life traces, no visible object state. The frame looks identical at minute 1 and minute 60.
- Items in content: 布丁 itm_pudding (food, sweet, consumable), 雨傘 itm_umbrella (tool). Opening situation: heavy rain on a weekend evening (start_tick 1080 = 18:00), nobody can go out; an unnamed pudding in the fridge. Event deck: env_power_flicker (sets_flag power_off), env_package_arrives (loc_living).
- Animation registry (apps/web/src/animation-registry.ts): cook, open_fridge, sit, watch_screen, talk_gesture, walk, idle. Content validation rejects any affordance animation_key not in the registry.
- Characters in the sample: 小晴, 阿哲, 文文 (three roommates; 阿哲 has a crush on 文文; 小晴 and 文文 are not close).

## Contract constraints (docs/contracts/cog-contracts.v1.schema.json, cog.v1)
- WorldConfig.scene: { scene_id, grid {width 4–128, height 4–128, blocked_tiles[Position]}, locations (1–12), objects (max 40) }. Objects use additionalProperties:false.
- Location: { location_id loc_*, name ≤40, bounds {x,y,w,h} (one rectangle), connects_to[] }.
- ObjectDef: { object_id obj_*, name ≤40, location_id, tile Position (ONE tile, no footprint), affordances (max 8) }.
- Affordance: { affordance_id aff_*, label ≤40, duration_ticks 1–480, capacity 1–8, effects NeedEffects, requires_item_tag?, produces_item_template?, interruptible? (default true), animation_key }.
- ItemDef: { item_id, name, tags ≤8, consumable, consume_effects? }; max 60 items.
- EnvironmentEventTemplate: { template_id env_*, label, weight 1–100, cooldown_ticks, location_id?, spawns_item?, sets_flag?, opens_thread_kind? }.
- ObjectState (server, per run): { object_id, entity_version, occupied_by[], flags {≤8 string/int/bool} } — a possible home for visible per-object state (dirty dishes, lamp on).
- ItemState holder kind: character | object | location | consumed — items placed on an object/location can be drawn there.
- There is NO field for walls, doors, object footprints, decorative props, lighting, windows or floor material. Adding fields to WorldConfig is a schema change (additionalProperties:false).
- Engine: packages/engine/src/pathfinding.ts is 4-neighbour A* over the grid with blocked tiles + other characters' tiles; the open set is sorted every step (fine for a few hundred tiles). state.ts resolves a character's location by which location bounds contain its tile. move_to cost = path tiles × ticks_per_tile (0.5).
- Actions available to characters: move_to, talk_to (same location, within 2 tiles), interact_with (object affordance), use_item (consume/give/place), wait. Models only choose from legal_actions built from objects/affordances.

## Agreed visual direction (read workspace/cog-ux/decisions/consensus.md and workspace/cog-ux/visual-directions.md)
「雨夜劇場 × 公寓手記」: stage-first (the scene is the biggest, brightest element); low-light grey-blue frame, cold rain window, warm lamp pools, wood life feel, low-saturation character colours; event-directed lighting: one main focus per event, other rooms dimmed, static lamp pools (no shader / dynamic light in round 1); life traces (wet umbrella at the door, unwashed cups, drawings, charging cable, different messiness per room); characters ~30% bigger, readable by silhouette without labels; stage 16:10 at 1440 (≥896 px wide) and 720 px wide at 1024. Rain animation is deferred and default-off (must pass a 30-minute mid-laptop, background-tab and prefers-reduced-motion test).

## Tech
React 19 + PixiJS 8 via @pixi/react; geometric/procedural art (no external image assets, no sprite sheets currently). The Pixi ticker must not trigger React state per frame (consensus rule; the current AnimatedCharacter calls setRendered per tick — a known issue).

## Files you may read (all read-only)
- workspace/character-observation-game/apps/web/src/scene.tsx, animation-registry.ts, app.tsx, styles.css
- workspace/character-observation-game/packages/engine/src/*.ts
- workspace/character-observation-game/docs/contracts/cog-contracts.v1.schema.json, docs/contracts/examples/07-save-snapshot.json
- workspace/character-observation-game/docs/character-observation-game-spec.md (§5.11 actions, §5.12 animation registry rule)
- workspace/cog-ux/decisions/*.md, workspace/cog-ux/visual-directions.md, workspace/cog-ux/ux-spec.md, workspace/cog-ux/mockups/main-observation.html

## Hard rules
- NEVER modify anything under workspace/character-observation-game. Read only.
- Human-facing prose in Traditional Chinese (zh-TW); identifiers stay English.
- Original design: do not copy the layout or floor plan of house.kekeeya.cc or any existing game.
