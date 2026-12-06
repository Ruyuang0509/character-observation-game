# Task: revise the pre-M7 cog.v1 spec to version 3 (targeted)

Project: AI 角色觀察屋 (character-observation-game). Working directory: clone of dev branch at 2870695. Do not run npm install, servers or paid APIs; do not touch .git. Edit ONLY `docs/plan/06-cog-v1-revision.md`. All rules of `docs/plan/_prompts/cogv1/draft.md` still apply.

The second-round checks both returned REVISE, with overlapping blockers:
- `docs/plan/_reviews/06-rereview-compat.md` (3 阻擋)
- `docs/plan/_reviews/06-rereview-qa.md` (4 阻擋)

Together: (1) old leases cannot be written into the transaction band / old-save side evidence does not round-trip through export and import; (2) no `cause_id` is available before the first paid permit is issued; (3) after paid negotiation the original context digest cannot be rebuilt from what is stored. Plus their 應修 items.

Do this:
1. Verify each finding against primary sources; reviewers can be wrong.
2. Fix every accepted 阻擋 and the cheap 應修, without reopening settled parts. Keep the fix minimal: change only the sections involved and keep the rest of version 2 intact.
3. Re-run the strict Ajv compile of all merged schema fragments and the old examples 01–07 if you can do it without installing anything; state exactly what you ran and the result.
4. Update 「## 審查回應」 with a second table for the two re-review files (finding, 採納/部分/不採納, reason or location).
5. Change the top line to: `修訂：第 3 版（2026-12-06），已回應兩輪相容性與 QA 審查。`
6. Final message: 2–4 zh-TW sentences.
