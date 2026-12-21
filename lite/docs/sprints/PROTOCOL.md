# Sprint Execution Protocol (lite)

This document defines the sprint lifecycle that Claude Code follows when executing sprints in
{{PROJECT_NAME}}. The `/sprint` skill defers to this file — it is the source of truth.

Sprint files live in `docs/sprints/` with four directories: `backlog/`, `in-progress/`,
`done/`, `rejected/`. A finished sprint's home is `done/<bucket>/`, one folder per hundred
ids (S-1384 → `done/1300-1399/`), and it never moves again;
`node scripts/sprint/paths.mjs done-home S-NNN` prints it, `find S-NNN` locates any sprint,
`next-id` gives the next free number. This is the **lite** tier: **one sprint at a time**. If `in-progress/`
is non-empty when starting a new sprint, stop and ask the user before proceeding. (The full
tier adds parallel sprints with file claims, a main-branch lock, and per-sprint worktrees —
upgrade via `/bootstrap-project --upgrade`.)

---

## Phase 1: Pre-Sprint

**Trigger**: user says "start S-NNN" or "work on S-NNN".

### Step 1: Parse Sprint Frontmatter

Read the sprint file and extract: `sprint`, `status`, `goal`, `depends_on`, `blocks`, `tags`,
`story_points`, `plan_date`.

If `plan_date` is null the sprint was never certified implementation-ready by `/sprint plan` —
warn and offer via AskUserQuestion: run `/sprint plan S-NNN` first (recommended), or proceed
with the thin plan.

If `proposal:` is set, run `node scripts/sprint/decisions.mjs --proposal NNN --since
<plan_date>`. If the proposal's own register gained a `D-n` after the brief was certified,
the brief may quote what that decision changed: a superseded constraint, a narrowed Goal.
Offer the same choice, with re-planning recommended. A brief certified against an older
proposal is stale in the same way a brief certified against older code is.

### Step 2: Dependency Check

For each sprint in `depends_on` (`node scripts/sprint/paths.mjs find S-NNN` says where it is):
- `status: done` → pass.
- In `backlog/` → **warn via AskUserQuestion**:
  - A: "Proceed anyway (dependency not met)"
  - B: "Start [blocking sprint] first"
  - C: "Remove this dependency (resolved or no longer relevant)"

Do NOT silently skip unmet dependencies.

### Step 3: Start the Sprint

1. Confirm `in-progress/` is empty (or ask).
2. `git mv` the file `backlog/ → in-progress/`; set `status: in-progress` and `start_date`.
3. Update the In Progress / Backlog tables in `docs/sprints/INDEX.md` by hand.
4. Commit: `sprint: start S-NNN — [name]`.
5. Start the sprint's clock: `node scripts/sprint/timings.mjs stamp S-NNN start` (silent; it never fails
   a step — see Phase 3 Step 4 for what the stamps become). When a sprint is parked on something that is not
   work (a question waiting for the user, an overnight pause), stamp `wait` as it parks and `resume` as it
   picks up (`node scripts/sprint/timings.mjs stamp S-NNN wait`); that stretch is reported as waiting, not as
   review time.

Work happens on the current branch by default; use a feature branch if the user prefers.

Then show the user the **start brief** (shape: `sprint-file-guide.md` §Start and close
briefs) before the long work begins. They switch between sessions and repos, and this is what
re-orients them.

### Step 4: Doc Drift Validation (token-optimized)

Two gates keep this cheap:

**Gate 1 — DOC_HEALTH gate.** Read `docs/DOC_HEALTH.md` first (small). **Skip any doc marked
"Current"** — only read docs marked "Needs review".

**Gate 2 — Tag-scoped reads.** Among docs needing review, only read those relevant to this
sprint's `tags`:

<!-- BOOTSTRAP: seed this table from a scan of the repo's existing docs -->
| Sprint Tag | Docs to validate |
|-----------|-------------------|
| `database` | the schema/data-model doc vs the actual schema files |
| `frontend` | the design-system / component-conventions doc |
| `infra` | the deployment/architecture doc vs actual config |

List drift found. Fix obvious issues; ask for ambiguous cases. Commit doc fixes separately:
`docs: fix drift found in pre-sprint validation for S-NNN`.

### Step 5: Architectural Tradeoff Questions

Read the sprint's **Pre-Sprint Decisions section first** — those decisions are already made;
do not re-ask them. Then read Context (Why), Scope, Technical Details and Verification, cross-reference the codebase, and
surface only the **non-obvious** decisions still open via AskUserQuestion (2–4 max, grouped in
one call) — starting with any Open Questions items explicitly deferred to start.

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

