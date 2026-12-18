#!/usr/bin/env bash
# v1.32.0 — docs/sprints/VERIFY.md, the project's run-and-check recipe. Both tiers.
#
# What the upgrade engine does not do: VERIFY.md is a SEEDED file, which the engine never adds
# after bootstrap (only bootstrap copies seeded files). So, for an install that predates it:
#
#   seed-verify   docs/sprints/VERIFY.md absent → copy the unfilled template from the new tree.
#                 An existing file is never touched: someone already wrote their own recipe.
#   manifest      record the seeded file in .claude/template-manifest.json
#   stage         git add what the steps changed, for the upgrade commit
#
# Every step is journaled and idempotent on its own.
set -euo pipefail

case "${TEMPLATE_TIER:-}" in
lite | full | orca) ;;
*) echo "v1.32.0: unknown TEMPLATE_TIER '${TEMPLATE_TIER:-}' — nothing to do"; exit 0 ;;
esac
cd "${REPO_ROOT:-$(git rev-parse --show-toplevel)}"

DEST=docs/sprints/VERIFY.md
MANIFEST=.claude/template-manifest.json
JOURNAL_FILE=${JOURNAL_FILE:-$(git rev-parse --git-dir)/template-update/migrations/v1.32.0.journal}
mkdir -p "$(dirname "$JOURNAL_FILE")"
step() { # step <name> <command…>
  local name=$1
  shift
  grep -qxF "$name" "$JOURNAL_FILE" 2>/dev/null && { echo "$name: done earlier — skipped"; return 0; }
  "$@"
  echo "$name" >>"$JOURNAL_FILE"
}

SOURCE="${TEMPLATE_DIR:-}/lite/$DEST"
[ -f "$SOURCE" ] || [ -f "$DEST" ] || { echo "v1.32.0: $SOURCE is missing — the new template tree is incomplete; not seeding" >&2; exit 1; }

seed_verify() {
  if [ -f "$DEST" ]; then
    echo "seed-verify: $DEST already exists — kept"
    return 0
  fi
  mkdir -p "$(dirname "$DEST")"
  cp "$SOURCE" "$DEST.tmp"
  mv "$DEST.tmp" "$DEST"
  echo "seed-verify: wrote the unfilled $DEST — the first agent that runs the app fills it in"
}

manifest() {
  [ -f "$MANIFEST" ] || return 0
  local hash=""
  if [ -f scripts/template/upgrade.mjs ] && [ -f "$SOURCE" ]; then
    hash=$(node scripts/template/upgrade.mjs hash "$SOURCE" 2>/dev/null || true)
  fi
  node -e '
    const fs = require("fs");
    const [path, dest, hash] = process.argv.slice(1);
    const m = JSON.parse(fs.readFileSync(path, "utf8"));
    m.files = m.files || {};
    if (m.files[dest]) process.exit(0);
    m.files[dest] = { source: `lite/${dest}`, class: "seeded", renderHash: hash || "adopted-unverified", ignored: false };
    fs.writeFileSync(path, `${JSON.stringify(m, null, 2)}\n`);
  ' "$MANIFEST" "$DEST" "$hash"
}

stage() {
  git rev-parse --is-inside-work-tree >/dev/null 2>&1 || return 0
  local f
  for f in "$DEST" "$MANIFEST"; do
    [ -e "$f" ] && git add -- "$f" 2>/dev/null || true
  done
}

step seed-verify seed_verify
step manifest manifest
step stage stage
