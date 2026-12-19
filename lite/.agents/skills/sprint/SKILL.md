---
name: sprint
description: >
  Kanban sprint management for {{PROJECT_NAME}} — start, complete, plan, and track sprints
  with dependency checking and doc validation. Use when asked to "start a sprint",
  "complete a sprint", "show the board", "create a sprint", "plan a sprint",
  "reject a sprint", or "what's next".
---

# Sprint Management Skill (lite)

You are managing a kanban-style sprint workflow. Sprint files live in `docs/sprints/` with four directories: `backlog/`, `in-progress/`, `done/`, `rejected/`.

**IMPORTANT**: `docs/sprints/PROTOCOL.md` is the source of truth for every lifecycle procedure. Read it and follow it exactly — this skill is just the command surface.

This is the **lite** tier: one sprint at a time. If `in-progress/` is non-empty when asked to start another, stop and ask.

## Step 0 (silent): template update check

Before handling any command, run `bash scripts/template/update-check.sh 2>/dev/null || true`.
- `UPGRADE_AVAILABLE <old> <new> <sha>` → prepend one line suggesting `/template-upgrade` (or `'not now'` → `--snooze`), then continue.
- `JUST_UPGRADED <old> <new>` → one line pointing at CHANGELOG, then continue.
- Anything else → proceed silently.

## Commands

### `/sprint board`
1. List `docs/sprints/in-progress/*.md` (ID, goal, start date, days elapsed).
2. List `docs/sprints/backlog/*.md` (count, total points, unblocked via `node scripts/sprint/paths.mjs find S-NNN`, tag `plan_date: null` as **unplanned**).
3. Read `docs/sprints/INDEX.md`'s generated Done block (count + last 3 rows; never glob `done/`).
4. Unpushed check (`git rev-list --count @{u}..HEAD 2>/dev/null || true`).

### `/sprint start [S-NNN]`
Execute **Phase 1: Pre-Sprint** from `docs/sprints/PROTOCOL.md`: frontmatter parse (warn via `ask_question` if `plan_date` is null or proposal gained newer `D-n` via `decisions.mjs`) → dependency check → one-sprint-at-a-time check → `git mv backlog/ → in-progress/`, flip frontmatter, update INDEX.md, commit `sprint: start S-NNN — [name]` → DOC_HEALTH-gated + tag-scoped doc validation → 2–4 architectural tradeoff questions via `ask_question` (answers recorded in Pre-Sprint Decisions; write back proposal changes). Then execute deliverables per **Phase 2: Execution** (verify brief first; test-first RED → GREEN → refactor; run `scripts/sprint/gate.sh --scoped --sprint S-NNN` before every commit — the full gate when the project set no scoped command, and run the bare `gate.sh` once before closing; atomic `S-NNN:` commits). After the start commit run `node scripts/sprint/timings.mjs stamp S-NNN start`. Before the long work begins, show the **start brief** (`docs/sprints/sprint-file-guide.md` §Start and close briefs).

