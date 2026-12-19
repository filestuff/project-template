# Failure handling

Read this when something in a wave goes wrong that the run card does not already name: a dead planner or run, a rejected member, a `PLAN_GAP`, a push withheld or refused, a busy lock, an orphaned worktree, or abandoning a wave. Step, section and checkpoint names (Step 5, "Push policy", P3, T6 …) are the ones listed in the map at the end of `docs/sprints/ORCHESTRATION.md`; this file holds the detail for the ones named in its title.

- **A planning subagent dies mid-edit:** its roster file may be dirty — in the wave's
  planning worktree, not the ledger. Recovery is
  `git -C .claude/worktrees/wave-W-<id>-plan checkout -- docs/sprints/backlog/S-NNN-*.md`,
  then re-dispatch or `--drop` the member (wave-plan.md records which files were handed to
  planners). The primary checkout was never at risk.
- **A member is rejected at the decision round:** pre-start this is cheap — keep the
  committed deepening, `reserve-wave.sh --drop W-<id> S-NNN`, note it in wave-plan.md.
  Removing members preserves pairwise disjointness; only *adding* members forces a re-check.
- **A run returns `NEEDS_CLAIM` / `PARKED` / `DIED`:** see "What a run returns" (Step 4; run-returns.md) —
  grant the claim, take the question to the user, or re-launch; a re-launched run
  continues from the branch (committed work persists there) and needs only `resume`.
- **BLOCKED and ESCALATE never reach you from a run** — the run answers a BLOCKED executor
  through the arbiter and moves an ESCALATE to the next routing tier itself; what it
  cannot settle arrives as `PARKED`. On the hand-dispatch fallback you do both: never
  answer an ESCALATE by telling the same executor to try again.
- **A run itself fails** (the workflow errors, or is stopped): nothing on `main` moved and
  the branch keeps every commit — re-launch it; with the same arguments the Workflow tool
  can resume from its last completed agent.
- **`land` exits 6 (paths outside claims):** see Step 5 — abort, claim, prepare, land.
- **PLAN_GAP:** the brief is wrong — fix the brief, don't abandon the sprint. Before
  re-dispatching, prepend one line to `docs/sprints/PLANNING_LEARNINGS.md` (create with a
  one-line header if absent): `- YYYY-MM-DD S-NNN PLAN_GAP: <gap class> — <root cause in
  one line>`; readers read the newest 20 entries — never delete older ones, they are the
  archive. A gap that invalidates the premises
  of **other un-started members or backlog sprints** — not just this brief — escalates
  past in-place repair: drop or finish the affected in-flight work, then route to
  `/plan recut` for the un-started remainder rather than hand-editing the backlog (a gap
  that needs a sprint the breakdown never cut, with the other sprints' premises intact, is
  `/plan amend NNN` instead)
  (a 2nd PLAN_GAP on the same sprint is the hard-stop signal to consider it). Then
  re-dispatch a
  `sprint-planner` in post-start mode against the **worktree copy** of the in-progress file
  (edits commit on the sprint branch); run `claims.mjs add` under the lock for any touches
  growth it reports (mirror in the branch copy); run a mini decision round if it raises
  questions; then re-dispatch execution. If the user instead decides to pull the sprint back
  entirely: `scripts/sprint/unstart.sh S-NNN --reason "…"` (refuses if the branch carries
  deliverable commits — then prefer `rejected/` or completion; clears the `wave:` reservation),
  then remove the worktree and branch it prints.
- **Reservation race (`reserve-wave.sh` exit 2):** another session reserved or started a
  member between your Step 1 and Step 1.5 — recompute the wave and re-confirm.
- **Start race (`start.sh` exit 2):** backlog file gone (another agent started it) or the
  sprint is reserved by another wave — drop it from your roster.
- **Ledger push withheld (exit 3 from `start.sh` / `unstart.sh` / `reserve-wave.sh` /
  `claims.mjs add` — not to be confused with `merge-sprint.sh prepare`'s exit 3, "re-run the
  gate"):** the transaction committed locally; `ledger-push.sh` refused to push
  because local `main` carries another session's unpushed code. Not a failure — continue; the
  printed `push-main.sh --expect <ids>` is the owner's to run, and your ledger commits ride the
  next permitted push. Never "fix" it with a raw `git push`.
- **`push-main.sh` exit 2 (FOREIGN code in the range):** another session's landed code is on
  local `main`. Do not push it past its owner's deploy gate: show the printed groups and ask
  the user; `--allow-foreign` only on an explicit yes.
- **Lock busy (exit 75):** another session/wave holds it — follow the exit-75 protocol in
  "Running waves from multiple sessions". Never steal silently.
- **Orphaned worktree** (sprint in `in-progress/` with no worktree, or vice-versa): see
  `/sprint board`'s orphan check before re-dispatching.
- **Abandoning a wave:** release what you hold — `reserve-wave.sh --release W-<id>` for
  unstarted members; started members are individually `unstart`ed or completed. Then, always,
  `bash scripts/sprint/push-main.sh --expect <wave ids>` before walking away (see Push policy; push-policy.md) — a deferred wave
  must never leave local `main` silently ahead of `origin`. Leave the ledger dir for the
  post-mortem.
