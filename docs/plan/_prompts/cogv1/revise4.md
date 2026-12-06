# Task: revise the pre-M7 cog.v1 spec to version 4 (two remaining blockers only)

Project: AI 角色觀察屋 (character-observation-game). Working directory: clone of dev branch at 2870695. Do not run npm install, servers or paid APIs; do not touch .git. Edit ONLY `docs/plan/06-cog-v1-revision.md`. All rules of `docs/plan/_prompts/cogv1/draft.md` still apply.

Final checks `docs/plan/_reviews/06-final-compat.md` and `docs/plan/_reviews/06-final-qa.md` both returned REVISE with two remaining blockers:
1. After an unmarked old run is resumed, the decision closure records created after resume (abandon/fallback reason, dispatch identity) are lost when the run is exported in the portable envelope and imported again.
2. The named test cannot detect a replay that copies the wrong negotiated limit (the independently negotiated value is not verified).

Do this:
1. Verify both against primary sources; fix them minimally, touching only the sections involved. Each fix needs a named test whose assertion would fail without the fix.
2. Fix any cheap 應修 those two files list; leave everything else as in version 3.
3. Re-run the strict Ajv compile of all merged fragments and old examples 01–07 if possible without installing anything; state what you ran.
4. Add a third table to 「## 審查回應」 for the two final-check files.
5. Change the top line to: `修訂：第 4 版（2026-12-06），已回應三輪相容性與 QA 審查。`
6. Final message: 2–3 zh-TW sentences.
