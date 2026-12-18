#!/usr/bin/env bash
# Crash recovery of the lifecycle scripts. The principle (lite/docs/principles/
# make-operations-idempotent.md) is "what if the previous run crashed at every possible
# point?" — this test asks it of the scripts that serialise every change to main.
#
# How a run is interrupted: fault injection, not timing. `git` and `node` are wrapped by
# a script first on PATH that counts its invocations (the scripts' own, and the ones
# claims.mjs and regen.mjs make). On the Nth call it either
#   kill-before  SIGKILLs the whole process group before the call runs (a power cut: no trap runs)
#   kill-after   lets the call finish, then SIGKILLs the group
#   fail         makes the call exit 1 (the script's own error path and its EXIT trap run)
#   term-before  sends SIGTERM to the group (a `kill`: the EXIT trap runs)
# and N sweeps the calls the script makes, so step boundaries are covered and nothing
# depends on timing. Each sweep is sampled at a fixed stride chosen per script, so the run
# stays short (CRASH_FULL=1 runs every call in every mode); there is no randomness. Cases
# run in parallel, each in its own copy of a fixture repo with its own bare origin.
#
# After an interruption each case asserts the state, recovers the way the docs say (lock.sh
# steal --force and its checklist, or merge-sprint.sh abort), and re-runs the same command,
# which must converge. Assertions are named for the PROTOCOL.md invariants:
#   invariant 1  lifecycle state lives on main: a sprint file is in exactly one status
#                directory, and a commit never carries half a transaction
#   invariant 4  the primary checkout is the ledger: parked on main, clean after a transaction
#   invariant 5  every mutation of main goes through the lock: a dead run never leaves it
#                held in a way the documented recovery cannot clear
#
# A defect whose fix is a judgment call is not asserted as passing: known() prints
# `KNOWN: <what>` and the suite continues. The check that calls it stays the right behaviour.
set -euo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY
REPO_DIR=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d)
trap '[[ -n ${CRASH_KEEP:-} ]] && echo "kept $TMP" || rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)
JOBS=${CRASH_JOBS:-$(sysctl -n hw.ncpu 2>/dev/null || nproc 2>/dev/null || echo 4)}
[[ $JOBS -le 8 ]] || JOBS=8
ONLY=${CRASH_ONLY:-}

REAL_GIT=$(command -v git)
REAL_NODE=$(command -v node)
HARNESS_PGID=$(ps -o pgid= -p $$ | tr -d ' ')

# --- the fault-injecting wrappers ------------------------------------------------
FIBIN="$TMP/fibin"
mkdir -p "$FIBIN"
for tool in git node; do
  real=$REAL_GIT
  [[ $tool == node ]] && real=$REAL_NODE
  cat >"$FIBIN/$tool" <<EOF
#!/bin/bash
real=$real
if [ -n "\${FI_AT:-}" ]; then
  # two stages of one pipeline (node ... | node ...) call at once: take the counter under a lock
  until (set -C; : >"\$FI_COUNTER.lk") 2>/dev/null; do :; done
  n=0
  [ -f "\$FI_COUNTER" ] && read -r n <"\$FI_COUNTER"
  n=\$((n + 1))
  echo "\$n" >"\$FI_COUNTER"
  /bin/rm -f "\$FI_COUNTER.lk"
  if [ "\$n" -eq "\$FI_AT" ]; then
    echo "$tool \$*" >"\$FI_COUNTER.hit"
    pg=\$(ps -o pgid= -p \$\$ | tr -d ' ')
    if [ "\$pg" = "\$FI_HARNESS_PGID" ]; then echo "fault wrapper: refusing to signal the harness's process group" >&2; exit 99; fi
    case "\$FI_MODE" in
    fail) exit 1 ;;
    kill-before) kill -9 -- "-\$pg"; sleep 30 ;;
    kill-after) "\$real" "\$@" || true; kill -9 -- "-\$pg"; sleep 30 ;;
    term-before) kill -TERM -- "-\$pg"; sleep 30 ;;
    esac
  fi
fi
exec "\$real" "\$@"
EOF
  chmod +x "$FIBIN/$tool"
done

# --- reporting (all per case: a case runs in its own subshell) ----------------------
CTX=""
OUT=/dev/null
die() {
  echo "FAIL [$CTX]: $1" >&2
  if [[ -f $OUT ]]; then echo "--- last script output:" >&2; tail -15 "$OUT" >&2; fi
  exit 1
}
# A case the scripts do not handle and whose fix is a judgment call: report, never fail.
known() { echo "KNOWN|$1|$CTX"; }

