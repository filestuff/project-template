# Engineering Principles

The default design values for this project. They are the shared vocabulary for `/plan`
(sizing deliverables), sprint execution (PROTOCOL Phase 2), and review (`/review`,
`.claude/agents/reviewer.md`). They are heuristics, not laws — name the principle when you
invoke it so a reviewer can weigh the tradeoff. The doc opens with the operating procedure
(the decision ladder); the principles it leans on follow. Seven further short principles live
in `docs/principles/` — read its `README.md` index first and open only the file whose trigger
fits.

## Before you code: understand, then climb the ladder

The ladder runs *after* you understand the problem, not instead of it: read the task and the
code it touches, trace the real flow end to end, then climb. A small diff you don't
understand is just laziness dressed up as efficiency.

Then, before writing any code, stop at the first rung that answers:

1. Does it need to be built at all? (see **YAGNI** below)
2. Does this codebase already do it? Reuse the existing helper, util, or pattern.
3. Does the standard library do it?
4. Does a native platform feature cover it?
5. Does an already-installed dependency solve it?
6. Can it be one line?
7. Only then: write the minimum code that works.

When two options land on the same rung, tie-break with:

- Deletion over addition.
- Boring over clever.
- Fewest files possible.
- Reversible over locked-in — prefer the choice you can undo (feature flag, adapter,
  additive migration) when rungs tie.
- Small blast radius — prefer the change whose failure stays contained to its feature
  over one that can break neighbors.

## YAGNI — You Aren't Gonna Need It

Build only what the current sprint/plan actually requires. No speculative config flags,
extension points, "we might need it" parameters, or abstractions for a second caller that
doesn't exist yet. Unrequested generality is cost (more code, more tests, more to read) with
no benefit until the need is real.

- **Smell:** a function parameter only ever called with one value; an interface with one
  implementation; "for future use" code; backwards-compat shims for code that never shipped.

## KISS — Keep It Simple

Prefer the most boring solution that works. Fewer moving parts, shallower call stacks, less
cleverness. Optimize for the next person reading this at 2am, not for elegance. Before
adding anything, ask: is this solving a real problem, or one we created (essential vs
accidental complexity)?

- **Smell:** a clever one-liner that needs a comment to decode; a framework where a function
  would do; layers of indirection you have to trace to understand one behavior.

## DRY — Don't Repeat Yourself (without premature abstraction)

Remove genuine duplication of *knowledge* (the same rule encoded in two places that must change
together). But 2–3 similar lines are not duplication — **the wrong abstraction is more
expensive than a little copy-paste.** Wait for the third occurrence and a stable shape before
extracting.

- **Smell (too wet):** the same business rule copy-pasted across files; a constant hardcoded in
  several places.
- **Smell (too dry):** a "shared helper" with a `mode`/`isX` flag whose branches share almost
  no code; an abstraction with a single caller.

## SOLID — for object/module boundaries

- **S**ingle Responsibility — a module/class has one reason to change. If "and" appears in its
  description, consider splitting.
- **O**pen/Closed — extend behavior by adding code, not editing stable code; but only once a
  real second case exists (see YAGNI).
- **L**iskov Substitution — a subtype must be usable wherever its base type is, without
  surprising the caller.
- **I**nterface Segregation — many small, focused interfaces beat one fat one; don't force a
  caller to depend on methods it doesn't use.
- **D**ependency Inversion — depend on abstractions (interfaces) at module seams, not on
  concrete implementations; this is also what makes code testable without heavy mocking.

## Root cause over symptom (bug fixes)

A bug report names a *symptom*, not the cause. Before patching the reported path, grep every
caller of the function you touch; if the fault lives in shared code, fix the shared function
once — one guard there is a smaller diff than one per caller, and patching only the path the
ticket names leaves a sibling caller still broken. The smallest change in the wrong place
isn't lazy, it's a second bug. (`/debug` — `.claude/skills/debug/SKILL.md` — is the
procedure; this is the principle.) A guard is a fix only when the state it handles is
legitimate — see `docs/principles/fix-root-causes.md`.

## Shape limits (enforced at commit)

A git pre-commit hook (and `scripts/sprint/gate.sh`) runs `scripts/sprint/quality-check.mjs`.
It refuses a commit that adds code over these limits:

