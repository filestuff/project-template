# Without the Workflow tool, and the dispatch prompts

Read this only when the Workflow tool is unavailable and you dispatch the roles by hand, or when you need the text of a hand-dispatched planner or executor prompt. Step, section and checkpoint names (Step 5, "Push policy", P3, T6 …) are the ones listed in the map at the end of `docs/sprints/ORCHESTRATION.md`; this file holds the detail for the ones named in its title.

## Without the Workflow tool (fallback)

When the Workflow tool is not available, do by hand what the runs do — the roles, the
order and the rules are identical; only the dispatcher changes:

- **Plan** (2b): dispatch one `sprint-planner` per `plan`-route member in a single message
  (Planning dispatch prompt, below); then one `brief-auditor` per `READY` /
  `READY_WITH_QUESTIONS` member in a single message (prompt: the sprint file path in the
  planning worktree and the repo root, nothing else); `INSUFFICIENT` → continue that planner
  via SendMessage with the blocking list, then one fresh auditor. `audit`-route members go
  to a `brief-auditor` first (add `Route: audit` to its prompt); only an `INSUFFICIENT` one
  gets a planner, with the blocking list. In a gated wave, dispatch one `arbiter`
  per open question in a single message.
- **Execute** (4): dispatch one `sprint-executor` per sprint in a single message
  (Execution dispatch prompt, below), passing as spawn-time `model` what routing.json's
  `executor.<tier>` gives for any sprint that is not `standard` (the Agent tool takes a
  model, not an effort — the definition's effort applies; that is one reason the workflow
  path is the primary one). On **BLOCKED**: answer from the record if it is already decided, otherwise
  dispatch the `arbiter` (a taste question: run `decider.mjs admit` yourself, then dispatch one
  `decider` and let it finish through `decider.mjs settle`, exactly as a run does; denied for tier or risk, the arbiter rules it); deliver the answer by **continuing the same executor
  (SendMessage)** — its context is the most valuable thing it has. On **ESCALATE**:
  dispatch a fresh `sprint-executor` on the next routing tier with the handover block.
- **Review**: when an executor returns DONE, dispatch the `reviewer`(s) yourself —
  worktree path, the diff to review, the sprint file path, **nothing of the executor's
  reasoning**; three lenses for `risk: high`; a `kind: spike` sprint gets the single
  `spike` lens (`--lens spike`) whatever its risk, never the three. Dispatch a
  `finding-verifier` for each Critical finding that is not tagged `pre_existing`, one each,
  and one for the Important ones together (at most 6 to a verifier, one verdict per
  finding). Send the surviving findings to the executor (SendMessage) as a fix round;
  re-check the fixes the same way (a Critical alone, Important findings in groups of at
  most 6) with a `finding-verifier`
  handed `git diff <reviewed_head>..HEAD` (the `reviewed_head` the review returned) as the
  fix. Two rounds at most, then it is the user's. A reviewer you dispatch again takes
  `--since <reviewed_head>` and `--prior-findings <file>`.
- Dispatch reviewers with the model routing.json's `reviewer.<tier>` gives for the tier
  the sprint finished on — except the tests lens of a three-lens review, which takes
  `reviewer_lens.tests`' model unless the tier is in its `except` list.
- Compose the sprint's `outcome` line yourself, in the same grammar the runs use:
  `assigned=<tier> final=<tier> runs=<n> escalations=<n> arbiter=<n> fix_rounds=<n>
  findings=<confirmed>/<raised>`.
- Compose the `review_record` lines yourself, one per finding:
  `- <severity> (<lens>) <file:line> — <description> — fixed <sha> | refuted on
  verification: <why> | declined: <why> | pre-existing: not in this diff, offer to
  docs/TODOS.md` (a `pre_existing` finding: leave it out of the outcome line's
  `<raised>`), or `— no material issues found (…)`; then one
  `- Reviewed by: <lens> — <model> (<provider> via <transport>[; <reason>])` line from each
  review's `reviewed_by`.

Executors cannot be relied on to spawn children in either path — agents started by a
workflow never can, and environments that cap subagent nesting
(`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH=1`, the default in cloud sessions) remove the
ability from hand-dispatched ones too. That is why review, advice and escalation are the
orchestration layer's job and never the executor's.

## Planning dispatch prompt (sprint-planner subagent)

Adapt and send one per non-skipped member (fill the brackets; the agent definition at
`.claude/agents/sprint-planner.md` carries the full duties):

> You are the sprint-planner subagent for **S-NNN**. Follow your agent instructions
> (`.claude/agents/sprint-planner.md`).
>
> - Sprint file (edit ONLY this file, do not commit — it lives in the wave's planning
>   worktree): `<absolute path to backlog file inside .claude/worktrees/wave-W-<id>-plan>`
> - Repo root: `<absolute repo root>`
> - Wave roster: `S-AAA touches [...]; S-BBB touches [...]`
> - Landed since this sprint's plan_date: `S-CCC (<done-file path>), …` (or "none")
>
> Verify and deepen the sprint file against the CURRENT code, set `plan_date` if it reaches
> the readiness bar, and return the structured ≤20-line report from your instructions.

For a **post-start PLAN_GAP repair**, say so explicitly, point at the in-progress copy inside
the sprint's worktree, and remind it to commit on the sprint branch as
`S-NNN: revise plan — <reason>`.

## Execution dispatch prompt (sprint-executor subagent)

Adapt and send one per sprint — the agent definition at `.claude/agents/sprint-executor.md`
carries the full duties; the prompt carries only the per-sprint variables:

> You are the `sprint-executor` subagent for sprint **S-NNN** — follow your agent
> instructions (`.claude/agents/sprint-executor.md`).
>
> - Worktree (work ONLY here, via `git -C` / absolute paths): `<absolute worktree path>`
> - Repo root: `<absolute repo root>`
> - Wave ledger dir (your report goes here): `<repo-root>/.claude/sprint-orchestration/W-<id>/`
>
> Execute the sprint per your instructions and return the structured status (≤15 lines).

(Hand-dispatch fallback only — `sprint-flow` composes this prompt itself.)
