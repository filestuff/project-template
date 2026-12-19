# The serial train (`/sprint train`)

Read this only when running a serial train (`/sprint train`): the protocol T1–T7, its stops and its failure deltas. Step, section and checkpoint names (Step 5, "Push policy", P3, T6 …) are the ones listed in the map at the end of `docs/sprints/ORCHESTRATION.md`; this file holds the detail for the ones named in its title.

A **train** is the serial dual of a wave, for a chain of sprints that cannot parallelize —
each depends on the previous, or their `touches:` overlap, so `claims.mjs waves` degenerates
to one sprint per wave. Running such a chain as N solo lifecycles (or N one-member waves)
repeats the full ceremony per sprint: worktree + branch + deps install, a three-phase merge
queue, a CI-triggering push, a CI-green wait. A train collapses that: **one reservation for
the whole chain, one long-lived worktree/branch carrying all code, fresh executors dispatched
one at a time, and landings batched every K sprints** (default K=3) into one `--no-ff` merge,
one push, one CI run — N sprints cost ceil(N/K) CI runs instead of N.

Everything not stated in this section is inherited from the wave protocol verbatim: the
division of labor (master never reads code, diffs, or sprint bodies), Push policy and the
`[skip ci]` convention, worktree mode (`git -C`, never EnterWorktree), what a
`sprint-flow` run does and returns (Step 4), the hand-dispatch fallback, the durable ledger, Roles and models (dispatch by agent name; the
executor's model follows the sprint's `tier:` per routing.json), the decision policy,
ESCALATE handling, the `land` claims check (exit 6), multi-session rules, and Failure
handling.

What is structurally different from a wave:

- **One branch, boundary SHAs.** Deliverable commits for every member accumulate on
  `train-W-<id>` (`S-NNN:`-prefixed). After each member's last commit, record its
  **boundary SHA** (`git -C <wt> rev-parse HEAD`) in the ledger — that is the per-sprint
  attribution, bisect grain, and rollback point; no per-sprint branches or tags.
- **Ledger-sync merges.** Each `start.sh --no-push` commit lands on `main`, not the branch —
  so after every start, run `git -C <wt> merge main -m "train: sync ledger after start
  S-NNN"`. Conflict-free by construction: between checkpoints `main` moves only via
  lifecycle/generated-doc commits the branch never edits (PROTOCOL invariant). This also
  keeps checkpoint `prepare` a near-no-op in single-session operation.
- **Board truth vs train truth.** `in-progress/` on `main` stays authoritative for claims:
  between checkpoints up to K members legitimately sit there (accurate — claims held, code
  unlanded). The `in-progress/ → done/` moves happen **only at the checkpoint land** — moving
  earlier would let another session's dependency check treat unlanded code as satisfied.
  Inside your own train, an earlier member with a recorded DONE boundary counts as a
  satisfied dependency for the next member; PROTOCOL Phase 1's "in flight by a parallel
  agent" warning does not apply to your own train's members.
- **The reservation is longer-lived.** The whole chain's `touches:` are held against other
  sessions for the train's full duration — inherent to serial work; expect to starve
  overlapping foreign work longer than a wave would.
- **Autonomy contract.** The confirmation at Step T1 authorizes the whole chain: a train
  runs in the policy's **unattended** mode (`docs/DECISION_POLICY.md`). Between sprints
  the master proceeds without asking; executor OPTIONS and planner questions go to the
  `arbiter`, and its mechanical and taste decisions are recorded in Pre-Sprint Decisions
  with its RECORD line (`- YYYY-MM-DD (train, taste, arbiter): [decision] — principle: … —
  rejected: … — undo: …`) plus one line in train-progress.md — the T7 close lists the
  taste ones for the user. A `reserved` return is never auto-answered: it is hard stop (4); so is a `PARKED` question
  from the decider (`question.from: decider`) — the train cannot proceed past it. Checkpoint pushes follow the **push policy chosen at
  T1**; when "ask at each checkpoint" was chosen, that pause is a *scheduled* stop like the
  decision round — not a hard stop. The **only four hard stops**: (1) a second PLAN_GAP on
  the same sprint; (2) a red checkpoint CI not cured by one targeted fix; (3) a delta-refresh
  `NOT_READY`/`SPLIT_SUGGESTED` verdict; (4) an irreversible / architectural / security /
  spend tradeoff the ladder cannot rank.
- **Gate economics.** Executors run `gate.sh --scoped --sprint S-NNN` before each commit: the
  full gate while the project has no scoped command (`scripts/sprint/gate.json`) — nothing
  changes until it opts in — otherwise only what the changed files need, with the full gate
  once per landing (the batch's gate run, or `land`'s own) and always in the worktree for
  `critical` / `risk: high` sprints. Loosening that is the user's call. Separately, opt-in
  `--fast-gate` (the user must ask for it): executors run only the cheap static
  subset per commit, with the full `gate.sh` mandatory at every sprint boundary (DONE
  requires it green) and at checkpoint `prepare` exit-3 re-runs. Tradeoff: mid-sprint
  commits may be broken — intra-sprint bisect degrades; boundaries stay green.

