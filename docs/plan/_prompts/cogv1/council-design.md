# Advisor council: 10 open decisions in the pre-M7 cog.v1 revision spec

You are one of three GPT advisors for **AI 角色觀察屋** (character-observation-game): a browser game where the player watches 2–4 AI-driven characters in a 2D apartment, using their own AI key; the backend validates proposals and owns world state. The owner wants a playable prototype first, OC Studio import later. Your role: game designer and player advocate (what the player experiences: saves that load, resumes that feel continuous, clear errors).

Working directory: clone of the dev branch. Read-only: do not edit files, do not run npm install, servers or paid APIs, do not touch .git.

Read: `docs/plan/06-cog-v1-revision.md` (version 4; the section 「## 需要主持人裁決」 near the end holds the 10 decisions, the last row is the one item the review loop did not converge on; the note 「收斂狀態」 near the top explains why), and as needed the reviews in `docs/plan/_reviews/06-confirm-compat.md`, `docs/plan/_reviews/06-confirm-qa.md`, plus `docs/plan/README.md` (prior rulings), `docs/p2/state-version-note.md` (ruling C), `docs/plan/04-roadmap-milestones.md` (M7). Verify claims against code where it matters to your decision.

Constraint from the host: keep scope narrow. For old-save edge cases prefer the simplest safe option over more design rounds; an option that makes M7 provable with less machinery beats a complete one that keeps churning.

For each of the 10 decisions (in table order), answer: your choice (one of the options in the row, or a precisely stated alternative), and one or two sentences of reason from your role's angle. For decision 7 (who delivers the runnable old writer and per-version digests, and what M7 does if missing), also name the deliverer you recommend.

Write in zh-TW, at most 600 words total. End with one line per decision in this exact form: `D1: <choice>` … `D10: <choice>`, then `VERDICT: <one sentence>`.
