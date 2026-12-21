---
name: plan
description: >
  Breaks a reviewed plan into sprint files with dependencies and story points. Invoke when
  asked to "break this down into sprints", "create sprints from the plan", "convert to
  sprints", or "seed the backlog" — as "/plan recut", when execution has invalidated
  un-started backlog sprints ("recut the plan", "replan the backlog") — and, as "/plan amend",
  when a proposal being executed needs a sprint its breakdown missed ("add a sprint for
  proposal NNN", "a follow-up sprint", "fill this gap").
argument-hint: "[feature description | proposal number | plan document path | recut <NNN | S-A S-B …> | amend <NNN> \"<gap>\"]"
allowed-tools: "Read Edit Write Glob Grep Bash AskUserQuestion Skill Agent Task Workflow WebSearch WebFetch"
---

# Plan Breakdown Skill

Takes a reviewed plan and breaks it into sprint files in `docs/sprints/backlog/`.

## Boundaries

In scope: breaking a reviewed plan into backlog sprint files, re-cutting un-started
backlog sprints when execution invalidates their premises (Recut flow, below), and adding
a sprint an active proposal's breakdown missed (Amend flow, below — the ONE door for a
mid-course sprint that serves a proposal). Out of
scope: reviews of the SOURCE plan (those run separately first if used — this skill
*consumes* their reports, Phase 1; the breakdown this skill produces is reviewed by its own
panel in Phase 4), per-sprint certification (`/sprint plan` — this skill leaves
`plan_date: null`), starting execution (`/sprint start`). Null result: if the plan
genuinely fits one sprint, create one sprint and say so — do not manufacture a multi-sprint
split.

## Question protocol (all phases)

Every decision the user must make routes through AskUserQuestion — one decision per call,
2–4 concrete options, a recommended one first. Questions carrying a real trade-off are
decision briefs: name the stakes in one line (what breaks or is lost if we pick wrong) and
give each option a one-line consequence. Simple confirms need no stakes line. With 5+ real
options, never drop or merge one to fit the 4-option cap: independent items (scope cuts,
boundary adjustments) split into sequential per-item calls, then one final call confirming
the assembled set; mutually exclusive choices narrow to the top 3 plus an explicit "none
of these — show the rest", then decide. A wall-of-text question the user must parse for
options is a protocol violation, not a style choice.

## Autonomy (`docs/DECISION_POLICY.md`)

`/plan` runs in the policy's **gated** mode by default: it decides what the rules settle,
decides reversible details in the open, and asks the user once.

- **Mechanical — decide and record, never ask:** reuse-vs-rebuild where the decision
  ladder names existing code; deferring work the plan's goal does not need (to
  `docs/TODOS.md`); story points; `risk` and `tier`; `depends_on` edges the code dictates;
  merging a sprint under 5 points into a neighbour (Phase 2 step 5 — the floor settles it).
- **Taste — decide, record with the rejected option, list at the gate:** where a sprint
  boundary falls between two workable seams; a sprint under 5 points kept on its own
  because another sprint is blocked on it; the order of independent sprints; the wording
  of an Open Question's recommended option.
- **Reserved — always asked:** dropping or adding scope the source plan asked for; the
  complexity-smell reduce-or-proceed call (Phase 2); a phased split of a breakdown past
  ~10 sprints; an unresolved review decision; a due stage gate; breaking down an
  unreviewed proposal; a conflict with an accepted ADR; a panel blocker that survives.

Every mechanical and taste decision goes into the Plan record's scope-decisions table
(Phase 4) with its class — that table is the record the policy requires. The **approval
gate** is one brief at the end of Phase 4, before the commit: "decided for you" (the taste
rows, numbered — accept all, or overturn by number) and "yours to decide" (each reserved
question via AskUserQuestion). When the user asks to be consulted on everything
("interactive", "ask me about the boundaries"), ask the taste decisions as they arise
instead — Phase 2 step 4 then confirms the boundaries as it always did.

## Pipeline

### Phase 1: Context Gathering

1. Read `docs/sprints/INDEX.md` for current state and existing dependency chains;
   `node scripts/sprint/paths.mjs next-id` gives the first free sprint number.