## Train protocol

**T1 — Compute + confirm the train.** `node scripts/sprint/claims.mjs waves`; take the
user's ordered chain S-A … S-N. Validate: every member's `depends_on` is in `done/` or
earlier in the chain; skip members `(in flight)` or reserved by a foreign wave; **warn** on
adjacent members that are dep-independent and touches-disjoint ("these would parallelize —
consider `/sprint wave`"); ask before exceeding ~10 members. Present per member: ID, goal,
points, plan status, open-question count — and the autonomy contract: "after the decision
round I run unattended; planned stops are checkpoints every K sprints and the four
hard-stop events." In the same confirmation, ask the **checkpoint push policy**
(AskUserQuestion — each checkpoint push deploys via any connected platform):

- **Ask at each checkpoint** — pause for the deploy-gate question before every
  `push-main.sh`. *(recommended when platforms auto-deploy main)*
- **Auto-push** — this T1 confirmation authorizes all checkpoint pushes; no further asks.
- **Hold until train end** — checkpoints land locally without pushing; one deploy-gate ask
  before the final T7 push. *Caveat: no origin backup of landed code mid-train.*

**T2 — Reserve the whole chain.** `bash scripts/sprint/reserve-wave.sh --train S-A … S-N` —
`--train` lets the chain's members overlap each other (in-flight sprints and other waves'
reservations still block); without it overlapping cars are refused. The
wave id doubles as the train id, and this is checkpoint P1 (the train's one origin-sync
push, `[skip ci]`, zero CI). Record the printed `pre_wave_sha` alongside the wave id — T7's
close-the-train review uses it as the diff base. Create `.claude/sprint-orchestration/W-<id>/` with
`train-progress.md` + `train-plan.md` (same roles as wave-progress/wave-plan; progress
lines are `S-NNN | started | DONE boundary=<sha> | report=… | landed@ckpt-n`).

