# Your role: Delivery lead (推進計畫與里程碑)

Output file: `docs/plan/04-roadmap-milestones.md`

Build the forward roadmap from today's state to (a) the first playable prototype being accepted by the owner and (b) the OC Studio import draft:
- Milestones M1..Mn, each with: goal, deliverables, exit criteria that a script or a named person can check, dependencies, which packages/folders it touches (so Codex worktrees can run in parallel without touching the same package), and whether it needs the owner (key, playtest, decision).
- Include the in-flight work: apt4.0 map in 4 milestones (`docs/p2/map-brief.md`), the ongoing playtest, the pending idle-behaviour decision. Show the critical path and what runs in parallel.
- Map each milestone to the spec acceptance criteria (§12) it closes.
- Put owner-blocking items (things only 如願 can do) in one list with the earliest milestone they block.
- No human-hour estimates; ordering and exit criteria only. Use the workflow in `docs/dev/workflow.md`.
