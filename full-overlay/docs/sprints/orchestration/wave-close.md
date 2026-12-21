# Reviewing and closing the wave (Step 6)

Read this when the wave is over and you reach the review, the proposal stage check, the wave-end checks and the P3 push, or when `wave.mjs close` stops. Step, section and checkpoint names (Step 5, "Push policy", P3, T6 …) are the ones listed in the map at the end of `docs/sprints/ORCHESTRATION.md`; this file holds the detail for the ones named in its title.

## Step 6 — Review, then close the wave

> **Driver.** `wave.mjs close [--abandon-ready]` does the mechanical part of this step: it refuses while any run is executing, parked or `READY_TO_LAND`, a landing is half-done, or `claims.mjs ready --wave W-<id>` still admits sprints (`--abandon-ready` when the user stops the wave); then it releases the reservation still held by backlog members (`reserve-wave.sh --release W-<id> --no-push`), removes the planning worktree and any `land-W-*` leftovers, stamps `closed:` in `wave-plan.md`, and prints — and saves whole as `W-<id>/close-inputs.md` — the inputs of the close brief: `pre_wave_sha`, what landed, what is deferred or parked, the guard blocks, the decider summary, the tier flags, the taste decisions, the timings, the learnings and the `UNPROVEN` criteria. It also totals the **waiting** time of the wave's landed sprints (the time they sat parked, from the `wait` / `resume` stamps that `wave.mjs record` and `relaunch` leave, reported apart from the phases) and prints one line to run for **token use by role**: `node scripts/sprint/usage.mjs --since <wave start date>`. It never runs `usage.mjs` itself, because reading the session transcripts can be slow — run it when the close brief should say where the tokens went. Everything below that needs judgment is yours: the post-wave review and its adjudication, the outside voice, the proposal stage check and write-back sweep, the wave-end checks, the push (P3) and the close brief itself. Once `closed:` is stamped the wave no longer shows in `wave.mjs status`, so keep what is left of this step in `wave-plan.md` under Review dispositions as you finish it.


The summary you show the user at the end is the **wave close brief**, one for the whole wave
in the four-part shape of `sprint-file-guide.md` §Start and close briefs: **Built** (what
landed), **Checked by**, **Deferred** (what is parked and why, and the follow-ups), **Needs
you** (what waits for the user). It lists the questions the decider answered
(`decider.mjs summary`, see "The decider" in run-returns.md) next to the taste rulings of the arbiter, and the
`UNPROVEN` criteria and permitted-but-flagged review items from Step 4's returns, and carries
the rest of what this step says to show the user. Those go inside the brief, not in a second
summary.

Also run `node scripts/sprint/guard-blocks.mjs --since <wave start>` and put its output in
that summary (`--wave W-<id>` narrows it when other sessions share the checkout, at the cost of
blocks whose worktree the hook could not see). A guard block is the guard working, but an
executor that kept hitting one (most likely an unattended run retrying something forbidden) is
worth your look, and nothing else records it.

The wave is over when no run is executing, nothing is `READY_TO_LAND` or parked, and
`claims.mjs ready --wave W-<id>` admits nothing more (or the user stops it). After its
sprints have all landed on `main`, dispatch one **`reviewer`** subagent
(fresh context) over the merged wave result on `main` — a fresh reviewer catches cross-sprint
integration issues per-sprint review can't. Hand it the landed `docs/sprints/done/<bucket>/S-NNN-*.md`
paths as a starting map (their Completion Logs carry the evidence, review dispositions and
deviations; the ledger reports are pointers). Hand it the diff base explicitly, too: `pre_wave_sha`, recorded at Step 1.5 from
`reserve-wave.sh`'s output and committed as a trailer on the wave's reservation commit — the
reviewer runs `git diff <pre_wave_sha>...HEAD` on `main`. Without an explicit base the
"merged result on main" is an empty diff and the review silently approves nothing. The same
rule applies to train checkpoint reviews (base = `pre_wave_sha` from the train's T2
reservation — see "Close the train" (T7) in train.md).

The master does **not** perform this review itself: it adjudicates the returned findings
list — fix now, send to the stage's hardening sprint, or accept — and records the
disposition in wave-plan.md. **Fix now is the default for a small finding**: one that
stays inside files this wave already changed and needs no design decision is fixed on
`main` under the lock before the wave closes, with the gate re-run, so it never costs a
sprint. Everything larger goes through `/plan amend NNN "<gap>"` when the wave serves a
proposal: amend folds it into the stage's one hardening sprint (it creates that sprint if
none is waiting in the backlog) and gives only a Critical finding a sprint of its own.
`/sprint create` is for standalone work only.

**Outside voice (conditional — at most one extra agent per wave, never per sprint).**
Dispatch a *second* fresh `reviewer` only if (a) the wave's merged diff touches the
risk-tier table in `docs/sprints/review-calibration.md`, or (b) the first post-wave review
returned any Critical. Same diff base and report paths, plus this framing: "A prior review
of this diff exists. You have NOT seen it — do not ask for it. Your job is to find what it
missed: logical gaps, unstated assumptions, a fundamentally simpler approach, missing
sequencing." Never hand it the first reviewer's findings. Where the two reviews disagree,
present the disagreement to the user as a neutral tension — both positions, batched with
the other findings — and never auto-incorporate either side; adjudicate dispositions in
wave-plan.md exactly as for the first review.