# --- fixtures: a full-tier install, a bare origin, sprints in every status -------------
sprint_file() { # sprint_file <repo> <dir> <id> <kebab>
  local r=$1 dir=$2 id=$3 kebab=$4
  cat >"$r/docs/sprints/$dir/$id-$kebab.md" <<EOS
---
sprint: $id
status: $dir
goal: g
short: $kebab
depends_on: []
blocks: []
tags: []
story_points: 1
plan_date: 2026-09-01
start_date: $([[ $dir == backlog ]] && echo null || echo 2026-09-01)
end_date: null
summary: "Shipped $kebab (TODOS #7)."
touches:
  - src/$kebab.txt
---

# $id: $kebab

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

build_base() { # build_base <dest>: S-001..S-003 in backlog, S-010 in flight on a branch, origin in step
  local d=$1 r="$1/repo"
  mkdir -p "$r/scripts/sprint" "$r/docs/sprints/"{backlog,in-progress,done,rejected}
  cp "$REPO_DIR"/full-overlay/scripts/sprint/*.sh "$REPO_DIR"/full-overlay/scripts/sprint/*.mjs "$REPO_DIR"/full-overlay/scripts/sprint/claims-tokens.json "$r/scripts/sprint/"
  cp "$REPO_DIR/lite/scripts/sprint/close-check.mjs" "$REPO_DIR/lite/scripts/sprint/paths.mjs" "$REPO_DIR/lite/scripts/sprint/ledger.mjs" "$r/scripts/sprint/"
  cp "$REPO_DIR/full-overlay/docs/sprints/INDEX.md" "$REPO_DIR/full-overlay/docs/sprints/ROADMAP.md" "$r/docs/sprints/"
  cp "$REPO_DIR/lite/docs/DOC_HEALTH.md" "$r/docs/"
  chmod +x "$r"/scripts/sprint/*.sh
  touch "$r"/docs/sprints/{backlog,in-progress,done,rejected}/.gitkeep # as installed: a reset must not prune the directories
  sprint_file "$r" backlog S-001 alpha
  sprint_file "$r" backlog S-002 beta
  sprint_file "$r" backlog S-003 gamma
  sprint_file "$r" in-progress S-010 flying
  (
    cd "$r"
    git init -q -b main --template=
    git config user.email t@t && git config user.name t && git config commit.gpgsign false
    printf '.claude/\n' >.gitignore
    git add -A && git commit -qm "init ledger"
    git worktree add -q "$r/.claude/worktrees/S-010-flying" -b S-010-flying main
    mkdir -p "$r/.claude/worktrees/S-010-flying/src"
    echo work >"$r/.claude/worktrees/S-010-flying/src/flying.txt"
    git -C "$r/.claude/worktrees/S-010-flying" add -A
    git -C "$r/.claude/worktrees/S-010-flying" commit -qm "S-010: do the thing"
    # main moves on after the branch was cut, so `prepare` has something to merge
    echo note >docs/notes.md && git add docs/notes.md && git commit -qm "docs: a note"
    git clone -q --bare --template= "$r" "$d/origin.git"
    git remote add origin "$d/origin.git"
    git fetch -q origin
    git branch -q --set-upstream-to=origin/main main
  )
}

# A private copy of a snapshot: repo + origin, with the worktree links and the remote re-pointed.
new_case() { # new_case <snapshot-dir> — sets C, R, OUT, CNT; cwd = the repo
  rm -rf "$C"
  cp -R "$1" "$C"
  R="$C/repo"
  OUT="$C/out"
  CNT="$C/fi-count"
  git -C "$R" remote set-url origin "$C/origin.git"
  local wt
  for wt in "$R"/.claude/worktrees/*; do
    [[ -d $wt ]] && git -C "$R" worktree repair "$wt" >/dev/null 2>&1
  done
  cd "$R"
}

# --- running a command, with or without a fault ---------------------------------------
RC=0
fi_run() { # fi_run <mode> <at> <cmd...> — sets RC, writes $OUT
  local mode=$1 at=$2 pid
  shift 2
  rm -f "$CNT" "$CNT.hit" "$CNT.lk"
  set -m
  (FI_MODE=$mode FI_AT=$at FI_COUNTER=$CNT FI_HARNESS_PGID=$HARNESS_PGID PATH="$FIBIN:$PATH" exec "$@" >"$OUT" 2>&1) &
  pid=$!
  RC=0
  { wait "$pid"; } 2>/dev/null || RC=$?
  set +m
  return 0
} 2>/dev/null
plain() { RC=0; "$@" >"$OUT" 2>&1 || RC=$?; } # sets RC, writes $OUT
calls_made() { local n=0; [[ -f $CNT ]] && read -r n <"$CNT"; echo "$n"; }
hit_call() { cat "$CNT.hit" 2>/dev/null | cut -c1-100 || true; }

# --- state probes (real git and node, never the wrappers) --------------------------------
SS=scripts/sprint
lock_state() { if [[ -d .git/sprint-main.lock ]]; then echo LOCKED; else echo FREE; fi; }
tracked_dirty() { git status --porcelain --untracked-files=no; }
IDS="S-001 S-002 S-003 S-010"
# Every sprint file the tree holds, as "<status dir> <id>" lines (H: main's committed tree, W: the working tree).
sprint_homes() {
  if [[ $1 == H ]]; then
    git ls-tree -r --name-only HEAD docs/sprints
  else
    find docs/sprints/backlog docs/sprints/in-progress docs/sprints/rejected docs/sprints/done -name 'S-*.md' -type f
  fi | awk -F/ '/^(.*\/)?docs\/sprints\/(backlog|in-progress|rejected|done)\// && $NF ~ /^S-[0-9]+-/ {
    d = "done"; for (i = 1; i <= NF; i++) if ($i == "backlog" || $i == "in-progress" || $i == "rejected") d = $i
    match($NF, /^S-[0-9]+/); print substr($NF, RSTART, RLENGTH), d }'
}
assert_one_home() { # invariant 1: each sprint file in exactly one status directory
  local homes id n
  homes=$(sprint_homes "$1")
  for id in $IDS; do
    n=$(grep -c "^$id " <<<"$homes" || true)
    [[ $n -eq 1 ]] || die "invariant 1: $id has $n homes in the $1 tree: $(grep "^$id " <<<"$homes" | tr '\n' ' ')"
  done
}
assert_status_matches_dir() { # invariant 1: no half-written commit — HEAD's copy says the status its directory says
  local bad
  bad=$(git grep -n '^status: ' HEAD -- docs/sprints/backlog docs/sprints/in-progress docs/sprints/done |
    awk -F: '$2 ~ /\/S-[0-9]+-/ { split($2, p, "/"); st = $5; sub(/^ /, "", st); if (st != p[3]) print $2 " says " st }')
  [[ -z $bad ]] || die "invariant 1: a sprint file says a status other than its directory's (a half-written commit): $bad"
}
assert_clean_main() { # invariant 4: parked on main, tracked tree clean, no merge left running
  [[ $(git branch --show-current) == main ]] || die "invariant 4: primary checkout is not on main"
  [[ -z $(tracked_dirty) ]] || die "invariant 4: tracked changes left in the primary checkout: $(tracked_dirty | tr '\n' ' ')"
  [[ ! -f .git/MERGE_HEAD ]] || die "invariant 4: a merge is left in progress on main"
}
assert_lock_free() { [[ $(lock_state) == FREE ]] || die "invariant 5: lock still held ($(cat .git/sprint-main.lock/owner 2>/dev/null | grep -v TOKEN | tr '\n' ' '))"; }
assert_hit() { [[ -f $CNT.hit ]] || die "the injection point was never reached (the run made $(calls_made) calls) — the call count is not deterministic"; }
subject_count() { git log --format=%s | grep -c "$1" || true; }

# The documented recovery for a lock a dead run left held (PROTOCOL.md "The sprint-main lock":
# show status to the user, confirm, `lock.sh steal --force`, then follow its RECOVERY CHECKLIST).
recover_steal() {
  [[ $(lock_state) == LOCKED ]] || return 0
  plain bash "$SS/lock.sh" steal --force
  grep -q 'RECOVERY CHECKLIST' "$OUT" || die "steal --force did not print its recovery checklist"
  if git rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1; then git merge --abort; fi
  if [[ -n $(tracked_dirty) ]]; then git restore --staged --worktree -- docs/sprints docs/DOC_HEALTH.md; fi
}
# pushed or pending: origin never holds something local main lacks, and any ledger commit
# that did not reach origin is still on local main to be pushed by the next push.
assert_origin_behind_or_equal() {
  git fetch -q origin main
  git merge-base --is-ancestor origin/main main || die "origin/main is not an ancestor of main — a push diverged"
}
settle_push() { # the next push (push-main.sh, as a checkpoint would) delivers any pending ledger commit
  plain bash "$SS/push-main.sh" --wait 0
  [[ $RC -eq 0 ]] || die "push-main.sh after recovery exited $RC"
  git fetch -q origin main
  [[ $(git rev-parse main) == "$(git rev-parse origin/main)" ]] || die "a ledger commit is not on origin after the next push"
}

# --- the sweep, run as parallel cases ---------------------------------------------------
PIDS=()
RESF=()
FAILED=0
NCASES=0
SHOWN=0
reap_one() {
  local pid=${PIDS[0]} res=${RESF[0]}
  PIDS=(${PIDS[@]+"${PIDS[@]:1}"})
  RESF=(${RESF[@]+"${RESF[@]:1}"})
  local st=0
  wait "$pid" || st=$?
  if [[ $st -ne 0 ]]; then
    FAILED=1
    SHOWN=$((SHOWN + 1))
    if [[ $SHOWN -le 3 ]]; then
      echo "FAIL: a case exited $st ($res)"
      cat "$res"
    fi
  fi
}
spawn() { # spawn <result-file> <fn> <args…>
  local res=$1
  shift
  while [[ ${#PIDS[@]} -ge $JOBS ]]; do reap_one; done
  ("$@") >"$res" 2>&1 &
  PIDS+=("$!")
  RESF+=("$res")
}
reap_all() { while [[ ${#PIDS[@]} -gt 0 ]]; do reap_one; done; }

run_case() { # run_case <k> <label> <snapshot> <post-fn> <mode> <n> -- <cmd…>
  local k=$1 label=$2 snap=$3 post=$4 mode=$5 n=$6
  shift 7
  # a command that fails unchecked under set -e would otherwise end the case without a word
  set -E
  trap 'echo "FAIL [$CTX]: the case stopped on an unchecked failure at line $LINENO: $BASH_COMMAND" >&2' ERR
  C="$TMP/c$k"
  CTX="$label: $mode at call $n"
  new_case "$snap"
  fi_run "$mode" "$n" "$@"
  assert_hit
  CTX="$label: $mode at call $n ($(hit_call))"
  if [[ -n ${CRASH_TRACE:-} ]]; then echo "interrupted: $CTX -> rc=$RC lock=$(lock_state) tracked-changes=$(tracked_dirty | grep -c . || true) head=$(git log -1 --format=%s | cut -c1-40)" >>"$TMP/trace"; fi
  "$post" "$mode" "$n" "$RC"
}

# sweep <label> <snapshot> <post-fn> <stride> -- <cmd…>
#   Queues its interrupted runs on the shared pool and returns; the sweeps overlap, the end of
#   the file waits for them all.
#   A clean run first (its call count is the sweep's range); then kill-before every <stride>
#   calls, fail every 2*stride+1 and term-before every 3*stride+1 (offset so the three modes
#   land on different calls), and kill-after at the last call.
SWEEPS=0
EXTRA_ITEMS="" # extra mode:N points for the next sweep (set by the caller, cleared by sweep)
SWEEP_TERM=1   # 0: skip SIGTERM cases for the next sweep (scripts with no EXIT trap gain nothing from them)
TOTAL=0
sweep() {
  local label=$1 snap=$2 post=$3 kstride=$4 total mode n ncase=0 list="$EXTRA_ITEMS" term=$SWEEP_TERM
  EXTRA_ITEMS="" SWEEP_TERM=1
  shift 5
  if [[ -n $ONLY && $label != *$ONLY* ]]; then return 0; fi
  C="$TMP/c0"
  CTX="$label: clean run"
  new_case "$snap"
  fi_run none 999999 "$@"
  total=$(calls_made)
  TOTAL=$total
  [[ $total -gt 0 ]] || die "the clean run made no git/node calls — the wrapper is not on PATH"
  "$post" clean 0 "$RC"
  SWEEPS=$((SWEEPS + 1))
  [[ -n ${CRASH_FULL:-} ]] && kstride=1
  n=1
  while [[ $n -le $total ]]; do list="$list kill-before:$n"; n=$((n + kstride)); done
  n=2
  while [[ $n -le $total ]]; do list="$list fail:$n"; n=$((n + 2 * kstride + 1)); done
  if [[ $term -eq 1 || -n ${CRASH_FULL:-} ]]; then
    n=3
    while [[ $n -le $total ]]; do list="$list term-before:$n"; n=$((n + 3 * kstride + 1)); done
  fi
  list="$list kill-after:$total"
  local item
  for item in $list; do
    mode=${item%%:*} n=${item##*:}
    ncase=$((ncase + 1))
    NCASES=$((NCASES + 1))
    spawn "$TMP/res.$NCASES" run_case "$NCASES" "$label" "$snap" "$post" "$mode" "$n" -- "$@"
  done
  echo "  $label: $total git/node calls, $ncase interrupted runs"
}

TOTAL_START=$SECONDS
build_base "$TMP/base"
echo "crash recovery ($JOBS parallel cases${CRASH_FULL:+, every call in every mode})"
C="$TMP/c0"

# ================================ lock.sh =========================================
# lock.sh is not a transaction, but every transaction stands on it: an acquire that dies
# between `mkdir` (the lock is taken) and a complete owner file used to leave a lock nobody
# could identify, release or continue.
post_lock() { # post_lock <mode> <n> <rc>
  local mode=$1
  if [[ $mode == clean ]]; then [[ $3 -eq 0 ]] || die "clean acquire exited $3"; return 0; fi
  case $mode in
  term-before)
    # the trap took the half-made lock down again (invariant 5)
    assert_lock_free ;;
  esac
  if [[ $(lock_state) == LOCKED ]]; then
    plain bash "$SS/lock.sh" status
    [[ $RC -eq 0 ]] || die "invariant 5: lock.sh status failed on a lock left by a dead acquire"
    if ! grep -q '^TOKEN=' .git/sprint-main.lock/owner 2>/dev/null; then
      # killed between mkdir and the owner file: acquire says what it is and how to clear it
      plain bash "$SS/lock.sh" acquire second --wait 0
      [[ $RC -eq 75 ]] || die "invariant 5: acquire on an owner-less lock exited $RC, want 75"
      grep -q 'steal --force' "$OUT" || die "invariant 5: the refusal on an owner-less lock does not name the fix (steal --force)"
      # left for over a minute, it is reclaimed without anyone's help
      touch -t 202001010000 .git/sprint-main.lock
      plain bash "$SS/lock.sh" acquire second --wait 0
      [[ $RC -eq 0 ]] || die "invariant 5: an owner-less lock older than a minute was not reclaimed (exit $RC)"
      return 0
    fi
  fi
  recover_steal
  assert_lock_free
  plain bash "$SS/lock.sh" acquire second --wait 0
  [[ $RC -eq 0 ]] || die "invariant 5: acquire after recovery exited $RC"
}
EXTRA_ITEMS="term-before:2 term-before:1"
sweep "lock.sh acquire" "$TMP/base" post_lock 1 -- bash "$SS/lock.sh" acquire first --wait 0

# A waiter that is killed must not disturb the holder; a held lock older than an hour is flagged
# stale and cleared by steal --force (the documented recovery), after which acquire works.
lock_waiter_and_stale() {
  C="$TMP/c-lock"
  CTX="lock.sh: waiter killed, stale holder"
  new_case "$TMP/base"
  local tok sig pid
  tok=$(bash "$SS/lock.sh" acquire holder --wait 0)
  for sig in TERM HUP; do
    (bash "$SS/lock.sh" acquire waiter --wait 60 >"$OUT" 2>&1 & echo $! >"$C/waiter.pid"; wait) &
    sleep 1
    pid=$(cat "$C/waiter.pid")
    pkill -"$sig" -P "$pid" 2>/dev/null || true
    kill -"$sig" "$pid" 2>/dev/null || true
    sleep 0.3
    [[ $(lock_state) == LOCKED ]] || die "invariant 5: a waiter killed by SIG$sig released the holder's lock"
    grep -q '^LABEL=holder$' .git/sprint-main.lock/owner || die "invariant 5: a waiter killed by SIG$sig changed the owner"
  done
  plain bash "$SS/lock.sh" release "$tok"
  [[ $RC -eq 0 ]] || die "release by the holder's token failed ($RC)"
  assert_lock_free
  tok=$(bash "$SS/lock.sh" acquire old --wait 0)
  local old=$(($(date +%s) - 7200))
  sed -i.bak "s/^EPOCH=.*/EPOCH=$old/" .git/sprint-main.lock/owner && rm -f .git/sprint-main.lock/owner.bak
  plain bash "$SS/lock.sh" status
  grep -q '^STALE=probably' "$OUT" || die "invariant 5: a lock held two hours is not flagged stale"
  grep -q "$tok" "$OUT" && die "status printed the release token"
  recover_steal
  assert_lock_free
  plain bash "$SS/lock.sh" acquire next --wait 0
  [[ $RC -eq 0 ]] || die "acquire after steal exited $RC"
}
if [[ -z $ONLY || "lock.sh waiter" == *$ONLY* ]]; then
  NCASES=$((NCASES + 1))
  spawn "$TMP/res.$NCASES" lock_waiter_and_stale
  echo "  lock.sh: a waiter killed by TERM/HUP leaves the holder alone; a stale lock recovers"
fi

# ============================ start / unstart / reserve ===================================
# One transaction shape: lock, mutate, commit, (push), release. Interrupted at any call:
# main's committed tree is consistent (invariant 1); where the EXIT trap can run (fail, term,
# int) the lock is free and the primary checkout is clean (invariants 5 and 4); after the
# documented recovery the same command converges: it does the job or reports it done.
TXN_RERUN=""   # command (words) that repeats the transaction
TXN_SETTLE=0   # 1: also push what is pending afterwards (the sweep that runs with push)
txn_final=""   # function asserting the finished state
post_txn() { # post_txn <mode> <n> <rc>
  local mode=$1 n=$2
  if [[ $mode == clean ]]; then
    [[ $3 -eq 0 ]] || die "a clean run exited $3"
    "$txn_final"
    return 0
  fi
  assert_one_home H
  assert_status_matches_dir
  case $mode in
  fail | term-before)
    # the last call is the lock release itself: a fault there is a death after all the work
    if [[ $n -lt $TOTAL ]]; then
      assert_lock_free
      assert_clean_main
      assert_one_home W
    fi ;;
  esac
  recover_steal
  assert_lock_free
  assert_clean_main
  assert_one_home W
  # shellcheck disable=SC2086
  plain bash $TXN_RERUN
  case $RC in
  0 | 3) ;;
  2) grep -qE 'expected exactly one (backlog|in-progress) file|already reserved' "$OUT" || die "the re-run refused with exit 2 for another reason: $(tail -3 "$OUT")" ;;
  *) die "the re-run exited $RC: $(tail -3 "$OUT")" ;;
  esac
  "$txn_final"
  assert_one_home H
  assert_one_home W
  assert_status_matches_dir
  assert_clean_main
  assert_lock_free
  # no lost ledger commit: the next push delivers whatever did not reach origin
  if [[ $TXN_SETTLE -eq 1 ]]; then settle_push; fi
}