2. Read the plan source:
   - A path → that document.
   - A number → treat as a proposal: read `docs/proposals/NNN-*.md`. That file is the
     whole brief. If a folder `docs/proposals/NNN-title/` exists, read from it only the
     detail files the current stage links to, and — for a recut — the LATEST entry of
     `record.md`'s `## Plan record`; never load the whole record, it is history.
     **Where state is read and written** depends on the proposal's shape. A proposal that
     opens with a `---` header (v1.18+): proposal status is the header's `status:` key,
     stage state is the stage's row in its `## Status` table (State column), and its rigor
     tier is the header's `rigor:` key. An older proposal: the `**Status**:` line, each
     stage's `- Status:` line, and the `**Rigor**:` line.
     **Staged proposals** (a `## Stages` section exists): plan ONLY the current stage —
     the first stage whose state is `pending`, or the stage the last recorded gate chose.
     Note the stage block's `Estimate:` line (`N–M sprints`) — Phase 2 holds the cut to its
     upper bound. Never pre-plan a stage whose entry gate is undecided: the gate exists so
     that plan is made with post-stage evidence. If the previous stage is `delivered` but carries no
     `gate:` state, the gate is due — stop and ask via AskUserQuestion: **"Decide the
     gate first — run `/proposal NNN`"** (recommended) / **"Plan the next stage
     anyway"**. On override, record `gate: skipped by user YYYY-MM-DD` as that stage's
     state before planning — a skipped gate is a recorded decision, not an invisible one.
     **Never plan a sketch.** In a v1.18+ proposal a stage with a row in the Status table
     but no `### Stage k` block is a sketch: its outcome is known, its design is not.
     Stop and run `/proposal NNN` — its gate flow writes the block from the evidence that
     landed. The "plan the next stage anyway" override skips the gate DECISION, never the
     elaboration: the block is written first, then planned.
     **Reviewed proposals only.** A proposal that carries a rigor tier must also carry a
     `## Review record` (written by `/proposal` Step 6 — in `NNN-title/record.md` when
     that folder exists, otherwise in the proposal) before it is broken down — without
     one, stop and ask via AskUserQuestion: **"Run the review first — `/proposal NNN`"**
     (recommended) / **"Break it down unreviewed"**. On override, write
     `REVIEW: OPEN — skipped by user YYYY-MM-DD` as that section. A record ending
     `REVIEW: OPEN — …` is not a block: read the carried findings under Open questions —
     they are inputs to the cut. Proposals with no rigor tier (filed plans, pre-1.11
     proposals) pass through unchanged. Note the proposal's rigor tier: it scales Phase 4's
     review and seeds the sprints' `risk:`.
   - Free text → treat as a feature description; supplement from existing planning docs.
   - No argument → if `docs/execution-plan.md` exists, default to it; otherwise ask the user
     what to break down.
3. **Review inputs.** Scan the source document for appended review sections (a terminal
   `## GSTACK REVIEW REPORT` or similar `## … REVIEW` heading written by a plan-review
   skill) — the file, not the conversation, is where review skills persist their output —
   and fold their findings in. If a report ends with an `UNRESOLVED DECISIONS:` list,
   those decisions **block the breakdown**: resolve each via AskUserQuestion before
   cutting sprints, and record the answers in the Plan record (Phase 4) and the affected
   sprint files. A review that lives only in the conversation still counts; if the user
   implies a review exists but none is visible in either place, ask them to
   paste/summarize it.
4. Read the design-system doc (if one exists) when the work is UI/visual.
5. Read the ADR list in `docs/decisions/` (titles and status; then in full any ADR whose
   subject the plan touches). An accepted ADR binds the breakdown: a sprint that would
   contradict one is not cut — the conflict goes back to the user as a decision
   (supersede the ADR via `/adr`, or change the plan), and every ADR that constrains a
   sprint is cited verbatim under that sprint's Binding constraints.
6. Read the newest 20 entries of `docs/sprints/PLANNING_LEARNINGS.md` when present — it
   lists how past briefs failed; don't seed those gaps into new sprints (`/sprint plan` and the wave planners
   already read it; batch breakdown must not reintroduce what they'd have to fix).

### Phase 2: Sprint Breakdown

1. **Scope-gate the plan (quick pass, not a re-review).**
   - Run the decision ladder (`docs/ENGINEERING_PRINCIPLES.md`) over each major piece:
     what does the codebase / stdlib / platform / an installed dep already do? A
     deliverable that rebuilds existing capability is cut or rewritten to reuse it.
     **Name** the existing code/flow that partially solves each major piece —
     reuse-or-rebuild is an explicit call, never an omission.
   - **Search check**: for each new architectural pattern or infra component the plan
     introduces — does the framework/platform have a built-in? Is the approach current
     best practice, and are there known footguns? (Use WebSearch when available;
     otherwise note "in-distribution knowledge only".) A custom build where a built-in
     exists is a scope reduction, not a sprint.
   - Flag deferrable work: anything not needed for the plan's goal goes to
     `docs/TODOS.md` with a backlink — not into a sprint. Also check `docs/TODOS.md`
     for deferred items this plan should absorb; when `scripts/orca/linear-sync.mjs`
     exists, run `node scripts/orca/linear-sync.mjs pull-todos` first — it appends TODOs
     captured in Linear to `docs/TODOS.md` — and commit that file with this step's changes.
   - **Complexity smell**: any single sprint shaping up to touch >8 files, or the plan
     introducing >2 new services/stores/frameworks overall, triggers one mandatory
     reduce-or-proceed AskUserQuestion before cutting continues.
   - **Completeness**: is this the full version or a shortcut? A new artifact (package,
     service, pipeline) includes its build/publish/deploy story as a deliverable — or
     an explicit Out of Scope entry naming who owns it.
   - Once the user accepts or rejects a scope reduction, commit fully — don't re-argue
     it or silently re-shrink scope in later phases.
