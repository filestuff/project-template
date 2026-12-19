# Planning a wave (Steps 1, 1.5 and 2)

Read this when you open a wave, or when a planning pass returns anything but a clean result: how the roster is computed and reserved and how every member's file is made execution-ready, with what `wave.mjs open` and `wave.mjs plan-record` run and how to continue by hand if they stop. Step, section and checkpoint names (Step 5, "Push policy", P3, T6 …) are the ones listed in the map at the end of `docs/sprints/ORCHESTRATION.md`; this file holds the detail for the ones named in its title.

## Step 1 — Compute the wave

> **Driver.** `wave.mjs open` with no members runs 1.1 read-only (`claims.mjs waves`, then per member its id, points, `risk`/`tier`, plan status and open-question count) and stops for the user's answers in 1.2. By hand: run `claims.mjs waves` and gather the same facts from the files' frontmatter.


1. `node scripts/sprint/claims.mjs waves`. Take **Wave 1's startable members** — the `backlog`
   entries. Skip anything tagged `(in flight)` (another agent already owns it), `(reserved
   W-…)` for a wave id that is not yours (another session's roster — treat like in-flight),
   or `⚠️ no claims` (it isn't parallel-safe — run it solo via plain `/sprint start`). Members
   tagged `⚠ unplanned` or `⚠ stale plan` stay in the wave — Step 2 plans them before dispatch.
2. Present the set to the user and confirm — per member: ID, goal, points, `risk`/`tier`,
   plan status (`plan_date` or unplanned/stale), and open-question count. A wave of 2–4 is
   typical; more than that, ask whether to cap it. In the same confirmation settle the two
   things that would otherwise interrupt the wave later (AskUserQuestion):
   - **Autonomy** (`docs/DECISION_POLICY.md`): **gated** *(recommended, the default)* —
     mechanical and taste decisions are made and recorded, taste ones are listed for you at
     the decision round and the wave close, reserved ones are always asked; or
     **interactive** — taste decisions are asked too.
   - **Push policy** for the wave's code-bearing push (P3): **ask at wave end**
     *(recommended when a platform auto-deploys main)*, **auto-push**, or **hold**.

## Step 1.5 — Reserve the wave

> **Driver.** `wave.mjs open S-A S-B … --autonomy gated|interactive --push ask|auto|hold [--train] [--no-push]` runs the reservation below, creates the ledger directory with `wave-plan.md` (carrying `autonomy:`, `push_policy:`, `pre_wave_sha:` and the planning worktree path) and `wave-progress.md`, runs 2a, and creates the planning worktree of 2b when any member is not `skip`. It is safe to re-run: it completes whatever a partial run left, and `--dry-run` shows each step with what is already done marked.
> If it exits 1 it names the failed step, the script's own message and the command to resume. To continue by hand, do the numbered steps below from the failed one. Exit 2 from `reserve-wave.sh` (below) is passed through with the hint to recompute the roster with `wave.mjs open`.


`bash scripts/sprint/reserve-wave.sh S-A S-B …` — a locked `main` commit that mints the wave
id (`W-<date>-<hex>`, printed) and writes `wave: W-<id>` into each member's frontmatter.
From this commit on, `claims.mjs` treats the members as claim holders: another session's wave
can neither reserve them nor reserve/start anything whose `touches:` overlap theirs. This is
**checkpoint P1** (see Push policy, in push-policy.md): the script pushes as usual, and its commit carries
`[skip ci]`.

- Exit 2 (member gone / already reserved / claims overlap): another session moved first —
  recompute Step 1 and re-confirm a smaller or different roster.
- Record the wave id and the printed `pre_wave_sha` (also committed as a trailer on this
  reservation commit — Step 6 needs it as the post-wave review's diff base), then create the
  wave's ledger dir (see Durable progress ledger, in sessions-and-ledger.md): `.claude/sprint-orchestration/W-<id>/`.
- A member that later leaves the roster is released at that moment with
  `reserve-wave.sh --drop W-<id> S-NNN`; the whole reservation is released at wave end (or
  abandonment) with `--release W-<id>`.

## Step 2 — Plan the wave

The sprint file is each execution subagent's **entire brief** — a thin file makes a thin
agent. This step brings every member's file to execution-ready before anything starts.

> **Driver.** `wave.mjs open` runs 2a for you (`plan-route.mjs <members> --json`) and prints each member's route with the head of its reason (`stale`, `thin`, `no-plan-provenance`, `risk-high`, …); the routes are in `wave-plan.md`'s Members table. By hand: the one call below. An unreadable answer is `plan`, never `skip`.

**2a — Route (mechanical, no body reads).** One call for the whole wave, from the primary
checkout, before the planning worktree exists:
`node scripts/sprint/plan-route.mjs S-A S-B …`. It prints one line per member — `skip`,
`audit` or `plan` — with its reason, and reads only git history and the files; it never fails
(an error for a member prints `plan` with the error as the reason). If the script is missing
or cannot run, treat every member as `plan`.

- **`skip`** — the old skip conditions, unchanged: `plan_date` is set, no `depends_on` sprint
  has `end_date` after it (i.e. not `⚠ stale plan`), `touches:` is populated. For skipped
  members, still grep their unchecked `## Open Questions` items (`- [ ]` lines) and feed any
  into the decision round (2e). A wave planned just-in-time via `/sprint plan` typically
  skips everything.
- **`audit`** — a fresh brief that `/plan` cut: nothing it stands on has changed on `main`
  since it was last written, and no section is thin. A `brief-auditor` cold-reads it
  **first**; the planner runs only if the audit finds it insufficient. Nothing is certified
  without that cold read.
- **`plan`** — the brief is stale (a `touches:` path, a cited path, or a dependency changed
  or landed after it was written), thin (an empty or template-text section, or a lint
  failure), has no `touches:`, was never cut by `/plan`, or is `risk: high` (an already
  certified high-risk member still `skip`s). On a high-risk brief the planner proves the
  safety fact by running something; the auditor only checks that it is stated. The planner
  runs first, as before.

Pass each non-skipped member's route to `plan-flow` (2b). 2c can still pull a `skip` or
`audit` member back to a planner (a CROSS_SPRINT signal that implicates it): re-launch
`plan-flow` for it with `route: "plan"`. If **every** member skips, no planning worktree is
needed — go straight to 2e.

> **Driver.** `wave.mjs open` has already created the planning worktree named below (`git worktree add … -b wave-W-<id>-plan main`); launch `plan-flow` over the members whose route is not `skip`. When the run returns, save its return to a file and run `wave.mjs plan-record <result.json>`. It does the stamping that the two paragraphs below beginning "For every `certified_by_audit` member" and "For every `uncertified` member" describe: `plan_date` (and `tier` / `tier_reason` where the file's own is null) on every `certified_by_audit` member and `plan_date null` on every `uncertified` one, with `frontmatter.mjs set` in the planning worktree; it writes the verdicts, audits, routes and any `CROSS_SPRINT` / `CONTRACT_DRIFT` signals into `wave-plan.md` (a generated block, replaced on a re-run), saves the return as `plan-result.json`, and prints the routes line, the `ask` questions in full, and the `uncertified` and `missing` members. It decides nothing and is safe to re-run (`--dry-run`, `--json`). The hand-run form follows.

**2b — Planning pass (one workflow run, in a planning worktree).** First create the wave's
planning worktree:
`git worktree add .claude/worktrees/wave-W-<id>-plan -b wave-W-<id>-plan main`.
Then launch the **`plan-flow`** workflow over the non-skipped members, each with its 2a route:

```
Workflow({ name: "plan-flow", args: {
  waveId: "W-<id>", repoRoot: "<abs repo root>", autonomy: "<gated | interactive>",
  rosterSummary: "S-AAA touches [...]; S-BBB touches [...]",
  members: [{ sprint: "S-NNN", file: "<abs backlog-file path INSIDE the planning worktree>",
              landedSince: "S-CCC (docs/sprints/done/…), …",      // or "none"
              route: "<audit | plan — from 2a>" }],                // absent = "plan"
  routing: <the parsed contents of scripts/sprint/routing.json>
} })
```

Each member flows on its own through three stages — no member waits for another. A `plan`
member runs Plan then Audit; an `audit` member runs Audit first and Plan only if it fails:

1. **Plan** — a `sprint-planner` verifies and deepens the member's file against current
   code, and **assigns its `tier:`** — how hard the work is, which decides the model and
   effort that will execute and review it (`docs/sprints/tier-rubric.md`). The planner has
   just read the code; `/plan`'s tier was provisional. Each verdict carries `tier` and
   `tier_reason`. Planners edit their (pairwise-distinct) files in the worktree; the primary
   checkout — the ledger — **stays clean throughout**, so other waves' locked
   transactions are never blocked by this pass.
2. **Audit** — a `brief-auditor` cold-reads the file as its future executor, and checks
   independently any claim that the sprint is `routine` (the cheapest setting — a downgrade
   that does not hold is a blocking item). A planner
   cannot certify the brief it wrote: its `plan_date` is provisional until a fresh reader
   agrees. `INSUFFICIENT` → one planner repair round with the auditor's blocking list →
   one re-audit. On the **audit route** the auditor is the only reader, so it also does what
   the planner would have: it spot-checks the brief's citations and symbols, confirms
   `touches:` covers the `Files:` lists, and confirms the `tier:` (a tier it cannot confirm,
   or a citation that does not resolve, is a blocking item), and, given the wave roster,
   reports the same `CROSS_SPRINT` / `CONTRACT_DRIFT` signals a planner would (it reports,
   2c decides). `SUFFICIENT` certifies the brief
   with **no planner run**. That first read runs at the `brief-auditor-first` effort in
   `routing.json` (`high`), above the ordinary audit's, because it carries the planner's
   verification. `INSUFFICIENT` sends the member to the planner — a full pass,
   given the auditor's blocking list — then one re-audit.
3. **Decide** (gated runs) — each open question goes to the `arbiter`, which classifies
   it under `docs/DECISION_POLICY.md`. On the audit route the questions are the ones the
   auditor found open in the file.

The run returns `verdicts` (each with its `audit`, its `route` and `planner_ran`), `routes`
(per member: the route, whether the planner ran, and `outcome` — `planned`, `audit-only` or
`audit-then-planned`; show the user that line, it is the saving), `certified_by_audit`,
`missing` (planners that died — re-launch for those members, or `--drop` them),
`uncertified`, `decided` and `ask`.
For every **`certified_by_audit`** member — no planner ran, so no one has written `plan_date`
— the orchestrator stamps the file in the planning worktree (2d copies it with the planners'
edits): `node scripts/sprint/frontmatter.mjs set <planning-worktree file> plan_date $(date +%F)`,
and, when the file's `tier_reason:` is null, `… set <file> tier_reason "<the returned
tier_reason>"`.
For every **`uncertified`** member — still insufficient after the repair round — run
`node scripts/sprint/frontmatter.mjs set <planning-worktree file> plan_date null` and
surface it in the decision round (2e) as defer / proceed-anyway, exactly like a
`NOT_READY` verdict. Record each verdict, route and audit in wave-plan.md.

**2c — Wave constraints check.** Always (orchestrator, mechanical): after the planners
return, re-run the wave math **against the planning worktree** (it holds the corrected
`touches:`): `SPRINT_ROOT=<planning-worktree> node scripts/sprint/claims.mjs waves` and,
per member, `SPRINT_ROOT=<planning-worktree> node scripts/sprint/claims.mjs check --sprint
S-NNN` — touches corrections may have broken pairwise disjointness; a member that now
overlaps drops to a later wave (`reserve-wave.sh --drop`). Step 3's `start.sh` re-checks
claims against the live ledger anyway — including the wave's own members, since a parallel
wave's members run concurrently — and that check is authoritative. Scan the
`CROSS_SPRINT` / `CONTRACT_DRIFT` lines on the verdicts, whichever agent raised them (a
planner, or the auditor of an audit-route member). Record everything in the wave's
`wave-plan.md`. **Conditionally**: if any CROSS_SPRINT signal fires (e.g. a shared file all
members need, contract misalignment between members), dispatch one **`wave-planner`**
subagent to read the affected sprint files + code and propose a reshape — classic outcome:
extract a **foundation sprint** that the members then `depends_on` (create it via
`/plan amend NNN` when the members serve a proposal, so the new sprint carries the
proposal's constraints and lands in its Plan record, or via `/sprint create` for
standalone work; then `/sprint plan` it, add the edges with `frontmatter.mjs set`, and
recompute waves; affected members drop out of this wave — `--drop` them).

**2d — Locked commit #1 (deepen).** `lock.sh acquire wave-plan-deepen-W-<id>` → copy the
planners' edits (and 2b's `plan_date` stamps) onto the ledger:
`cp <planning-worktree>/docs/sprints/backlog/<file> <root>/docs/sprints/backlog/<file>`
per roster file (a plain copy — the planners' edits are uncommitted working-tree state in
the planning worktree, so `git checkout <branch> -- <path>` would NOT see them; the copy is
safe because reserved files cannot move on `main` — only lifecycle scripts move them, and
they are reserved) → `node scripts/sprint/regen.mjs` (the waves block depends on touches) →
commit `sprint: wave-plan deepen W-<id> — S-A,S-B,… [skip ci]` (explicit backlog-file paths +
INDEX/ROADMAP, `--no-verify`) → release (no push — the commit carries `[skip ci]` and rides
the next checkpoint). Deepening is committed even for members that later drop — the work
keeps its value and its `plan_date`.

**2e — Decision round (no lock held).** `plan-flow` has already classified the planners'
questions (`docs/DECISION_POLICY.md`):

- **`decided`** — the arbiter's mechanical and taste rulings, each with its record line.
  They go into 2f as written. Nothing to ask.
- **`ask`** — reserved questions (with the arbiter's stake, options and recommendation),
  plus any question the arbiter did not rule on. Batch them into AskUserQuestion calls
  (≤4 questions each), labeled `S-NNN Q-A: …` (`Q-`, never `D-`: a proposal's register
  owns the `D-n` names, and a sprint-local "D-B" next to them reads as one).

Then show the gate brief once: the **taste** rulings from `decided`, numbered, one line
each (decision — principle — rejected option). The user accepts them with a word or
overturns any by number; an overturned one is re-recorded as `reserved, user`. Mechanical
rulings are not listed — they are in the record. In an **interactive** wave `decided` is
empty and every question is in `ask`.
More than ~8 total questions is a planning smell — the per-planner cap is 2–3; push back
rather than relay a quiz. `NOT_READY` / `SPLIT_SUGGESTED` verdicts and uncertified members
are always the user's — defer / split / proceed-anyway — never silently drop a member
(and `--drop` whatever the user defers).

**2f — Apply decisions + locked commit #2.** Entirely under the lock (the orchestrator's
own edits take seconds — the ledger must not sit dirty outside it):
`lock.sh acquire wave-decisions-W-<id>` → append each answer to the sprint file's
**Pre-Sprint Decisions** section in the policy's record grammar —
`- YYYY-MM-DD (wave, <class>, <arbiter|user>): [decision] — principle: … — rejected: … — undo: …`
(the arbiter's RECORD line verbatim; for a user answer, `(wave, reserved, user)`) — check
off the answered Open Questions items, apply any option-implied edits the planner
pre-declared → **write back** any answer that changes what a member's proposal says (a
departure the user chose, a Goal or stage outcome narrowed or widened, a Binding
constraint waived): edit the proposal section to current truth, add its `D-n` ending
`— source: S-NNN`, and end the Pre-Sprint Decision `— proposal: D-n` — same commit →
re-run `claims.mjs waves` if decisions shifted touches → commit
`sprint: wave decisions W-<id> — S-A,S-B,… [skip ci]`, release (no push — see Push policy).
Zero questions → 2e/2f collapse to nothing. Finally remove the planning worktree (`--force`:
it still holds the planners' uncommitted edits, which 2d already copied and committed):
`git worktree remove --force .claude/worktrees/wave-W-<id>-plan && git branch -D wave-W-<id>-plan`.