final_start() {
  [[ -f docs/sprints/in-progress/S-001-alpha.md && ! -f docs/sprints/backlog/S-001-alpha.md ]] || die "S-001 is not in in-progress/ alone"
  grep -q '^status: in-progress' docs/sprints/in-progress/S-001-alpha.md || die "S-001's status was not flipped"
  grep -q '^  - src/alpha.txt' docs/sprints/in-progress/S-001-alpha.md || die "S-001 lost its claims"
  [[ $(subject_count '^sprint: start S-001') -eq 1 ]] || die "want exactly one start commit, got $(subject_count '^sprint: start S-001')"
  git show HEAD~0:docs/sprints/INDEX.md >/dev/null
  git log -1 --format=%s --grep='^sprint: start S-001' | grep -q . || die "no start commit"
  # the INDEX the commit carries lists S-001 as in progress: the move and the regen are one commit
  git show "$(git log -1 --format=%H --grep='^sprint: start S-001')":docs/sprints/INDEX.md | grep -q 'S-001' || die "invariant 1: the start commit's INDEX.md does not list S-001"
}
txn_final=final_start
TXN_RERUN="$SS/start.sh S-001 --wait 0"
post_start() { post_txn "$@"; }
TXN_SETTLE=1
sweep "start.sh (with push)" "$TMP/base" post_txn 5 -- bash "$SS/start.sh" S-001 --wait 0

