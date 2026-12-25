# Roles, models and what is enforced

Read this when you need to know who does what and on which model: the division of labour in full, the cross-provider review rule, what the guard hook enforces, and the routing tables. Step, section and checkpoint names (Step 5, "Push policy", P3, T6 …) are the ones listed in the map at the end of `docs/sprints/ORCHESTRATION.md`; this file holds the detail for the ones named in its title.

## The division of labor

The trick that makes this safe: **the orchestrator owns everything that mutates `main` or needs
human judgment; subagents only write into files they are explicitly handed.** The orchestrator
stays lean — it never reads sprint bodies, diffs, or code into its own context (diff-dependent
duties — doc sync, `/adr check`, review — are always delegated to fresh subagents; the master
only adjudicates their structured returns); subagents return short structured summaries or
file paths.

| Owner | Does | Touches |
|-------|------|---------|
| **Orchestrator** (this session — the "master") | Compute + reserve the wave; run the planning pass (launch `plan-flow`, hold the decision round, write answers into sprint files, two locked commits); per sprint run start (dep check, claims check, `start.sh` under the lock, create the worktree); launch one `sprint-flow` run per sprint; act on what each run returns (grant claims, take parked decisions to the user, re-launch); **land** ready sprints in batches under the lock; admit newly unblocked sprints; adjudicate the post-wave review | `main` (lock-serialized), the ledger docs, the user |
| **Planning subagent** (`sprint-planner`, one per unplanned/stale sprint) | Verify + deepen ONE sprint file against current `main`: staleness, contract drift, deliverable detail, `touches:`, decision-ready questions; set `plan_date` | its assigned sprint file only (in the wave's planning worktree — the orchestrator commits) |
| **Brief auditor** (`brief-auditor`, one per planned sprint) | Cold-read ONE planned sprint file as its future executor: what it would have to ask or assume. Its verdict, not the planner's, is what lets `plan_date` stand | nothing — verdict only |
| **Arbiter** (`arbiter`, on demand) | Classify and decide what a planner or executor raised and may not decide itself, under `docs/DECISION_POLICY.md`: answers mechanical and taste decisions with a recorded rationale, returns reserved ones shaped for the user | nothing — decision only |
| **Decider** (`decider`, one call per admitted taste question) | Answer a taste question an executor raised, after the arbiter classed it and `decider.mjs admit` allowed it; may reclassify it upward to reserved, never downward; its answer is settled by `decider.mjs settle` (second opinion, referral or disagreement → the user, the record). See "The decider" below | nothing — a settled result only |
| **Wave-planning subagent** (`wave-planner`, conditional) | Cross-sprint constraint check when planner reports signal it (shared foundations, contract misalignment) | the wave's wave-plan.md only |
| **Execution subagent** (`sprint-executor`, one per sprint) | PROTOCOL **Phase 2 only** — verify the brief, implement deliverables test-first, gate, commit atomically, write the Completion Log — inside its assigned worktree; fixes review findings when handed them; returns BLOCKED for a decision it may not make and ESCALATE for work beyond it. It never reviews its own work | its worktree branch only + its report file |
| **Doc-sync subagent** (`doc-sync`, one per sprint, inside its run) | After execution, before review: run PROTOCOL Phase 3's doc-sync pass and `/adr check` over the branch diff; return the doc edits and the three Close-row annotations, which the executor applies and ticks | nothing — docs/ADR signal only |
| **Reviewer subagent** (`reviewer`) | Per-sprint branch review — dispatched by the orchestration layer, never by the author: one pass, three focused lenses for a `risk: high` sprint, or the single `spike` lens for a `kind: spike` sprint at any risk — and the post-wave broad review over merged `main` | nothing — findings list only |
| **Finding verifier** (`finding-verifier`) | Tries to refute review findings before anyone acts on them — each Critical alone, the Important findings together in batches of at most 6, one verdict per finding; re-checks "fixed" findings against the new HEAD the same way | nothing — verdict only |

Every subagent role — including `doc-sync` — has an agent definition under `.claude/agents/`
(Claude Code) and `.agents/agents/` (Antigravity) that pins its model and effort — **never
dispatch a definition-less generic subagent in a wave**: it would silently inherit the
master's (expensive) model. The one sanctioned spawn-time `model` override is the executor's,
and only with the value `scripts/sprint/routing.json` gives for that sprint (see Roles and
models). Workflows live in `.claude/workflows/` (`.js` for Claude Code) and
`.agents/workflows/` (`.py` for Antigravity `run_workflow`).

**Cross-provider review rule:** every `reviewer` pass (per-sprint in `sprint-flow`, post-wave
in Step 6, post-train in T7, and the conditional outside-voice second reviewer) executes on
the **alternate provider** via `scripts/sprint/cross-review.mjs` — **Gemini** when
orchestrated in Claude Code (`agy -p`), and **Claude** when orchestrated in Antigravity
(`claude -p` only; Claude models never run through `agy`). `finding-verifier` and
`brief-auditor` stay on the host provider so verification is an adversarial second opinion.

**The alternate provider's quota is limited, so the runner budgets it** (the `cross_review`
key in `scripts/sprint/routing.json`; the script carries the same defaults when the key is
absent). The single-pass lens (`review`), `correctness` and the `spike` lens always go cross-provider;
`security` and `tests` only when the sprint's tier is `critical`, otherwise they run on the
**host** provider in a fresh context — and in a design panel only the first lens does. On a
quota or rate-limit error the runner retries once (~20 s; not when the error says the quota
resets later than that), steps `claude -p` down to the next smaller model (Gemini models share
one quota, so a smaller one would be refused too), then falls back to the host provider in a
fresh context — **except** for a `critical` sprint or one with `risk: high` (`--risk high`), which never fall
back: the runner exits `5`, the lens is unreviewed, and the sprint parks for you. Every
result carries `reviewed_by` (provider, model, and `reason` — `budget` | `quota-step-down` |
`quota-fallback` | `quota-preempt` | `quota-reserve` — when it was not the planned
cross-provider model), and `sprint-flow`
writes it into `review_record` as a `- Reviewed by:` line; paste it with the rest. A
post-wave or post-train review you dispatch yourself passes `--risk high` when any member
sprint is `risk: high` or `critical`. This is a standing, recorded policy
(`docs/DECISION_POLICY.md`), not a per-run call.