- **Functions** — at most 50 lines (ruff: statements), 10 branches (ESLint/Biome: the nearest
  measure, cyclomatic or cognitive complexity), nesting depth 4, 5 parameters.
- **Composition over inheritance** — a new class may not extend a project class. Hold the
  collaborator as a field and delegate. Exceptions, enums, protocols and the framework bases
  listed in `quality.json` are fine.
- **Comments** — write code that needs few. Keep a comment only when it explains something
  outside the code's control (an external constraint, a non-obvious why). A comment that
  explains confusing code is a reason to fix the code: rename, extract, simplify, delete the
  comment. No commented-out code; no `noqa` / `biome-ignore` / `@ts-expect-error` without a
  reason on the same line.

**It is a ratchet, not a baseline.** Only what a change adds is judged: a file may keep the
violations it already had and may not gain any, so existing code never blocks you and touching
an over-long function is fine as long as you do not make it worse. When the hook refuses, fix
the shape (`docs/principles/minimize-reader-load.md` for length and depth,
`docs/principles/model-the-domain.md` for branching and parameters). Never raise a threshold,
add an exclusion, silence the tool or restructure a test to get past it: tuning lives in
`scripts/sprint/quality.json`, and loosening a limit or removing the hook is the user's
decision (`docs/DECISION_POLICY.md`, "weakening a check").

## Hard carve-outs — never simplified away

Minimalism has a floor. These are never cut in the name of YAGNI/KISS:

- Input validation at trust boundaries.
- Error handling that prevents data loss.
- Security.
- Accessibility.
- Anything the user explicitly requested.

And when two approaches are the same size, pick the edge-case-correct one — lazy means *less
code*, not the flimsier algorithm.

## Smell → principle quick table

| You notice… | Likely principle | Fix |
|---|---|---|
| Param/flag with one real value | YAGNI | Inline it; delete the branch |
| Interface with one implementation | YAGNI / DIP | Drop the interface until a 2nd impl exists |
| Same rule in 2+ places | DRY | Extract the *knowledge*, not the syntax |
| Helper with a `mode` flag, branches don't share code | DRY (over-applied) | Split into two functions |
| Must mock everything to test it | DIP / SRP | Invert a dependency; split responsibilities |
| Can't explain the class in one sentence without "and" | SRP | Split it |
| Clever code needing a decoder comment | KISS | Rewrite the boring way |
| Reimplements what the codebase/stdlib/an installed dep already provides | Ladder (rungs 2–5) | Delete it; call the existing thing |
| Guard/fix added at one caller of a shared function | Root cause | Grep all callers; fix the shared function once |
| A guard, retry or catch that only hides a bad state | [Fix root causes](principles/fix-root-causes.md) | Find what produced the state; fix it there |
| A function past the limits, or a long tree of `if`/`else` | Shape limits, [Model the domain](principles/model-the-domain.md) | Split it; replace the branching with a table or state machine |
| A subclass that exists to reuse its parent's code | Composition over inheritance (SOLID) | Hold the collaborator as a field and delegate |
| A comment explaining what the next lines do | KISS, [Minimize reader load](principles/minimize-reader-load.md) | Rename or extract until the comment is redundant; delete it |
| New file where an existing module had room | Ladder tie-breakers | Fold it into the existing file |
| Test still passes when the behavior breaks, or fails on a pure refactor | [Test behavior, not implementation](principles/test-behavior-not-implementation.md) | Assert what callers observe |
| Hard to trace: one-caller wrappers, state mutated from many places | [Minimize reader load](principles/minimize-reader-load.md) | Inline forwarding layers; narrow state scope |
| Another `if`/boolean that must stay in sync with an existing one | [Model the domain](principles/model-the-domain.md) | Encode the states in a data structure |
| Validation repeated inside, or business logic tangled with framework code | [Boundary discipline](principles/boundary-discipline.md) | Validate at the edge; keep logic pure |
| Old and new internal API both alive, callers split between them | [Migrate callers, delete legacy](principles/migrate-callers-then-delete-legacy-apis.md) | Move every caller; delete the old API in the same change |
| A step that breaks when re-run or resumed after a crash | [Make operations idempotent](principles/make-operations-idempotent.md) | Derive each step from current state |

Related: the review lenses in `.claude/skills/review/SKILL.md`, the test discipline in
`docs/sprints/testing-anti-patterns.md`, the debugging procedure in
`.claude/skills/debug/SKILL.md`.