final_unstart() {
  [[ -f docs/sprints/backlog/S-010-flying.md && ! -f docs/sprints/in-progress/S-010-flying.md ]] || die "S-010 is not in backlog/ alone"
  grep -q '^status: backlog' docs/sprints/backlog/S-010-flying.md || die "S-010's status was not reset"
  [[ $(subject_count '^sprint: unstart S-010') -eq 1 ]] || die "want exactly one unstart commit, got $(subject_count '^sprint: unstart S-010')"
}
txn_final=final_unstart
TXN_RERUN="$SS/unstart.sh S-010 --force --no-push --wait 0"
TXN_SETTLE=0
sweep "unstart.sh" "$TMP/base" post_txn 5 -- bash "$SS/unstart.sh" S-010 --force --no-push --wait 0

final_reserve() {
  local a b
  a=$(sed -n 's/^wave: //p' docs/sprints/backlog/S-002-beta.md | head -1)
  b=$(sed -n 's/^wave: //p' docs/sprints/backlog/S-003-gamma.md | head -1)
  [[ $a == W-* && $a == "$b" ]] || die "invariant 1: the two members do not carry one reservation ('$a' / '$b') — a half reservation"
  [[ $(subject_count '^sprint: reserve wave') -eq 1 ]] || die "want exactly one reservation commit, got $(subject_count '^sprint: reserve wave')"
  # the review base survives in the commit trailer
  git log -1 --grep='^sprint: reserve wave' --format=%B | grep -q '^pre_wave_sha: ' || die "the reservation lost its pre_wave_sha trailer"
}
txn_final=final_reserve
TXN_RERUN="$SS/reserve-wave.sh S-002 S-003 --no-push --wait 0"
sweep "reserve-wave.sh" "$TMP/base" post_txn 5 -- bash "$SS/reserve-wave.sh" S-002 S-003 --no-push --wait 0