2. **Identify natural sprint boundaries.** Every sprint pays a large fixed cost — planning,
   audit, review, landing — so the cheapest breakdown that stays reviewable is the fewest,
   largest sprints. A sprint is **one cohesive piece a reviewer can accept or reject as a
   whole, sized 5–8 points.** Respect any build order the source plan locks in. When the
   stage block has an `Estimate:`, count the sprints you are about to write against its
   upper bound before writing any of them; over it, merge. (A stage block with no
   `Estimate:` predates the rule: cut as usual and note "no Estimate on the stage" in the
   Plan record.)

   **The first sprint is a working version.** The first sprint of a stage (or of a plan
   with no stages) delivers the thinnest version that runs end to end through the real
   entry point — the command, route or job a user would actually use — with stubs or the
   simplest rule where depth is missing. Later sprints deepen it. Schema-before-features
   still holds inside that: the schema the first sprint needs is part of it. Do not open
   with foundation or infrastructure sprints and leave integration for the end: the stage's
   riskiest assumption then goes untested until the last sprint. A stage with no
   end-to-end path (a pure refactor, a library with no caller yet) says so in one line of
   the Plan record (`First sprint:`, Phase 4) and why.

   **Tests and evidence travel with the feature.** Tests are part of the sprint that
   builds the behaviour: they are its acceptance criteria and its Verification, not a
   sprint of their own. Cut no standalone test sprint, no eval-tooling sprint (gold sets, a
   score command), and no "gate evidence" sprint unless the tool is named in the stage's
   `Delivers:` line.

   **Measure before you cut a spike.** When a number would settle a cut or a gate — a
   latency, a hit rate, a count of call sites — take it now, read-only: run the command, count
   the files, and record the answer in the Plan record. That is minutes of work and needs no
   sprint. Cut a spike (`kind: spike`, Phase 3) only when the measurement needs code that does
   not exist yet. A spike answers one named question and decides something, and counts toward
   the stage's Estimate.

   **Measure before cutting (conditional).** When the repo is unfamiliar, the plan spans
   several modules, or the breakdown is heading past ~5 sprints, do not cut on estimated
   file regions: dispatch one read-only `Explore` subagent per candidate slice — all in a
   single message so they run in parallel — each returning (a) the file region the slice
   would touch (dirs/files), (b) shared modules it depends on, and (c) the contracts it
   crosses. Cut on the measured regions. A file reported by two slices belongs to one
   sprint, or the two sprints run in order — find that out NOW, far cheaper than
   discovering it mid-wave as a claims conflict (full tier) or a merge conflict (lite).
   Skip this when the seams are already obvious (small repo, familiar code): the fan-out
   costs tokens and its value is proportional to uncertainty about the code.

3. **Take parallelism when it is free; never split for it.** Where the natural seams
   already give vertical slices that own disjoint file regions, keep their `touches:`
   disjoint — that is what makes concurrent execution safe (full tier) — and keep
   `depends_on` edges few. That is a property of a good cut, not a reason to make one. Do
   not split a cohesive piece so two agents can run at once, and do not extract a shared
   file into a foundation sprint to improve the schedule: sprints that edit the same files
   run in order, which costs elapsed time, while another sprint costs its whole fixed price.
   Where a dependency is unavoidable, plan the blocker's **Produces** contract (Phase 3) so
   the dependent can be built *against the agreed signature* while the blocker is in flight.
   - **Boundary test**: a reviewer could accept one sprint while rejecting its
     neighbor. If rejecting sprint B necessarily reopens sprint A, the seam is wrong —
     merge them or move the seam.
4. **Settle the boundaries.** Gated mode (the default): the split is a set of taste
   decisions — make them by the policy's principles (cohesive pieces first, then fewest
   sprints, then fewest `depends_on` edges, the boundary test above), note each non-obvious
   seam with the alternative you rejected, and carry the numbered split to the approval gate
   at the end of Phase 4; do not stop here. Stop and ask now only for what is reserved (see
   Autonomy). Interactive mode: **confirm via AskUserQuestion** — present the proposed
   split as a numbered list
   with goals + the dependency chain, calling out which sprints can run in parallel;
   then decide per the Question protocol: "accept as proposed" (recommended) plus the
   concrete adjustments as options — 5+ contested boundaries go through the per-item split
   rule, never one question the user must decompose. A breakdown of more than ~10 sprints is a scope
   smell — offer a phased split (a ship-first tranche now; later tranches seeded as
   backlog with `depends_on`) — or, when the tranches deserve a real decision point
   between them, suggest restructuring the proposal itself into Stages with a gate
   (`/proposal`).
5. **Assign story points and apply the size floor** (Fibonacci 1/2/3/5/8/13; aim for 5 or 8).
   - **Floor:** a sprint under 5 points is merged into the neighbour it shares files or a
     contract with, unless another sprint is blocked on it and merging would hold that one
     up. Whatever stays under 5 is recorded with its reason on the Plan record's `Sizing:`
     line (Phase 4); `plan-check.mjs --record` fails an under-5 sprint without one. A spike
     is exempt, and so is the stage's hardening sprint (Amend flow), which starts small
     and grows.
   - **13 → split.** A 13-pointer is a mega-sprint: no one can review it as a piece. Split
     it at the seam where a reviewer could accept one half and reject the other, into pieces
     that are each still 5 or more.
6. **Determine dependencies** between new sprints and against existing backlog items.

**Red flags — don't rationalize past these:**
- "I'll just put it all in one sprint." A 13-pointer can't be reviewed as one piece and
  hides dependencies. Split it along the seam a reviewer could accept or reject
  separately.
- "This part is small, so it gets its own sprint." A 1–3 point sprint pays the same
  planning, audit, review and landing cost as an 8. Merge it into its neighbour.
- "I'll split it so two agents can work at once." Parallelism is taken when the seams
  give it for free, never made by splitting.
- "Both touch the same core file — extract it into a foundation sprint." They are either
  one piece (merge them) or they run in order. A foundation sprint is only for a contract
  that several later sprints need first and that is itself 5 or more points.
- "Add a sprint for the tests, the gold set, the score command, the gate evidence." Tests
  belong to the sprint that builds the behaviour; the rest only if the stage's `Delivers:`
  names the tool.
- "Let me build the foundation first and wire it up at the end." The first sprint runs end
  to end, thinly. Depth comes after.
- "The dependent can just wait." A dependency with no Interface Contract serializes the
  plan. Write the contract so the dependent proceeds against the signature.

