# Moderation, round 1 (moderator: Claude, host of the council)

Read the three advisor reports in workspace/cog-ux/map/: advisor-level-designer.md, advisor-engine-engineer.md, advisor-player-advocate.md. Below: what all three already agree on, the moderator's verified engine facts, and the compromise proposal for each disagreement.

## A. Already agreed by all three (adopted, not up for rebuttal)
1. Walls become real: every room boundary is drawn as a wall AND listed in blocked_tiles; doors are 1-tile gaps. No more walking through walls.
2. Bedrooms stop being empty boxes: each has a bed and a desk with its own affordances; each room has an identity readable without labels.
3. Visual change is driven only by committed state/events (sim_tick, occupied_by, ItemState.holder, environment.weather, committed event focus). No Math.random, replay-reconstructable.
4. One main lit focus per event; other rooms dimmed; static lamp pools; no flicker/pulse; rain animation stays deferred and default-off.
5. Decorative/lighting data does not go into WorldConfig in P1 (no cog.v1 schema change); accumulated state via ObjectState.flags needs an engine write path and is P2.
6. Static layers are cached (RenderTexture / cacheAsTexture); the Pixi ticker never writes React state per frame (scene.tsx:80-96 must change).
7. Umbrella and pudding are drawn where ItemState.holder says.

## B. Moderator-verified engine facts (new for everyone)
- validation.ts:64-79 pathToLocation runs one full A* per tile of the target location, then picks the shortest. Cost of move_to a room ≈ (tiles in room) × A*(grid). Big rooms on a big grid multiply. Keep any single location ≤ ~40 tiles, or note the engine fix (multi-goal A* / BFS from actor) as a P1 engine change if exceeded.
- pathfinding.ts:75-93 pathToRange(target, range 1) is how interact_with reaches an object: the actor stands on any tile within Manhattan distance 1, including the object tile itself if it is not blocked. Other characters' tiles are blocked (validation.ts gridFor). Consequence: an object with capacity N needs at least N free, walkable 4-neighbour tiles inside its own room (or N-1 plus its own tile if the tile is walkable), otherwise capacity is a lie and the extra users get NO_PATH. A sofa with cap 3 against a wall with one free neighbour is broken.
- WorldState.environment.weather exists (enum clear/cloudy/rain/storm/hot/cold) and environment.flags (≤16). sets_flag from event templates is not applied by apply/advance yet (engine advisor, apply.ts:320-445) → power_off visuals are P2 unless the engine change lands.
- NeedEffects has only hunger/energy/social/fun (negative = satisfies). No hygiene need; bathroom effects must map onto these four.

## C. Disagreements and the moderator's compromise

### C1. Grid size: 24×15 (level, engine) vs 16×10 (player)
Player's red line is character readability at the 720 px stage and 4×. At 720 px: 16 cols → 45 px tile, 24 cols → 30 px tile. Level/engine both spend the outer ring on '#' wall tiles (2 cols + 2 rows wasted).
Proposal: **20×12 grid (240 tiles), no outer '#' ring** — the grid edge IS the outer wall, drawn in a margin outside the tile area; only interior walls cost tiles. Stage stays 16:10 by adding the wall margin/letterbox (20×12 tiles + margin ≈ 16:10). Tile ≈ 36 px at 720 px stage, ≈ 45–50 px at 1440. Character body diameter ≈ 0.75 tile (≈27 px at 720) plus silhouette rules (hair/clothes shape), name only on select/focus. This yields about the same usable floor as 22×13 with outer walls.

### C2. Topology
Adopt the level designer's encounter design: one shared hall that all bedrooms and the single bathroom open onto; one fridge; genkan (entrance) as a stage for the umbrella/package; window wall in the living room as the rain stage; a side door kitchen↔living so daily routes are not forced through one tile. Hall must be 2 tiles wide wherever two characters can meet head-on (avoid deadlock with character-blocking). 8 locations: 3 bedrooms, bathroom, hall, genkan, kitchen, living (≤12 OK).
4th character: P2 (sofa-bed in living or folding bed), not in P1 content.

### C3. Where the art data lives
Adopt engine/level: a client-side `scene-art.v1.json` keyed by scene_id + content_version, holding walls/doors rendering, floor material per location, furniture visual footprint, decor props, lamp pools, window, life-trace rules. Validated at load: every footprint tile not walkable must be in blocked_tiles; every door reachable; every object meets the capacity-neighbour rule. The player's "flags" accumulation (dishes, messy bed) is P2 behind the engine write path.

### C4. New animation keys
P1: `sleep` (interruptible:false for the first part is a spec rule; P1 can just set interruptible:false), `work_desk` (one key; the desk prop shows per-owner content — drawing tablet / monitor / open papers — so the room + desk prop tells you which activity), `wash` (bathroom sink). Distinct `draw`/`type_keyboard`/`read` postures: P2 if the P1 readability check fails.

### C5. Life traces in P1 without flags
P1 life traces are either static per-room (messiness level, drawings, cables) or derived from data that already exists: occupied_by (screen/TV/desk lamp on), ItemState.holder (umbrella wet at genkan, pudding in fridge/hand/table/gone), weather (wet floor mark at genkan when rain), sim_tick band (window colour, lamp states), committed event log counts (e.g. number of committed aff_cook events since start → dishes stack 0–3, computed client-side from the event log: deterministic and replayable, no engine change). Moderator asks: accept "derive from committed event history client-side" as the P1 substitute for flags?

### C6. Lighting states
Time bands from sim_tick: 傍晚 (17–19), 夜 (19–23), 深夜 (23–06), 白天 (06–17) — the sample starts 18:00 rain, so day is rarely seen in a session; the mockup still shows day/evening/rainy night. Dim level of non-focus rooms: a fixed overlay so that characters stay readable (moderator suggests non-focus rooms at ~60–65% luminance, not black). Focus change: one short fade (≤200 ms, none under reduced-motion).

## D. Your task (rebuttal round 1)
For each of C1–C6 answer: ACCEPT / ACCEPT WITH AMENDMENT (state the exact amendment) / REJECT (state why and what you need). If you propose a different layout, give a full 20×12 ASCII map. Keep it under ~800 Chinese characters. End with `VERDICT:` one line.