### `/sprint done [S-NNN]`
Execute **Phase 3: Post-Sprint** from `docs/sprints/PROTOCOL.md`:
1. Acceptance-criteria `- Evidence:` check (Manual criteria confirmed by user via `ask_question`).
2. Fill **Completion Log** (`### Outcome`, frontmatter `summary:`, `### Review`, `### Deviations from brief`, `### Deferred`, `### Learnings`, `### Close checklist`).
3. Doc sync via `git diff` + mandatory `/adr check`.
4. **Step 3.5 Risk-Tiered Review (cross-provider Claude model)**: for high-risk diffs (`docs/sprints/review-calibration.md`), run an independent **Claude** review via:
   ```bash
   node scripts/sprint/cross-review.mjs \
     --role reviewer --host gemini --tier <tier> --risk high --lens review \
     --worktree "$(pwd)" --diff-spec "git diff <start-sha>..HEAD" \
     --sprint-file "<path to in-progress sprint file>" --repo-root "$(pwd)"
   ```
   (or dispatch `.agents/agents/reviewer.md` via `invoke_subagent`, which runs the same command). Fix Critical/Important findings and re-run `scripts/sprint/gate.sh`. A `kind: spike` sprint is reviewed whatever its `risk:`, with the single spike lens: the same command with `--lens spike` (and `--risk` as the sprint's frontmatter says), never the deep pass (`docs/sprints/review-calibration.md`, "Spike review"). Other low-risk diffs skip Step 3.5 (`— not run: low risk (Step 3.5)`).
5. Step 3.6 proposal stage/write-back check + Step 3.7 learnings.
6. Paste commits under `### Commits`, run `node scripts/sprint/close-check.mjs <file>` until exit 0, run `node scripts/sprint/timings.mjs fold S-NNN` (phase timings into the file; never fails), `git mv` to `$(node scripts/sprint/paths.mjs done-home S-NNN)/`, flip frontmatter, run `node scripts/sprint/ledger.mjs`, commit `sprint: complete S-NNN — [name]`, then ask the **deploy gate** via `ask_question` before `git push` + CI verification. Last, show the **close brief** (`docs/sprints/sprint-file-guide.md` §Start and close briefs).

### `/sprint create [title]`
0. Check if this serves an active proposal — if so, stop and run `/plan amend NNN "<gap>"`.
1. `node scripts/sprint/paths.mjs next-id`.
2. Check `docs/TODOS.md` for absorbable items. When `scripts/orca/linear-sync.mjs` exists, run `node scripts/orca/linear-sync.mjs pull-todos` first (it appends TODOs captured in Linear to `docs/TODOS.md`) and commit that file with the rest of this step's changes.
3. Copy `docs/sprints/SPRINT_TEMPLATE.md` → `docs/sprints/backlog/S-{NNN}-{kebab-title}.md`, strip `<!-- guide: … -->` comments, fill frontmatter, ask via `ask_question` for `depends_on`/`blocks`/`tags`/`story_points`, add Backlog row to INDEX.md, commit `sprint: create S-NNN — [title]`.

### `/sprint plan [S-NNN]`
Deepen a backlog sprint to implementation-ready detail per `docs/sprints/sprint-file-guide.md` (reading newest 20 entries of `docs/sprints/PLANNING_LEARNINGS.md` first). Complete the 10-item readiness checklist:
1. Exact file paths (`new|modified`), verified `file:line` references, zero unresolved Open Questions (resolved via `ask_question` with proposal write-back when applicable), observable Automated/Manual criteria, Verification with End-to-end criterion, zero placeholders, fresh-reader pre-mortem.
2. Mechanical lint: `node scripts/sprint/plan-check.mjs S-NNN` exits 0; re-check `risk:` and assign `tier:` + `tier_reason:` per `docs/sprints/tier-rubric.md`.
3. Proposal fidelity check when `proposal:` is set.
4. **Independent cold read**: dispatch one `brief-auditor` subagent via `invoke_subagent` (`TypeName: "brief-auditor"`, `Model: "flash"` — Gemini 4 Hydrogen, host provider; prompt: sprint file path + repo root only). `SUFFICIENT` → stamp `plan_date` and commit `sprint: plan S-NNN — [name]`; `INSUFFICIENT` → fix blocking items and re-audit once.

### `/sprint reject [S-NNN] [reason]`
Only from `backlog/`. Require reason (via `ask_question` if absent), flag dependent sprints, `git mv backlog/ → rejected/`, set `status: rejected`, append dated reason under `## Rejected`, move INDEX.md row, commit `sprint: reject S-NNN — [reason]`.

### `/sprint next`
Check unblocked backlog sprints via `node scripts/sprint/paths.mjs find S-NNN` and suggest the highest-priority unblocked sprint.

## No Arguments
If invoked as just `/sprint`, run `/sprint board`.
