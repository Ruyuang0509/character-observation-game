# Task: adversarial review of the pre-M7 cog.v1 revision spec (compatibility and contract engineer)

Project: AI 角色觀察屋 (character-observation-game). Working directory: clone of dev branch at 2870695. Read-only review: do not run npm install, servers or paid APIs; do not touch .git; do not edit any file except your output file.

Under review: `docs/plan/06-cog-v1-revision.md` (written by another GPT). Its brief is `docs/plan/_prompts/cogv1/draft.md`; read it to know what the spec had to cover.

Your angle: **contract correctness and backward compatibility.** Check against primary sources (`docs/contracts/cog-contracts.v1.schema.json`, `docs/contracts/validate.py`, `docs/contracts/examples/`, `packages/contracts/src`, `apps/server/src/server.ts`, `apps/server/src/database.ts`, `apps/web/src/api.ts`, `packages/engine/src`, `docs/m9/`):
- Every schema fragment: valid JSON Schema, consistent with existing `$defs` naming and patterns, actually additive where the spec claims "1.1 additive". Would every existing example and an old `rs_core.1` save still validate? Does any change silently alter meaning (which would need v2)?
- Every claim about current server/schema behaviour, with its cited line: is it true? List each false or unsupported citation.
- Drift list: did the spec miss any route, status code, error code or body field the server actually uses that the schema lacks?
- Idempotency, atomic pre-debit and settlement: any double-spend, lost hold, or over-limit path across retries, multiple tabs, reload, save/load?
- Migration rules for old saves: is each rule implementable from data an old save really contains?
- M9 import format (`docs/m9/`) still compatible?

Output file: `docs/plan/_reviews/06-review-compat.md` (zh-TW). Format: numbered findings, each with severity (阻擋 / 應修 / 建議), the spec location (section + line), the primary-source evidence (file:line), and the concrete fix. No praise. End with `VERDICT: ACCEPT` or `VERDICT: REVISE` and the list of 阻擋 items. Final message: 2–4 zh-TW sentences.
