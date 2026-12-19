---
name: sprint
description: >
  Kanban sprint management for {{PROJECT_NAME}} — start, complete, plan, and track sprints
  with dependency checking and doc validation. Use when asked to "start a sprint",
  "complete a sprint", "show the board", "create a sprint", "plan a sprint",
  "reject a sprint", or "what's next".
argument-hint: "[command] [sprint-id]"
allowed-tools: "Read Edit Write Glob Grep Bash AskUserQuestion Agent Task"
---

# Sprint Management Skill (lite)

You are managing a kanban-style sprint workflow. Sprint files live in `docs/sprints/`
with four directories: `backlog/`, `in-progress/`, `done/`, `rejected/`.

**IMPORTANT**: `docs/sprints/PROTOCOL.md` is the source of truth for every lifecycle
procedure. Read it and follow it exactly — this skill is just the command surface.

This is the **lite** tier: one sprint at a time. If `in-progress/` is non-empty when asked
to start another, stop and ask.

## Boundaries

One-shot command dispatcher — handle the requested command, then stop. In scope: the
lifecycle commands below. Out of scope: execution rules (PROTOCOL.md is the source of
truth — never restate or override it here), breaking a plan into sprints (`/plan`),
recording decisions (`/adr`), root-causing failures (`/debug`). Null results: an empty
board is printed as-is — don't invent rows; `/sprint next` with nothing unblocked says so
and names what blocks each backlog sprint.

## Step 0 (silent): template update check

Before handling any command, run `bash scripts/template/update-check.sh 2>/dev/null || true`.

- `UPGRADE_AVAILABLE <old> <new> <sha>` → prepend exactly ONE line to your response —
  "project-template v\<new\> is available (you have v\<old\>) — run /template-upgrade, or say
  'not now' to snooze" — then continue with the requested command immediately. If the user
  later says "not now", run `bash scripts/template/update-check.sh --snooze`.
- `JUST_UPGRADED <old> <new>` → one line pointing at the template CHANGELOG for what changed
  between those versions, then continue.
- No output, script missing, or any failure → proceed silently. This check must never block,
  delay, or fail a sprint command.

## Commands

Parse the first argument as the command, the second as the sprint ID.

### `/sprint board`

1. Glob `docs/sprints/in-progress/*.md` — list each with sprint ID, goal, start date, days
   elapsed.
2. Glob `docs/sprints/backlog/*.md` — count total, sum story points, list unblocked sprints
   (all `depends_on` finished — `node scripts/sprint/paths.mjs find S-NNN` prints a
   `docs/sprints/done/…` path). Tag any sprint whose `plan_date` is
   null as **unplanned** (never certified by `/sprint plan`).
3. Read INDEX.md's generated Done block (do not glob `done/` — it holds every sprint the
   project ever finished) — show its count line and the last 3 rows.
4. Unpushed check: `git rev-list --count @{u}..HEAD 2>/dev/null || true` — if > 0, add a
   board line "⚠ N unpushed commit(s) — a held completion may be awaiting the deploy gate
   (PROTOCOL Phase 3 Step 4)."
5. Format as a concise board view. (Ignore `.gitkeep` files when counting.)

### `/sprint start [S-NNN]`

Execute **Phase 1: Pre-Sprint** from `docs/sprints/PROTOCOL.md`: frontmatter parse (warn +
ask if `plan_date` is null — the sprint was never certified by `/sprint plan`) → dependency
check → one-sprint-at-a-time check → move the file to `in-progress/`, flip frontmatter,
update INDEX.md, commit `sprint: start S-NNN — [name]` → DOC_HEALTH-gated + tag-scoped doc
validation → 2–4 architectural tradeoff questions (answers recorded in the sprint file's
Pre-Sprint Decisions section) → `node scripts/sprint/timings.mjs stamp S-NNN start`. Then
begin executing deliverables sequentially per **Phase 2: Execution** (verify the brief first;
commit atomically per deliverable; run `scripts/sprint/gate.sh --scoped --sprint S-NNN` before
each commit — the full gate when the project set no scoped command; run the bare `gate.sh` once
before closing).

Before the long work begins, show the **start brief** (`docs/sprints/sprint-file-guide.md`
§Start and close briefs).

### `/sprint done [S-NNN]`

