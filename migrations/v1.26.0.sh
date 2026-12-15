#!/usr/bin/env bash
# v1.26.0 — shape limits enforced at commit. Both tiers.
#
# What the upgrade engine does not do: scripts/sprint/quality.json is a SEEDED file, which the
# engine never copies after bootstrap, and a git hook lives outside the tracked tree. So:
#
#   seed-config   scripts/sprint/quality.json absent → write it for the detected stack
#                 (`quality-check.mjs --init`: ruff for Python/uv, Biome or ESLint for JS/TS,
#                 framework base classes from the dependency manifests). An existing file is
#                 never touched — a repo that has tuned it keeps its numbers.
#   manifest      record the seeded file in .claude/template-manifest.json
#   install-hook  scripts/sprint/install-git-hooks.sh. A foreign pre-commit hook or a
#                 core.hooksPath (husky) is NOT an error: the installer prints the one line to
#                 add, and the migration still succeeds.
#   stage         git add what the steps changed, for the upgrade commit
#
# Every step is journaled and idempotent on its own.
set -euo pipefail

case "${TEMPLATE_TIER:-}" in
lite | full | orca) ;;
*) echo "v1.26.0: unknown TEMPLATE_TIER '${TEMPLATE_TIER:-}' — nothing to do"; exit 0 ;;
esac
cd "${REPO_ROOT:-$(git rev-parse --show-toplevel)}"

CONFIG=scripts/sprint/quality.json
MANIFEST=.claude/template-manifest.json
JOURNAL_FILE=${JOURNAL_FILE:-$(git rev-parse --git-dir)/template-update/migrations/v1.26.0.journal}
mkdir -p "$(dirname "$JOURNAL_FILE")"
step() { # step <name> <command…>
  local name=$1
  shift
  grep -qxF "$name" "$JOURNAL_FILE" 2>/dev/null && { echo "$name: done earlier — skipped"; return 0; }
  "$@"
  echo "$name" >>"$JOURNAL_FILE"
}

[ -f scripts/sprint/quality-check.mjs ] || { echo "v1.26.0: scripts/sprint/quality-check.mjs is missing — the file-level upgrade did not land; not seeding" >&2; exit 1; }
command -v node >/dev/null 2>&1 || { echo "v1.26.0: node not found — cannot seed $CONFIG or run the check" >&2; exit 1; }

seed_config() {
  if [ -f "$CONFIG" ]; then
    echo "seed-config: $CONFIG already exists — kept"
    return 0
  fi
  node scripts/sprint/quality-check.mjs --init
}

manifest() {
  [ -f "$MANIFEST" ] || return 0
  local hash=""
  if [ -f scripts/template/upgrade.mjs ] && [ -n "${TEMPLATE_DIR:-}" ] && [ -f "$TEMPLATE_DIR/lite/$CONFIG" ]; then
    hash=$(node scripts/template/upgrade.mjs hash "$TEMPLATE_DIR/lite/$CONFIG" 2>/dev/null || true)
  fi
  node -e '
    const fs = require("fs");
    const [path, dest, hash] = process.argv.slice(1);
    const m = JSON.parse(fs.readFileSync(path, "utf8"));
    m.files = m.files || {};
    if (m.files[dest]) process.exit(0);
    m.files[dest] = { source: `lite/${dest}`, class: "seeded", renderHash: hash || "adopted-unverified", ignored: false };
    fs.writeFileSync(path, `${JSON.stringify(m, null, 2)}\n`);
  ' "$MANIFEST" "$CONFIG" "$hash"
}

install_hook() {
  local rc=0
  bash scripts/sprint/install-git-hooks.sh || rc=$?
  case "$rc" in
  0) ;;
  3 | 4) echo "install-hook: left alone (exit $rc) — see the line above to add to your own hook" ;;
  *) echo "install-hook: failed (exit $rc)" >&2; return "$rc" ;;
  esac
}

stage() {
  git rev-parse --is-inside-work-tree >/dev/null 2>&1 || return 0
  local f
  for f in "$CONFIG" "$MANIFEST"; do
    [ -e "$f" ] && git add -- "$f" 2>/dev/null || true
  done
}

step seed-config seed_config
step manifest manifest
step install-hook install_hook
step stage stage
