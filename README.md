# project-template

A reusable AI-agent-driven project workflow, extracted from the `ai-todo` project. It gives any
repo a sprint kanban (`/sprint`), plan breakdown (`/plan`), Architecture Decision Records
(`/adr`), a documentation staleness tracker (`DOC_HEALTH.md`), versioned in-place upgrades
(`/template-upgrade`), and — in the full tier — the machinery for **multiple Claude Code
agents running sprints in parallel** (`/sprint wave`: file claims, a main-branch mutex,
per-sprint git worktrees, planner/executor subagents, generated kanban/roadmap blocks) and
for **driving serial sprint chains autonomously** (`/sprint train`: one worktree for the
whole chain, front-loaded decisions, landings batched into one CI push per few sprints).

**Requirements:** [Claude Code](https://claude.com/claude-code) and/or
[Google Antigravity](https://antigravity.google) (`agy` CLI / Antigravity App — both
`.claude/` and `.agents/` ship side by side; having both CLIs installed enables automatic
cross-provider reviews), git, bash, and Node ≥ 18 (and Python ≥ 3.8 for Antigravity
`run_workflow` scripts).

## Install

Run `/bootstrap-project` in a Claude Code session inside (or pointed at) the target repo. It
asks the questions, copies the right tier, fills placeholders, merges the instruction block
(into `CLAUDE.md`, or into `AGENTS.md` in a repo that has no `CLAUDE.md`) and settings.json safely, and validates the result. Manual install: copy `lite/` into the repo root, then (for
full) copy `full-overlay/` over it, then (for the optional orca tier) `orca-overlay/`, replace every `{{PLACEHOLDER}}` (see
`template.config.json`), and `chmod +x scripts/sprint/*.sh scripts/hooks/*.mjs scripts/hooks/*.sh`.

## Workflow at a glance

0. **Spec** — when all you have is an idea: `/proposal` grounds itself in the code and in
   prior decisions (ADRs, planning learnings) first, interrogates the premise, weighs 2–3
   alternatives equally — designing structurally different ones in parallel when a new
   module or service is at stake — and routes every decision — scope calls, the direction
   itself — through explicit option questions before writing a decision-ready RFC to
   `docs/proposals/NNN-*.md`. A **rigor tier** (light / standard / critical, classified
   from what the idea touches) scales how much production-readiness design it must carry
   and how many independent review lenses it faces; reviewers' findings are verified
   before anyone acts on them, and the panel has a pass mark. Sequential directions become **Stages** with measurable gates:
   `/plan` consumes one stage at a time, and when a stage's sprints land, `/proposal NNN`
   runs the gate decision before the next stage is planned. A proposal is built to live
   as long as the feature does: state in a short header, a body that always says what is
   true now, a numbered decision register, only the next stage specified in detail, and
   review/plan/gate history kept apart in an append-only record. It skips itself when a finished
   plan is handed in or a proposal already exists — then continue directly below.
1. **Plan** a feature however you like (design doc, proposal, conversation), ideally review it
   (e.g. an external plan-review skill), then run `/plan` — it challenges scope against the
   decision ladder, cuts the plan into sprint files in `docs/sprints/backlog/` with
   dependencies, story points, and Produces/Consumes interface contracts, and won't commit
   until every source-plan requirement maps to a sprint, `plan-check.mjs` passes
   (dependencies, contracts, citations), and — for anything beyond a couple of low-risk
   sprints — an independent four-lens panel has reviewed the breakdown.
2. **Certify** a sprint just before working it: `/sprint plan S-NNN` deepens the file to an
   executable brief (exact paths, verified `file:line` citations, no placeholders, a
   fresh-reader pre-mortem), then has a `brief-auditor` agent that has seen nothing else
   cold-read it — the author of a brief cannot certify it — and stamps `plan_date`. Uncertified sprints still run — you just
   get warned.
3. **Execute**: `/sprint start S-NNN` → implement → `/sprint done S-NNN` (acceptance evidence,
   doc sync, ADR check). `/sprint board` shows the kanban; `/sprint next` suggests what's
   unblocked.
4. **Full tier, in parallel**: `/sprint wave` computes the conflict-free set from file
   claims and runs it as a **rolling wave**. A planning workflow gives each member a
   planner, an independent cold-read of its brief, and arbiter rulings on open questions.
   Then every sprint gets its **own workflow run** in its own git worktree: an executor on
   the model its `tier:` routes to; an arbiter for decisions the executor may not make; a
   stronger executor if it escalates; a doc-sync pass whose outcomes the executor records
   in the sprint file; an independent review (three focused lenses when the
   sprint is high-risk) whose findings are verified before anyone acts on them; and a
   bounded fix loop. Runs report back one by one, so finished sprints **land in batches —
   one merge, one gate run — while the rest still execute**, and each landing admits the
   sprints it unblocked into the same wave. Brief failures feed back into
   `docs/sprints/PLANNING_LEARNINGS.md` so plans stop failing the same way twice.
5. **Full tier, in series**: when the backlog is a chain that can't parallelize,
   `/sprint train S-A S-B …` runs it autonomously — all decisions batched upfront, one
   executor at a time in a single shared worktree, landings checkpointed every 3 sprints
   into one merge + one CI run (instead of one per sprint).

The sprint file is the executor's **entire brief** — every gate above exists to make that
single file sufficient for an agent (or developer) with zero conversation context.

**Who decides what.** `docs/DECISION_POLICY.md` sorts every decision into one of three
classes. *Mechanical* ones — settled by the brief, an ADR, the decision ladder or the
code's own convention — are made and recorded without asking. *Taste* ones — reversible,
contained — are made in the open, recorded with the option not taken, and listed at one
approval gate per phase where you can overturn any of them. *Reserved* ones — direction,
security posture, irreversible changes, spend, public contracts, weakening a check,
deploys — are always yours, in every mode. `/plan` and `/sprint wave` run gated by
default; `/sprint train` runs unattended after its opening confirmation; `/proposal` asks
unless you tell it not to. An agent that meets a decision it may not make returns it to
the `arbiter` (a stronger model); one that meets work beyond it returns `ESCALATE` and a
stronger executor continues from its branch.
In a full-tier wave or train, a *taste* question an executor raises is answered by one call
of the strongest model (the `decider`, `scripts/sprint/decider.mjs`) instead of waiting for you
— after the arbiter has classed it, never for a reserved one, at most five times per wave,
with an optional second opinion from the other provider. A `critical` or `risk: high` sprint
keeps the arbiter's own ruling, as before. It comes to you, with both positions, when the two
disagree, when either says the question is yours (what you want or like, or something you
should review), or when the decider calls it reserved. Everything it answers is recorded and listed in the wave summary
(`decisions.mjs --decider decider`). `decider.enabled: false` in `routing.json` turns it off.

**Which model does the work — and cross-provider reviews.** Each sprint carries a `tier:` — `routine`, `standard`,
`complex` or `critical` — that says how *hard* it is (not how big, and not how risky), and
the tier fixes both the model and the reasoning effort of the executor and of its
reviewers. `scripts/sprint/routing.json` is the single routing table for both harnesses:
Claude Code runs Claude models (`sonnet` / `opus`), while Antigravity trades each Claude
class for its Gemini peer (`sonnet` → `hydrogen` / `flash`; `opus` →
`neon` / `pro`, at the same effort up to `high`, the most Gemini runs at). During
proposal, plan, and sprint review steps (`design-reviewer` and `reviewer`),
`scripts/sprint/cross-review.mjs` automatically routes the review to a model from the
**opposite provider** — Gemini (via `agy -p`) when running in Claude Code, and Claude
(via `claude -p` only, never through `agy`) when running in
Antigravity — while `finding-verifier` and `brief-auditor` stay on the host provider for
adversarial second-opinion verification. The other provider's plan has limited usage, so that
routing is budgeted (`cross_review` in `routing.json`): the single review pass and the
`correctness` lens always go cross-provider; `security` and `tests` only on a `critical`
sprint, otherwise they run on the host in a fresh context; in a design panel only the first
lens does. To push more through Gemini in one repo, set `cross_review.gemini_reviews` to
`"code"` (every code-review lens, on Neon) or `"all"` (design panels too). A quota or rate-limit error is retried once, stepped down to a smaller model of
that provider, then run on the host — except for `critical` or `risk: high` sprints, which
stop and park for you (`cross-review.mjs` exit 5). Every review records who actually ran it
(provider, model, and why it was not the planned model). The planner assigns `tier:` when it certifies the brief, having just read the code,
and records why. `standard` is the default and both ends are earned: a sprint is `routine` only if it
meets every item on a checklist, and `complex` or `critical` only on a named signal the
brief shows — a lint and an independent cold reader verify both. Risk does not set the
tier: a `risk: high` sprint gets a deeper three-lens review, not a stronger executor, and
an executor that meets work beyond its tier escalates. Every landed sprint records how it went, and
`node scripts/sprint/tiers.mjs` shows per tier how often sprints escalated or finished
uncleanly, so the table is tuned on evidence. `node scripts/sprint/decisions.mjs --class
taste` lists what was decided on your behalf.

## Tiers

| | lite | full |
|---|---|---|
| Sprint kanban (`backlog/ → in-progress/ → done/<bucket>/` — a finished sprint's permanent home, one folder per hundred ids; `paths.mjs` hands out ids) | ✅ | ✅ |
| Generated Done ledger (each file's `summary:` → INDEX's 20 newest + one `LEDGER.md` per hundred; `ledger.mjs`) | ✅ | ✅ (via `regen.mjs`) |
| `/sprint`, `/plan`, `/adr` skills | ✅ | ✅ |
| `/review`, `/explain-changes`, `/code-simplifier`, `/debug` skills + `reviewer` agent | ✅ | ✅ |
| `/correct`, `/blast-radius`, `/benchmark-checklist` skills (user-invoked only) + `docs/principles/` (seven short design principles with an index) — copied unmodified from pstack, MIT | ✅ | ✅ |
| `DOC_HEALTH.md` staleness gate, `TODOS.md` ledger, ADRs | ✅ | ✅ |
| Commit gate (`scripts/sprint/gate.sh`, single source of truth) | ✅ | ✅ |
| Phase timings (`timings.mjs`: where a sprint's wall time went — execute / close / review+fix rounds / land, plus gate time — stamped by scripts outside git so parallel branches never conflict, written into the done file once at land; `timings.mjs report` totals, medians, shares) | ✅ (start/close steps stamp it) | ✅ (automatic) |
| Scoped gate (`gate.sh --scoped`: a project-set narrow command on the sprint's changed files while building; the full gate runs once at landing — `merge-sprint.sh land` enforces it, exit 7; off until `gate.json` sets a command) | ✅ (full gate before close is by hand) | ✅ |
| Shape limits at commit (`quality-check.mjs` ratchet + git pre-commit hook: function length / branches / nesting / parameters via ruff, Biome or ESLint adapters, no inheritance for reuse, narrating comments; tuned in `scripts/sprint/quality.json`) | ✅ | ✅ |
| Update checks + `/template-upgrade` (three-way merge, migrations) | ✅ | ✅ |
| Success signal: `/plan` maps the proposal's "problem solved" signal to the sprint that checks it (linted), and close sets `delivered` only when the evidence shows it | ✅ | ✅ |
| Project knowledge: `docs/ARCHITECTURE.md` (one page, changed with an ADR), `docs/glossary.md` (one name per concept, checked in `/review`), ADR index with revisit trigger and fallback, all three kept current by sprint doc sync | ✅ | ✅ |
| Instruction files: the block in `CLAUDE.md` or, in a repo without one, `AGENTS.md`; `instruction-files.mjs check` / `fix` (block location, files in folders above the repo, path-scoped pointer rules for folder `AGENTS.md` files); `docs/AGENT_DOCS.md` | ✅ | ✅ |
| Planning gates (scope challenge, coverage map, readiness checklist, `PLANNING_LEARNINGS.md` loop) | ✅ | ✅ |
| Proposal rigor tiers + production-readiness sections, design-it-twice | ✅ | ✅ |
| Long-lived proposal format (header state, decision register, rolling-wave stages, `record.md`, size budgets, opt-in `/proposal NNN restructure`) | ✅ | ✅ |
| Independent review panels for proposals and plans (`design-reviewer` per lens, verified findings, pass mark) | ✅ | ✅ |
| Planning lints (`proposal-check.mjs`, `plan-check.mjs`) + cold-read brief certification (`brief-auditor`) | ✅ | ✅ (also inside the wave planning pass) |
| Proposal anchoring (`/plan amend` for mid-course sprints, a proposal-fidelity check in planning and the cold read, sprint decisions written back to the proposal as `D-n` entries, `decisions.mjs --proposal`) | ✅ | ✅ (also in the wave planning pass and the wave's proposal stage check) |
| Learnings read back into review (`learnings.mjs`, recurring-rule promotion) | ✅ | ✅ |
| Decision policy (`docs/DECISION_POLICY.md`: mechanical / taste / reserved, one approval gate, `arbiter` agent, `decisions.mjs` audit view) | ✅ | ✅ (waves run gated, trains unattended) |
| Guard hooks (`scripts/hooks/guard.mjs`) | main-branch force-push / delete protection | + claim-guard, lifecycle-guard, done-gate, subagent event log |
| Claims enforced (edit-time hook + `land` exit 6 on paths outside `touches:`) | — | ✅ |
| Sprint tiers (`tier: routine / standard / complex / critical` — how hard the work is; assigned by the planner per `docs/sprints/tier-rubric.md`, with a reason; linted) | ✅ (informational: which model to run the session on) | ✅ |
| Decider for taste questions (`decider.mjs`: one strongest-model call after the arbiter's classification, one-way class ratchet, per-wave cap, `critical` / `risk: high` stay with the arbiter, optional second opinion from the other provider, disagreement or referral → you; recorded and listable) | — | ✅ |
| Dynamic model + effort routing by tier (`routing.json`: executor and reviewer per tier), escalation up the ladder (`ESCALATE` → next tier → arbiter → user), outcome tracking and calibration (`tiers.mjs`) | agent definitions pin model/effort | ✅ |
| Completion record (structured Completion Log, inline `Evidence:` lines, `close-check.mjs` lint, `docs/sprints/evidence/`) | ✅ (lint before the `done/` move) | ✅ (lint gates `merge-sprint.sh land`; commits stamped at land) |
| Concurrent sprints | one at a time | many, in parallel agents |
| Wave orchestration (`/sprint wave`: `plan-flow` + one `sprint-flow` workflow run per sprint; hand-dispatch fallback without the Workflow tool) | — | ✅ |
| Independent per-sprint review in the orchestration layer (reviewer lenses by risk, verified findings, bounded fix loop) | — | ✅ |
| Batch landing (`assemble-train.sh`: N finished sprints → one merge, one gate run) + rolling admission (`claims.mjs ready`, `reserve-wave.sh --add`) | — | ✅ |
| Running-agents view (`agents.mjs` over the hook event log) | — | ✅ |
| Serial-train orchestration (`/sprint train`: shared worktree, batched CI checkpoints) | — | ✅ |
| File claims (`touches:` + `claims.mjs`) | — | ✅ |
| Main-branch mutex (`lock.sh`) | — | ✅ |
| Push safety (`push-main.sh --expect` refuses another sprint's code; `ledger-push.sh` ledger-only pushes; `finish` never pushes) | — | ✅ |
| Fail-closed CI verification (`verify-ci.sh` + `ci-gates.json`) | manual `gh run list` | ✅ |
| Per-sprint git worktrees (`worktree-link.sh`: env-file copy; optional shared-install link mode) | — | ✅ |
| Generated INDEX/ROADMAP blocks (`regen.mjs`, Mermaid dep graph; `check-ledger-links.mjs`) | — | ✅ |
| INDEX.md maintenance | by hand (tiny) — the Done block is generated | regenerated |
| PROTOCOL.md size | ~280 lines | ~580 lines |

Start lite. Upgrade later with `/bootstrap-project --upgrade` (requires an empty
`in-progress/`); the tiers share frontmatter shape, so the full tooling picks up existing
sprint files as-is.

### Orca + Linear add-on (the `orca` tier)

An opt-in layer on top of full, for repos that run their board from Orca (the agent-orchestration
desktop app) — anywhere its `orca` CLI is on PATH. Choose it at bootstrap, or add it later with
`/bootstrap-project --upgrade` on a full repo; a repo that does not opt in is unaffected —
nothing in lite or full changes behaviour. The shared edits are conditional on an add-on file
existing: two sentences in the orchestration reference (`docs/sprints/orchestration/run-returns.md` and `train.md`: "when `scripts/orca/escalate.mjs` exists, run it
first") and the cross-review pre-flight in `cross-review.mjs` (it asks `scripts/orca/usage.mjs`
first when that file exists, and `agy usage` otherwise). Separately, the optional `- Browser-visible:` brief line and its
`close-check.mjs` warning (v1.27.0) are in every tier and inert unless a brief uses the line.

| | orca add-on |
|---|---|
| One-way Linear mirror of **open** work (`linear-sync.mjs`: backlog + in-progress sprints, one parent issue per unfinished proposal; landed/rejected sprints just close; identity by title `[<project>] S-NNN: <name>`, so nothing is written back into a sprint file) | ✅ |
| Escalation (`escalate.mjs`: a `PARKED` or reserved question is recorded and the Orca workspace gets an unread dot; the question itself is asked in the session — nothing goes to Linear) | ✅ |
| Capture inbox (`linear-sync.mjs pull-todos`: a TODO jotted as a Linear issue becomes a `docs/TODOS.md` row and the issue is closed; run by you, `/plan` or `/sprint create`, never by the hook) | ✅ |
| Sidebar status line (`status.mjs`: `needs you: S-12 (reserved)` / `building S-14 …` / `idle · last landed …` in Orca's workspace comment, refreshed after each lifecycle script) and a digest (`now.mjs [--all]`: in progress, waiting on you, certified backlog, landed in 24 h — per repo) | ✅ |
| Scheduled unattended waves (`ready-check.mjs` as an Orca automation precheck: skips at zero cost unless there is certified, unblocked work, a clean primary checkout on main, and a free lock) | ✅ |
| `PostToolUse` hook that syncs in the background after the sprint lifecycle scripts (Claude Code and Antigravity) | ✅ |
| Free-tier guard: `linear-sync.mjs count` warns past a configurable issue count (default 200 of the plan's 250) | ✅ |
| Usage-aware runs (`usage.mjs`: per-provider session/weekly headroom and an `ok`/`low`/`exhausted`/`unknown` verdict; a scheduled wave skips when Claude is exhausted; a review skips an exhausted cross provider for the host — `reviewed_by.reason: quota-preempt` — where a fallback is allowed) | ✅ |
| Limits for unattended waves (`unattended.maxWaveSize` / `maxMinutes`, printed by `ready-check.mjs --limits` and followed by the session — instructions, not a hard stop) and a documented deny rule for code pushes | ✅ |
| One-command setup (`register.mjs`: idempotent repo registration + sprint worktrees visible in Orca; seeded `orca.yaml` whose `scripts.setup` does the workflow's own worktree setup) | ✅ |
| Browser-evidence recipe for Orca's built-in browser (the tool-neutral rule itself ships in every tier) | ✅ |
| Best-effort by contract: no `orca`, Linear not connected, or a failed call → one line, exit 0 | ✅ |

Operator guide: `docs/sprints/ORCA.md` (installed with the tier).

## Layout

- `lite/` — the complete base payload **shared by both tiers** (a lite install is exactly
  this; a full install starts from it — so everything here, e.g.
  `docs/ENGINEERING_PRINCIPLES.md`, ships with full too). Always copied.
- `full-overlay/` — **full-tier additions and overrides only**, copied on top of `lite/`.
  Overwrites exactly three files
  (`docs/sprints/PROTOCOL.md`, `.claude/skills/sprint/SKILL.md`, `docs/sprints/INDEX.md`)
  and adds the agents, scripts, `ORCHESTRATION.md` (the wave run card) with its reference files
  in `docs/sprints/orchestration/`, and `ROADMAP.md`.
- `orca-overlay/` — the **optional orca tier**, copied on top of `lite/` + `full-overlay/`:
  `scripts/orca/` (Linear mirror and capture inbox, escalation, sidebar status line, digest,
  automation precheck, usage, registration, worktree setup, per-repo `config.json`), a seeded `orca.yaml`,
  `scripts/hooks/orca-sync.mjs`, `docs/sprints/ORCA.md`, and its own copies of
  `.claude/settings.json` and `.agents/hooks.json` (lite's, plus the one Orca hook; a test
  keeps them from drifting). Never installed unless the user picks the tier.
- `bootstrap/SKILL.md` — the installer skill. Symlink it for Claude Code and/or Antigravity:
  - Claude Code: `ln -s "$(pwd)/bootstrap" ~/.claude/skills/bootstrap-project`
  - Antigravity: `ln -s "$(pwd)/bootstrap" ~/.gemini/config/skills/bootstrap-project`
- `template.config.json` — the install manifest the bootstrap and upgrade skills read:
  placeholders, tier copy-sets (`lite`, `full`, `orca`), and file classes (seeded vs merged
  vs managed).
- `VERSION` + `CHANGELOG.md` + `migrations/` — the release surface downstream repos
  upgrade against (see **Releasing**).
- Third-party content: `lite/docs/principles/*.md` (seven files) and the `correct`,
  `blast-radius` and `benchmark-checklist` skills (under `lite/.claude/skills/` and
  `lite/.agents/skills/`) are byte-for-byte copies from
  [pstack](https://github.com/cursor/plugins/tree/f99500f/pstack) (MIT, Lauren Tan). Attribution,
  licence text, hashes and the refresh procedure are in `lite/docs/principles/NOTICE.md`;
  `tests/test-principles-notice.mjs` fails if a copy is edited.
- `tests/` — the template's own suite: `bash tests/run.sh`. Run `npm ci` once first.
  `tests/test-lint.sh` holds every shipped script to Biome (`biome.jsonc`, with versions
  pinned in `package.json`), because link-mode downstreams lint `scripts/` in their
  worktree gate. Without the tooling the test fails; it never skips silently.
  `package.json`, `biome.jsonc` and `node_modules/` are maintainer tooling and never ship.

## Releasing

Downstream repos pin what they installed in `.claude/template-manifest.json` and
upgrade via `/template-upgrade`, which diffs template versions by commit SHA. That
imposes four hard rules on this repo:

1. **Every change to `lite/`, `full-overlay/`, `orca-overlay/`, `template.config.json`, or
   `migrations/` must bump `VERSION` and add a `CHANGELOG.md` entry in the same
   commit.** The update checker compares `VERSION` on `main` against downstream
   manifests; an unbumped change is invisible to every installed repo, and the
   changelog entry is what users read before approving an upgrade.
2. **Never force-push `main`.** Downstream manifests pin commit SHAs as three-way
   merge bases; rewriting history orphans those SHAs and degrades every future
   upgrade to a manual new-vs-local diff.
3. **Structural changes to seeded files must ship as migrations.** Seeded files
   (the INDEX/ROADMAP generated skeletons, `claims-tokens.json`, `TODOS.md`) are
   copied once at bootstrap and never auto-merged afterwards — a template-side edit
   to them never reaches downstream unless a `migrations/vX.Y.Z.sh` script applies
   it in place (see `migrations/README.md`).
4. **`bash tests/run.sh` is green before release**, `tests/test-lint.sh` included. A
   shipped script that fails Biome reddens every downstream link-mode sprint gate on
   the next upgrade (v1.15.1).

## Fixed conventions (deliberately not configurable)

- Sprint IDs are `S-NNN`; files are `docs/sprints/{status}/S-NNN-kebab-name.md`.
- ADRs are `docs/decisions/NNN-kebab-title.md`; RFCs are `docs/proposals/`.
- Docs live at `docs/sprints/`, `docs/DOC_HEALTH.md`, `docs/TODOS.md`.
- Worktrees (full) live at `.claude/worktrees/S-NNN-kebab-name`.
- Commit grammar: `S-NNN: [deliverable]` · `sprint: start/complete S-NNN — [name]` ·
  `docs: [what changed]`.

These are baked into the scripts' regexes and the skills; keeping them identical across all
your projects is the point.

## What the template deliberately does NOT carry

Stack-convention skills (testing patterns, framework workflows, ORM guidance, logging rules,
UI-component conventions, release/changelog processes). Those encode a *specific stack's*
norms — each project grows its own in `.claude/skills/` alongside its `AGENTS.md`. The
`/review` skill's "Project-Specific Checks" section and its Learnings check are the intake
funnel: conventions that keep coming up in review graduate into per-project skills.

The shape limits are the deliberate exception in kind, not in spirit: a stack-neutral ratchet
(`quality-check.mjs`) with per-tool adapters that only measure shape — function size, nesting,
parameters, inheritance, comments — never a language's style or idioms.

## What varies per project

| Placeholder / mechanism | Where | Example |
|---|---|---|
| `{{PROJECT_NAME}}` | CLAUDE block, PROTOCOL, DOC_HEALTH, INDEX, skills | `acme-app` |
| `{{PROJECT_DESCRIPTION}}` | CLAUDE block | "B2B invoicing SaaS" |
| `{{GATE_COMMANDS}}` | `scripts/sprint/gate.sh` only (one `&&`-chained line, or one command per line — never an `a && b` line followed by more lines: under `set -e` a failing `&&` list does not stop the script, so the next line's success masks it) | `pnpm lint && pnpm test` |
| `{{PREPUSH_GATE_COMMANDS}}` | `scripts/sprint/pre-push-gate.sh` only | `pnpm test:e2e` |
| `{{WORKTREE_GATE_COMMANDS}}` / `{{WORKTREE_PREPUSH_GATE_COMMANDS}}` | `gate.sh` / `pre-push-gate.sh`; reduced gate inside a linked worktree (link mode only; blank = normal gate) | `./node_modules/.bin/eslint .` |
| `{{PACKAGE_MANAGER}}` | PROTOCOL worktree setup, settings.json | `pnpm` |
| `SPRINT_MAIN_BRANCH` env | `.claude/settings.json` `env` block (full scripts read it) | `master` |
| `scripts/sprint/claims-tokens.json` | full tier; claim-token definitions | see file |
| `scripts/sprint/ci-gates.json` | full tier; required CI workflows + optional deploy environment for `verify-ci.sh` | `{"workflows":[{"name":"CI","file":"ci.yml"}]}` |
| `scripts/sprint/worktree-links.json` | full tier; worktree env files + (link mode) shared dependency dirs | `{"envFiles":[".env"]}` |
| `scripts/sprint/gate.json` | all tiers; the opt-in scoped gate: `scoped.command` (blank = off; `{files}` = the changed files), `include` / `ignore` globs, `alwaysFull` globs that force the full gate; seeded blank, set with `gate-scope.mjs configure` | `{"scoped":{"command":"pytest {files}","include":["tests/**"]}}` |
| `scripts/sprint/quality.json` | all tiers; shape-limit thresholds, which linter adapters run (and their command), code/exclude globs, built-in check settings; seeded by `quality-check.mjs --init` | `{"thresholds":{"maxParams":5},"adapters":{"ruff":{"enabled":true,"command":"uv run --no-sync ruff"}}}` |
| Tag→doc table + DOC_HEALTH rows | PROTOCOL / DOC_HEALTH; seeded by bootstrap from a doc scan | — |
