# The durable progress ledger, and running waves from multiple sessions

Read this when you need the ledger's file layout after a compaction, when another session shares the checkout, a lock is busy, a reservation looks stale, or the primary checkout is dirty. Step, section and checkpoint names (Step 5, "Push policy", P3, T6 …) are the ones listed in the map at the end of `docs/sprints/ORCHESTRATION.md`; this file holds the detail for the ones named in its title.

## Durable progress ledger

> **Driver.** `wave.mjs open` creates the ledger directory, `wave-plan.md` and `wave-progress.md`; `plan-record`, `record`, `relaunch`, `land` and `close` keep them current, and `wave.mjs status` reads them against git and the sprint files (which stay authoritative). The files and their formats are as below.


Conversation memory does not survive compaction; a controller that loses its place has
re-dispatched already-landed sprints — the most expensive failure mode. Keep a per-wave ledger:

- Create `.claude/sprint-orchestration/` with a self-ignoring `.gitignore`
  (`printf '*\n' > .claude/sprint-orchestration/.gitignore` — runtime scratch, never
  committed), then a subdirectory per wave: `.claude/sprint-orchestration/W-<id>/`.
- Maintain `W-<id>/wave-progress.md`: one line per sprint —
  `S-NNN | planned(date) | decisions | started | worktree=… | status=running|READY_TO_LAND|PARKED|NEEDS_CLAIM|PLAN_GAP|DIED|landed@<land-branch> | admitted(initial|after S-NNN)`.
  Update it as runs return and as you land. `.claude/sprint-orchestration/events.jsonl`
  (written by a hook on every subagent start and stop) shows which agents are running and
  for how long — `/sprint board` summarises it.
- Maintain `W-<id>/wave-plan.md`: members table (ID, verdict, plan_date, touches summary),
  constraint findings, contract edges checked, pending decisions, dispatch checklist,
  review dispositions. This is where planning-pass state survives compaction — including
  the planning-worktree path while Step 2 is in flight.
- Execution subagents write the **Completion Log into the sprint file** in their worktree
  (evidence citations, outcome, deviations, deferred, learnings — committed
  on the branch, so it lands with the code and outlives everything here) and a ≤20-line
  pointer `W-<id>/S-NNN-report.md` (sprint-file path, commit list, literal gate tail, the
  lint SUMMARY line). Step 5 reads the sprint file through `close-check.mjs --json`, never
  the body, and adds `W-<id>/S-NNN-docs-draft.md`. Save each run's returned
  `review_record` and `outcome` line to `W-<id>/S-NNN-review.md` the moment they arrive —
  you write both at land, and they must survive a compaction in between. Nothing in this directory is ever cited
  from a committed file — it is gitignored.
- After a compaction, trust this ledger + `git log` + `/sprint board` (the `in-progress/`
  set and `wave:` reservations on `main` are authoritative), never recollection. Your wave
  id is in the ledger dir name and in the reservation commit. Never start or land a sprint
  already marked `landed`.

## Running waves from multiple sessions

Two (or more) terminal sessions can drive concurrent waves on the same repo. What makes it
safe, and what to do differently:

- **Reservation before planning.** Step 1.5's locked `wave:` commit is what prevents two
  sessions from picking the same members or overlapping `touches:` — never skip it when
  waving, even solo (it costs one fast commit and makes your roster visible to the other
  session's `/sprint board`).
- **The ledger stays clean.** All planning edits happen in the wave's own planning worktree
  (2b); orchestrator edits on the primary happen only inside a lock window (2f). If you find
  the primary checkout dirty and you didn't dirty it, stop and ask the user — another
  session may be mid-transaction gone wrong.
- **Longer lock waits.** Detect a live foreign wave via `/sprint board` (reserved members,
  in-flight sprints you don't own). When one exists, pass `--wait 900` to `start.sh` and
  `merge-sprint.sh prepare` — the other wave's completion legitimately holds the lock across
  prepare→land→finish. On exit 75: `lock.sh status`; a live holder (label `start-*`/`land-*`/
  `reserve-*`, age under an hour) → retry once with `--wait 900`; older → surface to the
  user; **never steal silently**.
- **Keep lock-held pauses short.** Pre-draft completion docs (Step 5.1) so the exit-4 pause
  is seconds. The exit-3 gate re-run is irreducible; the other wave's 900s wait absorbs it.
- **Pushes cannot race.** During a wave, main-mutating transactions defer their push
  (`--no-push`); pushes serialize on the sprint-main lock through `push-main.sh` at the P1/P2/P3
  checkpoints instead. Sessions share one checkout, so a checkpoint push legitimately carries
  the other wave's local commits too — that's harmless, both waves' ledgers advance together.
  The pull/ff sync with `origin` now happens at P1 (`reserve-wave.sh`'s own push) and inside
  `push-main.sh`'s fetch + divergence check at P2/P3. A failed push (divergence, not a race —
  `push-main.sh` never auto-rebases the ledger) leaves the local commits intact with
  instructions; resolve before proceeding.
- **Stale reservations.** A crashed session leaves its `wave:` fields behind. Recovery is
  `reserve-wave.sh --release W-<id>` — but like `lock.sh steal`, only with the user's
  explicit confirmation that the other session is really dead.
- **Cross-wave staleness.** The other wave lands sprints while yours runs; your members'
  read-only premises can rot. Step 3.1's re-check catches it before dispatch; the executor's
  verify-the-brief step is the backstop.
