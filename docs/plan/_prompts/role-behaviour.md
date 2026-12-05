# Your role: Behaviour-system designer (角色行為系統)

Output file: `docs/plan/03-behaviour-system.md`

Turn the RimWorld study into this game's behaviour architecture, grounded in the current engine code (`packages/engine`, especially the rule fallback and decision triggering):
- Layers: needs/scores, a fixed-order think tree, job/action drivers, a storyteller/director for pacing, and where the LLM sits (spotlight moments only, per the pending decision). Give the node order, the needs list and the trigger rules for a spotlight call, with pseudocode.
- What the current code already has (cite files/functions) and the minimal changes to reach the target. Keep interjections working as decided.
- Budget math: expected LLM calls per game hour and per real 30-minute session at 1x and 4x, under the default budget (600 calls / US$0.50), using P0 numbers. Show the formula.
- The fallback when the model is unavailable/over budget/times out (mini think tree), and how the player can tell rules vs model (or why not).
- How the behaviour system uses the apt4.0 map (zones, 14 objects, doors) so idle life looks varied, and what anti-repetition rules apply.
- State explicitly what changes if the pending "rules-only idle" decision is rejected.
- Respect copyright: describe RimWorld mechanisms in your own words; no code from the study.
