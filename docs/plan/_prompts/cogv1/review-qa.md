# Task: adversarial review of the pre-M7 cog.v1 revision spec (QA and verification lead)

Project: AI 角色觀察屋 (character-observation-game). Working directory: clone of dev branch at 2870695. Read-only review: do not run npm install, servers or paid APIs; do not touch .git; do not edit any file except your output file.

Under review: `docs/plan/06-cog-v1-revision.md` (written by another GPT). Its brief is `docs/plan/_prompts/cogv1/draft.md`; read it to know what the spec had to cover.

Your angle: **can the implementer and M7 actually prove each change?** Check against primary sources (`docs/plan/04-roadmap-milestones.md` M6/M7 and the pre-M7 block, `docs/plan/05-verification-and-risks.md`, `docs/p2/m6-brief.md`, `docs/p2/state-version-note.md`, `tests/`, `packages/*/test`, `apps/*/test`, `tests/acceptance/src`, `docs/contracts/`):
- For each change: is there a test named with file and a falsifiable assertion? Would that test fail if the fix were missing (no test that passes for free: same-change tests, mock-only, asserting syntax instead of the property)?
- The three fidelity fixes (plan_complete rebuild, path_rerouted after import, owner/holder split): are the positive and negative cases sufficient, including "cannot be restored" cases being flagged rather than silently defaulted?
- `starts` rejection rules: all four reject cases plus partial assignment covered?
- Budget: 80%/100% boundaries, both limits at once, pending settlement across reload/load, multi-tab, retry with the same key, revoke of an unsent permit: each has a test?
- Does anything in the spec contradict the rulings in `docs/plan/README.md` or ruling (C) in `docs/p2/state-version-note.md`?
- Is the implementation order realistic for parallel worktrees (contracts first, one writer per package)?

Output file: `docs/plan/_reviews/06-review-qa.md` (zh-TW). Format: numbered findings, each with severity (阻擋 / 應修 / 建議), the spec location (section + line), the primary-source evidence (file:line), and the concrete fix. No praise. End with `VERDICT: ACCEPT` or `VERDICT: REVISE` and the list of 阻擋 items. Final message: 2–4 zh-TW sentences.
