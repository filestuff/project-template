# Landing what is ready, and rolling admission (Steps 5 and 5.5)

Read this when `wave.mjs land` or `land --finish` stops or fails, when `merge-sprint.sh` exits with a code other than its normal ones (3, 4, 5, 6, 7, 75), or when you need the hand-run landing batch or the rolling-admission procedure. Step, section and checkpoint names (Step 5, "Push policy", P3, T6 …) are the ones listed in the map at the end of `docs/sprints/ORCHESTRATION.md`; this file holds the detail for the ones named in its title.

## Step 5 — Land what is ready (orchestrator; batched, while others still run)

> **Driver.** `wave.mjs land [S-A …]` runs 5.1 and 5.4 and the first half of 5.5 for every `READY_TO_LAND` member (at most 6): `close-check.mjs --json` on each record (saved as `<id>-close-check.json`; a failing member is left out and the command to re-launch it with its failure list is printed), the docs-draft check of 5.3 (mandatory, and a stop, when another wave is live), `assemble-train.sh`, `worktree-link.sh setup`, the bare `gate.sh` once with its output in `land-gate.log` (a red gate names the implicated sprints; `main` is untouched), `merge-sprint.sh prepare` (with `--wait 900` when another wave is live; exit 3 re-runs the gate with the lock held) and `merge-sprint.sh land --sprints …`, and stops at `land`'s exit-4 pause: the lock is held and the merge is staged. The pause is yours: apply the semantic docs from the drafts, offer `pre-existing:` findings to the user for `docs/TODOS.md`, and promote plan-class learnings.
> `wave.mjs land --finish [--pre-existing-handled]` then does the rest of 5.5 and 5.6: pastes each member's saved `review_record` over its `### Review` pending line, sets its `outcome:`, runs `merge-sprint.sh finish … --no-push`, tears down and removes the integration and member worktrees and branches, and marks the members `landed`; it prints what `claims.mjs ready` now admits (5.5 below). It refuses to start while a saved review still holds a `pre-existing:` line until `--pre-existing-handled`. Neither command ever pushes. Both are safe to re-run (a re-run at the pause only reports it). A failing step is named with the script's own message, the hint for its exit code (5, 6, 7, 75) and the command to resume; to continue by hand, do the numbered steps below from the failed one.


**Do NOT fan out landings.** `merge-sprint.sh` holds the main-lock across
`prepare → land → finish`, *including the exit-4 pause where you apply the semantic docs* —
so racing completions make all but one hit the lock ceiling (exit 75). But do not land
sprints one by one either: every sprint that is `READY_TO_LAND` when you turn to landing
goes in **one batch** — one merge, one gate run, one lock transaction — and you do not
wait for the sprints still executing. Land again when more are ready.

For the batch (up to 6 sprints; one ready sprint is simply a batch of one):

