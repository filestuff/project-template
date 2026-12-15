#!/usr/bin/env bash
# Installs the git pre-commit hook that runs the shape-limit ratchet
# (scripts/hooks/git-pre-commit.sh -> scripts/sprint/quality-check.mjs --staged).
#
#   install-git-hooks.sh              install (idempotent: re-running rewrites only our own hook)
#   install-git-hooks.sh --check      report: installed | missing | foreign | hookspath
#   install-git-hooks.sh --uninstall  remove our hook; never touches one that is not ours
#   install-git-hooks.sh --self-test  scratch repo, a linked worktree, a foreign hook, core.hooksPath
#
# Git hooks live in the COMMON git dir, so one install covers every linked worktree. The hook
# is a thin wrapper that resolves scripts/hooks/git-pre-commit.sh from the worktree it runs in:
# a sprint worktree runs its own branch's copy of the check.
#
# Never clobbers a hook that is not ours. If a `pre-commit` exists without our marker line, or
# core.hooksPath is set (husky and the like), nothing is written: the exact line to add is
# printed and the exit code says which case it was.
#
# Exit: 0 ok · 1 error / (--check) hook missing · 3 a foreign pre-commit hook exists
#       4 core.hooksPath is set (hooks live elsewhere)
set -euo pipefail

MARKER="# project-template:pre-commit-quality — managed by scripts/sprint/install-git-hooks.sh"
EXIT_FOREIGN=3
EXIT_HOOKSPATH=4
LINE='bash "$(git rev-parse --show-toplevel)/scripts/hooks/git-pre-commit.sh"'

hooks_file() {
  local common
  common=$(cd "$(git rev-parse --git-common-dir)" && pwd -P)
  echo "$common/hooks/pre-commit"
}

# installed | missing | foreign | hookspath
state() {
  local file
  if [ -n "$(git config --get core.hooksPath || true)" ]; then echo hookspath; return; fi
  file=$(hooks_file)
  if [ ! -e "$file" ]; then echo missing; return; fi
  if grep -qxF "$MARKER" "$file"; then echo installed; else echo foreign; fi
}

print_manual_instruction() {
  echo "install-git-hooks: not installed — $1" >&2
  echo "install-git-hooks: add this line to your pre-commit hook (or .husky/pre-commit):" >&2
  echo "  $LINE" >&2
}

write_hook() {
  local file
  file=$(hooks_file)
  mkdir -p "$(dirname "$file")"
  cat >"$file" <<HOOK
#!/bin/sh
$MARKER
root=\$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
[ -f "\$root/scripts/hooks/git-pre-commit.sh" ] || exit 0
exec bash "\$root/scripts/hooks/git-pre-commit.sh" "\$@"
HOOK
  chmod +x "$file"
}

cmd_install() {
  case "$(state)" in
    hookspath) print_manual_instruction "core.hooksPath is set to '$(git config --get core.hooksPath)'"; return $EXIT_HOOKSPATH ;;
    foreign) print_manual_instruction "a pre-commit hook already exists at $(hooks_file) and is not ours"; return $EXIT_FOREIGN ;;
  esac
  write_hook
  echo "install-git-hooks: pre-commit hook installed at $(hooks_file) (covers every linked worktree)"
}

cmd_check() {
  local s
  s=$(state)
  echo "$s"
  case "$s" in
    installed) return 0 ;;
    foreign) return $EXIT_FOREIGN ;;
    hookspath) return $EXIT_HOOKSPATH ;;
    *) return 1 ;;
  esac
}

cmd_uninstall() {
  case "$(state)" in
    installed) rm -f "$(hooks_file)"; echo "install-git-hooks: removed our pre-commit hook" ;;
    foreign) echo "install-git-hooks: the pre-commit hook is not ours — left alone" ;;
    hookspath) echo "install-git-hooks: core.hooksPath is set — nothing of ours to remove here" ;;
    *) echo "install-git-hooks: no pre-commit hook — nothing to remove" ;;
  esac
}

