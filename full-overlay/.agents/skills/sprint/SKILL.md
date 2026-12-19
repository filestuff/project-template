---
name: sprint
description: >
  Kanban sprint management for {{PROJECT_NAME}} — start, complete, plan, and track sprints
  with dependency checking, file claims, doc validation, lock-serialized lifecycle commits
  on main, parallel waves (/sprint wave), and serial trains (/sprint train). Use when asked
  to "start a sprint", "complete a sprint", "show the board", "create a sprint",
  "plan a sprint", "reject a sprint", "what's next", "sprint roadmap", "run/fan out a
  parallel wave", or "run a serial train of sprints".
---

# Sprint Management Skill (full)

You are managing a kanban-style sprint workflow. Sprint files live in `docs/sprints/` with four directories: `backlog/`, `in-progress/`, `done/`, `rejected/`.

**IMPORTANT**: `docs/sprints/PROTOCOL.md` is the source of truth for every lifecycle procedure, and `docs/sprints/ORCHESTRATION.md` is the source of truth for `/sprint wave` and `/sprint train`.

**Parallel sprints**: `main` is the lifecycle ledger. Sprint start/completion are lock-serialized commits on `main` made by `scripts/sprint/` helpers. Worktrees live at `.claude/worktrees/` and orchestration state at `.claude/sprint-orchestration/`. Operate in worktrees via `git -C <worktree>` and absolute paths only.

## Step 0 (silent): template update check

Run `bash scripts/template/update-check.sh 2>/dev/null || true` before handling any command; prepend a one-line notice on `UPGRADE_AVAILABLE` or `JUST_UPGRADED`, otherwise proceed silently.

## Commands

### `/sprint board`
Print current kanban state on `main`: `in-progress/*.md`, `backlog/*.md` (count, points, unblocked via `paths.mjs find`, `unplanned` / `wave:` tags), `INDEX.md` generated Done block, `git worktree list` orphan check, `scripts/sprint/lock.sh status`, `docs/sprints/ROADMAP.md` critical path, `node scripts/sprint/claims.mjs waves`, unpushed ledger check (`origin/<main>..<main>`), `node scripts/sprint/agents.mjs`, `node scripts/sprint/tiers.mjs`, and `node scripts/sprint/decisions.mjs --class taste --limit 5`.

### `/sprint start [S-NNN]`
Execute **Phase 1: Pre-Sprint** (`docs/sprints/PROTOCOL.md`): frontmatter parse (warn if `plan_date` is null) → dependency check → `claims.mjs check` → `scripts/sprint/start.sh S-NNN --touches "…"` → `git worktree add .claude/worktrees/S-NNN-… -b S-NNN-… main` → `scripts/sprint/worktree-link.sh setup <wt>` (+ deps install in install mode) → DOC_HEALTH-gated doc validation → tradeoff questions via `ask_question`. Execute Phase 2 inside the worktree via `git -C` and absolute paths, running `scripts/sprint/gate.sh --scoped --sprint S-NNN` before every commit (the full gate unless the project set a scoped command in `gate.json`; the full gate then runs at landing — `merge-sprint.sh land` runs it itself, exit 7 if red). Before the long work begins, show the **start brief** (`docs/sprints/sprint-file-guide.md` §Start and close briefs).

### `/sprint done [S-NNN]`
Execute **Phase 3: Post-Sprint** (`docs/sprints/PROTOCOL.md`):
1. Record `- Evidence:` lines and Completion Log in the worktree sprint file, commit `S-NNN: completion log`, lint with `node scripts/sprint/close-check.mjs <file> --awaiting-doc-sync`.
2. Doc sync on branch + mandatory `/adr check` → re-lint with `close-check.mjs <file>` (no flag).
3. **Step 3.5 Risk-Tiered Review (cross-provider Claude model)**: for high-risk diffs, run `node scripts/sprint/cross-review.mjs --role reviewer --host gemini --tier <tier> --risk high --lens review --worktree "<wt>" --diff-spec "git -C \"<wt>\" diff main...HEAD" --sprint-file "<wt>/docs/sprints/in-progress/S-NNN-*.md" --repo-root "$(pwd)"`, fix findings, re-gate.
4. `merge-sprint.sh prepare` → `merge-sprint.sh land` → author semantic docs on `main` → `merge-sprint.sh finish` → deploy gate via `ask_question` (`push-main.sh --expect S-NNN` + `verify-ci.sh`) → `worktree-link.sh teardown` → remove worktree and branch → show the **close brief** (`docs/sprints/sprint-file-guide.md` §Start and close briefs) as the last thing the user sees.

