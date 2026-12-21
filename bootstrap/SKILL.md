---
name: bootstrap-project
description: >
  Install the reusable project workflow (sprint kanban, /sprint /plan /adr skills,
  DOC_HEALTH, ADRs, commit gate; full tier adds parallel-sprint machinery; the optional
  orca tier adds an Orca + Linear layer) from ~/Documents/code_base_master/project-template
  into a target repo. Use when asked to "bootstrap a project", "set up the sprint
  workflow", "install the project template", or "upgrade to the full sprint tier" /
  "add the Orca add-on" (--upgrade).
argument-hint: "[target-path] [--upgrade]"
allowed-tools: "Read Edit Write Glob Grep Bash AskUserQuestion"
---

# Bootstrap Project Skill

Installs the project-template workflow into a target repo. The template lives at
`~/Documents/code_base_master/project-template` (TEMPLATE below); read its
`template.config.json` first — it is the placeholder manifest this skill executes.

If invoked with `--upgrade`, skip to **Upgrade (lite → full)** at the bottom — or, for a repo
whose manifest says `full`, to **Upgrade (full → orca)** right after it.

Tiers: **lite** (one sprint at a time) ⊂ **full** (parallel agents) ⊂ **orca** (full + the
optional Orca + Linear add-on, `orca-overlay/`: a one-way Linear mirror of the board,
escalations pushed to you, scheduled unattended waves). `template.config.json` `tiers`
lists each tier's copy-set. **Everywhere below, "full tier" also means the orca tier**
unless a step says otherwise — orca is full plus extra files.

## Step 1: Interrogate (detection first, then one grouped AskUserQuestion)

Detect before asking:
- Target path: the argument, else cwd.
- Existing repo? `git rev-parse --is-inside-work-tree`.
- Package manager: lockfile present (`pnpm-lock.yaml` → pnpm, `package-lock.json` → npm,
  `yarn.lock` → yarn, `Cargo.lock` → cargo, `uv.lock`/`poetry.lock` → that tool; none →
  ask).
- Gate commands: propose from `package.json` scripts (lint/test/typecheck) or the stack's
  conventional commands; the user edits/confirms.
- Scoped gate command (see Step 5): `node scripts/sprint/gate-scope.mjs suggest` detects the test
  runner and proposes a concrete command. It is offered with yes as the default, and it is only
  written after the user has been shown the command and has not said no (setting it is the user's
  decision — `docs/DECISION_POLICY.md`).
- Default branch: `git symbolic-ref --short refs/remotes/origin/HEAD` (fallback: current
  branch). Only surface it if ≠ `main`.

Also detect `command -v orca` (the Orca CLI on PATH): offer the orca tier only when it is
there; otherwise mention that it exists and needs Orca installed.

Then ask (grouped): project name; one-line description; tier (lite = one sprint at a time,
no extra machinery; full = parallel agents, file claims, lock, worktrees; orca = full plus
the Orca + Linear add-on — and then the **Linear team key** the board should mirror into,
e.g. `ENG`; blank turns the Linear mirror off, which is a fine way to install it before
Linear is connected); confirm gate
commands; the cheap **pre-push** checks (the fast subset of CI to run on every push — propose
the project's quickest structural/lint checks, mirroring the CI steps that most often go red,
e.g. lint/typecheck/unit; catching a failure locally is the top CI-cost lever, since a red push
re-runs the whole workflow. "none" → a gitleaks-only pre-push gate); full
tier only — where the schema/migrations live (for `claims-tokens.json`; "none" is valid);
full tier only — the **required CI workflows** for `verify-ci.sh` (detect: list
`.github/workflows/*.yml` with an `on: push` trigger on the default branch and propose their
`name:` + filename; plus an optional GitHub deployment environment to check, e.g. `Production`,
or none); full tier only — the **worktree dependency model**: *install* (default — each sprint
worktree runs its own install) or *link* (worktrees share the primary checkout's install via
symlinks — for large monorepos where per-worktree installs are slow; then ask which dependency
dirs to link, which generated dirs to keep worktree-local, and the reduced commit/pre-push
commands that run in a linked worktree **without** the package manager, e.g. the linter's
direct binary). Also ask which untracked env files a worktree needs copied (e.g. `.env`).

## Step 2: Preflight

- New directory → `git init`.
- **Refuse** if `docs/sprints/` or `.claude/skills/sprint/` already exists — offer
  `--upgrade` (lite→full, full→orca) or manual cleanup instead. Never overwrite an installed workflow.
- Note whether `CLAUDE.md`, `GEMINI.md`, `AGENTS.md`, `.claude/settings.json`,
  `.agents/hooks.json` exist (steps 6/8 handle merging).

## Step 3: Copy

1. Copy `TEMPLATE/lite/` contents into the repo root — **except** `CLAUDE.project-block.md`
   and `GEMINI.project-block.md` (handled in step 6), and **except `.claude/settings.json`
   or `.agents/hooks.json` when the repo already has them**: never overwrite them. Copy the
   template's files to scratch paths instead (e.g. `"$TMPDIR/template-settings.json"` and
   `"$TMPDIR/template-hooks.json"`), apply the step-4 placeholders to those copies, and
   merge them in step 8.
   Never overwrite the repo's own architecture page or glossary either: skip
   `docs/ARCHITECTURE.md` when the repo has `docs/ARCHITECTURE.md` or a root `ARCHITECTURE.md`,
   and skip `docs/glossary.md` when it has `docs/glossary.md`, `GLOSSARY.md` or `glossary.md`.
   A skipped file gets no manifest entry in step 5.5; the repo's own file is used instead.
