# Changelog

All notable changes to the project-template payload. Downstream repos read these
entries during `/template-upgrade` — write every bullet for the person running a
repo that installed this template, not for template maintainers.

## [1.41.0] - 2026-12-25

**One setting sends more of a repo's reviews to Gemini Neon.** All tiers. No migration; nothing
changes until you set it.

- **New: `cross_review.gemini_reviews` in `scripts/sprint/routing.json`**, for repos driven from
  Claude Code. `"budgeted"` (default) keeps today's split. `"code"` runs every code-review lens on
  the newest Neon at every tier: `security` and `tests` no longer go to Claude below `critical`,
  and `routine` reviews move up from Hydrogen. `"all"` also sends every lens of a proposal or
  plan panel, not only the first.
- **What it costs.** Code reviews use the prepared packet (0.3–0.5M tokens each in the v1.39
  replays). Design reviews still explore the repo, at roughly 0.7–1.6M tokens per lens, so `"all"`
  uses quota much faster.
- **It never parks a sprint by itself.** The 35% weekly reserve still applies, and a review that
  only this setting sent to Gemini falls back to Claude on a quota limit, even on `critical` and
  `risk: high` sprints. Reviews that already had to run on Gemini there still stop with exit 5.
- A `providers.gemini.role_models` pin still chooses the class. An unknown value is refused (exit 2).
- **Lite tier:** there is no `routing.json`; create one holding only
  `{ "cross_review": { "gemini_reviews": "code" } }`.

## [1.40.0] - 2026-12-22

**No model version is pinned any more, and Claude models never run through `agy`.** All tiers. No
migration.

- **Reviews use the newest model of their class.** `scripts/sprint/routing.json` now names Gemini
  classes (`neon`, `hydrogen`) instead of versions (`gemini-4-neon`), and `cross-review.mjs` picks
  the newest version that `agy models` lists (`scripts/sprint/agy-models.mjs`, new). A new Gemini
  generation is used as soon as `agy` offers it; previews are not. If the newest version lacks the
  effort asked for, the nearest one it has is used. `reviewed_by` still records the exact model.
- **A version left in your `routing.json` is dropped, not honoured**: `gemini-4-neon` now means the
  newest Neon. The same goes for `role_models` pins, which choose a class only.
- **Effort through `agy` is capped at `high`.** `critical` reviews and the decider's second opinion
  ran Gemini at `xhigh`. Claude roles keep the effort `routing.json` gives them.
- If `agy models` cannot be read, a Gemini review fails (exit 1) rather than guessing a name.
- Claude already ran by alias (`sonnet`, `opus`, `fable`), which the `claude` CLI resolves.
- **Removed: the fallback that ran a Claude review through `agy`.** This affects only repos driven
  from Antigravity. With Gemini as the host, a Claude review that `claude -p` could not run used to
  be retried on a Claude model hosted by `agy`, pinned to version 5.5. Now `claude -p` is the only
  way a Claude model runs, always by alias.
- **What happens instead.** Claude out of quota: as before, one retry, a smaller Claude model, then
  host Gemini, except for `critical` and `risk: high` sprints, which stop (exit 5). `claude`
  missing, signed out or failing: the review fails (exit 1) and is not counted as done. Install and
  sign in to the `claude` CLI on any machine that runs sprints from Antigravity.
- **A Claude model named under `providers.gemini` in `scripts/sprint/routing.json` is refused**
  (exit 2), both as a class's `agy` model and as a `role_models` pin.
- The `agy` entries under `providers.claude.models` are gone. If your `routing.json` still has them
  they are ignored and can be deleted. The `--no-fallback` option of `cross-review.mjs`, which only
  switched this fallback off, is gone too.

## [1.39.0] - 2026-12-22

**Gemini reviews cost a fraction of the quota, and a review that never ran no longer counts.**
All tiers. No migration.

- **Fix: a review that never ran could count as done.** When the runner failed (out of quota, or
  timed out), the reviewer agent could return the failure as an ordinary finding, which was then
  verified away, and the sprint landed as reviewed. `sprint-flow` and `design-review` now count a
  review only when it carries the `reviewed_by` that the runner writes on success. Anything else
  is recorded as not reviewed: the sprint parks, or the design gate fails, with the runner's error.
- **Code reviews through `agy` work from a prepared packet** (`scripts/sprint/review-packet.mjs`,
  new): the diff with its enclosing functions, the sprint file, where each changed symbol is used,
  and past misses. The reviewer runs as an agent whose only tool is `read_file`, so it cannot run
  tests, search the web or start helper agents, and is asked to keep to 8 extra reads. A diff too
  large for the prompt is written to a file it is told to read in full; nothing is cut silently.
  In a replay of three past sprint reviews it used 0.3–0.5M tokens per review, against a median of
  1.6M (Neon) and 0.8M (Hydrogen) before. Given the packet, Neon found all 7 of the Important bugs
  the original Neon reviews had found (one rated Minor); Hydrogen
  found 3 of the 7. To go back, set `cross_review.packet` to `false` in
  `scripts/sprint/routing.json`.
- **The Gemini code reviewer is back on Neon from `standard` up** (Hydrogen on `routine`). It was
  pinned to Hydrogen in v1.33 to save quota; with the packet the two use about the same number of
  tokens, and Neon found more. If you set `providers.gemini.role_models.reviewer` yourself, your
  value is kept; set it to `"gemini-4-hydrogen"` to stay on Hydrogen.
