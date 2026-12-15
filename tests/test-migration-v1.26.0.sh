#!/usr/bin/env bash
# migrations/v1.26.0.sh on scratch repos: it seeds scripts/sprint/quality.json for the detected
# stack (the engine never copies a new seeded file), records it in the manifest, installs the
# git pre-commit hook, and never touches what is not its own — an existing quality.json keeps
# its tuned numbers, a foreign pre-commit hook or a core.hooksPath is left alone and does NOT
# fail the migration. A re-run (journal wiped) changes nothing; an unknown tier is a no-op.
set -euo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY
REPO_DIR=$(cd "$(dirname "$0")/.." && pwd)
MIG="$REPO_DIR/migrations/v1.26.0.sh"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
fail() { echo "FAIL: $*"; exit 1; }

setup() { # setup <name>  — a repo that already received the v1.26.0 payload from the file-level upgrade
  R="$T/$1"
  mkdir -p "$R/.claude" "$R/scripts"
  git init -q "$R"
  cp -R "$REPO_DIR/lite/scripts/sprint" "$REPO_DIR/lite/scripts/hooks" "$REPO_DIR/lite/scripts/template" "$R/scripts/"
  rm -f "$R/scripts/sprint/quality.json" # seeded: the engine does not copy it
  printf '{\n  "tier": "lite",\n  "files": {"docs/x.md": {"class": "managed"}}\n}\n' >"$R/.claude/template-manifest.json"
  git -C "$R" add -A
  git -C "$R" -c user.email=t@example.com -c user.name=t commit -qm init --no-verify
}

run() { # run <repo> [tier]  — returns the migration's exit code
  (cd "$1" && TEMPLATE_TIER=${2:-lite} REPO_ROOT="$1" TEMPLATE_DIR="$REPO_DIR" JOURNAL_FILE="$1/.git/template-update/migrations/v1.26.0.journal" bash "$MIG" >"$1/.mig.out" 2>&1)
}
cfg() { node -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(eval(process.argv[2]))' "$1/scripts/sprint/quality.json" "$2"; }

# 1. Python + uv repo → ruff on, with the no-sync uv prefix; hook installed; manifest entry; staged.
setup py
printf '[project]\nname = "x"\ndependencies = ["pydantic"]\n[tool.uv]\n' >"$R/pyproject.toml"
touch "$R/uv.lock"
run "$R" || { cat "$R/.mig.out"; fail "py: migration failed"; }
[ "$(cfg "$R" 'c.adapters.ruff.enabled')" = true ] || fail "py: ruff not enabled"
[ "$(cfg "$R" 'c.adapters.ruff.command')" = "uv run --no-sync ruff" ] || fail "py: uv repo must get the no-sync prefix (link-mode safe)"
[ "$(cfg "$R" 'c.adapters.biome.enabled')" = false ] || fail "py: biome must stay off"
[ "$(cfg "$R" 'c.builtin.inheritance.frameworkBases.includes("BaseModel")')" = true ] || fail "py: pydantic repo should allow BaseModel"
[ "$(cfg "$R" 'c.thresholds.maxFunctionLines')" = 50 ] || fail "py: thresholds missing"
[ "$(cd "$R" && bash scripts/sprint/install-git-hooks.sh --check)" = installed ] || fail "py: hook not installed"
node -e 'const m=require(process.argv[1]); const e=m.files["scripts/sprint/quality.json"]; process.exit(e && e.class==="seeded" ? 0 : 1)' "$R/.claude/template-manifest.json" || fail "py: manifest entry missing"
git -C "$R" diff --cached --name-only | grep -qx "scripts/sprint/quality.json" || fail "py: quality.json not staged"
before=$(cd "$R" && cat scripts/sprint/quality.json .claude/template-manifest.json .git/hooks/pre-commit)
rm -f "$R/.git/template-update/migrations/v1.26.0.journal"
run "$R" || fail "py: re-run failed"
after=$(cd "$R" && cat scripts/sprint/quality.json .claude/template-manifest.json .git/hooks/pre-commit)
[ "$before" = "$after" ] || fail "py: re-run changed something"

# 2. Biome repo → biome on; ESLint-only repo → eslint on; neither → all off and still succeeds.
setup biome
printf '{"devDependencies":{"@biomejs/biome":"2"}}\n' >"$R/package.json"
run "$R" || fail "biome: migration failed"
[ "$(cfg "$R" 'c.adapters.biome.enabled')" = true ] && [ "$(cfg "$R" 'c.adapters.eslint.enabled')" = false ] || fail "biome: wrong adapter"
[ "$(cfg "$R" 'c.adapters.biome.command')" = "./node_modules/.bin/biome" ] || fail "biome: must call the binary directly, never a package manager"
setup eslint
printf '{"devDependencies":{"eslint":"9","react":"18"}}\n' >"$R/package.json"
run "$R" || fail "eslint: migration failed"
[ "$(cfg "$R" 'c.adapters.eslint.enabled')" = true ] && [ "$(cfg "$R" 'c.adapters.biome.enabled')" = false ] || fail "eslint: wrong adapter"
[ "$(cfg "$R" 'c.builtin.inheritance.frameworkBases.includes("Component")')" = true ] || fail "eslint: react repo should allow Component"
setup bare
run "$R" full || fail "bare: migration failed"
[ "$(cfg "$R" 'Object.values(c.adapters).some((a) => a.enabled)')" = false ] || fail "bare: nothing detected, nothing enabled"

# 3. A repo that tuned quality.json keeps it byte for byte.
setup tuned
printf '{"thresholds":{"maxParams":3}}\n' >"$R/scripts/sprint/quality.json"
run "$R" || fail "tuned: migration failed"
[ "$(cat "$R/scripts/sprint/quality.json")" = '{"thresholds":{"maxParams":3}}' ] || fail "tuned: quality.json was rewritten"

# 4. A foreign pre-commit hook is not clobbered and does not fail the migration.
setup foreign
printf '#!/bin/sh\necho theirs\n' >"$R/.git/hooks/pre-commit"
chmod +x "$R/.git/hooks/pre-commit"
run "$R" || { cat "$R/.mig.out"; fail "foreign: a foreign hook must not fail the migration"; }
grep -q theirs "$R/.git/hooks/pre-commit" && ! grep -q project-template "$R/.git/hooks/pre-commit" || fail "foreign: the hook was modified"
grep -q 'git-pre-commit.sh' "$R/.mig.out" || fail "foreign: the migration should print the line to add"

# 4b. core.hooksPath (husky) likewise.
setup husky
git -C "$R" config core.hooksPath .husky
run "$R" || fail "husky: core.hooksPath must not fail the migration"
[ -e "$R/.git/hooks/pre-commit" ] && fail "husky: nothing may be written to .git/hooks"
grep -q 'git-pre-commit.sh' "$R/.mig.out" || fail "husky: the migration should print the line to add"

# 5. Unknown tier → no-op; payload missing → fails (retried on the next upgrade).
setup badtier
run "$R" weird || fail "badtier: should exit 0"
[ -f "$R/scripts/sprint/quality.json" ] && fail "badtier: must not seed"
setup nopayload
rm "$R/scripts/sprint/quality-check.mjs"
run "$R" && fail "nopayload: should fail so the upgrade retries it"

echo "ok: migration v1.26.0"
