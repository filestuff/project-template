# Sprint Orchestration — run card (full tier)

How a session fans a **wave** of sprints out to parallel subagents and integrates the results, for
{{PROJECT_NAME}} — and how it drives a serial **train** of dependent sprints through one worktree
with batched landings. The `/sprint wave` and `/sprint train` commands defer to this file. This is the
**full tier only** — it relies on the worktree + file-claims + main-lock machinery described in
`PROTOCOL.md` ("Parallel Sprints"). Read that first; this card only adds the orchestration layer on top.

Waves are **multi-session safe**: two terminal sessions can each drive their own wave on the same
repo. Each wave gets an id (`W-<date>-<hex>`, minted by `reserve-wave.sh`), a committed reservation of
its members, and its own ledger directory.

**This is the run card.** An ordinary wave with no failures needs only this file. The detail lives in
`docs/sprints/orchestration/`, one file per topic; open one only when the pointer for it (below) says to.

## Start here

- **Start each wave in a fresh session.** A wave's context is the largest cost of running it.
- **After a context compaction, or in a new session:** run `node scripts/sprint/wave.mjs status`, read
  this card — not the reference files — and carry on from its `next:` line. Trust `status`, `git log`,
  `/sprint board` and the ledger, never recollection. Never start or land a sprint already marked `landed`.
- **At wave close, tell the user the next wave should start in a new session.**

## The driver

`node scripts/sprint/wave.mjs <command>` is one command per mechanical phase. It runs the existing
lifecycle scripts in order, decides nothing the protocol gives to judgment or to the user, and stops
there, saying so and printing the command to continue with. Every command takes `[--wave W-<id>]`
(omitted: the one active wave), `--json` and `--dry-run` (shows the steps, changes nothing), and is safe
to re-run: it skips every step already done. Output is about 30 lines. Exit codes: `0` done · `1` a step
failed (named, with the script's own message and the command to resume) · `2` usage error · `3` stopped on
purpose — the next step is yours or the user's.

| Command | Phase |
|---|---|
| `wave.mjs status` | one screen to resume from: members, integrations, lock, what waits on the user, `next:` |
| `wave.mjs open` / `open S-A S-B … --autonomy … --push …` | 1: propose the roster; 1.5 + 2a: reserve, ledger, routes, planning worktree |
| `wave.mjs plan-record <plan-flow result.json>` | 2b: stamp, record the planning pass, print what is the user's |
| `wave.mjs start [S-A …]` | 3: start, worktree and link each member; P2; the `sprint-flow` args |
| `wave.mjs record <result.json>` / `relaunch S-NNN --resume "…"` | 4: file a run's return / the args to re-launch it |
| `wave.mjs land [S-A …]` / `land --finish` | 5: the landing batch, up to and after the pause |
| `wave.mjs close` | 6: the mechanical close |

If a command exits `1`, read what it names, fix the cause, run the same command again. If it is unclear
what a script did, the reference for that phase has "how to continue by hand".

## Who does what

The orchestrator (this session) owns everything that mutates `main` or needs a human's judgment;
subagents only write into files they are handed. It stays lean: it never reads sprint bodies, diffs or
code (doc sync, `/adr check` and review are delegated to fresh subagents; it adjudicates their structured
returns).

| Owner | Does |
|---|---|
| **Orchestrator** | computes and reserves the wave; runs planning; starts sprints and creates worktrees; launches runs; acts on returns; lands in batches; admits unblocked sprints; adjudicates the review; settles pushes |
| `sprint-planner`, `brief-auditor`, `wave-planner` | verify and deepen a sprint file; cold-read it as its future executor; reshape across sprints |
| `arbiter`, `decider` | classify and decide what a planner or executor may not (`docs/DECISION_POLICY.md`) |
| `sprint-executor`, `doc-sync` | implement test-first inside the worktree and write the Completion Log; sync docs |
| `reviewer`, `finding-verifier` | independent review (cross-provider, via `cross-review.mjs`): one pass, three lenses for `risk: high`, one `spike` lens for `kind: spike`; refute a Critical finding, or up to 6 Important ones |

Every role has an agent definition under `.claude/agents/` and `.agents/agents/`. Full table, models and
tiers: `orchestration/roles-and-models.md`.

## Hard rules

1. The orchestrator's primary checkout stays parked on `main`; it never enters a worktree (it creates them
   with `git worktree add`; never `EnterWorktree`). Subagents work path-scoped, through `git -C <worktree>`
   and absolute paths.
