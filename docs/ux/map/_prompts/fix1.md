You are doing ONE fix pass on workspace\cog-ux\map\map-mockup.html (working dir workspace\cog-ux). Write only inside workspace\cog-ux\map\. Never touch workspace\character-observation-game. No git.

The reviewer rendered the mockup in headless Chrome at 1440×900 and measured CIELAB L* at fixed sample points (day / evening / night):
- kitchen focus floor 55.2 / 53.0 / 46.1; hall floor 33.1 / 31.4 / 27.1; 小晴 room 33.1 / 31.8 / 27.3; living floor 38.7 / 37.3 / 32.8; wall tiles 19.6 / 15.9 / 11.3; door tiles 44.1 / 42.0 / 35.4.

Fix these defects (all are binding):
1. The three lighting states barely differ (≤ 9 L* apart). Make them unmistakable: 白天 — daylight through the window, no lamp pools, non-focus floors around L* 55–65, cool-neutral; 傍晚 — blue-grey dusk with first warm lamps, non-focus floors around L* 40–48; 雨夜 — dark, warm lamp pools carry the light, non-focus floors around L* 25–32 outside lamp pools, rain window cold blue with static rain streaks. In every state the focus room stays the brightest region and non-focus rooms keep the 62.5%-of-focus rule; characters keep ≥3:1 against their floor.
2. Door tiles are currently brighter than the floors (L* 44 vs 33) and drawn as brown blocks, so they read as crates and are the strongest non-focus contrast. Draw each door as a threshold strip in the adjoining floor tone plus a thin door leaf with a quarter-circle swing arc; doors must not be brighter than the darker adjoining floor.
3. Interior wall tiles render as full-tile near-black bands, so the plan reads as a maze. Keep them non-walkable but draw the wall slab at about 35–40% of the tile thickness, centred, with the rest of the wall tile drawn as a darker baseboard/shadow strip of each adjoining room's floor (so rooms look like rooms separated by walls, not corridors of black). Outer walls stay in the margin.
4. The hall (20×2) is an empty strip. Give it life: a long runner rug, a shoe rack or console near the genkan door, a laundry basket, two framed photos on the north wall, a ceiling lamp pool (night), wet footprints from the genkan door to the kitchen door when it is raining.
5. Living room furniture is drawn at odd rotations and is hard to read. Draw sofa, TV (facing the sofa, anchor (16,11) per the spec), coffee table and rug axis-aligned and recognisable; keep the rain window along the south wall.
6. The event label at the top-left of the stage overlaps 小晴's room decor; move it into the stage margin (above the outer wall) so it covers no room.
7. The focused character's name tag overlaps her/his body; place it above the head with a small gap.
8. Remove developer jargon from visible UI text (e.g. "62.5% luminance" in the scene summary); write it as plain Traditional Chinese for a player, or drop it.

Keep everything else (three toggle buttons with exact text 白天 / 傍晚 / 雨夜, no external resources, no horizontal overflow at 1440, prefers-reduced-motion). If a fix changes decor or door/wall rendering rules described in map-spec.md or scene-art.proposed.json, update those to match. Your final message: what you changed, per item.
