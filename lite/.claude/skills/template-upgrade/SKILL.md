---
name: template-upgrade
description: >
  Upgrade this repo's installed project-template workflow (sprint kanban, skills,
  scripts) to the latest released template version — fetch, re-render, three-way
  merge, migrations, validation, commit. Use when asked to "upgrade the template",
  "update project-template", or when a "template update available" notice appears.
argument-hint: ""
allowed-tools: "Read Edit Write Glob Grep Bash AskUserQuestion"
---

# Template Upgrade Skill

Upgrades the installed project-template payload in place. The engine is
`upgrade.mjs` (subcommands: `fetch`, `render`, `plan`, `apply`, `merge-claude-block`,
`merge-gemini-block`, `merge-settings`, `merge-hooks`, `hash`, `lock`; exit codes:
0 ok, 2 conflicts, 3 needs-input, 75 lock busy, 1 error). State lives under
`<git-dir>/template-update/` — call it STATE below
(`STATE=$(git rev-parse --git-dir)/template-update`). The installed manifest is
`.claude/template-manifest.json` — MANIFEST below.

Two engines are in play. The INSTALLED one (`scripts/template/upgrade.mjs`) takes the
lock and fetches. From Step 6 on, every engine call uses the NEW version's engine —
`ENGINE="$STATE/work/new/lite/scripts/template/upgrade.mjs"` — because only it knows
the special files its own version introduces; an older engine renders them as ordinary
files and installs them (upgrades to v1.22.0 installed a stray `GEMINI.project-block.md`
this way).

Never run this inside a sprint worktree — operate on the primary checkout, on the
main branch.

## Step 1: Preflight

0. **Take the run lock**:
   `LOCK_TOKEN=$(node scripts/template/upgrade.mjs lock acquire --label "template-upgrade (Claude Code)")`.
   Keep the token for Step 10. Exit 75 → another upgrade holds the lock (stderr names
   it — often the same repo open in another harness, such as Antigravity). Stop and
   tell the user; two runs share `STATE/` and finalize over each other. Offer
   `lock steal --force` only when the user confirms that run has ended (crashed or
   abandoned), then acquire again. Every stop from here to Step 10 — up to date,
   **Not now**, **Never ask**, **Abort** — releases it first:
   `node scripts/template/upgrade.mjs lock release --token "$LOCK_TOKEN"`. (An engine
   too old to know `lock` prints its usage and exits 1: upgrade without the lock, and
   say so.)
1. MANIFEST must exist. If not, this repo predates manifests — stop and point the
   user at `/bootstrap-project`'s **Adopt (existing installs)** section.
2. `git status --porcelain` must be empty. If not, offer to `git stash` (and pop
   after Step 12) or abort.
3. If `STATE/upgrade-journal` exists, a previous apply was interrupted. Offer:
   - **Resume**: re-run `apply` with the same `STATE/plan.json` and the same
     `--old/--new` render dirs (journaled entries are skipped automatically), then
     continue from Step 7.
   - **Abort**: `git checkout --` every dest path listed in `STATE/plan.json`,
     then delete `STATE/upgrade-journal` and `STATE/plan.json`, and start fresh.

## Step 2: Check

Run `bash scripts/template/update-check.sh --force`.

- No output → report "up to date — project-template v<manifest version>" and stop.
- `UPGRADE_AVAILABLE <old> <new> <sha>` → record OLD_VERSION, NEW_VERSION, NEW_SHA
  and continue. (`JUST_UPGRADED` here means a stale marker; treat as up to date.)

## Step 3: Fetch both versions

Work dir: `STATE/work/`.

```
node scripts/template/upgrade.mjs fetch <MANIFEST template.commit> "$STATE/work/old"
node scripts/template/upgrade.mjs fetch <NEW_SHA> "$STATE/work/new"
```

Then set `ENGINE="$STATE/work/new/lite/scripts/template/upgrade.mjs"`. If the fetched
tree has no engine at that path, fall back to `scripts/template/upgrade.mjs`.

If the OLD fetch fails (rewritten upstream history — the pinned SHA is gone), warn
the user and switch to **degraded mode**: skip `plan`/`apply` (no merge base) and
instead, after rendering the NEW version in Step 6, treat every file that differs
from the local copy as needs-review — show the new-vs-local diff per file and ask
keep local / take new for each. Everything else (Steps 4, 5, 7–12) still applies.

## Step 4: Show what's new, ask

Parse `STATE/work/new/CHANGELOG.md` and collect the entries for versions in
(OLD_VERSION, NEW_VERSION] — newest first. Print 5–7 user-facing bullets. Then
AskUserQuestion:

- **Upgrade now** → continue.
- **Not now** → `bash scripts/template/update-check.sh --snooze`, stop.
- **Never ask** → set `"updateCheck": false` in MANIFEST, offer to commit that
  one-line change (`chore: disable template update checks`), stop.

## Step 5: New placeholders

