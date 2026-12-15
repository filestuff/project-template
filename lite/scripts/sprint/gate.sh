#!/usr/bin/env bash
# The commit gate — the SINGLE source of truth for what must pass before every
# deliverable commit. PROTOCOL.md, CLAUDE.md, and the skills all defer to this
# file; change the commands here, nowhere else.
# (Distinct from scripts/sprint/pre-push-gate.sh, the cheap CI-mirror gate that
# runs at push time — keep the heavy/slow checks here.)
set -euo pipefail

# Shape limits (docs/ENGINEERING_PRINCIPLES.md → "Shape limits"): the same ratchet the git
# pre-commit hook runs, against the main branch (or HEAD when on it). It runs first, ahead of the
# linked-worktree branch below, so the reduced worktree gate cannot skip it. It calls tool
# binaries directly as quality.json configures them and never a package manager.
if [ -f "$(dirname "${BASH_SOURCE[0]}")/quality-check.mjs" ]; then
  node "$(dirname "${BASH_SOURCE[0]}")/quality-check.mjs" --base auto
fi

# Scoped gate + run record (scripts/sprint/gate-scope.mjs; PROTOCOL.md "Scoped gate").
# `gate.sh --scoped [--sprint S-NNN]` runs the project's narrow command (scripts/sprint/gate.json)
# when one is configured and the change allows it; with none configured it is exactly `gate.sh`.
# However this script ends, one fail-open hook records the run's duration and, for a passing
# unscoped run, what it proved — landing relies on that record, never on a scoped pass.
GATE_KIND=full GATE_SCOPED=0 GATE_SPRINT=""
while [ $# -gt 0 ]; do
  case "$1" in
  --scoped) GATE_SCOPED=1 ;;
  --sprint)
    GATE_SPRINT="${2:-}"
    if [ $# -gt 1 ]; then shift; fi
    ;;
  esac
  shift
done
gate_record() {
  local rc=$? here
  here="$(dirname "${BASH_SOURCE[0]}")"
  [ -f "$here/gate-scope.mjs" ] || return 0
  node "$here/gate-scope.mjs" record --kind "$GATE_KIND" --rc "$rc" --seconds "$SECONDS" ${GATE_SPRINT:+--sprint "$GATE_SPRINT"} >/dev/null 2>&1 || true
}
trap gate_record EXIT

# Linked-worktree guard (full tier only: worktree-guard.sh ships with the parallel-sprint
# machinery). When worktrees share the primary checkout's dependency install by symlink
# (scripts/sprint/worktree-link.sh, "link mode"), running the package manager inside a linked
# worktree corrupts the PRIMARY's install. Projects in link mode set the worktree gate below
# to a reduced command chain that calls tool binaries directly (no package manager). Blank =
# no reduced gate: the normal gate runs everywhere (right for "install mode", where every
# worktree has its own install, and always in the lite tier) — except in a linked worktree
# when worktree-links.json lists links: then the gate FAILS rather than fall through to the
# package manager.
WORKTREE_GATE_CMD=""
IFS= read -r -d '' WORKTREE_GATE_CMD <<'WORKTREE_GATE_EOF' || true
{{WORKTREE_GATE_COMMANDS}}
WORKTREE_GATE_EOF
if [ -f "$(dirname "${BASH_SOURCE[0]}")/worktree-guard.sh" ]; then
  # shellcheck source=/dev/null
  source "$(dirname "${BASH_SOURCE[0]}")/worktree-guard.sh"
  if in_linked_worktree; then
    if [ -n "${WORKTREE_GATE_CMD//[[:space:]]/}" ]; then
      echo "gate: REDUCED gate (linked worktree) — the package manager would corrupt the PRIMARY"
      echo "gate: checkout's shared install here, so running the worktree gate commands instead."
      GATE_KIND=reduced
      bash -euo pipefail -c "$WORKTREE_GATE_CMD"
      echo "gate: REDUCED checks passed (linked worktree). This is NOT a full gate pass —"
      echo "gate: report it as reduced; the full gate runs on the primary checkout/CI."
      exit 0
    fi
    links_file="$(dirname "${BASH_SOURCE[0]}")/worktree-links.json"
    if [ -f "$links_file" ]; then
      # "install" only when node reads a config with an empty/missing `links`; a missing node
      # or an unreadable file fails closed (treated as link mode).
      links_mode=""
      if command -v node >/dev/null 2>&1; then
        links_mode=$(node -e 'const c = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
          process.stdout.write(Array.isArray(c && c.links) && c.links.length ? "link" : "install")' "$links_file" 2>/dev/null) || links_mode=""
      fi
      if [ "$links_mode" != install ]; then
        why="it lists links"
        [ -n "$links_mode" ] || why="unreadable without node / not valid JSON — assuming links"
        echo "gate: link mode is on ($links_file: $why), but no worktree gate commands are set —" >&2
        echo "gate: the normal gate would run the package manager here and corrupt the PRIMARY" >&2
        echo "gate: checkout's shared install. Set the worktree gate commands via /template-upgrade," >&2
        echo "gate: or run the gate from the primary checkout." >&2
        exit 1
      fi
    fi
  fi
fi
# Scoped mode (--scoped): reached only where the package manager is safe (a primary checkout, or a
# linked worktree with its own install) — the reduced and link-mode branches above already ended
# the script. gate-scope.mjs exits 3 to say "run the full gate"; any other code is final.
if [ "$GATE_SCOPED" = 1 ] && [ -f "$(dirname "${BASH_SOURCE[0]}")/gate-scope.mjs" ]; then
  scoped_rc=0
  node "$(dirname "${BASH_SOURCE[0]}")/gate-scope.mjs" run ${GATE_SPRINT:+--sprint "$GATE_SPRINT"} || scoped_rc=$?
  if [ "$scoped_rc" -ne 3 ]; then
    GATE_KIND=scoped
    exit "$scoped_rc"
  fi
fi

{{GATE_COMMANDS}}

echo "gate: all checks passed"
