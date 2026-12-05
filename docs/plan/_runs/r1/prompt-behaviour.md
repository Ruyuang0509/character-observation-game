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
