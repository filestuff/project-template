#!/usr/bin/env bash
# Git pre-commit hook body: the shape-limit ratchet over what is staged, nothing else. The full
# gate (tests included) stays an explicit step — scripts/sprint/gate.sh — so lifecycle and ledger
# commits, which stage no code, cost milliseconds. Installed by scripts/sprint/install-git-hooks.sh,
# whose hook resolves this file from the worktree it runs in, so a sprint worktree runs its own
# branch's copy. A human can bypass with `git commit --no-verify`; agents are refused by guard.mjs.
set -uo pipefail

root=$(git rev-parse --show-toplevel) || exit 0
check="$root/scripts/sprint/quality-check.mjs"
[ -f "$check" ] || exit 0

if ! command -v node >/dev/null 2>&1; then
  echo "pre-commit: node not found on PATH — the shape-limit check did NOT run" >&2
  exit 0
fi

exec node "$check" --staged