Execute **Phase 3: Post-Sprint** from `docs/sprints/PROTOCOL.md`: acceptance-criteria
**evidence** check — write each criterion's `- Evidence:` line into the sprint file (a
checked box without an Evidence line does not count; Manual criteria are user-confirmed) →
fill the **Completion Log** (Outcome / Review / Deviations / Deferred / Learnings + annotated
Close checklist) → doc sync via `git diff` → **`/adr check` (mandatory; `ADR check` row)** →
risk-tiered review (Step 3.5 — high-risk diffs, or the one `spike` lens on a `kind: spike` sprint; `### Review`) → Step 3.7 learnings →
paste commits under `### Commits`, **`node scripts/sprint/close-check.mjs <file>` until exit
0** (it requires the one-sentence frontmatter `summary:` — the narrative is in `### Outcome`)
→ `node scripts/sprint/timings.mjs fold S-NNN` (phase timings into the file; never fails)
→ `git mv` the file to its permanent home `$(node scripts/sprint/paths.mjs done-home
S-NNN)/`, flip frontmatter, `node scripts/sprint/ledger.mjs` (regenerates the Done rows),
commit `sprint: complete S-NNN — [name]` → **deploy
gate**: ask before `git push` (PROTOCOL Phase 3 Step 4 — pushing main triggers any
connected auto-deploy) → show the **close brief** (same section) as the last thing the user
sees.

### `/sprint create [title]`

0. **Does this serve a proposal?** Check whether the work serves an active proposal. Look
   at what prompted it (a follow-up to a proposal's sprint, a reshape inside a proposal's
   wave, a gap in a stage), and at the open `docs/proposals/` whose header `status:` is
   `active`. If it does, stop here and run **`/plan amend NNN "<gap>"`**. That flow reads
   the proposal, checks that the gap maps to a Goal, copies the constraints, and records
   the sprint in the Plan record. A sprint cut here would have none of that, and those
   sprints are the ones that drift. Proceed below only for standalone work. Work that
   merely shares a wave or a lineage with a proposal is still standalone: write
   `Source: — none` and leave `proposal:` null.
1. `node scripts/sprint/paths.mjs next-id` — the next number (never glob for it: ids live
   in five kinds of folder, and a missed one reuses an id).
2. **Check `docs/TODOS.md`** for deferred items this sprint could absorb; offer them.
   When `scripts/orca/linear-sync.mjs` exists, run `node scripts/orca/linear-sync.mjs
   pull-todos` first — it appends TODOs captured in Linear to `docs/TODOS.md` — and commit
   that file with the rest of this step's changes.
3. Copy `docs/sprints/SPRINT_TEMPLATE.md` → `docs/sprints/backlog/S-{NNN}-{kebab-title}.md`
   and delete its `<!-- guide: … -->` comments (rules: `docs/sprints/sprint-file-guide.md`).
4. Fill frontmatter: sprint ID, `status: backlog`, goal from title, a concise `short:` label.
5. Ask via AskUserQuestion for: `depends_on`, `blocks`, `tags`, `story_points`.
6. Add a Backlog row to INDEX.md. Commit: `sprint: create S-NNN — [title]`.

### `/sprint plan [S-NNN]`

Populate a backlog sprint with implementation-ready detail (Files w/ new|modified, a
**Reference** to the most similar existing file, Interface contract w/ file:line, Setup,
Changes, testable Acceptance criteria), ordered in execution sequence; populate Context
(Why, Source, Binding constraints, Prerequisites), Verification (test pattern + End-to-end
criteria proving the `goal:`), Technical Details (optional), Risks, Open Questions —
per `docs/sprints/sprint-file-guide.md`; update
`story_points` if scope reveals different complexity. If
`docs/sprints/PLANNING_LEARNINGS.md` exists, read its newest 20 entries first — it lists how
past briefs failed; don't repeat those gaps.

**Readiness checklist** — all must hold before certifying:

1. Every deliverable's Files list names exact paths (new|modified) — no bare globs.
2. Every Reference/Interface `file:line` and every cited API/library version was verified
   against the repo **now**, not assumed from the source plan.
3. Zero unresolved Open Questions: resolve each via AskUserQuestion during this pass
   (recording answers as dated Pre-Sprint Decisions entries), or explicitly rewrite it as
   an ask-at-start question with 2–4 concrete options.
   - **When the sprint has `proposal:` set**, read the proposal's Direction, Goals /
     Non-Goals, Constraints and `## Decisions` before shaping any question.
   - Label every option `consistent with D-n` or `departs from <section>: …`. An option
     that departs is reserved (`docs/DECISION_POLICY.md`): the user approved what it
     overturns.
   - **Write-back:** an answer that changes what the proposal (or one of its detail files)
     says goes back to the proposal in this pass's commit. That includes choosing a
     departure, narrowing or widening a Goal or a stage outcome, and waiving a Binding
     constraint. Edit the section to current truth, add a `D-n` line ending
     `— source: S-NNN`, and end the Pre-Sprint Decision with `— proposal: D-n`.
   - A Pre-Sprint Decision that stays inside the sprint needs no tag.
4. Every acceptance criterion states an observable difference — not "works correctly" —
   and is classified **Automated** (with the exact command that demonstrates it) or
   **Manual** (human-confirmed only, per `docs/sprints/sprint-file-guide.md`). A criterion that can't name
   its command is Manual by definition.
