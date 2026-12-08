# Budget ledger fixtures

## `076e4d8` resume-order P1-1 portable export

`076e4d8-p1-1-portable-export.json` is the unmodified HTTP response from the
real `076e4d8` `GET /v1/saves/:saveId/export?format=portable` route. Its setup
uses only the public HTTP create, claim, advance, decision, proposal, save, and
export routes. Source `evt_000060` is leased, source `evt_000061` arrives, the
060 lease expires, and the newly issued 061 decision is accepted before save.

SHA-256: `1219290cb2c5c7f7af1bd7f8bf92321df315cc68d7aeda490ea07a517ce393b0`

The archive was produced by the capture-only test invoked from
`node tools/legacy-baseline/generate-resume-order-fixture.mjs`. The generator
first compares the complete `apps/server/src` and `packages` file set and Git
blob hashes with `076e4d8`, using only read-only `git ls-tree` and
`git hash-object` commands. It refuses to run unless those server and package
sources hash to the same Git blobs as that baseline. `git hash-object` applies
the checkout's clean filters, so on a `core.autocrlf=true` checkout the check
is "identical content after Git's line-ending normalisation", not raw working-
tree bytes (CRLF does not change what the server does); `--no-filters` is
deliberately not used because it would reject every autocrlf checkout. It also
refuses to overwrite
an existing archive. Run and decision IDs come from the server, so replacing
the archival response intentionally requires updating both this digest and the
characterization table.

## `bec591a` core load baseline

`bec591a-core-load-baseline.json` is a capture from the real `bec591a` load
path, not a hand-written queue expectation. It was independently regenerated
and verified on 2026-12-07 in an isolated checkout overlay using these Git
objects from `bec591a`:

- `apps/server/src/server.ts` blob
  `4b75b20e53b3329ceb2bbc1102b4cfd233e92ead`;
- `apps/server/src/database.ts` blob
  `59f934baee4e78ba411121e4632bc6522066daf6`;
- `packages/engine` tree
  `0caeb9af5ccc0c40ffc5a2713de6ea38eadf80af`;
- `packages/contracts` tree
  `72c0d92f12d1ff12f6dfe5000b461be4db2feafd`.

The overlay used the repository's `.codex-run/legacy` convention and only
localhost HTTP. A capture-only copy of the three regressions in
`apps/server/test/server.test.ts` stopped after the `open_lease_at_1081`,
`expired_lease_at_1082`, and `rewind_to_1082_after_advance_to_1083` load
assertions. Running
`node node_modules/vitest/vitest.mjs run apps/server/test/server.test.ts
--pool=threads --maxWorkers=1 -t "matches captured bec591a"` there passed both
tests (2 passed, 160 skipped). The historical server is expected to return 201
for the later cold-import checks because the M7 import guard did not exist at
`bec591a`; those post-capture checks were not used to produce this fixture.

Each scenario records the real load response plus the stored engine state's
pending-decision array in its original order and its open-decision values.
The current regression compares all of those fields directly.

`42d04b5-ruleset-recovery.sqlite` was produced with `node tools/legacy-baseline/create-migration-fixture.mjs`, which runs the real read-only `42d04b5` server checkout, creates and saves one `rs_m6.1` run, removes its transient session row, scans for local paths, user names, and API-key patterns, and compacts the database.

`df089a0-budget-ledger.sqlite` was emitted by running the exact `df089a0` `apps/server/src/{server,database,errors}.ts` blobs against the repository's pinned engine/contracts packages, then exercising the real HTTP permit, settlement, and cumulative-usage routes. It preserves the original writer's hashes, cached responses, flat December rates, and already-migrated cumulative baseline bytes.

The original generation made two deliberate fixture-only edits. `req-fixture-unpriced` had only its `price_table_version` column changed to `legacy-private-table` so an unprovable historical price survives upgrade; its stored wire request remains the original December request. Before `req-fixture-long-rate` was authorized, the decision context's first perception text was padded to make the old writer compute an input ceiling of exactly 100,001. The pending and unknown rows, their hashes and cached responses, the long-rate row's 100/500 December rates, and the flattened usage baseline were otherwise written by the real `df089a0` server.

`extend-df089a0-fixture.mjs` loads the exact three old source blobs by their verified object hashes without invoking a Git command. The fixture retains the earlier 10-input/20-output mirror plus five-input settlement rows and now also contains the review-5 SUM vector in both posting orders: a one-call, 10-input cumulative mirror and a distinct one-call, 10-output settlement. The script creates the SUM rows through the real old HTTP routes and replaces the fixture only after the old server closes; the posting-order rows contain no manual row edits.

Databases written by `a6c5313` or `a6f8ae7` are out of scope. Those intermediate schemas were never merged or shipped and no real database was written by either version. Do not add special-case handling for their upgrade paths. For `a6c5313`, this includes duplicate paid sends across that upgrade, correcting charges already settled by that version, and its in-flight permits; the run-scoped verified-evidence breaker supersedes the last case.

## Legacy usage reconciliation

After paid dispatch is enabled, a cumulative `/usage` advance cannot prove which request-ledger rows it covers. The server marks that run `pending_reconciliation`, refuses new paid permits, and continues to allow reads, rule-only advancement, saves, loads, replay, and late settlement.

The owner confirms the ambiguity with `POST /v1/runs/:runId/budget/resume`. For calls, each of the four token fields, and USD nanos independently, resume sums the cumulative legacy mirror and the request-ledger commitment as already spent. The cumulative mirror is stored as the legacy baseline, the evidence is appended to `budget_reconciliations`, and paid permits resume only when the remaining configured limits can cover them.

## Dispatch-bound breaker operations

The breaker is stored on one run in `run_budgets`. It is set only when the server can rebuild a frozen paid-dispatch request, confirm its digest, and prove that the submitted input ceiling differs from the rebuilt request. Client-reported settlement usage does not set it, and a disabled run does not disable another run or player.

After the bound implementation has been checked or repaired, an operator can clear that run's breaker with `GameDatabase.clearDispatchBoundBreaker(runId)`. The method returns `false` when the run does not exist; do not clear the flag merely to bypass an unexplained server-recomputed mismatch.
