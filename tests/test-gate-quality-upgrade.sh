#!/usr/bin/env bash
# The v1.26.0 gate.sh change reaches a downstream repo through /template-upgrade's three-way
# merge (gate.sh is a managed, placeholder-rendered file), and must not cost them their commands.
# Reproduces that merge: OLD = this gate.sh without the quality block (what v1.25.0 shipped),
# NEW = this gate.sh, LOCAL = OLD rendered with a downstream repo's own gate commands, worktree
# gate commands and local edits. `git merge-file` must merge clean and keep every one of them.
# Also: the rendered gate runs the check first, before (and in addition to) the reduced worktree
# gate, and passes `--base auto`.
set -euo pipefail
REPO_DIR=$(cd "$(dirname "$0")/.." && pwd)
GATE="$REPO_DIR/lite/scripts/sprint/gate.sh"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
fail() { echo "FAIL: $*"; exit 1; }

# OLD: the gate without the quality block (the block is the comment run + the if/fi after `set -euo`).
awk '
  /^# Shape limits/ { skip = 1 }
  skip && /^fi$/ { skip = 0; blank = 1; next }
  skip { next }
  blank && /^$/ { blank = 0; next }
  { blank = 0; print }
' "$GATE" >"$T/old.tmpl"
grep -q quality-check "$T/old.tmpl" && fail "could not derive the pre-v1.26.0 gate"
diff -q "$T/old.tmpl" "$GATE" >/dev/null && fail "the gate has no quality block"

render() { # render <template> <out> <gate> <worktree-gate>
  GATE_CMDS=$3 WT_CMDS=$4 perl -pe 's/\{\{GATE_COMMANDS\}\}/$ENV{GATE_CMDS}/; s/\{\{WORKTREE_GATE_COMMANDS\}\}/$ENV{WT_CMDS}/' "$1" >"$2"
}
render "$T/old.tmpl" "$T/old.sh" "echo base" ""
render "$GATE" "$T/new.sh" "echo base" ""
# LOCAL: their own gate chain and worktree chain, plus a hand edit near the top.
render "$T/old.tmpl" "$T/local.sh" "uv run ruff check . && uv run pytest -q" "./node_modules/.bin/biome check ."
sed -i.bak 's|^set -euo pipefail$|set -euo pipefail\nexport PYTHONHASHSEED=0 # local edit|' "$T/local.sh" && rm "$T/local.sh.bak"

cp "$T/local.sh" "$T/merged.sh"
git merge-file "$T/merged.sh" "$T/old.sh" "$T/new.sh" || fail "the upgrade's three-way merge of gate.sh conflicts"
grep -q 'quality-check.mjs" --base auto' "$T/merged.sh" || fail "the merged gate lacks the quality call"
grep -q 'uv run ruff check . && uv run pytest -q' "$T/merged.sh" || fail "the merge lost the downstream gate commands"
grep -q './node_modules/.bin/biome check .' "$T/merged.sh" || fail "the merge lost the downstream worktree gate commands"
grep -q 'PYTHONHASHSEED=0 # local edit' "$T/merged.sh" || fail "the merge lost a local edit"
bash -n "$T/merged.sh" || fail "the merged gate is not valid bash"
q=$(grep -n 'quality-check.mjs' "$T/merged.sh" | head -1 | cut -d: -f1)
w=$(grep -n 'in_linked_worktree' "$T/merged.sh" | head -1 | cut -d: -f1)
[ "$q" -lt "$w" ] || fail "the quality check must run before the linked-worktree branch (else the reduced gate skips it)"

# Behaviour: the check runs in a primary checkout AND in a linked worktree with a reduced gate,
# and a failing check stops the gate before any project command.
R="$T/repo"
mkdir -p "$R/scripts/sprint"
git init -q "$R"
cp "$GATE" "$R/scripts/sprint/gate.sh"
cp "$REPO_DIR/full-overlay/scripts/sprint/worktree-guard.sh" "$R/scripts/sprint/"
printf 'process.stdout.write(`quality-check ${process.argv.slice(2).join(" ")}\\n`); process.exit(Number(process.env.QC_EXIT || 0));\n' >"$R/scripts/sprint/quality-check.mjs"
sed -i.bak -e 's|{{GATE_COMMANDS}}|echo ran-normal-gate|' -e 's|{{WORKTREE_GATE_COMMANDS}}|echo ran-reduced-gate|' "$R/scripts/sprint/gate.sh" && rm "$R/scripts/sprint/gate.sh.bak"
git -C "$R" add -A && git -C "$R" -c user.email=t@example.com -c user.name=t commit -qm init
out=$(cd "$R" && bash scripts/sprint/gate.sh)
echo "$out" | grep -q 'quality-check --base auto' && echo "$out" | grep -q ran-normal-gate || fail "primary: the gate should run the check then its commands: $out"
git -C "$R" worktree add -q "$T/wt" -b wt
out=$(cd "$T/wt" && bash scripts/sprint/gate.sh)
echo "$out" | grep -q 'quality-check --base auto' && echo "$out" | grep -q ran-reduced-gate || fail "worktree: the reduced gate must still run the check first: $out"
if out=$(cd "$R" && QC_EXIT=1 bash scripts/sprint/gate.sh 2>&1); then fail "a failing check must fail the gate"; fi
echo "$out" | grep -q ran-normal-gate && fail "a failing check must stop the gate before the project's commands"

echo "ok: gate.sh quality block merges clean and runs first"
