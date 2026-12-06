Ticket SCENE-TRACE-FALLBACK: an umbrella left in a room blanks the whole scene canvas. Branch codex/scene-trace at the integration head. Write scope: apps/web only (src and tests, including apps/web/src/scene-art.v1.json). Do not touch apps/server, packages/*, docs/contracts.

Observed: on runs played normally by an older server (df089a0), the umbrella's holder became `location:loc_room_xiaoqing`. `reduceLifeTraces` in apps/web/src/scene-art.ts (around line 2423) throws 「生活痕跡 trace_umbrella 沒有對應狀態 location:loc_room_xiaoqing」, the Pixi tree fails, and the canvas renders black. trace_umbrella in scene-art.v1.json has states only for `location:loc_genkan`, `character:*`, `object:*`, `consumed:*`.

## Build

1. Add a generic `location:*` state to trace_umbrella in scene-art.v1.json, following the existing `object:*` wildcard pattern. The trace is drawn at the genkan rack tile, so for an umbrella held by any location other than loc_genkan choose the visual that is true at the rack (the umbrella is not there); `location:loc_genkan` must keep matching first (`wet_in_rack`). State in your summary which visual you chose and why. Make sure the load-time asset validator accepts the file (and still rejects invalid asset files as the map spec requires); update any pinned hash/version of the art file only if the repository's own rules say to, and say what you did.
2. Make the runtime trace reducer degrade gracefully during play: a trace whose current state has no mapping is skipped (not drawn) and a readable non-fatal notice is surfaced once (console warning plus a short visible status line, for example 「有一個生活痕跡無法顯示，已略過。」); the rest of the scene must still draw. The load-time validator behaviour is unchanged.

## Tests

- Unit: umbrella held by loc_room_xiaoqing (a bedroom) produces the chosen visual and does not throw; loc_genkan still gives wet_in_rack.
- Unit: an unknown trace state (a synthetic trace with no matching state) is skipped without throwing, the other traces are still returned, and the notice is reported.
- Unit: the asset validator still rejects an invalid asset file (an existing test may already cover this; keep it).
- Keep every existing assertion; list every existing test you change (old -> new). No skips.

Gates: `npm run typecheck`, `npm test`, `npm run build --workspace @cog/web`. Report numbers.
