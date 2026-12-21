---
name: review
description: Review code changes, auto-fix safe issues, and report bugs. Use when asked to review local uncommitted or branch changes interactively.
---

# review

Code review with craftsman's eye. Auto-fix obvious issues, surface real bugs.

Reference `GEMINI.md` / `AGENTS.md` (if present) for project conventions. Apply those patterns as review criteria. For sprint/wave/train independent reviews (cross-provider Claude model, budgeted), use `scripts/sprint/cross-review.mjs --role reviewer --host gemini` or `.agents/agents/reviewer.md`.

Out of scope: behavior-preserving polish (`/code-simplifier`) and root-causing a failing test (`/debug`) — hand off, don't fold them into the review.

## Critical Rules

1. **AUTO-FIX safe obvious issues** - Don't ask permission for no-brainers
2. **HUNT FOR BUGS** - Logic errors, edge cases, race conditions first
3. **WAIT for confirmation** - On BUG/FIX, don't execute until user says "go"
4. **BE CONCISE** - One-line items, choices at END
5. **USE clickable links** - `path/to/file:123` format only

## Categories

| Category | What | Action |
|----------|------|--------|
| **[BUG]** | Logic errors, security, data loss, race conditions | Report → wait |
| **[FIX]** | Type gaps, missing error handling, test gaps, slop | Report → wait |
| **[AUTO]** | Unused imports, dead code, debug prints, typos | Fix immediately |
| **[CONSIDER]** | Refactors, style opinions, nice-to-have | Mention only |

**Severity tiers** (align with `.agents/agents/reviewer.md`): `[BUG]` = **Critical** (blocks merge), `[FIX]` = **Important** (fix before proceeding), `[CONSIDER]` = **Minor** (note only). `[AUTO]` is fixed on sight. Calibrate honestly — don't inflate, don't bury a Critical under Minors.

**Distrust author claims.** Commit messages and "this is safe because…" rationales are unverified — confirm against the diff yourself. "Tests pass" ≠ correct; read what they assert. "This looks fine" is not a finding and "likely handled elsewhere" is not verification — cite the handling code or drop the claim.

**Evidence gate.** A `[BUG]`/`[FIX]` must quote the motivating line(s) — `file:line` plus the verbatim text. Can't quote it? Downgrade to `[CONSIDER]` tagged "unverified". Full calibration table, framework-meta rule, and false-positive classes: `docs/sprints/review-calibration.md`.

### AUTO Criteria (all must be true)

- Zero risk of breaking behavior
- <5 seconds to fix
- No judgment call needed

**AUTO examples:** Unused imports/variables, trailing whitespace, leftover debug prints/logs (unless intentional), dead/unreachable code, obvious typos in comments/strings.

**NOT AUTO (needs confirmation):** Removing "unused" function (might be used elsewhere), type changes (might change behavior), any logic change, AI slop removal (might be intentional).

## Core Checks

Operationalize `docs/ENGINEERING_PRINCIPLES.md` (YAGNI / KISS / DRY / SOLID / Decision Ladder / Root cause over symptom):
- **KISS**: unnecessary abstraction, one-time helpers, over-engineered shims?
- **YAGNI**: dead code, unused exports, speculative flags/extension points?
- **DRY**: duplicated knowledge that must change together (2–3 similar lines are fine)?
- **SOLID**: leaky abstractions, fat interfaces, concrete coupling?
- **Decision ladder**: reimplementing stdlib/platform/installed dep?
- **Test loosening**: weakened/deleted assertions, added skip/`.only`, blindly regenerated snapshots = `[BUG]`.
- **Root cause**: fix in shared function vs symptom patch; respect hard carve-outs (trust boundaries, data-loss error handling, security, accessibility).
- **Project patterns**: conventions in `GEMINI.md` / `AGENTS.md`.
- **Names and architecture**: a new name for a concept `docs/glossary.md` already names is a finding, and a new concept needs a glossary entry in the same change; breaking a rule in `docs/ARCHITECTURE.md` without an ADR is a `[BUG]`.

## Project-Specific Checks

<!-- BOOTSTRAP/maintain per project: add concrete, checkable rules here as the
     project's conventions solidify. The Learnings check below feeds this section. -->

_(none yet)_

### Learnings check
- Before reviewing: `node scripts/sprint/learnings.mjs --class review,test --limit 20` — check this change against past misses.
- A rule flagged `RECURRING ×n` (three or more sprints): enforce it with `/correct` (highest level that works — architecture, types, a lint or gate check, a test; docs last; prove the check fails on the past mistake, add it to the gate). Only if nothing enforceable fits, promote it into **Project-Specific Checks** above.

## Workflow

### Step 0: Determine Scope & Group Files
Auto-detect: conversation changes → staged (`git diff --cached --name-only`) → current diff (`git diff HEAD --name-only`). Group into logical batches; batches touching risk-tier surfaces (`docs/sprints/review-calibration.md`) get the deep pass. A diff from a `kind: spike` sprint gets the four questions of "Spike review" in that file instead (question answered, method sound, numbers reproducible from a committed command, production behaviour unchanged).

### Step 1: Create Review Plan
List batches before reading file contents.

### Step 2: Process Each Batch
Read diff for batch files only, auto-fix `[AUTO]` items, note `[BUG]`/`[FIX]`/`[CONSIDER]` with `file:line` + verbatim quote.

### Step 3: Summary & Options
Clean review: `BUG: 0 | FIX: 0 | CONSIDER: 0` and "no material issues found". Otherwise present summary and ask which items to fix (`a) BUG + FIX [recommended]`, `b) BUG only`, `c) All including CONSIDER`, `d) Custom`) — wait for confirmation.

### Step 4: Execute Fixes
Apply confirmed fixes batch-by-batch and run `scripts/sprint/gate.sh`.
