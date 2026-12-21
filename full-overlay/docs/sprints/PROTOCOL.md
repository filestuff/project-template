# Sprint Execution Protocol

This document defines the autonomous sprint lifecycle that Claude Code follows when executing
sprints in {{PROJECT_NAME}}. It covers pre-sprint validation, execution, and post-sprint
cleanup. The `/sprint` skill defers to this file — it is the source of truth.

Sprint files live in `docs/sprints/` with four directories: `backlog/`, `in-progress/`,
`done/`, `rejected/`. A finished sprint's home is `done/<bucket>/`, one folder per hundred
ids (S-1384 → `done/1300-1399/`), and it never moves again — `scripts/sprint/paths.mjs`
(`done-home S-NNN`, `find S-NNN`, `next-id`) is the one place that knows where files live. The commit gate is `scripts/sprint/gate.sh` — the **single source of
truth** for what must pass before every deliverable commit; no other doc restates the
commands.

> "main" below means the project's default branch. If it isn't literally `main`, set
> `SPRINT_MAIN_BRANCH` in `.claude/settings.json` `env` — the helper scripts read it.

---

## Parallel Sprints: ledger on main, work on branches

Multiple agents may run sprints concurrently. Agents cannot talk to each other — they
coordinate exclusively through `main`, which is the **lifecycle ledger**. Five invariants:

1. **Lifecycle state lives on `main`; deliverable work lives on the sprint branch.**
   Sprint-start and sprint-completion are commits on `main`, executed in the primary checkout
   by the helper scripts (`scripts/sprint/`), serialized by the sprint-main lock. `main`'s
   `docs/sprints/in-progress/` is always the authoritative list of in-flight sprints and the
   files they claim.
2. **One git worktree + branch per sprint** (Phase 1 Step 4, mandatory), branched from the
   `main` tip that contains the sprint's own start commit. The branch name claims the
   *sprint* (`git worktree add -b S-NNN-…` fails if it exists — another agent owns it; stop
   and ask). The `touches:` frontmatter list claims *files* (spec below).
3. **Sprint branches never touch** `docs/sprints/INDEX.md`, `docs/sprints/ROADMAP.md`, or
   `docs/DOC_HEALTH.md`, and never move files between `docs/sprints/*` directories. The
   branch edits its own sprint file **in place** in `in-progress/` (checking off
   deliverables, mirroring claim expansions); `main` — under lock — performs both file moves
   and the `status:`/date flips. With a single writer for the generated docs, that conflict
   class is gone.
4. **The primary checkout is the lifecycle ledger**: parked on `main`, never carrying
   in-flight deliverable work, mutated only by lock-serialized transactions that each end in
   a commit leaving it clean (untracked junk is tolerated; scripts stage explicit paths only).
5. **Every mutation of `main` goes through the lock** (`scripts/sprint/lock.sh`): start
   transactions, claim expansions, completion merges, wave reservations, and
   `/sprint create`/`plan` commits made from the primary checkout.

A sixth coordination fact exists for concurrent waves: a **wave reservation** — a
`wave: W-<id>` frontmatter field on a *backlog* sprint, written by
`scripts/sprint/reserve-wave.sh` (locked). It is a scheduling claim: the sprint belongs to
one session's wave roster, and its `touches:` are held as if in-flight, so another wave can
neither take the sprint nor claim overlapping files. `start.sh` refuses a sprint reserved by
a different wave (pass `--wave W-<id>` for your own); `unstart.sh` clears the field. See
`orchestration/sessions-and-ledger.md` "Running waves from multiple sessions".

Chains that *cannot* parallelize (each member depends on the previous, or their `touches:`
overlap) have their own orchestration mode: the **serial train** (`/sprint train`) — one
long-lived worktree/branch for the whole chain, landings batched every few sprints into one
merge + one CI push. See `orchestration/train.md` "The serial train".

### File claims (`touches:`)

Each in-flight sprint declares the files it expects to modify in its frontmatter:

```yaml
touches:
  - src/components/SideNav.tsx        # exact file
  - src/app/mail/**                   # subtree claim (this prefix, recursive)
  - schema                            # token — defined in scripts/sprint/claims-tokens.json
  - deps                              # token — dependency manifest + lockfile
```

- **Grammar** (deliberately small): an exact repo-relative path, a directory prefix ending in
  `/**`, or a token. No mid-path wildcards. Tokens are defined in
  `scripts/sprint/claims-tokens.json` — keep a `deps` token (the lockfile is the classic
  hidden conflict) and a `schema` token if the project has one (two parallel migrations
  conflict structurally even in different files). A token-shaped claim (`word` or `word:word`)
  that is neither defined there nor an existing file/dir at the repo root **fails loud** —
  `claims.mjs check`/`add`/`waves` (and so `start.sh`/`reserve-wave.sh`) exit 2 naming it —
  instead of silently becoming an exact-path claim that overlaps nothing.
- **What to claim:** files the sprint will *modify*, plus its likely doc-sync targets.
  Always exempt: the sprint's own file, its own `docs/sprints/evidence/S-NNN/` directory,
  `docs/sprints/VERIFY.md` (the project's run-and-check recipe, which any sprint that runs the
  app may correct), and the three generated docs.
- Claims are **enforced twice**. While a sprint runs, `scripts/hooks/guard.mjs` refuses an
  Edit/Write inside the sprint's worktree to a path outside its `touches:` — early
  feedback, with the way out in the message (a subagent returns NEEDS_CLAIM; the main
  session runs `claims.mjs add`). A shell command can still write a file no hook sees, so
  the binding check is at `merge-sprint.sh land`: a branch that changed any path outside
  its claims does not land (exit 6, Phase 3 Step 5). `claims.mjs check` keeps compliance a
  one-command habit; a sprint with empty `touches:` is unclaimed and neither check applies
  to it — which is why it cannot join a wave.
- **Claim holders** are the in-flight sprints (`in-progress/`) *plus* any backlog sprints
  reserved by a live wave (`wave:` set) — `claims.mjs check`/`add` treat both as conflicts,
  so a reservation protects files another wave has planned against but not yet started.

### The sprint-main lock