2. Full tier: copy `TEMPLATE/full-overlay/` contents on top (it overwrites
   `docs/sprints/PROTOCOL.md`, `docs/sprints/INDEX.md`, `.claude/skills/sprint/SKILL.md`,
   `.agents/skills/sprint/SKILL.md` and adds the agents, workflows, scripts, `ROADMAP.md`,
   `docs/sprints/ORCHESTRATION.md` (the run card) and the reference files under
   `docs/sprints/orchestration/`, and the wave driver `scripts/sprint/wave.mjs` with `scripts/sprint/wave/`).
2.5. Orca tier: copy `TEMPLATE/orca-overlay/` contents on top of that. It adds
   `scripts/orca/*`, `scripts/hooks/orca-sync.mjs` and `docs/sprints/ORCA.md`, and ships its own
   copies of `.claude/settings.json` and `.agents/hooks.json` (lite's plus the Orca hook). The
   rule from item 1 still holds: where the repo already had either file, the overlay's copy
   goes to the same scratch path (replacing lite's scratch copy) and is merged ONCE in step 8.
   `orca.yaml` (repo root) is **seeded**: if the repo already has one, never overwrite it —
   skip the copy and print the two lines to add under its `scripts:` key
   (`setup: bash scripts/orca/worktree-setup.sh <package manager> install`; if it already
   has a `scripts.setup`, show the user how to chain this command after it instead).
3. `chmod +x scripts/sprint/*.sh scripts/template/*.sh scripts/hooks/*.mjs scripts/hooks/*.sh`
   (and, orca tier, `scripts/orca/*.sh`) — the `postCopy.chmod+x` globs in `template.config.json`.

## Step 4: Replace placeholders (deterministic)

For each placeholder in `template.config.json`, literal find/replace in exactly the listed
files (skip files not present in the chosen tier). Then the hard check:

```
grep -rn '{{' docs/ .claude/ .agents/ scripts/ CLAUDE.md AGENTS.md GEMINI.md 2>/dev/null
```

must return **nothing**. If it returns anything, fix before proceeding — a leftover
placeholder is a bootstrap bug, not a cosmetic issue.

## Step 5: Per-project files

- `scripts/sprint/gate.sh` already received `{{GATE_COMMANDS}}` in step 4 — verify it runs
  (`bash -n scripts/sprint/gate.sh`).
- **Scoped gate (all tiers — propose once, default yes).** `gate.sh --scoped` runs a *narrow*
  command against the files a sprint changed while it is being built, and the full gate runs once
  at landing instead of before every commit. It is off until `scripts/sprint/gate.json` (seeded
  blank) names a command — and a blank file means `--scoped` IS the full gate, so a repo that never
  sets it pays for the full gate on every commit. Do not leave it blank by accident:
  1. Run `node scripts/sprint/gate-scope.mjs suggest --json` in the target repo. It looks for the
     repo's test runner at the root — pytest, Vitest, Jest, `go test`, `cargo test` — and answers
     with a `status`:
     - `proposal`: one runner found. The JSON carries `runner`, `evidence` (what it found),
       `command`, `include` and a `note`. Show the user the runner, the exact command, the include
       globs and the note, and ask with **yes as the default** ("Turn on the scoped gate for
       `<runner>`? The full gate still runs once at landing, and a `critical` or `risk: high`
       sprint, a deleted file, a lockfile or CI change, or a change no include glob covers still
       gets the full gate."). On yes (or when the user just continues) run
       `node scripts/sprint/gate-scope.mjs suggest --apply`. On no run
       `node scripts/sprint/gate-scope.mjs suggest --decline`, so `/template-upgrade` does not ask
       again.
     - `multiple` (more than one language's runner): one scoped command covers one runner, so a
       change in the other language would go untested until landing. Say so, show each entry of
       `candidates` (runner, command, include), and ask which single runner to scope, if any.
       The pick is written with `node scripts/sprint/gate-scope.mjs suggest --apply --runner <runner>`.
       Neither: `suggest --decline`.
     - `none` (no recognised runner): ask for the repo's own test command and write it with
       `configure` only if they give one; otherwise leave it blank (`--scoped` stays the full gate).
  2. The commands were checked against each tool's own docs: `vitest related --run
     --passWithNoTests`, `jest --passWithNoTests --findRelatedTests`, `pytest <test files>`, `go
     test <package dirs>`, `cargo test --manifest-path <crate>`. pytest gets test files only
     (`include` selects `tests/**` and `test_*.py`), because it exits 5 when it collects nothing:
     a change to source alone then runs the full gate, by design. In *link mode* worktrees the
     reduced worktree gate decides and `--scoped` never applies. Leave `alwaysFull` at the
     template's list (lockfiles, CI, migrations, shared config) unless the user asks to change it.
- `scripts/sprint/pre-push-gate.sh` already received `{{PREPUSH_GATE_COMMANDS}}` in step 4 (if
  the user said "none", replace the placeholder with `:` so the gate stays valid and runs
  gitleaks only). Then **wire it up as an actual pre-push hook**, by stack:
  - Node + husky (`.husky/` present): add/append a `.husky/pre-push` that runs
    `scripts/sprint/pre-push-gate.sh "$@"`.
  - Otherwise: `git config core.hooksPath` to a hooks dir containing a `pre-push` that calls
    it, or drop a thin executable `.git/hooks/pre-push` wrapper
    (`exec "$(git rev-parse --show-toplevel)/scripts/sprint/pre-push-gate.sh" "$@"`).
  Offer to do the wiring based on the detected stack; otherwise print the one-liner for the user.
- Orca tier: set `linear.team` in `scripts/orca/config.json` to the team-key answer (leave it
  `""` for none). `linear.project` already holds the project name from step 4. Do not run a
  sync here — the first one is the user's, by hand, after Linear is connected (`docs/sprints/ORCA.md`).
  `orca.yaml` got `{{PACKAGE_MANAGER}}` in step 4 (`<pm> install`); for a non-JavaScript stack
  replace that install with the stack's real command (`uv sync` — `uv install` is not a uv
  command — `pip install -r requirements.txt`, `cargo fetch`, …). It runs only in install mode — `worktree-links.json` with `links` makes
  `scripts/orca/worktree-setup.sh` link instead of install.
- Full tier: write `scripts/sprint/claims-tokens.json` from the schema answer — always a
  `deps` token (manifest + lockfile); a `schema` token if applicable; drop the REPLACE
  placeholders entirely if a token doesn't apply.
- Full tier: write `scripts/sprint/ci-gates.json` from the CI answer —
  `{"workflows": [{"name": "<workflow name:>", "file": "<file>.yml"}], "deployEnvironment":
  null | "<env>", "timeoutSeconds": 1800, "graceSeconds": 300}`. No CI → leave `workflows`
  empty (`verify-ci.sh` then exits 2 "not configured"; PROTOCOL Step 6 is skipped).
- Full tier: write `scripts/sprint/worktree-links.json` — `envFiles` from the env answer in
  both modes; in link mode also `links` (e.g. `["node_modules", "packages/app/node_modules"]`),
  `keepIfReal` (generated dirs) and `scanExclude` (e.g. `["*/.pnpm/*"]` for pnpm). Install
  mode keeps `links: []`. The two worktree gate placeholders (`{{WORKTREE_GATE_COMMANDS}}`,
  `{{WORKTREE_PREPUSH_GATE_COMMANDS}}`) got the reduced commands in step 4 — blank in install
  mode and in the lite tier (blank = run the normal gate).
- **Shape limits (all tiers)** — `scripts/sprint/quality-check.mjs` is a ratchet that refuses a
  commit adding long or branchy functions, inheritance for reuse, or narrating comments;
  existing code never blocks (only what a change adds is judged, so there is no baseline file).
  1. Detect the stack and write the repo's config over the pristine skeleton the copy just
     installed: `node scripts/sprint/quality-check.mjs --init --force`. It enables `ruff`
     (Python; `uv run --no-sync ruff` when the repo uses uv, so the check never syncs or
     installs), `biome` or `eslint` (`./node_modules/.bin/…`, called directly — never the
     package manager), and seeds `builtin.inheritance.frameworkBases` from the dependency
     manifests (pydantic, Django, SQLAlchemy, torch, React). Show the user what it detected and
     the thresholds (50 lines / 10 branches / nesting 4 / 5 parameters / complexity 10, cognitive
     15 — all in `scripts/sprint/quality.json`, the one place to tune; loosening one later is
     the user's decision). No Python/JS manifest → only the built-in checks run, which is fine.
  2. Install the git pre-commit hook: `bash scripts/sprint/install-git-hooks.sh` (one install
     covers every linked worktree; skip outside a git repo). It never overwrites: exit 3 = a
     pre-commit hook that is not ours exists, exit 4 = `core.hooksPath` is set. For husky, add the
     printed line (`bash "$(git rev-parse --show-toplevel)/scripts/hooks/git-pre-commit.sh"`) to
     `.husky/pre-commit` — offer to do it, never silently. Neither exit is a bootstrap failure.
  3. Run `node scripts/sprint/quality-check.mjs --all` once and show the count as information
     ("N existing violations the ratchet will leave alone") — never as a failure.
  The gate calls the same check (`gate.sh` runs it first, against the main branch).
- Default branch ≠ main: set `SPRINT_MAIN_BRANCH` in the `env` object of
  `.claude/settings.json` — add the key to the existing `env` object if there is one,
  otherwise add `"env": { "SPRINT_MAIN_BRANCH": "<branch>" }`. The full-tier scripts and
  the main-branch guard hook (`scripts/hooks/guard.mjs`) both read it.

## Step 5.5: Write the installed manifest

Write `.claude/template-manifest.json` — the record `scripts/template/update-check.sh` and
`/template-upgrade` operate on. It MUST be written **now**: after the copy (step 3) and
placeholder substitution (steps 4–5), but **before** semantic seeding (step 7). Seeding
rewrites DOC_HEALTH/PROTOCOL/review-skill content; hashing those files *after* seeding
would make the seeded state look like the pristine render, so a future upgrade would
treat template-side changes to them as clean overwrites and clobber the seeded content.
Hashed pre-seeding, the seeded edits register as local modifications — which the
upgrade's three-way merges preserve.

1. Read `TEMPLATE/VERSION` and `git -C TEMPLATE rev-parse HEAD`. Warn if the template
   checkout is dirty (`git -C TEMPLATE status --porcelain` non-empty) or ahead of
   `origin/main` (`git -C TEMPLATE rev-list origin/main..HEAD --count` > 0) —
   update-check and `/template-upgrade` fetch from GitHub, so a manifest pinned to an
   unpushed commit can't be used as a merge base until the template is pushed.
2. Write the manifest:

   ```json
   {
     "configVersion": 2,
     "template": { "version": "<VERSION>", "commit": "<40-hex HEAD sha>", "repo": "<templateRepo from template.config.json>" },
     "tier": "<lite|full|orca>",
     "updateCheck": true,
     "placeholders": { "{{PROJECT_NAME}}": "...", "{{PROJECT_DESCRIPTION}}": "...", "{{GATE_COMMANDS}}": "...", "{{PREPUSH_GATE_COMMANDS}}": "...", "{{WORKTREE_GATE_COMMANDS}}": "", "{{WORKTREE_PREPUSH_GATE_COMMANDS}}": "", "{{PACKAGE_MANAGER}}": "..." },
     "files": { "<destPath>": { "source": "lite/<destPath> | full-overlay/<destPath>", "class": "managed", "renderHash": "<sha256>" } }
   }
   ```

   - `placeholders`: the **actual substituted values** (e.g. `:` if the user said "none"
     for pre-push checks) — upgrades re-render both template versions with exactly these.
   - `files`: one entry per file copied in step 3 (excluding `CLAUDE.project-block.md` and
     `GEMINI.project-block.md`),
     keyed by dest path relative to the repo root; `source` is its template-relative
     origin (full tier: `full-overlay/...` for files the overlay provided/overwrote; orca tier:
     `orca-overlay/...` for what that overlay provided/overwrote, `.claude/settings.json` and
     `.agents/hooks.json` included).
     `source` is informational only (nothing reads it back): entries added later by
     `/template-upgrade` legitimately omit it, and may carry an explicit
     `"ignored": false` — both are normal, not corruption.
     `class` comes from `template.config.json` `fileClasses` (`seeded` list / `merged`
     map); everything else is `managed`.
   - `renderHash` = `node scripts/template/upgrade.mjs hash <destPath>` for every entry,
     computed at this point.

## Step 6: Instruction files (CLAUDE.md or AGENTS.md, and GEMINI.md)

The `<!-- BEGIN project-template -->` / `<!-- END project-template -->` markers are
load-bearing: `/template-upgrade` (`upgrade.mjs merge-claude-block` / `merge-gemini-block`)
greps for exactly those two literals to swap the block on upgrades. **Every path below must
emit them.**

**Where the Claude block goes.** Claude Code reads a repo's `AGENTS.md` only when no
`CLAUDE.md`, `CLAUDE.local.md` or `.claude/CLAUDE.md` exists in the repo or any folder above
it, so creating a `CLAUDE.md` in a repo that uses `AGENTS.md` switches that file off. Ask the
script copied in step 3:

```
node scripts/template/instruction-files.mjs where
```

- **`AGENTS.md`**: the repo has an `AGENTS.md` and no CLAUDE file is in force. Tell the user,
  with yes as the default, that the block goes into `AGENTS.md` and no `CLAUDE.md` is created,
  and why. On a no, use `CLAUDE.md` as below. Antigravity reads `AGENTS.md` too, so in this
  mode it sees the Claude block as well as its own `GEMINI.md` block; say so.
- **`CLAUDE.md`**: everything else. If the repo has an `AGENTS.md`, prepend `@AGENTS.md` as the
  first line of a new `CLAUDE.md`, above the BEGIN marker, so Claude Code still reads it.

Then, for the chosen file (from `TEMPLATE/lite/CLAUDE.project-block.md`) and for `GEMINI.md`
(from `TEMPLATE/lite/GEMINI.project-block.md`; Antigravity loads `AGENTS.md` automatically, so
`GEMINI.md` needs no include):

- **Absent**: create the file containing the rendered block wrapped in the markers below.
- **Present**: append the block wrapped in markers, never modifying existing content:

  ```
  <!-- BEGIN project-template -->
  ...block (drop the duplicate H1 if the file already has one)...
  <!-- END project-template -->
  ```

  Show the user the diff before writing.

**Project-owned sections.** After the END marker of the file that carries the Claude block,
append each of these two sections whose heading the file does not already have. They sit
outside the markers, so upgrades never touch them; `/correct` and doc-sync fill them in.

```markdown
## Hard rules

Rules an agent must never break in this repo. Each row names what enforces it: a lint, a
hook, a permission deny rule, a test, or "not yet", which is a job for `/correct`. Add a rule
after an agent gets something wrong, not in advance, and drop one once its mistake can no
longer happen.

| # | Rule | Enforced by |
|---|------|-------------|

## Read this when working on

| Working on | Read |
|---|---|
```

## Step 7: Seed semantic content (LLM judgment — the only non-deterministic step)

Scan `README.md` and `docs/*.md` (top level only) for pre-existing documentation:
- Add a "Needs review" row per doc to `docs/DOC_HEALTH.md`.
- Seed the tag→doc table in `docs/sprints/PROTOCOL.md` (replace the
  `<!-- BOOTSTRAP: ... -->` starter rows with real mappings; keep tags aligned with
  the starter tags in `docs/sprints/sprint-file-guide.md` §Frontmatter).
- If the repo has established conventions (an `AGENTS.md`, a style doc), seed the
  "Project-Specific Checks" section of `.claude/skills/review/SKILL.md` with 3–5 concrete,
  checkable rules; otherwise leave its `_(none yet)_` stub.
- `docs/sprints/VERIFY.md` (seeded, project-owned): leave the unfilled template as it is
  unless the repo already says how to install, start and test itself (a README, `package.json`
  scripts, a Makefile). Then fill the sections from what is written there, names and commands
  only, and delete the "Not yet filled in" notice. Never guess a command that is not written down:
  the first agent that runs the app writes the real steps.
- `docs/ARCHITECTURE.md` and `docs/glossary.md` (seeded, project-owned): leave the unfilled
  templates as they are and add a "Needs review" row for each to `docs/DOC_HEALTH.md` (Notes:
  "unfilled"). The first `/adr` or sprint doc sync that touches a component or names a
  concept fills them from the code. If step 3 kept the repo's own root
  `ARCHITECTURE.md` or glossary, register that file instead.
- If step 6 added the `## Read this when working on` section, add one row per pre-existing doc
  found above: the kind of work it serves, then its path. Leave it empty when there are none.
- Show the user the tables for confirmation.

## Step 8: settings.json & .agents/hooks.json merge

- `.claude/settings.json`:
  - Absent → the copied skeleton stands.
  - Pre-existing → merge the template's rendered copy (set aside in step 3) with the engine,
    never by hand:
    `node scripts/template/upgrade.mjs merge-settings --new "$TMPDIR/template-settings.json"`.
    Show the user `git diff .claude/settings.json` and ask before keeping it.
- `.agents/hooks.json` (Antigravity):
  - Absent → the copied skeleton stands.
  - Pre-existing → merge with:
    `node scripts/template/upgrade.mjs merge-hooks --new "$TMPDIR/template-hooks.json"`.
    It preserves the repo's own named hook entries and installs/updates the template-owned
    `scripts/hooks/` entries. Show the diff and confirm.
- Either way, tell the user what the hooks do — they change how every session behaves:
  `scripts/hooks/guard.mjs` runs before each Bash and file-edit call and refuses a
  force-push or deletion of the main branch (both tiers); in the full tier it also refuses
  edits outside a sprint's `touches:` inside its worktree, lifecycle scripts and pushes run
  by subagents, and a `sprint-executor`'s DONE while its completion record fails the lint.
  Subagents are also refused `git commit --no-verify`, `install-git-hooks.sh --uninstall` and
  edits to `scripts/sprint/quality.json` (both tiers). The git pre-commit hook itself is not a
  Claude/Antigravity hook: it runs for every `git commit`, human or agent, and a human can
  still bypass it with `--no-verify`.
  `scripts/hooks/agent-log.mjs` records subagent start/stop times (full tier). Orca tier:
  `scripts/hooks/orca-sync.mjs` runs after each Bash call and acts only after a sprint
  lifecycle script (`start`, `unstart`, `merge-sprint`, `reserve-wave`, `push-main`): it
  starts a background Linear sync (only while `scripts/orca/config.json` has a `linear.team`)
  and a background refresh of the Orca sidebar status line (`status.mjs`; switch it off with
  `notify.statusLine: false`), and returns at once. Off-switch for an emergency:
  `SPRINT_GUARD=off` in the environment (the guard) — or blank `linear.team` (the sync).
- Unattended wave/train runs need auto mode, and Claude Code ignores
  `permissions.defaultMode: "auto"` in a project settings file — tell the user to set it in
  `~/.claude/settings.json` if they want it.

## Step 9: Validate

- Lite: `bash -n scripts/sprint/gate.sh` and `bash -n scripts/sprint/pre-push-gate.sh`; the
  four sprint dirs + `docs/sprints/evidence/` + their `.gitkeep`s exist;
  `node scripts/sprint/close-check.mjs docs/sprints/SPRINT_TEMPLATE.md` exits 5 (the lint
  reads the shipped grammar — it must reject the unfilled template).
- Hooks & cross-review (all tiers): `.claude/settings.json` and `.agents/hooks.json` parse;
  `echo '{"tool_name":"Bash","tool_input":{"command":"git push --force origin main"}}' | SPRINT_MAIN_BRANCH=main node scripts/hooks/guard.mjs`
  prints a `"permissionDecision":"deny"` JSON (Claude Code guard live);
  `echo '{"hookEventName":"PreToolUse","toolCall":{"name":"run_command","args":{"CommandLine":"git push --force origin main"}}}' | SPRINT_MAIN_BRANCH=main node scripts/hooks/guard.mjs`
  prints a `"decision":"deny"` JSON (Antigravity guard live);
  `echo '{"tool_name":"Bash","tool_input":{"command":"git status"}}' | node scripts/hooks/guard.mjs`
  prints nothing and exits 0; and
  `node scripts/sprint/cross-review.mjs --role design-reviewer --host claude --lens feasibility --dry-run`
  and `--host gemini --dry-run` both exit 0 showing the alternate-provider transports.
- Shape limits (all tiers): `scripts/sprint/quality.json` parses;
  `node scripts/sprint/quality-check.mjs --base auto` exits 0 on the fresh install (nothing
  changed); `bash scripts/sprint/install-git-hooks.sh --check` prints `installed` — or `foreign`
  / `hookspath` when step 5 told the user to add the line themselves;
  `bash -n scripts/sprint/install-git-hooks.sh scripts/hooks/git-pre-commit.sh`.
- Instruction files (all tiers): `node scripts/template/instruction-files.mjs check` reports no
  `ERROR` (an error means Claude Code will not read the block). Show the user every `WARN`:
  an instruction file in a folder above the repo loads into every session here, and a nested
  `AGENTS.md` with no pointer rule may not load in cloud sessions or custom subagents. For
  `pointer-missing`, offer `node scripts/template/instruction-files.mjs fix`, which writes one
  rule per folder into `.claude/rules/`.
- Manifest (all tiers):
  - `.claude/template-manifest.json` parses
    (`node -e 'JSON.parse(require("fs").readFileSync(".claude/template-manifest.json","utf8"))'`)
  - every key in its `files` map exists on disk
  - `bash -n scripts/template/update-check.sh`
  - `bash scripts/template/update-check.sh` prints **nothing** (a fresh install is
    current; any output here means the manifest version/repo is wrong).
- Orca tier, additionally (on top of the Full checks below):
  - `scripts/orca/config.json` parses and its `linear.project` equals the project name
  - `echo '{"tool_name":"Bash","tool_input":{"command":"ls"}}' | node scripts/hooks/orca-sync.mjs`
    prints nothing and exits 0; `.claude/settings.json` has a `PostToolUse` group running
    `scripts/hooks/orca-sync.mjs`, and `.agents/hooks.json` has `project-template-orca-sync`
  - `node scripts/orca/linear-sync.mjs status` exits 0 (it reports `orca` / `linear` as
    unreachable when they are — that is information, not a failure) and
    `node scripts/orca/ready-check.mjs` prints one `ready-check: no — …` line (empty board)
  - `bash -n scripts/orca/worktree-setup.sh`; `node scripts/orca/usage.mjs` exits 0 (any
    verdict, `unknown` included); `node scripts/orca/register.mjs --check` exits 0 and prints
    one line (it writes nothing); `node scripts/orca/status.mjs --dry-run` and
    `node scripts/orca/now.mjs` exit 0 and write nothing
  - with the `orca` CLI absent — `PATH=/nonexistent "$(command -v node)"
    scripts/orca/linear-sync.mjs sync --dry-run`, run with a non-blank `linear.team` — it
    prints one line and exits 0 (restore `linear.team` afterwards)
- Full, additionally:
  - `bash -n` on `unstart.sh`, `reserve-wave.sh`, `push-main.sh`, `ledger-push.sh`,
    `verify-ci.sh`, `worktree-guard.sh`, `worktree-link.sh` (all under `scripts/sprint/`)
  - `scripts/sprint/ci-gates.json` and `scripts/sprint/worktree-links.json` parse as JSON
  - `node scripts/sprint/check-ledger-links.mjs --check` exits 0
  - `scripts/sprint/lock.sh status` prints `FREE`
  - `node scripts/sprint/regen.mjs --check` exits 0 (empty skeleton is current — this also
    covers the ROADMAP Parallel Waves block)
  - `node scripts/sprint/claims.mjs waves` runs clean (prints `no pending sprints` on the empty
    skeleton)
  - `node scripts/sprint/frontmatter.mjs get docs/sprints/SPRINT_TEMPLATE.md sprint`
    prints `"S-NNN"`
  - `node scripts/sprint/frontmatter.mjs get docs/sprints/SPRINT_TEMPLATE.md plan_date`
    prints `null`

Any failure: fix before offering the commit.

## Step 9.5: CI-hygiene audit (offer, never auto-apply)

<!-- NOTE for /template-upgrade: the upgrade skill should run this same audit on every version upgrade. -->

1. If the target repo has no `.github/workflows/` directory, skip this step silently.
2. For each `*.yml`/`*.yaml` workflow with a `push:` trigger on the default branch, detect:
   - path filtering: presence of `paths:` or `paths-ignore:` under that push trigger;
   - a `concurrency:` block (top-level or per-job);
   - deploy-ish character: workflow name or steps matching
     `deploy|publish|release|docker.*push|image` (case-insensitive) — these must never be
     cancelled mid-run.
3. Build proposed patches and show a per-workflow diff, then ONE grouped AskUserQuestion
   (apply all / pick individually / skip):
   - **No path filter at all** → add under the push trigger:
     ```yaml
     paths-ignore:
       - "docs/**"
       - "**/*.md"
       - "**/*.mdx"
       - ".claude/**"
       - ".agents/**"
     ```
     NEVER add `paths-ignore` to a trigger that already has `paths:` — they are mutually
     exclusive; leave those workflows alone (their allowlist already filters).
   - **No `concurrency:`** → build/test workflows get:
     ```yaml
     concurrency:
       group: ${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}
       cancel-in-progress: true
     ```
     deploy/publish workflows get the same `group` with `cancel-in-progress: false`. Note the
     semantics: a concurrency group holds at most one running plus one pending run — a newly
     queued run REPLACES the previously pending one even with `cancel-in-progress: false`, so
     burst pushes collapse either way; `false` only protects the in-flight run from a
     mid-publish abort.
   - **`schedule:` triggers** → report the cron cadence and a rough monthly-minutes estimate,
     suggest the user consider reducing cadence — informational only, no patch.
   - **Redundant full builds** → if two or more jobs each run a full app build (`next build`,
     `vite build`, etc.) on the same push/PR trigger, OR a full build duplicates one the repo's
     deploy platform (Vercel/Netlify/Render/Fly) already runs on that same trigger, report it
     with a rough per-run minutes estimate. Informational only, no patch — dropping a build can
     remove real coverage (a second engine catches errors the other misses; a CI gate fails
     louder and earlier than a failed deploy). Surface the trade-off; let the user decide.
4. Rationale: the sprint ledger commits carry `[skip ci]` and waves batch pushes, but code
   pushes and pre-existing unfiltered workflows still burn minutes — this audit is the
   downstream repo's defense. Patches are proposed and confirmed via the grouped question
   above; never applied silently.

## Step 10: Offer commit

`chore: install project-template (<tier>) — sprint workflow, ADRs, doc health`

Tell the user to run `/memory` in their next Claude Code session and check that the file
carrying the block (`CLAUDE.md` or `AGENTS.md`) is listed. Nothing in this skill can see what a
session loads, and a CLAUDE file in a folder above the repo can switch `AGENTS.md` off.

Then suggest next steps: `/plan` to seed the backlog from a plan document (it now splits work
for parallel agents), or `/sprint create` for the first sprint. Mention `/debug` (root-cause a
failure before fixing) and — full tier — `/sprint wave` to fan a parallel wave of independent
sprints out to subagents.

The lite payload also installs `docs/principles/` (a seven-file design-principles index, with
`NOTICE.md`) and three user-invoked skills — `/correct`, `/blast-radius`, `/benchmark-checklist`
— copied unmodified from pstack (MIT). Their files carry no placeholders, so the step-4 `{{`
check passes on them as is; do not edit them. Mention them only if the user asks what the
extra skills are.

## Step 11: Orca tier — register the repo with Orca (run it, show the output)

Orca tier only. After the commit offer, the **installing agent runs** — from the repo's primary
checkout — and shows the user its full output:

```bash
node scripts/orca/register.mjs
```

It is idempotent: it adds the repo to Orca if `orca repo list` does not have it, and sets
"show external worktrees" so the workflow's own sprint worktrees appear in Orca's sidebar. With
no `orca` on PATH it prints one line and exits 0 — say so and leave it for when Orca is
installed. (`--check` reports without writing; `--dry-run` prints the commands.) Then give the
user the remaining first-run steps, in order — they are theirs, by hand
(`docs/sprints/ORCA.md` → Setup has the exact commands):

1. Fill `scripts/orca/config.json`: `linear.team` (and check `linear.states`).
2. `node scripts/orca/linear-sync.mjs sync --dry-run`, then the first real `sync`.
3. `node scripts/orca/usage.mjs` — confirm provider headroom reads sensibly.
4. Create the scheduled automation **disabled**, test it with `orca automations run`, then enable it.

---

## Upgrade (lite → full)

1. **Require `docs/sprints/in-progress/` empty** — a lite sprint in flight must close first
   (or the user explicitly accepts registering it by hand afterward).
1.5. **Require the installed template version to be current.** Compare the manifest's
   `template.version` against `TEMPLATE/VERSION`; if behind, stop and tell the user to run
   `/template-upgrade` first — tier-upgrading from a stale version would install a
   full-overlay newer than the lite base and desync the manifest's merge base. (No manifest
   at all → run the **Adopt** section below first.)
2. Copy `TEMPLATE/full-overlay/` contents over the repo;
   `chmod +x scripts/sprint/*.sh scripts/hooks/*.mjs`;
   re-apply the `{{PROJECT_NAME}}` / `{{PACKAGE_MANAGER}}` placeholders to the overwritten/added
   markdown files (PROTOCOL.md, INDEX.md, ROADMAP.md, ORCHESTRATION.md and `orchestration/*.md`, sprint SKILL.md) and
   re-run the step-4 grep check.
3. Migrate INDEX content: the lite INDEX's hand-maintained Backlog/In-Progress rows are
   regenerated from frontmatter in the full skeleton, so just verify, don't transcribe. The
   Done block is generated in both tiers (from each file's `summary:`) — keep the lite
   INDEX's `recent-done` markers as they are.
4. Ensure every backlog sprint file has a `touches: []` field (the lite template already
   includes it; add if missing). Do **not** backfill `plan_date` into existing sprint files —
   a missing/null `plan_date` degrades gracefully to `⚠ unplanned` in the waves output, which
   is correct (those sprints were never certified by `/sprint plan`); mechanically stamping a
   date would defeat the readiness gate. They get certified per-sprint by `/sprint plan` or
   the `/sprint wave` planning pass.
5. Write `scripts/sprint/claims-tokens.json`, `scripts/sprint/ci-gates.json` and
   `scripts/sprint/worktree-links.json` (ask the schema/deps, CI and worktree questions from
   step 1).
5.5. **Update the manifest**: set `"tier": "full"`; add/overwrite a `files` entry for every
   file full-overlay provided or overwrote (`source: "full-overlay/..."`), with a fresh
   `renderHash` (`node scripts/template/upgrade.mjs hash <destPath>`) computed now — after
   the placeholder re-apply in step 2, before regen writes generated content in step 6
   (same pre-seeding rationale as Step 5.5 of the install flow).
6. `node scripts/sprint/regen.mjs` — populates the generated blocks from the existing sprint
   files (the tiers share frontmatter shape, so this just works).
7. Run the step-9 full-tier validation (including the manifest checks).
7.5. Run the Step 9.5 CI-hygiene audit (workflows may have been added since bootstrap).
8. Offer commit: `chore: upgrade project-template lite → full`.

---

## Upgrade (full → orca)

Adds the optional Orca + Linear layer to a repo already on the full tier. Nothing about the
sprint workflow changes; a repo that never runs this is untouched.

1. Require `docs/sprints/in-progress/` empty (a sprint must not be mid-flight while hooks and
   settings change) and the installed template version to be current (Upgrade lite → full,
   step 1.5, applies verbatim: stop and run `/template-upgrade` first if behind). The manifest's
   `tier` must be `full`; a lite repo goes lite → full first. Check `command -v orca` — without
   the CLI the layer installs but does nothing until Orca is.
2. Ask (one grouped question): the Linear team key to mirror into (blank = install with the
   mirror off).
3. Copy `TEMPLATE/orca-overlay/` contents over the repo — except `orca.yaml` when the repo
   already has one: it is seeded and never overwritten, so print the `scripts.setup` line to
   add instead (Step 3, item 2.5). For a non-JavaScript stack fix the rendered
   `<pm> install` in `orca.yaml` as in Step 5 (uv: `uv sync`). Then re-apply the `{{PROJECT_NAME}}` (and
   `{{PACKAGE_MANAGER}}`, which `.claude/settings.json` and `orca.yaml` carry) placeholders to
   exactly the copied files, and re-run the step-4 grep check. The overlay's
   `.claude/settings.json` and `.agents/hooks.json` replace the repo's own copies if copied
   blindly — don't. Render them to scratch paths and merge with the engine instead
   (`upgrade.mjs merge-settings --new …`, `upgrade.mjs merge-hooks --new …`, step 8), which
   keeps the repo's own hooks and permissions and adds the Orca hook group; show the diff.
   `chmod +x scripts/hooks/*.mjs scripts/orca/*.sh`.
4. Set `linear.team` in `scripts/orca/config.json` (seeded file — it is never auto-merged
   afterwards; edit it freely).
5. **Update the manifest**: set `"tier": "orca"`; add a `files` entry for every file the
   overlay provided (`source: "orca-overlay/..."`, `class: "seeded"` for
   `scripts/orca/config.json` and `orca.yaml`, `merged` classes for the two merged files), with a fresh
   `renderHash` (`upgrade.mjs hash <destPath>`) computed now — after the placeholder re-apply,
   before the user edits `config.json`. For `.claude/settings.json` and `.agents/hooks.json`
   keep their existing entries (their renderHash is not used — they are merged, not planned).
6. Run the Step 9 orca-tier validation.
7. **Register the repo with Orca — run it yourself and show its output.** From the primary
   checkout: `node scripts/orca/register.mjs` (idempotent; `--check` / `--dry-run` write
   nothing; no `orca` on PATH → one line, exit 0). Then list, in order, the remaining
   first-run steps for the user — theirs, by hand (`docs/sprints/ORCA.md` → Setup): fill
   `linear.team` in `scripts/orca/config.json`; `linear-sync.mjs sync --dry-run`, then the
   first real `sync`; `node scripts/orca/usage.mjs`; create the scheduled automation disabled.
8. Offer commit: `chore: upgrade project-template full → orca`, and point the user at
   `docs/sprints/ORCA.md` → Setup.

---

## Adopt (existing installs — retrofit a manifest)

For repos bootstrapped **before** manifests existed: they have the workflow
(`docs/sprints/`, `.claude/skills/sprint/`) but no `.claude/template-manifest.json`, so
update checks and `/template-upgrade` can't run. Retrofit one:

1. **Preflight**: workflow present, manifest absent, `git status` clean. Detect the tier
   (`scripts/orca/linear-sync.mjs` present → orca; else `scripts/sprint/lock.sh` present →
   full; else lite).
2. **Ask** (grouped): confirm tier; the five placeholder values (detect where possible —
   project name from CLAUDE.md, gate commands from `scripts/sprint/gate.sh`, pre-push from
   `scripts/sprint/pre-push-gate.sh`, package manager from the lockfile); and which template
   version/commit was approximately installed (show `git -C TEMPLATE log --oneline -10` to
   jog memory; default: current template HEAD + `TEMPLATE/VERSION`).
3. **Write the manifest** (schema in Step 5.5 of the install flow) with that version/commit,
   `updateCheck: true`, and the answered placeholders.
4. **Compute renderHashes from a fresh render of THAT version** — not from the current local
   files. In a temp dir: `upgrade.mjs fetch <commit> <tmp>/old` then
   `upgrade.mjs render <tmp>/old --manifest .claude/template-manifest.json --out <tmp>/render/files`,
   and set each entry's `renderHash` to the hash of the rendered file. **Why this way**:
   `plan` treats `localHash === renderHash` as *clean-overwrite* (silent replace by the new
   version). Hashing the CURRENT local files would stamp every local customization as
   "pristine", so the first `/template-upgrade` would silently clobber them all. Hashing a
   pristine render of the adopted version means customized files hash-mismatch → *three-way*
   merge, which preserves local edits and surfaces genuine conflicts — even if the user's
   version guess was slightly off, a wrong merge base degrades to visible conflict markers,
   never to silent data loss. If the fetch/render of that version fails, set every
   `renderHash` to the sentinel `"adopted-unverified"` — nothing matches, so every changed
   file goes three-way (the safe default).
   Files present locally but not in that version's render (repo-local additions): leave them
   out of `files` entirely. Files in the render but deleted locally: add the entry with
   `"ignored": true`.
5. **Ensure the update machinery exists**: pre-manifest installs lack
   `scripts/template/update-check.sh` / `upgrade.mjs` — copy them from the rendered tree
   (or `TEMPLATE/lite/scripts/template/`), `chmod +x scripts/template/*.sh`.
6. **Ensure the instruction file has the markers** (`<!-- BEGIN project-template -->` /
   `<!-- END project-template -->`) — `merge-claude-block` needs them. The file is `CLAUDE.md`,
   or `AGENTS.md` in a repo with no CLAUDE file (`node scripts/template/instruction-files.mjs
   where`). If absent, show the user the template-derived section of that file and offer to
   wrap it.
7. Run the Step 9 manifest checks. Note: `update-check.sh` may immediately print
   `UPGRADE_AVAILABLE` if the adopted version is behind — that is correct, not a failure.
8. Offer commit: `chore: adopt project-template manifest (v<version>)` — then suggest
   `/template-upgrade` to catch up.
