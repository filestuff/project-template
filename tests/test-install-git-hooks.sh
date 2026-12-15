#!/usr/bin/env bash
# scripts/sprint/install-git-hooks.sh: its own --self-test (scratch repo: install is idempotent
# and covers a linked worktree, which runs ITS OWN branch's check; a checkout without the script
# is never blocked; uninstall removes only our hook; a foreign pre-commit hook exits 3 and is
# untouched; core.hooksPath exits 4, prints the line to add and writes nothing).
set -euo pipefail
REPO_DIR=$(cd "$(dirname "$0")/.." && pwd)
out=$(bash "$REPO_DIR/lite/scripts/sprint/install-git-hooks.sh" --self-test) || { echo "$out"; echo "FAIL: install-git-hooks.sh --self-test"; exit 1; }
echo "$out" | grep -q "self-test OK" || { echo "$out"; echo "FAIL: no OK line"; exit 1; }
bash -n "$REPO_DIR/lite/scripts/hooks/git-pre-commit.sh"
echo "ok: install-git-hooks.sh"