2. Never dispatch a definition-less generic subagent. The one spawn-time `model` override is the
   executor's, and only the value `scripts/sprint/routing.json` gives for that sprint's tier.
3. During a wave every main-mutating script gets `--no-push`. Only `push-main.sh --expect <your sprint ids>`
   pushes; never a raw `git push`. A code-bearing push is a production deploy: ask first (AskUserQuestion).
   Never leave local `main` ahead of `origin` without a push or an explicit user hold.
4. Never auto-answer a `PARKED` question of class `reserved`, in any autonomy mode. Never land a `PARKED`
   sprint over open findings, an unreviewed one, or one with an open Critical.
5. Land in one batch: never fan out landings, never gate per sprint. Never use `--allow-outside-claims`
   or ignore a `GATE-SENSITIVE:` list without asking the user (both are reserved decisions).
6. Never fill a sprint's Completion Log or tick its Close rows yourself: a failing record goes back to its
   run with `resume`. Never silently drop a wave member; defer, split or proceed-anyway is the user's.
7. Never steal the lock silently (`lock.sh status` first; a live holder under an hour old: wait). If the
   primary checkout is dirty and you did not dirty it, stop and ask.
8. Weakening a check (a gate, a lint, a limit, a claim) is the user's decision.
9. Reviews run on the alternate provider via `cross-review.mjs`; the orchestrator never reviews itself.
   Hand every post-wave reviewer the explicit base `pre_wave_sha`.

## The wave, command by command

**Orient.** `wave.mjs status`. A fresh wave: go to Step 1.

**Step 1 — Propose.** `wave.mjs open` (no members) prints the wave-1 members and stops. Show the user, per member:
id, goal, points, `risk`/`tier`, plan status, open-question count; 2–4 members is typical, ask before
more. In **one** AskUserQuestion also settle **autonomy** — `gated` *(recommended)*: mechanical and taste
decisions are made and recorded, taste ones listed for the user, reserved ones always asked; or
`interactive`: taste is asked too — and the **push policy** for the wave's code-bearing push (P3): `ask`
*(recommended where main auto-deploys)*, `auto` or `hold`. Skip members tagged `(in flight)`, reserved by
another wave, or `⚠️ no claims` (run those solo with `/sprint start`).