Diff the placeholder keys of `STATE/work/old/template.config.json` vs
`STATE/work/new/template.config.json`. For each key present only in NEW, ask the
user for a value (use the key's `prompt`) and store it in MANIFEST's
`placeholders` map **before** rendering — `render` substitutes every stored token
and exits 3 on unknown leftovers.

## Step 6: Render, plan, apply

Render both versions with the (possibly updated) MANIFEST — both with `$ENGINE`, so
the old and new trees go through the same renderer. Keep the two render
trees in separate parents — `render` writes sidecars (`template.config.json`,
`VERSION`, `claude-block.md`) next to `--out`, and `plan`/`apply` read the NEW
sidecars from there:

```
node "$ENGINE" render "$STATE/work/old" --manifest .claude/template-manifest.json --out "$STATE/work/old-render/files"
node "$ENGINE" render "$STATE/work/new" --manifest .claude/template-manifest.json --out "$STATE/work/new-render/files"
```

Exit 3 → the error lists unresolved tokens; ask the user for each value, add to
MANIFEST placeholders, re-run the render.

```
node "$ENGINE" plan --old "$STATE/work/old-render/files" --new "$STATE/work/new-render/files" --manifest .claude/template-manifest.json
node "$ENGINE" apply --plan "$STATE/plan.json" --old "$STATE/work/old-render/files" --new "$STATE/work/new-render/files" --manifest .claude/template-manifest.json --new-version <NEW_VERSION> --new-commit <NEW_SHA>
```

Always pass `--new-version`/`--new-commit` explicitly. Then walk apply's JSON
output:

- `applied` / `merged-clean` / `added` → report counts, nothing to do.
- `conflicts` with a three-way reason → the file now contains standard conflict
  markers and is journaled (a re-run will NOT re-merge it). Per file,
  AskUserQuestion: **keep local** (`git checkout -- <file>` — preflight
  guaranteed HEAD == pre-upgrade local), **take new**
  (`cp "$STATE/work/new-render/files/<dest>" <dest>`), or **leave markers** to
  hand-resolve now.
- `conflicts` with reason `added-conflict` (not journaled) → show the local-vs-new
  diff, ask: **take new** (copy it over, then set the file's MANIFEST entry:
  class `managed`, `renderHash` = `node "$ENGINE" hash` of the new-render copy) or
  **keep local** (set `"ignored": true` on its MANIFEST entry so future plans
  skip it).
- `removed` → apply never deletes. List them; per file ask **delete**
  (`git rm <file>`, drop its MANIFEST entry) or **keep** (set `"ignored": true`
  on the MANIFEST entry).

## Step 7: Merged-class files

```
node "$ENGINE" merge-claude-block --rendered "$STATE/work/new-render/claude-block.md"
node "$ENGINE" merge-settings --new "$STATE/work/new-render/files/.claude/settings.json"
```

If the new render also ships Antigravity files (`$STATE/work/new-render/gemini-block.md` and
`$STATE/work/new-render/files/.agents/hooks.json`, v1.22.0+):

```
node "$ENGINE" merge-gemini-block --rendered "$STATE/work/new-render/gemini-block.md"
node "$ENGINE" merge-hooks --new "$STATE/work/new-render/files/.agents/hooks.json"
```

`merge-claude-block` updates the block wherever it lives: `CLAUDE.md`, or `AGENTS.md` in a repo
that keeps no `CLAUDE.md` on purpose (v1.36.0+). Never create a `CLAUDE.md` in such a repo: one
would stop Claude Code reading `AGENTS.md`. `merge-claude-block` / `merge-gemini-block` exit 3
means the file is missing its `<!-- BEGIN project-template -->` / `<!-- END project-template -->`
markers. Show the user the rendered block and where the markers should wrap it, let them place
the markers (or paste the block manually), then re-run. To say where the block belongs, run
`node scripts/template/instruction-files.mjs where` (the NEW version's script, installed in Step 6).

## Step 8: Migrations

List `STATE/work/new/migrations/v*.sh`; select those whose version v satisfies
OLD_VERSION < v <= NEW_VERSION (numeric semver compare, e.g. `sort -V`); run in
ascending order. Skip any with an existing
`STATE/migrations/vX.Y.Z.done` marker. For each, from the repo root:

```
TEMPLATE_OLD_VERSION=<old> TEMPLATE_NEW_VERSION=<new> \
TEMPLATE_TIER=<manifest tier> TEMPLATE_DIR="$STATE/work/new" \
REPO_ROOT="$(git rev-parse --show-toplevel)" \
JOURNAL_FILE="$STATE/migrations/vX.Y.Z.journal" \
bash "$STATE/work/new/migrations/vX.Y.Z.sh"
```

(`mkdir -p "$STATE/migrations"` first.) Exit 0 → `touch` the `.done` marker
beside the journal. Non-zero → **non-fatal**: report the failure, leave no
`.done` marker (it retries on the next upgrade), and keep running the remaining
migrations.

## Step 9: CI-hygiene audit

Run the same audit bootstrap performs at install time — one line: propose
`paths-ignore` and `concurrency` patches for the repo's `.github/workflows/`,
offered via a grouped question, never auto-applied. Follow the full procedure in
`STATE/work/new/bootstrap/SKILL.md`, **Step 9.5** (the fetched new template tree
contains it).

## Step 9b: Scoped gate offer (once)

The scoped gate (`gate.sh --scoped`) is off until `scripts/sprint/gate.json` names a command, and a
repo that never sets it pays for the full gate on every commit. If it is still blank, offer it now:

`node scripts/sprint/gate-scope.mjs suggest --json` (the NEW version's script, installed in Step 6).
Its `status` decides:

- `already-set` or `declined` → say nothing; the owner has answered.
- `none` or `multiple` → no single command to propose. Mention in the summary that the scoped gate is
  off and why (`note`), and do not ask.
- `proposal` → AskUserQuestion, **yes as the default**: show `runner`, `evidence`, the exact `command`
  and `include` globs and the `note`, and say that the full gate still runs once at landing and for any
  `critical` / `risk: high` sprint, deleted file, lockfile, CI or config change. Yes →
  `node scripts/sprint/gate-scope.mjs suggest --apply`. No →
  `node scripts/sprint/gate-scope.mjs suggest --decline`, which records the answer in `gate.json` so
  no later upgrade asks again.

Either way `scripts/sprint/gate.json` is changed: it goes into the Step 12 commit.

## Step 10: Finalize state

- Write OLD_VERSION into `STATE/just-upgraded-from` (update-check turns this into
  a one-time JUST_UPGRADED notice).
- Delete `STATE/last-check`, `STATE/update-snoozed`, `STATE/upgrade-journal`,
  `STATE/plan.json`, and the whole `STATE/work/` dir.
- Release the run lock: `node scripts/template/upgrade.mjs lock release --token "$LOCK_TOKEN"`.

## Step 11: Validate

- `bash -n` every `scripts/sprint/*.sh` and `scripts/template/*.sh`.
- v1.26.0+ shape limits: `bash scripts/sprint/install-git-hooks.sh --check` prints `installed` (a
  `foreign` hook or `hookspath` is information, not a failure — the v1.26.0 migration already printed the
  one line to add), and `node scripts/sprint/quality-check.mjs --all --quiet` runs (counts only; it
  never gates). A tool it reports as unavailable is the repo's to install.
- Full tier (the orca tier too) additionally: `scripts/sprint/lock.sh status` prints `FREE`;
  `node scripts/sprint/regen.mjs --check` exits 0;
  `node scripts/sprint/claims.mjs waves` runs clean.
- Orca tier additionally: `node scripts/orca/linear-sync.mjs status` exits 0 and
  `.claude/settings.json` still carries the `scripts/hooks/orca-sync.mjs` `PostToolUse`
  group (a repo's `scripts/orca/config.json` is seeded: the upgrade never rewrites it).
- Instruction files (v1.36.0+): `node scripts/template/instruction-files.mjs check`. An `ERROR`
  means Claude Code will not read the template block: fix it before the commit. Show every
  `WARN` line to the user. For `pointer-missing`, offer
  `node scripts/template/instruction-files.mjs fix`, which writes the missing rules into
  `.claude/rules/` for the Step 12 commit. Then tell the user to run `/memory` in their next
  session and check that the file carrying the block is listed: this skill cannot see what a
  session loads.
- No leftover placeholder tokens: `grep -rnE '\{\{' <file...>` over exactly the
  files listed in MANIFEST's `files` map (not the whole repo — the repo's own
  code may legitimately contain doubled braces) must return nothing.
- **Run the project's gates on the upgraded tree.** The checks above prove the
  scripts parse. They do not prove that the project's own linters accept them, and
  a shipped script that fails the project's lint reddens every sprint gate (v1.15.1).
  - `bash scripts/sprint/gate.sh` in the primary checkout (the full commit gate).
  - **Link mode** (`scripts/sprint/worktree-links.json` lists `links`): also run the
    worktree gate, from the repo root. That is the reduced command between the
    `WORKTREE_GATE_EOF` markers in `scripts/sprint/gate.sh`, i.e. the rendered
    worktree gate commands from the MANIFEST's placeholders. It often lints the whole
    tree, `scripts/` included, while the full gate may not:
    `bash -euo pipefail -c "$(sed -n "/^IFS= read -r -d '' WORKTREE_GATE_CMD/,/^WORKTREE_GATE_EOF\$/{//!p;}" scripts/sprint/gate.sh)"`
  - A failure in a file this upgrade touched is an upgrade bug. A failure only in
    files the upgrade did not touch was red before the upgrade: report it to the
    user as pre-existing, and don't count it against the upgrade.

Any failure: fix before offering the commit (a validation failure after apply is
an upgrade bug — investigate, don't paper over).

## Step 12: Commit

First, refuse-check: `grep -l '^<<<<<<< '` over every plan-touched file (the
dest paths in the apply output). Any hit → **refuse to commit**, list the files
still carrying conflict markers, and stop — the user resolves and re-invokes, or
commits manually.

Clean → commit everything the upgrade touched (including MANIFEST and whatever the
migrations staged — `git diff --cached --stat`; a migration that moves sprint files
stages the renames itself so history follows them):

```
chore: upgrade project-template v<OLD_VERSION> → v<NEW_VERSION>
```

If Step 1 stashed local changes, remind the user to `git stash pop`.