# --- --self-test ------------------------------------------------------------
run_self_test() {
  local scratch self
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY
  self=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/$(basename "${BASH_SOURCE[0]}")
  scratch=$(mktemp -d)
  # shellcheck disable=SC2064 # expand now: `scratch` is local and gone when EXIT fires
  trap "rm -rf '$scratch'" EXIT
  fail() { echo "FAIL: $1"; exit 1; }
  commit() { git -C "$1" -c user.email=t@example.com -c user.name=t -c commit.gpgsign=false commit -q "${@:2}"; }
  hook() { (cd "$1" && bash "$self" "${@:2}"); }
  stub() { mkdir -p "$1/scripts/hooks"; printf '#!/usr/bin/env bash\necho "%s"\nexit %s\n' "$2" "$3" >"$1/scripts/hooks/git-pre-commit.sh"; }

  local primary="$scratch/primary" wt="$scratch/wt"
  git init -q "$primary"
  commit "$primary" --allow-empty -m base
  git -C "$primary" worktree add -q "$wt" -b wt

  [ "$(hook "$primary" --check || true)" = missing ] || fail "(a) fresh repo should report missing"
  hook "$primary" >/dev/null || fail "(b) install failed"
  [ "$(hook "$wt" --check)" = installed ] || fail "(c) the linked worktree should see the same installed hook"
  local before after
  before=$(cat "$primary/.git/hooks/pre-commit")
  hook "$primary" >/dev/null || fail "(d) re-install failed"
  after=$(cat "$primary/.git/hooks/pre-commit")
  [ "$before" = "$after" ] || fail "(d) re-install changed the hook"

  stub "$primary" "primary-copy" 1
  git -C "$primary" add -A
  commit "$primary" -m "refused" 2>/dev/null && fail "(e) the primary's check should have refused the commit"
  stub "$wt" "worktree-copy" 0
  git -C "$wt" add -A
  commit "$wt" -m "allowed" >/dev/null 2>&1 || fail "(f) the worktree should run ITS OWN copy of the check (which passes)"
  git -C "$primary" reset -q --hard
  rm -f "$primary/scripts/hooks/git-pre-commit.sh"
  commit "$primary" --allow-empty -m "no script in this checkout" || fail "(g) a checkout without the script must not be blocked"

  hook "$primary" --uninstall >/dev/null
  [ -e "$primary/.git/hooks/pre-commit" ] && fail "(h) uninstall left our hook"

  local foreign="$scratch/foreign"
  git init -q "$foreign"
  printf '#!/bin/sh\necho theirs\n' >"$foreign/.git/hooks/pre-commit"
  chmod +x "$foreign/.git/hooks/pre-commit"
  local rc=0
  hook "$foreign" >/dev/null 2>&1 || rc=$?
  [ "$rc" -eq $EXIT_FOREIGN ] || fail "(i) a foreign hook should exit $EXIT_FOREIGN, got $rc"
  grep -q theirs "$foreign/.git/hooks/pre-commit" || fail "(i) the foreign hook was modified"
  hook "$foreign" --uninstall >/dev/null
  [ -e "$foreign/.git/hooks/pre-commit" ] || fail "(j) uninstall removed a foreign hook"
  [ "$(hook "$foreign" --check || true)" = foreign ] || fail "(k) --check should report foreign"

  local husky="$scratch/husky"
  git init -q "$husky"
  git -C "$husky" config core.hooksPath .husky
  rc=0
  hook "$husky" >/dev/null 2>&1 || rc=$?
  [ "$rc" -eq $EXIT_HOOKSPATH ] || fail "(l) core.hooksPath should exit $EXIT_HOOKSPATH, got $rc"
  local said
  said=$(hook "$husky" 2>&1 || true)
  case "$said" in *"scripts/hooks/git-pre-commit.sh"*) ;; *) fail "(m) the instruction should name the line to add" ;; esac
  [ -e "$husky/.git/hooks/pre-commit" ] && fail "(n) nothing should be written when core.hooksPath is set"

  echo "self-test OK"
}

case "${1:-}" in
  "") cmd_install ;;
  --check) cmd_check ;;
  --uninstall) cmd_uninstall ;;
  --self-test) run_self_test ;;
  *) echo "usage: install-git-hooks.sh [--check | --uninstall | --self-test]" >&2; exit 1 ;;
esac
