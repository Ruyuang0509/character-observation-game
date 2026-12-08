Ticket COGV1-D: server budget ledger, permits, settlement and hard stop (host ticket; 06 §7, slice D of 4). Branch codex/behaviour at the integration head (slices A–C, provider permits and WEB-A merged).

The web client for this (M6-W, branch codex/ui) is already written against the merged contract; it calls exactly these endpoints and the server must match their 1.1 shapes:
- `POST /v1/runs/:runId/decisions` (paid negotiation: 201 with the dramatic cause headers / 204 when no due work; zero-budget revocation → 204)
- `GET /v1/runs/:runId/budget`
- `PUT /v1/runs/:runId/budget/limits`
- `PUT /v1/runs/:runId/budget/requests/:requestId` (permit; idempotent per request id; 409 on different body)
- `PUT /v1/runs/:runId/budget/requests/:requestId/settlement` (owner-only, no current epoch needed — ruling 4)
- `POST /v1/runs/:runId/budget/resume` returning `BudgetLimitsResponse` (§7.2); the permit PUT carries the run lock epoch, the settlement PUT does not
- The web side (branch codex/ui) is not in your worktree; treat the list above plus the contract DTOs as the exact interface, and add one server test per endpoint that validates request and response with the generated validators.
- `scheduler_mode` and budget state on run creation and run summary; `POST /v1/runs/:runId/usage` legacy cumulative path (§7.5, 204)

## Write scope

apps/server/ (src and test) and packages/engine/ only if a shared pure function is needed. Read-only: packages/provider-anthropic (reuse its exported pure upper-bound function so server and browser compute the same bound — 06:1213), packages/contracts, apps/web. If you need a contract change, stop and report.

## Build (06 §7.1–7.5 lines 803–1355; rulings 4, 5, 8 at 06:1427–1431; docs/plan/README.md ruling 2 on unknown usage)

1. Ledger in SQLite, per run, integer minimum units (nanos for USD), fixed order calls → usd → tokens (06:1064). Permit inside the run lock in one DB transaction: verify run, epoch, lease and actor, model and price table; check calls, USD, tokens and lease attempts; debit 1 call + highest possible cost + token bound; pin the four rates; record dispatch_claimed_at; idempotent by (run_id, request_id) over canonical JSON SHA-256; same id + same body → existing result without a new send right; different body → 409 (06:1207). Each separate POST (repair / truncation retry) needs its own permit with its parent link.
2. Settlement (06 §7.4, 06:1321–1329): owner-only, no current epoch; actual price = four token kinds × pinned rates; released = max(reserved − actual, 0), overrun = max(actual − reserved, 0) and recorded; tokens move from reserved to actual; calls counted once; duplicate settlement returns the original result; missing usage → `usage_unknown`, full hold kept across restart/reload (「待結算」).
3. Limits, warnings, hard stop (06:1064–1075, 04:58): defaults 600 calls / US$0.50 / 2,000,000 tokens; 80% warnings on calls and USD with USD counting settled + reserved and both numbers reported (ruling 5); exhaustion only by settled; in-flight filling the balance → waiting_for_settlement, not exhausted; `hard_stopped`, `awaiting_resume`, `waiting_for_settlement` are separate flags and any of them forbids world advancement — `/advance` returns the named stop and does not move sim_tick; save and replay keep working; 429 RUN_BUDGET_EXHAUSTED with `budget_failure` naming every exhausted dimension; insufficient_balance distinct from exhausted. Mock runs use their own unlimited ledger and can never approve a paid POST (409). Clearing a limit is not 0; 0 is an explicit hard stop.
4. Household cap: keep the existing 400 permits per rolling 30 real minutes inside the same permit transaction (PLAN-CHAIN-BUCKET), with its distinct status and retry_after.
5. Legacy cumulative `/usage` (06 §7.5, 06:1350): baseline B at the switch, mirrors with per-field max, never releases unsettled bounds; ambiguous overlap pauses new permits instead of inventing balance. Old rows without pinned rates use the historical price table if provable, else stay unknown (06:1447).
6. Paid-capability switch (ruling 8): stop the old paid path, drain or mark in-flight, check the cut-point watermark and tab upgrade, then enable per run; runs whose old ledger cannot be split pause new sends but still allow viewing and late settlement.

## Tests (06:1225–1229, 06:1321, 06:1329, M7 #9 rows in 04:102)

Count limit 5: 4th warns, 5th sends, 6th refused; calls-first, USD-first, token-first stop causes; two in-flight with balance for one; duplicate settlement; truncation retry needs its own permit; missing usage keeps the hold across restart; second tab takeover (owner-only late settlement); lost 200 then retry with the same id → no second send right; different body same id → 409; hard stop freezes sim_tick and save/replay work; resume after raising the limit; mock run permit → 409; household cap 400/401 and window expiry with an injectable clock; the 06:1321 worked example (0.50 limit, 0.30 settled, 0.10 bound, actual 0.04 → 0.34 / 0 / 0.16). Replace the legacy-private-table assertions named at 06:1329 as specified there, keeping the "migrate once" test.

Keep every existing assertion; list every existing test you changed (old → new). No non-erasable TypeScript syntax. Never touch an API key. Run `npm run typecheck`, `npm test`, `python -B docs/contracts/validate.py`, and boot the real dev server once (PORT=8797, DB under .codex-run/) to prove it starts; report numbers.