**Qualifies:** architectural tradeoffs with real alternatives; rate limits / quotas / resource
constraints; module boundary decisions; data-model choices hard to reverse.
**Does not:** anything answerable by reading the sprint file; single-reasonable-approach
details; "should I proceed" (the user already said start).

**Record every answer** as a dated entry in the sprint file's Pre-Sprint Decisions section
(`- YYYY-MM-DD (interactive, <mechanical|taste|reserved>, <agent|user>): [decision] —
principle: [which] — rejected: [option] — undo: [how]`; `node scripts/sprint/decisions.mjs`
lists them across sprints) and check off the resolved Open Questions
item. An answer that lives only in this conversation is lost to any later session that picks
the sprint up.

**Write back what changes the proposal.** Some answers change what the cited proposal,
or one of its detail files, says. Examples: a departure the user chose, a Goal or stage
outcome narrowed or widened, a Binding constraint waived. Write that answer back in the
same commit:
- edit the proposal section so it says what is true now;
- add a `D-n` line to its `## Decisions` ending `— source: S-NNN`;
- end the Pre-Sprint Decision with `— proposal: D-n`.

A decision recorded only in the sprint leaves the proposal stating something that is no
longer true. The next sprint cut from the proposal then inherits the stale text, and the
drift compounds. Most decisions stay inside the sprint and need no tag.

---

## Phase 2: Execution

