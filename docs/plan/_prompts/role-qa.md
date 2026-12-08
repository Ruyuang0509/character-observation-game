# Your role: QA and risk lead (驗收與風險)

Output file: `docs/plan/05-verification-and-risks.md`

Audit what the plan can actually prove and what it cannot:
- For each spec acceptance criterion (§12, 1–10) state: covered by which existing test or script (cite `tests/`, package test files, `tools/eval-batch`), only partly, or not at all. Do not count a test as coverage unless you read it and it checks the property.
- Define the playtest protocol for the "first playable prototype": what to log, which metrics (e.g. wasted-decision ratio, calls per hour, cost, rule vs model action share, repetition rate, 4x-speed map recognition >= 90% per map consensus), pass/fail thresholds, and who checks (script vs owner).
- Updated risk register (spec §13): add risks raised by the RimWorld direction, apt4.0 map, BYOK in browser, interjections, Codex-written code. Each with trigger signal, mitigation, owner.
- List verification gaps where a green signal would hide a defect (e.g. tests written in the same change as the code, mock-only coverage, headless rendering vs real browser).