# ============================ push-main.sh, ledger-push.sh ================================
# A push that dies leaves origin at its old tip or its new one — never diverged — and the next
# push delivers what is left. push-main takes the lock itself; ledger-push runs under its caller's.
AHEAD="$TMP/ahead"
cp -R "$TMP/base" "$AHEAD"
(
  C="$TMP/c-ahead"
  new_case "$AHEAD"
  echo a >docs/ledger-a.md && git add docs/ledger-a.md && git commit -qm "sprint: start S-001 — alpha [skip ci]"
  echo b >docs/ledger-b.md && git add docs/ledger-b.md && git commit -qm "docs: another note"
  rm -rf "$AHEAD" && cp -R "$C" "$AHEAD"
)
post_push() { # post_push <mode> <n> <rc>
  local mode=$1 n=$2
  if [[ $mode == clean ]]; then
    [[ $3 -eq 0 ]] || die "a clean push exited $3"
    [[ $(git rev-parse main) == "$(git -C "$C/origin.git" rev-parse main)" ]] || die "a clean push did not reach origin"
    return 0
  fi
  assert_origin_behind_or_equal
  assert_clean_main
  case $mode in
  fail | term-before)
    if [[ $n -lt $TOTAL && $CRASH_TARGET == push-main ]]; then assert_lock_free; fi ;;
  esac
  recover_steal
  assert_lock_free
  plain bash "$SS/push-main.sh" --wait 0
  [[ $RC -eq 0 ]] || die "invariant 5: push-main.sh after the crash exited $RC: $(tail -3 "$OUT")"
  git fetch -q origin main
  [[ $(git rev-parse main) == "$(git rev-parse origin/main)" ]] || die "a ledger commit never reached origin"
  plain bash "$SS/push-main.sh" --wait 0
  [[ $RC -eq 0 ]] && grep -q 'nothing to push' "$OUT" || die "a second push-main.sh did not report it already done: $(tail -3 "$OUT")"
  assert_lock_free
}
CRASH_TARGET=push-main
sweep "push-main.sh" "$AHEAD" post_push 4 -- bash "$SS/push-main.sh" --wait 0
CRASH_TARGET=ledger-push
SWEEP_TERM=0
sweep "ledger-push.sh" "$AHEAD" post_push 3 -- bash "$SS/ledger-push.sh" . main

