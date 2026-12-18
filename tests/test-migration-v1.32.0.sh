#!/usr/bin/env bash
# migrations/v1.32.0.sh on scratch repos: it seeds docs/sprints/VERIFY.md for an install that
# predates it (the engine never adds a new seeded file), records it in the manifest, and never
# touches a file someone already wrote. A re-run (journal wiped) changes nothing; an unknown tier
# is a no-op; a template tree without the file fails so the upgrade retries.
set -euo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY
REPO_DIR=$(cd "$(dirname "$0")/.." && pwd)
MIG="$REPO_DIR/migrations/v1.32.0.sh"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
fail() { echo "FAIL: $*"; exit 1; }

setup() { # setup <name>
  R="$T/$1"
  mkdir -p "$R/.claude" "$R/docs/sprints" "$R/scripts"
  git init -q "$R"
  cp -R "$REPO_DIR/lite/scripts/template" "$R/scripts/"
  printf '{\n  "tier": "lite",\n  "files": {"docs/x.md": {"class": "managed"}}\n}\n' >"$R/.claude/template-manifest.json"
  git -C "$R" add -A
  git -C "$R" -c user.email=t@example.com -c user.name=t commit -qm init --no-verify
}
run() { # run <repo> [tier] [template-dir]
  (cd "$1" && TEMPLATE_TIER=${2:-lite} REPO_ROOT="$1" TEMPLATE_DIR="${3:-$REPO_DIR}" JOURNAL_FILE="$1/.git/template-update/migrations/v1.32.0.journal" bash "$MIG" >"$1/.mig.out" 2>&1)
}

# 1. an install without the file gets the unfilled template, a manifest entry, and it is staged
setup fresh
run "$R" || { cat "$R/.mig.out"; fail "fresh: migration failed"; }
cmp -s "$R/docs/sprints/VERIFY.md" "$REPO_DIR/lite/docs/sprints/VERIFY.md" || fail "fresh: the seeded file is not the shipped template"
node -e 'const m=require(process.argv[1]); const e=m.files["docs/sprints/VERIFY.md"]; process.exit(e && e.class==="seeded" ? 0 : 1)' "$R/.claude/template-manifest.json" || fail "fresh: manifest entry missing"
git -C "$R" diff --cached --name-only | grep -qx "docs/sprints/VERIFY.md" || fail "fresh: not staged"
before=$(cd "$R" && cat docs/sprints/VERIFY.md .claude/template-manifest.json)
rm -f "$R/.git/template-update/migrations/v1.32.0.journal"
run "$R" || fail "fresh: re-run failed"
[ "$before" = "$(cd "$R" && cat docs/sprints/VERIFY.md .claude/template-manifest.json)" ] || fail "fresh: re-run changed something"

# 2. a recipe someone already wrote is never touched
setup written
printf '# Mine\nnpm run dev, then open :3000\n' >"$R/docs/sprints/VERIFY.md"
run "$R" full || fail "written: migration failed"
[ "$(cat "$R/docs/sprints/VERIFY.md")" = "$(printf '# Mine\nnpm run dev, then open :3000')" ] || fail "written: the existing file was rewritten"

# 3. unknown tier: no-op. A template tree without the file: fails so the next upgrade retries.
setup badtier
run "$R" weird || fail "badtier: should exit 0"
[ -f "$R/docs/sprints/VERIFY.md" ] && fail "badtier: must not seed"
setup notree
mkdir -p "$T/empty-tree"
run "$R" lite "$T/empty-tree" && fail "notree: should fail so the upgrade retries it"

echo "ok: migration v1.32.0"
