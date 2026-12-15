#!/usr/bin/env bash
# migrations/v1.22.1.sh on scratch repos: a stray GEMINI.project-block.md (installed by a
# pre-v1.22.0 engine) is removed with its manifest entry; GEMINI.md is created from it when
# absent and left alone when present; an `ignored` or unlisted file is not touched; a re-run
# (journal wiped) changes nothing.
set -euo pipefail
REPO_DIR=$(cd "$(dirname "$0")/.." && pwd)
MIG="$REPO_DIR/migrations/v1.22.1.sh"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
fail() { echo "FAIL: $*"; exit 1; }

setup() { # setup <name> <manifest-entry-json-or-empty>
  R="$T/$1"
  mkdir -p "$R/.claude"
  git init -q "$R"
  printf '# demo — Antigravity Instructions\n\nRules.\n' >"$R/GEMINI.project-block.md"
  if [ -n "$2" ]; then
    printf '{\n  "tier": "lite",\n  "files": {\n    "GEMINI.project-block.md": %s,\n    "docs/x.md": {"class": "managed"}\n  }\n}\n' "$2" >"$R/.claude/template-manifest.json"
  else
    printf '{\n  "tier": "lite",\n  "files": {}\n}\n' >"$R/.claude/template-manifest.json"
  fi
  git -C "$R" add -A
  git -C "$R" -c user.email=t@example.com -c user.name=t commit -qm init
}

run() { # run <repo> [tier]
  (cd "$1" && TEMPLATE_TIER=${2:-lite} REPO_ROOT="$1" JOURNAL_FILE="$1/.git/template-update/migrations/v1.22.1.journal" bash "$MIG" >/dev/null)
}

entry() { node -e 'const m=require(process.argv[1]);console.log(process.argv[2] in m.files ? "present" : "absent")' "$1/.claude/template-manifest.json" GEMINI.project-block.md; }

# 1. Managed stray, no GEMINI.md → GEMINI.md created, stray + entry gone, staged.
setup managed '{"class": "managed", "renderHash": "abc"}'
run "$R"
[ -f "$R/GEMINI.project-block.md" ] && fail "managed: stray file still present"
[ "$(entry "$R")" = absent ] || fail "managed: manifest entry still present"
[ "$(head -1 "$R/GEMINI.md")" = "<!-- BEGIN project-template -->" ] || fail "managed: GEMINI.md lacks BEGIN marker"
[ "$(tail -1 "$R/GEMINI.md")" = "<!-- END project-template -->" ] || fail "managed: GEMINI.md lacks END marker"
grep -qx "Rules." "$R/GEMINI.md" || fail "managed: GEMINI.md lacks the block text"
git -C "$R" diff --cached --name-status | grep -q "^D	GEMINI.project-block.md" || fail "managed: deletion not staged"
git -C "$R" diff --cached --name-status | grep -q "^A	GEMINI.md" || fail "managed: GEMINI.md not staged"
before=$(cd "$R" && git status --porcelain; cat GEMINI.md .claude/template-manifest.json)
rm -f "$R/.git/template-update/migrations/v1.22.1.journal"
run "$R"
after=$(cd "$R" && git status --porcelain; cat GEMINI.md .claude/template-manifest.json)
[ "$before" = "$after" ] || fail "managed: re-run changed something"

# 2. GEMINI.md already present → kept byte-for-byte; stray still removed.
setup existing '{"class": "managed"}'
printf 'mine\n' >"$R/GEMINI.md"
run "$R" full
[ "$(cat "$R/GEMINI.md")" = mine ] || fail "existing: GEMINI.md was rewritten"
[ -f "$R/GEMINI.project-block.md" ] && fail "existing: stray file still present"

# 3. Ignored by the user → untouched.
setup ignored '{"class": "managed", "ignored": true}'
run "$R"
[ -f "$R/GEMINI.project-block.md" ] || fail "ignored: file was removed"
[ "$(entry "$R")" = present ] || fail "ignored: manifest entry was dropped"
[ -f "$R/GEMINI.md" ] && fail "ignored: GEMINI.md was created"

# 4. Not in the manifest (user's own file) → untouched.
setup unlisted ''
run "$R"
[ -f "$R/GEMINI.project-block.md" ] || fail "unlisted: file was removed"

# 4b. The orca tier (full plus the add-on) is handled like any other known tier.
setup orca '{"class": "managed"}'
run "$R" orca
[ -f "$R/GEMINI.project-block.md" ] && fail "orca: stray file still present"
[ -f "$R/GEMINI.md" ] || fail "orca: GEMINI.md not created"

# 5. Unknown tier → no-op.
setup badtier '{"class": "managed"}'
run "$R" weird
[ -f "$R/GEMINI.project-block.md" ] || fail "badtier: file was removed"

echo "ok: migration v1.22.1"