# ================================ merge-sprint.sh =========================================
# prepare / land / finish share one lock that is held across all three (a documented design:
# "lock kept — fix and re-run, or abort"). So a death in any of them leaves the lock held under
# the land-<branch> label and the way out is the same command again, or `abort`.
BR=S-010-flying
MS="$SS/merge-sprint.sh"
PRE_HEAD=$(git -C "$TMP/base/repo" rev-parse HEAD)
BR_HEAD0=$(git -C "$TMP/base/repo" rev-parse "$BR")

lock_ours() { bash "$SS/lock.sh" continue "land-$BR" >/dev/null 2>&1; }
assert_lock_ours_or_free() {
  lock_ours || [[ $(lock_state) == FREE ]] || die "invariant 5: the lock is held by someone else's label after a dead run: $(bash "$SS/lock.sh" status | tr '\n' ' ')"
}
abort_and_check() { # the documented way out of a half-done land
  plain bash "$MS" abort "$BR"
  [[ $RC -eq 0 ]] || die "merge-sprint.sh abort exited $RC: $(tail -3 "$OUT")"
  assert_lock_free
  assert_clean_main
}

# ---- prepare: only the branch's worktree changes; the primary checkout is never touched ----
post_prepare() { # post_prepare <mode> <n> <rc>
  local mode=$1
  if [[ $mode == clean ]]; then [[ $3 -eq 3 ]] || die "a clean prepare exited $3 (want 3: main was merged in)"; return 0; fi
  assert_one_home H
  assert_clean_main                                   # prepare never mutates the primary checkout
  [[ $(git rev-parse HEAD) == "$PRE_HEAD" ]] || die "invariant 1: prepare moved main"
  local wt=.claude/worktrees/$BR
  if git -C "$wt" rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1; then die "a merge is left in progress in the worktree"; fi
  [[ -z $(git -C "$wt" status --porcelain --untracked-files=no) ]] || die "the worktree has tracked changes after a dead prepare"
  # a half-made lock (killed inside lock.sh) clears by the documented steal; otherwise it is ours or free
  if ! lock_ours && [[ $(lock_state) == LOCKED ]]; then recover_steal; fi
  assert_lock_ours_or_free
  local merged=0
  [[ $(git rev-parse "$BR") != "$BR_HEAD0" ]] && merged=1
  plain bash "$MS" prepare "$BR" --no-push --wait 0
  case $RC in 0 | 3) ;; *) die "re-run of prepare exited $RC: $(tail -3 "$OUT")" ;; esac
  # Exit 3 is the signal "main was merged into the branch: re-run the gate before land". A prepare that
  # died right after that merge leaves the merge in, and its re-run finds nothing to merge and exits 0.
  # Whether a re-run should repeat the signal (and how it would know the gate has not run since) is a
  # decision about the exit-code contract, so it is reported, not asserted away.
  if [[ $merged -eq 1 && $RC -eq 0 ]]; then
    known "prepare re-run after a crash that had already merged main into the branch exits 0 ('already contains main'), so the exit-3 'run the gate again' signal is lost"
  fi
  git merge-base --is-ancestor main "$BR" || die "after the re-run the branch does not contain main"
  lock_ours || die "invariant 5: prepare does not hold the lock for land after the re-run"
  abort_and_check
  [[ $(git rev-parse HEAD) == "$PRE_HEAD" ]] || die "abort moved main"
}
SWEEP_TERM=0
sweep "merge-sprint.sh prepare" "$TMP/base" post_prepare 3 -- bash "$MS" prepare "$BR" --no-push --wait 0