`scripts/sprint/lock.sh` — a `mkdir`-atomic directory at `.git/sprint-main.lock` (the common
git dir, so all worktrees resolve to the same lock). `acquire` waits up to 5 minutes, then
exits 75 with the holder's info (label, worktree, age) — show it to the user and ask.
`status` flags locks older than 60 minutes as probably stale (sized to survive a build-gate
re-run during a completion). **Never steal silently**: show `lock.sh status` to the user,
get confirmation, then `lock.sh steal --force` — it prints the recovery checklist (restore
the lifecycle paths if a transaction died mid-flight; abort any in-progress merge). The one
lock that needs no confirmation is a directory with no owner file: an `acquire` that was killed
between taking the lock and recording its owner. It clears itself once a minute old. A locked
transaction that is merely interrupted (TERM, a failing step) rolls back and releases the lock
through its EXIT trap; `merge-sprint.sh` holds the lock on purpose from `prepare` to `finish`, so
a `land` that died is undone with `merge-sprint.sh abort <branch>` (re-running `land` over its own
half-done work refuses and says so), and a `finish` that died is simply run again.

Two guarantees the scripts already enforce, stated for multi-session operation: every locked
transaction **pulls `--ff-only` before mutating and pushes before releasing the lock** —
commit + push form one critical section, so two sessions cannot race pushes to `main` —
unless the caller defers (`--no-push` — the wave orchestrator's mode). `finish` never pushes
in **any** mode: the code-bearing completion push settles after the lock via the deploy gate +
`scripts/sprint/push-main.sh --expect <your sprint ids>`, which takes the lock itself and
refuses (exit 2) a range carrying another sprint's code; see `orchestration/push-policy.md`. The
ledger scripts (`start.sh`, `unstart.sh`, `reserve-wave.sh`, `claims.mjs add`) push only through
`scripts/sprint/ledger-push.sh`, which pushes **ledger-only or nothing**: if local `main` (shared
by every session in the checkout) carries unpushed code commits, it keeps your ledger commit
local, prints those commits and the `push-main.sh --expect <ids>` their owner settles with, and
the caller exits **3** ("committed locally, push withheld" — not a failure of your transaction,
distinct from exit 2 "rolled back"). A failed push leaves
the local commit intact with printed recovery instructions. When another session's wave is
live, pass `--wait 900` to `start.sh` and `merge-sprint.sh prepare` — the other wave's
completion legitimately holds the lock across its prepare→land→finish window.

---

## Phase 1: Pre-Sprint

**Trigger**: User says "start S-NNN" or "work on S-NNN"

### Step 1: Parse Sprint Frontmatter

Read the sprint file and extract YAML frontmatter: `sprint`, `status`, `goal`, `depends_on`,
`blocks`, `tags`, `story_points`, `plan_date`.

If `plan_date` is null the sprint was never certified implementation-ready by `/sprint plan` —
warn (a solo start may proceed after asking; `/sprint wave` instead runs a planning pass over
such sprints before dispatch, see `orchestration/planning.md`). If `plan_date` predates a dependency's
`end_date` (the waves output tags this `⚠ stale plan`), the plan's `file:line` premises may
cite code that landed work has since moved — re-verify them before trusting the brief.
The same holds for the proposal. If `proposal:` is set and `node scripts/sprint/decisions.mjs
--proposal NNN --since <plan_date>` lists a register `D-n` newer than the brief, that
decision may have superseded something the brief quotes, such as a constraint or a Goal.
Re-verify the brief against it, or re-plan, before trusting the brief.

### Step 2: Dependency Check

For each sprint in `depends_on` (`node scripts/sprint/paths.mjs find S-NNN` on `main`, which
shows in-flight sprints, says where it is):
- If `status: done` → pass.
- If `status: in-progress` → another agent is flying it right now. **Warn via AskUserQuestion**:
  - A: "Wait for / coordinate with the in-flight sprint"
  - B: "Proceed anyway (dependency not met)"
  - C: "Remove this dependency (resolved or no longer relevant)"
- If in `backlog/` → **warn via AskUserQuestion**:
  - A: "Proceed anyway (dependency not met)"
  - B: "Start [blocking sprint] first"
  - C: "Remove this dependency (resolved or no longer relevant)"

Do NOT silently skip unmet dependencies.

### Step 3: Derive Claims + Run the Locked Start Transaction

1. **Derive `touches:`** from the sprint file's per-deliverable `Files:` lists plus the
   doc-sync targets it will plausibly update (Phase 3 Step 2 table). Sprints adding
   migrations claim the `schema` token; sprints adding packages claim `deps`. If
   `/sprint plan` already populated `touches:`, verify it against the deliverables instead
   of re-deriving.
2. **Overlap check** (read-only, no lock):
   `node <repo-root>/scripts/sprint/claims.mjs check --paths <p1,p2,…> --sprint S-NNN`.
   On exit 2, **stop and ask** with the printed overlap pairs; options:
   - A: "Wait for the overlapping sprint to land"
   - B: "Re-scope this sprint's claims (drop/narrow the overlapping paths)"
   - C: "Proceed with acknowledged overlap" — record the overlap in **both** sprint files'
     Risks sections; the second sprint to land owns the conflict resolution at its `prepare`.
3. **Start transaction**: `<repo-root>/scripts/sprint/start.sh S-NNN --touches "<p1,p2,…>"`.
   Under the lock it re-checks claims, moves `backlog/ → in-progress/`, sets
   `status: in-progress` / `start_date` / `touches:`, regenerates the INDEX/ROADMAP blocks,
   commits `sprint: start S-NNN — [name]` **on `main`**, verifies the committed frontmatter
   survived, and pushes (via `ledger-push.sh` — exit 3 means the start committed but the push
   was withheld because local `main` carries someone else's code; proceed, the worktree
   branches from the printed SHA either way). It prints the new `main` SHA — the worktree
   branches from it. In wave mode the orchestrator passes `--no-push`, deferring this push to
   the wave's checkpoint push (`scripts/sprint/push-main.sh`; see `orchestration/push-policy.md`)
   — solo starts always push immediately.

   The inverse exists: `scripts/sprint/unstart.sh S-NNN` is the **only** sanctioned way to
   move an in-flight sprint back to `backlog/` (locked; refuses if the branch carries
   deliverable commits; keeps `plan_date`/`touches:`/decisions). Never hand-roll an unstart.

### Step 4: Create the Sprint Worktree (mandatory)

1. Derive the branch/worktree name from the sprint filename: `S-NNN-kebab-name`.
2. **Claim check**: if `git branch --list 'S-NNN-*'` or `git worktree list` already shows this
   sprint, another agent owns it — stop and ask the user. Do NOT proceed in the primary
   checkout. (Step 3 also fails cleanly if another agent won the start race — the backlog
   file is gone.)
3. Create it, branching from the post-start `main` tip:
   `git worktree add .claude/worktrees/S-NNN-kebab-name -b S-NNN-kebab-name main`
4. Switch the session in with `EnterWorktree {path: ".claude/worktrees/S-NNN-kebab-name"}`.
   All subsequent deliverable reads, edits, and commits happen inside the worktree — the
   primary checkout is only touched via the lifecycle scripts.
5. Setup: `bash <repo-root>/scripts/sprint/worktree-link.sh setup <worktree>` — copies the
   untracked env files listed in `scripts/sprint/worktree-links.json` (`envFiles`) from the
   primary checkout and, in link mode, links the shared dependency dirs (see "Worktree
   toolchain" below). In **install mode** (the default: empty `links`) then install
   dependencies with `{{PACKAGE_MANAGER}}` — the install may run in the background while
   Step 5 proceeds. In **link mode** never install in the worktree.

A solo session then shows the user the **start brief** (shape: `sprint-file-guide.md` §Start
and close briefs) before the long work begins. They switch between sessions and repos, and
this is what re-orients them. A wave or train shows one wave brief instead
(`ORCHESTRATION.md`), and executor subagents show none.

#### Worktree toolchain

`scripts/sprint/worktree-links.json` picks one of two models:

- **Install mode** (`links: []`, the default) — each worktree installs its own dependencies.
  `worktree-link.sh setup` only copies `envFiles`; `teardown` is a passing no-op check.
- **Link mode** (`links` lists dependency dirs, e.g. `node_modules` and per-package
  `*/node_modules`) — every worktree shares the primary checkout's single install via
  symlinks. `setup` links each entry to the primary's copy, parks a real copy already in the
  worktree (e.g. a desktop-app session worktree created with its own root install) under
  `<worktree git dir>/worktree-link-aside/` so there is exactly **one** dependency store
  (two stores make type checkers see every package twice), keeps entries listed in
  `keepIfReal` (generated dirs a sprint regenerates locally), and copies `envFiles`. It refuses
  in the primary checkout, refuses to replace a link pointing somewhere unexpected, and is
  idempotent. Rules in link mode:
  - Never run `{{PACKAGE_MANAGER}}` (install, or any script that may trigger one) inside a
    linked worktree — it rewrites the *primary's* store through the links. Install and
    regenerate dependencies in the primary checkout only; use direct tool binaries in the
    worktree.
  - `gate.sh` / `pre-push-gate.sh` detect any linked worktree (`worktree-guard.sh`) and, when
    the project set the worktree gate commands at install, run that reduced gate instead and
    say so — report a reduced pass as reduced, never as a full gate pass.
  - **Teardown before removal:** `worktree-link.sh teardown <worktree>` removes the links,
    restores anything parked aside, and exits 1 if any link in the primary still points into
    the worktree. Do not `git worktree remove` until it passes.

### Step 5: Doc Drift Validation (token-optimized)

Two gates keep this cheap.

**Gate 1 — DOC_HEALTH gate.** Read `docs/DOC_HEALTH.md` first (small). **Skip any doc marked
"Current"** — only read docs marked "Needs review".

**Gate 2 — Tag-scoped reads.** Among docs that need review, only read those relevant to this
sprint's `tags`. Expand this table as project docs are created — registering a new doc here
is a Close checklist row in the sprint file's Completion Log.

<!-- BOOTSTRAP: seed this table from a scan of the repo's existing docs -->
| Sprint Tag | Docs to validate |
|-----------|-------------------|
| `database` | the schema/data-model doc vs the actual schema files |
| `frontend` | the design-system / component-conventions doc |
| `infra` | the deployment/architecture doc vs actual config |

Validate each doc against reality before trusting it (e.g. a database doc against the actual
schema and migrations; a deployment doc against actual config).

**Output.** List drift found. Fix obvious issues automatically; ask via AskUserQuestion for
ambiguous cases. Commit doc fixes separately on the sprint branch:
`docs: fix drift found in pre-sprint validation for S-NNN`. Exception: if a drift fix touches
`docs/DOC_HEALTH.md` or another generated doc, it goes through the lock on `main` instead
(invariant 3).

### Step 6: Architectural Tradeoff Questions

Read the sprint's **Pre-Sprint Decisions section first** — those decisions are already made;
do not re-ask them. Then read Context (Why), Scope, Technical Details and Verification, cross-reference the codebase, and
surface only the **non-obvious** decisions still open via AskUserQuestion (2–4 max, grouped
in one call) — starting with any Open Questions items explicitly deferred to start:

**Read the proposal first** when the sprint has `proposal:` set: its Direction, Goals /
Non-Goals, Constraints and `## Decisions`. Each option you put to the user is labelled
`consistent with D-n` or `departs from <section>: …`, so that neither of you picks the
locally neat answer that quietly overturns the proposal.

**Classify before asking** (`docs/DECISION_POLICY.md`). A question the brief, an ADR, the
decision ladder or the code's convention already settles is *mechanical*: decide it and
record it — do not ask. What is left is *taste* (reversible, contained) or *reserved*
(security posture, irreversible data change, public contract, spend, weakening a test or
the gate, overturning a recorded decision). A solo start runs in the policy's interactive
mode, so both are asked here; reserved decisions are asked in every mode.

**Qualifies:** architectural tradeoffs with real alternatives; rate limits / quotas /
resource constraints; module boundary decisions; data-model choices hard to reverse.

**Does not:** anything answerable by reading the sprint file; single-reasonable-approach
details; "should I proceed" (the user already said start).

**Record every answer** as a dated entry in the sprint file's Pre-Sprint Decisions section
(`- YYYY-MM-DD (interactive, <mechanical|taste|reserved>, <agent|user>): [decision] —
principle: [which] — rejected: [option] — undo: [how]`; `node scripts/sprint/decisions.mjs`
lists them across sprints) in the **worktree's copy** (invariant 3
permits the branch editing its own sprint file in place) and check off the resolved Open
Questions item. The sprint file is the entire brief for whoever executes — an answer that
lives only in this conversation never reaches them. (In wave flows this step is normally
already done by the planning pass — see `orchestration/planning.md` Step 2.)

**Write back what changes the proposal.** Some answers change what the cited proposal,
or one of its detail files, says. Examples: a departure the user chose, a Goal or stage
outcome narrowed or widened, a Binding constraint waived. Write that answer back:
- edit the proposal section so it says what is true now;
- add a `D-n` line to its `## Decisions` ending `— source: S-NNN`;
- end the Pre-Sprint Decision with `— proposal: D-n`.

A solo sprint makes these edits in its worktree. Claim the proposal file first
(`claims.mjs check --paths docs/proposals/NNN-….md`), and the edit lands with the sprint.
A wave or train executor cannot edit the proposal. It ends the decision
`— proposal: pending` instead, and the master writes it back at the wave's proposal stage
check (`orchestration/wave-close.md`). A decision recorded only in the sprint leaves the proposal
stating something that is no longer true, and the next sprint cut from it inherits the
drift.

---

## Phase 2: Execution

- All deliverable work, gate commands, and commits run **inside the sprint worktree**
  (Phase 1 Step 4).
- **The brief is fixed.** Once `plan_date` is set, execution writes only checkboxes,
  `- Evidence:` lines, in-flight Pre-Sprint Decisions, `## Execution Notes` and the
  Completion Log — never a reworded deliverable or criterion. A brief that turns out wrong
  is a stop-and-ask / **PLAN_GAP** (below) or a Deviation recorded at close
  (`docs/sprints/sprint-file-guide.md` §Brief vs record).
- **Verify the brief first.** Before deliverable 1, confirm the plan's premises against the
  worktree's actual code: the referenced files/symbols exist as described, cited APIs match
  the installed versions (check the dependency manifest when a versioned API is cited), and
  Pre-Sprint Decisions are reflected in what you're about to build. Trivial drift (a symbol
  moved lines) → locate it, record it as a `- YYYY-MM-DD [exec]: …` line in the sprint file's
  `## Execution Notes`, proceed. An approach-invalidating gap
  (stale premise, missing referenced file, unresolved decision, an acceptance criterion you
  cannot evaluate) → do not code around it: a solo session asks via AskUserQuestion with
  concrete alternatives; an execution subagent stops and returns **PLAN_GAP** per
  `orchestration/failure-handling.md`.
