#!/usr/bin/env bash
# v1.28.0: the full gate runs before anything lands, on every route that lands a sprint.
# `merge-sprint.sh land` is the only script that merges a sprint branch into main, and the three
# routes — one sprint, a batch (assemble-train.sh → land-W-*), a train (--sprints on a shared
# branch) — all go through it. For a project that has set a scoped gate command, `land`:
#   • runs scripts/sprint/gate.sh itself in the branch's worktree when no passing UNSCOPED gate is
#     recorded for the branch's exact tree, and refuses (exit 7, main untouched, lock kept) when it
#     is red, naming the sprints whose files the failure mentions;
#   • does not run it again when the record exists (the batch's one gate run in the integration
#     worktree) — and a merge of main that changes the tree makes the record stale.
# A project with no scoped command is not held to it: land behaves exactly as before.
set -euo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY
REPO_DIR=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)
W=W-20260901-ab12
FIXN=0

sprint_file() { # $1 = id, $2 = kebab — a COMPLETE in-progress record touching src/<kebab>.txt
  cat <<EOS
---
sprint: $1
status: in-progress
goal: g
short: $2
depends_on: []
blocks: []
tags: []
story_points: 1
risk: low
tier: standard
plan_date: 2026-09-01
start_date: 2026-09-01
end_date: null
summary: "Shipped $2 (TODOS #7)."
touches:
  - src/$2.txt
---

# $1: $2

## Scope

### Deliverables

1. **Thing**
   - Acceptance criteria:
     - Automated:
       - [x] \`npm test\` → 1 passed
         - Evidence: \`npm test\` → 1 passed

### Out of Scope

- nothing

## Completion Log

### Outcome

Shipped the thing.

### Commits

_(stamped at land)_

### Review

— not run: low risk (Step 3.5)

### Deviations from brief

— none

### Deferred

— none

### Learnings

— none

### Close checklist

- [x] Gate green — gate: all checks passed
- [x] Docs synced — none: nothing referenced
- [x] New docs registered — none: no new docs
- [x] ADR check — none: no decision
- [x] Deferred work logged — none: nothing deferred
- [x] Deployed — n/a: test fixture
EOS
}

# build_repo <scoped|plain>: a full-tier install whose gate counts its runs in $GATE_LOG and is red
# while any src/ file says BROKEN. `scoped` also sets a scoped command in scripts/sprint/gate.json.
build_repo() {
  FIXN=$((FIXN + 1))
  R="$TMP/repo$FIXN"
  GATE_LOG="$TMP/gate-runs-$FIXN.log"
  : >"$GATE_LOG"
  mkdir -p "$R/scripts/sprint/quality" "$R/docs/sprints/"{backlog,in-progress,done,rejected} "$R/src"
  cp "$REPO_DIR"/full-overlay/scripts/sprint/*.sh "$REPO_DIR"/full-overlay/scripts/sprint/*.mjs "$REPO_DIR"/full-overlay/scripts/sprint/claims-tokens.json "$R/scripts/sprint/"
  cp "$REPO_DIR"/lite/scripts/sprint/{close-check,paths,ledger,gate-scope,timings}.mjs "$REPO_DIR/lite/scripts/sprint/gate.sh" "$REPO_DIR/lite/scripts/sprint/gate.json" "$R/scripts/sprint/"
  cp -R "$REPO_DIR/lite/scripts/sprint/gate-scope" "$REPO_DIR/lite/scripts/sprint/timings" "$R/scripts/sprint/"
  cp "$REPO_DIR"/lite/scripts/sprint/quality/{changes,glob}.mjs "$R/scripts/sprint/quality/"
  cp "$REPO_DIR/full-overlay/docs/sprints/INDEX.md" "$REPO_DIR/full-overlay/docs/sprints/ROADMAP.md" "$R/docs/sprints/"
  cp "$REPO_DIR/lite/docs/DOC_HEALTH.md" "$R/docs/"
  # render the gate: one command that logs its run and fails on a BROKEN src file
  GATE_CMD="echo run >>'$GATE_LOG'; if grep -rl BROKEN src; then exit 1; fi" perl -pi -e 's/\{\{GATE_COMMANDS\}\}/$ENV{GATE_CMD}/; s/\{\{WORKTREE_GATE_COMMANDS\}\}//' "$R/scripts/sprint/gate.sh"
  chmod +x "$R"/scripts/sprint/*.sh
  cd "$R"
  git init -q && git branch -M main
  printf '.claude/\n' >.gitignore
  git config user.email t@t && git config user.name t
  [[ $1 == scoped ]] && node scripts/sprint/gate-scope.mjs configure --command 'echo scoped {files}' >/dev/null
  echo base >src/shared.txt
  for pair in "S-001 alpha" "S-002 beta" "S-003 gamma"; do
    set -- $pair
    sprint_file "$1" "$2" >"docs/sprints/in-progress/$1-$2.md"
  done
  git add -A && git commit -qm "init ledger"
  MS="$R/scripts/sprint/merge-sprint.sh"
  AT="$R/scripts/sprint/assemble-train.sh"
  GATE_JSON="$R/scripts/sprint/gate.json"
}

OUT="" CODE=0
run() { set +e; OUT=$("$@" 2>&1); CODE=$?; set -e; }
fail() { echo "$1"; echo "$OUT"; exit 1; }
want_code() { [[ $CODE -eq $1 ]] || fail "$2: expected exit $1, got $CODE:"; }
gate_runs() { wc -l <"$GATE_LOG" | tr -d ' '; }
lock_held() { [[ $(bash "$R/scripts/sprint/lock.sh" status) != FREE ]]; }

# worktree <branch> <id-kebab> <file> <content> — a sprint branch with one deliverable commit.
worktree() {
  git worktree add -q "$R/.claude/worktrees/$1" -b "$1" main
  mkdir -p "$R/.claude/worktrees/$1/$(dirname "$3")"
  printf '%s\n' "$4" >"$R/.claude/worktrees/$1/$3"
  git -C "$R/.claude/worktrees/$1" add -A
  git -C "$R/.claude/worktrees/$1" commit -qm "${2%%-*}-${2#*-}: build"
}
prep() { set +e; bash "$MS" prepare "$1" --no-push >/dev/null 2>&1; local c=$?; set -e; [[ $c -eq 0 || $c -eq 3 ]] || { echo "prepare $1 exited $c"; exit 1; }; }

# ====== 1. a project with NO scoped command: land never runs the gate (unchanged behaviour) ======
build_repo plain
worktree S-001-alpha S-001 src/alpha.txt a
prep S-001-alpha
run bash "$MS" land S-001-alpha
want_code 4 "plain land"
[[ $(gate_runs) -eq 0 ]] || fail "a project with no scoped command must not get an extra gate run at land"
bash "$MS" finish S-001-alpha --no-push >/dev/null

# ====== 2. scoped configured, no record: land runs the full gate once, then lands ======
build_repo scoped
worktree S-001-alpha S-001 src/alpha.txt a
prep S-001-alpha
HEAD0=$(git rev-parse main)
run bash "$MS" land S-001-alpha
want_code 4 "scoped land with no record"
[[ $(gate_runs) -eq 1 ]] || fail "land should run the full gate exactly once when no record exists (ran $(gate_runs)x)"
printf '%s\n' "$OUT" | grep -q 'no passing full-gate record' || fail "land did not say why it ran the gate"
[[ $(git rev-parse main) != "$HEAD0" ]] || fail "land did not merge"
bash "$MS" finish S-001-alpha --no-push >/dev/null

# ====== 3. red gate at land: exit 7, main untouched, lock kept, the sprint named; fix → lands ======
worktree S-002-beta S-002 src/beta.txt BROKEN
prep S-002-beta
HEAD1=$(git rev-parse main)
run bash "$MS" land S-002-beta
want_code 7 "red gate at land"
[[ $(git rev-parse main) == "$HEAD1" ]] || fail "main moved although the full gate was red"
[[ -f docs/sprints/in-progress/S-002-beta.md ]] || fail "sprint file moved although the full gate was red"
lock_held || fail "lock released after a red land gate (it must be kept so the fix can re-run land)"
printf '%s\n' "$OUT" | grep -q '^implicated: S-002 (src/beta.txt)' || fail "red gate did not name S-002"
printf '%s\n' "$OUT" | grep -q 'abort' || fail "no recovery path printed"
echo fixed >"$R/.claude/worktrees/S-002-beta/src/beta.txt"
git -C "$R/.claude/worktrees/S-002-beta" commit -qam "S-002: fix"
before=$(gate_runs)
run bash "$MS" land S-002-beta
want_code 4 "land after the fix, without a new prepare"
[[ $(gate_runs) -eq $((before + 1)) ]] || fail "the fixed tree must be gated again"
bash "$MS" finish S-002-beta --no-push >/dev/null

# ====== 4. a recorded unscoped pass is trusted (and only for that exact tree) ======
build_repo scoped
worktree S-001-alpha S-001 src/alpha.txt a
(cd "$R/.claude/worktrees/S-001-alpha" && bash scripts/sprint/gate.sh >/dev/null)
[[ $(gate_runs) -eq 1 ]] || fail "setup: the worktree gate should have run once"
prep S-001-alpha
run bash "$MS" land S-001-alpha
want_code 4 "land with a recorded gate"
[[ $(gate_runs) -eq 1 ]] || fail "land re-ran the gate although the exact tree had a passing record"
bash "$MS" finish S-001-alpha --no-push >/dev/null
# a SCOPED pass is never a record
worktree S-002-beta S-002 src/beta.txt b
(cd "$R/.claude/worktrees/S-002-beta" && bash scripts/sprint/gate.sh --scoped --sprint S-002 >/dev/null)
[[ $(gate_runs) -eq 1 ]] || fail "setup: a scoped run must not run the full gate"
prep S-002-beta
run bash "$MS" land S-002-beta
want_code 4 "land after only a scoped pass"
[[ $(gate_runs) -eq 2 ]] || fail "a scoped pass must not stand in for the full gate at land"
bash "$MS" finish S-002-beta --no-push >/dev/null

# ====== 5. main moved: the record is for the OLD tree, so land runs the gate again ======
build_repo scoped
worktree S-001-alpha S-001 src/alpha.txt a
worktree S-002-beta S-002 src/beta.txt b
(cd "$R/.claude/worktrees/S-001-alpha" && bash scripts/sprint/gate.sh >/dev/null)
(cd "$R/.claude/worktrees/S-002-beta" && bash scripts/sprint/gate.sh >/dev/null)
prep S-001-alpha
run bash "$MS" land S-001-alpha; want_code 4 "first land"
bash "$MS" finish S-001-alpha --no-push >/dev/null
[[ $(gate_runs) -eq 2 ]] || fail "setup: expected two worktree gate runs"
set +e; bash "$MS" prepare S-002-beta --no-push >/dev/null 2>&1; code=$?; set -e
[[ $code -eq 3 ]] || fail "prepare should have merged S-001's landing into S-002's branch (exit 3, got $code)"
run bash "$MS" land S-002-beta
want_code 4 "land after main moved"
[[ $(gate_runs) -eq 3 ]] || fail "land must re-run the full gate once main's changes were merged into the branch"
bash "$MS" finish S-002-beta --no-push >/dev/null

# ====== 6. batch route: assemble → ONE gate run in the integration worktree → land trusts it ======
build_repo scoped
worktree S-001-alpha S-001 src/alpha.txt a
worktree S-002-beta S-002 src/beta.txt b
run bash "$AT" "$W" S-001 S-002
want_code 0 "assemble"
BR=land-$W-1
IW="$R/.claude/worktrees/$BR"
(cd "$IW" && bash scripts/sprint/gate.sh >/dev/null)
prep "$BR"
run bash "$MS" land "$BR" --sprints S-001,S-002
want_code 4 "batch land"
[[ $(gate_runs) -eq 1 ]] || fail "the batch's one gate run was repeated at land (ran $(gate_runs)x)"
bash "$MS" finish "$BR" --sprints S-001,S-002 --no-push >/dev/null
# fold ran at finish: both done files carry timings written from the stamps
for f in docs/sprints/done/0000-0099/S-001-alpha.md docs/sprints/done/0000-0099/S-002-beta.md; do
  grep -q '^timings: {' "$f" || fail "$f carries no timings: line after finish"
done

# ====== 7. batch route, red: the failure names the right member; land refuses the same way ======
build_repo scoped
worktree S-001-alpha S-001 src/alpha.txt a
worktree S-002-beta S-002 src/beta.txt BROKEN
worktree S-003-gamma S-003 src/gamma.txt g
run bash "$AT" "$W" S-001 S-002 S-003
want_code 0 "assemble 3"
BR=land-$W-1
IW="$R/.claude/worktrees/$BR"
set +e; (cd "$IW" && bash scripts/sprint/gate.sh) >"$TMP/batch-gate.log" 2>&1; code=$?; set -e
[[ $code -ne 0 ]] || fail "setup: the batch gate should be red"
run node "$R/scripts/sprint/gate-scope.mjs" implicate --base main --branch "$BR" --output "$TMP/batch-gate.log"
printf '%s\n' "$OUT" | grep -qx 'implicated: S-002 (src/beta.txt)' || fail "implicate should name S-002 only"
printf '%s\n' "$OUT" | grep -q 'S-001\|S-003' && fail "implicate named an innocent member"
: >"$TMP/empty.log"
run node "$R/scripts/sprint/gate-scope.mjs" implicate --base main --branch "$BR" --output "$TMP/empty.log"
printf '%s\n' "$OUT" | grep -q 'cannot tell' || fail "with nothing to match, implicate must say it cannot tell"
prep "$BR"
HEAD2=$(git rev-parse main)
run bash "$MS" land "$BR" --sprints S-001,S-002,S-003
want_code 7 "batch land over a red tree"
[[ $(git rev-parse main) == "$HEAD2" ]] || fail "main moved although the batch was red"
printf '%s\n' "$OUT" | grep -q '^implicated: S-002' || fail "land did not name S-002"
bash "$MS" abort "$BR" >/dev/null
lock_held && fail "abort should release the lock"
bash "$AT" --cleanup "$BR" --force >/dev/null
# the documented recovery: re-assemble without the implicated sprint — green, lands
run bash "$AT" "$W" S-001 S-003
want_code 0 "re-assemble without S-002"
BR=land-$W-1
IW="$R/.claude/worktrees/$BR"
(cd "$IW" && bash scripts/sprint/gate.sh >/dev/null)
prep "$BR"
run bash "$MS" land "$BR" --sprints S-001,S-003
want_code 4 "land the green half"
bash "$MS" finish "$BR" --sprints S-001,S-003 --no-push >/dev/null

# ====== 8. train route: one shared branch, the segment lands with --sprints and is gated once ======
build_repo scoped
TW="$R/.claude/worktrees/train-W-1"
git worktree add -q "$TW" -b train-W-1 main
mkdir -p "$TW/src"
echo d >"$TW/src/alpha.txt"; git -C "$TW" add -A && git -C "$TW" commit -qm "S-001: build alpha"
echo e >"$TW/src/beta.txt";  git -C "$TW" add -A && git -C "$TW" commit -qm "S-002: build beta"
prep train-W-1
run bash "$MS" land train-W-1 --sprints S-001,S-002
want_code 4 "train land"
[[ $(gate_runs) -eq 1 ]] || fail "a train segment must be gated once at land (ran $(gate_runs)x)"
bash "$MS" finish train-W-1 --sprints S-001,S-002 --no-push >/dev/null

# ====== 9. a broken gate.json counts as opted in: land still demands the record ======
build_repo plain
echo '{ not json' >"$GATE_JSON"
git add -A && git commit -qm "break gate.json"
worktree S-001-alpha S-001 src/alpha.txt a
prep S-001-alpha
run bash "$MS" land S-001-alpha
want_code 4 "land with an unreadable gate.json"
[[ $(gate_runs) -eq 1 ]] || fail "an unreadable gate.json must not let land skip the full gate"

# ====== 10. a gate.sh that predates the record hook: land records its own clean pass ======
build_repo scoped
sed -i.bak 's/^trap gate_record EXIT$/:/' scripts/sprint/gate.sh && rm scripts/sprint/gate.sh.bak
git add -A && git commit -qm "old gate.sh (no record hook)"
worktree S-001-alpha S-001 src/alpha.txt a
prep S-001-alpha
run bash "$MS" land S-001-alpha
want_code 4 "land with a gate.sh that cannot record"
[[ $(gate_runs) -eq 1 ]] || fail "land should have run the gate once"

echo "test-land-full-gate: all checks passed"