# ---- land: the one that mutates main (merge, move, flip, stamp, regen) before its pause ----
PREPARED="$TMP/prepared"
cp -R "$TMP/base" "$PREPARED"
(
  C="$TMP/c-prep"
  new_case "$PREPARED"
  plain bash "$MS" prepare "$BR" --no-push --wait 0
  [[ $RC -eq 3 ]] || { echo "fixture: prepare exited $RC"; cat "$OUT"; exit 1; }
  rm -rf "$PREPARED" && cp -R "$C" "$PREPARED"
)
land_again() { # after a recovery: prepare and land once more reach the pause (exit 4), the sprint file moved
  plain bash "$MS" prepare "$BR" --no-push --wait 0
  case $RC in 0 | 3) ;; *) die "prepare after the recovery exited $RC: $(tail -3 "$OUT")" ;; esac
  plain bash "$MS" land "$BR"
  [[ $RC -eq 4 ]] || die "land after the recovery exited $RC (want 4): $(tail -3 "$OUT")"
  [[ -f docs/sprints/done/0000-0099/S-010-flying.md && ! -f docs/sprints/in-progress/S-010-flying.md ]] || die "invariant 1: land did not leave S-010 in done/ alone"
  assert_one_home W
}
final_landed() {
  local done_file=docs/sprints/done/0000-0099/S-010-flying.md
  [[ -f $done_file && ! -f docs/sprints/in-progress/S-010-flying.md ]] || die "invariant 1: S-010 is not in done/ alone"
  grep -q '^status: done' "$done_file" || die "S-010 is in done/ without status: done"
  [[ $(subject_count '^sprint: complete S-010') -eq 1 ]] || die "want exactly one completion commit, got $(subject_count '^sprint: complete S-010')"
  [[ $(git log --first-parent --format=%s | grep -c '^sprint: merge S-010') -eq 1 ]] || die "want exactly one land merge"
  grep -q "^- merge: " "$done_file" || die "the merge SHA was not stamped"
  assert_one_home H
  assert_status_matches_dir
  assert_clean_main
  assert_lock_free
  [[ ! -e .git/sprint-main.lock ]] || die "invariant 5: the lock directory is still there"
}
post_land() { # post_land <mode> <n> <rc>
  local mode=$1
  if [[ $mode == clean ]]; then [[ $3 -eq 4 ]] || die "a clean land exited $3 (want 4)"; return 0; fi
  assert_one_home H
  assert_status_matches_dir
  assert_lock_ours_or_free
  [[ $(lock_state) == LOCKED ]] || die "invariant 5: a dead land released the lock (it is meant to hold it until finish or abort)"
  abort_and_check
  [[ $(git rev-parse HEAD) == "$PRE_HEAD" ]] || die "abort left main somewhere other than where land found it"
  assert_one_home W
  land_again
}
SWEEP_TERM=0
sweep "merge-sprint.sh land (then abort)" "$PREPARED" post_land 4 -- bash "$MS" land "$BR"

