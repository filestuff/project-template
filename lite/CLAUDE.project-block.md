# {{PROJECT_NAME}} — Claude Code Instructions

## Project

{{PROJECT_NAME}} — {{PROJECT_DESCRIPTION}}

## Read this when

| Working on | Read |
|---|---|
| Starting, finishing or choosing the next sprint | `docs/sprints/INDEX.md` (the board), `docs/sprints/PROTOCOL.md` (the lifecycle; authoritative) |
| Writing or filling a sprint file | `docs/sprints/sprint-file-guide.md`; tests: `docs/sprints/testing-anti-patterns.md` |
| A sprint's `tier:` (which model and effort run it) | `docs/sprints/tier-rubric.md` |
| Whether a decision is yours or the user's | `docs/DECISION_POLICY.md` (direction, security posture, irreversible changes, spend and weakening a check are always the user's) |
| A design choice | `docs/ENGINEERING_PRINCIPLES.md`; `docs/principles/README.md` (open a principle only when its trigger fits) |
| Why something was decided | `docs/decisions/` (ADRs) |
| A feature idea or spec | `docs/proposals/` |
| Work that was deferred | `docs/TODOS.md` |
| Running or checking the app | `docs/sprints/VERIFY.md` |
| Whether a doc is current | `docs/DOC_HEALTH.md` (read first during pre-sprint) |
| What the system is made of, where data is stored, which code may import which | `docs/ARCHITECTURE.md` (changed only together with an ADR) |
| A name for a concept | `docs/glossary.md`: use its names, and add a new concept there in the same commit |
| Agent instructions, rules or docs | `docs/AGENT_DOCS.md` |

## The project's own instructions

This block is replaced on every template upgrade. The project's own instructions sit after its
END marker, in this file; create a section if it is missing:

- `## Hard rules`: each rule with what enforces it. `/correct` adds rows; "not yet" in the
  enforcement column is a job for `/correct`.
- `## Read this when working on`: the project's own docs, by kind of work.

## Sprint Workflow

When the user says "start S-NNN", "what's next", or "show the board", invoke `/sprint`.
`docs/sprints/PROTOCOL.md` is the source of truth for execution — do not restate its rules
here. The commit gate is `scripts/sprint/gate.sh` — the single source of truth for what must
pass before each deliverable commit.

## Conventions

- Sprint deliverable commits: `S-NNN: [description]`
- Sprint lifecycle commits: `sprint: start/complete S-NNN — [name]`
- Doc commits: `docs: [what changed]`
- ADR files: `docs/decisions/NNN-kebab-case-title.md`
- Sprint files: `docs/sprints/{status}/S-NNN-kebab-case-name.md`

## Skill routing

When a request matches a skill, invoke it via Skill as the FIRST action:

- Explore a feature idea / draft a spec → `/proposal` (writes `docs/proposals/NNN-*.md`,
  then hands off to `/plan <NNN>`; when a staged proposal's stage completes,
  `/proposal <NNN>` decides its gate) — do NOT plan or build from a bare idea without it,
  and do NOT plan past an undecided stage gate
- Start/complete/show sprints, "what's next" → `/sprint` (full tier: `/sprint wave` fans a
  parallel wave of independent sprints out to subagents)
- Break a plan into sprints / seed the backlog → `/plan` (splits work for parallel agents)
- Execute a started sprint (lite) → a subagent-driven execution skill if installed (e.g.
  superpowers:subagent-driven-development), sprint file as the plan — solo only without one
- Record an architectural decision → `/adr`
- Root-cause a bug / failing test / unexpected behavior → `/debug` (before proposing a fix)
- User-invoked only (they do not auto-trigger; run them when the user types the command): `/correct` (make a repeated agent mistake impossible), `/blast-radius` (what a change could break elsewhere), `/benchmark-checklist` (vet a perf measurement before reporting it)
- One-shot bulk work with no durable artifact (migration sweep, codebase audit, research
  pass) → run it directly as a goal-formulated parallel job (Workflow tool / "ultracode",
  where available, or plain parallel subagents) instead of through the sprint machinery —
  sprints are for work whose cards, claims, and history must outlive the session. State
  the goal, the done-criterion, and the self-check; do not prescribe the step list.

## Context discipline

- Push broad or cross-cutting exploration into `Explore` subagents; bring back conclusions,
  not file dumps. The built-in `Explore` and `Plan` subagents start without this file or the
  project's rules (`docs/AGENT_DOCS.md`): use them to find things, and put any rule or name a
  subagent must follow in its brief.
- Checkpoint at deliverable boundaries on long sprints.
- Prefer smaller, independently-committable deliverables — they survive compaction and
  re-entry better.