**Execution mode.** Run Phase 2 via a subagent-driven execution skill when one is installed
(e.g. `superpowers:subagent-driven-development`) — this is the default, not an option: the
sprint file is the plan, its numbered deliverables are the tasks, and the rules below bind
every implementer subagent (hand them into each dispatch as global constraints — especially
the gate before every commit and the `S-NNN:` commit grammar). The execution skill's own
final review complements Phase 3, it does not replace it: `/sprint done` (evidence check,
doc sync, ADR check) always runs afterwards. Deliverables marked "independent of all
prior deliverables" (`docs/sprints/sprint-file-guide.md`) may be dispatched to implementer subagents
in parallel — one message, multiple dispatches — when each implementer works in its
own worktree/checkout; in a single shared checkout execute serially (concurrent
implementers would gate and commit over each other's half-done changes). Dependent
deliverables stay serial, and every implementer still obeys the gate-before-commit
rule. Only when no such skill is available, execute
Phase 2 solo exactly as written.

- **The brief is fixed.** Once `plan_date` is set, execution writes only checkboxes,
  `- Evidence:` lines, in-flight Pre-Sprint Decisions, `## Execution Notes` and the
  Completion Log — never a reworded deliverable or criterion. A brief that turns out wrong
  is a stop-and-ask (below) or a Deviation recorded at close
  (`docs/sprints/sprint-file-guide.md` §Brief vs record).
- **Verify the brief first.** Before deliverable 1, confirm the plan's premises against the
  actual code: the referenced files/symbols exist as described, cited APIs match the installed
  versions, and Pre-Sprint Decisions are reflected in what you're about to build. Trivial
  drift (a symbol moved lines) → locate it, record it as a `- YYYY-MM-DD [exec]: …` line in
  `## Execution Notes`, proceed. An approach-invalidating gap
  (stale premise, missing referenced file, an acceptance criterion you cannot evaluate) →
  stop and ask via AskUserQuestion with concrete alternatives — do not code around a broken
  premise.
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
- Read deliverables sequentially (1, 2, 3 …). The sprint file is the source of truth;
  under parallel dispatch each implementer reads only its own deliverable.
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
     commands must pass. Fix failures before committing — do NOT commit broken code and defer.
     **Scoped gate:** if the project set a scoped command in `scripts/sprint/gate.json`, that
     runs only what your changed files need while you build (`gate: scoped …` — *not* a full
     pass, and reported as such); with none set it IS the full gate. A `critical` or
     `risk: high` sprint, a deleted file, or a change touching a listed always-full path (lockfiles,
     CI, migrations, shared config) always gets the full gate. The full gate must pass before the
     sprint closes: run the bare `scripts/sprint/gate.sh` once before Phase 3 Step 4 (lite has no
     landing script to run it for you — this one is enforced by you, not by a script).
  5. Check off acceptance criteria only when you can point to the file/test/output that
     proves each — and write that proof into the sprint file as the criterion's
     `- Evidence: [read|ran|reproduced|unproven] …` line (sprint-file-guide grammar — the level
     says how far the claim was proven; `[unproven]` is a permitted, honest label; a brief with a
     `- Browser-visible:` line in `## Verification` needs `[reproduced]` browser evidence — see
     sprint-file-guide §Browser evidence) in the same
     edit as the `[x]`. Automated
     criteria only — Manual criteria stay unchecked: report what to verify and leave the
     box for the user at close (Phase 3 Step 1).
  6. Commit atomically per deliverable (not per file): `S-NNN: [deliverable description]`.
- **Blockers/ambiguity:** do NOT guess or skip — ask via AskUserQuestion with concrete
  alternatives. If a deliverable turns out unnecessary, ask whether to skip and update the
  sprint file. Hit an unexpected bug or failing test? Use `/debug` — root-cause before fixing.
  An in-flight decision that changes the proposal follows the same
  write-back rule as Phase 1 Step 5, in the deliverable's commit.
  If the stop was caused by a brief gap (stale premise, missing file, unevaluable criterion),
  log one line in `docs/sprints/PLANNING_LEARNINGS.md` after resolving it (create if absent;
  newest first — readers read the newest 20, older entries are never deleted: they are the
  archive). A gap that invalidates the premises of **other un-started backlog
  sprints** — not just this brief — escalates past in-place repair: finish or descope the
  current sprint, then route to `/plan recut` rather than hand-editing the backlog. A gap
  that leaves the other sprints intact but needs **a sprint the breakdown never cut**
  routes to `/plan amend NNN` when the sprint serves a proposal. A change of direction
  routes to `/proposal NNN`.
- **Deferred work:** anything descoped or discovered-but-not-done goes to `docs/TODOS.md`
  with a backlink to this sprint — not into a comment, not into thin air.

**Red flags — don't rationalize past these:**
- "I'll write the test after." Then it's shaped to the code you wrote and you never watched it
  fail — write RED first.
- "I'll commit this broken and fix it next." The gate must pass before every commit.
- "A try/catch makes the error go away." That hides the bug — `/debug` it.
- "The plan says the v2 API, so I'll write v2 even though the repo has v3." The brief's
  premises are claims to verify, not facts to transcribe.

---

## Phase 3: Post-Sprint

**Trigger**: all deliverables complete, all acceptance criteria checked.

### Step 1: Acceptance Criteria Evidence Check

For each criterion — the deliverables' and Verification's End-to-end ones alike — cite one of: a test name that asserts it, a file path + line range that
implements it, or command output that demonstrates it — **written into the sprint file** as
the criterion's indented `- Evidence:` line (sprint-file-guide grammar). A checked box without
an Evidence line does not count; evidence that lives only in this conversation is lost.
**Verify the observable difference** the criterion describes — the value in the response,
the row actually written, the model that answered — not merely that the operation returned
without error. An **Automated** criterion's evidence is the output of the exact command it
names. A **Manual** criterion is never self-checked: present each to the user via
AskUserQuestion — confirmed / needs work / descope — and on confirmation check its box and
append `— confirmed YYYY-MM-DD`. For any unevidenced automated criterion, ask via
AskUserQuestion:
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
measure, transcript, runbook; reports are verdict-first) and are cited by path from the
Evidence line. A later sprint that proves an older sprint's deferred criterion may
back-annotate that older file the same way (`— verified by S-MMM on YYYY-MM-DD`, Evidence
path).

