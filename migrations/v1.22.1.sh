#!/usr/bin/env bash
# v1.22.1 — repos upgraded to v1.22.0 by a pre-v1.22.0 engine got GEMINI.project-block.md
# installed as an ordinary file at the repo root (the old renderer did not know it is a
# sidecar), with a manifest entry, and sometimes no GEMINI.md. Both tiers.
#
# Steps (journaled; each one is also idempotent on its own):
#   gemini-md  GEMINI.md absent → create it from the stray block, wrapped in the
#              project-template markers (what `upgrade.mjs merge-gemini-block` writes)
#   stray      remove the stray file and drop its manifest entry — only when the manifest
#              lists it as a template file and the user has not marked it `ignored`
#   stage      git add what the steps changed, for the upgrade commit
set -euo pipefail

case "${TEMPLATE_TIER:-}" in
lite | full | orca) ;;
*) echo "v1.22.1: unknown TEMPLATE_TIER '${TEMPLATE_TIER:-}' — nothing to do"; exit 0 ;;
esac
cd "${REPO_ROOT:-$(git rev-parse --show-toplevel)}"

STRAY=GEMINI.project-block.md
MANIFEST=.claude/template-manifest.json
JOURNAL_FILE=${JOURNAL_FILE:-$(git rev-parse --git-dir)/template-update/migrations/v1.22.1.journal}
mkdir -p "$(dirname "$JOURNAL_FILE")"
step() { # step <name> <command…>
  local name=$1
  shift
  grep -qxF "$name" "$JOURNAL_FILE" 2>/dev/null && { echo "$name: done earlier — skipped"; return 0; }
  "$@"
  echo "$name" >>"$JOURNAL_FILE"
}

# Prints "managed" when the manifest lists the stray file and it is not ignored.
manifest_state() {
  [ -f "$MANIFEST" ] || { echo none; return; }
  node -e '
    const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const e = (m.files || {})[process.argv[2]];
    console.log(!e ? "none" : e.ignored ? "ignored" : "managed");
  ' "$MANIFEST" "$STRAY"
}

[ -f "$STRAY" ] || { echo "v1.22.1: no $STRAY — nothing to do"; exit 0; }
state=$(manifest_state)
[ "$state" = managed ] || { echo "v1.22.1: $STRAY is not a managed template file ($state) — left alone"; exit 0; }

gemini_md() {
  if [ -f GEMINI.md ]; then
    echo "gemini-md: GEMINI.md exists — kept"
    return 0
  fi
  {
    echo "<!-- BEGIN project-template -->"
    perl -0pe 's/\n+\z//' "$STRAY"
    printf '\n<!-- END project-template -->\n'
  } >GEMINI.md
  echo "gemini-md: created GEMINI.md from $STRAY"
}

stray() {
  rm -f "$STRAY"
  node -e '
    const fs = require("fs");
    const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    delete m.files[process.argv[2]];
    fs.writeFileSync(process.argv[1], `${JSON.stringify(m, null, 2)}\n`);
  ' "$MANIFEST" "$STRAY"
  echo "stray: removed $STRAY and its manifest entry"
}

stage() {
  git rev-parse --is-inside-work-tree >/dev/null 2>&1 || return 0
  local f
  for f in GEMINI.md "$STRAY" "$MANIFEST"; do
    git add -A -- "$f" 2>/dev/null || true # an untracked, already-removed path is not an error
  done
}

step gemini-md gemini_md
step stray stray
step stage stage
