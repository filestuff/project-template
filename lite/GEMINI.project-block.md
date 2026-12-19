# {{PROJECT_NAME}} — Antigravity Instructions

## Project

{{PROJECT_NAME}} — {{PROJECT_DESCRIPTION}}

## Documentation

Entry points (discover the rest by listing `docs/`):
- `docs/sprints/INDEX.md` — sprint kanban · `docs/sprints/PROTOCOL.md` — authoritative lifecycle spec
- `docs/decisions/` — ADRs · `docs/proposals/` — RFCs
- `docs/DOC_HEALTH.md` — doc staleness tracker (read first during pre-sprint)
- `docs/TODOS.md` — deferred-work ledger
- `docs/DECISION_POLICY.md` — who decides what: mechanical decisions are made and recorded, reversible "taste" decisions are made in the open and shown at one approval gate, reserved decisions (direction, security posture, irreversible changes, spend, weakening a check) are always the user's
- `docs/sprints/tier-rubric.md` — how a sprint's `tier:` (routine / standard / complex / critical) is assigned: how hard the work is decides which model and how much reasoning effort executes and reviews it
- `docs/ENGINEERING_PRINCIPLES.md` — design defaults: the decision ladder (reuse before build), YAGNI/KISS/DRY/SOLID, root-cause-over-symptom, hard safety carve-outs (planning, execution, review)
- `docs/principles/README.md` — index of seven short design principles (tests, reader load, domain modeling, root causes, boundaries, API migration, idempotence) copied from pstack; open one only when its trigger fits
- `docs/sprints/sprint-file-guide.md` — how to fill each section of a sprint file (the template carries structure only); what execution may and may not edit
- `docs/sprints/testing-anti-patterns.md` — test-first traps to avoid

## Sprint Workflow

When the user says "start S-NNN", "what's next", or "show the board", activate the `sprint` skill (`.agents/skills/sprint/SKILL.md`).
`docs/sprints/PROTOCOL.md` is the source of truth for execution — do not restate its rules here. The commit gate is `scripts/sprint/gate.sh` — the single source of truth for what must pass before each deliverable commit.

## Model Routing & Cross-Provider Reviews

- **Host work (Antigravity / Gemini 4)**: planning, execution, doc-sync, brief auditing, finding verification, and arbitration run on Gemini 4 peers (`sonnet` → `gemini-4-hydrogen` / `flash`; `opus` → `gemini-4-neon` / `pro`), preserving tier/effort progression from `scripts/sprint/routing.json`.
- **Cross-provider reviews (mandatory, budgeted)**: proposal reviews, plan-breakdown reviews (`design-reviewer`), and sprint/wave/train code reviews (`reviewer`) MUST run through `node scripts/sprint/cross-review.mjs --host gemini ...` (using `claude -p` with automatic fallback to `agy -p --model claude-...`). Claude quota is limited, so the runner decides which passes go to Claude (the single-pass, `correctness` and a spike's `spike` lenses always; `security`/`tests` only on `critical` sprints; only the first lens of a design panel) and runs the rest on host Gemini in a fresh context; on a quota limit it retries, steps down, then falls back to host Gemini, except for `critical` / `risk: high` sprints, which stop (exit 5). Each result's `reviewed_by` names who reviewed and why. `finding-verifier` and `brief-auditor` remain on the host Gemini provider for adversarial second-opinion verification.

## Conventions

- Sprint deliverable commits: `S-NNN: [description]`
- Sprint lifecycle commits: `sprint: start/complete S-NNN — [name]`
- Doc commits: `docs: [what changed]`
- ADR files: `docs/decisions/NNN-kebab-case-title.md`
- Sprint files: `docs/sprints/{status}/S-NNN-kebab-case-name.md`

## Skill routing

When a request matches a workspace skill in `.agents/skills/`, read its `SKILL.md` as the FIRST action:

- Explore a feature idea / draft a spec → `/proposal` (writes `docs/proposals/NNN-*.md`, then hands off to `/plan <NNN>`; when a staged proposal's stage completes, `/proposal <NNN>` decides its gate) — do NOT plan or build from a bare idea without it, and do NOT plan past an undecided stage gate
- Start/complete/show sprints, "what's next" → `/sprint` (full tier: `/sprint wave` fans a parallel wave of independent sprints out via `run_workflow` scripts under `.agents/workflows/`)
- Break a plan into sprints / seed the backlog → `/plan` (splits work for parallel agents)
- Record an architectural decision → `/adr`
- Root-cause a bug / failing test / unexpected behavior → `/debug` (before proposing a fix)
- User-invoked only (read the skill when the user asks for it by name, never on your own): `/correct` (make a repeated agent mistake impossible), `/blast-radius` (what a change could break elsewhere), `/benchmark-checklist` (vet a perf measurement before reporting it)
- Review local diffs interactively → `/review` · polish without behavior change → `/code-simplifier` · summarize recent changes → `/explain-changes`
- Upgrade installed template files → `/template-upgrade`
- One-shot bulk work with no durable artifact (migration sweep, codebase audit, research pass) → run it directly with `run_workflow` or parallel subagents instead of through the sprint machinery — sprints are for work whose cards, claims, and history must outlive the session.

## Context discipline

- Push broad or cross-cutting exploration into `research` subagents (`invoke_subagent`); bring back conclusions, not file dumps.
- Checkpoint at deliverable boundaries on long sprints.
- Prefer smaller, independently-committable deliverables — they survive compaction and re-entry better.
