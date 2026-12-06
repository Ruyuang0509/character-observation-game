# Task: final check of the pre-M7 cog.v1 spec, version 4 (QA and verification lead)

Project: AI 角色觀察屋 (character-observation-game). Working directory: clone of dev branch at 2870695. Read-only: no npm install, servers or paid APIs; do not touch .git; edit nothing except your output file. You may run checks that need no installation.

The spec `docs/plan/06-cog-v1-revision.md` is now version 4. You wrote the QA reviews `docs/plan/_reviews/06-review-qa.md` (round 1) and `docs/plan/_reviews/06-rereview-qa.md` (round 2) and `docs/plan/_reviews/06-final-qa.md` (round 3). The spec's 「## 審查回應」 claims how each was handled.

1. For every remaining 阻擋 and 應修 in your round-3 file, check against primary sources whether version 4 fixes it: 已解決 / 部分 / 未解決 / 不採納但理由成立 / 不採納且理由不成立, with spec line and evidence. For each fix, also check that the named test would fail if the fix were missing.
2. Report only NEW real defects that version 4 introduced (cited).
3. Do not reopen items listed in 「## 需要主持人裁決」, except to say an option is infeasible.

Output file: `docs/plan/_reviews/06-confirm-qa.md` (zh-TW, short). End with `VERDICT: ACCEPT` (no remaining 阻擋) or `VERDICT: REVISE` plus the remaining 阻擋. Final message: 2–3 zh-TW sentences.
