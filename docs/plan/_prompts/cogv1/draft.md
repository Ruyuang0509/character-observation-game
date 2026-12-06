# Task: write the pre-M7 `cog.v1` contract revision spec for 觀察屋

You are a GPT contract engineer on **AI 角色觀察屋** (character-observation-game): a browser game where the player watches 2–4 AI-driven characters in a 2D apartment; the browser calls the AI provider with the player's own key; the game backend (Fastify + SQLite, `apps/server`) validates proposals and owns the world state; the engine is pure TypeScript (`packages/engine`). The working directory is a clone of the dev branch `claude/project-thread-o34b9u` at commit 2870695. Another team is still implementing M6-W (front end) on the owner's PC; do not touch code.

Output file: `docs/plan/06-cog-v1-revision.md` (zh-TW). Write ONLY that file. Do not run `npm install`, servers, or paid APIs. Do not touch `.git`. You may run read-only commands (e.g. `git log`, `git show`, `rg`) and `python docs/contracts/validate.py` if it runs without installing anything.

## Why this document is needed

The roadmap requires one `cog.v1` contract revision before M7 acceptance. Read `docs/plan/04-roadmap-milestones.md`, the block 「M7 之前的 `cog.v1` 契約修訂」 (around line 79). The rule (`docs/p2/m6-brief.md` 〈不可違反〉 and `docs/plan/02-spec-revision.md`): never change `docs/contracts/` definitions directly; write a revision spec first, then sync `docs/contracts/cog-contracts.v1.schema.json`, `docs/contracts/validate.py`, `docs/contracts/examples/`, and regenerate `packages/contracts`. Your document is that spec. A separate implementer will apply it.

## Scope (all must be covered)

1. **Split `content_version`** so scene, characters and rules each carry their own version; old saves load and replay under their original versions; M7 compares old runs' `state_hash` per `state_version`. Today: `WorldConfig.content_version` (schema ~line 143) and the save's `versions` block (~line 900: `engine_version, ruleset_version, content_version, prompt_template_version, log_template_version`).
2. **Optional `starts` at run creation**: per-character starting room. Reject: unknown room, a character not in the run, one character with two rooms, two characters sharing one bedroom. Verified through the run-creation API at M7; the room-picker UI waits for the M9 importer.
3. ~~`state_version` per tick~~: withdrawn by ruling (C), see `docs/p2/state-version-note.md`. State explicitly that `state_version` semantics do not change, and that `world_hash` is test-only and not part of the contract (unless you find a reason it must be; then argue it).
4. **Import and old-save fidelity fixes moved from M6** (each needs a test, fixed before M7): (a) loading `rs_core.1` saves misses `plan_complete` because old saves lack the `plan_completed` flag: rebuild from historical evidence, explicitly flag cases that cannot be restored; (b) portable import changes later movement: it treats the save-time occupant as the occupant at path-commit time and marks all historic reroutes as obstacle reroutes, so a `path_rerouted` goes missing after resume: keep the commit-time occupant and the real reroute flag; original and imported runs must produce identical events after resume; (c) portable import merges owner and holder (built-in pudding's owner becomes `null`): restore original owner, owner at action start, and current holder separately. (The same-run load `null`→holder bug stays in M6.)
5. **Contract drift added by M6**: M6-S added behaviour that is not in the contract. Read `apps/server/src/server.ts` (routes `/v1/runs/:runId/decisions` incl. the `204` path, `/v1/runs/:runId/budget` GET and PUT, the two `PUT .../:requestId` routes ~lines 1873–2070, `/usage`), `apps/server/src/database.ts`, `apps/web/src/api.ts`, and `packages/contracts/src`. For each request/response body, status code and error code the server actually uses that the schema does not define (or defines differently), specify the contract addition: name, fields, types, required/optional, status codes, idempotency keys, error codes. Cover: `204` for no due dramatic work; the server-side atomic pre-debit permit (one call + maximum possible cost, idempotent, revoke only when provably unsent) and settlement (actual usage, release difference, unknown usage keeps the hold, shown as 「待結算」); budget status (80% warn, 100% stop and freeze, which limit ran out); decision records (actor, cause, `source_event_id`, tick, order, result; `source: rule | fallback`); the versioned `action_completed` payload with joy kind and actual `fun` drop (ruling 4 in `docs/plan/README.md`).
6. **Versioning decision**: is this `cog.v1` with additive optional fields (and a minor revision marker), or `cog.v2`? Old saves and examples must keep validating. Give the rule you apply (e.g. additive optional = v1.x; changed meaning = v2) and classify every change.

## For each change, write

- current text/behaviour (cite schema line / code file:line);
- proposed schema fragment (JSON Schema, in a code block) and the `validate.py` check to add;
- examples to add or update in `docs/contracts/examples/` (positive and negative);
- migration rule for old saves (what is read, what is defaulted, what is flagged as unrecoverable);
- tests the implementer must add (file and assertion), and which M7 / spec §12 item it supports;
- which package(s) the implementer touches, so worktrees do not collide (contracts first, then engine/server/web).

End with: an ordered implementation plan (contracts PR first), a list of things you could not verify (「未查證」), 「## 需要主持人裁決」 (options + recommendation), and a short section listing every place where the server code and your proposed contract disagree (so either the code or the spec is fixed deliberately).

## Rules

- zh-TW natural Chinese; identifiers, paths, JSON stay as-is. Cite file paths with line numbers. Mark inference 「推論」, unverified 「未查證」. Never invent test counts or behaviour you did not read.
- Read these first: `docs/plan/README.md` (rulings), `docs/plan/02-spec-revision.md` (§6, §10.3, §5.14), `docs/plan/04-roadmap-milestones.md` (M6, M7, pre-M7 block), `docs/p2/m6-brief.md`, `docs/p2/state-version-note.md`, `docs/m9/consensus.md` and `docs/m9/README.md` (the import format targets `cog.v1`; keep it compatible), `docs/contracts/`.
- You may spawn GPT sub-agents if your environment offers them, e.g. one to diff server routes against the schema. You are responsible for their output.
- Final message: 3–5 zh-TW sentences on the key decisions and open questions.
