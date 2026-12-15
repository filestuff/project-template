# Principles index

Seven short design principles, copied unmodified from pstack (MIT; see `NOTICE.md`). They
extend `docs/ENGINEERING_PRINCIPLES.md`; open one only when its trigger fits. Each file is
about a page or less.

| File | The rule | Open it when… |
|---|---|---|
| [test-behavior-not-implementation.md](test-behavior-not-implementation.md) | A test asserts what callers can observe, so it fails when behavior breaks and survives an internal rewrite. | you write, change or keep a test, or a test breaks on a refactor |
| [minimize-reader-load.md](minimize-reader-load.md) | Cut forwarding layers and shrink mutable state until a reader can say where a value comes from. | code is hard to trace: one-caller wrappers, state shared across a module |
| [model-the-domain.md](model-the-domain.md) | Put domain rules in a data structure (state machine, union, registry) rather than in a growing pile of conditionals. | a feature adds another branch or another boolean that must stay in sync |
| [fix-root-causes.md](fix-root-causes.md) | Fix where the system first went wrong, and everywhere the same fault appears, not where it surfaced. | you are about to add a guard, retry or catch to make a symptom go away |
| [boundary-discipline.md](boundary-discipline.md) | Validate and convert at the edge of the system; inside, trust the types and keep logic in pure functions. | you add validation, error handling or an adapter around framework code |
| [migrate-callers-then-delete-legacy-apis.md](migrate-callers-then-delete-legacy-apis.md) | When an internal API is replaced, move every caller and delete the old one in the same change. | a new internal API is landing while the old one still has callers |
| [make-operations-idempotent.md](make-operations-idempotent.md) | A step must reach the same end state however often it runs and wherever a prior run stopped. | you write a command, lifecycle step or loop that can crash, restart or retry |

## About the copied files

They are byte-for-byte upstream, so they keep upstream frontmatter (`name: principle-…`,
`disable-model-invocation: true`), which has no effect here: read them by path. The seven
principle files name no upstream skill besides their own `principle-…` frontmatter name.
The three skills copied alongside them (`/correct`, `/blast-radius`, `/benchmark-checklist`)
do: `/blast-radius` mentions `how`, `why`, `arena` and `unslop`, none of which this template
ships; treat those as optional extras. Never edit a copy; `NOTICE.md` says how to refresh.
