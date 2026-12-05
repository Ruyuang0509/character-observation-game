# Your role: Tech-spec architect (技術規格修整)

Output file: `docs/plan/02-spec-revision.md`

Produce a revision of the technical spec as a change list against `docs/character-observation-game-spec.md`:
- For each spec section that the built code (87c5eda + current tree), the P0 results, the briefs, the UX/map specs or the RimWorld study have overtaken, give: section number, what v0.1 says, what is actually built/decided now (cite files), and the replacement text or rule (spec v0.2).
- Cover at least: §4 architecture (as built: packages, server, web, provider client), §5.2 when AI decisions fire, §5.8 concurrency and contention (interjections), §5.10/§5.12 story system, §5.15 prompt structure and caching order, §6 API/contracts (diff vs `docs/contracts/` and `packages/contracts`), §7 provider, §9 errors (timeouts, no-retry, fallback), §10 cost and budget defaults, §12 acceptance criteria.
- Add a new section outline for the map/world data model required by apt4.0 (zones, walls, doors, objects, lighting state) and state which parts are engine state vs front-end only.
- Flag spec/code drift you find as concrete items (file + what differs). Do not edit the spec file itself; your output is the change list plus proposed v0.2 text.