### Phase 3: Sprint File Generation

For each sprint, starting at the id `paths.mjs next-id` printed and counting up, create a
file from `docs/sprints/SPRINT_TEMPLATE.md` in `docs/sprints/backlog/` — delete its
`<!-- guide: … -->` comments (the rules live in `docs/sprints/sprint-file-guide.md`) — and populate:
- **Frontmatter**: sprint ID, `status: backlog`, goal, a concise `short:` label,
  `depends_on`, `blocks`, `tags`, `story_points`, `risk`, `tier`. **`risk: high`** when
  the sprint's Files touch a surface in the risk-tier table of
  `docs/sprints/review-calibration.md` (auth/permissions, schema/migrations, public API
  contracts, secrets, payment or irreversible mutation, trust-boundary parsing). That
  file is the definition of when a `Produces` counts: only a changed contract that
  already exists with consumers, or a new one that crosses a trust boundary, is public
  or defines stored data. A new internal interface only later sprints consume does not
  raise risk. Decided per sprint from its own files, so a `critical` proposal usually
  yields a few high-risk sprints and several low ones, not all-high. **`tier:`** is how
  hard the work is (`docs/sprints/tier-rubric.md`), and here it is only **provisional**:
  `complex` when the source plan describes the sprint as introducing a new boundary,
  abstraction or cross-module change; otherwise `standard`. `risk` does not set the tier
  — a high-risk sprint buys a deeper review, not a stronger executor. Never `routine`
  or `critical` from this skill — both need a read of the code this skill does not do; the
  planner assigns the real tier at certification. Size is not difficulty: story points do
  not set the tier. Leave `tier_reason: null`. Both keys are mechanical — state them,
  don't ask. When the source is a proposal, also set
  `proposal: NNN` and `stage: k` (`stage: 1` for un-staged proposals; both stay `null`
  otherwise) — informational backlinks to the sprint-close protocol, the gate flow and
  `plan-check.mjs`'s count of a stage's sprints. For a spike, add `kind: spike`; for every
  other sprint leave the key out (`docs/sprints/sprint-file-guide.md` §Spikes).
  A spike's `goal:` is the question and what it decides, its deliverable is the
  measurement, and its criteria require the answer and the decision in the Completion Log.
- **Context** (top of body): **Why** — the problem, what prompted it, and what the user
  can do afterwards (2–3 sentences, so the executor can make the judgment calls the brief
  did not anticipate); the source plan's path + this sprint's originating task
  IDs; **Prerequisites** (external services/keys/infra, or `— none`); and every global constraint from the source plan that binds this sprint (stack
  pins, perf budgets, compatibility promises) — copied **verbatim**, not paraphrased.
  For a staged proposal, the Source line is exactly
  `Source: docs/proposals/NNN-{kebab}.md (stage k/N — gate on completion: [one-line gate
  question])` — the sprint-close protocol greps this citation to detect stage completion.
  The sprint file is the executor's entire brief; a constraint that lives only in the
  source plan is invisible to it.
- **Deliverables** (execution order): Files (new|modified), Reference implementation,
  Interface contract (file:line where code exists), Setup, Changes, Acceptance criteria —
  each criterion classified **Automated** (the exact command that demonstrates the
  observable difference) or **Manual** (human-confirmed only; the executor reports but
  never checks it — see `docs/sprints/sprint-file-guide.md`). A criterion that can't name its command is
  Manual by definition.
  Mark each deliverable's dependency explicitly — "depends on #N" or "independent of
  all prior deliverables" (mandatory per `docs/sprints/sprint-file-guide.md`; independence enables
  parallel dispatch within the sprint).
  Apply YAGNI — only the deliverables the plan actually needs (`docs/ENGINEERING_PRINCIPLES.md`).
- **Interface Contract** (Produces / Consumes): the cross-sprint signatures. For every
  `depends_on` edge, fill the dependent's **Consumes** and the blocker's **Produces** with the
  same agreed signature — this is what lets the two sprints run in parallel.
- **Production notes** (`risk: high` sprints only — delete the section otherwise):
  Rollback, Observability, Security, each a concrete answer carried down from the
  proposal's Production readiness section where one exists, narrowed to what THIS sprint
  changes. The executor treats them as binding. Add `- Safe because: [read|ran|reproduced|
  unproven] <the single fact the change is safe because of> — <how established>` (read
  `.claude/skills/blast-radius/SKILL.md`; `[unproven]` beats an inflated level).
- **Verification**: the test file to follow, plus one or two **End-to-end** criteria
  (Automated or Manual, same grammar as deliverable criteria) that prove the sprint's
  `goal:` with the deliverables together — close-check lints them like any criterion.
  For a proposal source, the sprint that completes the proposal (the last sprint of an
  un-staged proposal or of its final stage) also carries an End-to-end criterion that checks
  the proposal's **success signal**: the observable signal its Problem section ends with.
  Without it, "delivered" only means the planned sprints landed.