**Before a Gemini call the runner reads what is left** (`scripts/orca/usage.mjs` on the orca
tier, else `agy usage`; no reading changes nothing). A review that may fall back goes to the
host when Gemini is exhausted (`quota-preempt`), or when less than
`quota.reserve_weekly_percent.gemini` (default 35) of the weekly quota is left
(`quota-reserve`): the rest is kept for `critical` and `risk: high` reviews, which may not fall
back. Those are attempted until nothing is left, then exit `5` without a call.

**To send more reviews to Gemini in one repo**, set `cross_review.gemini_reviews` in
`scripts/sprint/routing.json` (Claude Code only; no effect when Antigravity is the host):

| Value | Runs on Gemini Neon |
|---|---|
| `"budgeted"` (default) | the budget above; `routine` reviews on Hydrogen |
| `"code"` | every code-review lens, at every tier |
| `"all"` | the same, plus every lens of a proposal or plan panel |

`"all"` costs much more quota: each design lens explores the repo. The weekly reserve still
applies, and a pass that only this setting sent to Gemini may always fall back to the host, even
on a `critical` or `risk: high` sprint, so it never parks a sprint by itself. A
`role_models` pin still picks the class.

**A code review through `agy` works from a prepared packet**
(`scripts/sprint/review-packet.mjs`): the diff with its enclosing functions, the sprint file,
where each changed symbol is used, and past misses. The reviewer's only tool is `read_file`,
with about 8 extra reads. `cross_review.packet: false` in `routing.json` goes back to a reviewer
that explores the repo itself, at several times the tokens. Design reviews still explore, but
cannot write files, open web pages, or run test runners, package managers or shells.

**What is enforced, not just asked.** `scripts/hooks/guard.mjs` (wired in
`.claude/settings.json`) runs before every Bash and file-edit call of every agent: an edit
inside a sprint worktree outside that sprint's `touches:` is refused (the agent is told to
return NEEDS_CLAIM); a subagent running a lifecycle script, pushing, or committing with
`--no-verify` is refused; a force-push or deletion of the main branch is refused for
everyone; and under the workflow variant an executor's DONE is refused — every time, never
let through after N tries — while its Completion Log fails `close-check.mjs` (with
`--awaiting-doc-sync` for the execute stage's DONE; the one failure not held is
`manual-unconfirmed`, which the user settles at close). These are early feedback — a shell redirect can
still write a file no hook sees — so the binding check is `merge-sprint.sh land`'s
claims check (Step 5, exit 6). Decisions are governed by `docs/DECISION_POLICY.md`.

The orchestrator's primary checkout stays parked on `main` (it is the lifecycle ledger). It
**never** enters a worktree — it creates them with `git worktree add` and hands the path to a
subagent.

## Roles and models

The **master** is this interactive session — assumed to run the strongest available model
(e.g. Fable). Its judgment is spent where it is cheapest and highest-leverage: orchestrating,
advising blocked agents, adjudicating findings lists and reports. It never reads diffs or
sprint bodies (diff-dependent duties — doc sync, `/adr check`, review — are always delegated
to fresh subagents; the master only adjudicates their structured returns) — that is what
keeps it alive across a whole wave.