- **Principles and structure before logic.** Read `docs/principles/README.md` once, and open
  `docs/principles/<name>.md` for each principle that applies to a deliverable. Choose the data
  shape before writing logic: a state machine over scattered booleans, a table or registry over
  branching, one owner per piece of state. In `### Outcome` name each principle that changed a
  decision, with the decision (`Principle: <name> → <what you did differently>`) — a citation
  with no decision means it was not applied. The bar in the brief is the whole bar: add no
  gate, sign-off or review round above its criteria and `scripts/sprint/gate.sh`.
- **Shape limits.** The git pre-commit hook (and `scripts/sprint/gate.sh`) refuses added code
  with over-long or branchy functions, inheritance for reuse, or comments that narrate code
  (`docs/ENGINEERING_PRINCIPLES.md`, "Shape limits"). When it refuses, fix the shape — never
  the threshold, and never restructure a test or silence the tool (`noqa`, `biome-ignore`) to
  get past it.
- Read deliverables sequentially (1, 2, 3 …). The sprint file is the source of truth for what
  to build.
- For each deliverable:
  1. Read all referenced files before changing anything.
  2. **Test-first (RED).** Write the failing test for the behavior and run it — watch it fail
     for the right reason. (Skip only when test-first genuinely doesn't fit — exploratory spike,
     pure config, visual/UI — and say so + state how you'll verify instead. Traps:
     `docs/sprints/testing-anti-patterns.md`.)
     For a bug fix or a tested behaviour keep the failing run: its output tail (or the
     failing-test commit sha) becomes the criterion's `- Failing-first:` line. No cheap honest
     test path (broad harness, brittle mocks, production-only state)? Write
     `- Failing-first: none — <why>` — prefer no new test over a bad one; never fake one.
  3. **Implement (GREEN), then refactor** — the simplest change that passes (run the decision
     ladder first — reuse > stdlib > platform > installed dep > one line > new code; YAGNI/KISS,
     `docs/ENGINEERING_PRINCIPLES.md`); clean up only once the test is green.
  4. **Gate before commit** — run `scripts/sprint/gate.sh --scoped --sprint S-NNN`; all
     commands must pass, plus any deliverable-relevant tests not covered by the gate. Fix
     failures before committing — do NOT commit broken code and defer.
     **Scoped gate:** if the project set a scoped command in `scripts/sprint/gate.json`, this
     runs only what your changed files need (`gate: scoped …` — *not* a full pass, and
     reported as such); with none set it IS the full gate. `critical` / `risk: high` sprints,
     a deleted file, and any change touching a listed always-full path (lockfiles, CI,
     migrations, shared config) always get the full gate in the worktree too. **The full gate
     runs once, at landing** — `merge-sprint.sh land` runs `gate.sh` itself in the branch's
     worktree unless a passing unscoped run is already recorded for the branch's exact tree
     (a batch's one gate run in its integration worktree is that record), and refuses a red
     one (exit 7, `main` untouched). Loosening `gate.json` is the user's decision
     (`docs/DECISION_POLICY.md`).
  5. Check off acceptance criteria only when you can point to the file/test/output that
     proves each — and write that proof into the sprint file as the criterion's
     `- Evidence: [read|ran|reproduced|unproven] …` line (sprint-file-guide grammar — the level
     says how far the claim was proven; `[unproven]` is a permitted, honest label; a brief with a
     `- Browser-visible:` line in `## Verification` needs `[reproduced]` browser evidence — see
     sprint-file-guide §Browser evidence) in the same
     edit as the `[x]`; the
     branch may edit its own sprint file in place (invariant 3). Automated criteria only —
     Manual criteria stay unchecked: report what to verify and leave the box for the user
     at close (Phase 3 Step 1).
  6. Commit atomically per deliverable (not per file): `S-NNN: [deliverable description]`.
- **Blockers/ambiguity:** do NOT guess or skip — ask via AskUserQuestion with concrete
  alternatives. If a deliverable turns out unnecessary, ask whether to skip and update the
  sprint file. Hit an unexpected bug or failing test? Use `/debug` — root-cause before fixing.
  If the stop was caused by a brief gap (stale premise, missing file, unevaluable criterion),
  log one line in `docs/sprints/PLANNING_LEARNINGS.md` after resolving it (create if absent;
  newest first — readers read the newest 20, older entries are never deleted; a doc-sync
  target: claim the file if editing it mid-sprint, full tier).
  A gap that invalidates the premises of **other un-started backlog sprints** — not just
  this brief — escalates past in-place repair: finish or descope the current sprint, then
  route to `/plan recut` rather than hand-editing the backlog. A gap that leaves the other
  sprints intact but needs **a sprint the breakdown never cut** routes to `/plan amend NNN`
  when the sprint serves a proposal. A change of direction routes to `/proposal NNN`. An
  in-flight decision that changes the proposal follows Phase 1 Step 6's write-back rule.
- **Deferred work:** anything descoped or discovered-but-not-done goes to `docs/TODOS.md`
  with a backlink to this sprint — not into a comment, not into thin air. (`docs/TODOS.md`
  edits are doc-sync targets; claim the file if editing it mid-sprint.)
- **Claims discipline.** Before editing any file NOT matched by this sprint's `touches:`, run
  `node <repo-root>/scripts/sprint/claims.mjs check --paths <path,…> --sprint S-NNN`.
  - Free → expand the claim: `node <repo-root>/scripts/sprint/claims.mjs add S-NNN <path…>`
    (a small locked commit on `main`) **and mirror the identical `touches:` addition in the
    branch's copy of the sprint file in the same turn** (identical edits on both sides merge
    cleanly at land).
  - Claimed by another in-flight sprint → **stop and ask** — do not edit the file.