- **Technical Details** (optional — Schema / Data-Model Changes, Design notes; delete when
  empty; files are named once, in each deliverable's `Files:`), **Risks**, **Open
  Questions** — written **decision-ready**: each question carries 2–4
  concrete options with their implications, so a later planning pass or pre-sprint round
  can resolve it in one AskUserQuestion call.
- **Design checks (UI-scoped sprints only)**: apply `docs/sprints/design-checks.md` —
  its UI-scope test decides; no UI scope means skip entirely. For UI sprints, the
  interaction-states table goes into Technical Details → Design notes, and unresolved design decisions
  become decision-ready Open Questions (they ride the batched question rounds — never a
  per-issue quiz).
- **Leave `plan_date: null`.** Batch breakdown is not per-sprint certification: it plans
  from the source document, not from a fresh read of every referenced `file:line`, so the
  sprints it creates stay "unplanned" until a per-sprint `/sprint plan` pass (or the wave
  planning pass) verifies them against the actual code. Exception: if you genuinely
  performed the full `/sprint plan` readiness checklist for a given sprint — verified
  every citation, resolved its Open Questions into Pre-Sprint Decisions — you may set its
  `plan_date`.
- **Full tier only** (if `scripts/sprint/claims.mjs` exists): populate `touches:` from the
  Files lists you just wrote, plus tokens from `scripts/sprint/claims-tokens.json` and likely
  doc-sync targets — `/sprint start` verifies rather than re-derives it.

**Full tier only — verify the parallel schedule** (only if `scripts/sprint/claims.mjs` exists):
after writing every sprint's `touches:`, run `node scripts/sprint/claims.mjs waves` and read the
wave assignment. If two sprints you intended to run in parallel land in different waves because
their claims overlap, re-cut the seam (or extract the shared file into a foundation sprint) and
re-run. The waves output is the ground truth for what can actually run concurrently.

If a breakdown surfaces a standalone architectural decision, offer to record it via
`/adr create`.

### Phase 4: Index Update + Parallelization Summary

Update `docs/sprints/INDEX.md` (full tier: run `node scripts/sprint/regen.mjs`, which also
regenerates the ROADMAP graph, critical path, and **Parallel Waves** block; lite: edit the
Backlog table by hand).

**Exit gate (blocking, before the commit)** — re-read what you generated:
- **Coverage map**: table mapping every source-plan requirement/task → the sprint ID
  that delivers it. An orphan requirement (no sprint) or ghost sprint (no requirement)
  blocks the commit — fix the cut, or record the deferral in `docs/TODOS.md`. Include
  the map in the Parallelization Summary. For a proposal source, the success signal is
  mapped too, to the sprint whose End-to-end criterion checks it (see Verification above);
  when this breakdown is a non-final stage, to the later stage that will; when it can only
  be measured in use (a metric over weeks), to "after release" with how and when.
- **Placeholder scan**: search the generated sprint bodies for hedges — "appropriate",
  "as needed", "handle errors properly", "similar to S-NNN". Each is a gap: fill it or
  shape it into a decision-ready Open Question.
- **Contract consistency**: every Consumes entry cites its dependency's Produces with
  the identical signature. Mismatch = fix before commit.
- **Proposal lints** (proposal sources only): no sprint delivers a declared Non-Goal; no
  sprint builds a distinctive feature of a rejected alternative; no sprint pre-builds a
  later stage (its gate exists so that plan is made with post-stage evidence). A hit is
  a cut or an explicit AskUserQuestion decision — never silently absorbed.

Report the gate explicitly: for each check, state what you examined and what you found —
a zero-findings check says so in one line ("coverage: 9/9 requirements mapped, no
orphans"), never a bare pass. An issue with an obvious fix is still an issue: fix it in
the sprint file before the commit, don't wave it through.

**Mechanical lint (blocking).** The checks above are yours; this one is not:
`node scripts/sprint/plan-check.mjs S-{first} … S-{last}` must exit 0 — it verifies what
re-reading misses (every `depends_on` exists and the graph has no cycle, every Consumes
names something its dependency's Produces states, surviving template placeholders,
`risk: high` sprints carry Production notes, every `file:line` citation resolves). After
the Plan record is appended (below), re-run it with `--record <source doc>` to check the
coverage map, the sentinel line, and the sizing rules: a sprint under 5 points needs its
reason on the `Sizing:` line, a proposal entry with no `Success signal:` line or one that
maps the signal to nothing, and the sprints cut for a stage so far (this breakdown plus
every earlier recut and amend, rejected ones not counted) must stay within the stage's
`Estimate:` upper bound or carry an `Over estimate:` reason. A failure there is a cut to
fix — merge the sprints — before it is a line to write. Paste both SUMMARY lines in the
Parallelization Summary.

**Independent review (blocking when it runs).** You wrote this breakdown; you cannot be
its only reviewer. Run the plan panel when ANY holds: the breakdown has 3+ sprints, the
source proposal's Rigor is `standard` or `critical`, or any sprint is `risk: high`. A
1–2 sprint low-risk breakdown skips it — say so in one line ("plan panel: skipped —
2 low-risk sprints").

The panel is four fresh-context `design-reviewer` subagents — via
`scripts/sprint/cross-review.mjs --role design-reviewer --host claude`, which sends the
panel's first lens (`--panel-index 0`) cross-provider to **Gemini 4** and runs the rest on
the host in a fresh context, to spare the limited Gemini quota (on a quota limit it retries,
steps down, then falls back to the host; each result's `reviewed_by` says who actually ran
it), while `finding-verifier` stays on Claude — one per plan lens —
**coverage**, **slicing**, **contracts**, **executability** (`docs/proposals/review-lenses.md`)
— blind to each other and to this conversation. With the Workflow tool:
`Workflow({ name: "design-review", args: { kind: "plan", artifact: "<abs source path>",
repoRoot: "<abs repo root>", lenses: ["coverage", "slicing", "contracts", "executability"],
sprintFiles: ["<abs path of each new sprint file>"] } })`. Without it: dispatch the four
`design-reviewer`s in ONE message via the Agent tool (prompt: source path, sprint file
paths, repo root, the lens name and its 0-based panel index — nothing of your own
reasoning), then one `finding-verifier` per `blocker` / `major` finding, again in one
message. Note each lens's `reviewed_by` in the Plan record ("coverage: gemini-4-neon-high;
slicing: opus (budget)") so a host-run lens is never mistaken for a cross-provider one.

Same gate as `/proposal` Step 6: it passes iff no `blocker` survives verification and
every lens scores ≥ 7. Fix what survived in the sprint files (a re-cut seam, a missing
Produces line, an unnamed file), re-run `plan-check.mjs`, then re-run only the failing
lenses — at most two rounds. A fix that changes a boundary the user confirmed in Phase 2,
or drops or adds scope, goes back to the user via AskUserQuestion; mechanical fixes do
not. What still stands after round two is written into the owning sprint's Open Questions
as a decision-ready item and listed under `UNRESOLVED DECISIONS:` in the Plan record — a
surviving blocker is never waved through. Fail-soft, honestly: if subagents cannot run,
record "plan panel: could not run ([why])" — never as a pass.

**Approval gate (gated mode — before the commit).** Present the breakdown once: the
numbered sprint list with goals, the dependency chain and what runs in parallel; then
"decided for you" — the scope-decisions table's taste rows, numbered, accept all or
overturn by number; then "yours to decide" — each reserved question still open, via
AskUserQuestion. Apply what the user overturns (re-run `plan-check.mjs`, and the failing
panel lenses if a boundary moved), update the table, then commit. Nothing to decide →
say so in one line and commit.

When the source is a proposal, include its status write-back in the same commit. A
v1.18+ proposal (opens with a `---` header): set the header's `status:` to `active` on
first consumption, and set the consumed stage's State cell to
`planned (S-{first}..S-{last})` (staged proposals only). An older proposal: flip
`**Status**: draft` → `active (stage k/N)` on first consumption (`1/1` for un-staged
proposals), and set the consumed stage's status line to `planned (S-{first}..S-{last})`.

**Plan record (durable).** When the source is a document (proposal or plan doc), append a
dated entry to its `## Plan record` section in the same commit. For a proposal whose
folder `docs/proposals/NNN-title/` exists, that section lives in the folder's `record.md`;
otherwise it is the terminal section of the source document (create it at the end of the
file if absent). Records are append-only — never edit an earlier entry. `plan-check.mjs
--record` takes the proposal's own path either way and finds the folder itself.

- Heading: `### YYYY-MM-DD — stage k breakdown (S-{first}..S-{last})` (or `— recut …`,
  see Recut flow).
- The coverage map table from the exit gate (requirement/task → sprint ID).
- A scope-decisions table: `# | item | ACCEPTED / DEFERRED / CUT | class | decided by |
  one-line reasoning (principle; for taste rows also the rejected option)` — every Phase 2
  scope-gate outcome and every boundary decision, DEFERRED rows carrying their
  `docs/TODOS.md` backlink. `class` is `mechanical`, `taste` or `reserved`; `decided by`
  is `agent` or `user`. A taste row the user overturned at the gate is rewritten as
  `reserved | user`.
- `First sprint:` the sprint that runs end to end and the entry point it runs through
  (`S-040 — the `export` command, with a stub scorer`), or `no end-to-end path — <why>`
  for a pure refactor or a library with no caller yet.
- `Success signal:` (proposal sources) the signal from the proposal's Problem section, an
  arrow, and where it is checked: `Success signal: exports run with no manual step → S-046`
  (the sprint whose End-to-end criterion checks it), `→ after release — <how and when it is
  measured>`, or `→ later stage — <which stage proves it>`. Breakdown and recut entries carry
  it; an amend does not. `plan-check.mjs --record` reads it.
- `Sizing:` — `all sprints are 5–8 points`, or `under 5 points` followed by one sub-bullet
  per sprint: `S-044 (3) — S-045 is blocked on it and merging would hold S-045 up`. A spike
  needs none. This line is what `plan-check.mjs --record` reads; every new entry carries it.
- `Measured in planning:` each number taken read-only instead of cut as a spike (what, the
  command, the answer), or `none`.
- `Over estimate:` only when the stage's sprint count passed the `Estimate:` upper bound: the
  count, the bound, and why merging was not possible. Written in the entry that crossed the
  bound, and again in every later entry that grows the stage.
- Review inputs consumed (the report section's name, or "none").
- Plan panel: one line per lens — `lens score/10 — kept n, refuted m, fixed k` — or
  `skipped — [why]` / `could not run — [why]`.
- Last line, machine-checkable: exactly `NO UNRESOLVED DECISIONS`, or `UNRESOLVED
  DECISIONS:` followed by one bullet per open item (each also lives as a decision-ready
  Open Question in the sprint that owns it).

The conversation's Parallelization Summary is a view; this section is the record — the
proposal's gate flow and any later recut read it. Free-text sources get no plan record
(there is no document to carry it): the sprint files' Context sections are the only
durable record — say so in the summary.

Commit all new sprints + index:
`sprint: create S-{first}..S-{last} — [feature] (from /plan) [skip ci]`.
(Ledger-only commit — sprint files and index carry no code; burning a CI run
on it contradicts the push-batching policy.)
Full tier: make this commit on `main` under the lock (`scripts/sprint/lock.sh`).

Then **report a Parallelization Summary** to the user:
- **Full tier**: the waves from `node scripts/sprint/claims.mjs waves` (what is startable now in
  parallel, what each later wave unblocks) plus the critical path from `docs/sprints/ROADMAP.md`.
  Call out which Wave-1 members are tagged `⚠ unplanned` — `/sprint wave` will run a planning
  subagent over each before dispatching (or run `/sprint plan S-NNN` yourself first). Recommend
  **just-in-time planning**: certify a wave's members right before dispatching that wave, not all
  waves up front — freshly-verified references also avoid the cross-wave staleness that
  invalidates early-planned sprints. Mention `/sprint wave` can fan the first wave out to
  parallel agents.
- **Lite tier**: derive waves from `depends_on` AND module-level overlap of the sprints'
  Files lists (directory level, not file level — plans describe intent, so file-level is
  guesswork). Flag two same-wave sprints sharing a module directory as a merge-conflict
  risk: same lane (sequential) or re-cut the seam. Label the result "(dependency-only;
  file conflicts not checked in lite — upgrade to the full tier for claim-verified
  parallel safety)."

## Recut flow (`/plan recut <NNN | S-A S-B …>`)

For when execution invalidates the premises of **un-started backlog sprints** — a
mid-sprint stop-and-ask or a 2nd PLAN_GAP (full tier) revealed a wrong premise that spans
more than the current brief, a dependency landed differently than its Produces contract
promised, or the codebase moved under a long-lived backlog. PROTOCOL/ORCHESTRATION (`orchestration/failure-handling.md`) route
premise-level failures here; direction changes are NOT recuts — those go through
`/proposal` (a gate decision or a new proposal) and then a normal `/plan` pass; and a
missing sprint whose siblings' premises still hold is an **amend** (below), not a recut.

1. **Structured mismatch first.** The recut's input is: **Expected** (what the plan
   assumed, with the sprint/plan citation) / **Found** (what the code or execution
   actually showed, `file:line` or landed-sprint evidence) / **Why it matters** (which
   backlog sprints' premises die). If the caller didn't provide all three, elicit them —
   a recut without a named mismatch is just second-guessing the plan.
2. **Scope guard.** Only `backlog/` sprints are recut — in-progress work is finished,
   descoped, or unstarted first (full tier: `unstart.sh`; never touch a sprint reserved
   by a live wave without releasing the reservation). Argument forms: a proposal number
   recuts that proposal's un-started sprints; an explicit `S-A S-B …` list recuts exactly
   those.
3. **Re-ground against current code** — the Phase 2 measure-before-cutting rule applies
   (Explore fan-out when the mismatch spans modules). Sort the in-scope sprints into
   *invalidated* (a premise the mismatch kills) and *intact* (untouched — leave them
   alone, including their S-NNNs and plan_date).
4. **Re-cut the invalidated set** per Phases 2–3 (scope-gate quick pass over the changed
   ground only; the Question protocol governs the boundary confirm). Replacements get
   fresh S-NNNs and `plan_date: null`; re-wire `depends_on`/`blocks` edges of intact
   sprints that referenced a rejected one — never leave dangling edges. Cut the
   replacements as few and as large as the originals' work allows: a recut that turns 3
   invalidated sprints into 5 replacements is the failure the stage Estimate exists to
   catch. The stage's count is every sprint cut for it so far except the rejected ones,
   so merge replacements until it is back within the `Estimate:` upper bound, or record
   why it cannot be.
5. **Reject, don't delete.** Each invalidated sprint moves to `rejected/` per the
   `/sprint reject` procedure with reason
   `superseded by recut YYYY-MM-DD — [one-line mismatch]`, its INDEX row moved
   accordingly.
6. **Exit gate + record.** Run the Phase 4 exit gate over the recut subset (coverage map
   spans the replaced requirements). Append a `### YYYY-MM-DD — recut (S-A..S-B →
   S-X..S-Y)` entry to the source doc's `## Plan record` (in `NNN-title/record.md` when
   the proposal has that folder): the Expected/Found/Why mismatch, the rejected →
   replacement mapping, the `Sizing:` line (and `Over estimate:` when the count passed the
   Estimate), the `Success signal:` line (moved to the replacement sprint if the one it named
   was rejected), and the sentinel last line. Run `plan-check.mjs` over the replacements and
   then `plan-check.mjs --record <proposal path>`; both must exit 0. When the recut changes what a stage
   delivers, a v1.18+ proposal's stage block is edited to say what is true now and a
   `D-n` line is added to its `## Decisions` — never an "Amended" note.
   Commit everything together:
   `sprint: recut S-X..S-Y — [reason] (from /plan recut) [skip ci]`
   (full tier: on `main` under the lock, like Phase 4).

## Amend flow (`/plan amend NNN "<gap>"`)

For when a proposal being executed needs a sprint its breakdown did not cut. Examples: a
follow-up from a sprint's evidence check or a post-wave review, a foundation sprint a wave
reshape extracts, a requirement the coverage map missed, or a hole found mid-stage. Before
this door existed, `/sprint create` wrote those sprints from whatever the conversation
remembered. Nobody read the proposal, no constraints were copied, nothing linted them and
nothing recorded them, so they were the sprints that drifted from their proposal.
`/sprint create`, PROTOCOL's spin-out option and ORCHESTRATION's follow-up and reshape
steps (`orchestration/wave-close.md`, `orchestration/planning.md`) all route here when the work serves a proposal.

What is not an amend:
- A premise that died under un-started sprints is a **recut**.
- A change of direction, or scope the proposal never asked for, goes through
  **`/proposal`** first.

1. **Read the anchor.**
   - The proposal core file: Summary, Goals / Non-Goals, Constraints, Direction,
     `## Decisions`, and the current stage's block and Status row. Phase 1 step 2 decides
     which stage is current and how state is read.
   - The latest `## Plan record` entry, in `NNN-title/record.md` when the folder exists.
   - The sprints already cut for this stage: what they cover, their Produces, and their
     Pre-Sprint Decisions.
2. **Name the gap.** State Expected / Found / Why it matters, as Recut does:
   - Expected: what the breakdown assumed.
   - Found: what execution or review actually showed, as `file:line` or a landed sprint's
     evidence.
   - Why it matters: what goes undelivered without the new sprint.

   Elicit any part the caller did not give. An amend without a named gap is new scope in
   disguise.
3. **Anchor check (blocking).** Map the gap to the Goal, or the current stage's
   `Delivers:` line, that it serves, and quote it. Then run the Phase 4 proposal lints
   over the gap. The gap must not:
   - deliver a Non-Goal;
   - build a rejected alternative's distinctive feature;
   - pre-build a later stage;
   - contradict a `D-n`;
   - waive or loosen one of the proposal's Constraints.

   A gap that maps to no Goal and no stage outcome is **new scope**. A gap that trips a
   lint is a **departure**. Both are reserved (`docs/DECISION_POLICY.md`): stop and ask
   via AskUserQuestion, offering:
   - **"Decide it in the proposal first: `/proposal NNN`"** (recommended). It writes the
     `D-n` and updates the section, then this flow resumes on current truth.
   - **"Not this proposal's work: a standalone sprint."** Use `/sprint create` with
     `Source: — none`.
   - **"Drop it."** Add a `docs/TODOS.md` row.

   Never cut a sprint that departs from the proposal without recording it.

   Work that only shares a wave or a lineage with the proposal, such as a repo-wide hook
   fix a wave turned up, maps to no Goal. It is standalone. Do not link it to the
   proposal.
4. **Fold review follow-ups into the hardening sprint.** When the gap is follow-up work
   from review findings or an evidence check, do not cut a sprint of its own. Each stage
   has at most one **hardening sprint**: a sprint with `tags: [hardening]`, this
   `proposal:` and `stage:`, that has not started.
   - If one exists in `backlog/`, add the work to it — new deliverables with their
     criteria, `story_points` re-estimated, Produces/Consumes updated — and set its
     `plan_date` back to `null` so `/sprint plan` re-certifies the changed brief. If it
     is already in progress or landed, it has started: treat it as absent.
   - If none exists, this amend cuts it, tagged `hardening`, and later follow-ups go into it.
   - A **Critical** finding is the exception and gets its own sprint, now.
   - Small findings are fixed inside the wave that produced them (full tier:
     `docs/sprints/ORCHESTRATION.md`, `orchestration/wave-close.md`); only what survives that reaches this door.
   A gap that is not a review follow-up — a requirement the coverage map missed, a
   foundation a wave reshape extracts — is cut as below.
5. **Cut** the sprint per Phase 3, exactly as a breakdown sprint is written:
   - `proposal: NNN` and `stage: k`.
   - The exact staged Source citation.
   - Binding constraints copied verbatim from the proposal's current text. A sibling's
     copy may be stale.
   - A Why tied to the Goal or `Delivers:` line it serves.
   - `depends_on` / `blocks` wired against the stage's other sprints. A sprint the amend
     makes a new blocker of gets the edge too, with matching Produces / Consumes.
   - `plan_date: null`.

   One amend may add several sprints; the Phase 2 cutting rules apply to them.
6. **Exit gate + record.**
   - Run `plan-check.mjs` over the new sprint(s), and run the Phase 4 proposal lints over
     their bodies. A new sprint follows the Phase 2 size floor and counts toward the
     stage's `Estimate:`; folding work into the hardening sprint adds no sprint to the count.
   - The plan panel runs only when the amend adds 3+ sprints or any `risk: high` one.
     Otherwise say in one line that it was skipped.
   - Append `### YYYY-MM-DD — amend (S-X[..S-Y]) — <gap in a few words>` to the
     `## Plan record`. It holds the Expected / Found / Why, the Goal or `Delivers:` line
     the gap maps to, one coverage row per sprint (gap → S-ID), the scope-decisions rows
     the amend made, the `Sizing:` line, an `Over estimate:` line when the stage's count
     now passes its `Estimate:` upper bound, and the sentinel last line. When the work went
     into the hardening sprint, the heading and the coverage row name that sprint.
   - `coverage-ghost` reads an amend entry together with the breakdown it follows, so the
     earlier sprints stay covered. Re-run `plan-check.mjs --record <proposal path>`: it also
     checks the `Sizing:` line and the stage count against its `Estimate:` here, which is
     where the 19-sprint stage grew to 32.
   - On a staged proposal, widen the State cell to cover the new id:
     `planned (S-first..S-last, S-X)`.
7. **Commit** the sprint(s), INDEX, the record and the State cell together:
   `sprint: amend S-X — [gap] (from /plan amend NNN) [skip ci]`. In the full tier, commit
   on `main` under the lock, as Phase 4 does; `regen.mjs` refreshes the waves.

## Arguments

- Number → proposal number (`docs/proposals/NNN-*.md`).
- Path → plan document.
- Text → feature description.
- `recut <NNN | S-A S-B …>` → Recut flow (above).
- `amend <NNN> "<gap>"` → Amend flow (above).
- None → `docs/execution-plan.md` if present, else ask.
