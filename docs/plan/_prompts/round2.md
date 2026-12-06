# Round 2: align with the settled decisions and with the other four documents

Round 1 is done. All five documents are in `docs/plan/`: `01-project-plan.md` (product), `02-spec-revision.md` (tech spec), `03-behaviour-system.md` (behaviour), `04-roadmap-milestones.md` (roadmap), `05-verification-and-risks.md` (QA and risk). Your round-1 file is named in your role section above.

Two decisions were settled after you started. They are now binding; rewrite your document so it is consistent with them (do not keep the rejected alternatives as live options; one short line noting what was rejected and why is enough).

## Decision A: idle trigger (3-advisor consensus, 2026-12-05)

Read it in full: `<PC workspace>/cog-advisors/2026-12-05-idle-trigger/consensus.md` (read-only; copy in this repo at `docs/plan/inputs/idle-trigger-consensus.md`). Summary:
- Idle is always handled by rules: **zero model calls for idle**. Both 30-game-minute idle timers are removed (`packages/engine/src/advance.ts` and `triggers.ts`).
- The model is called only for the existing dramatic triggers, priority unchanged: `addressed > interrupted > perceived_event > thread_beat > plan_complete`; at most one lease per character; duplicate triggers for the same character and reason merge.
- **No spotlight upgrade.** Camera focus never enters engine state. A future player "focus" command would be an explicit, logged player command; it is a possible later feature, not in the prototype.
- Budget: at 80% (480 calls or US$0.40, whichever first) warn only and show both remaining amounts, no throttling; at 100% (600 calls or US$0.50) stop new requests and freeze the world clock, naming which limit ran out; save/replay keep working. Pre-debit one call and the maximum possible cost before each request, settle after the response. Rate limit stays 12/min, burst 2, 2 concurrent, 0.5 s spacing.
- Minimum rule fallback before release: one shared seeded selector for routine idle and for model-failure fallback; protect sleep, pending dramatic decisions and awaited replies; needs > 85 first; need x time-of-day schedule scoring; skip occupied/unreachable targets; at least two visibly different joy kinds with tolerance + hysteresis (exclude above 0.50, restore below 0.30, rebuildable from committed events); wander before `wait`; passing nods written into the routine activity text (not a speech line, no `addressed`, no effect on `STALE_CONTEXT`); activity-start events name the chosen activity and target; `source: rule` for healthy routine actions, `source: fallback` only when a model decision failed; the circuit breaker counts model decisions only.
- New acceptance items (a)-(d) in its section 4 table (segment equivalence, tolerance survives save/load, nods do not affect STALE_CONTEXT, watch-test pacing targets). Note its section 5 point 2: if the house is too quiet, tune the director's event deck and story-thread pacing, never re-add idle timers.

## Decision B: interjection boundary

Keep the current code and tests: a `talk_to` proposal goes stale only when **more than 3** lines were added after its snapshot (exactly 3 is still valid; the 4th makes it stale), as in `packages/engine/src/state.ts` and `packages/engine/test/interjection.test.ts`. The fact sheet's "3+" wording was imprecise; the idle consensus also states 「超過 3 句才過期」. Remove this from your 「需要主持人裁決」 list.

## What to do

1. Read the other four documents. Make yours consistent with them. Ownership when two documents disagree: phase scheme and scope -> 01; spec text, data model and contracts -> 02; behaviour architecture, selector and budget math -> 03; milestone IDs, order and exit criteria -> 04; acceptance coverage, playtest protocol and risks -> 05. Use 04's milestone IDs (M1...) when you refer to milestones; if 04 itself must change because of Decision A, the roadmap owner changes it and the others follow.
2. Recompute any budget or call-rate numbers that assumed idle model calls or spotlight calls. Show the formula and label assumptions (e.g. dramatic-trigger frequency is not measured yet).
3. Fix anything another document shows you got wrong; you may also note (in 「與其他角色的介面」) a concrete error you see in another document, with file and line, so the host can check it.
4. Keep all the round-1 rules: zh-TW natural Chinese, cite files, 「推論」/「未查證」 labels, no invented numbers, write ONLY your own file.
5. Add at the top of your file one line: `修訂：第 2 輪（2026-12-05），已併入閒置觸發共識與插話邊界裁決。`
6. Your final message: in 3-5 zh-TW sentences, what changed and any remaining cross-document conflict.
