# Handoff: 觀察屋 paused, 2026-12-08 ~13:40Z

如願 paused development on 2026-12-08 13:07Z ("這裡先暫停開發，當前任務結束先寫下紀錄與交接，之後再繼續"). The task that was running (persona-web fix5) was allowed to finish, then got one test run and one review round. After that, nothing new was started, re-dispatched, merged or pushed. A copy of this note also sits on the PC, outside the repo, in the advisors' workspace.

The standing rules carry over unchanged:
- Mock only. Never call the real API and never touch keys.
- No merges without the coordinator or 如願.
- Push only to `codex/*`. The held commits below wait until 如願 says so in the thread.
- Keep local paths, usernames, session ids and model ids out of commits.
- Kill only PIDs you started.
- Stop before M7 candidate prep.
- Do not merge `codex/persona-engine`.

## Branches (local head / origin head)

| Branch | Local (PC) | Origin | State |
|---|---|---|---|
| `claude/project-thread-o34b9u` (integration) | d233fa4 | d233fa4 + this note | Condition 5 and the M8 persona paid gate are locked in docs/plan/08 §3 and 04. |
| `codex/persona-engine` | **29913ce** | e63b47b | 1 local commit ahead. Unmerged under ruling A3. |
| `codex/persona-web` | **85e2432** | bff76b9 | 2 local WIP commits ahead (fix4, fix5). Unmerged; depends on persona-engine. |
| `codex/persona-decision-materials` | **fb35bd0** | not pushed | New branch off d233fa4 with the decision materials only. |
| `codex/perf-chain` | 2bb1b44 | 2bb1b44 | Parked until after M7. Unmerged. |
| `codex/resume-order` | e916d68 | e916d68 | Unchanged. |
| `codex/resume-order-tests` | 886f4fd | 886f4fd | Unchanged. |

## Unpushed local commits on the PC (push held until 如願 says so in the thread)

- **29913ce** (`codex/persona-engine`): a condition-5 call-volume breach now fails instead of skipping. The failure message carries the totals and every scenario over +60. The JS distinctness gate stays skipped; its message points to docs/plan/05 row (e), "failed, blind match decides". Expect the branch's default `npm test` to be red until condition 5 is decided.
- **fb35bd0** (`codex/persona-decision-materials`): `docs/dev/persona-decision/`. It holds a README (a one-page zh-TW summary for 如願), data.md, four paired clips, and raw per-scenario JSON for the chain-limit sweep.
- **eaf8b6f** (`codex/persona-web`, WIP fix4): fixes for round-4 findings 1–5. 988/988 tests pass.
- **85e2432** (`codex/persona-web`, WIP fix5): rewrites the blind-match text sanitiser (`tools/blind-match/export.mjs`) as a single-pass scanner. The exact-ID map is built from ID fields only, unknown IDs become neutral labels, the leak self-check shares the same scanner, and a benchmark test keeps it under 1 s. 995/995 tests pass.

## Stashes (keep)

- `caa75d4`: 阿哲's need_weight.social and sociability go from +1 to 0. Keep until the blind match decides.
- `35e56f8`: 文文's sociability goes from +2 to +1. This tuning failed condition 5 (total 2,598).

## Waiting on 如願

### 1. Condition 5 failed (ruling A3: 如願 decides)

All runs are mock, seed `5f2c9a7e13b40d68`, 24 paired start ticks × 600 ticks.
- rs_m6.3 makes 2,034 calls and rs_m7.1 makes 2,715, which is 133.5% against a limit of 110% (2,237). 8 of 24 scenarios are over +60. The worst is 15:00, which goes from 13 to 201 (+188).
- Per game hour: rs_m6.3 makes 8.47 calls and rs_m7.1 11.31. A 30-minute 1× session comes to about 254 vs 339 calls, roughly US$0.11–0.15 vs US$0.15–0.19. These are estimates: ~4,500 input tokens per call and 232 output tokens, at Haiku 5.5 pricing.
- 10 of 24 rs_m7.1 scenarios average more than 12 calls/min at 1× (rs_m6.3: 6), so busy stretches will queue on the client limit.
- **Option A, raise the budget.** Condition 5 becomes a total of ≤134% and ≤+190 per scenario. The locked M8 persona paid gate (≤300 real calls per 30 min) must also rise.
- **Option B, cap the per-character plan_complete chain.** These results come from a measured sweep (temporary local edit, never committed):

  | Chain limit | Total | vs rs_m6.3 | Max diff | Scenarios > +60 | Condition 5 |
  |---|---|---|---|---|---|
  | 12 (current) | 2,715 | 133% | 188 | 8 | fail |
  | 10 | 2,511 | 123% | 160 | 6 | fail |
  | 8 | 1,824 | 90% | 145 | 2 | fail |
  | 6 | 1,489 | 73% | 119 | 1 | fail |
  | 4 | 736 | 36% | 62 | 1 | fail (by 2) |
  | 3 | 590 | 29% | 11 | 0 | pass |
  | 2 | 304 | 15% | 0 | 0 | pass |

  A low cap breaks the conversation cascade, so the house ends up quieter than rs_m6.3. Per-scenario counts do not move steadily with the limit (11:00: 68 calls at limit 8, 165 at limit 6), so a pass on one seed can be luck. The recommendation is not to take limit 2.
- Choices: A; B with a chosen limit; or keep it failed and unmerged. Whatever is chosen goes through the revision process: register the new thresholds first, then measure, and keep this round's failure on record.

### 2. Opening hook mystery 甲/乙 (D26)

Advisors split 2–1. 甲 is a minimal hand-written mystery now. 乙 is a package notice only, with the D26 mystery deferred to P3. The coordinator recommends 乙.

### 3. Ten or more outside viewers

The blind-match personality test needs ≥24/30 to make rs_m7.1 the default. The M7 map-recognition test needs the same viewers. Only 如願 can arrange this. The anonymised export tool lives in persona-web.

## persona-web review status (open)

Round 6 (on 85e2432) asks for changes. The performance regression is fixed (43–68 ms). The open findings are all in `tools/blind-match/export.mjs`:
- P2: an ID wrapped in underscore emphasis (`_chr_xiaoqing_`) exports unchanged and passes the self-check.
- P2: the self-check pairs underscores across event rows.
- P2: the self-check scans serialized JSON, so an ID right after `\n` or `\t` is hidden.
- P3: `__12 pt__.` loses its closing delimiter.
- P3: `pt_core...draft` is truncated, and `pt_.` aborts the export.
- P3: `obj_Q仔` matches `obj_Q` before the full alias is tried.

A scoped fix6 should scan decoded string values per field instead of serialized JSON, and treat underscore emphasis pairs only within one field. The real-browser check of ambient lines still needs an rs_m7.1 run.

## Orphan processes

None. Every process started on the PC has ended. Untracked scratch files sit in the `.codex-run/` folders of the persona-engine and persona-web worktrees and are safe to delete.

## Resume order

1. Get 如願's go-ahead in the thread to push 29913ce and fb35bd0 (and the persona-web WIP), then push them to `codex/*` only, with no merge.
2. 如願 decides condition 5 (A, B with a limit, or keep it failing) and the opening hook (甲/乙).
3. Do persona-web fix6, then review rounds until it is approved. No merge until persona-engine is decided.
4. Run the blind match and the M7 map test with ≥10 outside viewers.
5. Still deferred: `codex/perf-chain` (after M7), the deferred list in docs/plan/06, and M7 candidate prep (stop before it).
