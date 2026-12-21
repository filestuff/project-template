#!/usr/bin/env bash
# migrations/v1.37.0.sh on scratch repos: it seeds docs/ARCHITECTURE.md and docs/glossary.md for an
# install that predates them (the engine never adds a new seeded file), records each in the
# manifest and stages it. A repo's own ARCHITECTURE.md / glossary, at docs/ or the root, is never
# touched and stops the seed. A re-run (journal wiped) changes nothing; an unknown tier is a
# no-op; a template tree without the files fails so the upgrade retries.
set -euo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY
REPO_DIR=$(cd "$(dirname "$0")/.." && pwd)
MIG="$REPO_DIR/migrations/v1.37.0.sh"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
fail() { echo "FAIL: $*"; exit 1; }

setup() { # setup <name>
  R="$T/$1"
  mkdir -p "$R/.claude" "$R/docs" "$R/scripts"
  git init -q "$R"
  cp -R "$REPO_DIR/lite/scripts/template" "$R/scripts/"
  printf '{\n  "tier": "lite",\n  "files": {"docs/x.md": {"class": "managed"}}\n}\n' >"$R/.claude/template-manifest.json"
  git -C "$R" add -A
  git -C "$R" -c user.email=t@example.com -c user.name=t commit -qm init --no-verify
}
run() { # run <repo> [tier] [template-dir]
  (cd "$1" && TEMPLATE_TIER=${2:-lite} REPO_ROOT="$1" TEMPLATE_DIR="${3:-$REPO_DIR}" JOURNAL_FILE="$1/.git/template-update/migrations/v1.37.0.journal" bash "$MIG" >"$1/.mig.out" 2>&1)
}
seeded() { # seeded <repo> <dest>
  node -e 'const m=require(process.argv[1]); const e=m.files[process.argv[2]]; process.exit(e && e.class==="seeded" ? 0 : 1)' "$1/.claude/template-manifest.json" "$2"
}

# 1. an install without either file gets both unfilled templates, manifest entries, staged
setup fresh
run "$R" || { cat "$R/.mig.out"; fail "fresh: migration failed"; }
for f in docs/ARCHITECTURE.md docs/glossary.md; do
  cmp -s "$R/$f" "$REPO_DIR/lite/$f" || fail "fresh: $f is not the shipped template"
  seeded "$R" "$f" || fail "fresh: manifest entry for $f missing"
  git -C "$R" diff --cached --name-only | grep -qx "$f" || fail "fresh: $f not staged"
done
before=$(cd "$R" && cat docs/ARCHITECTURE.md docs/glossary.md .claude/template-manifest.json)
rm -f "$R/.git/template-update/migrations/v1.37.0.journal"
run "$R" || fail "fresh: re-run failed"
[ "$before" = "$(cd "$R" && cat docs/ARCHITECTURE.md docs/glossary.md .claude/template-manifest.json)" ] || fail "fresh: re-run changed something"

# 2. a repo's own files are kept, block the seed, get no manifest entry and are not staged
setup own
printf '# Our architecture\n' >"$R/ARCHITECTURE.md"
printf '# Terms\nedited, not staged\n' >"$R/docs/glossary.md"
run "$R" full || { cat "$R/.mig.out"; fail "own: migration failed"; }
[ -e "$R/docs/ARCHITECTURE.md" ] && fail "own: seeded docs/ARCHITECTURE.md beside a root ARCHITECTURE.md"
[ "$(cat "$R/docs/glossary.md")" = "$(printf '# Terms\nedited, not staged')" ] || fail "own: the existing glossary was rewritten"
seeded "$R" docs/glossary.md && fail "own: a kept file must not be recorded as seeded"
git -C "$R" diff --cached --name-only | grep -qx "docs/glossary.md" && fail "own: staged the user's own glossary edits"

# 3. unknown tier: no-op. A template tree without the files: fails so the next upgrade retries.
setup badtier
run "$R" weird || fail "badtier: should exit 0"
[ -f "$R/docs/ARCHITECTURE.md" ] && fail "badtier: must not seed"
setup notree
mkdir -p "$T/empty-tree"
run "$R" lite "$T/empty-tree" && fail "notree: should fail so the upgrade retries it"

echo "ok: migration v1.37.0"