Then fill the **Completion Log** (SPRINT_TEMPLATE): `### Outcome` (2–4 sentences — the
narrative) and its one-sentence version in the frontmatter `summary:` (≤200 chars, quoted —
the sprint's Done-ledger row), `### Review`, `### Deviations from brief`, `### Deferred`, `### Learnings`
(`— none` is valid for each), and annotate every `### Close checklist` row as its step
completes below. If the file predates the structured log (no `### ` subsections), append
them from SPRINT_TEMPLATE first. The sprint file is the record; the lint in Step 4 checks it.

### Step 2: Doc Sync

`git diff` from the sprint's first commit to HEAD. For each tracked doc, check whether the
diff touches anything it references; update stale sections. Add
`<!-- last-verified: YYYY-MM-DD by S-NNN -->` to updated sections. If the sprint created a
**new** doc, register it: add a `DOC_HEALTH.md` row and a tag→doc row in this file (Phase 1
Step 4). Update `DOC_HEALTH.md` ("Last Verified" / "By Sprint" rows + a History entry).
Always check three files whatever the tags say:
- `docs/ARCHITECTURE.md`: a new component, store, flow or dependency rule, or a changed one.
  If it is unfilled and the sprint built or changed a component, fill the rows the sprint
  touched.
- `docs/glossary.md`: a concept the sprint named for the first time gets an entry; a renamed
  one is renamed there.
- The instruction file's `## Hard rules` (in `CLAUDE.md` or `AGENTS.md`): if the sprint added
  a lint, hook or test that enforces a rule, update that row's "Enforced by".
Commit: `docs: sync documentation after S-NNN`.

### Step 3: ADR Check (mandatory)

Run `/adr check` over this sprint's commit range. If the sprint introduced a significant
architectural decision not in an existing ADR, draft one (`/adr create`). Record the outcome
on the Close checklist's `ADR check` row either way (`— ADR-NNN` or `— none: reason`).

### Step 3.5: Risk-Tiered Review

Check the sprint's diff against the risk-tier table in `docs/sprints/review-calibration.md`
(auth/permissions, schema/migrations, public contracts or a changed contract that already has consumers, test deletion/loosening, secrets,
payment/irreversible mutation, trust-boundary parsing). **High-risk** → run a fresh-context
**cross-provider** `reviewer` pass over the diff before closing (`scripts/sprint/cross-review.mjs`
— Gemini 4 when running in Claude Code; Claude when running in Antigravity; pass
`--risk high`, so a quota limit stops the review for you to decide instead of falling back
to a host-provider reviewer); fix Critical/Important findings and re-run the gate. **Not high-risk** → skip — do not add a review
pass to every sprint; depth scales with blast radius. A sprint with `kind: spike` gets one review
whatever its `risk:`: the single `spike` lens (`--lens spike`; the four questions in
`review-calibration.md`, "Spike review"), never the deep pass. Record the outcome under `### Review`:
findings by severity with disposition (`— fixed <sha>` / `— declined: <why>`), or the literal
`— not run: low risk (Step 3.5)`. A finding the reviewer tags `pre_existing` (lines this diff did
not add or change) does not block and is not fixed here: record it `— pre-existing: TODOS #N` and
add the `docs/TODOS.md` row (`review-calibration.md`, "Bounded re-review").

### Step 3.6: Proposal Stage Check

If the sprint cites a proposal (frontmatter `proposal:`, or a Context
`Source: docs/proposals/NNN-…` line), check whether this was the LAST open sprint for that
proposal + stage: Grep `backlog/` and `in-progress/` for the same citation (same
`stage k/` when staged). Others remain → note "stage still in progress" and continue to
Step 4.

**Where proposal state is written.** A proposal that opens with a `---` header (v1.18+):
stage state is the stage's row in its `## Status` table (State column), and proposal
status is the header's `status:` key, with `closed:` set to the date. An older proposal:
stage state is the stage's `- Status:` line, and proposal status is the `**Status**:`
line, written `delivered YYYY-MM-DD`.

**Write-back check (every sprint that cites a proposal, last or not).**
1. Run `node scripts/sprint/decisions.mjs --proposal NNN`.
2. Every `PENDING` line from this sprint is written back now. Edit the section to current
   truth, add the `D-n` with `— source: S-NNN`, and replace `pending` with the id.
3. Re-read `### Deviations from brief` and the Pre-Sprint Decisions that carry no
   `— proposal:` tag. Does any of them change what the proposal says (Direction, a Goal,
   a Non-Goal, a Constraint, a stage outcome, a detail file)? If so, write it back the
   same way.
4. Name any un-started sprint of this proposal whose Binding constraints still quote the
   text that changed. It needs `/sprint plan` again before it starts.

All of these edits ride Step 4's close commit. A sprint that closes having changed the
proposal without saying so leaves the next sprint planned against a proposal that is no
longer true.

If this was the last:
- **Staged proposal, non-final stage** → set that stage's state to
  `delivered YYYY-MM-DD` in the proposal file (stage the edit; it rides Step 4's close
  commit). Then tell the user: "Stage k of proposal NNN is complete — the proposal defines
  a gate here: [gate question]." Offer `/proposal NNN` to decide it. Do NOT decide the
  gate inline at sprint close, and do not plan the next stage without it.
- **Staged proposal, final stage** (no gate by design) → set the stage's state to
  `delivered YYYY-MM-DD` AND, after the success signal check below, set the proposal's
  status to delivered (both ride the close commit) and say so — there is no gate to decide.
- **Un-staged proposal** → after the success signal check below, set its status to delivered
  (rides the close commit) and say so.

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

Fill `### Learnings` — one line per lesson in the sprint-file-guide grammar
(`- YYYY-MM-DD S-NNN <plan|test|review|design|exec>: <what happened> → rule: <one line>`),
or `— none`. A `plan`-class line — a gap that would have changed another sprint's brief —
is also prepended to `docs/sprints/PLANNING_LEARNINGS.md` (create if absent; never delete
older entries). Other classes stay in the sprint
file and are read back by `node scripts/sprint/learnings.mjs` (newest first, any class):
the `reviewer` agent and `/review` start from the `review`/`test` lines, and a rule it
flags `RECURRING` (three or more sprints) is promoted into `/review`'s Project-Specific
Checks — or better, enforced: run `/correct` and pick the highest level that works
(architecture, then types, then a lint or gate check, then a test; docs last), prove the new
check fails on the past mistake, and propose adding it to the project's gate (the gate is the
user's call; no sprint executor edits it). A rule only written down is the weakest fix. Write the `rule:` half as a reusable instruction — it is what the
next reviewer acts on.

### Step 4: Close

0. Paste the deliverable commits under `### Commits` (replace `_(stamped at land)_`):
   `git log --reverse --oneline <start-sha>..HEAD --grep '^S-NNN:'` (start-sha = the
   `sprint: start S-NNN` commit). Then lint the record:
   `node scripts/sprint/close-check.mjs docs/sprints/in-progress/S-NNN-*.md` — exit 5 lists
   what is missing (unevidenced criteria, unannotated checklist rows, placeholders, an empty
   `summary:` — the one-sentence frontmatter line that becomes the sprint's Done row, a row
   annotated `pending` / `awaiting` / `tbd` — every row carries its real outcome from
   Steps 2–3); fix the file and re-run until exit 0. There is no override in lite: if something genuinely cannot
   be recorded, say so under `### Deviations from brief` and in the close summary.
1. Record the phase timings: `node scripts/sprint/timings.mjs fold S-NNN` writes one `timings:`
   line (phase seconds, fix rounds, gate time) into the sprint file from the stamps `start` and
   `gate.sh` left — it never fails the close, and a sprint with no stamps is left alone. Then
   move the file to its permanent home and flip it:
   `H=$(node scripts/sprint/paths.mjs done-home S-NNN); mkdir -p "$H"; git mv docs/sprints/in-progress/S-NNN-*.md "$H/"`;
   set `status: done` and `end_date`.
2. `node scripts/sprint/ledger.mjs` regenerates INDEX.md's Done block and the bucket's
   `LEDGER.md` from the `summary:` lines — never write Done rows by hand. By hand: remove
   the sprint's In Progress row, and overwrite the ONE `_Last updated_` header line (never
   stack a new one above it; `ledger.mjs` fails on a stacked header). `git add` the new
   `LEDGER.md` if the sprint opened a new hundred.