5. Verification names an existing test file to follow (or states why test-first doesn't
   fit and how the work is verified instead) and carries at least one End-to-end criterion
   that proves the `goal:` — not a restatement of a deliverable's criterion. A pre-1.17 file's
   `## Testing` section is read the same way.
6. **No placeholders**: every deliverable's Changes/Interface text is executable as
   written — "appropriate error handling", "as needed", "similar to deliverable N"
   are gaps, not instructions. Name the handling, the values, the exact difference.
7. **Fresh-reader pre-mortem**: re-read the file as an executor with zero conversation
   context. Name the likeliest gap that would force a mid-sprint stop-and-ask (missing
   premise, unstated constraint, criterion you can't evaluate) — and fix it. Any
   decision that still lives only in this conversation goes into Pre-Sprint Decisions now.
8. **Mechanical lint**: `node scripts/sprint/plan-check.mjs S-NNN` exits 0 (dependencies
   exist, Consumes matches the dependency's Produces, no template placeholders, every
   `file:line` citation resolves, `risk: high` carries Production notes; a `routine` tier meets its checklist). Re-check
   `risk` against what the deepened Files lists now touch — raise it when the sprint
   turned out to reach a risk-tier surface; never lower it. Then **assign the tier** by
   `docs/sprints/tier-rubric.md` — you have just read the code, which is the only place
   difficulty can be judged from: `routine` only if EVERY routine criterion holds;
   `complex` or `critical` only on a signal from the rubric's lists that the brief itself
   shows; `standard` otherwise, and whenever you are unsure — its reviewer runs on the
   stronger model and an executor out of its depth escalates. `risk: high` is not a
   signal: it buys review depth, not a stronger executor. Write `tier:` and a one-line
   `tier_reason:` naming the signal or the pattern (`follows src/x.ts:12-40 — same handler
   shape`). You may lower `/plan`'s provisional tier when the code shows the work is
   simpler than the plan implied — with the reason on the record.
9. **Proposal fidelity** (only when `proposal:` is set). Read the proposal core file:
   Direction, Goals / Non-Goals, Constraints, `## Decisions`, and the current stage
   block. Confirm three things:
   - (a) Binding constraints hold every proposal Constraint verbatim, or `— none` when it
     has none.
   - (b) No deliverable, Out-of-Scope line or Pre-Sprint Decision contradicts the
     Direction, a Non-Goal or a `D-n`, unless that decision carries
     `— proposal: D-n`, which means it was written back.
   - (c) Every `D-n` dated after this sprint's previous `plan_date` has been read against
     the brief (`node scripts/sprint/decisions.mjs --proposal NNN --since <plan_date>`).
     A later decision can quietly invalidate a brief that was certified before it.

   A contradiction is never settled by a silent edit. It is a reserved question
   (item 3): either the brief changes to match the proposal, or the proposal changes and
   gets a `D-n`.
10. **Independent cold read** — you wrote this brief, so you cannot certify it. Dispatch
   one `brief-auditor` subagent (Agent tool; prompt: the sprint file path and the repo
   root — nothing else, least of all your reasoning). `SUFFICIENT` → certify.
   `INSUFFICIENT` → fix every BLOCKING item in the file (an item that needs the user is
   an Open Question resolved per item 3), then dispatch a FRESH auditor once more; a
   second `INSUFFICIENT` leaves `plan_date: null`. Write its ASSUMPTIONS into the file
   where they bite — an assumption the executor would have to make is a sentence the
   brief is missing. If subagents cannot run, say so in your report ("cold read: could
   not run — [why]") and certify on items 1–9 alone; never report a cold read that did
   not happen.

All pass → set `plan_date:` to today and commit `sprint: plan S-NNN — [name]`. Any fail →
leave `plan_date: null`, still commit the partial progress, and report what's missing.

### `/sprint reject [S-NNN] [reason]`

Discard a backlog sprint while keeping the record (see PROTOCOL.md "Rejecting a sprint"):

1. Only from `backlog/` — an in-progress sprint is finished or descoped, not rejected.
2. If no reason was given, ask for a one-line reason (AskUserQuestion) — a rejection
   without a why is unreadable in three months.
3. Check `blocks:`/`depends_on:` of the remaining backlog: any sprint depending on this one
   gets flagged to the user (remove the dependency or reject it too — don't leave dangling
   edges silently).
4. `git mv` the file `backlog/ → rejected/`; set `status: rejected`; append the reason as a
   dated line under a `## Rejected` heading in the file.
5. Move the INDEX.md row to the Rejected section with the one-line reason.
6. Commit: `sprint: reject S-NNN — [reason]`.

### `/sprint next`

For each backlog sprint check all `depends_on` are finished (`node scripts/sprint/paths.mjs
find S-NNN` prints a `docs/sprints/done/…` path). Among
unblocked sprints suggest the highest-priority one and show its goal, points, tags, notes.

## No Arguments

If invoked as just `/sprint`, run `/sprint board`.
