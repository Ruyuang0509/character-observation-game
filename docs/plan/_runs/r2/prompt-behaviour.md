# Fact sheet: 觀察屋 plan / spec / roadmap revision (2026-12-05)

You are one of five GPT advisors revising the plan of **AI 角色觀察屋** (character-observation-game): a browser game where the player watches 2–4 AI-driven characters live in a top-down 2D apartment. The player brings their own AI key; the browser calls the provider directly; the game backend only validates action proposals (it never sees the key). The owner (如願) wants: **a playable prototype first, OC Studio character import later.**

The working directory is a clone of the repo on branch `claude/project-thread-gr7hjw`, which equals `claude/project-thread-o34b9u` (PR 1, the implementation branch, with PR 2's `docs/ux/` merged in). Read files; do not run `npm install`, do not start servers, do not call any paid API, do not touch `.git`.

## Sources to read (primary; cite file paths and sections in your output)

- Spec v0.1: `docs/character-observation-game-spec.md` (§3 MVP scope, §4 architecture, §5 core spec, §10 cost, §11 phases P0–P6, §12 acceptance 1–10, §13 risks, §15 open questions).
- P0 probe results: `docs/p0/results.md` (Haiku 5.5, thinking off + effort low: median about 2.2 s, about US$0.0004/call).
- Implementation briefs: `docs/p1/brief.md`, `docs/p2/brief.md`, `docs/p2/map-brief.md` (apt4.0 map, being implemented now in 4 milestones), `docs/dev/workflow.md`, `docs/dev/briefs/provider-anthropic.md`.
- UX: `docs/ux/ux-spec.md`, `docs/ux/decisions/consensus.md` (direction 「雨夜劇場 × 公寓手記」), `docs/ux/review.md`, `docs/ux/open-questions.md`.
- Map redesign: `docs/ux/map/map-spec.md`, `docs/ux/map/consensus.md` (20×12 grid, 8 zones, real walls and doors, 14 objects, time-of-day/rain lighting, front-end only; keep 20×12 only if 4x-speed recognition >= 90%).
- Code: `packages/engine`, `packages/contracts`, `packages/provider-anthropic`, `apps/server`, `apps/web`, `tests/`, `tools/eval-batch`, `docs/contracts/`. The step-3 playtest build is commit `87c5eda` (the working tree contains it plus later docs commits).
- RimWorld pawn-behaviour reverse-engineering study (zh-TW, decompile-confirmed): `D:\Softwares\Claude\second brain system\workspace\cog-research\rimworld\reverse-engineering.md` (read-only). Key conclusion: everyday behaviour comes from a fixed-order think tree plus need/priority scores and job drivers; storyteller pacing is a separate system; a model should only appear at dramatic moments.

## Agreed plan so far (project memory "prototype-plan", 2026-12-04)

Four owner-facing steps: (1) framework + browser probe with the user's key; (2) full loop with mock AI (2D apartment, 2–3 characters, decide/validate/play/save/replay); (3) real model + budget limits, 30-min playtest = **first playable prototype**; (4) map character card / world fields to OC Studio, import-format draft only. Note: these 4 steps and the spec's P0–P6 phases are two numbering schemes for overlapping work; nobody has reconciled them yet.

Status:
- Step 1 done (P0). Step 2 done (commit a165917). Step 3 done at 87c5eda: 201 tests; own fetch client, no SDK in the browser; timeouts 8 s / 20 s, no retry (fall back to rule action); token bucket 12 calls/min, player-tunable 6–12; default budget 600 calls / 2M tokens / US$0.50.
- The owner's 30-minute real-model playtest is in progress. Found so far: budget-input overlap (fixed); map too simple, boring and visually fatiguing, so map redesign apt4.0 is now being implemented by Codex.

Owner / advisor-council decisions (binding unless you argue with evidence to reopen them, and then say so explicitly as a proposal):
- React front end (PixiJS scene); Claude is the MVP in-game AI, OpenAI later.
- Default model stays Haiku 5.5 until the P5 blind test (advisors had picked Sonnet; coordinator overrode on cost, about 10x).
- Thinking on only for key moments.
- Overlapping speech / interjections are wanted and kept. A thought in progress is not voided when someone else speaks; it is voided only if 3+ lines were added meanwhile. Wasted-decision ratio went 27% -> 21% -> 11%.
- Prompt caching: shared world/output rules before the per-character profile (Haiku minimum cacheable prefix 512 tokens). Batch API for P5 evals.
- Development workflow: Codex (GPT) writes code and tests, Claude reviews/merges; commit-first; parallel worktrees per package; contracts first.
- Decision process: the coordinator decides in the owner's name after a 3-GPT advisor council reaches consensus (scope: next task start, structure audit, reference scope, tech choice/changes, open-source adoption). Merges to master, deploys and anything irreversible still need the owner's explicit word.

Pending decision (from the RimWorld thread, advisors still deliberating): **idle behaviour is rules-only; the LLM is called only for rare "spotlight" moments; a mini think tree is the fallback when the model is unavailable or over budget.** Plan for it as the likely outcome but mark everything that depends on it, and state what changes if it is rejected.

## Output rules (all roles)

- Write in Traditional Chinese (zh-TW), natural Chinese, not translated English. Identifiers, file paths, commands stay as-is.
- Every claim about the repo cites a file path (and section/line where useful). Mark inference as 「推論」. If you could not verify something, say 「未查證」. Never invent test counts, metrics or decisions.
- Planning assumes AI agents do the building in parallel: do not estimate in human-hours; define phases by exit criteria.
- Write ONLY your own output file named in your role section. Do not edit any other file.
- You may spawn GPT sub-agents (if your environment offers a sub-agent tool) to fill information gaps, e.g. to read a large source in parallel; you are responsible for what they return.
- End your file with a section 「## 與其他角色的介面」 listing what you assume from / hand to the other four roles (product plan, tech spec, behaviour system, roadmap & milestones, QA & risk), and 「## 需要主持人裁決」 for open decisions, each with options and your recommendation.


# Your role: Behaviour-system designer (角色行為系統)

Output file: `docs/plan/03-behaviour-system.md`

Turn the RimWorld study into this game's behaviour architecture, grounded in the current engine code (`packages/engine`, especially the rule fallback and decision triggering):
- Layers: needs/scores, a fixed-order think tree, job/action drivers, a storyteller/director for pacing, and where the LLM sits (spotlight moments only, per the pending decision). Give the node order, the needs list and the trigger rules for a spotlight call, with pseudocode.
- What the current code already has (cite files/functions) and the minimal changes to reach the target. Keep interjections working as decided.
- Budget math: expected LLM calls per game hour and per real 30-minute session at 1x and 4x, under the default budget (600 calls / US$0.50), using P0 numbers. Show the formula.
- The fallback when the model is unavailable/over budget/times out (mini think tree), and how the player can tell rules vs model (or why not).
- How the behaviour system uses the apt4.0 map (zones, 14 objects, doors) so idle life looks varied, and what anti-repetition rules apply.
- State explicitly what changes if the pending "rules-only idle" decision is rejected.
- Respect copyright: describe RimWorld mechanisms in your own words; no code from the study.


# Round 2: align with the settled decisions and with the other four documents

Round 1 is done. All five documents are in `docs/plan/`: `01-project-plan.md` (product), `02-spec-revision.md` (tech spec), `03-behaviour-system.md` (behaviour), `04-roadmap-milestones.md` (roadmap), `05-verification-and-risks.md` (QA and risk). Your round-1 file is named in your role section above.

Two decisions were settled after you started. They are now binding; rewrite your document so it is consistent with them (do not keep the rejected alternatives as live options; one short line noting what was rejected and why is enough).

## Decision A: idle trigger (3-advisor consensus, 2026-12-05)

Read it in full: `D:\Softwares\Claude\second brain system\workspace\cog-advisors\2026-12-05-idle-trigger\consensus.md` (read-only). Summary:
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