3. Commit: `sprint: complete S-NNN — [name]`.
4. **Deploy gate:** pushing `main` triggers any connected platform's auto-deploy
   (Railway/Vercel/etc.), so never push the completion silently — ask first
   (AskUserQuestion):
   - **Push now (deploy)** — `git push`, then verify CI (item 5). *(recommended)*
   - **Hold** — keep commits local and push later with `git push`; say explicitly that
     main is ahead of origin so the held push isn't forgotten.
5. **If the project has CI**, after pushing verify the completion commit's runs are green
   before declaring the sprint closed (e.g. `gh run list --limit 5`) — a red run reopens the
   close: fix, re-push, re-verify. **Fail closed:** a run you expected for this push that has
   not appeared yet, is still in progress, or could not be read (`gh` error) is *not* green —
   keep waiting or say it is unverified; "no red run listed" is not evidence. Cite the run IDs
   for the pushed SHA. (No CI? skip this step.) A held push carries this check
   with it — it runs whenever the push happens.

Last, show the user the **close brief** (`sprint-file-guide.md` §Start and close briefs). It
is also the last thing a session that stops without landing shows.

---

## Rejecting a sprint

`/sprint reject S-NNN [reason]` moves a **backlog** sprint to `rejected/` with
`status: rejected`, a dated one-line reason in the file, and its INDEX.md row moved to
Rejected — the record of what was deliberately NOT built, and why, stays readable. Only
backlog sprints can be rejected; in-progress work is completed or descoped instead.
Reversal is the same move backwards: `git mv rejected/ → backlog/`, `status: backlog`,
INDEX row restored (keep the rejection note in the file as history).