**Red flags — don't rationalize past these:**
- "I'll write the test after." Then it's shaped to the code you wrote and you never watched it
  fail — write RED first.
- "I'll commit this broken and fix it next." The gate must pass before every commit.
- "A try/catch makes the error go away." That hides the bug — `/debug` it.
- "The plan says the v2 API, so I'll write v2 even though the repo has v3." The brief's
  premises are claims to verify, not facts to transcribe.

---

## Phase 3: Post-Sprint

**Trigger**: All deliverables complete, all acceptance criteria checked.

### Step 1: Acceptance Criteria Evidence Check

For each criterion — the deliverables' and Verification's End-to-end ones alike — cite one of: a test name that asserts it, a file path + line range that
implements it, or command output that demonstrates it — **written into the sprint file** as
the criterion's indented `- Evidence:` line (sprint-file-guide grammar). A checked box without
an Evidence line does not count; evidence that lives only in a conversation or in the
gitignored wave ledger is lost. **Verify the observable difference** the criterion
describes — the value in the response, the row actually written, the model that answered —
not merely that the operation returned without error. An **Automated** criterion's evidence
is the output of the exact command it names. A **Manual** criterion is never self-checked:
present each to the user via AskUserQuestion — confirmed / needs work / descope — and on
confirmation check its box and append `— confirmed YYYY-MM-DD`. For any unevidenced
automated criterion, ask via AskUserQuestion:
- A: "Implement the missing piece now"
- B: "Descope — leave the box unchecked, append `— descoped: <why> (TODOS #N)` to the
  criterion, and add the TODOS row"