**Step 1.5 — Open (reserve).** `wave.mjs open S-A S-B … --autonomy gated|interactive --push ask|auto|hold`. It reserves
(`reserve-wave.sh`; exit `2` = another session moved first: recompute with `open`; exit `3` = the push was
withheld because local `main` carries another session's code, the reservation stands), makes
`.claude/sprint-orchestration/W-<id>/` with `wave-plan.md` and `wave-progress.md`, routes every member
(`skip` | `audit` | `plan`, from `plan-route.mjs`) and creates the planning worktree
`.claude/worktrees/wave-W-<id>-plan` unless every member skips. Note the printed `pre_wave_sha`: the
post-wave reviewer's diff base. If every member skips, no planning worktree exists: grep each member's
unchecked `## Open Questions` items (`- [ ]`), feed any into 2e and go on to Step 3.

**Step 2b — Plan.** Launch the planning pass over the members whose route is not `skip` (one run, all members):

```
Workflow({ name: "plan-flow", args: {
  waveId: "W-<id>", repoRoot: "<abs repo root>", autonomy: "<gated | interactive>",
  rosterSummary: "S-AAA touches [...]; S-BBB touches [...]",
  members: [{ sprint: "S-NNN", file: "<abs backlog-file path INSIDE the planning worktree>",
              landedSince: "S-CCC (docs/sprints/done/…), …",      // or "none"
              route: "<audit | plan — from the open output>" }],
  routing: <the parsed contents of scripts/sprint/routing.json>
} })
```

Save the return to a file and run `wave.mjs plan-record <that file>`. It stamps `plan_date` on members
certified by the audit alone, resets `plan_date` on uncertified ones, records verdicts, routes and signals
in `wave-plan.md`, and prints the routes line, the `ask` questions in full, and the `uncertified` and
`missing` members. Stop there if it names any.

**2c — Constraints check (yours).** Against the planning worktree: `SPRINT_ROOT=<planning-worktree> node
scripts/sprint/claims.mjs waves`, then per member `SPRINT_ROOT=<planning-worktree> node
scripts/sprint/claims.mjs check --sprint S-NNN`. A member that now overlaps drops to a later wave
(`reserve-wave.sh --drop W-<id> S-NNN`). Any `CROSS_SPRINT` signal → dispatch one `wave-planner` (what it
proposes is the user's to approve).

**2d — Locked commit: deepen.** `lock.sh acquire wave-plan-deepen-W-<id>` (prints the token) → copy each
roster file from the planning worktree's `docs/sprints/backlog/` over the primary's → `node
scripts/sprint/regen.mjs` → commit `sprint: wave-plan deepen W-<id> — S-A,S-B,… [skip ci]` (explicit
backlog-file paths + INDEX/ROADMAP, `--no-verify`) → `lock.sh release <token>`. No push.

**2e — Decision round (no lock held).** `decided` (arbiter's mechanical and taste rulings) need no asking.
Put `ask` to the user in AskUserQuestion batches of at most four, labelled `S-NNN Q-A: …`. Show the taste
rulings once, numbered, one line each; the user accepts or overturns by number. `NOT_READY` /
`SPLIT_SUGGESTED` verdicts and uncertified members are always the user's: defer / split / proceed-anyway
(`--drop` whatever is deferred). More than about eight questions is a planning smell: push back.

**2f — Locked commit: decisions.** `lock.sh acquire wave-decisions-W-<id>` → append each answer to the
sprint file's **Pre-Sprint Decisions** in the record grammar (the arbiter's RECORD line verbatim; a user
answer is `(wave, reserved, user)`), check off the answered Open Questions, write back to the proposal any
answer that changes what it says → `claims.mjs waves` again if touches shifted → commit `sprint: wave
decisions W-<id> — S-A,S-B,… [skip ci]` → `lock.sh release <token>`. Then remove the planning worktree:
`git worktree remove --force .claude/worktrees/wave-W-<id>-plan && git branch -D wave-W-<id>-plan`.

**Step 3 — Start.** `wave.mjs start` (add `--install "<cmd>"` in install mode). It stops on a member whose brief
cites paths a sprint landed since planning: re-dispatch a verify-only `sprint-planner` for it, then
`wave.mjs start S-NNN --stale-ok`. It ends by printing one `sprint-flow` args line per member.

**Step 4 — Launch.** Show the user the **wave brief**: one short table, a row per sprint (id, what it builds in a
clause, anything it may need the user for), and a sentence on the wave. Then launch **one `sprint-flow`
run per started sprint, all in a single message**, each with the printed args plus `routing:` (the parsed
`scripts/sprint/routing.json`). The sprint file is the brief: never paste its contents into `args`. Each
run notifies you separately; land what finishes early while the others run.

**Step 4 — Record each return.** Save it to a file, run `wave.mjs record <file>`, then act on `status`:

| Status | You |
|---|---|
| `READY_TO_LAND` | land it (Step 5) |
| `PARKED` | put its `question` to the user in full with its stake and options (a `reserved` one is never auto-answered); then `wave.mjs relaunch S-NNN --resume "<answer>"` and launch the printed args |
| `NEEDS_CLAIM` | `claims.mjs add S-NNN <path> --no-push` under the lock; exit `2` = another sprint holds it, a real conflict (the user's call); then `relaunch` with the printed `resume` text |
| `PLAN_GAP` | failure handling (`orchestration/failure-handling.md`), then `relaunch` |
| `DIED` | read `git -C <worktree> log`; `relaunch` once, or tell the user |

Record taste `decisions` for the close brief; confirm each is in the sprint's Pre-Sprint Decisions.
A parked sprint stops only itself. What a return holds, the decider and re-launch arguments:
`orchestration/run-returns.md`.

**Step 5.5 — Admit while you wait.** After every landing batch `wave.mjs land --finish` prints what
`claims.mjs ready --wave W-<id>` now admits. New members join this wave: `reserve-wave.sh --add W-<id> S-X
S-Y --no-push`, then plan (Step 2), start (Step 3) and launch (Step 4) them. Same autonomy and push policy; tell the user in
one line what joined.

**Step 5 — Land.** When any run is `READY_TO_LAND`: `wave.mjs land` (all ready sprints, one batch). It stops at
the **pause** (lock held, merge staged). Your part there: apply each sprint's pre-drafted semantic docs
(DOC_HEALTH rows and History, INDEX `_Last updated_`, ROADMAP; the executor already ticked the Close rows,
never re-tick them), offer every `pre-existing:` finding to the user for `docs/TODOS.md` (then write
`TODOS #N` into `### Deferred`), prepend any plan-class `learnings[]` line to
`docs/sprints/PLANNING_LEARNINGS.md`. Then `wave.mjs land --finish --pre-existing-handled` (omit the flag
when there were none). Before landing, write each sprint's pre-drafted docs to
`.claude/sprint-orchestration/W-<id>/S-NNN-docs-draft.md` (from the run's `doc_sync` return); they are
mandatory while another wave is live, and make the pause seconds long.

**Step 6 — Close.** When no run is executing, nothing is `READY_TO_LAND` or parked, and nothing more is
admittable: `wave.mjs close` (`--abandon-ready` if the user stops the wave). It prints and saves the close
inputs. Then, yours:

- One fresh `reviewer` over `git diff <pre_wave_sha>...HEAD` on `main`, cross-provider (`--risk high` when
  any member is `risk: high` or `critical`); you adjudicate its findings, you do not review. **Fix now is
  the default for a small finding** (inside files the wave already changed, no design decision): fix on
  `main` under the lock with the gate re-run. Larger ones go through `/plan amend NNN "<gap>"` for a wave
  serving a proposal, `/sprint create` for standalone work.
- A second fresh `reviewer` (outside voice) only if the diff touches the risk-tier table in
  `review-calibration.md` or the first review returned a Critical; never hand it the first findings.
- The proposal stage check and write-back sweep for every proposal a landed sprint cites.
- `node scripts/sprint/tiers.mjs`, `decisions.mjs --class taste --since <wave start>`, `learnings.mjs`:
  relay what they flag; a `RECURRING` learning goes to `/correct`.
- Wave-end checks on merged `main` (repo-wide guard tests; the end-to-end suite if a member touched it).
- **P3, mandatory:** follow the push policy chosen at Step 1 (`ask` → the deploy-gate question), then
  `push-main.sh --expect <the wave's sprint ids>` and the `verify-ci.sh` command it prints.
- Show the user the **wave close brief**: Built, Checked by, Deferred, Needs you, with the decider summary,
  taste rulings, `UNPROVEN` criteria and guard blocks inside it.
- `claims.mjs waves` for the next wave. **Tell the user the next wave should start in a new session.**

## Where you must stop

Stop and wait for the user (never decide for them) at: the roster, autonomy and push answers (Step 1); the
`ask` questions and any `NOT_READY` / `SPLIT_SUGGESTED` / uncertified / missing member (2e); a
`CROSS_SPRINT` reshape (2c); a `PARKED` question (Step 4); a `NEEDS_CLAIM` conflict; the review's
dispositions where the two reviews disagree; a `GATE-SENSITIVE:` list or `--allow-outside-claims`; a
pre-existing finding for `docs/TODOS.md`; the deploy-gate question before a code-bearing push; a
`push-main.sh` exit `2` (foreign code on local `main`); a `STALE` or old lock. Stop and think (a script
named its own judgment point) at: a held member in `start`, the land pause, a red `land` gate, a red CI.

## Exit codes you will meet

| Exit | Where | Means | Go to |
|---|---|---|---|
| `2` | `reserve-wave.sh`, `start.sh` | another session moved first / claims overlap | recompute; ask the user |
| `3` | `reserve-wave.sh`, `start.sh`, `claims.mjs add` | push withheld: not a failure | continue |
| `3` | `merge-sprint.sh prepare` | `main` moved: re-run the gate, lock held | `orchestration/landing.md` |
| `4` | `merge-sprint.sh land` | the pause | Step 5 |
| `5` / `6` / `7` | `merge-sprint.sh land` | incomplete record / paths outside claims / red full gate | `orchestration/landing.md` |
| `2` | `push-main.sh` | foreign code in the range | `orchestration/failure-handling.md` |
| `75` | `lock.sh`, any locked script | lock busy | `orchestration/sessions-and-ledger.md` |
| `5` | `cross-review.mjs` | no fallback allowed for a high-risk lens | `orchestration/roles-and-models.md` |

## When to open which reference file

All under `docs/sprints/orchestration/`; each opens with one line saying when to read it.

| Open | When |
|---|---|
| `planning.md` | `open` or `plan-record` stops or fails; the hand-run Steps 1, 1.5, 2a–2f; a skipped/audit/plan route needs explaining |
| `start-and-launch.md` | `start` stops or fails; the `sprint-flow` args and what a run does inside; worktree mode |
| `run-returns.md` | any return but `READY_TO_LAND`; a decider question; re-launch arguments; the `outcome` line |
| `landing.md` | `land` or `land --finish` stops or fails; exit `3`/`5`/`6`/`7`; hand-run batch; rolling admission and lookahead planning |
| `wave-close.md` | the close: review, outside voice, proposal stage check and write-back sweep, wave-end checks, P3 |
| `push-policy.md` | any push; the deploy-confirmation gate; `push-main.sh` / `ledger-push.sh` contracts; abandoning a wave |
| `failure-handling.md` | a dead planner or run, `PLAN_GAP`, a rejected member, an orphaned worktree, abandoning a wave |
| `sessions-and-ledger.md` | another session shares the checkout; a busy lock; a stale reservation; the ledger's file layout |
| `roles-and-models.md` | who runs on which model and tier; the cross-provider review rule; what the guard enforces |
| `train.md` | a serial train (`/sprint train`) — only `wave.mjs open --train` and `status` apply; the rest is by hand |
| `no-workflow-fallback.md` | the Workflow tool is unavailable; the text of a hand-dispatched prompt |

## Where each old step lives

Step 1, 1.5, 2 → `planning.md` · Worktree mode, Steps 3 and 4 → `start-and-launch.md` · What a run returns,
The decider → `run-returns.md` · Steps 5 and 5.5 → `landing.md` · Step 6 → `wave-close.md` · Push policy,
checkpoints P1–P3, the deploy gate → `push-policy.md` · Durable progress ledger, Running waves from
multiple sessions → `sessions-and-ledger.md` · Roles and models, The division of labor → `roles-and-models.md`
· The serial train, T1–T7 → `train.md` · Without the Workflow tool, the dispatch prompts →
`no-workflow-fallback.md` · Failure handling → `failure-handling.md`.
