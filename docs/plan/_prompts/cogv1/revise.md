# Task: revise the pre-M7 cog.v1 revision spec after two adversarial reviews

Project: AI 角色觀察屋 (character-observation-game). Working directory: clone of dev branch at 2870695. Do not run npm install, servers or paid APIs; do not touch .git. Edit ONLY `docs/plan/06-cog-v1-revision.md`.

You wrote (or now own) `docs/plan/06-cog-v1-revision.md`; its original brief is `docs/plan/_prompts/cogv1/draft.md` (all its rules still apply: zh-TW natural Chinese, cite file:line, 「推論」/「未查證」, no invented behaviour).

Two reviewers returned **VERDICT: REVISE**:
- `docs/plan/_reviews/06-review-compat.md` (contract correctness and compatibility; 10 阻擋)
- `docs/plan/_reviews/06-review-qa.md` (verifiability; 6 阻擋)

Do this:
1. Re-check every finding against the primary sources it cites. Reviewers can be wrong. For each finding decide 採納 / 部分採納 / 不採納.
2. Fix every 阻擋 you accept, and every 應修 that is cheap. Where a reviewer measured something (e.g. strict Ajv cannot compile two conditionals; existing legal events rejected; M9 positive example fails on `seed` format), the fixed fragment must not have that defect; if you can run a check without installing anything, run it and say what you ran.
3. Where a fix needs a decision only the host can make (e.g. no independent old-ruleset baseline exists yet: who produces it and what M7 does if it is missing), state the options and your recommendation in 「## 需要主持人裁決」 instead of pretending it is settled.
4. Keep the document self-contained (the implementer reads only this file plus sources). Do not paste the review files in.
5. Append a section 「## 審查回應」: one row per finding of both reviews (reviewer, number, severity, 採納/部分/不採納, one-line reason or where it was fixed).
6. Add at the top: `修訂：第 2 版（2026-12-06），已回應相容性與 QA 兩份審查。`
7. Final message: 3–5 zh-TW sentences: what changed, what you rejected and why, what remains for the host.