- C: "Spin out into a follow-up sprint": `/plan amend NNN "<gap>"` when this sprint
  cites a proposal (it anchors the work to the proposal and records it, folding review
  follow-ups into the stage's one hardening sprint); `/sprint create` only for standalone work

To run the app for `[reproduced]` evidence, read `docs/sprints/VERIFY.md` first — the
project's recipe for installing, starting, exercising and stopping it. If it is unfilled, or a
step is wrong and you have just worked out the real one, fix it in the same sprint; do not
report that something works without the steps you ran and what you saw.

Artifacts that don't fit a line — screenshots, smoke transcripts, measurement or
investigation reports, operator runbooks — go in
`docs/sprints/evidence/S-NNN/<YYYY-MM-DD>-<kind>-<slug>.<ext>` (`kind` ∈ smoke, screenshot,
measure, transcript, runbook; reports are verdict-first), committed on the sprint branch
(the own-sprint evidence dir is claim-exempt) and cited by path from the Evidence line.
Never cite `.claude/sprint-orchestration/` — it is gitignored. A later sprint that proves an
older sprint's deferred criterion back-annotates that older `done/` file on `main` under the
lock at its own close (`— verified by S-MMM on YYYY-MM-DD`, Evidence path).

Then fill the **Completion Log** in the worktree's copy of the sprint file (SPRINT_TEMPLATE):
`### Outcome` (2–4 sentences — the narrative) and its one-sentence version in the
frontmatter `summary:` (≤200 chars, quoted — the sprint's Done-ledger row), `### Review`,
`### Deviations from brief`, `### Deferred`, `### Learnings` (`— none` is valid for each),
and annotate the
`### Close checklist` rows you can answer now. `Docs synced` / `New docs registered` /
`ADR check` stay **unchecked** until Steps 2–3 give their real outcomes; `Deployed` is
finalized on `main` at Step 5. If the file predates the structured log (no `### `
subsections), append them from SPRINT_TEMPLATE first. Commit `S-NNN: completion log`. Lint
it now with the doc-sync rows still open:
`node <repo-root>/scripts/sprint/close-check.mjs <worktree>/docs/sprints/in-progress/S-NNN-*.md --awaiting-doc-sync`
Do not proceed to doc sync until every remaining criterion has an Evidence line or a
descope annotation.

**The doc-sync rows carry real outcomes, ticked by whoever does the sprint's work — never
`pending`, never left for `main`.** Steps 2–3 run on the sprint branch before Step 4 and
tick the three rows; then lint again **without** the flag — `land` runs that full check and
refuses (exit 5) on an incomplete record, and close-check fails any row annotated
`pending` / `awaiting` / `tbd` (`checklist-pending`). (Wave/train sprints: the run's
Doc-sync phase does Steps 2–3 and hands the executor the outcomes to tick —
`orchestration/start-and-launch.md` Step 4.)

### Step 2: Doc Sync

`git diff` from the sprint's first commit to HEAD. For each tracked doc, check whether the
diff touches anything it references and update stale sections. Typical triggers: schema /
migration changes → the data-model doc; build scripts / dependencies → the development doc;
env vars → development + deployment docs; UI tokens or components → the design doc; a new
external service → architecture + deployment docs.

Apply Claude-readability rules: full paths for every file/service/table mentioned; relative
links between docs; add `<!-- last-verified: YYYY-MM-DD by S-NNN -->` to updated sections.

Always check three files whatever the triggers say:
- `docs/ARCHITECTURE.md`: a new component, store, flow or dependency rule, or a changed one.
  If it is unfilled and the sprint built or changed a component, fill the rows the sprint
  touched.
- `docs/glossary.md`: a concept the sprint named for the first time gets an entry; a renamed
  one is renamed there.
- The instruction file's `## Hard rules` (in `CLAUDE.md` or `AGENTS.md`): if the sprint added
  a lint, hook or test that enforces a rule, update that row's "Enforced by".

**If the sprint created a new doc, register it**: add a `DOC_HEALTH.md` row and a tag→doc
row in Phase 1 Step 5 — that's the `New docs registered` Close checklist row (the
DOC_HEALTH row itself is written on `main` at Step 5; the row names it now).

Tick `Docs synced — <docs updated | none: reason>` and `New docs registered — <row(s) | none:
no new docs>` in the sprint file. Commit: `docs: sync documentation after S-NNN`.

### Step 3: ADR Check (mandatory)

Run `/adr check` over this sprint's commit range. If the sprint introduced a significant
architectural decision not in an existing ADR, draft one (`/adr create`). Record the outcome
on the Close checklist's `ADR check` row either way (`— ADR-NNN` or `— none: reason`), and
tick it. Then run the full lint (no `--awaiting-doc-sync`) and fix until exit 0.

### Step 3.5: Risk-Tiered Review (solo sprints only)

Check the sprint's diff against the risk-tier table in `docs/sprints/review-calibration.md`
(auth/permissions, schema/migrations, public contracts or a changed contract that already has consumers, test deletion/loosening, secrets,
payment/irreversible mutation, trust-boundary parsing). **High-risk** → run a fresh-context
**cross-provider** `reviewer` pass (diff base = the sprint branch vs `main`, via
`scripts/sprint/cross-review.mjs --risk high` — Gemini 4 when running in Claude Code; Claude
when running in Antigravity; a quota limit stops the review for you to decide — it never
falls back to a host-provider reviewer here) before preparing the merge; fix Critical/Important findings and re-run
`gate.sh`. **Not high-risk** → skip — review depth scales with blast radius; do not add a pass
to every sprint. A sprint with `kind: spike` gets one review
whatever its `risk:`: the single `spike` lens (`--lens spike`; the four questions in
`review-calibration.md`, "Spike review"), never the deep pass. Record the outcome under `### Review`: findings by severity with disposition
(`— fixed <sha>` / `— declined: <why>`), or the literal `— not run: low risk (Step 3.5)`. A
finding the reviewer tags `pre_existing` (lines this diff did not add or change) does not block
and is not fixed here: record it `— pre-existing: TODOS #N` and add the `docs/TODOS.md` row
(`review-calibration.md`, "Bounded re-review").
(Wave/train sprints skip this step entirely — every one of them is reviewed independently
by the orchestration layer on the alternate provider before it lands, and that review's record
is written into `### Review` at land; see `orchestration/run-returns.md` and `orchestration/landing.md` (Steps 4–5).)

### Step 3.6: Proposal Stage Check (solo sprints only)

If the sprint cites a proposal (frontmatter `proposal:`, or a Context
`Source: docs/proposals/NNN-…` line), check whether this was the LAST open sprint for that
proposal + stage: Grep `backlog/` and `in-progress/` on `main` for the same citation (same
`stage k/` when staged). Others remain → note "stage still in progress" and continue to
Step 4. (Wave/train sprints skip this step — the master runs the check once at wave close /
train close; see `orchestration/wave-close.md` and `orchestration/train.md`.)

**Where proposal state is written.** A proposal that opens with a `---` header (v1.18+):
stage state is the stage's row in its `## Status` table (State column), and proposal
status is the header's `status:` key, with `closed:` set to the date. An older proposal:
stage state is the stage's `- Status:` line, and proposal status is the `**Status**:`
line, written `delivered YYYY-MM-DD`.

**Write-back check (every sprint that cites a proposal, last or not).**
1. Run `node scripts/sprint/decisions.mjs --proposal NNN`.
2. Every `PENDING` line from this sprint is written back now, in the worktree, with the
   proposal file claimed. Edit the section to current truth, add the `D-n` with
   `— source: S-NNN`, and replace `pending` with the id.
3. Re-read `### Deviations from brief` and the Pre-Sprint Decisions that carry no
   `— proposal:` tag. Does any of them change what the proposal says (Direction, a Goal,
   a Non-Goal, a Constraint, a stage outcome, a detail file)? If so, write it back the
   same way.
4. Name any un-started sprint of this proposal whose Binding constraints still quote the
   text that changed. It needs `/sprint plan` again before it starts.

If this was the last:
- **Staged proposal, non-final stage** → set that stage's state to `delivered YYYY-MM-DD`
  in the proposal file — stage the edit in the worktree; it lands with the sprint via Steps
  4–5's normal merge (no separate main-lock commit). Then tell the user: "Stage k of
  proposal NNN is complete — the proposal defines a gate here: [gate question]." Offer
  `/proposal NNN` to decide it. Do NOT decide the gate inline at sprint close, and do not
  plan the next stage without it.
- **Staged proposal, final stage** (no gate by design) → set the stage's state to
  `delivered YYYY-MM-DD` the same way AND, after the success signal check below, set the
  proposal's status to delivered, and say so — there is no gate to decide.
- **Un-staged proposal** → after the success signal check below, set its status to
  delivered the same way and say so.

**Success signal check (before any proposal is set to delivered).** A proposal is delivered
when its problem is solved, not when its sprints have landed. Find the `Success signal:` line
in the proposal's latest breakdown or recut Plan record entry (in `NNN-title/record.md` when
the proposal has that folder). Then:
- `→ S-NNN`: read that sprint's End-to-end evidence for the signal. **Met** → set delivered
  and add `- Success signal: met — <the evidence>` under the closing sprint's `### Outcome`.
  **Not met, or no evidence** → do NOT set delivered: the proposal stays `active` (the final
  stage's state is still written `delivered`). Tell the user what the evidence shows and offer
  `/plan NNN amend` for the missing work, or `/proposal NNN` if the signal itself was wrong.
- `→ after release — <how, when>`: set delivered, add `- Success signal: after release —
  <how, when>` under `### Outcome`, and add a `docs/TODOS.md` row to measure it then.
- No line (a record written before v1.38): check the signal from the proposal's Problem
  section against the landed evidence the same way. If nothing can show it, set delivered and
  write `- Success signal: unchecked — <why>` under `### Outcome`.

### Step 3.7: Learnings

Fill `### Learnings` in the worktree copy — one line per lesson in the sprint-file-guide
grammar (`- YYYY-MM-DD S-NNN <plan|test|review|design|exec>: <what happened> → rule: <one
line>`), or `— none`. A `plan`-class line — a gap that would have changed another sprint's
brief — is also prepended to `docs/sprints/PLANNING_LEARNINGS.md` (a doc-sync target: on
`main` during Step 5's pause, or claim the file; never delete older entries). Other classes stay in the sprint
file and are read back by `node scripts/sprint/learnings.mjs` (newest first, any class):
the `reviewer` agent and `/review` start from the `review`/`test` lines, and a rule it
flags `RECURRING` (three or more sprints) is promoted into `/review`'s Project-Specific
Checks — or better, enforced: run `/correct` and pick the highest level that works
(architecture, then types, then a lint or gate check, then a test; docs last), prove the new
check fails on the past mistake, and propose adding it to the project's gate (the gate is the
user's call; no sprint executor edits it). A rule only written down is the weakest fix. Write the `rule:` half as a reusable instruction — it is what the
next reviewer acts on.

### Step 3.8: End-to-End Suite Check (projects with an e2e suite)

If the sprint's `touches:` adds or changes end-to-end specs (or the code paths they drive),
run that suite locally **before the code-bearing push** — CI is not the first place a new spec
runs. Record the **pass / fail / skip counts** in the Completion Log, not the exit code: an e2e
runner that skips everything (missing seed data, an unmet precondition) exits 0 and looks
green. Specs that cannot run locally are listed by name with the reason. Wave mode runs this
once, on the merged `main`, before checkpoint P3 (`orchestration/wave-close.md`, Step 6) rather than per sprint.

### Step 4: Prepare (locked)

Run `<repo-root>/scripts/sprint/merge-sprint.sh prepare S-NNN-kebab-name`. It acquires the
sprint-main lock — **and keeps it through Step 5**, so `main` cannot move underneath the
completion — verifies the ledger (primary clean on `main`), ff-pulls, and merges `main` into
the sprint branch.

- Exit 0 — the branch already contains `main`; go straight to Step 5.
- Exit 3 — the merge brought in changes from other landed sprints: **re-run
  `scripts/sprint/gate.sh`** (the bare, full gate; plus deliverable-relevant tests) in the
  worktree, then Step 5. The lock is held while the gate runs — that serialization is the
  point of the merge queue. (With a scoped gate configured, `land` re-runs it for you if you
  do not: the merge changed the tree, so no earlier record applies.)
- Exit 1 with conflicts listed — real conflicts outside the generated docs (the script
  auto-resolves generated-doc conflicts by taking `main`'s side, since their regeneration
  happens on `main`). Resolve in the worktree, commit, re-run `prepare`. Branches following
  this protocol cannot conflict on generated docs at all — the branch never edits them.

### Step 5: Land (locked)

1. `merge-sprint.sh land S-NNN-kebab-name` — **first lints the branch's copy of the sprint
   file with `close-check.mjs`**: exit 5 means the Completion Log is incomplete (unevidenced
   criteria, placeholders, unannotated checklist rows) — `main` is untouched and the lock is
   kept; fix the record on the branch (commit `S-NNN: completion log`) and re-run `land`
   without a new `prepare`. `--allow-incomplete "<reason>"` lands anyway and writes the
   reason under the file's `### Deviations from brief` — an auditable exception, not a
   habit. **Then it checks claims**: every path the branch changed (other than the
   sprint's own file, its `docs/sprints/evidence/S-NNN/` directory and the generated docs)
   must be inside the sprint's `touches:`. Exit 6 lists the ones that are not — `main`
   untouched, lock kept. Those files were never checked against other in-flight sprints:
   `merge-sprint.sh abort <branch>`, then `claims.mjs add S-NNN <path…>` (exit 2 = another
   sprint holds it — a real conflict to resolve, not to override), then `prepare` and
   `land` again. `--allow-outside-claims "<reason>"` is the audited escape, also written
   to Deviations; using it, like `--allow-incomplete`, is a *reserved* decision
   (`docs/DECISION_POLICY.md`) — ask the user. A `GATE-SENSITIVE:` list in the output
   (the commit gate, CI config or deleted tests changed) needs the user's confirmation
   before `finish`. **Then, where a scoped gate is configured, the full gate** (see Phase 2
   step 4): exit 7 = it was red — `main` untouched, lock kept, the sprints whose files the
   failure names are listed; fix on the branch and re-run `land`, or `abort`. Then it merges
   `--no-ff` into `main`, moves the sprint file
   `in-progress/ → done/<bucket>/` (its permanent home; nothing else moves), flips
   `status: done` + `end_date`, **stamps the sprint's `S-NNN:` deliverable commits + merge
   SHA under `### Commits`**, and regenerates the generated blocks — including INDEX's
   Done block and the bucket's `LEDGER.md`, built from the file's `summary:` (which the
   close-check lint requires). It exits 4, pausing for the semantic docs.
2. **Author the semantic docs** — editing by absolute path in the **primary checkout** (the
   lock is yours; do not commit):
   - `docs/DOC_HEALTH.md`: "Last Verified" / "By Sprint" rows for docs this sprint checked,
     status updates, a History entry.
   - `docs/sprints/INDEX.md`: the ONE `_Last updated_` header line — overwritten, never
     stacked (`regen --check` fails on a second one or any `_Previously` line). Done rows are
     generated; to change one, edit the sprint file's `summary:` (`finish` re-runs regen).
   - `docs/sprints/ROADMAP.md`: narrative (Status paragraph, newly-unblocked sprints from
     this sprint's `blocks`, the ONE `_Last updated_` line — overwritten, never stacked).
   - The landed `docs/sprints/done/<bucket>/S-NNN-*.md`: only `Deployed`, when the deploy
     gate decides. `Docs synced` / `New docs registered` / `ADR check` were ticked on the
     branch (Steps 2–3, or the run's Doc-sync phase) — never re-tick them here.
     Prepend any `plan`-class `### Learnings` line to `docs/sprints/PLANNING_LEARNINGS.md`.
   - Any other edit this pause needs (README.md, AGENTS.md, an ADR): make it here too —
     `finish` commits every tracked edit in the primary checkout and every file created
     since `land`, attributed to the sprint and named in the commit body.
3. `merge-sprint.sh finish S-NNN-kebab-name` — verifies the moved file kept
   `status: done` (commit hooks that stash unstaged changes can silently drop edits made
   around a `git mv`), guards against `" 2."` macOS sync-duplicate files, commits
   `sprint: complete S-NNN — [name]` `--no-verify` — the lifecycle files plus every tracked
   edit and every file created since `land` (listed in the commit body), and releases
   the lock. It also writes each sprint's phase timings into its done file (one `timings:`
   frontmatter line, folded from stamps `start.sh`, `gate.sh`, the DONE gate and the landing
   scripts keep outside git — so parallel branches never conflict over them; a sprint with
   no stamps is left alone). `node scripts/sprint/timings.mjs report` summarises them. **`finish` never pushes, in any mode** (`--no-push` is accepted as a no-op) —
   the code-bearing push is settled after the lock is released, behind the deploy gate, by
   `push-main.sh --expect <ids>` only. Other ledger-only lifecycle
   commits (start, claim expansions, wave reservations)
   carry a trailing ` [skip ci]`; this completion commit never does — it is the HEAD of a
   code-bearing push, and a skip marker there would skip CI for the landed code.
   - **Solo:** ask the deploy-gate question (AskUserQuestion — pushing `main` deploys via
     any connected platform): **Push now (deploy)** (recommended) → `bash
     scripts/sprint/push-main.sh --expect S-NNN`, then Step 6's CI check (exit 2 = the range
     carries another sprint's code: show the printed groups and ask before re-running with
     `--allow-foreign`); **Hold** → keep commits local,
     state that main is ahead of origin (the board surfaces it; `push-main.sh --expect S-NNN`
     is the catch-up path and Step 6 rides the eventual push). Never ask while the lock is held —
     `finish` releases it first.
   - **Wave mode:** the push defers to the wave's gated checkpoint push
     (`orchestration/push-policy.md`, checkpoint P3).
   - **Train mode:** Steps 4–6 run once **per checkpoint segment**, not per sprint:
     `land`/`finish` take `--sprints S-A,S-B,…` and one lock transaction lands the whole
     segment; the push follows the T1 push policy (`orchestration/train.md`).

If anything goes wrong mid-land: `merge-sprint.sh abort S-NNN-kebab-name` rolls `main` back
to the recorded pre-land SHA and releases the lock.

### Step 6: Post-Push CI Check + Worktree Cleanup

1. **If the project has CI**, verify the completion push's runs are green before declaring the
   sprint closed — pushed-but-red is a silent failure mode: the push step always ran, but
   nobody read the result. Run the command `push-main.sh` printed:
   `bash scripts/sprint/verify-ci.sh <pushed sha> --base <pre-push origin tip>`. It waits for
   each required workflow in `scripts/sprint/ci-gates.json` (and the deploy, if
   `deployEnvironment` is set) and **fails closed**: exit 0 = green or provably not triggered
   by this range; 1 = red (failure / timed out / failed deploy); **2 = not verifiable, which is
   not green** — an expected run that never appeared within the grace period, a `gh` error,
   cancelled, timeout, or missing config. Omitting `--base` makes every gate expected (the
   docs-only shortcut needs the base to prove it). `SKIP_CI_VERIFY=1` requires
   `SKIP_CI_VERIFY_REASON="<why>"` and the reason goes in the close summary. Cite the run IDs
   it prints, not just the exit code. A red run
   **reopens the sprint's close**: fix on a follow-up commit (small fixes can go straight to
   `main` under the lock; anything larger reopens the worktree), then re-verify. Tag the fix
   commit's subject with the sprint id (`fix(S-NNN): …`) — `push-main.sh --expect` treats a
   commit with no sprint id as foreign code and refuses it. Cite the
   green run IDs in the close summary. (No CI? skip this step.) The check runs against the
   **actual** push, whenever the deploy gate lets it happen — a held push carries this
   check with it. (Wave mode: this check runs
   once, against the wave-end checkpoint push — see `orchestration/wave-close.md` Step 6 and `orchestration/push-policy.md` checkpoint P3 —
   not after each sprint's `finish`.)
2. `ExitWorktree {action: "keep"}` — returns the session to the primary checkout
   (path-entered worktrees are not auto-removed, so "keep" is correct here).
3. `bash scripts/sprint/worktree-link.sh teardown .claude/worktrees/S-NNN-kebab-name` — must
   pass before removal (see "Worktree toolchain").
4. `git worktree remove .claude/worktrees/S-NNN-kebab-name`
5. `git branch -d S-NNN-kebab-name` (safe: the branch is merged).

A solo session ends by showing the user the **close brief** (`sprint-file-guide.md` §Start
and close briefs). It is also the last thing a session that stops without landing shows. A
wave or train shows one wave close brief (`ORCHESTRATION.md`).

---

## Rejecting a sprint

`/sprint reject S-NNN [reason]` discards a **backlog** sprint while keeping the record:
a locked main-ledger transaction (lock → `git mv backlog/ → rejected/`, `status: rejected`,
dated one-line reason in the file → regen → commit `sprint: reject S-NNN — [reason]
[skip ci]`). A sprint holding a `wave:` reservation is never rejected silently — release
the reservation first. Only backlog sprints can be rejected; in-progress work is completed,
descoped, or unstarted (`unstart.sh`) instead. Reversal is the same transaction backwards;
the rejection note stays in the file as history.

---

## Generated Blocks & Regeneration

`docs/sprints/INDEX.md` and `docs/sprints/ROADMAP.md` contain regions delimited by
`<!-- BEGIN GENERATED: name -->` / `<!-- END GENERATED: name -->`, regenerated **only** by
`scripts/sprint/regen.mjs` (run automatically by `start.sh` and `merge-sprint.sh land`, or
manually via `node scripts/sprint/regen.mjs`; `--check` exits 2 on drift —
`node scripts/sprint/regen.mjs --check` is a cheap one-liner for CI or a pre-push hook if
you want mechanical drift detection):

- INDEX.md: `totals`, `in-progress` (table incl. each sprint's `touches:`), `backlog`
  (table; the Goal column is the sprint's `short:` frontmatter, the Tasks column its
  `tasks:`, dep-cell notes its `deps_note:`), `recent-done` (the 20 newest finished sprints,
  each row the file's `summary:`, plus links to the ledgers).
- `done/<bucket>/LEDGER.md`: whole files, one per hundred ids — every finished sprint in
  that bucket (`scripts/sprint/ledger.mjs` owns their shape; regen writes them).
- ROADMAP.md: `graph` (Mermaid — nodes labeled `S-NNN · short (pts)`, edges from
  `depends_on`, colors from state) and `critical-path` (longest `depends_on` chain by
  story points), both over OPEN work — sprints not yet done plus the done sprints they
  directly depend on. Finished history is the ledger's job.

Everything **outside** the markers (INDEX's one header line and narrative; ROADMAP
Status/phasing prose) is LLM-maintained and edited **only on `main` under lock** (Phase 3
Step 5.2 or a locked `/sprint create`/`plan` commit). `docs/DOC_HEALTH.md` remains fully
LLM-authored under the same rule. Hand-edits inside a generated block self-heal at the next
lifecycle event — regen runs unconditionally.