1. **Check each record** (no lock):
   `node scripts/sprint/close-check.mjs --json <worktree>/docs/sprints/in-progress/S-NNN-*.md`
   and adjudicate the JSON — `ok`, `failures[]`, `counts` (evidenced/total per class),
   `deviations[]`, `learnings[]` — never the sprint body or the diff. `ok:false` →
   re-launch that sprint's run with `resume: "<the failure list>"` and leave it out of
   this batch; never fill the record yourself. (`review[]` reads `— pending: independent
   review before land` here — the review lives in the run's `review_record`, step 5.) The
   `Docs synced` / `New docs registered` / `ADR check` rows are already ticked with real
   outcomes — the run's Doc-sync phase did that; a `checklist-pending` failure means the
   run was cut short: re-launch it.
2. **Doc-sync** — nothing to do: it ran inside each sprint's run (Step 4, "Inside a run").
   Read its `doc_sync` return for step 3; never edit the rows it settled.
3. **Pre-draft the semantic docs** (no lock; mandatory when another wave is live): per
   sprint, the DOC_HEALTH rows/History entry, the INDEX `_Last updated_` line and ROADMAP
   narrative into
   `.claude/sprint-orchestration/W-<id>/S-NNN-docs-draft.md`. The exit-4 pause then becomes
   "apply the drafts" — seconds of lock-held time, not minutes.
4. **Assemble and gate — once** (no lock):
   `bash scripts/sprint/assemble-train.sh W-<id> S-A S-B …` merges the batch's branches
   into one integration branch `land-W-<id>-<n>` in its own worktree and prints `branch:`,
   `worktree:`, `merged:` and, for any member whose merge conflicted, `conflict: S-NNN
   (<paths>)` — that member is left out (the batch is not sunk): land it alone afterwards,
   or re-launch its run with the conflict as `resume`. Then
   `bash scripts/sprint/worktree-link.sh setup <integration worktree>` (links or installs its
   dependencies per `worktree-links.json`; PROTOCOL "Worktree toolchain contract") and run
   the **bare** `scripts/sprint/gate.sh` (the full gate, never `--scoped`) **in the integration
   worktree** — one gate run for the whole batch, with no lock held. Where the project set a
   scoped gate (`scripts/sprint/gate.json`), executors ran only scoped checks, so *this is the
   run that vouches for the batch*: it records a pass against the integration branch's exact
   tree, and `land` trusts that record instead of gating again (and gates itself when there is
   none).
   - **Green** → step 5.
   - **Red** → keep the output (`gate.sh 2>&1 | tee <ledgerDir>/land-gate.log`) and run
     `node scripts/sprint/gate-scope.mjs implicate --base main --branch <land-branch> --output
     <ledgerDir>/land-gate.log`: it names the sprints whose files the failure mentions (it says
     "cannot tell" when none do — then bisect). Each member passed alone, so a member it names
     went back to its run with the failure output as `resume`, or a failure naming two is an
     interaction between them. `main` is untouched either way. Recover:
     `assemble-train.sh --cleanup <branch> --force`, re-assemble without the implicated
     member(s) (or, if none are named, split the roster in half and assemble and gate each
     half); a half that is green lands; a single member that is red on current `main` goes back
     to its run with the gate's failure output as `resume`.
5. **Land the batch** (one lock transaction):
   `merge-sprint.sh prepare <land-branch>` (add `--wait 900` when another wave is live;
   exit 3 = `main` moved since you assembled — re-run the bare gate in the integration worktree,
   lock held) → `merge-sprint.sh land <land-branch> --sprints S-A,S-B,…` (it lints every
   member's record and exits 5 on an incomplete one; it checks claims and exits 6 — see
   below; with a scoped gate configured it also requires the batch's passing full-gate record
   and runs the gate itself when it has none, exit 7 if red, naming the implicated sprints;
   `main` is untouched in all three cases) → at the exit-4 pause, for each member: apply
   its docs draft (the main-owned docs only — the doc edits the run's doc-sync called for
   are already on the branch, and the Close rows are already ticked by the executor: never
   re-tick them); **replace the `### Review` section's `— pending:
   independent review before land` line with that sprint's `review_record` lines,
   verbatim** — and for each line ending `pre-existing: …` (code the sprint did not
   touch, left unfixed on purpose), offer it to the user for `docs/TODOS.md` with a
   backlink to the sprint, then write `TODOS #N` into `### Deferred`; record how the run went —
   `node scripts/sprint/frontmatter.mjs set "$(node scripts/sprint/paths.mjs find S-NNN)"
   outcome "<the run's outcome line>"` (`outcome:` is the run's tier telemetry for
   `tiers.mjs`; `summary:` is the Done-ledger sentence — different fields) (the last run's, for a sprint that was re-launched); prepend any `plan`-class `learnings[]` line to
   `docs/sprints/PLANNING_LEARNINGS.md` → `merge-sprint.sh finish <land-branch> --sprints
   S-A,S-B,… --no-push` (it commits every tracked edit you made in the primary checkout
   during the pause — README.md and AGENTS.md included — and any file created since `land`,
   and names them in the completion commit's body). Phase 3 Step 6's CI check does **not** run here — `finish`
   deferred its push; it runs once at checkpoint P3 (Step 6).
6. **Clean up**: `bash scripts/sprint/worktree-link.sh teardown <worktree>` first, for
   every worktree you remove (it must pass — in link mode, removing a worktree whose links
   are still in place can wipe the primary checkout's installs). Then
   `bash scripts/sprint/assemble-train.sh --cleanup <land-branch>`, and remove each landed
   member's worktree and branch
   (`git worktree remove .claude/worktrees/S-NNN-… && git branch -d S-NNN-…`). Mark the
   members `landed` in wave-progress.md.
7. **Admit what is now unblocked** — Step 5.5 — before you go back to waiting.

A batch whose `prepare` brings in changes (exit 3) re-runs the gate in the integration
worktree before `land`, lock held — that serialization is the point. In single-session
operation `main` moves only by ledger commits between your assemble and your `prepare`, so
exit 3 is rare and the batch's one gate run is the one you already did.

**`land` exit 6 — the branch changed files outside its claims** (lock kept, `main`
untouched; the paths are listed). Those files were never checked against the other
in-flight sprints, which is the one thing claims exist to guarantee. Do not reach for the
override: `merge-sprint.sh abort <land-branch>` (releases the lock) →
`claims.mjs add S-NNN <path…> --no-push` for the member that changed them → `prepare` →
`land` again. If `claims.mjs add`
exits 2, another sprint holds the path — a real conflict: have the executor undo that
change, or land the two sprints in sequence. `--allow-outside-claims "<reason>"` (written
into the done-file's Deviations) is for paths no sprint could contend for, and it is a
**reserved** decision — ask the user. A `GATE-SENSITIVE:` list in `land`'s output (the
commit gate, CI config, or deleted tests changed) is also reserved: confirm with the user
before `finish`, or `abort`.

## Step 5.5 — Rolling admission (after every landing batch)

A landing unblocks sprints: dependents of what just landed, and sprints whose claims
overlapped it. Do not wait for the wave to drain before starting them.

1. `node scripts/sprint/claims.mjs ready --wave W-<id> --json` — the backlog sprints that
   can start **right now**: every dependency landed, claims disjoint from everything in
   flight and from other waves' reservations, and pairwise disjoint among themselves. Its
   `blocked` list says why each of the others cannot (`depends on S-x (in-progress)`,
   `claims overlap S-y (in flight)`, `no claims`, …).
2. Nothing ready → go back to waiting for runs. Otherwise the new members join **this**
   wave — same id, same ledger, same review base:
   `bash scripts/sprint/reserve-wave.sh --add W-<id> S-X S-Y --no-push` (exit 2 = a claim
   race or an unknown wave — recompute). A wave the user capped at N keeps at most N
   sprints in flight: admit only as many as have landed.
3. Plan them — Step 2, over the new members only (2a's skip check first: members certified
   just-in-time skip straight to 2e) — then Step 3 (start + worktree) and Step 4 (one
   `sprint-flow` run each). Admission never changes the autonomy mode or the push policy
   the user chose at Step 1; tell them in one line what joined ("admitted S-X, S-Y —
   unblocked by S-A").

**Lookahead planning.** While runs are executing and you have nothing to land, you may run
Step 2 early for sprints that will become ready when in-flight work lands (the `blocked`
entries whose only reason is a dependency or overlap with a sprint of this wave) — in the
planning worktree, uncommitted. Their plans are provisional: Step 3.1's staleness
re-check runs when they are actually admitted, and a member whose dependency landed
differently than planned goes through `plan-flow` again.
