---
name: plan
description: >
  Breaks a reviewed plan or proposal into sprint files in docs/sprints/backlog/ with
  dependencies, interface contracts, and story points. Invoke when asked to "break this
  down into sprints", "create sprints from the plan", "convert to sprints", "seed the
  backlog", "/plan recut" (when execution invalidates un-started backlog sprints), or
  "/plan amend NNN" (when an active proposal needs a sprint its breakdown missed).
---

# Plan Breakdown Skill

Takes a reviewed plan or proposal and breaks it into sprint files in `docs/sprints/backlog/`.

## Boundaries

In scope: breaking a reviewed plan into backlog sprint files, re-cutting invalidated backlog sprints (`recut`), and adding a missed sprint for an active proposal (`amend`). Out of scope: reviewing the source plan, per-sprint certification (`/sprint plan` — leaves `plan_date: null`), starting execution (`/sprint start`). If the plan fits one sprint, create one sprint and say so.

## Question protocol & Autonomy (`docs/DECISION_POLICY.md`)

Every user decision routes through `ask_question` (2–4 concrete options, recommended first, stakes + one-line consequences for real tradeoffs). Runs in **gated** mode by default:
- **Mechanical**: decide and record (reuse via decision ladder, deferrals to `docs/TODOS.md`, story points, `risk`/`tier`, `depends_on`, merging a sprint under 5 points into a neighbour).
- **Taste**: decide, record with rejected option in the Plan record scope-decisions table, list at the Phase 4 approval gate (including an under-5-point sprint kept on its own because another sprint is blocked on it).
- **Reserved**: always ask (adding/dropping scope, complexity smell >8 files or >2 new services/stores, >10 sprints phased split, unresolved review decisions, due stage gate, unreviewed proposal, ADR conflict, surviving panel blocker).

## Pipeline

### Phase 1: Context Gathering

1. Read `docs/sprints/INDEX.md`; run `node scripts/sprint/paths.mjs next-id` for the first free sprint ID.
2. Read the plan source (path, proposal number `docs/proposals/NNN-*.md`, free text, or default `docs/execution-plan.md`):
   - For staged proposals, plan ONLY the current stage, and note its `Estimate:` line (`N–M sprints`): the cut is held to the upper bound. If the prior stage is `delivered` without a `gate:` decision, stop and ask via `ask_question` (`Run /proposal NNN first` recommended vs override). Never plan a sketch (no `### Stage k` block).
   - For proposals carrying a `rigor:` tier, verify `## Review record` exists (in `record.md` or proposal) before breaking down; otherwise stop and ask via `ask_question`.
3. Fold in any appended review reports (`UNRESOLVED DECISIONS:` block the breakdown until resolved via `ask_question`).
4. Read the design-system doc (if UI/visual), `docs/decisions/` ADRs (accepted ADRs bind), and newest 20 entries of `docs/sprints/PLANNING_LEARNINGS.md` if present.

### Phase 2: Sprint Breakdown