Subagents run on the model **and reasoning effort** their work needs.
`scripts/sprint/routing.json` is the single table for both harnesses (`providers.claude` for
Claude Code; `providers.gemini` for Antigravity, trading `sonnet` → `hydrogen` /
`flash` and `opus`/`fable` → `neon` / `pro` with the same effort, capped at `high`). Gemini
classes carry no version: the runner uses the newest one `agy models` lists. The Gemini
**code reviewer** follows that mapping too: Hydrogen on `routine`, Neon from `standard` up (the
`(CC)` reviewer column below). `providers.gemini.role_models` can pin a role to one Gemini
model, keeping the tier's effort: set `"reviewer"`, `"design-reviewer"` or `"opinion"` to
`hydrogen` to move it to Hydrogen. The Claude provider is never affected. Gemini
models share one quota, so there is no step-down: a quota limit goes straight to the host
fallback (or parks, on `critical` / `risk: high`). Fixed roles are pinned in their agent definitions
under `.claude/agents/` and `.agents/agents/`:

| Role | Claude Code | Antigravity (Gemini peer) | Why |
|---|---|---|---|
| `sprint-planner`, `wave-planner` | opus / high | neon / high (`pro`) | a gap in the brief is a guess committed to code — and the planner assigns the tier |
| `arbiter` | opus / xhigh | neon / high (`pro`) | makes the decisions others may not (set `fable` where available) |
| `brief-auditor`, `finding-verifier` | sonnet / medium | hydrogen / medium (`flash`) | narrow, checkable tasks (host provider) |
| `doc-sync` | sonnet / low | hydrogen / low (`flash`) | mechanical |

The **executor and the reviewer are routed per sprint, by its `tier:`** — how hard the work
is (`docs/sprints/tier-rubric.md`), assigned by the planner at certification with a
recorded reason. **Reviewers execute cross-provider** (within the quota budget above) via
`scripts/sprint/cross-review.mjs` (Gemini in Claude Code; Claude in Antigravity):

| `tier:` | The work is… | Executor (Host) | Reviewer (Cross-provider) |
|---|---|---|---|
| `routine` | mechanical — repeats an existing pattern | sonnet / medium (`hydrogen` / `flash`) | `hydrogen-high` (CC) · `claude sonnet / high` (AGY) |
| `standard` | ordinary engineering within one module | sonnet / high (`hydrogen` / `flash`) | `neon-high` (CC) · `claude opus / high` (AGY) |
| `complex` | design under constraints, subtle state, cross-module | opus / high (`neon` / `pro`) | `neon-high` (CC) · `claude opus / high` (AGY) |
| `critical` | hard and unforgiving — data loss, security, irreversible | opus / xhigh (`neon` / `pro`) | `neon-high` (CC) · `claude opus / xhigh` (AGY) |

Three properties of this table are deliberate. **A tier fixes effort as well as model** —
effort is the cheaper lever, and running everything at the same effort either overpays for
mechanical work or under-thinks the hard work. **A reviewer is never weaker than the
executor it reviews** — with one routed exception: in the three-lens review of a
`risk: high` sprint, the tests lens (do the tests assert the new behaviour; was one
loosened) runs on `reviewer_lens.tests`, the cheaper model, on every tier below
`critical`. And **both ends of the tier scale are earned, with `standard` the default**:
`routine` needs every criterion on a checklist, `complex` and `critical` need a rubric
signal the brief shows, and the lint and the cold reader check both. `risk: high` is not
such a signal — risk buys the three lenses, not a stronger executor. A sprint wrongly left
at `standard` costs one cheap run before ESCALATE lifts it, under a reviewer on the
stronger model; a sprint wrongly raised is paid in full every time.

`sprint-flow` applies the table itself from the `routing` and `sprint.tier` you pass it,
and climbs `routing.escalation` one rung per ESCALATE. On the hand-dispatch fallback the
routed model is a spawn-time `model` on the Agent tool — the only sanctioned override:
never pass a `model` that is not in routing.json, and never dispatch a wave role as a
generic subagent — either lets N agents silently run on the master's model and multiply
the wave's cost. To change a setting, edit routing.json — and, for a fixed role or the
`standard` tier, the `model:` / `effort:` lines of its agent definition too.

**Tune it on evidence.** Each landed sprint records an `outcome:` line; `node
scripts/sprint/tiers.mjs` aggregates them per assigned tier and flags a tier that
escalates too often (`UNDER`), finishes uncleanly (`STRAINED`), or has run clean long
enough to question (`OVER?`). It also prints a review signal — per tier, findings raised,
confirmed and not confirmed, with the same small-sample caution — so a reviewer whose
findings mostly do not stand shows up as numbers; the outcome line records no reviewer
provider, so the split is per tier. Change the rubric or the table when that view says so —
not after one bad sprint, and not on a hunch.
