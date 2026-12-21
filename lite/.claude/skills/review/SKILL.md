---
name: review
description: Review code changes, auto-fix safe issues, and report bugs
disable-model-invocation: true
---

# review

Code review with craftsman's eye. Auto-fix obvious issues, surface real bugs.

Reference `AGENTS.md` / `CLAUDE.md` (if present) for project conventions. Apply those
patterns as review criteria.

Out of scope: behavior-preserving polish (`/code-simplifier`) and root-causing a failing
test (`/debug`) — hand off, don't fold them into the review.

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

**Severity tiers** (align with `.claude/agents/reviewer.md`): `[BUG]` = **Critical** (blocks
merge), `[FIX]` = **Important** (fix before proceeding), `[CONSIDER]` = **Minor** (note only).
`[AUTO]` is fixed on sight. Calibrate honestly — don't inflate, don't bury a Critical under Minors.

**Distrust author claims.** Commit messages and "this is safe because…" rationales are
unverified — confirm against the diff yourself. "Tests pass" ≠ correct; read what they assert.
"This looks fine" is not a finding and "likely handled elsewhere" is not verification —
cite the handling code or drop the claim.

**Evidence gate.** A `[BUG]`/`[FIX]` must quote the motivating line(s) — `file:line` plus
the verbatim text. Can't quote it? Downgrade to `[CONSIDER]` tagged "unverified". Full
calibration table, framework-meta rule, and false-positive classes:
`docs/sprints/review-calibration.md`.

### AUTO Criteria (all must be true)

- Zero risk of breaking behavior
- <5 seconds to fix
- No judgment call needed

**AUTO examples:**
- Unused imports/variables
- Trailing whitespace
- Leftover debug prints/logs (unless intentional)
- Dead/unreachable code
- Obvious typos in comments/strings

**NOT AUTO (needs confirmation):**
- Removing "unused" function (might be used elsewhere)
- Type changes (might change behavior)
- Any logic change
- AI slop removal (might be intentional)

## Core Checks

**Always ask these questions during review.** They operationalize
`docs/ENGINEERING_PRINCIPLES.md` (YAGNI / KISS / DRY / SOLID) — invoke a principle by name when
flagging, so the tradeoff is reviewable.

### Can this be simpler? (KISS)
- Is there unnecessary abstraction? Could this be done with less code?
- Are there helpers/utils being created for one-time operations?
- Over-engineered error handling, feature flags, or backwards-compat shims?

### Can we remove any code? (YAGNI)
- Dead code, unused exports, commented-out blocks?
- Backwards-compatibility hacks like renamed `_vars` or `// removed` comments?
- Types/interfaces exported but only used in the same file?
- Speculative flags/params/extension points, or an abstraction with a single caller?

### Is it DRY without premature abstraction?
- Obvious copy-paste of entire functions or large blocks → refactor
- But 2-3 similar lines are fine — don't abstract too early
- The wrong abstraction is worse than duplication

### Are the boundaries sound? (SOLID)
- One reason to change per module (no "and" in its description)?
- Leaky or premature abstractions; fat interfaces forcing callers to depend on unused methods?
- Concrete coupling at a seam that should be an injected dependency (and makes it hard to test)?

### Could a rung lower on the ladder have solved this? (decision ladder)
- New helper/code that an existing util, the stdlib, or an already-installed dependency
  provides? (`docs/ENGINEERING_PRINCIPLES.md`, "Before you code")
- New file where an existing module had room?

### Were the tests loosened to pass?
- Diff the test changes against the source changes: a weakened/deleted assertion, added
  skip/`.only`, blindly regenerated snapshot, or raised timeout that exists to make the
  diff green is a `[BUG]`, not a style note. Tests should get stricter with new behavior.

### Bug fixes: root cause, not symptom
- Is the fix in the shared function, or patched at one caller? Were sibling callers checked?
- Carve-out guard: do NOT flag input validation at trust boundaries, data-loss error
  handling, security, or accessibility as YAGNI/KISS violations — those are hard carve-outs.

### Does it follow project patterns?
- Whatever `AGENTS.md` / `CLAUDE.md` and the surrounding code establish: file
  organization, error handling, validation, data fetching, logging, testing style.
- Self-documenting code? Comments explain "why" not "what"?
- Names match `docs/glossary.md`: a new name for a concept the glossary already names is a
  finding; a new concept with no entry needs one in the same change. A change that breaks a
  rule in `docs/ARCHITECTURE.md` (a dependency rule, which component reaches which store)
  without an ADR is a `[BUG]`.

## Project-Specific Checks

<!-- BOOTSTRAP/maintain per project: add concrete, checkable rules here as the
     project's conventions solidify — e.g. "mutations use server actions, not
     POST routes", "no barrel files", "validation schemas in *.validation.ts",
     "bump PIPELINE_VERSION when the prompt changes". The Learnings check below
     is what feeds this section. -->

