# Task: second-round check of the revised pre-M7 cog.v1 spec

Project: AI 角色觀察屋 (character-observation-game). Working directory: clone of dev branch at 2870695. Read-only: do not run npm install, servers or paid APIs; do not touch .git; edit nothing except your output file. You may run checks that need no installation.

The spec `docs/plan/06-cog-v1-revision.md` is now version 3. Its section 「## 審查回應」 claims how each finding of the two first-round reviews was handled. The first-round and second-round reviews are `docs/plan/_reviews/06-review-compat.md` and `docs/plan/_reviews/06-review-qa.md`, plus `docs/plan/_reviews/06-final-compat.md` and `docs/plan/_reviews/06-rereview-qa.md`.

Your role: compatibility and contract engineer (you wrote the first-round compat review).

Do this, against primary sources, not against the spec's own claims:
1. For every 阻擋 and 應修 finding in YOUR first-round and second-round review files (docs/plan/_reviews/06-review-compat.md), check whether version 2 actually fixes it. Mark each: 已解決 / 部分 / 未解決 / 不採納但理由成立 / 不採納且理由不成立, with the spec line and evidence.
2. Look for NEW defects the revision introduced (schema fragments that no longer compile, contradictions between sections, tests that would pass for free, contradictions with `docs/plan/README.md` rulings or ruling (C) in `docs/p2/state-version-note.md`). Only real, cited defects.
3. Do not reopen points that are listed in 「## 需要主持人裁決」 as host decisions, except to say if an option there is infeasible.

Output file: docs/plan/_reviews/06-final-compat.md (zh-TW). Keep it short: a table for step 1, numbered findings for step 2 (severity 阻擋 / 應修 / 建議, location, evidence, fix). End with `VERDICT: ACCEPT` (no remaining 阻擋) or `VERDICT: REVISE` plus the remaining 阻擋. Final message: 2–3 zh-TW sentences.