**T3 — Plan the train upfront.** Wave Step 2 (2a–2f) verbatim over **all** members: one
`plan-route.mjs` call over the whole chain (each car's route goes to `plan-flow`), one
planning worktree, parallel `sprint-planner` / `brief-auditor` fan-out by route, constraints check (2c's per-member
`claims.mjs check` takes `--train W-<id>` — overlap between cars is expected), locked deepen
commit, **one batched decision round covering the entire chain** (the single biggest
autonomy lever), locked decisions commit. A CROSS_SPRINT "shared foundation" signal in a
serial chain usually means "make it the first car" — reorder rather than reshape.
`NOT_READY` / `SPLIT_SUGGESTED` members are dropped (`reserve-wave.sh --drop`) or the chain
re-cut **now** — never mid-train.

**T4 — Open the train.** `start.sh S-A --wave W-<id> --train --no-push` →
`git worktree add .claude/worktrees/train-W-<id> -b train-W-<id> main` (once; never
EnterWorktree) → `worktree-link.sh setup` (env files; links in link mode — install mode adds
one `{{PACKAGE_MANAGER}}` install). Record the base SHA
in train-progress.md.

**T5 — The sprint loop** (strictly serial, per member i):

1. **Start + sync** (i > 1): `start.sh S-i --wave W-<id> --train --no-push` (`--train`:
   claims held by your own earlier and later cars don't block; without it, any car that
   overlaps another fails with exit 2), then the ledger-sync merge into the branch.
2. **Delta refresh (mechanical, master-only — no code reads).** `planStatus` is blind
   mid-train (dep `end_date`s flip only at checkpoints), so screen staleness yourself: take
   the predecessor's `deviations[]` from its `close-check.mjs --json` output and its
   Produces lines, and grep S-i's brief citations against the predecessor's `touches:`. Clean → dispatch. Dirty → one
   `sprint-planner` in **post-start mode against the worktree copy** (commits
   `S-i: revise plan — train delta` on the branch); auto-decide its new questions via the
   ladder where an option is recommended + reversible + small-blast-radius, else hard stop.
3. **Launch** one `sprint-flow` run for S-i (wave Step 4's call; before the first launch, show
   the user one **wave brief** for the whole chain, as in Step 4) with `mode: "train"`,
   `autonomy: "unattended"`, the train worktree as `sprint.worktree`, and
   `sprint.diffBase` = the predecessor's **boundary SHA** — the run's reviewers then diff
   `<base>..HEAD` (S-i's commits only), not `main...HEAD`. One run at a time: the train is
   serial.
4. **Act on what the run returns** (wave "What a run returns"): `NEEDS_CLAIM` →
   `claims.mjs add S-i <path> --no-push` under the lock (S-i is in `in-progress/`, so the
   precondition holds) and re-launch with `resume`; `PARKED` with a `reserved` question is
   hard stop (4); `PARKED` on review findings that survived two fix rounds is a hard stop
   too — a train never lands over an open Critical. At either hard stop, when
   `scripts/orca/escalate.mjs` exists, run it before stopping so the workspace is flagged in
   Orca's sidebar; the question itself is asked in the session.
5. **On `READY_TO_LAND`:** evidence check via `close-check.mjs --json` on the worktree's
   in-progress file (structured output only, never the diff; `ok:false` → re-launch with
   the failure list as `resume`); record the boundary SHA (`git -C <wt> rev-parse HEAD`) +
   status line in train-progress.md; save the run's `review_record` and `outcome` line to
   `W-<id>/S-i-review.md`; pre-draft its semantic docs into `W-<id>/S-i-docs-draft.md`
   from the run's `doc_sync` return (doc-sync ran inside the run, against the boundary
   range, and the executor already ticked the Close rows).
6. **Checkpoint due** (i ≡ 0 mod K, last member, or any pause/abort)? → T6, then continue
   the loop.

**T6 — Checkpoint land** (one lock transaction, at a sprint boundary only):
`merge-sprint.sh prepare train-W-<id>` (exit 3 → full `gate.sh` in the worktree, lock held)
→ `merge-sprint.sh land train-W-<id> --sprints S-A,S-B,…` (with a scoped gate configured it first
runs the full `gate.sh` in the train worktree unless a passing record exists for the branch's
tree — once per checkpoint, lock held, exit 7 and `main` untouched if red, naming the implicated
sprints; then one `--no-ff` merge; per-sprint
done-moves + status/end_date flips; one regen; exit 4) → apply the segment's pre-drafted
docs, paste each member's saved `review_record` over its `### Review` pending line, and
set each done-file's `outcome` (seconds) → `merge-sprint.sh finish train-W-<id> --sprints S-A,S-B,… --no-push` →
push **per the T1 push policy**: "ask-each" → deploy-gate question, then
`bash scripts/sprint/push-main.sh --expect S-A,S-B,…` (the landed ids); "auto" → that
`push-main.sh --expect` directly; "hold" → skip the
push (the segment stays local until T7). When pushed, it is **the checkpoint's single
CI-triggering push** — verify CI green once (PROTOCOL Phase 3 Step 6); a held segment
carries the CI check to whichever later push lands it. Update train-progress.md
(`landed@ckpt-n`).
**Red CI:** the segment's boundary SHAs narrow a first-parent bisect to one sprint in ≤2
steps; fix on `main` under the lock (`fix(S-NNN): …` subject), `push-main.sh --expect …` again
(never raw `git push`), re-verify.
Not cured by one targeted fix → hard stop; the batched land gives a clean escape hatch —
`git revert -m 1 <segment-merge-sha>` undoes the whole segment in one commit (surface to the
user first).

**T7 — Close the train.** After the final segment: one fresh `reviewer` over merged `main`
(hand it the landed `done/` file paths, plus `pre_wave_sha` from T2's reservation as the explicit diff
base — `git diff <pre_wave_sha>...HEAD` on `main`; same rule as the wave review in Step 6, an
implicit branch-vs-main diff on `main` is empty; small fixes on `main` under the lock ride
the final push, larger ones go to the stage's hardening sprint through `/plan amend` as in Step 6; Step 6's conditional outside-voice
second pass applies here too, with the same `pre_wave_sha` base) → run wave Step 6's
**proposal stage check** over the whole train's landed sprints → run
`node scripts/sprint/guard-blocks.mjs --since <train start>` and put it in the closing summary (Step 6 says why) →
`reserve-wave.sh --release W-<id>` for never-started
members → final push per the T1 policy (auto → `push-main.sh --expect <train ids>`; otherwise
the deploy-gate question first — under "hold" this is the train's one code-bearing push) + CI
verify → `worktree-link.sh teardown .claude/worktrees/train-W-<id>` →
`git worktree remove .claude/worktrees/train-W-<id> && git branch -d train-W-<id>` →
recompute `claims.mjs waves`, report the board, and show the **wave close brief** as in wave
Step 6 (the train's taste rulings and decider summary go inside it), then stop.

## Train failure handling (deltas from the wave table)

- **PLAN_GAP:** as in waves (learnings line, planner post-start repair on the branch,
  re-dispatch) — but a **second PLAN_GAP on the same sprint is a hard stop**, not another
  repair loop.
- **Mid-train abort (user or hard stop):** rescue any partial member
  (`git branch rescue/S-i <branch-tip>`), reset the train branch to the last recorded
  boundary, run an immediate T6 checkpoint over the DONE prefix (always landable —
  boundaries are gate-green), then `unstart.sh S-i` for the aborted member. Caution:
  `unstart.sh`'s deliverable-commit guard keys off an `S-NNN-*` branch name and cannot see
  the train branch — check for non-disposable partial work yourself before unstarting.
  Release leftovers (`--release`), final `push-main.sh --expect <train ids>`, keep the ledger dir for the
  post-mortem. Never leave local `main` ahead of `origin`.
- **Executor dies:** fresh dispatch pointed at
  `git -C <wt> log <boundary>..HEAD` — committed work persists on the branch.
- **Compaction:** train-progress.md + `git log` + `/sprint board`; never re-dispatch a
  member with a recorded boundary.
- **Foreign session lands mid-train:** surfaces at checkpoint `prepare` (exit 3 → full gate
  re-run under the lock) and at the delta refresh; use `--wait 900` on contention, never
  steal the lock silently.
