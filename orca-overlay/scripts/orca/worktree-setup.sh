#!/usr/bin/env bash
# Setup for a workspace Orca creates — the command behind `scripts.setup` in orca.yaml.
#
#   bash scripts/orca/worktree-setup.sh [<install command> …]    # e.g.  pnpm install
#
# It does for an Orca-created worktree exactly what PROTOCOL Step 5 does for the workflow's own
# sprint worktrees, using the same pieces and no second mechanism:
#
#   1. `scripts/sprint/worktree-link.sh setup` — copies the untracked env files listed in
#      scripts/sprint/worktree-links.json, and in LINK MODE (`links` non-empty) links the shared
#      dependency dirs to the primary checkout's single install;
#   2. in INSTALL MODE (`links` empty, the default) runs the install command you pass — rendered
#      from your package manager into orca.yaml at install. In link mode it NEVER installs: a
#      package manager run inside a linked worktree rewrites the primary's store through the links.
#
# In the primary checkout (where `orca vm env doctor --run-setup` may run it) there is nothing to
# link, so it only runs the install command. Exit 0 on success; anything else fails the setup.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
# shellcheck source=scripts/sprint/worktree-guard.sh
source scripts/sprint/worktree-guard.sh

links_file="${WORKTREE_LINKS_FILE:-scripts/sprint/worktree-links.json}"
link_count() {
  [ -f "$links_file" ] || { echo 0; return; }
  node -e 'try { const l = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).links; console.log(Array.isArray(l) ? l.length : 0); } catch { console.log(0); }' "$links_file"
}

link_mode=0
if in_linked_worktree; then
  bash scripts/sprint/worktree-link.sh setup "$PWD"
  [ "$(link_count)" -eq 0 ] || link_mode=1
fi

if [ "$link_mode" -eq 1 ]; then
  echo "worktree-setup: link mode — dependencies are linked to the primary checkout; not installing"
elif [ "$#" -gt 0 ]; then
  echo "worktree-setup: running: $*"
  "$@"
else
  echo "worktree-setup: no install command given — env files only"
fi
