---
name: template-upgrade
description: >
  Upgrade this repo's installed project-template workflow (sprint kanban, skills,
  scripts, Claude Code and Antigravity setups) to the latest released template version —
  fetch, re-render, three-way merge, migrations, validation, commit. Use when asked to
  "upgrade the template", "update project-template", or when a "template update available"
  notice appears.
---

# Template Upgrade Skill

Upgrades the installed project-template payload in place. The engine is `scripts/template/upgrade.mjs` (subcommands: `fetch`, `render`, `plan`, `apply`, `merge-claude-block`, `merge-gemini-block`, `merge-settings`, `merge-hooks`, `hash`; exit codes: 0 ok, 2 conflicts, 3 needs-input, 1 error). State lives under `<git-dir>/template-update/` — call it STATE below (`STATE=$(git rev-parse --git-dir)/template-update`). The installed manifest is `.claude/template-manifest.json` — MANIFEST below.

Never run this inside a sprint worktree — operate on the primary checkout, on the main branch.

## Step 1: Preflight

1. MANIFEST must exist. If not, this repo predates manifests — stop and point the user at `/bootstrap-project`'s **Adopt (existing installs)** section.
2. `git status --porcelain` must be empty. If not, offer to `git stash` (and pop after Step 12) or abort.
3. If `STATE/upgrade-journal` exists, a previous apply was interrupted. Offer via `ask_question`:
   - **Resume**: re-run `apply` with the same `STATE/plan.json` and the same `--old/--new` render dirs, then continue from Step 7.
   - **Abort**: `git checkout --` every dest path listed in `STATE/plan.json`, delete `STATE/upgrade-journal` and `STATE/plan.json`, and start fresh.

## Step 2: Check

Run `bash scripts/template/update-check.sh --force`.

- No output → report "up to date — project-template v<manifest version>" and stop.
- `UPGRADE_AVAILABLE <old> <new> <sha>` → record OLD_VERSION, NEW_VERSION, NEW_SHA and continue.

## Step 3: Fetch both versions

```bash
node scripts/template/upgrade.mjs fetch <MANIFEST template.commit> "$STATE/work/old"
node scripts/template/upgrade.mjs fetch <NEW_SHA> "$STATE/work/new"
```

If the OLD fetch fails, switch to degraded mode (diff new render vs local per file and ask keep local / take new).

## Step 4: Show what's new, ask

Parse `STATE/work/new/CHANGELOG.md` for `(OLD_VERSION, NEW_VERSION]`, print 5–7 user-facing bullets, then `ask_question`: **Upgrade now** / **Not now** (`update-check.sh --snooze`) / **Never ask** (`"updateCheck": false`).

## Step 5: New placeholders

Diff placeholder keys of `STATE/work/old/template.config.json` vs `STATE/work/new/template.config.json`. Ask for any new keys and store them in MANIFEST's `placeholders` map before rendering.

## Step 6: Render, plan, apply

```bash
node scripts/template/upgrade.mjs render "$STATE/work/old" --manifest .claude/template-manifest.json --out "$STATE/work/old-render/files"
node scripts/template/upgrade.mjs render "$STATE/work/new" --manifest .claude/template-manifest.json --out "$STATE/work/new-render/files"
node scripts/template/upgrade.mjs plan --old "$STATE/work/old-render/files" --new "$STATE/work/new-render/files" --manifest .claude/template-manifest.json
node scripts/template/upgrade.mjs apply --plan "$STATE/plan.json" --old "$STATE/work/old-render/files" --new "$STATE/work/new-render/files" --manifest .claude/template-manifest.json --new-version <NEW_VERSION> --new-commit <NEW_SHA>
```

Resolve any reported conflicts (`three-way` / `added-conflict`) and `removed` entries via `ask_question`.

## Step 7: Merged-class files

```bash
node scripts/template/upgrade.mjs merge-claude-block --rendered "$STATE/work/new-render/claude-block.md"
node scripts/template/upgrade.mjs merge-gemini-block --rendered "$STATE/work/new-render/gemini-block.md"
node scripts/template/upgrade.mjs merge-settings --new "$STATE/work/new-render/files/.claude/settings.json"
node scripts/template/upgrade.mjs merge-hooks --new "$STATE/work/new-render/files/.agents/hooks.json"
```

(Only run `merge-gemini-block` / `merge-hooks` when those sidecars/files exist in the rendered new version — v1.22.0+.) On exit 3 (missing markers), show the user the block and ask where to place the markers, then re-run.

## Step 8: Migrations

Run `STATE/work/new/migrations/v*.sh` where `OLD_VERSION < v <= NEW_VERSION` in ascending semver order, skipping any with `STATE/migrations/vX.Y.Z.done`.

## Step 9: CI-hygiene audit

Follow `STATE/work/new/bootstrap/SKILL.md` Step 9.5 (propose `paths-ignore` including `.claude/**` and `.agents/**` + `concurrency` patches, never auto-applied).

## Step 10: Finalize state

Write OLD_VERSION into `STATE/just-upgraded-from`; delete `STATE/last-check`, `STATE/update-snoozed`, `STATE/upgrade-journal`, `STATE/plan.json`, and `STATE/work/`.

## Step 11: Validate

- `bash -n` every `scripts/sprint/*.sh` and `scripts/template/*.sh`.
- Full tier additionally: `scripts/sprint/lock.sh status` prints `FREE`; `node scripts/sprint/regen.mjs --check` exits 0; `node scripts/sprint/claims.mjs waves` runs clean.
- No leftover placeholder tokens across MANIFEST `files`.
- Run `bash scripts/sprint/gate.sh` (and the worktree gate in link mode).

## Step 12: Commit

Refuse if any plan-touched file still contains `^<<<<<<< `. Otherwise commit:

```
chore: upgrade project-template v<OLD_VERSION> → v<NEW_VERSION>
```

If Step 1 stashed local changes, remind the user to `git stash pop`.