_(none yet)_

### Learnings check
- Before reviewing: `node scripts/sprint/learnings.mjs --class review,test --limit 20` —
  the misses past sprints recorded at close. Check this change against them.
- A rule the listing flags `RECURRING ×n` has been relearned by three or more sprints:
  promote it. Prefer enforcing it over writing it down: run `/correct` and pick the
  highest level that works (architecture, then types, then a lint or gate check, then a
  test; docs last), prove the new check fails on the past mistake, and add it to the
  project's gate. Only when nothing enforceable fits, add it to **Project-Specific Checks**
  above as a concrete, checkable rule (one line, with the sprint ids that taught it) in
  this change — a lesson that has to be learned a fourth time was never captured.
- Did this change teach us something else that should be captured in `AGENTS.md` or this
  review file?

## Mindset

**Inheritance Test:** Would I curse the previous author? Understand at 2am?

**Pride Test:** Would I put my name on this?

## Workflow

### Step 0: Determine Scope & Group Files

Auto-detect: conversation changes → staged → current diff

```bash
git diff --cached --name-only  # or HEAD
```

**Group files by area/dependency:**
```
Batch 1: src/api/* (3 files)
Batch 2: src/components/* (related components)
Batch 3: src/utils/* (2 files)
```

Batches touching a risk-tier surface (`docs/sprints/review-calibration.md`: auth,
migrations, public contracts, test loosening, secrets, payments, trust-boundary parsing)
get the deep pass — trace callers of changed shared code, run the failure-modes check.
A diff from a `kind: spike` sprint gets neither depth: review it against the four questions
of "Spike review" in that file (question answered, method sound, numbers reproducible from
a committed command, production behaviour unchanged).

**Output:** `Found X files in Y batches`

──────────

### Step 1: Create Review Plan (TODO)

**BEFORE reading any file content**, create a todo list:

```
- [ ] Batch 1: API routes
- [ ] Batch 2: components
- [ ] Batch 3: utils
```

Track batches with the task/todo tools.

──────────

### Step 2: Process Each Batch

**For each batch:**

1. Read diff for batch files only (`git diff --cached -- path/to/files`)
2. Review & categorize issues
3. Auto-fix [AUTO] items immediately
4. Note [BUG]/[FIX]/[CONSIDER] items
5. Mark batch complete in todos

**Issue format:**
```
1. **[BUG]** Race condition in concurrent saves — `src/db.ts:45`
2. **[FIX]** Missing error boundary — `src/App.tsx:12`
3. **[CONSIDER]** Extract to custom hook — `src/Form.tsx:34`
```

**After each batch:**
```
Batch 1 done: AUTO: 2 fixed | BUG: 1 | FIX: 2
```

──────────

### Step 3: Summary & Options (After All Batches)

Null result: a clean review reports `BUG: 0 | FIX: 0 | CONSIDER: 0` and "no material issues
found" — never invent findings to look thorough.

```
Total: BUG: X | FIX: X | CONSIDER: X (auto-fixed: Y)

Issues:
1. [BUG] ... — `path:line`
2. [FIX] ... — `path:line`

What to fix?
- a) BUG + FIX [recommended]
- b) BUG only
- c) All including CONSIDER
- d) Custom (e.g., "1,3")

I'll assume a) if you don't specify.

Learnings:
- Any patterns worth adding to AGENTS.md?
- Any new review checks to add to this file?
```

**STOP. Wait for selection.**

──────────

### Step 4: Execute Fixes

Process fixes batch-by-batch (same grouping):

1. Update todo list with selected fixes
2. For each batch:
   - Read relevant file(s)
   - Apply fixes
   - Mark complete
3. Run `scripts/sprint/gate.sh` (or the relevant linter) if applicable

## Severity Guide

**BUG (Logic/Security):**
- Business logic errors, wrong conditions
- Race conditions, data loss
- Security: injection, XSS, exposed secrets
- Endpoints missing auth
- Null/undefined not handled
- Edge cases that break

**FIX (Quality):**
- Type safety gaps, unsafe casts
- Missing error handling
- Test coverage gaps
- AI slop (WHAT comments, unnecessary try/catch, blanket casts)
- Missing validation

**CONSIDER (Opinions):**
- Refactoring opportunities
- "I would do it differently"
- Performance micro-optimizations
- Style preferences

## Git Commands

```bash
# Staged
git diff --cached
git diff --cached --name-only

# All uncommitted
git diff HEAD
git diff HEAD --name-only
```

## Error Handling

| Error | Response |
|-------|----------|
| No changes | "Check git status or specify files" |
| File not found | List available, ask to specify |
| Binary files | Skip, mention in summary |
| Large file (>10k) | "Review specific sections?" |