1. **Scope-gate**: run the decision ladder (`docs/ENGINEERING_PRINCIPLES.md`), run `search_web` for new patterns/infra, check `docs/TODOS.md` for items to absorb (when `scripts/orca/linear-sync.mjs` exists, run `node scripts/orca/linear-sync.mjs pull-todos` first — it appends TODOs captured in Linear — and commit that file with this step's changes), log deferrable work to `docs/TODOS.md`, flag complexity smell (>8 files in one sprint or >2 new services/stores) via `ask_question`.
2. **Identify natural sprint boundaries**: each sprint pays a large fixed cost (planning, audit, review, landing), so cut the fewest sprints that stay reviewable. A sprint is one cohesive piece a reviewer can accept or reject whole, sized 5–8 points. Respect any build order the source plan locks in. Count the sprints against the stage's `Estimate:` upper bound before writing them; over it, merge. A stage block with no `Estimate:` predates the rule — cut as usual and note "no Estimate on the stage" in the Plan record.
   - **First sprint is a working version**: the first sprint of a stage (or of a plan with no stages) delivers the thinnest version that runs end to end through the real entry point, with stubs or the simplest rule where depth is missing; later sprints deepen it. Schema-before-features holds inside that. No foundation-first, integration-last ordering. A stage with no end-to-end path (pure refactor, library with no caller yet) says so in the Plan record's `First sprint:` line.
   - **Tests and evidence travel with the feature**: tests are part of the sprint that builds the behaviour (its criteria and Verification). No standalone test, eval-tooling (gold set, score command) or gate-evidence sprint unless the tool is named in the stage's `Delivers:` line.
   - **Measure first, spike last**: when a number would settle a cut or gate, take it now, read-only (run the command, count the files) and record it in the Plan record (`Measured in planning:`). Cut a `kind: spike` sprint only when the measurement needs code that does not exist; a spike answers one named question, decides something, and counts toward the Estimate.
   - When the repo is unfamiliar or the breakdown exceeds ~5 sprints, dispatch parallel `research` subagents (`invoke_subagent`) per candidate slice to measure file regions, shared modules, and contracts before cutting. A file two slices share belongs to one sprint, or those sprints run in order.
3. **Parallelism only when free**: where natural seams give vertical slices with disjoint file regions (`touches:`), keep them disjoint and keep `depends_on` edges few. Never split a cohesive piece, or extract a shared file into a foundation sprint, to create parallelism; sprints that share files run in order. Where a dependency is unavoidable, write the `Produces` / `Consumes` contract so the dependent builds against the signature. Boundary test: if rejecting sprint B reopens sprint A, merge them or move the seam.
4. **Settle boundaries**: gated mode records taste decisions for Phase 4's approval gate; interactive mode confirms via `ask_question`. More than ~10 sprints is a scope smell — offer a phased split or Stages.
5. **Assign story points and apply the size floor** (Fibonacci 1/2/3/5/8/13; aim for 5 or 8). A sprint under 5 points is merged into the neighbour it shares files or a contract with, unless another sprint is blocked on it and merging would hold that one up; any that stays is recorded with its reason on the Plan record's `Sizing:` line (`plan-check.mjs --record` fails it otherwise). Spikes and the stage's hardening sprint are exempt. A 13 is a mega-sprint: split it at a seam a reviewer could accept or reject on its own, into pieces that are each still 5 or more.
6. Determine dependencies.

**Red flags**: one 13-point sprint holding everything; a 1–3 point sprint left on its own; splitting so two agents can run at once; a foundation sprint extracted from a shared file; a sprint for tests, gold sets, a score command or gate evidence; foundation first and wiring last; a dependency with no Interface Contract.

### Phase 3: Sprint File Generation

Create `docs/sprints/backlog/S-NNN-kebab-name.md` from `docs/sprints/SPRINT_TEMPLATE.md` (delete `<!-- guide: … -->` comments) with:
- Frontmatter: `sprint`, `status: backlog`, `goal`, `short`, `depends_on`, `blocks`, `tags`, `story_points`, `risk`, provisional `tier` (`standard` or `complex` only — never `routine`/`critical` without code read; `tier_reason: null`), `plan_date: null`, and `proposal`/`stage` when sourced from a proposal. Add `kind: spike` for a spike only (goal = the question and what it decides; deliverable = the measurement; criteria require the answer and decision in the Completion Log); leave the key out for every other sprint (`sprint-file-guide.md` §Spikes).
- Context (`Why`, `Source` with staged citation when staged, verbatim `Binding constraints`, `Prerequisites`), Deliverables (ordered, exact paths, Reference, Interface, Setup, Changes, Automated/Manual Acceptance criteria, explicit deliverable dependency), Interface Contract (`Produces`/`Consumes`), `## Production notes` (`risk: high` only, with a `- Safe because: [read|ran|reproduced|unproven] <the single fact the change is safe because of> — <how established>` line — see `.agents/skills/blast-radius/SKILL.md`), `## Verification` (test pattern + End-to-end criteria), decision-ready `## Open Questions`, and UI interaction states (`docs/sprints/design-checks.md`) when UI-scoped.
- **Full tier only** (if `scripts/sprint/claims.mjs` exists): populate `touches:` and verify parallelism with `node scripts/sprint/claims.mjs waves`.

### Phase 4: Index Update, Lints, Cross-Provider Plan Panel & Commit

1. Update `docs/sprints/INDEX.md` (full tier: `node scripts/sprint/regen.mjs`; lite: update Backlog table).
2. **Exit gate**: Coverage map (no orphan requirements or ghost sprints), placeholder scan, contract consistency, proposal lints (no Non-Goals, rejected alternatives, or later stages). For a proposal source, the proposal's success signal (the observable signal its Problem section ends with) is mapped too: to the sprint that completes the proposal, whose Verification carries an End-to-end criterion that checks it; to the later stage that will, for a non-final stage; or to "after release" with how and when.
3. **Mechanical lint (blocking)**: `node scripts/sprint/plan-check.mjs S-{first} … S-{last}` must exit 0, and after appending the Plan record so must `plan-check.mjs --record <source doc>`, which also fails an under-5-point sprint with no reason on the `Sizing:` line, a proposal entry with no `Success signal:` line or one that maps it to nothing, and a stage whose sprints cut so far (this breakdown plus every earlier recut and amend, rejected ones not counted) exceed its `Estimate:` upper bound with no `Over estimate:` reason. A failure there is a cut to fix by merging before it is a line to write.
4. **Independent cross-provider review panel (Claude review, Gemini verification — blocking when it runs)**:
   Run when ANY holds: 3+ sprints, proposal rigor is `standard`/`critical`, or any sprint is `risk: high`. (1–2 low-risk sprints → skip and state why.)

   Invoke Antigravity's `run_workflow` with `design_review.py`:
   ```python
   run_workflow(
     ScriptPath="<abs repo root>/.agents/workflows/design_review.py",
     Description="Cross-provider plan breakdown review",
     Args={
       "kind": "plan",
       "artifact": "<abs source path>",
       "repoRoot": "<abs repo root>",
       "lenses": ["coverage", "slicing", "contracts", "executability"],
       "sprintFiles": ["<abs path of each new sprint file>"],
     },
   )
   ```
   `design_review.py` runs all 4 lenses concurrently via `scripts/sprint/cross-review.mjs --role design-reviewer --host gemini --json`, which budgets the limited Claude quota: the first lens (`--panel-index 0`) runs on **Claude Opus / High**, the rest on host Gemini in a fresh context (a quota limit retries, steps down, then falls back to the host; each lens's `reviewed_by` says who ran it — note it in the Plan record). Then verifies `blocker`/`major` findings on host **Gemini** `finding-verifier` (`flash`). Without `run_workflow`, invoke `cross-review.mjs` per lens (with its `--panel-index`) and dispatch `finding-verifier` via `invoke_subagent`. Same gate as `/proposal` Step 6 (no surviving blocker, every lens ≥ 7, max 2 rounds; fail-closed if panel cannot run).
5. **Approval gate (gated mode)**: present numbered breakdown + taste decisions + reserved questions via `ask_question`. Apply overturns and re-run `plan-check.mjs`.
6. Update proposal status (`active` + `planned (S-first..S-last)`) and append dated `## Plan record` entry (in `record.md` when folder exists): coverage map, scope-decisions table, `First sprint:` (the sprint that runs end to end and its entry point, or `no end-to-end path — <why>`), `Success signal:` (proposal sources: `<signal> → S-NNN`, `→ after release — <how, when>` or `→ later stage — <which>`; not on amends), `Sizing:` (`all sprints are 5–8 points`, or `under 5 points` with one sub-bullet per sprint: `S-044 (3) — <why it stands alone>`), `Measured in planning:` (numbers taken read-only, or `none`), `Over estimate:` (only when the count passed the Estimate: count, bound, why merging was not possible; repeat in every later entry that grows the stage), review inputs, panel lines, ending with `NO UNRESOLVED DECISIONS` or `UNRESOLVED DECISIONS:`.
7. Commit `sprint: create S-{first}..S-{last} — [feature] (from /plan) [skip ci]` (full tier: on `main` under `scripts/sprint/lock.sh`). Report Parallelization Summary.

## Recut flow (`/plan recut <NNN | S-A S-B …>`)

Requires Expected / Found / Why mismatch. Operates only on `backlog/` sprints. Re-grounds against current code (`research` subagents if multi-module), re-cuts invalidated sprints with fresh IDs — as few and as large as the originals' work allows, since the stage's count is every sprint cut for it except rejected ones and must return within the `Estimate:` upper bound or carry an `Over estimate:` reason — moves invalidated ones to `rejected/`, runs Phase 4 exit gate + `## Plan record` recut entry (with `Sizing:` and `Success signal:`), runs `plan-check.mjs` and `plan-check.mjs --record <proposal>`, commits `sprint: recut S-X..S-Y — [reason] (from /plan recut) [skip ci]`.

## Amend flow (`/plan amend NNN "<gap>"`)

One door for mid-course sprints serving an active proposal: read proposal anchor + latest Plan record, state Expected / Found / Why, verify gap maps to a Goal or stage `Delivers:` line without tripping proposal lints (new scope / departures are reserved → `ask_question`), fold review follow-ups into the stage's one **hardening sprint** instead of cutting a new one (a backlog sprint with `tags: [hardening]` and this `proposal:`/`stage:`: add the deliverables, re-estimate `story_points`, set `plan_date: null` so `/sprint plan` re-certifies it; if none exists in `backlog/`, this amend creates it; a **Critical** finding still gets its own sprint now; full tier: small findings are already fixed inside the wave per `docs/sprints/ORCHESTRATION.md` and `orchestration/wave-close.md`), cut any other gap per Phase 3 with verbatim constraints and `proposal:`/`stage:`, run `plan-check.mjs` and then `plan-check.mjs --record <proposal>` (stage count against `Estimate:`, `Sizing:` line; plan panel if 3+ sprints or `risk: high`), append `— amend` Plan record entry (naming the hardening sprint when the work went there, with `Sizing:` and `Over estimate:` when due), widen staged proposal State cell, and commit `sprint: amend S-X — [gap] (from /plan amend NNN) [skip ci]`.