### `/sprint create [title]`
0. If this serves an active proposal, stop and run `/plan amend NNN "<gap>"`.
1. `node scripts/sprint/paths.mjs next-id`, check `docs/TODOS.md` (when `scripts/orca/linear-sync.mjs` exists, run `node scripts/orca/linear-sync.mjs pull-todos` first — it appends TODOs captured in Linear — and commit that file with the rest of this step's changes), copy `docs/sprints/SPRINT_TEMPLATE.md` to `backlog/`, ask via `ask_question` for deps/tags/points, commit on `main` under `lock.sh` with `regen.mjs` (`sprint: create S-NNN — [title] [skip ci]`).

### `/sprint plan [S-NNN]`
Deepen a backlog sprint per `docs/sprints/sprint-file-guide.md`, populate `touches:`, run `node scripts/sprint/plan-check.mjs S-NNN` until exit 0, assign `risk:` / `tier:` / `tier_reason:` per `docs/sprints/tier-rubric.md`, verify proposal fidelity if `proposal:` is set, and dispatch an independent `brief-auditor` (`invoke_subagent`, `TypeName: "brief-auditor"`, `Model: "flash"` — Gemini 4 Hydrogen). All pass → stamp `plan_date` and commit on `main` under `lock.sh` (`sprint: plan S-NNN — [name] [skip ci]`).

### `/sprint reject [S-NNN] [reason]`
Only from `backlog/` (and not reserved by a live wave). Require reason, flag dependents, commit locked `git mv backlog/ → rejected/` + `regen.mjs` (`sprint: reject S-NNN — [reason] [skip ci]`).

### `/sprint next` & `/sprint roadmap`
- `/sprint next`: suggest highest-priority unblocked sprint (`paths.mjs find`).
- `/sprint roadmap`: `node scripts/sprint/regen.mjs` and commit under `lock.sh`.

### `/sprint wave [N]`
Run parallel-safe work as a **rolling wave** per `docs/sprints/ORCHESTRATION.md`:
1. **Orchestrator** (this session): owns `main` and user conversations; never enters a worktree and never reads diffs.
2. **Compute & confirm** (`claims.mjs waves`), settle autonomy (`gated` default) and P3 push policy via `ask_question`, reserve roster (`reserve-wave.sh` — P1).
3. **Plan**: run `node scripts/sprint/plan-route.mjs <roster ids>` first (each member is `skip`, `audit` or `plan`; `risk: high` is always `plan`), then create planning worktree (`wave-W-<id>-plan`) and launch Antigravity's `run_workflow` with `ScriptPath="<repoRoot>/.agents/workflows/plan_flow.py"`, passing each member's `route` (runs `brief-auditor` on `flash`, `sprint-planner` on `pro` — first on `plan`, only after a failed audit on `audit` — and `arbiter` on `pro`). Hold decision round via `ask_question` for `ask` items, show taste rulings once, commit deepen + decisions under `lock.sh`.
4. **Start**: serialized `start.sh --wave W-<id> --no-push` + worktrees + `worktree-link.sh setup`; after last start run P2 (`push-main.sh --expect <wave ids>`).
5. **Run**: launch **one `run_workflow` call with `ScriptPath="<repoRoot>/.agents/workflows/sprint_flow.py"` per started sprint, all in one turn**. Each run executes on Gemini 4 (`flash` for `routine`/`standard`, `pro` for `complex`/`critical`), runs `doc-sync`, runs independent review lens(es) via `scripts/sprint/cross-review.mjs --host gemini` (cross-provider **Claude** within the quota budget; `reviewed_by` lands in `review_record`), verifies findings with host **Gemini** `finding-verifier`, and runs bounded fix rounds. Before launching, show one **wave brief** (a table, a row per sprint) instead of a start brief per sprint (ORCHESTRATION Step 4).
6. **Land in batches**: `assemble-train.sh` → one bare (full) `gate.sh` → `merge-sprint.sh prepare / land --sprints / finish`, pasting each run's `review_record` and `outcome`.
7. **Rolling admission**: `claims.mjs ready --wave W-<id> --json` → `reserve-wave.sh --add` → plan → start → run.
8. **Close**: run fresh cross-provider **Claude** post-wave review over merged `main` (`node scripts/sprint/cross-review.mjs --role reviewer --host gemini --worktree "<repoRoot>" --diff-spec "git -C \"<repoRoot>\" diff <pre_wave_sha>...HEAD" --repo-root "<repoRoot>"`; plus conditional `--outside-voice` second pass for high-risk waves or Critical findings per ORCHESTRATION Step 6), proposal stage/write-back check, taste summary, release leftovers, wave-end checks, and P3 `push-main.sh --expect <ids>` + `verify-ci.sh`. The summary you show the user is one **wave close brief** (`docs/sprints/sprint-file-guide.md` §Start and close briefs; ORCHESTRATION Step 6), not a second summary beside it.

### `/sprint train S-A S-B … [--every K] [--fast-gate]`
Drive a **serial chain** of sprints through one shared worktree (`train-W-<id>`) per `docs/sprints/ORCHESTRATION.md` ("The serial train"):
- Validate chain & confirm checkpoint push policy via `ask_question` (T1), reserve with `reserve-wave.sh --train` (T2), plan upfront via `plan-route.mjs` + `plan_flow.py` + single batched decision round (T3), open `train-W-<id>` worktree (T4).
- Loop serially per member (T5): `start.sh --train --no-push` + ledger sync merge + mechanical delta-refresh + `run_workflow(ScriptPath="<repoRoot>/.agents/workflows/sprint_flow.py", Args={..., "mode": "train", "autonomy": "unattended", "sprint": {..., "diffBase": "<prev-boundary-sha>"}})` (Gemini execution + cross-provider Claude review).
- Checkpoint land every K sprints (T6), then close train (T7) with cross-provider **Claude** post-train review over `git diff <pre_wave_sha>...HEAD` (and conditional `--outside-voice`), proposal stage check, release leftovers, final push + `verify-ci.sh`, and teardown. Show one wave brief before the first run and one wave close brief at the end (ORCHESTRATION T5, T7).

## No Arguments
If invoked as just `/sprint`, run `/sprint board`.