# re-running land itself, with no abort: it finishes the job or refuses and names the fix
post_land_rerun() { # post_land_rerun <mode> <n> <rc>
  local mode=$1
  if [[ $mode == clean ]]; then return 0; fi
  assert_lock_ours_or_free
  plain bash "$MS" land "$BR"
  case $RC in
  4) plain bash "$MS" finish "$BR"
     [[ $RC -eq 0 ]] || die "finish after a re-run of land exited $RC: $(tail -3 "$OUT")"
     final_landed ;;
  *) grep -q "merge-sprint.sh abort $BR" "$OUT" || die "re-running land after a crash exited $RC without naming the way out (abort): $(tail -3 "$OUT")"
     abort_and_check
     land_again ;;
  esac
}
SWEEP_TERM=0
sweep "merge-sprint.sh land (then land again)" "$PREPARED" post_land_rerun 4 -- bash "$MS" land "$BR"

# ---- finish: commit the completion, release the lock ----
LANDED="$TMP/landed"
cp -R "$PREPARED" "$LANDED"
(
  C="$TMP/c-landed"
  new_case "$LANDED"
  plain bash "$MS" land "$BR"
  [[ $RC -eq 4 ]] || { echo "fixture: land exited $RC"; cat "$OUT"; exit 1; }
  rm -rf "$LANDED" && cp -R "$C" "$LANDED"
)
post_finish() { # post_finish <mode> <n> <rc>
  local mode=$1
  if [[ $mode == clean ]]; then [[ $3 -eq 0 ]] || die "a clean finish exited $3"; final_landed; return 0; fi
  assert_one_home H
  assert_status_matches_dir
  assert_lock_ours_or_free
  plain bash "$MS" finish "$BR"
  [[ $RC -eq 0 ]] || die "re-running finish after a crash exited $RC: $(tail -4 "$OUT")"
  final_landed
}
SWEEP_TERM=0
sweep "merge-sprint.sh finish" "$LANDED" post_finish 3 -- bash "$MS" finish "$BR"

reap_all
for res in "$TMP"/res.*; do grep -h '^KNOWN|' "$res" 2>/dev/null || true; done | sort | awk -F'|' '
  { n[$2]++; if (!($2 in first)) first[$2] = $3 }
  END { for (k in n) printf "KNOWN: %s\n       (%d case(s); first: %s)\n", k, n[k], first[k] }'
[[ -z ${CRASH_TRACE:-} ]] || sort -t'#' -k1 "$TMP/trace" | cut -c1-230
echo "crash recovery: $SWEEPS sweeps, $NCASES interrupted runs, $((SECONDS - TOTAL_START))s"
[[ $FAILED -eq 0 ]] || exit 1

# KNOWN lines are printed by the cases themselves (see known()); summarise them once.