**Proposal stage check (master, once per wave).** Grep the landed sprints' frontmatter
`proposal:` fields / Context `Source: docs/proposals/NNN-…` lines for proposal citations.
For each cited stage with no remaining open sprints (`backlog/` + `in-progress/` on
`main`), set the stage's state to `delivered YYYY-MM-DD` in the proposal file (commit on
`main` under the lock, `[skip ci]`; un-staged proposals: the proposal's status, as below). For a non-final stage, report: the stage's gate is now due — offer
`/proposal NNN`. For the FINAL stage (no gate by design), and for an un-staged proposal, run
PROTOCOL Step 3.6's **success signal check** first: set the proposal's status to delivered in
the same commit only when it passes (its Outcome line goes into the landed closing sprint's
file in that commit), and say which way it went. Never fold a gate decision
into the wave close; it needs the proposal's evidence spec, not the wave report.
**Write-back sweep (same check, every cited proposal, stage finished or not).** Executors
cannot edit a proposal, so an in-flight decision that changes one reaches you as
`— proposal: pending`. If nobody writes it back here, nobody ever does: "the master
records it" is the step that got skipped. Do the following in the same locked commit:
1. Run `node scripts/sprint/decisions.mjs --proposal NNN`.
2. Write back every `PENDING` line from this wave's sprints. Edit the section to current
   truth, add the `D-n` ending `— source: S-NNN`, and replace `pending` with the id in the
   landed sprint file.
3. Read each landed sprint's `### Deviations from brief` for a change to the proposal that
   nobody tagged, and write it back the same way.
4. Name every un-started sprint of the proposal whose Binding constraints quote text that
   just changed. It is re-planned before it starts.

The sweep ends at `0 pending`.
**Where proposal state is written.** A proposal that opens with a `---` header (v1.18+):
stage state is the stage's row in its `## Status` table (State column), and proposal
status is the header's `status:` key, with `closed:` set to the date. An older proposal:
stage state is the stage's `- Status:` line, and proposal status is the `**Status**:`
line, written `delivered YYYY-MM-DD`.
(Executors skip PROTOCOL Step 3.6 — this master-side check replaces it, so simultaneous
finishers can't each see a sibling in-progress and silently drop the gate offer.)

Then close out the wave: `reserve-wave.sh --release W-<id>` if any backlog members still
carry the reservation (deferred/split members). Run `node scripts/sprint/tiers.mjs` and
relay any flag it raises — a tier whose sprints keep escalating (`UNDER`) or finishing
uncleanly (`STRAINED`) means the rubric or the routing table needs adjusting, and that is
the user's call to make on evidence, not yours to make silently. Show the user the wave's
decisions made on their behalf — `node scripts/sprint/decisions.mjs --class taste --since <wave start>` —
and take any they overturn as follow-up work. Run `node scripts/sprint/learnings.mjs`: for a
rule it flags `RECURRING`, do not just add another prose rule — run `/correct` (the `correct`
skill) and pick the highest enforcement level that works (architecture, then types, then a
lint or gate check, then a test; docs last), prove the new check fails on the past mistake,
and put it to the user as a proposed addition to the project's gate.

**Wave-end checks on merged `main` (before P3).** Each sprint's gate ran inside its own
worktree, which is blind to two things: repo-wide guard/sentinel tests that scan the whole
tree (a sibling's new file is invisible from your worktree), and integration between sprints.
Run the project's repo-wide guard tests from the primary checkout on the merged `main`, and —
if any member touched the end-to-end suite or the paths it drives — run that suite once there
too, recording pass / fail / skip counts (PROTOCOL Step 3.8). A red here is fixed on `main`
under the lock before P3.

Then **checkpoint P3 (mandatory)**: follow
the push policy chosen at Step 1 — "ask at wave end" → the deploy-gate question (Push
policy, in push-policy.md); "auto-push" → proceed; "hold" → skip the push and say so — then run
`bash scripts/sprint/push-main.sh --expect <the wave's sprint ids>` — the single
CI-triggering push of the wave — and run PROTOCOL Phase 3 Step 6's `verify-ci.sh` check
against **this** push (the command `push-main.sh` prints); it covers every
sprint in the wave in one pass. On a red run: identify the offending sprint locally by
bisecting over the wave's merge commits (each sprint's `gate.sh` already passed inside its
own worktree, so the regression is almost always an integration effect between sprints, not
a single sprint's own gate) — fix on `main` under the lock (subject `fix(S-NNN): …` naming the
offending sprint, so `--expect` attributes it — an untagged commit is `(unattributed)` and
refused as foreign), then run `push-main.sh --expect …` again
(never a raw `git push` — the fix commit becomes the new HEAD and needs the same
`[skip ci]`-guard treatment) and re-verify.

Finally, recompute `claims.mjs waves` —
newly-unblocked sprints form the next wave. Members whose `plan_date` predates the sprints
that just landed are tagged `⚠ stale plan` and re-enter Step 2a automatically on the next
wave. Repeat from Step 1 (a new wave = a new reservation + ledger dir), or report the board
and stop.
