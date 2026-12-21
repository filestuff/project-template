#!/usr/bin/env bash
# v1.37.0 — docs/ARCHITECTURE.md and docs/glossary.md, the project's one-page architecture and
# its one name per concept. All tiers.
#
# What the upgrade engine does not do: both are SEEDED files, which the engine never adds after
# bootstrap. So, for an install that predates them:
#
#   seed-architecture  docs/ARCHITECTURE.md absent, and no root ARCHITECTURE.md → copy the unfilled
#                      template. A repo that already has either keeps its own; nothing is copied.
#   seed-glossary      docs/glossary.md absent, and no root GLOSSARY.md or glossary.md → copy the
#                      unfilled template.
#   manifest           record each file this migration seeded in .claude/template-manifest.json
#   stage              git add what the steps changed, for the upgrade commit
#
# Every step is journaled and idempotent on its own.
set -euo pipefail

case "${TEMPLATE_TIER:-}" in
lite | full | orca) ;;
*) echo "v1.37.0: unknown TEMPLATE_TIER '${TEMPLATE_TIER:-}' — nothing to do"; exit 0 ;;
esac
cd "${REPO_ROOT:-$(git rev-parse --show-toplevel)}"

MANIFEST=.claude/template-manifest.json
JOURNAL_FILE=${JOURNAL_FILE:-$(git rev-parse --git-dir)/template-update/migrations/v1.37.0.journal}
SEEDED_LIST="$(dirname "$JOURNAL_FILE")/v1.37.0.seeded"
mkdir -p "$(dirname "$JOURNAL_FILE")"
step() { # step <name> <command…>
  local name=$1
  shift
  grep -qxF "$name" "$JOURNAL_FILE" 2>/dev/null && { echo "$name: done earlier — skipped"; return 0; }
  "$@"
  echo "$name" >>"$JOURNAL_FILE"
}

for dest in docs/ARCHITECTURE.md docs/glossary.md; do
  [ -f "${TEMPLATE_DIR:-}/lite/$dest" ] || [ -f "$dest" ] || {
    echo "v1.37.0: ${TEMPLATE_DIR:-}/lite/$dest is missing — the new template tree is incomplete; not seeding" >&2
    exit 1
  }
done

seed() { # seed <dest> <existing alternative…>
  local dest=$1
  shift
  local alt
  for alt in "$dest" "$@"; do
    if [ -f "$alt" ]; then
      echo "seed $dest: $alt already exists — kept, nothing copied"
      return 0
    fi
  done
  mkdir -p "$(dirname "$dest")"
  cp "$TEMPLATE_DIR/lite/$dest" "$dest.tmp"
  mv "$dest.tmp" "$dest"
  echo "$dest" >>"$SEEDED_LIST"
  echo "seed $dest: wrote the unfilled template"
}

manifest() {
  [ -f "$MANIFEST" ] && [ -f "$SEEDED_LIST" ] || return 0
  local dest hash
  while IFS= read -r dest; do
    hash=""
    if [ -f scripts/template/upgrade.mjs ] && [ -f "$TEMPLATE_DIR/lite/$dest" ]; then
      hash=$(node scripts/template/upgrade.mjs hash "$TEMPLATE_DIR/lite/$dest" 2>/dev/null || true)
    fi
    node -e '
      const fs = require("fs");
      const [path, dest, hash] = process.argv.slice(1);
      const m = JSON.parse(fs.readFileSync(path, "utf8"));
      m.files = m.files || {};
      if (m.files[dest]) process.exit(0);
      m.files[dest] = { source: `lite/${dest}`, class: "seeded", renderHash: hash || "adopted-unverified", ignored: false };
      fs.writeFileSync(path, `${JSON.stringify(m, null, 2)}\n`);
    ' "$MANIFEST" "$dest" "$hash"
  done <"$SEEDED_LIST"
}

stage() {
  git rev-parse --is-inside-work-tree >/dev/null 2>&1 || return 0
  # Only what this migration wrote: a file someone already had may carry unstaged edits of theirs.
  local f
  if [ -f "$SEEDED_LIST" ]; then
    while IFS= read -r f; do
      [ -e "$f" ] && git add -- "$f" 2>/dev/null || true
    done <"$SEEDED_LIST"
  fi
  [ -e "$MANIFEST" ] && git add -- "$MANIFEST" 2>/dev/null || true
}

step seed-architecture seed docs/ARCHITECTURE.md ARCHITECTURE.md
step seed-glossary seed docs/glossary.md GLOSSARY.md glossary.md
step manifest manifest
step stage stage