- **Other `agy` reviews (design panel, second opinion)** still explore the repo, but can no longer
  write files, open web pages, use MCP tools, or run test runners, package managers and shells.
  (Plain `node` still works, for the project's own scripts.)
- **Quota is read before every Gemini review, in every tier** (`agy usage`, or the orca tier's
  `usage.mjs` where installed). Exhausted: reviews that may fall back go straight to the host
  (`quota-preempt`).
- **New: the last 35% of Gemini's weekly quota is kept for `critical` and `risk: high` sprints.**
  Below that, other reviews run on the host and say so (`reviewed_by.reason: quota-reserve`).
  Change it with `cross_review.quota.reserve_weekly_percent.gemini`; `0` turns it off. High-risk
  reviews still never fall back: they are attempted until nothing is left, then exit 5 without a
  call.
- **No more pointless retries.** No retry when the error says the quota resets more than two
  minutes later, and no step-down from Neon to Hydrogen, because they share one quota. `claude -p`
  still steps down.
- **The runner stops at 9 minutes in total** (was 10 per attempt), before the 10-minute limit on
  the command that calls it, so a slow review ends with a clear error instead of being killed.
- **Fix:** the `pre_existing` check on findings now works for diff commands with path filters,
  such as `-- . ':(exclude)docs'`. Before, it was skipped for them.

If you customised `routing.json`, the new keys are optional: missing keys use these defaults.

## [1.38.0] - 2026-12-21

**A proposal is delivered when its problem is solved, not when its sprints have landed.** All
tiers. No migration.

`/proposal` already asks for the observable signal that says the problem is solved (Problem
section, question 5). Until now nothing used it after that: `/plan` never mapped it to a
sprint, and sprint close set a proposal to `delivered` as soon as its last planned sprint
landed. Each sprint proved its own goal, but nothing checked the proposal's.

- **`/plan` maps the signal.** Breakdown and recut entries in the Plan record carry a
  `Success signal:` line: `<signal> → S-NNN` (the sprint whose End-to-end Verification
  criterion checks it, normally the one that completes the proposal), `→ after release — <how
  and when>` for a signal that needs real use, or `→ later stage — <which>` when cutting a
  non-final stage. Amends don't carry it.
- **`plan-check.mjs --record` enforces it** (`record-signal-missing`,
  `record-signal-unmapped`): a proposal entry dated 2026-12-21 or later must have the line,
  name a signal, and map it to a live sprint, "after release" with how and when, or "later
  stage" with which. Older entries and plan documents that aren't numbered proposals pass
  unchanged.
- **Close checks it before writing `delivered`.** New success signal check (PROTOCOL Step 3.6,
  both tiers; wave and train close; `/proposal`'s last-stage fallback). Met: delivered, with a
  `Success signal: met — <evidence>` line in the closing sprint's Outcome. Not met: the
  proposal stays `active`, and you're offered `/plan NNN amend` or `/proposal NNN`. After
  release: delivered, plus a `docs/TODOS.md` row to measure it. A record from before v1.38
  checks the Problem section's signal directly, or records it as unchecked with the reason.
- **Fix:** the full-tier PROTOCOL now handles a staged proposal's final stage, which has no
  gate. Before, it treated that stage like any other and offered a gate decision that
  doesn't exist. The proposal reached `delivered` only if you then ran `/proposal NNN`.

## [1.37.0] - 2026-12-21

**Each project gets a one-page architecture, a glossary, and decision records you can scan in
one table.** All tiers. One migration (v1.37.0), which only adds files.

- **`docs/ARCHITECTURE.md` (new, yours to fill).** One page: components, where data is stored,
  main flows and dependency rules, each rule with what enforces it. It ships unfilled. The
  first `/adr` or sprint doc sync that touches a component fills the rows it touched, from the code as it is. Change it only together with an ADR. If your repo already has
  a root `ARCHITECTURE.md`, that one is used and nothing is copied.
- **`docs/glossary.md` (new, yours to fill).** One name per concept. Agents name things from it,
  a new concept gets an entry in the same commit, and `/review` flags a second name for a
  concept the glossary already names. A root `GLOSSARY.md` or `glossary.md` is kept instead.
- **The migration** copies both unfilled templates into an existing install when they are
  missing, records them as seeded (upgrades never rewrite them), and stages only what it wrote.
- **Sprint doc sync always checks three files:** `docs/ARCHITECTURE.md`, `docs/glossary.md` and
  the `## Hard rules` table in your instruction file (a sprint that adds a lint, hook or test
  enforcing a rule updates that row).
- **Stronger ADRs.** `/adr create` now asks for a one-line **Summary**; Context that says what
  is known, estimated or still unverified; **Revisit when** (the result or event that would
  reopen the decision) and **Fallback** (what you switch to, named in advance); and "Not
  recorded" when no alternative was weighed. Each record gets a row in a new `## Index` table at
  the end of `docs/decisions/README.md`, so agents read one table instead of opening every
  record. A decision that changes `docs/ARCHITECTURE.md` updates it in the same commit.
  **After upgrading, run `/adr list` once**: it adds index rows for your existing records.
- **`/review` checks names and architecture:** a new name for a concept the glossary already
  names is a finding, and breaking an `ARCHITECTURE.md` rule without an ADR is a `[BUG]`.

## [1.36.0] - 2026-12-21

**The template works in repos that use `AGENTS.md`, and you can check which instruction files
Claude Code actually reads.** All tiers. No migrations.

Claude Code reads a repo's `AGENTS.md` only when no `CLAUDE.md`, `CLAUDE.local.md` or
`.claude/CLAUDE.md` exists in the repo or any folder above it. Until now bootstrap always
created a `CLAUDE.md`, which switched `AGENTS.md` off in repos that rely on it.

- **The block can live in `AGENTS.md`.** When a repo has an `AGENTS.md` and no CLAUDE file is in
  force, bootstrap offers (yes by default) to put the template block there and create no
  `CLAUDE.md`. `/template-upgrade` updates the block in whichever file carries the markers. If
  your block is in `CLAUDE.md`, nothing changes.
- **`node scripts/template/instruction-files.mjs check`** reports where the block is and whether
  Claude Code will read it. It also lists instruction files in folders above the repo, which load
  into every session in it, and each folder `AGENTS.md` that has no pointer rule or runs past
  50 lines. `where` says which file the block belongs in. `fix` writes a one-line rule into
  `.claude/rules/` for each folder `AGENTS.md`, scoped to that folder with `paths:`, telling the
  agent to read it before editing; it never overwrites a rule. Bootstrap and `/template-upgrade`
  run `check` and offer `fix`, then ask you to run `/memory` in your next session to confirm the
  file with the block is loaded.
- **The block lists docs by task.** "Read this when" replaces the list of entry points: it pairs
  each kind of work with the doc to read.
- **Your own rules have a place outside the block.** Bootstrap adds `## Hard rules` (each rule
  with what enforces it, or "not yet") and `## Read this when working on` (your project's docs by
  task) after the END marker, unless the file already has them. The block tells agents to create
  them if they are missing, so existing installs get them the first time `/correct` or doc-sync
  needs them. Upgrades never touch them.
- **Subagent note.** The built-in `Explore` and `Plan` subagents start without your instruction
  file or rules, so the block now says to put the rules a subagent must follow in its brief.
- **New `docs/AGENT_DOCS.md`:** what belongs in instruction files, folder files, path-scoped rules
  and `docs/`, and how Claude Code decides which files to load.

## [1.35.1] - 2026-12-19

**The write-back sweep sees wrapped sprint decisions.** All tiers. Before this release,
`decisions.mjs` joined indented continuation lines only for a proposal's numbered `D-n` entries.
A sprint file's Decisions line that wrapped was read as its first line alone, so tags on a later
line were lost. Found in mail-clean-lab: a wave close's write-back sweep reported `0 pending`
while a sprint still ended `— proposal: pending.` on its third line, and the proposal's contract
went unchanged. No migrations.

- **A wrapped `— proposal: pending` now shows as `PENDING`**, so `/sprint wave` close,
  `/sprint train` close and the `/proposal` Gate flow write it back.
- **Fewer false `THIN` flags.** A wrapped taste decision's `— rejected:` and `— undo:` are read.
  In the repo where this was found, `THIN` went from 21 to 2. Re-run
  `node scripts/sprint/decisions.mjs` after upgrading: a `PENDING` line it shows now may be a
  write-back an earlier close missed.

## [1.35.0] - 2026-12-19

**Review is sized to real risk, the Gemini reviewer runs on the Hydrogen class, and you can see
where tokens and waiting time go.** All tiers unless noted. Every sprint still gets an independent
review and every blocking finding is still verified.

- **A `Produces` alone no longer makes a sprint `risk: high`.** It raises risk only when it
  changes a contract that already exists on `main` and has consumers, or when the contract
  crosses a trust boundary, is a public API, or defines stored data. A new internal interface
  that only later sprints consume does not: the wave-close review of the merged result checks
  those seams. `docs/sprints/review-calibration.md` holds the definition. In one measured repo 30
  of 32 sprints were high-risk for this reason alone, and each got three reviewers where one
  would do. Sprints already in your backlog keep the `risk:` they have; re-run `/sprint plan` on
  one to re-assess it.
- **One verifier per review round (full tier).** Each Critical finding keeps its own
  `finding-verifier`. The Important findings of a round share one verifier, in batches of at
  most 6, which returns a verdict per finding; the re-check after a fix is batched the same way.
  A finding with no verdict is `unverified`, as before. Trade-off: Important findings in one
  batch are judged by the same agent, told to weigh each on its own evidence.
- **Spikes get one review lens.** A `kind: spike` sprint (1.33.0) is reviewed on four questions
  whatever its risk: is the question answered, is the method sound, can the numbers be
  reproduced from a committed command, and is production behaviour unchanged. A spike that
  changes a production path or switches behaviour on gets a Critical finding.
- **The Gemini code reviewer runs on `gemini-4-hydrogen` at every tier**, keeping each tier's
  effort. It was `gemini-4-neon` from `standard` up. This is `providers.gemini.role_models` in
  `scripts/sprint/routing.json`; set `reviewer` to `null` there to go back. The design-review
  panel and the decider's second opinion stay on Neon; add `"design-reviewer"` or `"opinion"` to
  the same map to move them. Hydrogen has no smaller model to step down to, so on a quota error
  the review retries and then runs on the host provider, except on a `critical` or `risk: high`
  sprint, which parks for you as before. **If your `routing.json` is customised**, the upgrade
  merges the new key; without it the built-in default is also Hydrogen.
- **Scoped gate setup.** `gate-scope.mjs suggest` detects vitest, jest, pytest, `go test` or
  `cargo test` and proposes a scoped gate command. Bootstrap proposes it with yes as the default,
  and `/template-upgrade` offers it once when your `gate-scope` is still blank (a blank file means
  `gate.sh --scoped` runs the full gate every time). A repo with several test runners gets the
  candidates listed. The full gate at landing is unchanged.
- **`scripts/sprint/usage.mjs [--since YYYY-MM-DD] [--by-sprint] [--json]`.** Tokens by agent
  role, read from Claude Code's local session transcripts for the repo: runs, calls, input,
  cache and output tokens, median context per call, and models. It prints no message text and no
  cost figure. On another host, or with transcripts cleaned up, it says so and exits 0. It reads
  whole transcripts, so a long history takes about a minute.
- **Waiting time is counted apart.** `timings.mjs` takes `wait` and `resume` stamps (the wave
  driver sets them when a run parks and is re-launched), and `timings.mjs report` shows waiting
  on its own line, so a sprint parked overnight no longer inflates the review phase. Older
  timing lines report as before.
- **Not verified against a live provider:** the Hydrogen routing and the spike lens are tested
  through the script's routing logic, not by a real Gemini review.

## [1.34.0] - 2026-12-19

**Running a wave costs fewer tokens: one command per mechanical phase, a short run card, and the
planner only where a brief needs it.** Full tier. In one measured repo the orchestrating session
was a third of all tokens and the sprint planner another 15%. Every brief is still cold-read by
the auditor before it is certified, and no review or gate changes.

- **`scripts/sprint/wave.mjs`, the wave driver.** One command for each mechanical phase of a
  wave: `open` (compute, reserve, ledger, planning worktree), `plan-record` (record the planning
  run and stamp certified briefs), `start`, `record` (file a finished run's result and review
  record), `relaunch`, `land` and `land --finish`, `close`, and `status`. It only sequences the
  existing lifecycle scripts, stops at every point that needs your orchestrator's judgment or
  your answer, names the exact command to resume from when a step fails, and is safe to re-run.
  Every subcommand takes `--dry-run` and `--json`. Apart from the two ledger pushes the protocol
  already made (reserve and start), it never pushes.
- **`ORCHESTRATION.md` is now a run card of about 3,000 words.** The detail moved, unchanged, to
  eleven reference files in `docs/sprints/orchestration/` that the run card points to by topic
  (planning, start and launch, run returns, landing, wave close, failure handling, the train,
  push policy, roles and models, sessions and ledger, the no-Workflow fallback). `/template-upgrade`
  adds the new files; if you edited `ORCHESTRATION.md`, your edits will need moving to the
  matching reference file when the upgrade reports the merge.
- **Start each wave in a fresh session.** `wave.mjs status` prints what a new session needs to
  resume a wave: each member's state, what is waiting on you, and the next command. The sprint
  skill and the Orca unattended prompt say the same.
- **The planner runs on demand.** `scripts/sprint/plan-route.mjs` gives each wave member a route.
  `skip` is unchanged. `audit` sends a fresh `/plan` brief to the brief-auditor first, at high
  effort; a sufficient brief is certified with no planner run, and an insufficient one goes to
  the planner with the auditor's list. `plan` (the planner first, as before) is used when a file
  the brief depends on changed since it was written, the brief is thin, it was not cut by
  `/plan`, or the sprint is `risk: high`.
- **The auditor checks more on that route:** that cited files and symbols exist where the brief
  says, that `touches:` covers the files the brief lists, the tier for every value, and the
  cross-sprint signals (`CROSS_SPRINT`, `CONTRACT_DRIFT`) against the wave roster.
- **New `routing.json` role `brief-auditor-first`** (the auditor's model at high effort). An
  install with no such entry gets the same default.
- **The guard hook stops subagents running `wave.mjs`**, except `status` and `--dry-run`.
- **What the audit route no longer does**, compared with a planner run: nobody re-derives claim
  tokens or doc-sync targets for the sprint, nobody writes `[plan]` doc-drift notes, and staleness
  is judged by file path, so a brief that relies on code it neither cites nor touches can look
  fresh. The executor's check of its brief and the claim guard are the backstops.
- **Not covered by the driver:** serial trains beyond `open` and `status`; they are run by hand
  from `orchestration/train.md` as before.
- **Not yet exercised:** the driver is tested against fixture repos, not a live wave. Its handling
  of a landing batch with conflicting members and of `land` exits 5, 6 and 7 has no test.
- **Known:** `wave.mjs close` marks the wave closed before the post-wave review and the final
  push, so `status` stops showing it; the remaining close steps are listed in `wave-plan.md`.

## [1.33.0] - 2026-12-19

**`/plan` cuts fewer, larger sprints, builds a working version first, and stops making sprints
out of tests and gate evidence.** All tiers. Every sprint pays a fixed price in planning, audit,
review and landing, so a breakdown of many small sprints was the main driver of token use and
elapsed time. No review or gate is removed.

- **Sprints are sized 5–8 points.** `/plan` no longer splits work to get parallelism or extracts
  shared files into foundation sprints; it keeps `touches:` disjoint where the natural seams
  already allow it. A sprint under 5 points is merged into a neighbour unless another sprint is
  blocked on it, and the reason is written in the Plan record's new `Sizing:` line.
- **The first sprint of a stage is a working version**: the thinnest cut that runs end to end
  through the real entry point, deepened by the sprints after it. A stage with no end-to-end path
  says so in the Plan record's `First sprint:` line.
- **Stages carry a sprint estimate, and `/plan` is held to it.** The proposal's stage block has a
  new `Estimate:` line. `plan-check.mjs --record` fails when the sprints cut for a stage, counted
  across the breakdown and every later recut and amend (rejected ones excluded), pass the
  estimate's upper bound and the Plan record has no `Over estimate:` line giving the reason.
- **Tests and evidence travel with the feature.** `/plan` cuts no standalone test, eval-tooling
  or gate-evidence sprint unless the tool is named in the stage's `Delivers`.
- **Gates state what their evidence costs.** In a Gate spec each Evidence item names the option
  it could change, and a new `Evidence cost:` line says how many of the stage's estimated sprints
  exist only to produce that evidence, so you approve the cost with the proposal. Collecting the
  evidence is now a step of the gate flow in `/proposal`, done in that session.
- **Spikes.** A sprint that only measures something carries `kind: spike` in its frontmatter
  (absent means an ordinary sprint). `/plan` and `/proposal` first try to take the number during
  planning and cut a spike only when the measurement needs new code. Spikes count toward the
  estimate.
- **One hardening sprint per stage.** `/plan amend` folds review follow-ups into the stage's
  hardening sprint (`tags: [hardening]`), creating it when none is waiting in the backlog. A
  Critical finding still gets its own sprint. In the full tier, a small finding from the
  wave-close review is fixed on `main` before the wave closes.
- **New lint rules:** `record-sizing-missing`, `record-undersized`, `record-over-estimate` in
  `plan-check.mjs`; `estimate-missing`, `estimate-malformed`, `evidence-cost-missing`,
  `evidence-cost-invalid` in `proposal-check.mjs`.
- **Nothing you already have fails.** The rules bind only a stage block that has an `Estimate:`
  line and a Plan record entry that has a `Sizing:` line. Existing proposals, plan records and
  small backlog sprints are not re-checked. To put an existing stage under the estimate check,
  add an `Estimate:` line to its block.
- **Not enforced by lint:** a new stage block written with no `Estimate:` line at all escapes the
  checks. The skills require the line and the proposal review is the backstop.

## [1.32.0] - 2026-12-18

**A run-and-check recipe per repo, and lifecycle scripts that recover from being killed
half-way.** The recipe is in every tier; the script fixes are the full tier.

- **`docs/sprints/VERIFY.md` (all tiers).** A project-owned recipe for how to install and start
  the app, exercise a change, tell it is healthy, handle known-flaky checks, and stop what was
  started. Executors read it when they need `[reproduced]` evidence, and correct it in the same
  sprint when they have just worked out the real steps. It ships unfilled. A migration seeds it
  into existing installs when the file is absent and never touches an existing one. **Fill it in
  once**; no lint or gate checks it.
- **`VERIFY.md` is exempt from claims (full tier).** Any sprint may edit it without listing it in
  `touches:`: the claim-guard hook allows it and `merge-sprint.sh land` does not count it as an
  outside-claims change. Two parallel sprints that both edit it get an ordinary merge conflict
  at `prepare`.
- **Lifecycle scripts recover from interruption (full tier).** A new test kills `lock.sh`,
  `start.sh`, `unstart.sh`, `reserve-wave.sh`, `push-main.sh`, `ledger-push.sh` and
  `merge-sprint.sh` (prepare, land, finish) at sampled points and checks the next run converges.
  It found five defects, now fixed:
  - `lock.sh acquire` killed between taking the lock and recording its owner left a lock nobody
    could identify or release. The owner file is now written whole or not at all; an interrupted
    acquire removes what it made; a lock with no owner file is cleared by the next `acquire` once
    it is a minute old. The cleanup uses `rmdir`, so it cannot delete a lock another process has
    since taken.
  - `start.sh` could start a sprint with empty claims when the step computing `touches:`
    failed. It now stops.
  - `merge-sprint.sh finish` killed after its commit and before releasing the lock failed on
    re-run with "nothing to commit" and kept the lock. A re-run now releases it, and a re-run
    after the release reports the sprint already completed (exit 0, was 75).
  - `merge-sprint.sh land` re-run over its own half-done work said "run prepare first". It now
    refuses with exit 1 and names `finish` or `abort <branch>`. Exits 5, 6 and 7 still re-run.
  - A `land` killed while recording the pre-land commit left an empty file, and `abort` then
    failed with the lock kept. The file is written whole, and `abort` ignores an empty one.
- **Known and not fixed:** `merge-sprint.sh prepare`, re-run after a crash that had already
  merged `main` into the branch, exits 0 instead of 3, so the "run the gate again" signal is
  lost for that one case. `land` re-runs the full gate itself when a scoped gate is configured.
  Fixing it changes `prepare`'s exit codes, which the documented conflict-resolution flow relies
  on.

The crash test samples interruption points; `CRASH_FULL=1 bash tests/test-crash-recovery.sh` in
the template repo runs every one. `merge-sprint.sh abort` itself is not swept.

## [1.31.0] - 2026-12-18

**Review spends its fix rounds on what the sprint changed, and an unattended wave leaves a
trace when it presses on a rule.** Review changes are in every tier; the guard log is in every
tier and shown at wave close in full; the limits are the orca add-on.

- **A fix is re-checked against the fix, not the whole sprint.** `cross-review.mjs` now returns
  the commit it reviewed (`reviewed_head`), and the workflows hand each post-fix re-check
  `git diff <reviewed_head>..HEAD`. Before, the re-check was given the whole sprint diff. Code the
  review already covered is not re-opened; anything the fix touched or broke is in scope.
  `cross-review.mjs` also takes `--since <sha>` and `--prior-findings <file>` for a later reviewer
  pass you dispatch by hand; the workflows themselves still run one full review per sprint.
- **One finding per class of defect.** A defect that recurs is reported once, with `location`
  for the first place and `also_at` for the rest.
- **Findings about code the sprint did not touch are tagged `pre_existing`.** They are reported,
  never block landing, never use a fix round, and the close step offers them to
  `docs/TODOS.md`; the `### Review` record shows them as `pre-existing`. The tag is checked: the
  runner compares each tagged finding's `file:line` with the reviewed diff, and one that cites a
  line the diff added or changed loses the tag and takes the normal verify-and-fix path. A
  location the runner cannot parse (no line number) keeps the reviewer's tag. Pre-existing
  findings are not counted in the outcome line's `findings=<confirmed>/<raised>`.
- **At most five Minor findings per review.** The reviewer says how many it dropped. This is in
  the prompt only; nothing enforces the number.
- **`tiers.mjs` reports the review signal.** Per tier and overall: findings raised, confirmed,
  and not confirmed, with a "too few to judge" caution under 4 sprints or 10 findings. "Not
  confirmed" is an upper bound on the refute rate: the outcome line cannot tell a refuted finding
  from a Minor that was only noted, and records no reviewer provider.
- **Guard blocks are recorded.** Every time `guard.mjs` denies a call it appends one line to
  `.claude/sprint-orchestration/guard-blocks.jsonl` (gitignored): time, rule, tool, a short
  target, and the agent or sprint when known. Never file contents, and a leading `VAR=value` is
  stripped from commands. Recording cannot change a decision. `node
  scripts/sprint/guard-blocks.mjs [--since <time>] [--wave W-<id>] [--sprint S-NNN]` prints the
  counts; the wave and train close now include its output. Nothing parks or stops on a count.
- **Orca: limits for unattended waves.** `scripts/orca/config.json` gains `unattended.maxWaveSize`
  (3) and `unattended.maxMinutes` (180); `ready-check.mjs --limits` prints them and the
  unattended prompt in `ORCA.md` tells the session to follow them. **Copy the new prompt text into
  your existing Orca automation** (`orca automations edit`), or the limits do nothing. They are
  instructions the session reads, not a hard stop: no code counts sprints or watches a clock.
- **Orca: how to block code pushes in unattended runs.** `ORCA.md` documents an `autoMode`
  rule and a `permissions.deny` rule for your own `~/.claude/settings.json`, and what each does
  and does not match. Whether the auto-mode classifier tells a ledger-only `push-main.sh` run
  from a code-bearing one was not confirmed; the section tells you how to test it.

None of the reviewer prompt rules was observed against a live provider; they are tested through
mock providers that echo the prompt.

## [1.30.0] - 2026-12-18

**Questions stay in the session, and you can see what every session is building without opening
it.** The briefs are in every tier; the rest is the orca add-on.

- **Start and close briefs (all tiers).** A session starting a sprint first shows a short brief:
  what is being built, why, what done looks like, and what it may need you for. It ends with a
  close brief: what was built, how it was checked (and what was not), what was deferred with its
  `docs/TODOS.md` rows, and what needs you. A wave or train shows one wave brief before launch (a
  row per sprint) and one wave close brief at the end; the decider summary, arbiter rulings and
  flagged review items now sit inside that brief, not beside it. The shape is defined once, in
  `sprint-file-guide.md` §Start and close briefs. No new sprint-file fields and no new lint.
- **Orca: escalation no longer touches Linear.** `escalate.mjs` used to post the question as a
  Linear comment, add `needs-you` and assign the issue to you. It now records the question in the
  gitignored cache, marks the Orca workspace unread and refreshes the sidebar status line; the
  question is asked and answered in the session. Its flags are unchanged. After upgrading,
  `--resolve` removes, once, a `needs-you` label or assignment the old script left behind.
  `notify.linearComment` and `linear.needsYouLabel` in an existing `config.json` are ignored; you
  can delete them, and the `needs-you` label in Linear.
- **Orca: Linear as a capture inbox for TODOs.** Jot a TODO as a Linear issue titled
  `[<project>] …` or labelled `repo:<project>`. `node scripts/orca/linear-sync.mjs pull-todos`
  appends each as a row of `docs/TODOS.md` and then closes the issue. It never commits (commit
  `docs/TODOS.md` yourself) and never runs from the background hook; `/plan` and `/sprint create`
  run it where they already read that file. If your `docs/TODOS.md` table does not have the
  template's five columns it writes nothing and says so. The mirror of open sprints is unchanged.
- **Orca: a status line in the sidebar.** `scripts/orca/status.mjs` sets the primary checkout's
  workspace comment to one derived line: `needs you: S-12 (reserved)`, `building S-14 <name>`, or
  `idle · last landed S-13: <summary>`. The lifecycle hook refreshes it after `start.sh`,
  `merge-sprint.sh` and the other lifecycle scripts, with or without a Linear team.
  `notify.statusLine: false` turns it off.
- **Orca: a digest.** `node scripts/orca/now.mjs` prints what is in progress, the questions
  waiting on you, the certified backlog count and what landed today and yesterday. `--all` does
  it for every repo Orca knows that has a sprint board, plus any paths in `digest.repos`.

The status line and the unread dot were not exercised against a live Orca workspace, and
`pull-todos` was not run against a real Linear team; both are covered by tests against a fake
`orca`. Try `status.mjs --dry-run` and `pull-todos --dry-run` first.

## [1.29.1] - 2026-12-15

**Orca add-on fixes found on the first real install.**

- `node scripts/orca/linear-sync.mjs count` failed against real Orca with `Too big: expected
  number to be <=250`: it asked for 1000 issues and Orca caps the page at 250. It now sends no
  limit, which Orca documents as "return every match". Syncing was not affected.
- Bootstrap now says to write `uv sync` into `orca.yaml` for a uv repo (the rendered
  `uv install` is not a uv command). `orca.yaml` is seeded, so an existing install is not
  rewritten: if yours says `worktree-setup.sh uv install`, change it to `uv sync` by hand.

## [1.29.0] - 2026-12-15

**The decider: taste questions mid-run get the strongest model and an independent second
look; reserved ones still always reach you.** Full tier (and orca). Until now a taste question
(reasonable engineers would differ, reversible, contained) that an executor raised was decided by
the `arbiter` alone, on one model's say-so. It now goes to a dedicated `decider` — one call of
the strongest model, with a second opinion from the other provider when it is unsure — and every
answer is recorded where you can review and reverse it. Lite has no waves, so nothing in this
release applies to it beyond two small shared edits (`decisions.mjs`, the policy text).

What happens to a BLOCKED question now:

- **The arbiter still classifies first**, under `docs/DECISION_POLICY.md`. Mechanical: settled
  as before. Reserved: goes to you exactly as before; the decider never sees it. Taste: the
  arbiter no longer decides it; it runs `decider.mjs admit`, and only an admitted question
  reaches the new `decider` agent (one call, `fable` on Claude Code; Antigravity's strongest,
  `pro`, on that side).
- **The class can only move up.** The decider may call the question reserved after all: then it
  decides nothing and the question comes to you. It is never shown a reserved question, and
  a question that cannot be classed is treated as reserved.
- **A second opinion** from the *other* provider (Gemini when you run Claude Code, Claude when
  you run Antigravity), through the existing `cross-review.mjs` path (new `--role opinion`), is
  asked when the decider's confidence is below 7 of 10 or it marks the choice hard to reverse.
  **If the two name different options, or the second opinion says reserved, the question comes
  to you with both positions** — nothing is averaged. If the second opinion is unavailable (quota,
  failure, `CROSS_REVIEW=off`) the decider's answer stands and the record says so; it is never
  replaced by a second Claude call.
- **It also hands questions back that are yours, not only disagreements.** Alongside its
  answer the decider says whether *you* should decide: `preference` (it turns on what you want
  or like — product behaviour, user-visible naming or wording, look and feel, priorities, scope
  appetite — not on engineering merit) or `review` (it judges you should see it for another
  stated reason). The second opinion says the same. If **either** refers it, `decider.mjs
  settle` escalates to you with the option each would have picked, their reasons and the stated
  reason, and decides nothing — even when both picked the same option. A missing or invalid
  referral counts as `review`. Each escalation says which kind it is: reserved, disagreement,
  preference or review requested.
- **Limits, enforced by the script, not the prompt.** At most `decider.max_per_wave` calls (5)
  per wave or train, shared by all parallel runs; a question with fewer than two options goes
  to you. Past a limit the sprint parks as it always did. `critical` sprints and `risk: high`
  sprints are **not the decider's**: the arbiter rules their taste questions and records them
  exactly as in 1.27.0. Changing these limits, or making the decider handle critical or
  high-risk sprints, is listed in `DECISION_POLICY.md` as reserved, the same class as weakening
  a check.
- **Everything it answers is on the record.** A line in the sprint's Pre-Sprint Decisions,
  `(wave, taste, decider): … — rejected: … — undo: … — by: fable/xhigh, confidence 8/10, second
  opinion gemini gemini-4-neon-high agreed`. List them with
  `node scripts/sprint/decisions.mjs --decider decider`; reverse one with its `undo:`. The wave
  summary lists them too, with what came to you counted by kind:
  `node scripts/sprint/decider.mjs summary --ledger-dir <wave dir>`. Referrals are in the audit
  log `decider.jsonl` as well.
- **Nothing else changes.** A parked sprint stops only itself; the other runs keep going, as
  before. Escalation to you still uses the same route (`escalate.mjs` on the orca tier, your
  session otherwise).

Config (new `decider` section and `decider` role in `scripts/sprint/routing.json`):
`enabled` (true), `max_per_wave` (5), `excluded_tiers` (`["critical"]`), `excluded_risk`
(`["high"]`; "the arbiter rules these as before"), `second_opinion` — `enabled` (true), `below_confidence` (7), `on_hard_to_reverse`
(true), `max_per_wave` (3).

Upgrading, for an existing install — read this one:

- **The decider is ON after the upgrade.** `routing.json` is a managed file, so the new keys
  arrive through the normal upgrade merge, and a `routing.json` that lacks them behaves the same
  way (the code carries the defaults). For a taste question this means: it is now answered by
  `fable` (plus, sometimes, a Gemini or Claude call) instead of the arbiter's `opus`.
- **`critical` and `risk: high` sprints are unchanged:** the arbiter still rules their taste
  questions and records them as in 1.27.0; they are not sent to you or to the decider.
  Elsewhere you will now see more questions than before (preferences, review requests and
  disagreements, each labelled). If you would rather keep v1.27.0 behaviour everywhere, set
  `"decider": { "enabled": false }` in `scripts/sprint/routing.json`: the arbiter is then told
  nothing about the decider and decides taste questions exactly as before.
- Reserved questions, mechanical ones, carve-out doubts and disputed review findings follow
  exactly the paths they did. The planning pass (`plan-flow`) is unchanged: you are at the
  decision round anyway.
- No migration: nothing seeded changes. New files are managed and arrive with the upgrade:
  `scripts/sprint/decider.mjs`, the `decider` agent in `.claude/agents/` and `.agents/agents/`.
  `cross-review.mjs`, `decisions.mjs`, both arbiter definitions, both sprint workflows,
  `ORCHESTRATION.md` and `DECISION_POLICY.md` are edited.

## [1.28.0] - 2026-12-15

**Faster sprints, measured: phase timings, and a scoped gate that runs the full gate once, at
landing.** Both reach every repo (lite, full and orca).

**What changes for you on upgrade: nothing, until you opt in.** `gate.sh --scoped` runs the full
gate in a repo with no scoped command, and landing does not change for such a repo. Timings start
appearing on sprints started after the upgrade; older sprints simply have none, and nothing
treats that as an error.

- **Phase timings: where does a sprint's time go?** Every sprint now records when its phases
  started and ended, and `node scripts/sprint/timings.mjs report [--json]` totals them over your
  done sprints: per phase the total, the median and the share of wall time, plus fix rounds and
  how much of the time was gate runs. Phases are `execute`, `close` (doc-sync and the close stage),
  `review_fix` (review, verification and the executor's fixes, one stretch per fix round),
  `review` (the last review pass and any wait for a landing batch) and `land`; a lite sprint has
  `execute` and the gate runs. They tile the wall time, so the shares add up. Stamps are written
  by scripts, never by an agent typing a time: `start.sh`, the executor DONE gate (a hook, when it
  accepts a stage), `gate.sh` (every run, with its kind and duration), `assemble-train.sh` and
  `merge-sprint.sh`. They are kept in `<git-dir>/sprint-timings/`, outside your tracked files, so
  parallel sprint branches cannot conflict over them and nothing is staged from a branch; only
  `merge-sprint.sh finish`, on main under the lock, copies the summary into the done file as one
  `timings:` frontmatter line. Stamping never fails a lifecycle step. In the lite tier the
  `/sprint start` and `/sprint done` steps run `timings.mjs stamp` and `fold` (an instruction to
  the agent, not a script that forces it). `sprint-file-guide.md` documents the field.
- **Scoped gate: the narrow check while building, the full gate at landing.** `gate.sh
  --scoped --sprint S-NNN` (executors and the workflows now call it that way) runs the project's
  narrow command, e.g. only the changed test files, when `scripts/sprint/gate.json` sets one. A
  new seeded `gate.json` ships blank; `node scripts/sprint/gate-scope.mjs configure --command
  "pytest {files}" --include "tests/**"` creates or fills it (a repo upgrading from 1.27.0 has no
  such file, and a missing file means "off"). The full gate is used instead, whatever is
  configured, for a `critical` or `risk: high` sprint, a deleted file, a sprint whose tier and
  risk cannot be read, any change to a lockfile, manifest, CI, migration or shared config
  (the default `alwaysFull` list; replacing or emptying it is yours to decide), `gate.sh`,
  `gate.json` or `quality.json` themselves, and a change set no `include` glob covers. Docs-only
  changes say so in one line and pass. In a linked worktree running the reduced worktree gate
  (link mode) `--scoped` changes nothing.
- **Landing now enforces the full gate (only where you opted in).** Before this release the full
  gate before landing was an instruction in the docs; nothing in `merge-sprint.sh land` checked it.
  With a scoped command configured, `land` requires a passing unscoped gate recorded for the
  branch's exact tree (a batch's one gate run in the integration worktree records it) and
  otherwise runs `gate.sh` itself in the branch's worktree, before main is touched. A red gate is
  exit 7 with `main` untouched and the lock kept; the output names the sprints whose files the
  failure mentions (`gate-scope.mjs implicate`, also used by the batch recipe in ORCHESTRATION).
  Recovery is to fix on the branch and re-run `land`, or `abort` and re-assemble the batch without
  the named sprint. All three landing routes (one sprint, `assemble-train.sh` batches, trains) go
  through `land`. A broken `gate.json` counts as opted in. A repo with no scoped command is not
  held to this: its `land` runs exactly as it did.
- **Editing `gate.json` is guarded like `quality.json`:** a subagent cannot edit it, and setting
  or widening it is a reserved decision in `DECISION_POLICY.md` (weakening a check).
- **Bootstrap offers a scoped command** for the detected runner (pytest with the changed test
  paths, `vitest related --run`, `jest --findRelatedTests`), each flag checked against the tool's
  current docs, only on your yes. Other runners: it asks you for the command.

## [1.27.0] - 2026-12-15

**Orca add-on: usage-aware runs, browser evidence, an `orca.yaml` setup script, and a
one-command repo registration.** Two parts reach every repo (the browser-evidence brief line
and one conditional hook in the review runner); the rest installs only with the orca tier.

For every repo (lite, full and orca):

- **Browser evidence for user-visible changes.** A sprint whose deliverables change something
  a user sees in a browser now says so with one line in its `## Verification` section:
  `- Browser-visible: <page or route — what changes>` (no frontmatter field; absent means no).
  The planner adds it, the brief-auditor flags a missing one when the deliverables plainly
  touch UI, and the executor must back the affected criteria with `[reproduced]` evidence it
  actually produced: start the app from the worktree, drive the page with the browser tool
  your project or your own instructions name (none named: the harness's default), and save a
  screenshot and/or the observed text under `docs/sprints/evidence/S-NNN/`, cited on the
  Evidence line. If it cannot (no runnable app, no browser tool) it writes `[unproven]` with
  the reason, never a `[reproduced]` it did not perform. `close-check.mjs` only WARNS
  (`browser-evidence`) when a brief carries the line and no `[reproduced]` Evidence line cites a
  file under `docs/sprints/evidence/`; exit codes are unchanged and a record without the line
  prints exactly what it did before. See `sprint-file-guide.md` §Browser evidence. Existing
  briefs are unaffected.
- **A new `reviewed_by.reason`: `quota-preempt`.** `cross-review.mjs` can now skip a
  cross-provider review it knows would fail on quota and run it on the host provider instead
  (see the orca items below). It only ever does so when `scripts/orca/usage.mjs` exists, so
  without the orca tier nothing changes; the reason is added to the enumerations in
  `ORCHESTRATION.md`, `routing.json` and the workflow result schemas, and
  `cross_review.quota.preflight` (default `true`; an existing `routing.json` without the key
  behaves as `true`) switches it off.

Orca tier only (nothing here is installed on lite or full):

- **Usage-aware runs.** `scripts/orca/usage.mjs [--provider claude|gemini] [--json]` reads
  Orca's own provider usage (`orca account list`) and prints each provider's session and
  weekly percentage used, when each window resets, how fresh the reading is, and a verdict:
  `ok`, `low` (a window at 80% or more), `exhausted` (95% or more) or `unknown` (no fresh
  readable data; never blocks anything). Gemini is read from Orca's `antigravity` entry, since
  Gemini is reached through the `agy` CLI. Thresholds and the freshness limit live in a new
  `usage` section of `scripts/orca/config.json`; a config written before this release gets the
  same defaults from the code. `ready-check.mjs` now skips a scheduled wave when Claude is
  `exhausted` (and when it is `low`, only if you set `usage.skipWhenLow: true`; default
  `false`), with one line naming the provider, the window and its reset time. Gemini cannot
  block a wave; both readings appear in `ready-check.mjs --json`.
- **Reviews skip an exhausted provider.** When the other provider is `exhausted` and a host
  fallback is allowed for that call, the review runs on the host provider directly and records
  `quota-preempt`. A `critical` sprint, `--risk high`, `--no-host-fallback` and a lens already
  routed to the host behave exactly as before. `--dry-run` shows the pre-flight result.
- **`orca.yaml`.** A new seeded `orca.yaml` carries the `scripts.setup` line Orca's doctor asks
  for. It runs `scripts/orca/worktree-setup.sh`, which does what the workflow does for its own
  sprint worktrees: `worktree-link.sh setup` (env files; in link mode, the shared dependency
  links), then your package manager's install in install mode only. Seeded means it is copied
  once and never overwritten or auto-merged: a repo that already has an `orca.yaml` keeps it
  and is shown the line to add. Orca reads `orca.yaml` from the primary branch.
- **`scripts/orca/register.mjs`.** One idempotent command registers the repo with Orca (from
  any worktree it resolves the primary checkout) and turns on "show external worktrees" so the
  workflow's own sprint worktrees appear in Orca's sidebar. `--check` and `--dry-run` write
  nothing. The bootstrap now runs it as an explicit step for a fresh orca install and for the
  full → orca upgrade, then lists the remaining first-run steps (fill `linear.team`,
  `linear-sync.mjs sync --dry-run` then the first real sync, `usage.mjs`, create the
  scheduled automation disabled). `docs/sprints/ORCA.md` replaces its hand-written
  `orca repo add` line with it, and gains sections on usage, `orca.yaml`, and the recipe for
  browser evidence in Orca's built-in browser (dev server in a worktree terminal, `orca ports`,
  snapshot or screenshot saved under `docs/sprints/evidence/`, cleanup, and the worktree and
  link-mode caveats).

Upgrading: no migration. An existing orca-tier install receives the new managed files
(`usage.mjs`, `register.mjs`, `worktree-setup.sh`) and the edited ones through the normal
upgrade plan. The seeded files, `scripts/orca/config.json` and `orca.yaml`, are never
touched by `/template-upgrade`; for an existing orca install add the `usage` section to
`config.json` only if you want to change a default, and add `orca.yaml` by hand if you want
the setup script (copy it from the template).

## [1.26.0] - 2026-12-15

**Shape limits, enforced at commit.** A git pre-commit hook now refuses a commit that adds
over-long or branchy functions, inheritance used for reuse, or comments that narrate code. It
is a **ratchet**: only what a commit adds is judged, so your existing code never blocks you and
there is no baseline file to conflict across parallel sprint branches.

What happens on your next commit:

- **The limits** (defaults, all in `scripts/sprint/quality.json`): a function may have at
  most 50 lines (ruff: 50 statements), 10 branches (Biome/ESLint: cyclomatic complexity 10 or
  cognitive complexity 15, the nearest measure), nesting depth 4 and 5 parameters; a new class
  may not extend a project class (compose instead — exceptions, enums, protocols, `ABC`,
  `NamedTuple`, `TypedDict`, `Generic` and test-case bases are fine, and framework bases such as
  `BaseModel` or `React.Component` are listed in `builtin.inheritance.frameworkBases`);
  comments may not exceed 20% of the code lines a file adds (from five comments up) — a
  docstring, licence header, shebang or lint directive is not a comment here — commented-out
  code is refused outright, and a `noqa` / `type: ignore` / `eslint-disable` / `biome-ignore` /
  `@ts-expect-error` added without a reason on the same line is refused.
- **How the ratchet treats existing code.** For each file and rule the commit may not leave
  more violations than the file had before, and may not make one worse (a function whose
  complexity grew from 12 to 15 is refused). Touching an over-limit function without worsening
  it passes; so does renaming a file. A new file must be clean. Deleted files are ignored.
  The failure names `path:line`, what is over (value vs limit), the direction of the fix, and
  the principle doc to open.
- **What runs it.** `scripts/hooks/git-pre-commit.sh` (installed as a git hook; one install
  covers every linked worktree, and a sprint worktree runs its own branch's copy) and
  `scripts/sprint/gate.sh`, which now runs the same check first, against the main branch.
  A commit with no code files (lifecycle, ledger, docs) costs milliseconds. Template-managed
  paths (`scripts/sprint/`, `scripts/hooks/`, `.claude/`, `docs/` and so on), `node_modules`,
  `dist` and the like are never checked. The full gate with tests stays an explicit step.
- **Tools.** ruff (Python), Biome and ESLint 9+ (JS/TS) are driven with this template's own
  rule sets, passed explicitly, so your normal lint configuration and lint runs are untouched.
  Tool binaries are called directly as configured (`uv run --no-sync ruff`,
  `./node_modules/.bin/biome`) and never a package manager install, so it is safe in a linked
  sprint worktree in link mode. A tool that is not installed is reported on one line, naming the
  checks that did not run; `onMissingTool` (`"warn"` default, or `"fail"`) decides whether that
  fails the commit. Biome has no nesting-depth or branch-count rule (cognitive complexity is
  its measure); ruff's nesting rule `PLR1702` is a ruff *preview* rule, selected explicitly and
  nothing else in preview.
- **Tune or turn off.** `scripts/sprint/quality.json` is the one place: thresholds, which
  adapters are on and their command, `code.include` / `code.exclude`, `overrides` (test files
  are exempt from the function-length rule only), and each built-in check (`enabled: false`
  turns one off). Loosening a limit or removing the hook is **your** decision: agents are
  refused `git commit --no-verify`, `install-git-hooks.sh --uninstall` and edits to
  `quality.json`, and `docs/DECISION_POLICY.md` lists them under "weakening a check". You can
  still `git commit --no-verify` yourself.
- **Husky or another hook manager.** The installer never overwrites a `pre-commit` hook that is
  not its own, and does nothing when `core.hooksPath` is set. It prints the one line to add —
  `bash "$(git rev-parse --show-toplevel)/scripts/hooks/git-pre-commit.sh"` — to your
  `.husky/pre-commit` (exit 3 = a foreign hook, exit 4 = `core.hooksPath`). The upgrade does
  not fail on either. `bash scripts/sprint/install-git-hooks.sh --check` reports the state.
- **See where you stand.** `node scripts/sprint/quality-check.mjs --all` lists every existing
  violation by rule (information only; it never gates).
- **Agents.** `docs/ENGINEERING_PRINCIPLES.md` has a short "Shape limits" section and smell
  rows; the sprint executor and PROTOCOL tell agents to fix the shape, never the threshold, and
  never to restructure a test or silence the tool to pass; the reviewer's correctness and
  single-pass lenses now also flag inheritance used for reuse and comments that narrate code;
  `/code-simplifier` stays inside the limits.

Upgrade: the file-level upgrade installs the scripts and `scripts/sprint/quality/` rule files
and merges the new call into your `gate.sh` without touching your gate commands. The
**v1.26.0 migration** does the rest: it writes `scripts/sprint/quality.json` for your stack
(a seeded file the engine would not create — Python/uv gets ruff, a Biome or ESLint repo gets
that tool, framework base classes are detected from your dependency manifests; an existing
`quality.json` is kept) and installs the git hook. To switch to a different tool, edit
`adapters` in `quality.json`.

## [1.25.0] - 2026-12-15

**Engineering principles and three quality skills from pstack, added unmodified.** Agents
and reviewers get seven short design principles to open when a situation fits, and you get
three user-invoked skills for repeated agent mistakes, change impact and benchmark claims.
The content is copied byte-for-byte from the MIT-licensed [pstack](https://github.com/cursor/plugins/tree/f99500f/pstack)
collection (commit `f99500f`); nothing in it is adapted, so it may refer to a few upstream
skills this template does not ship.

Changes:

- **`docs/principles/`** — seven one-page principles: test behavior not implementation,
  minimize reader load, model the domain, fix root causes, boundary discipline, migrate
  callers then delete legacy APIs, make operations idempotent. `docs/principles/README.md`
  is the cheap index (one line each, with "open it when"); read it first and open only the
  file whose trigger fits. `docs/ENGINEERING_PRINCIPLES.md` now links to them from its
  smell table and from the root-cause section, and `CLAUDE.md` / `GEMINI.md` list the index.
- **`/correct`, `/blast-radius`, `/benchmark-checklist`** — three skills for Claude Code
  (`.claude/skills/`) and Antigravity (`.agents/skills/`). They are user-invoked only
  (`disable-model-invocation: true`): they run when you type the command, never on their
  own. `/correct` hunts the mistakes agents keep repeating and makes each one impossible
  (architecture, then types, then a lint, then a test, docs last); `/blast-radius` finds
  what a change could break beyond the diff and proves the one safety fact by running
  code; `/benchmark-checklist` vets a performance number before you report it. They ship
  with `Skill(...)` entries in `.claude/settings.json` (your existing file keeps its other
  entries; the new ones are merged in).
- **Attribution.** `docs/principles/NOTICE.md` carries the MIT licence, the upstream
  commit and a sha256 per copied file. Do not edit the copies; a template test fails if
  one drifts, and the NOTICE says how to refresh from upstream.
- **Evidence levels.** An `Evidence:` line may now open with `[read]`, `[ran]`, `[reproduced]`
  or `[unproven]` to say how far a claim was proven. `close-check.mjs` counts them, prints an
  `EVIDENCE` summary line and lists every `[unproven]` item at land (`--json`:
  `evidence_levels`, `unproven`). Existing lines without a level stay valid.
- **Failing-first evidence.** Bug fixes and tested behaviours add
  `- Failing-first: <failing output or sha>` under their Evidence line, or `none — <why>` when
  no cheap honest test exists (prefer no test over a bad one). `close-check.mjs` counts both;
  empty ones draw a warning, and nothing becomes a new failure.
- **Reproduce-or-drop review findings.** Reviewers may attach `repro {command, expected}` to a
  code finding. `finding-verifier` now runs it in the sprint worktree (scratch files in a temp
  dir) and reports `method: ran|read`; a repro that doesn't show the failure refutes the
  finding. `review_record` lines and the run's review summary show how each finding was
  verified. On Antigravity the verifier's `commandExecutionPolicy` moves from `sandbox` to
  `auto` so it can run tests, matching the Claude Code verifier.
- **Sharper review lenses.** The tests lens applies the two-edit test, the correctness lens
  hunts bug-hiders and leftover old+new APIs, and the single-pass lens carries both in brief.
- **Executor discipline.** Executors read `docs/principles/`, choose the data structure before
  writing logic, name any principle that changed a decision in `### Outcome`, and add no gates
  above the brief's bar.
- **High-risk safety fact.** `risk: high` briefs state the one fact the change is safe because
  of, and its evidence level, in `## Production notes` (`- Safe because:`). The brief-auditor
  requires it for sprints it certifies from now on; `plan-check.mjs` only warns for existing
  briefs.
- **Learnings to enforcement.** A `RECURRING` learning now points to `/correct`: enforce it at
  the highest level that works and prove it fails on the past mistake, instead of adding
  another prose rule.

Upgrading: these are ordinary managed files, so `/template-upgrade` adds them like any
other new file; no migration, no seeded-file change, nothing to re-run.

## [1.24.0] - 2026-12-15

**An optional Orca + Linear layer: mirror the board to Linear, get questions pushed to you,
run waves on a schedule.** A repo that does not opt in changes in no way you can observe —
two conditional sentences in `ORCHESTRATION.md` and a few bytes of bootstrap and migration
plumbing are the whole footprint on lite and full installs.

Changes:

- **New `orca` tier** (`/bootstrap-project`, or `/bootstrap-project --upgrade` on a full
  repo; needs the `orca` CLI on PATH). It is the full tier plus `orca-overlay/`, so a repo
  on it upgrades with `/template-upgrade` like any other. Nothing about the sprint workflow
  changes: sprint files, directory-as-status, the main lock, claims and lints stay as they
  are, and nothing is ever written back into a sprint file.
- **`scripts/orca/linear-sync.mjs`** — a one-way mirror of *open* work into Linear.
  `sync` creates one issue per sprint in `backlog/` and `in-progress/` and one parent issue
  per unfinished proposal, titled `[<project>] S-NNN: <name>` (`P-NNN` for proposals) —
  that title is the only link, so a repo's issues are found by lookup, never by an id
  stored in git. State follows the directory; a sprint that lands or is rejected has its
  issue moved to Done / Canceled and is not touched again. `sync --dry-run` prints every
  write without making one. `count` warns when the workspace's non-archived issues pass a
  threshold (default 200 of the free plan's 250) and says closed issues must be
  auto-archived in Linear. `status` shows config, reachability and the mapping.
  Duplicate issues are the failure it is built against: it checks the bulk list, then a
  search by exact title prefix, then the issue its cache remembers, before it creates
  anything. A write Linear cannot confirm is retried once only when Linear hands back a
  write id, otherwise read back first.
- **`scripts/orca/escalate.mjs`** — when a sprint needs a human (`PARKED`, a reserved
  decision, an unresolved finding), posts one Linear comment with the question and options,
  adds the `needs-you` label if it exists, assigns the issue to you, and marks the Orca
  workspace unread. The same question is never posted twice; `--resolve` clears it. The
  orchestration protocol now says to run it first, when it exists.
- **`scripts/orca/ready-check.mjs`** — the precheck for a scheduled Orca automation: exit 0
  only when a certified, unblocked backlog sprint exists, nothing is in `in-progress/`, the
  primary checkout is clean and on main, and the sprint-main lock is free. Anything else
  skips the run at zero cost. `docs/sprints/ORCA.md` has the one-paste setup, including the
  unattended-wave prompt (it escalates every reserved question and never pushes code).
- **`scripts/hooks/orca-sync.mjs`** — a `PostToolUse` hook (Claude Code and Antigravity)
  that, after `start.sh`, `unstart.sh`, `merge-sprint.sh`, `reserve-wave.sh` or
  `push-main.sh`, starts a background sync and returns at once. It does nothing until
  `scripts/orca/config.json` names a Linear team, and its automatic runs never create the
  first issues — that first sync is yours, by hand.
- **Everything is best-effort.** No `orca` on PATH, Linear not connected, or a failed call
  prints one line to stderr and exits 0, so the sprint workflow never waits on or fails
  because of this layer (`--strict` is for diagnostics). Text read back from Linear is
  treated as data and never acted on.
- **Plumbing for the new tier.** Migrations and `migrations/README.md` now accept
  `TEMPLATE_TIER=orca` as full-plus; the `/template-upgrade` skills add an orca validation
  line; `bootstrap` offers the tier, installs it, and upgrades full → orca. The orca overlay
  carries its own copies of `.claude/settings.json` and `.agents/hooks.json` (yours are
  merged, never overwritten) — a template test keeps them equal to lite's plus the one hook.
- **Seeded file.** `scripts/orca/config.json` is copied once and never auto-merged; edit it
  freely (team key, state names, threshold). It is only present on the orca tier.

## [1.23.0] - 2026-12-15

**Cross-provider reviews are budgeted and survive a quota limit.** Your Gemini (or Claude)
plan has limited usage, and every review lens used to spend it; a quota error parked the
sprint with "review did not complete". Now only the passes that matter most go to the other
provider, and a quota limit is handled instead of stalling an unattended wave.

Changes:

- **Fewer cross-provider calls.** For code reviews the single pass and the `correctness`
  lens always run on the other provider; the `security` and `tests` lenses do only on a
  `critical` sprint, otherwise they run on your host provider in a fresh context. For
  proposal and plan panels only the first lens goes cross-provider; the rest run on the
  host. The rest of the panel (`finding-verifier`) is unchanged.
- **Quota and rate-limit errors are retried, stepped down, then fall back.** A
  cross-provider call that fails with a quota error is retried once after ~20 seconds, then
  run on the next smaller model of the same provider (for example `gemini-4-neon` to
  `gemini-4-hydrogen`), then run on the host provider in a fresh context. A `critical` sprint
  or one with `risk: high` never falls back: the review fails with the new exit code `5`
  (`reason: "quota"`), the lens is recorded as unreviewed, and the sprint parks for you. For
  design reviews pass `--no-host-fallback` for the same behaviour. Any other failure is still
  fail-closed, and `CROSS_REVIEW=off` still exits 4.
- **A degraded review is never silent.** Every review result now carries `reviewed_by`
  (provider, model, how it ran, and a `reason` of `budget`, `quota-step-down` or
  `quota-fallback` when it was not the planned cross-provider model). `sprint-flow` writes a
  `- Reviewed by:` line into the sprint's `review_record`, `design-review` returns it per
  lens, and the plain-text output's `reviewed-by` comment carries the reason.
- **Tuned in `scripts/sprint/routing.json` under the new `cross_review` key** (which lenses
  are always cross-provider, which tiers get every lens, design-panel slots, quota patterns,
  retries and wait, step-down, host fallback, and the tiers and risk that never fall back).
  `routing.json` is a normal merged file, not a seeded one, so the key arrives on upgrade; a
  repo whose copy lacks it (or the lite tier, which has no `routing.json`) gets the same
  defaults built into the script. No migration is needed.
- **New flags on `cross-review.mjs`:** `--risk <low|high>` (code reviews),
  `--panel-index <n>` (0-based lens position in a design panel) and `--no-host-fallback`.
  The workflows, agents and skills that call it pass them; `CROSS_REVIEW_QUOTA_WAIT=<seconds>`
  overrides the retry wait. Quota detection matches the failure text only (quota, rate limit,
  429, resource exhausted, usage limit, too many requests, limit reached); the list is
  configurable.
- **Docs.** `DECISION_POLICY.md` records the budget and quota fallback as a standing policy
  that excludes `critical` and `risk: high` sprints; PROTOCOL, ORCHESTRATION, the tier
  rubric, the reviewer agents and the `/proposal` and `/plan` skills no longer say every
  review pass runs cross-provider.

## [1.22.2] - 2026-12-15

**Cross-provider review fixes, and a stale line in the Claude sprint-executor.**

Changes:

- **The reviewer now gets the real sprint-file path.** `/sprint` workflows (Claude Code and
  Antigravity) passed `…/in-progress/S-NNN-*.md` to the reviewer inside quotes, so no shell
  expanded it and the reviewer was told to read a file literally named `S-NNN-*.md`. It could
  not check the diff against the sprint's acceptance criteria. `cross-review.mjs` now resolves
  the pattern itself when it matches exactly one file.
- **No more leaked temp folders.** Every successful `cross-review.mjs --json` run left a
  `cross-review-*` folder in your temp directory. They are now removed on exit. Existing ones
  are safe to delete.
- **The "past misses" check works when Claude does the reviewing.** On a review run from
  Antigravity, the reviewer was told to run `learnings.mjs` by absolute path, which the
  read-only Claude allowlist refused. The prompt now uses the relative form the allowlist
  permits.
- **`sprint-executor` (Claude): removed the leftover "reviewer child" line.** Train mode told
  the executor to "use the diff-base for your reviewer child" while duty 6 and Children say
  never to spawn a reviewer. Also tidied the duty 2 wording. No behaviour change.

## [1.22.1] - 2026-12-15

**`/template-upgrade` fixes: a run lock, and the new version renders itself.**

Changes:

- **One upgrade at a time.** `/template-upgrade` now takes a lock at preflight and releases
  it after finalize (`upgrade.mjs lock acquire | release | status | steal --force`). Before,
  running it in Claude Code and Antigravity at once let the second run render into the
  first run's work folder and then delete it mid-upgrade. A second run now stops and names
  the run holding the lock; `steal --force` is offered only when you confirm that run has
  ended.
- **Renders with the new version's engine.** From the render step on, the skill runs the
  fetched version's `upgrade.mjs`, not the installed one. An older engine does not know a
  newer version's special files: upgrading to v1.22.0 from v1.21.x or earlier installed
  `GEMINI.project-block.md` at the repo root as an ordinary file, and could leave
  `GEMINI.md` uncreated.
- **Migration `v1.22.1.sh` (both tiers)** cleans up repos that hit that: it removes a
  template-managed `GEMINI.project-block.md` and its manifest entry, and creates `GEMINI.md`
  from it when `GEMINI.md` is missing. A file you marked `ignored`, or one the manifest does
  not list, is left alone. If the upgrade plan lists `GEMINI.project-block.md` as removed,
  choose **delete**.

## [1.22.0] - 2026-12-15

**Dual-harness support (Claude Code + Google Antigravity) and cross-provider reviews.**
Every bootstrapped or upgraded repo now carries a complete Antigravity setup under
`.agents/` and `GEMINI.md` alongside the existing `.claude/` setup, and proposal, plan,
and sprint reviews automatically execute on a model from the opposite provider.

Changes:

- **Full Antigravity setup (`.agents/` + `GEMINI.md`), non-destructive.** Both `lite/` and
  `full-overlay/` now ship `.agents/agents/` (all 10 custom subagents), `.agents/skills/`
  (all 9 skills + full-tier `/sprint`), `.agents/workflows/` (Python `run_workflow` ports
  of `design_review.py`, `plan_flow.py`, and `sprint_flow.py`), `.agents/hooks.json`, and
  `GEMINI.project-block.md` (merged into `GEMINI.md`). Existing `.claude/` files stay
  intact.
- **Gemini 4 model peer routing.** `scripts/sprint/routing.json` adds a `providers` table
  mapping Claude classes to their Gemini 4 peers in Antigravity (`sonnet` →
  `gemini-4-hydrogen` / `flash`; `opus` / `fable` → `gemini-4-neon` / `pro`), preserving
  `low` / `medium` / `high` / `xhigh` effort levels from one shared table.
- **Cross-provider reviews (`scripts/sprint/cross-review.mjs`).** Proposal/plan
  `design-reviewer` panels and sprint/wave/train `reviewer` passes now run on **Gemini 4**
  (via `agy -p`) when invoked from Claude Code, and on **Claude** (via `claude -p`, with
  automatic fallback to `agy -p --model claude-...`) when invoked from Antigravity.
  `finding-verifier` and `brief-auditor` remain on the host provider for adversarial
  second-opinion verification. Fails closed (never silently self-reviews) if the alternate
  provider is unavailable; `CROSS_REVIEW=off` opts out explicitly.
- **Dual-harness guards, ledger paths, and upgrades.** `scripts/hooks/guard.mjs` and
  `agent-log.mjs` now accept both Claude Code and Antigravity hook payloads;
  `ledger-push.sh`, `push-main.sh`, `verify-ci.sh`, and `pre-push-gate.sh` treat
  `.agents/` as workflow bookkeeping alongside `.claude/`; `upgrade.mjs` adds
  `merge-gemini-block` and `merge-hooks`.

## [1.21.0] - 2026-12-11

**Sprints stay anchored to the proposal they serve.** Sprints that `/plan NNN` cuts stay
close to their proposal. Sprints written mid-course drift from it, and so do sprints that
collect many decisions. Sometimes the drift is large. One downstream repo shows the
pattern clearly:
- In its proposal-linked sprints since November, `/plan` sprints quoted the proposal's
  constraints verbatim 92% of the time. Other sprints did 61% of the time, and 12 had no
  constraints line at all.
- The worst drift came from decisions taken inside a sprint whose write-back was left to
  "the master at land" and never made. In one case, a reserved owner decision moved
  holdout data against the proposal's "the split is fixed before review" rule. In
  another, a sprint overrode a proposal decision under its own "D-C".

The causes were structural. Proposal fidelity was enforced once, at the `/plan`
breakdown, and never again:
- every follow-up, spin-out and reshape sprint went through `/sprint create`, which never
  read the proposal;
- certification checked the brief against the code, not the proposal;
- decision questions were framed without the proposal in view;
- answers that changed the proposal stayed in the sprint file;
- `coverage-ghost` failed any sprint linked to a proposal outside a breakdown, so the
  easy fix was to leave the link out.

Changes:

- **`/plan amend NNN "<gap>"`, the one door for a sprint the breakdown missed.** It reads
  the proposal, names the gap (Expected / Found / Why), and maps it to a Goal or the
  stage's `Delivers:` line. It runs the proposal lints: no Non-Goal, no rejected
  alternative, no later stage, no contradicted `D-n`, no waived constraint. It cuts the
  sprint as a breakdown would, with `proposal:`/`stage:`, the exact Source citation and
  verbatim constraints. Then it appends an `— amend` entry to the Plan record. A gap
  that maps to no Goal, or departs from the proposal, is reserved and goes to
  `/proposal NNN` first. Everything that used to call `/sprint create` mid-course now
  routes here when the work serves a proposal:
  - `/sprint create` step 0;
  - PROTOCOL's "spin out into a follow-up sprint";
  - ORCHESTRATION's post-wave follow-ups and wave-reshape foundation sprints;
  - the Phase 2 routing, now recut / amend / `/proposal`.
- **A fidelity check at certification.** It applies when `proposal:` is set.
  - `/sprint plan`'s readiness checklist (new item 9 lite / 10 full) checks that Binding
    constraints match the proposal verbatim, and that nothing in the brief contradicts
    the Direction, a Non-Goal or a `D-n`. It also checks every `D-n` newer than the old
    `plan_date`.
  - The `sprint-planner` does the same as duty 2, and returns `PROPOSAL_DRIFT`.
    `plan-flow` puts any drift to the user as a reserved question, in every autonomy
    mode, and never sends it to the arbiter.
  - The `brief-auditor` reads the proposal's Goals / Non-Goals, Constraints and
    Decisions, and blocks a brief that contradicts them. It now checks fidelity as well
    as executability, but still does not judge the design.
- **Decision questions show the proposal's position, and departures are reserved.** When
  a sprint cites a proposal, `/sprint plan`, PROTOCOL's tradeoff round and the planner
  label every option `consistent with D-n` or `departs from <section>`.
  `DECISION_POLICY.md`'s "Overturning the user" now names departures from the cited
  proposal explicitly.
- **Write-back.** A sprint decision can change what the proposal (or one of its detail
  files) says: a departure, a narrowed or widened Goal, a waived constraint. It is now
  recorded in both places in the same commit: `— proposal: D-n` on the sprint line, and
  `D-n … — source: S-NNN` in the register, with the proposal section edited to current
  truth. A wave or train executor cannot edit the proposal, so it writes
  `— proposal: pending` instead. Three catch nets follow:
  - sprint close (PROTOCOL Step 3.6, every proposal-linked sprint);
  - the wave and train master's proposal stage check, which now ends at `0 pending`;
  - `/proposal`'s gate flow, which reconciles before it decides.
- **`decisions.mjs --proposal NNN`.** It shows a proposal's register together with every
  decision in the sprints that serve it, including unlinked sprints that cite it. It
  prints `PENDING` for an unmade write-back and `DANGLING` for a `— proposal: D-n` naming
  an entry that does not exist. The summary line gains `; N pending; N dangling`, and
  `--json` gains `pending` and `dangling`.
- **`plan-check.mjs` rules.**
  - `constraints-missing` (FAIL): `proposal:` is set but Context has no filled
    `Binding constraints:` line. `— none` passes.
  - `proposal-unlinked` (WARN): the body cites `docs/proposals/NNN` while `proposal:`
    is null.
  - `coverage-ghost` now reads trailing `— amend` entries together with the breakdown
    or recut they follow. A recut resets the window.
- **Planner question ids are `Q-A`, `Q-B`, …** in the planner report, `plan-flow` and
  the wave decision round. `D-n` names belong to the proposal register.

**What to change:**
- Nothing by hand for sprints already done. Their files are never rewritten, and the new
  rules lint only backlog and in-progress sprints.
- A backlog sprint with `proposal:` set but no `Binding constraints:` line now fails
  `plan-check.mjs`. Add the line (copied from the proposal, or `— none`) when you next
  plan it.
- Run `node scripts/sprint/decisions.mjs --proposal NNN` on each active proposal once.
  Write back any sprint decision that changed what the proposal says. The gate flow will
  do it at the next gate if you don't.

## [1.20.0] - 2026-12-01

**Four gaps in the sprint tooling that let a check pass without checking.** One
downstream repo's two waves on 2026-12-01 hit all four: a sprint whose claims never
matched any file, three sprints re-run because their Close checklist could only say
"pending", an executor DONE let through while its record still failed, and README edits
from a land pause left uncommitted.

- **Quoted `touches:` entries now work.** `frontmatter.mjs` kept the quotes on quoted
  list items, in block lists (`  - "src/a.ts"`) and flow lists (`["src/a.ts"]`) alike,
  so the claim was `"src/a.ts"` with the quotes, matched no real path, and `claims.mjs
  check`, `start.sh` and `reserve-wave.sh` passed without comparing anything. Only
  `merge-sprint.sh land` caught it. Quoted items now read as the bare path. A claim that
  still holds a quote, bracket, comma or stray space is refused everywhere
  (`claims.mjs` exits 2; `covers` exits 4 and `land` exits 6). `plan-check.mjs` adds
  `touches-malformed` and `touches-unresolved`: it fails a bare name that is neither a
  token nor a root path, and warns about a path under a top-level folder that does not
  exist. Both rules are full tier only.
- **Doc-sync runs inside the sprint's run, and the executor ticks its rows.** In a
  wave, the `doc-sync` agent used to run only at land, after the executor's DONE gate had
  already demanded the `Docs synced` / `New docs registered` / `ADR check` rows. So
  executors wrote "pending", or looped through the arbiter. `sprint-flow.js` now runs
  execute → doc-sync → a second executor dispatch (the **close** stage) → review. In the
  close stage the executor makes the doc edits on its branch (NEEDS_CLAIM for a doc
  outside its `touches:`), drafts an ADR if one is needed, and ticks the three rows with
  the real outcomes. The executor's status schema gains a required `stage`
  (`execute | close | fix`). The run returns `doc_sync`, and you draft the main-owned docs
  from it. You no longer tick these rows at land.
- **`close-check.mjs --awaiting-doc-sync`** (both tiers) lints a record before its
  doc-sync pass: every rule applies, except that those three rows may still be
  unchecked. Without the flag, close-check now fails any row annotated `pending`,
  `awaiting`, `tbd` or `todo` (`checklist-pending`). A row carries its real outcome.
- **The executor DONE gate holds.** `guard.mjs` refused a failing DONE three times and
  then let it through. That bound existed because Manual criteria always fail
  close-check until you confirm them at close. Now a failing DONE is refused every time,
  and after three refusals the reason tells the executor to return BLOCKED.
  `manual-unconfirmed` is the one failure it lets pass, and `land` still enforces it. A
  DONE with no worktree, or whose sprint file cannot be found, is refused instead of
  ignored. The execute stage's DONE is linted with `--awaiting-doc-sync`.
- **`merge-sprint.sh finish` commits every edit you made at the land pause.** It staged
  only `docs/`, so README.md, AGENTS.md or a new ADR edited during the pause stayed
  uncommitted and blocked the next `prepare`. `land` now snapshots the untracked files,
  and `finish` commits every tracked edit in the primary checkout plus any file created
  since. This is safe because `prepare` found the checkout clean and the lock has been
  held since. The paths outside the ledger are listed in the completion commit's body.
- PROTOCOL (Phase 3 Steps 1–5, both tiers), ORCHESTRATION (Inside a run, Step 5, train
  T5/T6), the `sprint-executor` and `doc-sync` agents and `/sprint done` describe the new
  order.

**What to change:** nothing by hand. If a sprint is in flight when you upgrade, and its
Close rows say "pending", tick them with the real outcome before `land` (close-check now
refuses them). If you have a sprint-flow run in progress, let it finish on the old
script. A re-launched run uses the new phases.

## [1.19.0] - 2026-11-28

**The sprint ledger now scales to thousands of sprints.** In a repo with about 1,400
sprints, finished files moved twice (in-progress → `done/` → `done/archive/`, keeping the
newest 10 in `done/`), so every land shuffled an older file and broke the hand-written
INDEX links that then had to be relinked. INDEX.md had grown to 2 MB: a 1,300-row
hand-written Done table plus about 900 stacked `_Previously: Last updated_` lines.
ROADMAP.md graphed every sprint ever finished, almost 1 MB. New ids came from an agent
globbing five folders for the highest number.

- **A finished sprint has one permanent home: `docs/sprints/done/<bucket>/`**, one
  folder per hundred ids, zero-padded (S-001 → `done/0000-0099/`, S-1384 →
  `done/1300-1399/`). The path follows from the id alone, so links never rot. Archive
  rotation and the INDEX relinking in `merge-sprint.sh land` are gone; nothing else moves
  when a sprint lands. Lite closes the same way (PROTOCOL Phase 3 Step 4).
- **New `scripts/sprint/paths.mjs`** (both tiers) is the one place that knows where sprint
  files live: `next-id` (use it instead of globbing — `/sprint create` and `/plan` now
  do), `done-home S-NNN`, `find S-NNN`, `duplicates`. Every script that listed folders
  (`frontmatter.mjs`, `claims.mjs`, `regen.mjs`, `tiers.mjs`, `plan-check.mjs`,
  `decisions.mjs`, `learnings.mjs`) uses it. It still reads the old flat `done/` and
  `done/archive/`, so nothing breaks before the migration runs.
- **The Done ledger is generated.** A new frontmatter field, `summary:`, holds the
  sprint's one sentence (≤200 chars, double-quoted). `close-check.mjs` blocks a close
  without it (`summary-field`). New `scripts/sprint/ledger.mjs` writes INDEX.md's
  `recent-done` block (the 20 newest, with links to the ledgers) and one
  `done/<bucket>/LEDGER.md` per hundred sprints. The full tier's `regen.mjs` runs it; lite
  runs it at close. Nobody writes Done rows by hand any more. (`outcome:` stays what it
  was: the wave run's tier telemetry for `tiers.mjs`.)
- **The INDEX and ROADMAP headers are one line again.** `ledger.mjs --check` and
  `regen.mjs --check` fail on a second `_Last updated` line or any `_Previously` line in
  either file, on two files holding one sprint number, and on a finished sprint outside its
  bucket. `plan-check.mjs` gains
  `duplicate-id`.
- **ROADMAP shows open work.** The graph and critical path now cover the sprints not yet
  done plus the done sprints they directly depend on, not the whole history.
- **`check-ledger-links.mjs`** now rewrites any leftover `done/X` / `done/archive/X` link
  in INDEX.md and TODOS.md to the bucket path, and `regen --check` checks both files.
- `frontmatter.mjs` now reads a quoted value whole, so `summary: "… (TODOS #12)"` keeps
  its `#12`, and `set` always quotes `summary`.

**What to change:** nothing by hand — the `v1.19.0` migration (both tiers) does it during
`/template-upgrade`. It `git mv`s every file in `done/` and `done/archive/` into its
bucket, seeds `summary:` from each sprint's existing INDEX Done row (or the first sentence
of its `### Outcome`), rewrites `done/…` and `done/archive/…` references across `docs/`,
`CLAUDE.md` and `README.md`, replaces INDEX.md's hand-written Done table with the
generated block, moves the stacked header lines of INDEX.md and ROADMAP.md verbatim to
`docs/sprints/INDEX-HISTORY.md` / `ROADMAP-HISTORY.md`, regenerates, and stages it all for
the upgrade commit. Other INDEX and ROADMAP sections are left alone. Expect one large
rename commit in a big repo: on a copy of a 1,400-sprint repo it moved 1,327 files into 15
folders, seeded 1,306 summaries, rewrote 1,906 references in 76 seconds, and INDEX.md went
from 2.1 MB to 20 KB. From
then on: write `summary:` with `### Outcome`, and overwrite the one `_Last updated` line
instead of stacking a new one.

## [1.18.0] - 2026-11-26

**Proposals are now built to live as long as the feature does.** Proposals had become
project documents: across three downstream repos the median ran from about 230 to over
500 lines and the largest passed 2,000, with status lines up to 2,200 characters, the owner's decisions parked in
improvised lists above `## Problem`, stage specs buried under dated "Amended" blocks, and
appended plan records making up about a seventh of the text. The format was compared with
Kubernetes KEPs, Rust RFCs and project goals, PEPs, Google design docs, Spec Kit, Kiro,
OpenSpec, BMAD and Anthropic's guidance on long documents. The new shape gives each kind
of fact one home, split by how fast it changes.

- **State moves to a header block.** A new proposal opens with `---` frontmatter:
  `status` (one word: `draft | active | delivered | stopped | rejected | parked`), `rigor`,
  `created`, `closed`, a `status_note` of at most 120 characters, and `supersedes` /
  `superseded_by` / `blocked_by`. The free-text `**Status**:` line is gone from new files.
- **`## Summary` comes first** (about 12 lines: problem, direction, appetite, success
  signal), and staged proposals get one **`## Status` table** (stage, outcome, gate
  question, state). The table is the only place stage state is written; the per-stage
  `- Status:` bullet is gone from new files. The state grammar itself is unchanged.
- **The chosen design is `## Direction`.** It is no longer filed as "Alternative A —
  Recommended"; the approaches passed over become `## Alternatives considered`.
- **One numbered `## Decisions` register replaces `## Decision log`**, and it now holds
  your own decisions too — the direction is `D-1`, every gate gets an entry — so later
  text can cite `D-7` and a reversal can name what it replaces. `decisions.mjs` reads the
  `D-n` prefix, wrapped entries, `— changes:` / `— supersedes:`, and `owner` as `user`.
- **The body is current truth.** When a gate or correction changes the design, the
  section is rewritten to say what is true now and a `D-n` line records what changed and
  why. "Amended <date>" blocks are out; the lint warns when it finds one under Stages.
- **Only the next stage is specified.** Later stages are rows in the Status table until
  the gate in front of them is decided; the gate flow then writes the stage's block from
  the evidence that landed. `/plan` refuses to plan a stage that is still a sketch, and
  `proposal-check.mjs` fails a planned or delivered stage that has no block.
- **History moves out, for large proposals.** Staged and critical proposals get a folder
  `docs/proposals/NNN-title/` with an append-only `record.md` (`## Review record`,
  `## Plan record`, and a new `## Gate record`), plus room for long supporting detail.
  Every writer follows one rule: if `record.md` exists, append there; otherwise append to
  the proposal as before. Small proposals stay a single file. `proposal-check.mjs`,
  `plan-check.mjs --record` and the pre-push gate all find the folder from the proposal's
  own path, and a change to a file in the folder lints the proposal it belongs to.
- **Size budgets, as warnings only.** `proposal-check.mjs` prints `WARN size-core` past
  400 lines, `size-summary` past 15 and `size-decision` past 3. They never change the exit
  code. No source gave a tested threshold, so treat the numbers as guardrails to tune.
- **`/proposal NNN restructure` converts an older proposal, only when you ask.** Two
  commits: a verbatim move of the records to `record.md`, then the reshaped body (header,
  numbered decisions, Status table, amendments folded into current-truth stage text,
  Direction, Summary), shown to you before it lands. Nothing converts automatically.
- **New lint rules for the new shape:** `frontmatter-invalid`, `status-invalid`,
  `status-note-too-long`, `ref-malformed`, `header-duplicated`, `decisions-malformed`,
  `stage-table-invalid`, `stage-block-missing`; `--json` gains `shape` (`v2 | v1 | legacy`).

**What to change:** nothing in existing proposals. A proposal with a `**Rigor**:` line is
linted by exactly the rules it was linted by before, and one without is still treated as
imported — this was checked against 61 real proposals, which lint identically before and
after. `/plan`, sprint close and the wave/train close all write status and stage state
where each proposal keeps it. New proposals get the new shape. If you edited
`PROPOSAL_TEMPLATE.md` locally, expect a three-way merge conflict: it is a whole-file
rewrite, so take the new file and re-apply your additions — and resolve it before running
the lint, which reads that template to know which `{…}` strings are placeholders. If your
own tooling greps `**Status**:` or `## Decision log`, new proposals will not match; read
the header's `status:` key and `## Decisions` instead.

Edited managed files: PROPOSAL_TEMPLATE.md, the proposals README, review-lenses.md,
DECISION_POLICY.md, the proposal and plan skills, design-reviewer, arbiter, both PROTOCOLs,
ORCHESTRATION.md, proposal-check.mjs, plan-check.mjs, decisions.mjs and pre-push-gate.sh.
No new managed files and no migration.

## [1.17.0] - 2026-11-26

**The sprint template now says why, proves the goal end to end, and names each file
once.** The template was benchmarked against Claude Code plan mode, OpenAI ExecPlans,
GitHub Spec Kit, Kiro specs, HumanLayer and BMAD. Its rigor already led; its shape did not.
New sprint files open with the reason for the work, carry one place to prove the whole goal,
and drop about 40% of the skeleton.

- **New `docs/sprints/sprint-file-guide.md`.** The template is now 176 lines instead of
  298, because 111 lines of HTML instructions moved into this guide. Each section keeps a
  one-line `<!-- guide: §X -->` pointer, and `/plan` and `/sprint create` delete those
  pointers from the files they generate. Your sprint files stop carrying the template's
  instructions around.
- **`## Context` opens with `- Why:`**: the problem, what prompted it, and what the user can
  do afterwards. It also gains `- Prerequisites:`, which replaces the old
  `## Dependencies` section (that section only restated `depends_on`).
- **`## Testing` is replaced by `## Verification`.** It keeps the test-pattern line and
  adds **End-to-end** criteria that prove the frontmatter `goal:` with all the deliverables
  together. They use the Automated/Manual and Evidence grammar, and **`close-check.mjs`
  now lints criteria under `## Verification`**, so a sprint whose parts pass but whose goal
  doesn't cannot land. The RED/GREEN checkboxes are gone. Test-first was always a PROTOCOL
  Phase 2 rule, and nothing ever checked those boxes.
- **Files are named once, in each deliverable's `Files:`.** The Technical Details
  New/Modified/Deleted tables are removed (`touches:` is derived from `Files:`). Technical
  Details is now optional: Schema / Data-Model Changes and Design notes.
- **Sections reordered for top-down reading:** Context → Open Questions → Pre-Sprint
  Decisions → Scope → … → Production notes. Binding decisions now come before the work.
  Scripts find headings by title, so nothing breaks.
- **New `## Execution Notes`** (`- YYYY-MM-DD [plan|exec]: <finding>`). It replaces the
  planner's lint-invisible `<!-- PLAN NOTES -->` comment and gives executor drift notes a
  defined home. The square brackets keep these lines out of `decisions.mjs`.
- **The brief is fixed once `plan_date` is set.** A line above Execution Notes, mirrored in
  both PROTOCOLs and the sprint-executor, says execution writes only checkboxes, Evidence,
  in-flight decisions, Execution Notes and the Completion Log. A wrong brief becomes a
  Deviation or PLAN_GAP, never a reworded criterion.
- **Fix: `close-check.mjs` passed a file with no `### Deliverables` heading** as 0/0
  criteria. It now fails `deliverables-missing` (exit 5); a pre-1.10 legacy file gets a
  warning instead.
- **Template placeholders are now `{…}`**, so `plan-check.mjs` flags any left in a planned
  brief, the same way it already treated the Production-notes placeholders.

**What to change:** nothing in existing sprint files. Backlog, in-progress and done files
keep their old sections (`## Testing`, file tables, `## Dependencies`, PLAN NOTES), and
every reader accepts both shapes. New sprints get the new shape. If you edited
`SPRINT_TEMPLATE.md` locally, expect a three-way merge conflict there. Keep your additions
and take the new section order. If any of your own tooling greps `## Testing` or the
`<!-- PLAN NOTES -->` block, point it at `## Verification` and `## Execution Notes`.

Edited managed files: SPRINT_TEMPLATE.md, the new sprint-file-guide.md, close-check.mjs,
both PROTOCOLs, ORCHESTRATION.md, both sprint skills, the plan skill, sprint-planner,
sprint-executor, brief-auditor, and the CLAUDE.md project block (one new entry-point line).

## [1.16.1] - 2026-11-17

**Fix (full tier): two members of one parallel wave could both run with overlapping file
claims.** `start.sh --wave W-…` told the claims check to skip every sprint in the same wave.
That exemption was added in v1.3.1 for serial trains, whose cars run one at a time on one
branch, but it also applied to parallel `/sprint wave` members, which run at the same time.
So if the wave's planning pass widened one member's `touches:` into a sibling's files, the
start-time re-check (documented as authoritative) let it through and both executors edited
the same files. A parallel wave's members are now checked against each other like any other
claim holder.

- **Trains now say so with `--train`.** `start.sh S-NNN --wave W-<id> --train` and
  `reserve-wave.sh --train S-A … S-N` exempt only your own train's cars. In-flight sprints
  and other waves' reservations still block a train. `claims.mjs check` takes the same
  `--train W-<id>`; its `--wave` flag is still accepted but no longer exempts anything.
- **Trains with overlapping cars can now be reserved.** Before, `reserve-wave.sh` required
  every member to be disjoint, so a chain whose `touches:` overlap (the case
  ORCHESTRATION.md says trains are for) could not be reserved at all. With `--train` it can.
- **What to change:** if you run `/sprint train` from your own notes or scripts, add
  `--train` to its `reserve-wave.sh` and `start.sh` calls (ORCHESTRATION.md T2/T4/T5 and
  the sprint skill already do). A train call that misses it fails with exit 2 on the first
  overlapping car. It never lets an overlap through silently.

All edited files are managed (`claims.mjs`, `start.sh`, `reserve-wave.sh`, ORCHESTRATION.md,
the sprint skill), so `/template-upgrade`'s three-way merge applies them. No migrations.

## [1.16.0] - 2026-11-12

**Risk no longer sets the tier, and the expensive tiers have to be earned.** Since v1.14.0
nearly every sprint came out `complex` or `critical`, so the stronger model executed almost
everything. In ai-todo, 10 of 11 tiered sprints were above `standard`. The cause was the
rubric, not the planner: `risk: high` was itself a `complex` signal, any `complex` signal
on a high-risk sprint made it `critical`, and a sprint is high-risk as soon as another
sprint consumes its `Produces`. On top of that, "unsure → the higher tier" was the rule
everywhere and nothing ever questioned a high tier. No migrations.

- **`risk: high` is not a tier signal.** Removed from the `complex` list, and "a complex
  signal on a risk-high surface" removed from the `critical` list
  (`docs/sprints/tier-rubric.md`). Risk still buys what exposure calls for: the three-lens
  deep review and mandatory Production notes. A sprint that follows an existing pattern and
  adds a `Produces` is high-risk **and** `standard`. `/plan`'s provisional tier is
  `complex` only for a new boundary, abstraction or cross-module change.
- **`standard` is the default; unsure means `standard`.** `complex` and `critical` need a
  signal from the rubric's lists that the brief itself shows. A sprint wrongly left at
  `standard` costs one cheaper run before `ESCALATE` lifts it, and its reviewer is on the
  stronger model either way. `routine` is unchanged: every checklist item, or `standard`.
- **High tiers are checked like `routine` is.**
  - `plan-check.mjs`: `tier-unreasoned` (a `complex` or `critical` tier with no
    `tier_reason:`) is now a failure, not a warning. A sprint that fails it cannot be
    certified until it names its signal or drops to `standard`.
  - `brief-auditor`: checks that the signal named in `tier_reason` is a rubric signal and
    is visible in the brief; an unsupported tier is a blocking item, so the existing
    repair round sends it back to the planner. The cold read now happens before the tier
    is final, which is also when the "three or more assumptions" signal can be applied.
  - `sprint-planner` may now lower `/plan`'s provisional tier (the `/sprint plan` skill
    already could).
- **Cheaper review** (`scripts/sprint/routing.json`, full tier):
  - `reviewer.complex` is `opus / high` (was `xhigh`). Extra-high effort is kept for
    `critical`.
  - New `reviewer_lens.tests`: in the three-lens review of a `risk: high` sprint, the tests
    lens runs on `sonnet / high` on every tier except `critical`. Correctness and security
    stay on the tier's reviewer. Delete the entry to put every lens back on it.
- **`tiers.mjs` questions a top tier sooner.** `OVER?` fires for `complex` / `critical`
  once the tier has 4 sprints with none escalated and none strained (was 8, and a single
  confirmed finding used to withdraw it).

**Upgrading.**
- If you edited `routing.json`, the three-way merge keeps your values; check that
  `reviewer.complex` and `reviewer_lens` came out as you want them.
- Sprints already certified keep their tier. Backlog sprints carrying `/plan`'s old
  provisional `tier: complex` with `tier_reason: null` will fail `tier-unreasoned` the next
  time they are linted — `/sprint plan` (or the wave's planning pass) re-assigns the tier
  and writes the reason. To re-tier a certified backlog sprint, run `/sprint plan` on it.
- Expect fewer `complex` sprints and a few more `ESCALATE`s. `node scripts/sprint/tiers.mjs`
  shows `UNDER standard` if `standard` is now being given work that is too hard.

## [1.15.1] - 2026-11-12

**Shipped scripts are Biome-clean.** Before this release, a repo in link mode whose worktree
gate lints the whole tree (`biome check .`) had **every** sprint gate go red after
upgrading, before a sprint wrote a line. The errors were in template-owned scripts, not
sprint code. Found in ai-todo: a wave's first dispatch of 4 executors all returned
`PLAN_GAP` on 19 Biome errors in `scripts/`, right after the v1.11.0 → v1.14.0 upgrade.
The primary gate stayed green because it never lints root `scripts/`, and
`/template-upgrade` never ran either gate. No migrations, and no behaviour change in any
script.

- **25 lint errors fixed, behaviour unchanged.** The rewrites are the same ones ai-todo made
  in its own fix, so if you already patched these files the three-way merge is clean:
  - `useTemplate`, `useNumberNamespace`, `useOptionalChain`, `useConst`,
    `noUnusedTemplateLiteral`, `useNumericSeparators`.
  - `noAssignInExpressions`: `x ??= …; const t = x`, `for (let m = RE.exec(l); m; m = RE.exec(l))`,
    and `const st = {…}; stats[t] = st`.
  - Two reasoned `biome-ignore`s. `useForOf` on argv loops that consume a flag's value
    with `++i`, and `noDelete` in `upgrade.mjs merge-settings`, where the merged `hooks`
    key must be absent, not `undefined`.

  Changed scripts: `scripts/hooks/agent-log.mjs`, `scripts/hooks/guard.mjs`,
  `scripts/sprint/close-check.mjs`, `scripts/sprint/decisions.mjs`,
  `scripts/sprint/plan-check.mjs`, `scripts/sprint/proposal-check.mjs`,
  `scripts/template/upgrade.mjs`, and, in the full tier only, `scripts/sprint/agents.mjs`,
  `scripts/sprint/claims.mjs` and `scripts/sprint/tiers.mjs`.
- **The rule set.** Ultracite's `core` preset on Biome 2.4.x, with the stylistic rules a Biome
  downstream turns off (block statements, nested ternaries, top-level regex,
  cognitive complexity, import sorting, …). Clean under it means clean under Biome's
  `recommended` too. **Formatting is not enforced.** Reformatting would rewrite about
  2,800 lines and turn your next upgrade into merge conflicts in every script you have
  touched. If your formatter covers `scripts/`, expect format-only diffs there.
  `.claude/workflows/*.js` is not linted: those files run in the Workflow runtime
  (top-level `return`, injected globals) and do not parse as modules. Exclude them in your
  Biome config if it reaches `.claude/`.
- **`/template-upgrade` Step 11 now runs your gates.** After apply it runs
  `bash scripts/sprint/gate.sh` in the primary checkout. In link mode it also runs the
  rendered worktree gate commands from the repo root, because those are the commands that
  went red here. A failure in a file the upgrade touched is an upgrade bug, to fix before the
  commit is offered. A failure only in files the upgrade did not touch is reported as
  pre-existing.
- **Template side, invisible to you:** a new `tests/test-lint.sh` in `tests/run.sh`. It
  pins Biome 2.4.15 and ultracite 7.7.0 in `package.json` and fails, rather than skips,
  when the tooling is missing. Later template releases can't regress this.

## [1.15.0] - 2026-11-12

*Drafted as a 1.11.0 (PR #12, 2026-10-01) and released on top of 1.14.0. It composes with
1.12–1.14: the subagent lifecycle guard also refuses `ledger-push.sh`; batch landing
(1.13) runs `worktree-link.sh setup` on `assemble-train.sh`'s integration worktree before
the gate and `teardown` before any worktree is removed; P3 uses `push-main.sh --expect`
and `verify-ci.sh`; `claims.mjs add` and `reserve-wave.sh` (including `--add`) push through
`ledger-push.sh`.*

**Push safety, fail-closed CI verification, and an opt-in shared-install worktree mode**,
backported from a month of production wave use in ai-todo (the repo this template was
extracted from). The common thread: local `main` is shared by every session in a checkout,
and the 1.10.0 scripts pushed whatever it held. Measured downstream: a wave-start reservation
push carried 26 of another wave's held code commits past that wave's deploy gate; three
earlier pushes did the same because `push-main.sh` only reported what it had pushed
*afterwards*; and a code push read "all green" after 91 s because the CI check counted a
run that had not started yet as "not applicable". No migrations. New per-project config
files are **seeded**, which `/template-upgrade` never adds — see Upgrade notes.

- **`push-main.sh` classifies before it pushes (full).** The unpushed range is grouped by
  the sprint id in each commit subject (`S-NNN: …`, `<type>(S-NNN): …`,
  `<type>(S-NNN)!: …`, `sprint: <verb> S-NNN …`; anything else is `(unattributed)`) and each
  group is printed as doc-only or code. New `--expect <ids>`: a code group you didn't list is
  FOREIGN and the push is **refused with exit 2** (nothing pushed, nothing committed), with
  the `--allow-foreign` re-run command printed for after the user confirms. Every workflow
  call site (solo close, wave P2/P3, train checkpoints, abandon) now passes `--expect`.
  Without the flag it classifies and pushes as before; an empty `--expect ""` (an unset
  variable) is an error (exit 1), never a silent bypass, and an unreachable origin is exit 1
  rather than "no remote branch yet". After a code-bearing push it prints
  the exact `verify-ci.sh <sha> --base <old>` command to run.
- **`push-main.sh` skip-CI guard fixed.** The empty "force CI" commit it adds when a
  `[skip ci]` HEAD would hide a code push was written to *whatever branch was checked out*,
  not `main`. It is now built with `commit-tree` + `update-ref` on `main`, and runs only after
  the `--expect` check passes (a refused push no longer leaves a stray `ci:` commit).
- **New `ledger-push.sh` — bookkeeping pushes are ledger-only or nothing (full).**
  `start.sh`, `unstart.sh`, `reserve-wave.sh` and `claims.mjs add` no longer run a raw
  `git push`. If any unpushed commit touches a path outside `docs/`/`.claude/` (merges diffed
  against their first parent), nothing is pushed, the code-bearing commits are listed with
  the `push-main.sh --expect <their ids>` their owner settles with, and the caller exits
  **3 — "committed locally, push withheld"**. Exit 3 is not a failure (the transaction
  committed; create the worktree / proceed with the wave), and is distinct from exit 2
  (rolled back). A self-test sentinel fails if any sprint script other than `push-main.sh`
  and `ledger-push.sh` contains a raw `push origin`.
- **`merge-sprint.sh finish` never pushes, in any mode (full).** Solo `finish` used to push
  all of local `main` by default. The deferral line now names
  `push-main.sh --expect <roster>`; `--no-push` is still accepted (no-op for `finish`; it
  still skips `prepare`'s pull). New `merge-sprint.sh --self-test`.
- **`merge-sprint.sh land` train-mode stamping fixed.** With `--sprints S-A,S-B`, every
  member's `### Commits` was stamped with the *last* member's commits (and an
  `--allow-incomplete` note landed in the wrong file) — a stale loop variable.
- **New `verify-ci.sh` — CI verification that fails closed (full).**
  `verify-ci.sh <sha> --base <pre-push origin tip>` waits for each required workflow listed
  in the new seeded `scripts/sprint/ci-gates.json` (`workflows: [{name, file}]`, optional
  `deployEnvironment` checked through GitHub's deployments API, `timeoutSeconds`,
  `graceSeconds`). Exit **0** green or provably not triggered (it reads each workflow's
  `on.push.paths` at the pushed SHA and diffs against `--base`); **1** red; **2 not
  verifiable — never green**: an expected run that never appeared within the grace period, a
  `gh` error, cancelled, timeout, or missing config. Omitting `--base` makes every gate
  expected. `SKIP_CI_VERIFY=1` now requires `SKIP_CI_VERIFY_REASON`. PROTOCOL Phase 3 Step 6
  (full) calls it instead of an ad-hoc `gh run list`; the lite Step 6 gains the same
  fail-closed rule in prose.
- **Claims: unknown tokens fail loud; reserved sprints keep Wave 1 (full).** A token-shaped
  claim (`word` / `word:word`) that is neither in `claims-tokens.json` nor an existing
  root file/dir used to become an exact-path claim that overlapped nothing; `claims.mjs
  check`/`add`/`waves` — and therefore `start.sh`/`reserve-wave.sh` — now exit 2 naming it
  (and say so when `claims-tokens.json` is missing). `regen.mjs` reports it with exit 2
  instead of a stack trace. `claims.mjs waves` now pins in-progress and wave-reserved
  sprints to Wave 1 instead of letting a lower-id backlog sprint displace them (which
  advertised starts `start.sh` would refuse). The CLI also works when invoked through a
  symlinked path (macOS `/var` vs `/private/var`).
- **New `check-ledger-links.mjs` (full).** Relinks INDEX `(done/…)` links orphaned by archive
  rotation; `--check` (also run by `regen.mjs --check`) flags unresolved links and duplicate
  TODOS ids. Exit 2 while issues remain.
- **Worktree setup is a script; optional shared-install "link mode" (full).** New
  `worktree-link.sh setup|teardown <worktree>` driven by the seeded
  `scripts/sprint/worktree-links.json`. Default **install mode** (`links: []`): setup copies
  the listed `envFiles` (replacing "copy `.env` — match whatever the project uses") and you
  install as before. **Link mode** (for large monorepos): every worktree symlinks the primary
  checkout's dependency dirs; setup parks a worktree's own real install aside so there is one
  store, keeps `keepIfReal` generated dirs, refuses foreign links; teardown restores and
  exits 1 if any primary link still points into the worktree — run it before
  `git worktree remove`. New `worktree-guard.sh` detects any linked worktree; two new
  placeholders, `{{WORKTREE_GATE_COMMANDS}}` / `{{WORKTREE_PREPUSH_GATE_COMMANDS}}`, give
  `gate.sh` / `pre-push-gate.sh` a reduced, package-manager-free gate inside a linked
  worktree. Blank (the default, and always in lite) = the normal gate everywhere — except
  that in link mode a blank reduced command makes the gate **fail** inside a linked worktree
  rather than run the package manager there. Setup/teardown refuse overlapping `links`
  entries and any path whose parent resolves outside the worktree.
- **`start.sh` / `unstart.sh` SIGPIPE false-FATAL fixed.** `git show … | grep -q` under
  `pipefail` reported a failed frontmatter check on sprint files larger than a pipe buffer.
- **`close-check.mjs` (lite + full):** a Manual criterion's `confirmed` now matches
  case-insensitively (`Confirmed`, `CONFIRMED`).
- **Executor reviewer child runs in the foreground.** `sprint-executor` and the
  ORCHESTRATION dispatch prompt now require `run_in_background: false` for the pre-completion
  `reviewer` child: a background child that finishes after the executor's turn ends reports
  to the orchestrator, and the sprint stalls.
- **Docs (full):** a "Worktree toolchain" subsection (install vs link mode rules); PROTOCOL
  Step 3.8 — if a sprint touches the end-to-end suite, run it before the code-bearing push
  and record pass/fail/skip *counts*, not the exit code; ORCHESTRATION Step 6 "wave-end
  checks on merged `main`" (repo-wide guard tests and the e2e suite run once there before
  P3 — a sprint worktree cannot see a sibling's files); failure-handling rows for exit 3 and
  FOREIGN exit 2.
- **Tests:** new `test-push-main.sh`, `test-ledger-push.sh`, `test-merge-sprint-finish.sh`,
  `test-merge-sprint-train-land.sh`, `test-verify-ci.sh` (skips without `jq`),
  `test-claims.mjs`, `test-check-ledger-links.sh`, `test-worktree-guard.sh`,
  `test-worktree-link.sh`; `test-close-check.mjs` gains the case-insensitive case. Each new
  script also has a `--self-test`.

**Upgrade notes.**
- Expect three-way conflicts in `push-main.sh`, `merge-sprint.sh`, `start.sh`, `unstart.sh`,
  `reserve-wave.sh`, `claims.mjs`, `gate.sh` and `pre-push-gate.sh` if you customized them.
  Keep the template's push paths: any remaining raw `git push origin` fails the ledger-push
  sentinel.
- `/template-upgrade` will prompt for the two new worktree-gate placeholders — answer blank
  unless you use link mode.
- **Create the seeded configs by hand** (upgrades never add seeded files):
  `scripts/sprint/ci-gates.json` — e.g.
  `{"workflows": [{"name": "CI", "file": "ci.yml"}], "deployEnvironment": null,
  "timeoutSeconds": 1800, "graceSeconds": 300}` — without it `verify-ci.sh` exits 2
  ("not configured"); and `scripts/sprint/worktree-links.json` —
  `{"links": [], "envFiles": [".env"], "keepIfReal": [], "scanExclude": []}` (it is optional;
  missing = install mode with no env files copied).
- `verify-ci.sh` needs `gh` (authenticated) and `jq`; `worktree-link.sh` needs `node`.
- **Audit `touches:` after upgrading:** a backlog or in-progress sprint whose `touches:`
  names a bare token that is not in `claims-tokens.json` (and not a root file/dir) now makes
  `regen.mjs`, `claims.mjs waves` and `start.sh` exit 2. Run `node scripts/sprint/claims.mjs
  waves` once; define the token or fix the claim it names.
- Commits made directly on `main` to fix a red wave/train push must carry the sprint id
  (`fix(S-NNN): …`) — `push-main.sh --expect` treats an untagged code commit as foreign.
- Update any project-local docs or scripts that call `merge-sprint.sh finish` expecting a
  push, or `push-main.sh` without `--expect`.

## [1.14.0] - 2026-11-12

**Model and effort follow the difficulty of the work.** Until now a sprint was `standard`
or `complex` by proxy — story points, risk — every executor ran at the same reasoning
effort, reviewers ran at one fixed setting, and nothing recorded whether the choice had
been right. Tiers are now four, each fixes model *and* effort for both the executor and
its reviewers, the planner assigns them from the code with a recorded reason, and every
landed sprint feeds a calibration view. No migrations: existing sprint files keep working
(`standard` and `complex` mean what they meant; a missing tier is `standard`).

- **Four tiers** (`docs/sprints/tier-rubric.md`, new, both tiers): `routine` (mechanical —
  repeats an existing pattern), `standard`, `complex` (design under constraints, subtle
  state, cross-module), `critical` (hard *and* unforgiving). The tier is about difficulty;
  `risk:` (what is exposed) and `story_points` (size) are separate questions, and story
  points no longer set the tier.
- **Routing per tier** (full: `scripts/sprint/routing.json`): executor — routine
  sonnet/medium, standard sonnet/high, complex opus/high, critical opus/xhigh; reviewer —
  routine sonnet/high, standard opus/high, complex and critical opus/xhigh. A reviewer is
  never weaker than the executor it reviews, and an escalated sprint is reviewed at the
  tier it *finished* on. The escalation ladder now has four rungs, climbed one per
  ESCALATE.
- **The planner assigns the tier, at certification** (`/sprint plan`, the `sprint-planner`
  agent). It has just read the code the sprint touches; `/plan`'s tier is provisional and
  is only ever `standard` or `complex`. The planner writes `tier:` and a one-line
  `tier_reason:` (new frontmatter key) and may lower a provisional tier when the code shows
  the work is simpler — with the reason on the record.
- **Asymmetric by design.** Going *down* to `routine` requires every criterion on a
  checklist: an existing pattern cited as `file:line` and followed, no new interface,
  `risk: low`, no open question, no schema/concurrency/caching/auth/trust-boundary work,
  ≤ 5 files, ≤ 3 points. `plan-check.mjs` enforces the ones a lint can see (new rule
  `tier-unjustified`), and the `brief-auditor` — which has not seen the planner's
  reasoning — checks the claim against the code and blocks a `routine` that does not
  hold. Going *up* needs one signal. Unsure means the higher tier. After a sprint starts,
  its tier only rises.
- **Outcome tracking** (full). Each `sprint-flow` run returns an `outcome` line —
  `assigned=… final=… runs=… escalations=… arbiter=… fix_rounds=… findings=confirmed/raised`
  — which the orchestrator writes into the done-file's frontmatter at land.
  **`scripts/sprint/tiers.mjs`** (new) aggregates them per assigned tier and flags `UNDER`
  (≥ 25% of a tier's sprints escalated), `STRAINED` (≥ 40% needed two fix rounds, a
  re-launch, or had ≥ 2 confirmed findings) and `OVER?` (a top tier that has run clean for
  8+ sprints). Nothing is flagged below 4 sprints. `/sprint board` shows it, and the wave
  close relays its flags to you — changing the rubric or the table is your call.
- **Upgrade notes.**
  - `routing.json` changes shape: `roles.reviewer` is now a table by tier, and
    `roles.executor` and `escalation` gain `routine` and `critical`. If you edited the
    file, the upgrade three-way-merges it; `sprint-flow` also accepts the old shape (one
    reviewer entry; a `critical` sprint then starts at the top of the old ladder, a
    `routine` one runs as `standard`) so a half-merged file degrades safely rather than
    cheaply.
  - **Cost moves in both directions.** Mechanical sprints get cheaper (medium effort, and a
    Sonnet reviewer); `complex` sprints get a more expensive review (Opus at extra-high);
    `critical` is new and is the most expensive setting. Nothing becomes `routine` unless
    a planner assigns it and the lint and the cold reader agree.
  - Briefs certified before this release have no `tier_reason:`. That is a warning for
    `complex`, never a failure; re-certifying a sprint (`/sprint plan`) assigns its tier
    under the new rubric.
  - Where `fable` is available to you, `executor.critical`, `reviewer.critical` and
    `arbiter` in `routing.json` are the places to use it.

## [1.13.0] - 2026-11-12

**Flow orchestration (full tier).** A wave used to move in barriers: plan everything, then
execute everything, then land one sprint at a time — each landing able to re-run the whole
gate under the lock — and only then look at what was unblocked. It now flows. Each sprint
runs in its own workflow and reports back on its own; finished sprints land together in
one merge with one gate run while the others keep executing; and every landing admits the
sprints it unblocked into the same wave. Review moves out of the executor: an executor can
no longer be the one who picks its reviewer. No migrations. Lite installs are unaffected
apart from two extra allow rules.

- **One workflow run per sprint** (new: `.claude/workflows/sprint-flow.js`). The
  orchestrator launches one run per started sprint in a single message; each notifies it
  separately when it ends. Inside a run: **execute** on the model the sprint's `tier:`
  routes to → a BLOCKED executor is answered by the `arbiter` and a fresh executor
  continues from the branch (a reserved decision parks the sprint for you) → an ESCALATE
  moves it up the routing ladder → **review**, independent of the author: one `reviewer`,
  or three focused lenses (correctness, security and data, tests) for a `risk: high`
  sprint → every Critical/Important finding goes to a `finding-verifier` told to refute
  it → the executor **fixes** what survived and verifiers re-check each fix against the
  new HEAD, two rounds at most. It returns `READY_TO_LAND`, `PARKED`, `NEEDS_CLAIM`,
  `PLAN_GAP` or `DIED`, with a ready-made `review_record`.
- **Planning as a workflow too** (new: `.claude/workflows/plan-flow.js`, replacing
  `plan-wave.mjs`): per member a planner, a `brief-auditor` cold read with one repair
  round, and — in a gated wave — an `arbiter` ruling on each open question. It returns
  what was `decided` (with record lines) and what to `ask` you.
- **Review is no longer the executor's to arrange.** `sprint-executor` loses its
  "run a reviewer child" duty: it writes `### Review` as `— pending: independent review
  before land`, and the orchestrator pastes the run's `review_record` into the done-file
  at land. This also retires the v1.11 stop-gap for executors that could not spawn
  children — nothing in the wave depends on an agent spawning a child any more, so waves
  behave the same in cloud sessions (where subagent nesting is capped) as on a laptop.
- **The gate is the gate.** `sprint-executor` is now told in so many words that a
  `gate.sh` failing on the untouched baseline is a PLAN_GAP, and that substituting another
  command for it — or editing it — is never the executor's call. (Found in a live fixture
  run: with a broken gate, two executors stopped correctly and one "verified" with a
  different command; the batch's single gate run at landing would have caught it, but it
  should not get that far.)
- **Batch landing** (new: `scripts/sprint/assemble-train.sh`). Every sprint that is ready
  when you turn to landing goes in one batch: the script merges their branches into one
  integration branch (a member that conflicts is left out, not allowed to sink the batch),
  you run `gate.sh` **once**, with no lock held, and `merge-sprint.sh prepare / land
  --sprints / finish` land them in one transaction — the train-checkpoint path, now used
  for waves. N sprints cost one gate run instead of up to N under the lock. A red gate
  splits the batch in half.
- **Rolling admission** (new: `claims.mjs ready [--wave W-<id>]`, `reserve-wave.sh --add
  W-<id> S-NNN…`). After each landing the orchestrator asks what can start *now* — every
  dependency landed, claims free — and adds those sprints to the same wave: same id, same
  ledger, same review base. `ready` also says why each other backlog sprint cannot start.
  Planning for soon-to-be-unblocked sprints may run ahead while the wave executes.
- **`/sprint board`** gains running agents (`scripts/sprint/agents.mjs`, from the
  hook-written event log: who is running, for how long; finished counts and durations per
  agent type) and the latest decisions made on your behalf. Wall-clock only — Claude Code
  does not expose token cost to hooks, so none is shown.
- **Verified with live agents** before release: in a rendered full-tier fixture, three
  sprints ran as three concurrent workflow runs, hit a broken gate (two stopped
  correctly), had a deliberately undecided behaviour settled by the arbiter and recorded,
  were reviewed independently (three lenses for the high-risk one), and landed as one
  batch with one gate run, each done-file carrying its own commits and review record.
- **`ORCHESTRATION.md` is restructured** around this: Step 4 launches runs, "What a run
  returns" says what to do with each status, Step 5 lands in batches, Step 5.5 admits. A
  "Without the Workflow tool" section keeps the hand-dispatch path — same roles, same
  order, same rules. The train loop launches one `sprint-flow` run per member
  (`mode: "train"`) instead of dispatching executors directly.
- **Upgrade notes.**
  - `/template-upgrade` will list two **removed** files —
    `scripts/sprint/workflows/exec-wave.mjs` and `plan-wave.mjs`. Choose *delete*: the
    workflows now live in `.claude/workflows/` as `sprint-flow.js` and `plan-flow.js`
    (they must be `.js` there — Claude Code does not discover saved workflows as `.mjs`).
  - The workflow scripts use top-level `await` and `return`; if your linter scans
    dot-directories, ignore `.claude/`.
  - **Finish in-flight waves before upgrading**, or finish them by hand: an executor
    dispatched under the old definition has already run (or skipped) its own review and
    written `### Review` itself — land those sprints as before; the new record-pasting
    step applies to sprints run after the upgrade.
  - A wave now runs more agents per sprint than before (reviewers, verifiers, and the
    arbiter when needed). Cost scales with `risk:` — a low-risk sprint adds one reviewer;
    a high-risk one adds three plus a verifier per finding. Models are in
    `scripts/sprint/routing.json`.
  - If the user capped a wave at N, the cap now limits sprints *in flight*, not the wave's
    total — admission keeps the wave going until nothing more is ready.

## [1.12.0] - 2026-11-12

**Decisions, routing and enforcement.** Three things that were prose become mechanisms.
Who decides what is now one policy every skill and agent defers to, instead of ~20
separate "ask the user" rules and an autonomy contract that existed only in train mode.
Which model runs which role is a table, with an escalation path for agents that hit
something beyond them. And the rules agents were asked to follow — stay inside your
claims, never run lifecycle scripts, never push — are enforced by hooks and by `land`.
No migrations. **Read the upgrade notes: this release changes how sessions behave.**

- **`docs/DECISION_POLICY.md`** (new, both tiers). Three classes, tested in order:
  *reserved* (direction and scope, overturning you, irreversible or destructive changes,
  security posture, spend, public contracts, superseding an ADR, weakening a test or the
  gate, deploys, Manual criteria) is **always asked, in every mode**; *mechanical* (the
  brief, an ADR, the decision ladder or the code's convention gives one answer) is decided
  and recorded without asking; *taste* (reasonable people differ, reversible, contained)
  is decided, recorded with the option not taken and how to undo it, and listed at **one
  approval gate per phase** where you accept all with a word or overturn any by number.
- **Defaults by flow.** `/plan` and `/sprint wave` run *gated* (you now get one brief at
  the end of a breakdown or a decision round instead of a question per boundary);
  `/sprint train` runs *unattended* as before, with its auto-answers now made by the
  arbiter and recorded in the policy's grammar; `/proposal` stays *interactive* — its
  direction and appetite are always yours — unless you ask it to run gated; solo
  `/sprint start` stays interactive. Say "ask me everything" to any of them for
  interactive.
- **`arbiter` agent** (new, both tiers; opus / xhigh). Planners' and executors' questions
  go to it before they go to you: it reads the record and the code, classifies the
  decision, answers mechanical and taste ones with a recorded rationale, and returns
  reserved ones shaped as a decision brief. It never decides a reserved question.
- **`scripts/sprint/decisions.mjs`** (new): lists every recorded decision across sprints
  and proposals — `--class taste` is "what was decided on my behalf", `--since` narrows
  it. Decisions still live only in the artifact they concern; this is a view. It flags a
  taste decision recorded without a rejected option or an undo.
- **Model routing** (full: `scripts/sprint/routing.json`; both tiers: every agent
  definition now pins `model`, `effort` and `maxTurns`). Planners, reviewers and the
  arbiter move to **opus**; executors stay on sonnet for `tier: standard` sprints and run
  on opus for `tier: complex` ones; auditors, verifiers and doc-sync stay on sonnet. The
  old rule "all wave subagents are sonnet, never pass a model" is replaced by "pass a
  spawn-time model only for the executor, only from routing.json".
- **Escalation path.** `sprint-executor` gains a fifth status, **ESCALATE**
  (`repeated-failure` / `beyond-capability` / `carve-out-uncertainty`), with a handover
  block; it commits its work in progress first, and the master re-dispatches on the next
  routing tier, then the arbiter, then you. **BLOCKED** now means "a decision I may not
  make" and is answered by the arbiter first. Escalation is one-way.
- **Guard hooks** (new: `scripts/hooks/guard.mjs`, wired in `.claude/settings.json`).
  Before every Bash and file-edit call, for the main session and every subagent:
  *both tiers* — force-pushing or deleting the main branch is refused (feature branches
  are untouched). *Full tier* — an edit inside a sprint worktree outside that sprint's
  `touches:` is refused, with the way out in the message; a subagent running a lifecycle
  script, pushing, or committing with `--no-verify` is refused; and under the workflow
  variant an executor's DONE is refused (at most three times) while its Completion Log
  fails `close-check.mjs`. `scripts/hooks/agent-log.mjs` records subagent start/stop times
  in `.claude/sprint-orchestration/events.jsonl` (full tier, gitignored).
- **Claims bind at `land`** (full). `merge-sprint.sh land` now refuses a branch that
  changed any path outside its roster's `touches:` — **exit 6**, lock kept, `main`
  untouched, paths listed (the sprint's own file, its evidence directory and the generated
  docs are exempt). Recovery: `abort`, `claims.mjs add`, `prepare`, `land`.
  `--allow-outside-claims "<reason>"` is the audited escape, written into Deviations. It
  also prints a `GATE-SENSITIVE:` list when a branch changes the commit gate, CI config or
  deletes tests. New `claims.mjs covers --sprints …` does the check.
- **Fix: `/template-upgrade` dropped template hooks and env.** `merge-settings` copied any
  top-level key other than `permissions` only when your `settings.json` lacked it — so a
  repo that already had `env` (bootstrap writes `env.SPRINT_MAIN_BRANCH` for a non-`main`
  default branch) or its own `hooks` would never have received this release's hooks. It
  now merges `hooks` per event and `env` per variable (yours win), and is idempotent.
- **Upgrade notes.**
  - *Hooks change session behaviour.* After upgrading, every Bash and edit call runs
    `guard.mjs` (≈50 ms). Hooks you added yourself are kept; the upgrade owns only groups
    whose handlers all run scripts under `scripts/hooks/`. Emergency off-switch:
    `SPRINT_GUARD=off` in the environment. Node ≥ 18 is now required in the lite tier too.
  - *In-flight sprints (full tier).* A sprint started before the upgrade whose branch
    already strays outside its `touches:` will now stop at `land` with exit 6 — claim the
    paths (`claims.mjs add`) rather than override. Sprints with empty `touches:` are
    unaffected (a warning).
  - *Cost.* Planners and reviewers now run on opus. To keep the old behaviour, set their
    `model:` back to `sonnet` in `.claude/agents/*.md` **and** in
    `scripts/sprint/routing.json` (a test in the template keeps the two in step; your
    copies are yours to change).
  - *Unattended runs.* Claude Code ignores `permissions.defaultMode: "auto"` in a project
    settings file; set it in `~/.claude/settings.json` if you want waves and trains to run
    without permission prompts.
  - *CLAUDE.md block* gains one line (the policy doc); as always the block between the
    `project-template` markers is replaced whole.

## [1.11.0] - 2026-11-12

**Planning rigor.** Until now a proposal was scored by one generic reviewer whose result
was explicitly "not a gate", a plan breakdown was reviewed by nobody but its author, a
sprint brief was certified by the agent that wrote it, and none of the rules for any of
them was checked by a script. This release adds a rigor tier, production-readiness
sections, independent review panels with a pass mark, and two lints. It also fixes two
defects in the full tier's workflow variant found while testing it. No migrations.
Everything applies to proposals and sprints written after the upgrade — existing
proposals (no `**Rigor**:` line) and existing sprints (no `risk:`/`tier:` keys) keep
working unchanged.

- **Rigor tiers** (`/proposal` Step 1.6, `PROPOSAL_TEMPLATE.md`): each proposal declares
  `**Rigor**: light | standard | critical`, classified mechanically from what the idea
  touches (critical: auth, payments, secrets, irreversible data changes, trust-boundary
  parsing, migrations, public contracts; standard: a new module/service/datastore/
  dependency, or more than one sprint). The tier scales everything below, so a small
  proposal stays small.
- **`## Production readiness`** (new template section): design-level answers for the
  recommended alternative. Light: risks and rollback. Standard adds architecture and data
  flow, interfaces and contracts, test strategy, observability. Critical adds data model
  and migration, security and threat model, failure modes, non-functional targets,
  rollout plan, cost and capacity. Still no deliverables. A bare "n/a" fails the lint;
  `n/a — [why]` passes.
- **Prior decisions are read first.** `/proposal` and `/plan` now read `docs/decisions/`
  (plus planning learnings and TODOS) before the first question. A direction that
  contradicts an accepted ADR becomes an explicit "supersede ADR-NNN?" decision for you —
  previously nothing upstream read the ADRs at all.
- **Design it twice** (`/proposal` Step 3, standard and critical): when the idea adds a
  module, service or data model, two `design-explorer` agents each develop a structurally
  different shape, blind to each other, and Alternatives is built from both.
- **Review panels replace the single reviewer.** `/proposal` Step 6 and — new — `/plan`
  Phase 4 dispatch one fresh-context `design-reviewer` per lens
  (`docs/proposals/review-lenses.md`): 1 lens for light, 3 for standard, up to 7 for
  critical; 4 for a plan (coverage, slicing, contracts, executability). Every blocker and
  major finding is checked by a `finding-verifier` told to refute it before anyone acts on
  it. The panel **passes only if no blocker survives and every lens scores ≥ 7**; at most
  two rounds; what still stands goes to Open questions, and a surviving blocker needs your
  explicit acceptance. The result is written into the proposal as `## Review record`.
  `/plan` skips its panel for 1–2 low-risk sprints and asks before breaking down a
  rigor-bearing proposal that has no review record.
- **Sprint files: `risk:` and `tier:`** (`SPRINT_TEMPLATE.md`, set by `/plan`, raised by
  planning). `risk: high` (the sprint touches a risk-tier surface) makes a new
  `## Production notes` section mandatory — rollback, observability, security.
  `tier: complex` marks sprints that should run on a stronger model; it is recorded now
  and acted on by a later release.
- **A brief's author no longer certifies it.** `/sprint plan` (both tiers) and the wave
  planning pass (full) hand the finished sprint file to a `brief-auditor` that has seen
  nothing else and reports what it would have to ask or assume to execute it. A brief
  that is still insufficient after one repair round keeps `plan_date: null`.
- **New lints** (zero-dependency, lite + full): `scripts/sprint/proposal-check.mjs <file>`
  (sections required by the tier, surviving template placeholders, vague open questions,
  stage gates, `file:line` citations that do not resolve, a missing review record once the
  proposal leaves `draft`) and `scripts/sprint/plan-check.mjs [S-NNN …] [--record <doc>]`
  (dependencies exist and are acyclic, every Consumes is something its dependency
  Produces, placeholders, Production notes on high-risk sprints, citations, the plan
  record's coverage map and sentinel). The skills run them; so does
  `scripts/sprint/pre-push-gate.sh`, narrowly — changed proposals, and changed **backlog**
  briefs that are certified and carry a `risk:` key. Unplanned skeletons, in-progress
  files, pre-1.11 briefs and imported proposals are never blocked.
- **Learnings are read back.** `scripts/sprint/learnings.mjs [--class review,test]` lists
  the `### Learnings` lines of closed sprints, newest first. The `reviewer` agent and
  `/review` now start from them, and a rule recorded by three or more sprints is flagged
  `RECURRING` and promoted into `/review`'s Project-Specific Checks. Before this, only
  `plan`-class learnings were ever re-read.
- **Fix (full tier, workflow variant): a dead executor or planner was reported as alive.**
  `exec-wave.mjs` and `plan-wave.mjs` merged a crashed agent's empty result into an
  object, so it came back as a status with no fields and `missing` was always empty.
- **Fix (full tier): sprints could land unreviewed without anyone noticing.** An executor
  cannot spawn its reviewer child when it is dispatched by a workflow script (always) or
  when subagent nesting is capped at depth 1 (the default in cloud sessions). It now says
  so — `### Review` reads `— not run: no Agent tool — orchestrator must review before
  land` — and ORCHESTRATION.md Step 4 tells the wave master to dispatch the reviewer
  itself before landing.
- **Upgrade notes.** New files arrive as additions (four agents, one workflow under
  `.claude/workflows/`, three scripts, `docs/proposals/review-lenses.md`);
  `.claude/settings.json` gains one allow rule, `Workflow(design-review)`. `/proposal`,
  `/plan` and `/sprint plan` now dispatch more subagents than before, and
  `design-reviewer` and `design-explorer` are pinned to `model: opus` — edit the `model:`
  line in `.claude/agents/<name>.md` to change that. The panels use the Workflow tool
  when it is available and fall back to plain parallel subagents when it is not. The
  workflow ships as `.claude/workflows/design-review.js` — a workflow script, not a Node
  module (it uses top-level `await` and `return`): if your linter scans dot-directories
  (ESLint 9's flat config does), add `.claude/` to its ignores.

## [1.10.1] - 2026-11-12

Fixes a `merge-sprint.sh` defect in **train mode** (full tier), found by code review rather
than in use. No migrations; the fix applies on your next `land --sprints …`. Sprints already
landed by a train keep whatever was stamped at the time — see the last bullet.

- **`land --sprints S-A,S-B,…` now stamps each member with its own commits.** The
  post-merge loop reused a variable left over from the completion-log lint loop, so it was
  stuck on the roster's LAST sprint id: every member's done-file got the last member's
  `S-NNN:` commits under `### Commits`, and its own were recorded nowhere. Single-sprint
  landings (`/sprint done`, `/sprint wave`) were never affected.
- **`--allow-incomplete` in train mode now notes the right files.** The same variable
  decided which done-files receive the `landed incomplete — <reason>` line under
  Deviations: it was written to every member when the last one was incomplete, and to none
  otherwise. It is now written to exactly the members that failed the lint.
- **Existing train-landed sprints:** a done-file whose `### Commits` list names another
  sprint's id was stamped by the old loop. The true list is
  `git log --reverse --format='- %h %s' <merge>^1..<merge>^2 --grep='^S-NNN:'` with the
  `merge:` SHA already recorded in that file — correct by hand if the record matters.

## [1.10.0] - 2026-09-01

The sprint file becomes the **durable completion record**. Measured across three downstream
repos (856 done sprints): in the wave-heavy repo 57% of done sprints had a Completion Log
with zero checked boxes and 73% had zero checked acceptance criteria (fill rate decayed
84% → 21% over 670 sprints); the mandatory ADR-check outcome appeared in 0 files; and the
per-deliverable narrative had migrated into INDEX.md Outcome cells (median 1,941 chars,
INDEX.md 1.4 MB). Root cause was a role gap, not discipline: PROTOCOL demanded evidence in
five places but the file had no slot for it, the wave executor stopped at Phase 2 and wrote
evidence/review/deviations to the **gitignored** wave ledger (every committed citation of
`.claude/sprint-orchestration/…` is dead), and `land` flipped two frontmatter fields. No
migrations; the change applies to sprints closed after the upgrade.

- **Structured Completion Log** (`SPRINT_TEMPLATE.md`, heading unchanged): `### Outcome`
  (2–4 sentences — the narrative), `### Commits` (stamped at land), `### Review` (findings
  by severity with `— fixed <sha>` / `— declined: <why>`, or `— not run: low risk`),
  `### Deviations from brief`, `### Deferred`, `### Learnings`, and a `### Close checklist`
  whose every row carries an annotation (`— ADR-NNN` / `— none: reason` / `— n/a: reason`;
  bare "done" fails the lint). The boolean-only rows are gone.
- **Inline evidence grammar.** A checked Automated criterion is followed by
  `- Evidence: <test name | file:line | \`cmd\` → output tail | evidence/ path>`; a criterion
  left open ends `— descoped: <why> (TODOS #N)`; a Manual criterion is checked only by the
  user and ends `— confirmed YYYY-MM-DD`. PROTOCOL Phase 2 step 5 and Phase 3 Step 1 (both
  tiers) now *write* the evidence into the file instead of merely citing it in conversation.
- **The executor writes the record** (`sprint-executor.md` duties 5/7): Evidence lines as
  criteria are checked; at DONE, the Completion Log is filled in the worktree's sprint file,
  self-linted, and committed `S-NNN: completion log`. The ledger report shrinks to a
  ≤20-line pointer. The wave master checks the record through `close-check.mjs --json`
  (`ok`, `failures[]`, `counts`, `review[]`, `deviations[]`, `learnings[]`) — it still never
  reads sprint bodies or diffs. `doc-sync` spot-checks two Evidence citations and returns the
  `Docs synced` / `New docs` / `ADR check` row annotations for the master to paste at land.
- **`scripts/sprint/close-check.mjs`** (new, lite + full, zero-dep): lints a sprint file's
  record — unevidenced/unchecked criteria, unconfirmed Manual criteria, missing or empty
  sections, surviving template placeholders, unannotated or vacuous checklist rows. Exit 0
  pass · 5 incomplete · 1 usage. Pre-1.10.0 files (a Completion Log with no subsections) get
  a `legacy-log` WARNING and exit 0 — history is not a lint failure, and in-flight sprints
  started before the upgrade still land.
- **`merge-sprint.sh land` gates on the record.** Before merging it lints the *branch's*
  copy of each roster member's sprint file: exit 5 lists what is missing with `main`
  untouched and the lock kept — fix on the branch and re-run `land` (no new `prepare`).
  `--allow-incomplete "<reason>"` lands anyway and writes
  `- YYYY-MM-DD landed incomplete — <reason>` under the file's Deviations. After the merge
  it **stamps the sprint's `S-NNN:` deliverable commits + merge SHA under `### Commits`**
  (derived from the merge's parents; zero LLM cost), so a done file stays self-contained
  after archive rotation. `finish` warns when a done file has no Completion Log and when
  the INDEX Done-row Outcome exceeds 300 chars.
- **INDEX diet.** The Done-row Outcome is one sentence (≤200 chars) pointing at the file's
  `### Outcome`; the `_Last updated_` header is one line, overwritten, never appended to
  (PROTOCOL both tiers; INDEX comments for fresh installs).
- **Learnings.** Every sprint records `### Learnings` in a grammar shared with
  `PLANNING_LEARNINGS.md` (`- YYYY-MM-DD S-NNN <plan|test|review|design|exec>: <what> → rule:
  <one line>`; `— none` is valid); `plan`-class lines are also prepended there (new PROTOCOL
  Step 3.7). The "cap at newest 20" rule becomes "readers read the newest 20; never delete
  older entries" — the downstream file that had silently evicted everything after 20 lines
  stops losing knowledge.
- **`docs/sprints/evidence/S-NNN/`** is the official home for artifacts too big for an
  Evidence line — screenshots, smoke transcripts, measurement/investigation reports,
  runbooks — named `<YYYY-MM-DD>-<kind>-<slug>.<ext>`, committed on the sprint branch
  (claim-exempt for the owning sprint), cited by path from the Evidence line. Later sprints
  may back-annotate an older sprint's deferred criterion (`— verified by S-MMM on …`).
- **Tests**: `tests/test-close-check.mjs` (the lint grammar) and
  `tests/test-merge-sprint-land.sh` — the first coverage of `merge-sprint.sh` (exit-5 refusal
  with `main` untouched, re-run without `prepare`, commit stamping, `--allow-incomplete`,
  the oversized-Outcome warning).
- **Upgrade notes.** Downstream repos whose local `SPRINT_TEMPLATE.md` carries a hand-diverged
  Completion Log (two were found with a stale 6-row list) will see a three-way conflict on
  that section — take the template's side. In-flight sprints at upgrade time either get the
  subsections appended by their executor/solo close or land as legacy (warning only).
  Add `Bash(node scripts/sprint/*)` to `.claude/settings.json` allow (the settings-union
  merge does this for you).

## [1.9.1] - 2026-08-28

Fixes two `merge-sprint.sh` defects found in production wave use (ai-todo TODOS #440/#441),
both of the displaced-in-time kind: the script reports success and the damage surfaces
later, somewhere else, looking like something unrelated. No migrations; the fixes apply on
your next sprint completion.

- **`finish` no longer strands doc-sync edits.** It previously staged a fixed path list
  (INDEX, ROADMAP, DOC_HEALTH, the sprint file), so any other doc the completion pass
  touched (TODOS rows, architecture notes) stayed uncommitted — and resurfaced as the NEXT
  sprint's `prepare` refusing with "primary checkout has tracked changes", where it reads
  exactly like a concurrent session's mess. `finish` now stages every dirty tracked file
  under `docs/`, and after the completion commit prints a WARNING naming any tracked
  leftovers that would still dirty-stop the next `prepare`.
- **`land` no longer orphans INDEX.md links on archive rotation.** Rotating a sprint file
  past the 10-file `done/` boundary into `done/archive/` left its hand-authored Done-table
  link pointing at `done/X.md`, which 404s — always a *sibling's* file, never the sprint
  being landed, so any self-scoped check comes back clean and the broken links compound
  silently (13 had accumulated in one downstream repo). `land` now rewrites any
  `(done/X.md)` link whose target exists only under `done/archive/`, echoing each relink.
  The sweep checks all links, so it also repairs previously accumulated orphans on the
  next land.

## [1.9.0] - 2026-08-27

`/plan` closes its seams with `/proposal` (upstream) and `/sprint` (downstream): its
decisions become durable, execution failures route back into a re-cut, and acceptance
criteria learn the difference between what a command can prove and what only a human can.
Patterns ported from gstack's plan-review skills (review-report interop, decision-record
sentinels, exit-gate armor) and current plan-stage research (HumanLayer ACE-FCA dual
verification, OpenAI ExecPlans living records, Spec Kit cross-artifact analyze). No
migrations; existing sprint files with unclassified acceptance criteria stay valid — the
split applies to newly planned/certified sprints.

- **Plan record (durable).** `/plan`'s exit-gate outputs stop living only in conversation:
  each breakdown appends a dated entry to a terminal `## Plan record` section of the source
  document — sprints created, the requirement→sprint coverage map, a scope-decisions table
  (ACCEPTED/DEFERRED/CUT with reasoning and TODOS backlinks), review inputs consumed, and a
  machine-checkable last line (`NO UNRESOLVED DECISIONS` or an `UNRESOLVED DECISIONS:`
  list). The gate flow and recuts read it as evidence. PROPOSAL_TEMPLATE documents the
  section; free-text sources (no document) are exempt and say so.
- **Review-report interop.** Phase 1 now scans the source document for appended review
  sections (e.g. gstack's terminal `## GSTACK REVIEW REPORT`) instead of relying on
  review output being in the conversation; a report's `UNRESOLVED DECISIONS:` list blocks
  the breakdown until each item is resolved via AskUserQuestion.
- **`/plan recut` — the divergence protocol.** New flow for when execution invalidates
  un-started backlog sprints: structured mismatch first (Expected / Found / Why it
  matters), re-ground against current code, re-cut only the invalidated backlog subset,
  reject stale sprints with `superseded by recut YYYY-MM-DD — [mismatch]` (edges
  re-wired, never dangling), fresh S-NNNs for replacements, a dated recut entry in the
  Plan record. PROTOCOL Phase 2 (both tiers) and ORCHESTRATION's PLAN_GAP handling route
  premise-level failures that span sprints here instead of hand-editing the backlog;
  direction changes still go through `/proposal`.
- **Question protocol + exit-gate armor in `/plan`.** The skill adopts `/proposal`'s
  question protocol (decision briefs with stakes lines, one decision per call, the
  5+-option split rule) — applied to the Phase 2 boundary confirm — and the exit gate
  reports explicitly per check ("state what you examined"; a zero-findings check says so
  in one line, never a bare pass; an issue with an obvious fix is still an issue).
- **Automated vs Manual acceptance criteria.** SPRINT_TEMPLATE splits criteria:
  Automated (the exact command + the observable difference it must show) vs Manual
  (human-confirmed only — executors and `/plan`/`/sprint plan` may never check those
  boxes; PROTOCOL Phase 3 Step 1 confirms each with the user at close). `/sprint plan`'s
  readiness checklist and the sprint-executor agent enforce the classification.
- **Cross-artifact lints + learnings parity.** `/plan`'s exit gate gains three proposal
  lints — no sprint delivers a declared Non-Goal, builds a rejected alternative's
  distinctive feature, or pre-builds a later stage — and Phase 1 now reads
  `docs/sprints/PLANNING_LEARNINGS.md` (previously only `/sprint plan` and the wave
  planners did).

## [1.8.1] - 2026-08-26

Fixes the multi-stage gate machinery for a proposal's LAST stage, which by design has no
Gate spec (PROPOSAL_TEMPLATE.md said so since 1.7.0, but no skill implemented it — the
Gate flow would fire anyway and land on an unanswerable one-option question). No
migrations; existing proposals are unaffected until their final stage closes.

- **`/proposal` gate-due exception skips the final stage.** A delivered final stage with
  Status still `active` now flips `**Status**:` to `delivered YYYY-MM-DD` directly
  (commit: `docs: proposal {NNN} — delivered`) instead of entering the Gate flow. The
  Gate flow header states it never runs for the last stage.
- **PROTOCOL Step 3.6 distinguishes final from non-final stages.** Non-final: unchanged
  (mark stage delivered, quote the gate question, route to `/proposal NNN`). Final: mark
  the stage AND the proposal `delivered YYYY-MM-DD` in the close commit — no gate message
  fabricated for a stage that has none. The full tier's master-side stage check
  (ORCHESTRATION wave close, reused at train close) gets the same branch.
- **Terminal statuses match the template grammar.** The Gate flow writes
  `stopped YYYY-MM-DD — [reason]` (was bare `stopped`); terminal `delivered YYYY-MM-DD` is
  written at sprint close, not by the Gate flow. A decided stage's status line *becomes*
  `gate: [chosen option] YYYY-MM-DD` (was "gains"), matching the template's
  alternative-values grammar and keeping the gate-due detection (`delivered …` with no
  `gate:`) unambiguous.

## [1.8.0] - 2026-08-25

`/proposal` learns to look outward — parallel codebase exploration, an online landscape
check before alternatives — and tightens its Q&A rigor with patterns ported from gstack's
plan-review skills (plan-ceo-review / plan-eng-review / plan-design-review). Single file
changed (`proposal/SKILL.md`, both tiers via lite); no migrations.

- **Step 0 Explore fan-out (conditional).** When the idea spans several modules, the repo
  is unfamiliar, or grounding needs more than a few greps, Step 0 dispatches 1–3 parallel
  read-only `Explore` subagents, each answering one specific question with `file:line`
  evidence — mirroring `/plan`'s measure-before-cutting rule. Small/known scope keeps the
  in-context Grep/Read default. The Gate flow's re-ground step may use the same fan-out.
- **Step 2.5 landscape check (new).** Before drafting alternatives, WebSearch what the
  idea introduces: built-ins, maintained off-the-shelf solutions, current best practice,
  known footguns. A found existing solution becomes an explicit alternative (adopt/wrap vs
  build). Fail-soft: without WebSearch, note "search unavailable — in-distribution
  knowledge only" and continue. `allowed-tools` gains WebSearch/WebFetch.
- **Question protocol → decision briefs.** Every AskUserQuestion now names the stakes
  (one line on what breaks if we pick wrong) and gives each option a one-line consequence.
  New split rule: 5+ real options are never dropped to fit the 4-option cap — split into
  sequential per-item calls, then one final confirm of the assembled set.
- **Step 1.5 scope appetite (new).** One early question — minimal cut / complete version /
  staged — recommended from Step 1's "why now", skipped when the user already stated it.
  Steps 2–3 commit to the chosen posture instead of re-arguing it later.
- **Step 6 reviewer is code-grounded.** The fresh-context reviewer now gets repo access
  and verifies the proposal's claims against the code: every issue quotes its motivating
  `file:line` (or names the empty search); ungroundable issues are labeled `unverified`
  and recorded, not acted on. New anti-shortcut clause: after the user confirms the draft,
  mechanical fixes apply directly, but material changes (direction, scope boundary,
  alternative ranking, stage/gate specs) route back through AskUserQuestion — the reviewer
  never silently mutates a confirmed draft.

## [1.7.0] - 2026-08-25

Multi-stage proposals close the loop between an RFC and the sprints it spawns, and
`/proposal` now routes every user decision through AskUserQuestion instead of prose. No
migrations — all changed files are managed and merge via `/template-upgrade`'s normal
plan/apply.

- **`/proposal` question protocol generalized (both tiers).** A skill-wide rule replaces
  Step 1's local one: every decision the user must make arrives as an AskUserQuestion
  (2–4 options, recommended first) — contested scope calls in Step 2, and, new, the
  **direction itself in Step 3**: the model recommends, the user picks the alternative.
  Step 5's draft review is a structured confirm ("Looks right — proceed to reviewer" /
  "Needs changes"). New anti-pattern: a decision asked in prose is a gap.
- **Multi-stage proposals.** `PROPOSAL_TEMPLATE.md` gains an optional `## Stages` section:
  per stage an outcome plus a Gate spec (question, options, measurable evidence) — never
  deliverables. The Status grammar becomes `draft | active (stage k/N) [→ ADR-NNN] |
  delivered | stopped | rejected`; existing proposals with legacy statuses
  (`accepted → ADR-NNN`) stay valid history and are left untouched. A new Gate flow in
  `/proposal` (also reached by `/proposal NNN` when a stage is delivered but ungated)
  re-grounds in the changed code, reads the landed sprints' Completion Logs, decides the
  gate via AskUserQuestion, records it, and offers `/plan NNN` for the next stage.
- **`/plan` is stage-scoped and writes back.** On a staged proposal it plans ONLY the
  current stage — planning past an undecided gate stops and routes to `/proposal NNN`
  (an explicit override is recorded as `gate: skipped by user`). It stamps each sprint
  with `proposal:`/`stage:` frontmatter backlinks (new SPRINT_TEMPLATE fields, ignored by
  scripts) plus a greppable Context citation, and flips the proposal `draft → active` /
  the stage to `planned (S-…)` in the same commit — closing the "Status: draft forever"
  gap for all proposals, staged or not.
- **Sprint close points back to the proposal.** New PROTOCOL Step 3.6 (both tiers): when
  the last open sprint of a proposal stage closes, the stage is marked `delivered` (rides
  the close commit) and the user is routed to `/proposal NNN` for the gate decision —
  never decided inline. Un-staged proposals flip straight to `delivered`. Wave/train
  executors skip the step; the master runs it once at wave close (ORCHESTRATION Step 6)
  and train close (T7), avoiding the simultaneous-finishers race.

## [1.6.0] - 2026-08-21

`/proposal` grows a real interrogation method. The probing-question style stays; it is now
the primary method (no longer hidden behind an installed brainstorming skill) and is
structured into explicit steps, borrowing the highest-leverage mechanics from the gstack
review skills without their infrastructure. No migrations — all changed files are managed
and copy in via `/template-upgrade`'s normal plan/apply.

- **`/proposal` method rewrite (both tiers).** The gate-1 method is now: ground in code
  before asking (first question cites `file:line` or explicitly declares greenfield) →
  premise interrogation (who / verified current behavior / desired behavior / why now /
  observable success signal, plus a premise challenge: "real problem or proxy — what if we
  do nothing?") → scope lock (non-goals early, smallest version that delivers the value,
  settled scope calls are not re-argued) → equal-weight alternatives (minimal-viable cut
  mandatory, ideal version when distinct, "do nothing" when cheap, dual-scale effort notes;
  a brainstorming skill is optional input here, no longer the whole method) → a 0–10
  self-review loop before the draft is shown → "what did I get wrong?" draft review → one
  fresh-context reviewer subagent round (scores Completeness/Consistency/Clarity/
  Scope-YAGNI/Feasibility, max 2 rounds, recurring issues land in Open questions instead of
  looping, fail-soft). A short anti-patterns list replaces the optional grill-me round.
  Quantification rule throughout: count it or write "unknown — measure by [method]".
- **`PROPOSAL_TEMPLATE.md` guidance tightened (comments only, shape unchanged).** Problem
  comments now require verified/quantified current behavior and an observable success
  signal; Alternatives comments require the minimal-viable cut plus reversibility/effort
  notes; Open questions gain a mandatory deferral consequence
  (`— if deferred: {what happens}`).
- `docs/proposals/README.md` updated to describe the new method.
- **Executability fixes surfaced by a fresh-context review of the skill itself**: first
  proposal ever numbers 001; the proposal file is written at the self-review step so later
  steps operate on disk; a bare proposal-number argument routes to the existing-proposal
  gate; the Output section applies only to paths that produce a file; gate-3 duplicate
  detection checks filenames then H1 titles.

## [1.5.0] - 2026-08-18

The idea→spec→sprint path is now complete end to end: `/proposal` fills the gap
before `/plan`, `/sprint reject` fills the gap after it, and `/plan` cuts slices that
are safe to run in parallel. Contributed from downstream fork experience. No
migrations — no seeded file changed; the new skill and template copy in via
`/template-upgrade`'s normal plan/apply, and the changed files are all managed or
merged.

- **New `/proposal` skill + `docs/proposals/PROPOSAL_TEMPLATE.md` — the missing idea→spec
  step (both tiers).** Turns a bare idea into a decision-ready RFC in
  `docs/proposals/NNN-*.md` (problem, goals, 2–3 alternatives with trade-offs, decision
  criteria — the shape is deliberately disjoint from sprint files: no deliverables, no
  acceptance criteria). Uses an installed brainstorming skill as the method when available,
  knows when to skip itself (finished plan handed in, or proposal already exists), and
  always ends by offering `/plan <NNN>`. README workflow gains step 0; the CLAUDE block
  routes bare ideas here.
- **Lite-tier sprint execution defaults to a subagent-driven execution skill** when one is
  installed (sprint file = plan, deliverables = tasks; Phase 2 rules bind every implementer
  subagent as global constraints; `/sprint done` stays mandatory afterwards). Solo
  execution remains the fallback. Full tier unaffected — its own executor machinery governs.
- **New `/sprint reject S-NNN [reason]` (both tiers)** — the `rejected/` column gets its
  missing transition: backlog-only move with a mandatory one-line reason,
  dangling-dependency flagging, documented reversal. Full tier runs it as a locked
  main-ledger transaction with a wave-reservation guard.
- **`/plan` measures slice file-regions before cutting (both tiers).** When the repo is
  unfamiliar, the plan spans several modules, or the breakdown heads past ~5 sprints, Phase 2
  now dispatches one read-only `Explore` subagent per candidate slice — all in a single
  message, so they run concurrently — each reporting the file region the slice touches, the
  shared modules it depends on, and the contracts it crosses. The cut then happens on measured
  regions rather than estimates, so a file claimed by two slices becomes a foundation-sprint
  candidate up front instead of a mid-wave claims conflict (full tier) or a merge conflict
  (lite). Skipped when the seams are already obvious — the fan-out costs tokens and its value
  scales with uncertainty about the code.
- **Deliverable dependencies are now marked explicitly (both tiers).** `/plan` writes, and
  `SPRINT_TEMPLATE.md` requires, a `depends on #N` / `independent of all prior deliverables`
  line per deliverable; PROTOCOL Phase 2 uses that marking to dispatch independent
  deliverables in parallel instead of reading every sprint as strictly sequential.
- **One-shot bulk work routes past the sprint machinery.** The CLAUDE block now sends
  migration sweeps, codebase audits, and research passes — work that leaves no durable
  artifact — to a goal-formulated parallel job (Workflow / plain parallel subagents) stating
  goal, done-criterion, and self-check, rather than through sprint cards. Sprints stay for
  work whose cards, claims, and history must outlive the session.
- **Settings**: `Skill(proposal)`, `Skill(debug)`, `Skill(template-upgrade)` added to the
  shipped allowlist (the latter two were shipped but not allowlisted); `gate.sh` ships with
  its executable bit set.

## [1.4.0] - 2026-07-29

Two themes: sprint completions now **ask before pushing main** (a push to main is a
production deploy on any platform that auto-deploys the default branch), and review
depth now **scales with blast radius** via a shared calibration doc. No new always-on
agents; no migrations — all changed files are managed, and the two new docs copy in via
`/template-upgrade`'s normal plan/apply.

- **Deploy gate (both tiers).** Sprint completion no longer pushes `main` silently.
  Lite: the close step asks (Push now (deploy) / Hold) before `git push`. Full solo:
  `/sprint done` runs `merge-sprint.sh finish --no-push` in every mode and settles the
  code-bearing push behind the same question via `push-main.sh`; waves ask once at
  checkpoint P3; trains choose a policy at T1 (ask at each checkpoint / auto-push /
  hold until train end) — the four train hard stops stay four. Held pushes are
  board-visible (`/sprint board` classifies the unpushed range) and CI verification
  rides the eventual push. Ledger-only `[skip ci]` pushes (start/reserve/unstart,
  wave P1/P2) stay automatic; if your platform redeploys on those, configure it to
  ignore `docs/` + `.claude/` watch paths. `merge-sprint.sh` behavior is unchanged
  apart from its deferral message — `finish` without `--no-push` still pushes.
- **New `docs/sprints/review-calibration.md` (both tiers).** Shared reference for the
  reviewer agent and `/review`: confidence calibration, a pre-emit verification gate
  (quote the motivating `file:line` or the finding is demoted — kills the
  "field doesn't exist" false-positive class), anti-rationalization rules, test-gaming
  detection (tests loosened to make a diff pass are Critical), a failure-modes check,
  and the risk-tier table that defines "high blast radius" once for every consumer.
- **Reviewer hardening (both tiers).** `.claude/agents/reviewer.md` gains the evidence
  gate, confidence-scored findings with an "Unverified observations" appendix,
  test-gaming detection, risk-tiered deep passes, a narrow mandate (correctness /
  security / stated acceptance criteria — "could be more general" is not a finding),
  and acceptance-criteria checking against the sprint file rather than author summaries.
- **Risk-tiered solo review (both tiers).** New PROTOCOL Phase 3 step: solo sprints
  whose diff hits the risk table get one fresh-context `reviewer` pass before closing;
  low-risk sprints explicitly skip it. Wave/train sprints are unaffected (their
  executor's mandatory reviewer child already covers it).
- **Testing discipline (both tiers).** `docs/sprints/testing-anti-patterns.md` gains
  three patterns: a ★/★★/★★★ test-quality rubric (a smoke test doesn't satisfy an
  acceptance criterion), the mandatory regression rule (changed existing behavior with
  no covering test ⇒ regression test, no asking), and interaction edge cases with a
  unit-vs-E2E rule of thumb.
- **Plan-time quality (both tiers).** `/plan` Phase 2 adds a search check (framework
  built-in? known footguns? custom-where-builtin-exists is a scope reduction), requires
  naming the existing code each major piece reuses, and locks scope decisions once
  made; Phase 4's lite parallelization now flags module-level overlap between same-wave
  sprints. New `docs/sprints/design-checks.md` (interaction-states table, AI-slop
  check, design-system alignment, responsive + a11y, unresolved-decisions table) is
  applied to UI-scoped sprints only — a hard early exit keeps backend sprints free of
  design review. The full tier's `sprint-planner` applies the same checks when deepening.
- **Executor evidence + reviewer independence (full tier).** `sprint-executor` hands
  its reviewer child the diff and the sprint file only — never its own reasoning — and
  reports must include the literal tail of gate/test output instead of prose claims.
- **Conditional outside voice (full tier).** After a wave (or train close), a *second*
  fresh reviewer is dispatched only when the merged diff is high-risk or the first
  review found a Critical — prompted to find what the first review missed, never shown
  its findings; disagreements are surfaced to the user as neutral tensions. At most one
  extra agent per wave, never per sprint.

## [1.3.1] - 2026-07-23

- **Fix (full tier): serial trains could not start their second sprint.** `start.sh
  S-NNN --wave W-…` ran the file-claims overlap check without telling it which wave
  the caller belongs to, so the train's own reservation (which legitimately covers
  every member of the chain) was treated as a foreign blocking claim — every train
  member after the first failed with exit 2, contradicting ORCHESTRATION.md's serial-train
  protocol and start.sh's own contract ("a sprint reserved by a *different* wave refuses
  to start"). `claims.mjs check` now accepts `--wave` and skips claim holders in the
  caller's own wave/train; `start.sh` passes its `--wave` through. Foreign-wave and
  solo-sprint claims still block exactly as before. Both files are managed —
  `/template-upgrade`'s three-way merge applies them. No migrations.

The fixes below also shipped in v1.3.1 (they landed via PR #1 before the version
bump) but were originally omitted from this entry; added retroactively.

- **Fix (both tiers): update checks no longer go permanently stale for the most
  active users.** `update-check.sh` rewrote its cache timestamp on every run,
  including cache hits — anyone running `/sprint` more often than the 1-hour TTL
  kept sliding the window forward and never hit the network again, so new template
  versions were never surfaced. The cache is now written only after a real fetch.
- **Fix (both tiers): update checks and upgrades now work when the template repo is
  private.** `update-check.sh` and `upgrade.mjs` fetched over
  `raw.githubusercontent.com` / codeload tarballs, which serve nothing for private
  repos without a token. Both now use a single bounded shallow `git fetch` that
  reuses the same credential helper or SSH auth you cloned with. This also removes
  the unbounded `ls-remote` call, satisfying the update check's "must never block"
  contract by construction.
- **Fix (both tiers): template-shipped `deny`/`ask` permissions are no longer
  dropped on upgrade.** `upgrade.mjs`'s settings merge unioned only
  `permissions.allow`; `deny` and `ask` entries shipped by the template were
  silently discarded, weakening the permission posture of upgraded repos. All three
  lists are unioned now.
- **Fix (both tiers): a failing `git merge-file` during upgrade no longer
  masquerades as conflicts.** `git merge-file` exits negative on error (e.g. binary
  input), which was recorded as "255 conflict(s)", journaled, and the renderHash
  bumped — your local file silently kept its old content while the manifest claimed
  the new render had been applied. Such errors now abort the apply with exit 1.
- **Fix (both tiers): `/plan`'s batch sprint-creation commit now carries
  `[skip ci]`.** It was the one ledger-only commit missing the marker, costing a CI
  run per plan despite the push-batching policy.
- **Fix (full tier): worktree paths containing spaces no longer break
  `merge-sprint.sh`.** The porcelain output parse truncated the worktree path at
  the first space, so any checkout under a path like `~/Documents/Claude Code/…`
  failed `prepare` with "no worktree found".
- **Fix (full tier): a merge that fails before starting is no longer misdiagnosed
  as merge conflicts.** A `git merge` that aborts up front (dirty worktree, etc.)
  leaves no `MERGE_HEAD`; `merge-sprint.sh`'s conflict path then ran
  `git commit --no-edit` with no merge in progress and died cryptically under
  `set -e` with the lock still held. The no-`MERGE_HEAD` case is now detected and
  the real worktree status reported.
- **Fix (full tier): post-wave review no longer passes on an empty diff.** "Review
  the merged wave result on main" had no defined base — after landing, the
  reviewer's branch-vs-main diff was empty, so wave reviews trivially passed.
  `reserve-wave.sh` now records a `pre_wave_sha` (as a trailer on the reservation
  commit), ORCHESTRATION.md Step 6 and the train checkpoints dispatch the reviewer
  with it, and the `reviewer` agent refuses to pass an empty default-branch diff.
- **Fix (full tier): the master's doc-sync/ADR duties no longer contradict its
  context diet.** ORCHESTRATION.md Step 5.2 required the master to run doc sync and
  the `/adr` check — both diff work — while the context-diet rule forbids the
  master from reading diffs, so different sessions resolved the conflict
  differently. Diff-dependent duties are now delegated to a short-lived subagent
  whose ≤10-line return the master adjudicates, and a new `doc-sync` agent
  definition backs the role (previously dispatched by name with no definition,
  violating ORCHESTRATION's own invariant).
- **Fix (full tier, docs): corrected ORCHESTRATION.md's stale model-override
  premise.** It claimed the Agent tool has no spawn-time model override — it does
  (the `model` parameter). The cost-control guidance now states the real rule:
  never pass `model` when dispatching wave agents.
- PR #1 also added the template's first regression test suite (`tests/`, covering
  the update-check cache, the settings union, the merge-file error path, and the
  worktree path parse). Tests live only in the template repo and do not ship
  downstream. All shipped changes above are to managed files — `/template-upgrade`'s
  three-way merge applies them. No migrations.

## [1.3.0] - 2026-07-22

- **New `/sprint train S-A S-B … [--every K] [--fast-gate]` (full tier):** an autonomous
  runner for serial sprint chains — members that cannot parallelize because each depends
  on the previous or their `touches:` overlap. Where running such a chain sprint-by-sprint
  costs one worktree, one merge-queue transaction, one push, and one CI run *per sprint*,
  a train uses one reservation, one long-lived worktree/branch for the whole chain, and
  batches landings every K sprints (default 3) into one merge + one push + one CI run —
  N sprints cost ceil(N/K) CI runs. All planning and user decisions are front-loaded into
  a single batched round; the master then drives one `sprint-executor` at a time
  unattended, stopping only for four hard-stop events (repeat PLAN_GAP, uncured red CI,
  a not-ready re-plan verdict, or an irreversible tradeoff). Full protocol in
  `docs/sprints/ORCHESTRATION.md` "The serial train".
- `merge-sprint.sh land`/`finish` accept `--sprints S-A,S-B,…` to land several sprints
  from one branch in a single `--no-ff` merge and a single completion commit (train
  checkpoints). Without the flag, behavior is unchanged — solo and wave flows are
  untouched.
- `sprint-executor` and `sprint-planner` agent definitions gained train-mode notes
  (shared-worktree etiquette, reviewer diff-base SHA, delta refresh against branch
  state); PROTOCOL.md cross-references the train from "Parallel Sprints" and Phase 3.
- All changes are to managed files — `/template-upgrade`'s three-way merge applies them.
  No migrations.

## [1.2.0] - 2026-07-10

- `/plan` gained a scope gate (Phase 2 step 1): before cutting sprints it runs the
  decision ladder over each major piece (cut deliverables that rebuild existing
  capability), routes deferrable work to `docs/TODOS.md`, flags complexity smells
  (a sprint touching >8 files, or >2 new services/stores/frameworks in the plan,
  forces one reduce-or-proceed question), and checks completeness (new artifacts
  must include their build/publish/deploy story or an explicit Out of Scope owner).
- `/plan` gained a blocking exit gate before its commit: a coverage map proving
  every source-plan requirement landed in a sprint (orphans and ghost sprints block),
  a placeholder scan over generated sprint bodies ("appropriate", "as needed",
  "similar to S-NNN" are gaps), and a Produces/Consumes signature-consistency check.
  Sprint cutting also gained a boundary test (a reviewer could accept one sprint
  while rejecting its neighbor) and a >~10-sprints phasing smell.
- `/sprint plan`'s readiness checklist gained two items in both tiers: **no
  placeholders** (every Changes/Interface text executable as written) and a
  **fresh-reader pre-mortem** (re-read the file as an executor with zero
  conversation context; find and fix the likeliest gap before certifying). The
  `sprint-planner` wave agent applies the same bar.
- New planning feedback loop: brief failures (an executor PLAN_GAP in full tier, a
  mid-sprint stop caused by a stale/thin brief in lite) append one line to
  `docs/sprints/PLANNING_LEARNINGS.md` (created lazily, capped at 20 entries), and
  `/sprint plan` + the wave planner read it before planning — briefs stop failing
  the same way twice.
- Sprint files gained a `## Context` section (SPRINT_TEMPLATE.md): source plan path,
  originating task IDs, and the source plan's global constraints copied verbatim —
  the sprint file is the executor's entire brief, so constraints must travel with it.
  Existing sprint files without the section remain valid; no backfill needed.
- Decision-ready Open Questions now carry a recommended option, a one-line why, and
  the stake if wrong (template comment, `sprint-planner` question harvest + return
  format, wave decision round).
- The decision ladder (`docs/ENGINEERING_PRINCIPLES.md`) gained two tie-breakers:
  reversible over locked-in, and small blast radius.
- All changes are to managed files — `/template-upgrade`'s three-way merge applies
  them and your local customizations survive as usual. No migrations.

## [1.1.0] - 2026-07-04

- `docs/ENGINEERING_PRINCIPLES.md` now opens with a 7-rung decision ladder run
  before writing code (build at all? > reuse the codebase > stdlib > platform >
  installed dep > one line > minimum code), and gains two sections: root-cause-
  over-symptom bug fixing (grep all callers, fix shared code once) and hard
  safety carve-outs that are never simplified away (trust-boundary validation,
  data-loss error handling, security, accessibility, explicit requests). The
  smell table gained matching rows.
- `/review` and the `reviewer` agent check the ladder (reimplementation of
  something that already exists) and root-cause placement of bug fixes, and are
  told not to flag the safety carve-outs as YAGNI/KISS violations.
  `/code-simplifier` and `/debug` carry the matching guardrails; the sprint
  PROTOCOL's GREEN step points at the ladder.
- Skills gained explicit Boundaries and null-result rules (sprint, plan, adr,
  debug, review, explain-changes, code-simplifier): each states what's out of
  scope and which skill to hand off to, and what a clean/empty result looks like
  so agents don't invent findings or manufacture edits.
- All changes are to managed files — `/template-upgrade`'s three-way merge
  applies them and your local customizations survive as usual. No migrations.

## [1.0.1] - 2026-07-04

- `scripts/template/upgrade.mjs` now passes strict repo-wide Biome lint rules
  (`Object.hasOwn` instead of prototype `hasOwnProperty`, template literals
  instead of string concatenation, `matchAll` instead of an assign-in-expression
  `exec` loop, and removal of an unused `void`'d variable). Behavior-identical —
  a post-fix render of v1.0.0 is byte-identical to the pre-fix render. If your
  repo lints `scripts/` with Biome (e.g. a whole-repo `pnpm check`), upgrading
  clears those errors; if you already applied the same fixes locally, the
  three-way merge lands clean.

## [1.0.0] - 2026-07-04

- Versioned template: a root `VERSION` file plus a committed
  `.claude/template-manifest.json` in every downstream install pin exactly which
  template version, commit, tier, and placeholder values were installed.
- Automated update checks: `scripts/template/update-check.sh` runs silently before
  every `/sprint` command and surfaces newer template versions (with snooze and
  opt-out); a new `/template-upgrade` skill walks the whole upgrade.
- Three-way upgrade engine (`scripts/template/upgrade.mjs`): fetches old and new
  template versions, re-renders both with your placeholder values, and merges —
  your local customizations are preserved, conflicts get standard markers, and
  nothing is ever deleted without asking.
- Wave push batching: parallel waves now push `main` at three checkpoints instead
  of after every lifecycle commit (~13 → 1 CI-triggering pushes per wave), via the
  new `scripts/sprint/push-main.sh`.
- Sprint ledger commits now carry `[skip ci]` — lifecycle bookkeeping (start,
  reserve, unstart, claims, plan, INDEX/ROADMAP regen) no longer burns CI
  minutes. The `sprint: complete` commit deliberately does not: its push lands
  the code and must trigger CI.
- CI-hygiene audit at bootstrap and on every upgrade: proposes `paths-ignore`
  filters and `concurrency` groups for your GitHub workflows (offered, never
  auto-applied).
- Migrations convention: `migrations/vX.Y.Z.sh` scripts run inside the downstream
  repo when an upgrade crosses that version — for structural changes a file merge
  can't express (frontmatter backfills, skeleton regens, renames).
