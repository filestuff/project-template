#!/usr/bin/env bash
# Locked sprint-completion transaction (the merge queue). Three steps, one lock
# held across all of them so main cannot move underneath:
#
#   merge-sprint.sh prepare <branch> [--no-push] [--wait <secs>]
#       Acquire the lock (KEPT until finish/abort), verify the ledger, merge
#       main into the sprint branch. Exit 0 = branch already up to date;
#       exit 3 = merge brought changes — re-run the commit gate in the
#       worktree, then call `land`.
#   merge-sprint.sh land <branch> [--sprints S-A,S-B,…] [--allow-incomplete <reason>]
#                                 [--allow-outside-claims <reason>]
#       FIRST lint every roster member's Completion Log on the branch
#       (close-check.mjs, before anything mutates): exit 5 lists what is missing
#       — fix the record on the branch and re-run `land` (no new `prepare`
#       needed), or pass --allow-incomplete "<reason>" to land anyway with the
#       reason written into the file's Deviations. THEN check claims: every path the
#       branch changed must be inside the roster's `touches:` (exit 6 lists the ones
#       that are not — `abort`, grant them with `claims.mjs add`, and prepare/land again;
#       or pass --allow-outside-claims "<reason>" to land anyway, recorded in
#       Deviations). Claims are advisory everywhere else; this is where they bind.
#       A land that already changed main (died half-way, or paused at exit 4) is not re-run: it
#       refuses with exit 1 and names `finish` (it paused) or `abort` (it died).
#       Then merge --no-ff into main,
#       move the sprint file(s) in-progress/ → done/<bucket>/ (its permanent home —
#       scripts/sprint/paths.mjs; nothing else moves), flip status/end_date, stamp
#       the `S-NNN:` deliverable commits + merge SHA under `### Commits`, regenerate
#       (INDEX/ROADMAP blocks + the bucket's LEDGER.md, from each file's `summary:`).
#       Where the project has set a scoped gate command (scripts/sprint/gate.json), `land` ALSO
#       requires a passing full (unscoped) gate recorded for the branch's exact tree and runs
#       scripts/sprint/gate.sh in the branch's worktree itself when there is none — exit 7 on a red
#       gate, naming the sprints whose files the failure mentions; main is untouched (lock kept).
#       Exits 4: author the semantic docs on main (docs/DOC_HEALTH.md row + History;
#       INDEX.md's ONE `_Last updated_` line, overwritten; ROADMAP.md narrative),
#       then `finish`.
#   merge-sprint.sh finish <branch> [--sprints S-A,S-B,…] [--no-push]
#       Verify, commit `sprint: complete S-NNN`, release the lock. Never pushes:
#       local main is shared by every session in the checkout, so a push here
#       could carry another session's held code past its deploy gate. Settle
#       with `push-main.sh --expect <roster csv>` behind the deploy gate.
#       --no-push is accepted as a no-op for compatibility. Re-running a finish that died after its
#       commit releases the lock instead of failing on "nothing to commit"; after it released the
#       lock, it reports the sprint(s) already completed (exit 0).
#
# --sprints (train mode — orchestration/train.md "The serial train"): the branch carries
# several sprints and its name (`train-W-<id>`) has no sprint id, so land/finish
# take the roster explicitly and land them in ONE merge + ONE completion commit.
# Without the flag, behavior is unchanged (single sprint, id from the branch name).
#   merge-sprint.sh abort <branch>
#       Roll main back to the pre-land SHA, abort in-progress merges, release.
#   merge-sprint.sh --self-test
#       Scratch-repo check that finish never pushes and commits the land pause's edits
#       outside the ledger; never touches the real lock or origin.
#
# prepare --no-push skips its `git pull --ff-only` from origin (offline / deferred waves).
#
# Exit codes: 0 ok · 1 error (lock kept — fix and re-run, or abort) ·
# 3 gate re-run needed · 4 paused for doc authoring · 5 completion log incomplete
# (lock kept, main untouched) · 6 branch changed paths outside the roster's claims, or a claim is malformed
# (lock kept, main untouched) · 7 the full gate failed at land (lock kept, main untouched) ·
# 75 lock busy
#
# Must run under macOS /bin/bash 3.2: no mapfile/readarray/associative arrays,
# and empty-array "${arr[@]}" expansion is an unbound-variable error under set -u.
set -euo pipefail

SELF_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

# --- --self-test -------------------------------------------------------------
# Runs the real `finish` as a child process whose cwd is a scratch `mktemp -d`
# repo, so GIT_COMMON, ROOT and the lock dir (lock.sh resolves it from the cwd's
# git-common-dir) all land in the scratch repo; a bare clone stands in for
# origin. Never the real repo's lock or origin. Local main carries an unpushed
# code commit owned by another sprint — the held-completion scenario — and no
# case may move origin.
run_self_test() {
  local scratch work bare base rc out
  # An inherited GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE (hook or wrapper shell)
  # would redirect every `git -C <scratch>` below into that repo — scrub them.
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY
  SELF_TEST_SCRATCH=$(cd "$(mktemp -d)" && pwd -P)
  trap 'rm -rf "$SELF_TEST_SCRATCH"' EXIT
  scratch=$SELF_TEST_SCRATCH
  work="$scratch/work" bare="$scratch/origin.git"
  fail() { echo "FAIL: $1"; [[ -n ${out:-} ]] && echo "$out"; exit 1; }
  in_scratch() { (cd "$work" && SPRINT_MAIN_BRANCH=main "$@"); }
  done_file() { # done_file <id> <slug> <title> — a landed sprint file, staged the way land leaves it
    local path
    path="$(node "$SELF_DIR/paths.mjs" done-home "$1")/$1-$2.md"
    mkdir -p "$work/${path%/*}"
    printf -- '---\nsprint: %s\nstatus: done\n---\n\n# %s: %s\n\n## Completion Log\n' "$1" "$1" "$3" >"$work/$path"
    git -C "$work" add -- "$path"
  }
  hold_lock() { in_scratch bash "$SELF_DIR/lock.sh" acquire "land-$1" --wait 0 >/dev/null; }
  finish() { rc=0; out=$(in_scratch bash "$SELF_DIR/merge-sprint.sh" finish "$@" 2>&1) || rc=$?; }
  origin_moved() { [[ $(git -C "$bare" rev-parse main) != "$base" ]]; }
  subject() { git -C "$work" log -1 --format=%s main; }

  git init -q -b main "$work"
  git -C "$work" config user.email "selftest@example.com"
  git -C "$work" config user.name "merge-sprint self-test"
  git -C "$work" config commit.gpgsign false
  mkdir -p "$work/docs/sprints/done" "$work/src"
  local f
  for f in docs/sprints/INDEX.md docs/sprints/ROADMAP.md docs/DOC_HEALTH.md README.md AGENTS.md; do echo "# $f" >"$work/$f"; done
  git -C "$work" add docs README.md AGENTS.md
  git -C "$work" commit -q -m "base"
  git clone -q --bare "$work" "$bare"
  git -C "$work" remote add origin "$bare"
  git -C "$work" fetch -q origin
  base=$(git -C "$bare" rev-parse main)
  echo 'export {};' >"$work/src/held.ts"
  git -C "$work" add src/held.ts
  git -C "$work" commit -q -m "S-900: held code"

  [[ $(in_scratch git rev-parse --path-format=absolute --git-common-dir) == "$scratch"/* ]] ||
    fail "scratch repo's git-common-dir does not resolve inside $scratch — refusing to run finish"

  # (a) default mode (no flag) commits locally and leaves origin alone
  done_file S-1 one One
  hold_lock S-1-one
  finish S-1-one
  [[ $rc -eq 0 ]] || fail "(a) finish should succeed (rc=$rc)"
  origin_moved && fail "(a) finish moved origin — it swept the held S-900 code past its deploy gate"
  [[ $(subject) == "sprint: complete S-1 — One" ]] || fail "(a) completion commit missing (HEAD: $(subject))"
  [[ ! -d "$work/.git/sprint-main.lock" ]] || fail "(a) lock not released"
  grep -q -- 'push-main.sh --expect S-1' <<<"$out" || fail "(a) deferral line should name push-main.sh --expect S-1"

  # (b) train roster with the (no-op) --no-push flag
  done_file S-2 two Two
  done_file S-3 three Three
  hold_lock train-W-x
  finish train-W-x --sprints S-2,S-3 --no-push
  [[ $rc -eq 0 ]] || fail "(b) train finish should succeed (rc=$rc)"
  origin_moved && fail "(b) finish moved origin"
  [[ $(subject) == "sprint: complete S-2,S-3" ]] || fail "(b) completion commit missing (HEAD: $(subject))"
  grep -q -- '--expect S-2,S-3' <<<"$out" || fail "(b) deferral line should name --expect S-2,S-3"

  # (c) land lock not held → 75, origin untouched
  done_file S-4 four Four
  finish S-4-four
  [[ $rc -eq 75 ]] || fail "(c) finish without the land lock should exit 75 (rc=$rc)"
  origin_moved && fail "(c) finish moved origin"
  git -C "$work" reset -q --hard HEAD

  # (d) the land pause edited README.md / AGENTS.md (outside docs/) and created a new ADR;
  # a stray file was already untracked when land started. finish commits the edits and the
  # new file with the completion, names them in the body, and leaves the stray alone.
  local lock="$work/.git/sprint-main.lock"
  echo 'stray' >"$work/stray.txt"
  done_file S-5 five Five
  hold_lock S-5-five
  (cd "$work" && git ls-files --others --exclude-standard) >"$lock/preland-untracked"
  echo '- watchdog row' >>"$work/README.md"
  echo '- new rule' >>"$work/AGENTS.md"
  mkdir -p "$work/docs/decisions"
  echo '# ADR-005' >"$work/docs/decisions/005-new.md"
  finish S-5-five
  [[ $rc -eq 0 ]] || fail "(d) finish should succeed (rc=$rc)"
  [[ $(subject) == "sprint: complete S-5 — Five" ]] || fail "(d) completion commit missing (HEAD: $(subject))"
  local committed
  committed=$(git -C "$work" show --name-only --format= HEAD)
  for f in README.md AGENTS.md docs/decisions/005-new.md; do
    grep -qxF "$f" <<<"$committed" || fail "(d) $f was not committed with the completion"
    git -C "$work" log -1 --format=%b HEAD | grep -qxF -- "- $f" || fail "(d) commit body does not name $f"
  done
  grep -qxF stray.txt <<<"$committed" && fail "(d) a file untracked before land was committed"
  [[ -z $(git -C "$work" status --porcelain --untracked-files=no) ]] || fail "(d) tracked leftovers after finish"

  # (e) no land snapshot (finish run without land): tracked edits are still committed, a new
  # file is named in a warning but not committed.
  done_file S-6 six Six
  hold_lock S-6-six
  echo '- another row' >>"$work/README.md"
  echo 'x' >"$work/docs/new-doc.md"
  finish S-6-six
  [[ $rc -eq 0 ]] || fail "(e) finish should succeed (rc=$rc)"
  committed=$(git -C "$work" show --name-only --format= HEAD)
  grep -qxF README.md <<<"$committed" || fail "(e) README.md was not committed"
  grep -qxF docs/new-doc.md <<<"$committed" && fail "(e) committed an untracked file with no land snapshot to tell it was new"
  grep -q 'docs/new-doc.md' <<<"$out" || fail "(e) the warning should name docs/new-doc.md"

  echo "self-test OK"
}

# Before GIT_COMMON/ROOT are computed, so the self-test never resolves the real repo.
if [[ "${1:-}" == "--self-test" ]]; then
  run_self_test
  exit 0
fi

GIT_COMMON=$(git rev-parse --path-format=absolute --git-common-dir)
ROOT=${GIT_COMMON%/.git}
LOCK_DIR="$GIT_COMMON/sprint-main.lock"
MAIN=${SPRINT_MAIN_BRANCH:-main}

CMD=${1:?usage: merge-sprint.sh prepare|land|finish|abort <branch>}
BRANCH=${2:?usage: merge-sprint.sh $CMD <branch>}
shift 2
NO_PUSH=0 WAIT=300 SPRINTS_CSV="" ALLOW_INCOMPLETE="" ALLOW_OUTSIDE=""
while [[ $# -gt 0 ]]; do
  case "$1" in
  --no-push) NO_PUSH=1; shift ;;
  --wait) WAIT=$2; shift 2 ;;
  --sprints) SPRINTS_CSV=$2; shift 2 ;;
  --allow-incomplete) ALLOW_INCOMPLETE=${2:?--allow-incomplete needs a reason}; shift 2 ;;
  --allow-outside-claims) ALLOW_OUTSIDE=${2:?--allow-outside-claims needs a reason}; shift 2 ;;
  *) echo "unknown arg: $1" >&2; exit 1 ;;
  esac
done

# Roster for land/finish: --sprints wins; otherwise the single id in the branch
# name. prepare/abort never use it, so an id-less branch is fine there.
SPRINTS=()
if [[ -n $SPRINTS_CSV ]]; then
  IFS=',' read -r -a SPRINTS <<<"$SPRINTS_CSV"
  for s in "${SPRINTS[@]}"; do
    [[ $s =~ ^S-[0-9]+$ ]] || { echo "--sprints: '$s' is not an S-NNN id" >&2; exit 1; }
  done
else
  SPRINT=$(echo "$BRANCH" | grep -oE '^S-[0-9]+' || true)
  if [[ -n $SPRINT ]]; then SPRINTS=("$SPRINT"); fi
fi
CSV=""
if [[ ${#SPRINTS[@]} -gt 0 ]]; then CSV=$(IFS=,; echo "${SPRINTS[*]}"); fi
FINISH_ARGS="${SPRINTS_CSV:+ --sprints $SPRINTS_CSV}"

require_roster() {
  [[ ${#SPRINTS[@]} -gt 0 ]] ||
    { echo "cannot derive a sprint id from branch '$BRANCH' — pass --sprints S-A,S-B,…" >&2; exit 1; }
}

# Phase timings (scripts/sprint/timings.mjs): best effort, one mark per roster member.
stamp_roster() { # stamp_roster <mark>
  local s
  [[ -f "$SELF_DIR/timings.mjs" ]] || return 0
  for s in ${SPRINTS[@]+"${SPRINTS[@]}"}; do
    node "$SELF_DIR/timings.mjs" stamp "$s" "$1" >/dev/null 2>&1 || true
  done
}

LABEL="land-$BRANCH"
GENERATED=(docs/sprints/INDEX.md docs/sprints/ROADMAP.md docs/DOC_HEALTH.md)

worktree_path() {
  # substr, not $2: worktree paths may contain spaces ("Claude Code", ...).
  # "worktree " is 9 chars, "branch " is 7.
  git worktree list --porcelain | awk -v b="refs/heads/$BRANCH" '
    /^worktree /{wt=substr($0,10)} /^branch /{if (substr($0,8)==b) print wt}'
}

# The full gate, once, on exactly what lands — run BEFORE main is touched, so a red gate needs no
# rollback. A project with no scoped gate command (scripts/sprint/gate.json) is not held to it:
# its worktrees never run less than the full gate. One that has set it is: unless a passing
# UNSCOPED gate is recorded for the branch tip's tree (a batch's one gate run in its integration
# worktree records it), land runs gate.sh itself, in the branch's worktree, lock held.
gate_verdict() {
  node "$SELF_DIR/gate-scope.mjs" landing-check --rev "$BRANCH" --root "$ROOT" 2>/dev/null || echo missing
}
full_gate_before_land() {
  local wt log rc
  [[ -f "$SELF_DIR/gate-scope.mjs" ]] || return 0
  if [[ $(gate_verdict | tail -1) != missing ]]; then return 0; fi
  wt=$(worktree_path)
  if [[ -z $wt ]]; then
    echo "$BRANCH has no worktree to run the full gate in, and no passing full-gate record (lock kept, $MAIN untouched) — recreate the worktree or run scripts/sprint/gate.sh on the branch, then re-run land" >&2
    exit 7
  fi
  log="$LOCK_DIR/land-gate.log"
  echo "land: no passing full-gate record for $BRANCH — running scripts/sprint/gate.sh in $wt ($MAIN untouched, lock held)"
  set +e
  (cd "$wt" && bash scripts/sprint/gate.sh) 2>&1 | tee "$log"
  rc=${PIPESTATUS[0]}
  set -e
  if [[ $rc -ne 0 ]]; then
    echo "the full gate FAILED — $BRANCH was not landed (lock kept, $MAIN untouched)." >&2
    node "$SELF_DIR/gate-scope.mjs" implicate --base "$MAIN" --branch "$BRANCH" --output "$log" --root "$ROOT" >&2 || true
    echo "fix it on the branch (hand the output above to the sprint's run as its resume), then re-run: merge-sprint.sh land $BRANCH$FINISH_ARGS" >&2
    echo "— or release the lock: merge-sprint.sh abort $BRANCH (a land-W-* batch: then assemble-train.sh --cleanup $BRANCH --force and re-assemble without the implicated sprint(s))" >&2
    exit 7
  fi
  # gate.sh records its own pass; this covers a copy that predates the record hook. A clean
  # worktree's tree IS the branch tip's, so the record is truthful — a dirty one is not recorded.
  if [[ -z $(git -C "$wt" status --porcelain) ]]; then
    node "$SELF_DIR/gate-scope.mjs" mark --kind full --root "$wt" >/dev/null 2>&1 || true
  fi
  if [[ $(gate_verdict | tail -1) == missing ]]; then
    echo "the gate passed in $wt, but $BRANCH's committed tree is not the tree it ran on (uncommitted or gate-modified files there?) — commit or discard them, then re-run land (lock kept, $MAIN untouched)" >&2
    exit 7
  fi
}

sprint_title() { # $1 = sprint id, $2 = absolute sprint file path
  local t
  t=$(sed -n "s/^# $1: //p" "$2" | head -1)
  echo "${t:-$1}"
}

# Replace the sprint file's `_(stamped at land)_` marker with the sprint's
# deliverable commits (the `S-NNN:` commits between the merge's two parents) and
# the merge SHA — mechanical facts, zero LLM cost, and the file stays
# self-contained. Never fatal: the merge has happened.
stamp_commits() { # $1 = sprint id, $2 = absolute done-file path
  local s=$1 file=$2 merge commits
  merge=$(git -C "$ROOT" rev-parse HEAD)
  commits=$(git -C "$ROOT" log --reverse --format='- %h %s' "$merge^1..$merge^2" --grep="^$s:" 2>/dev/null || true)
  [[ -n $commits ]] || commits="- (no commits matched \`$s:\` — see \`git log $merge^1..$merge^2\`)"
  STAMP=$(printf '%s\n- merge: %s' "$commits" "$merge")
  export STAMP
  if grep -q '^_(stamped at land)_$' "$file"; then
    perl -pi -e 's/^_\(stamped at land\)_$/$ENV{STAMP}/' "$file"
  elif grep -q '^### Commits' "$file"; then
    perl -pi -e 's/^### Commits$/### Commits\n\n$ENV{STAMP}/' "$file"
  else
    echo "WARNING: $s has no \`### Commits\` section (pre-1.10.0 file) — commits not stamped; see \`git log $merge^1..$merge^2\`" >&2
  fi
}

# An audited override (--allow-incomplete / --allow-outside-claims) is recorded in the
# file itself, under Deviations.
note_incomplete() { note_deviation "$1" "landed incomplete — $ALLOW_INCOMPLETE"; }
note_deviation() { # $1 = absolute done-file path, $2 = note text
  local file=$1
  NOTE="- $(date +%F) $2"
  export NOTE
  if grep -q '^### Deviations from brief' "$file"; then
    # drop a `— none` directly under the heading, then insert the note after the heading
    perl -0pi -e 's/(### Deviations from brief\n)(\n*)(— none\n)?/$1\n$ENV{NOTE}\n\n/' "$file"
  else
    printf '\n### Deviations from brief\n\n%s\n' "$NOTE" >>"$file"
  fi
}

case "$CMD" in
prepare)
  WT=$(worktree_path)
  [[ -n $WT ]] || { echo "no worktree found for branch $BRANCH" >&2; exit 1; }

  # Acquire, or continue if we already hold it for this branch (re-run after conflict fix).
  if ! "$SELF_DIR/lock.sh" continue "$LABEL" 2>/dev/null; then
    "$SELF_DIR/lock.sh" acquire "$LABEL" --wait "$WAIT" >/dev/null
  fi

  stamp_roster land

  [[ $(git -C "$ROOT" branch --show-current) == "$MAIN" ]] ||
    { echo "primary checkout is not on $MAIN — stop and ask the user (lock kept)" >&2; exit 1; }
  [[ -z $(git -C "$ROOT" status --porcelain --untracked-files=no) ]] ||
    { echo "primary checkout has tracked changes — stop and ask the user (lock kept)" >&2; exit 1; }
  if [[ $NO_PUSH -eq 0 ]]; then
    git -C "$ROOT" pull --ff-only origin "$MAIN"
  fi

  if [[ -f "$WT/.git" && -e "$GIT_COMMON/worktrees" ]] && git -C "$WT" rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1; then
    echo "a merge is already in progress in $WT — resolve it, commit, then re-run prepare" >&2
    exit 1
  fi

  OLD_HEAD=$(git -C "$WT" rev-parse HEAD)
  if ! git -C "$WT" merge "$MAIN" -m "merge $MAIN into $BRANCH pre-land" >/dev/null 2>&1; then
    # A merge can fail WITHOUT starting one (dirty worktree, lock, fs error).
    # Then there is no MERGE_HEAD and no conflicts — falling through to the
    # conflict path would end in a bogus `git commit --no-edit` and a cryptic
    # set -e abort with the lock still held. Surface the real cause instead.
    if ! git -C "$WT" rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1; then
      echo "git merge failed without starting a merge in $WT (lock kept) — status:" >&2
      git -C "$WT" status --short >&2
      exit 1
    fi

    # Auto-resolve generated docs by taking main's side (their regen happens on main now);
    # anything else is a real conflict for the agent.
    conflicted=()
    while IFS= read -r f; do conflicted+=("$f"); done < <(git -C "$WT" diff --name-only --diff-filter=U)
    remaining=()
    for f in ${conflicted[@]+"${conflicted[@]}"}; do
      if printf '%s\n' "${GENERATED[@]}" | grep -qx "$f"; then
        git -C "$WT" checkout --theirs -- "$f" && git -C "$WT" add -- "$f"
      else
        remaining+=("$f")
      fi
    done
    if [[ ${#remaining[@]} -gt 0 ]]; then
      echo "real merge conflicts in $WT (lock kept — resolve, commit, re-run prepare):" >&2
      printf '  %s\n' "${remaining[@]}" >&2
      exit 1
    fi
    git -C "$WT" commit --no-verify -q --no-edit
  fi

  if [[ $(git -C "$WT" rev-parse HEAD) == "$OLD_HEAD" ]]; then
    echo "branch already contains $MAIN — proceed to: merge-sprint.sh land $BRANCH"
    exit 0
  fi
  echo "merged $MAIN into $BRANCH — re-run the commit gate in the worktree, then: merge-sprint.sh land $BRANCH (with a scoped gate configured, land runs the full gate itself when it has no record for this tree)"
  exit 3
  ;;

land)
  "$SELF_DIR/lock.sh" continue "$LABEL" || { echo "run prepare first (it takes the lock)" >&2; exit 75; }
  require_roster
  # A land that died after it began changing main (or paused at exit 4) must not be re-run over
  # its own half-done work: the merge is in, the files may be moved. The pre-land SHA it recorded
  # says whether main is still where land found it (exit 5/6/7 leave it so, and re-run freely).
  if [[ -f "$LOCK_DIR/preland-sha" ]]; then
    PRELAND=$(cat "$LOCK_DIR/preland-sha")
    if [[ $(git -C "$ROOT" rev-parse HEAD) != "$PRELAND" || -n $(git -C "$ROOT" status --porcelain --untracked-files=no) ]]; then
      echo "an earlier land of $BRANCH already changed $MAIN (it was at $PRELAND) and has not finished (lock kept):" >&2
      echo "  reached its pause (exit 4)?  author the docs, then: merge-sprint.sh finish $BRANCH$FINISH_ARGS" >&2
      echo "  died half-way?               merge-sprint.sh abort $BRANCH   # rolls $MAIN back to $PRELAND and releases the lock; then prepare and land again" >&2
      exit 1
    fi
  fi
  stamp_roster land
  git -C "$ROOT" merge-base --is-ancestor "$MAIN" "$BRANCH" ||
    { echo "$BRANCH does not contain $MAIN — run prepare first" >&2; exit 1; }

  # Written to a temp name and renamed: a land killed mid-write must not leave an empty
  # preland-sha (abort would reset to "") or a truncated snapshot (finish would commit strays).
  git -C "$ROOT" rev-parse HEAD >"$LOCK_DIR/preland-sha.tmp"
  mv "$LOCK_DIR/preland-sha.tmp" "$LOCK_DIR/preland-sha"
  # What was already untracked before land: `finish` commits only files created AFTER this
  # (the land pause's new ADR or doc), never pre-existing strays.
  git -C "$ROOT" ls-files --others --exclude-standard >"$LOCK_DIR/preland-untracked.tmp"
  mv "$LOCK_DIR/preland-untracked.tmp" "$LOCK_DIR/preland-untracked"

  shopt -s nullglob
  # Resolve every roster member's in-progress file before mutating anything.
  BASENAMES=() TITLES=()
  for s in "${SPRINTS[@]}"; do
    files=("$ROOT/docs/sprints/in-progress/$s-"*.md)
    [[ ${#files[@]} -eq 1 ]] || { echo "expected exactly one in-progress file for $s on main, found ${#files[@]}" >&2; exit 1; }
    BASENAMES+=("$(basename "${files[0]}")")
    TITLES+=("$(sprint_title "$s" "${files[0]}")")
  done

  # Completion-log lint — the branch's copy of each sprint file is the record
  # (the executor / solo close writes it there). Runs BEFORE any mutation so a
  # failure leaves main untouched and needs no rollback; `prepare` still holds.
  INCOMPLETE=()
  for ((i = 0; i < ${#SPRINTS[@]}; i++)); do
    s=${SPRINTS[i]}
    CHECK_COPY="$LOCK_DIR/close-check-$s.md"
    if ! git -C "$ROOT" show "$BRANCH:docs/sprints/in-progress/${BASENAMES[i]}" >"$CHECK_COPY" 2>/dev/null; then
      echo "$s: docs/sprints/in-progress/${BASENAMES[i]} is not on branch $BRANCH — merge $MAIN into the branch (re-run prepare)" >&2
      exit 1
    fi
    if ! node "$SELF_DIR/close-check.mjs" "$CHECK_COPY"; then
      INCOMPLETE+=("$s")
    fi
  done
  if [[ ${#INCOMPLETE[@]} -gt 0 ]]; then
    if [[ -z $ALLOW_INCOMPLETE ]]; then
      echo "completion log incomplete for: ${INCOMPLETE[*]} (lock kept, $MAIN untouched)." >&2
      echo "fix the record on the branch (fill docs/sprints/in-progress/<file> per SPRINT_TEMPLATE ## Completion Log," >&2
      echo "commit \`S-NNN: completion log\`), then re-run: merge-sprint.sh land $BRANCH$FINISH_ARGS" >&2
      echo "— or land anyway with: --allow-incomplete \"<reason>\" (the reason is written into the file's Deviations)" >&2
      exit 5
    fi
    echo "WARNING: landing with an incomplete completion log for ${INCOMPLETE[*]} — reason recorded in each file: $ALLOW_INCOMPLETE" >&2
  fi

  # Claims check — still before any mutation. `touches:` is advisory while a sprint runs
  # (a hook gives early feedback, a shell redirect can dodge it); here it binds: what the
  # branch actually changed is held against what its roster claimed. Excluded: the
  # roster's own sprint files and evidence directories, docs/sprints/VERIFY.md, and the generated docs.
  OUTSIDE_NOTE=""
  CHANGED=$(git -C "$ROOT" diff --name-only "$MAIN" "$BRANCH")
  for ((i = 0; i < ${#SPRINTS[@]}; i++)); do
    CHANGED=$(printf '%s\n' "$CHANGED" | grep -vxF "docs/sprints/in-progress/${BASENAMES[i]}" | grep -v "^docs/sprints/evidence/${SPRINTS[i]}/" || true)
  done
  for g in "${GENERATED[@]}"; do CHANGED=$(printf '%s\n' "$CHANGED" | grep -vxF "$g" || true); done
  CHANGED=$(printf '%s\n' "$CHANGED" | grep -vE '^docs/sprints/done/[0-9]+-[0-9]+/LEDGER\.md$' || true)
  CHANGED=$(printf '%s\n' "$CHANGED" | grep -vxF 'docs/sprints/VERIFY.md' || true) # the run-and-check recipe: any sprint may correct it
  if [[ -n $CHANGED ]]; then
    set +e
    OUTSIDE=$(printf '%s\n' "$CHANGED" | node "$SELF_DIR/claims.mjs" covers --sprints "$CSV" 2>&1)
    covers_rc=$?
    set -e
    case $covers_rc in
    0) ;;
    2)
      if [[ -z $ALLOW_OUTSIDE ]]; then
        echo "$BRANCH changed paths outside the claims of $CSV (lock kept, $MAIN untouched):" >&2
        printf '%s\n' "$OUTSIDE" | sed 's/^/  /' >&2
        echo "these files were never checked against other in-flight sprints. Either:" >&2
        echo "  merge-sprint.sh abort $BRANCH   # releases the lock" >&2
        echo "  node scripts/sprint/claims.mjs add <S-NNN> <path…> --no-push   # exit 2 = another sprint holds it: a real conflict" >&2
        echo "  merge-sprint.sh prepare $BRANCH && merge-sprint.sh land $BRANCH$FINISH_ARGS" >&2
        echo "— or land anyway with: --allow-outside-claims \"<reason>\" (written into each file's Deviations)" >&2
        exit 6
      fi
      echo "WARNING: landing paths outside the roster's claims — reason recorded in each file: $ALLOW_OUTSIDE" >&2
      printf '%s\n' "$OUTSIDE" | sed 's/^/  /' >&2
      OUTSIDE_NOTE="landed outside claims — $ALLOW_OUTSIDE: $(printf '%s' "$OUTSIDE" | tr '\n' ' ')"
      ;;
    3) echo "WARNING: claims not checked — $OUTSIDE" >&2 ;;
    4)
      # A malformed claim (e.g. a touches: entry that kept its quotes) covers nothing, so
      # every claims check before this one passed vacuously — never land over it.
      echo "$OUTSIDE (lock kept, $MAIN untouched)." >&2
      echo "fix the touches: entries in the roster's sprint files (main and branch copies), then re-run: merge-sprint.sh land $BRANCH$FINISH_ARGS" >&2
      exit 6
      ;;
    *) echo "WARNING: claims check could not run (exit $covers_rc) — landing unverified: $OUTSIDE" >&2 ;;
    esac
  fi
  # Changes to the gate itself are a decision for the user, never a detail of a sprint.
  SENSITIVE=$( {
    git -C "$ROOT" diff --name-only "$MAIN" "$BRANCH" | grep -E '^(scripts/sprint/(gate|pre-push-gate)\.sh|\.github/workflows/.*)$' || true
    git -C "$ROOT" diff --name-only --diff-filter=D "$MAIN" "$BRANCH" | grep -E '(^|/)(tests?|__tests__|spec)/|[._](test|spec)\.[A-Za-z]+$' || true
  } | sort -u)
  if [[ -n $SENSITIVE ]]; then
    echo "GATE-SENSITIVE: $BRANCH changes the commit gate, CI config, or deletes tests — confirm with the user (DECISION_POLICY: reserved):" >&2
    printf '%s\n' "$SENSITIVE" | sed 's/^/  /' >&2
  fi

  full_gate_before_land

  if [[ ${#SPRINTS[@]} -eq 1 ]]; then
    git -C "$ROOT" merge --no-ff "$BRANCH" -m "sprint: merge ${SPRINTS[0]} — ${TITLES[0]}"
  else
    git -C "$ROOT" merge --no-ff "$BRANCH" -m "sprint: merge $CSV"
  fi

  for ((i = 0; i < ${#SPRINTS[@]}; i++)); do
    s=${SPRINTS[i]} # rebind per member — the lint loop above leaves $s on the LAST id
    BASENAME=${BASENAMES[i]}
    HOME_DIR=$(node "$SELF_DIR/paths.mjs" done-home "$s")
    mkdir -p "$ROOT/$HOME_DIR"
    git -C "$ROOT" mv "docs/sprints/in-progress/$BASENAME" "$HOME_DIR/$BASENAME"
    DONE_FILE="$ROOT/$HOME_DIR/$BASENAME"
    node "$SELF_DIR/frontmatter.mjs" set "$DONE_FILE" status done
    node "$SELF_DIR/frontmatter.mjs" set "$DONE_FILE" end_date "$(date +%F)"
    stamp_commits "$s" "$DONE_FILE"
    if [[ -n $ALLOW_INCOMPLETE ]] && printf '%s\n' ${INCOMPLETE[@]+"${INCOMPLETE[@]}"} | grep -qx "$s"; then
      note_incomplete "$DONE_FILE"
    fi
    if [[ -n $OUTSIDE_NOTE ]]; then note_deviation "$DONE_FILE" "$OUTSIDE_NOTE"; fi
  done

  node "$SELF_DIR/regen.mjs" >/dev/null
  # A sprint that opens a new hundred brings a new LEDGER.md — stage it with the move.
  git -C "$ROOT" add -- 'docs/sprints/done/*/LEDGER.md'

  echo "landed $CSV onto main (uncommitted lifecycle changes staged)."
  echo "NOW author the semantic docs in the PRIMARY checkout ($ROOT):"
  echo "  - docs/DOC_HEALTH.md: Last Verified / By Sprint rows + History entry"
  echo "  - docs/sprints/INDEX.md: the ONE '_Last updated_' header line — overwrite it, never stack it (Done rows are generated from each file's summary:)"
  echo "  - docs/sprints/ROADMAP.md: narrative (Status / In progress / unblocked notes)"
  echo "  (waves/trains: apply any pre-drafted .claude/sprint-orchestration/W-*/S-NNN-docs-draft.md — the lock is held; keep this pause short)"
  echo "finish commits EVERY tracked edit in the primary checkout (README.md, AGENTS.md, … — prepare found it clean"
  echo "and the lock has been held since) plus files created during this pause, attributed to $CSV, and lists them."
  echo "then run: merge-sprint.sh finish $BRANCH$FINISH_ARGS"
  exit 4
  ;;

finish)
  require_roster
  if ! HELD=$("$SELF_DIR/lock.sh" continue "$LABEL" 2>&1); then
    # A finish that died after releasing the lock has nothing left to do; say so rather than
    # asking whether land ran.
    case $(git -C "$ROOT" log -1 --format=%s) in
    "sprint: complete $CSV" | "sprint: complete $CSV — "*)
      echo "$CSV is already completed ($(git -C "$ROOT" log -1 --format=%h) is its completion commit; the lock is released) — nothing to do"
      exit 0 ;;
    esac
    echo "$HELD" >&2
    echo "lock not held for $LABEL — was land run?" >&2
    exit 75
  fi

  shopt -s nullglob
  # land put each file at its permanent home, done/<bucket>/ (scripts/sprint/paths.mjs).
  REL_FILES=() TITLES=()
  for s in "${SPRINTS[@]}"; do
    HOME_DIR=$(node "$SELF_DIR/paths.mjs" done-home "$s")
    files=("$ROOT/$HOME_DIR/$s-"*.md)
    [[ ${#files[@]} -eq 1 ]] || { echo "expected exactly one file for $s in $HOME_DIR/, found ${#files[@]}" >&2; exit 1; }
    grep -q '^status: done' "${files[0]}" || { echo "${files[0]} is not status: done" >&2; exit 1; }
    REL_FILES+=("${files[0]#"$ROOT"/}")
    TITLES+=("$(sprint_title "$s" "${files[0]}")")
    grep -q '^## Completion Log' "${files[0]}" ||
      echo "WARNING: ${files[0]#"$ROOT"/} has no ## Completion Log — the sprint leaves no durable record" >&2
    # The Done ledger row is the file's `summary:` — land lints it; say so if it is still empty.
    grep -Eq '^summary: *("|[^n ])' "${files[0]}" ||
      echo "WARNING: ${files[0]#"$ROOT"/} has no summary: — its Done-ledger row reads \"—\"; write one sentence there and re-run regen" >&2
  done

  # Phase timings: the one tracked write, here on main under the lock — stamps live outside git.
  for ((i = 0; i < ${#REL_FILES[@]}; i++)); do
    [[ -f "$SELF_DIR/timings.mjs" ]] || break
    node "$SELF_DIR/timings.mjs" fold "${SPRINTS[i]}" --file "$ROOT/${REL_FILES[i]}" || true
  done

  # A summary: written during the pause must reach the ledger before the commit.
  node "$SELF_DIR/regen.mjs" >/dev/null ||
    echo "WARNING: regen failed — the generated INDEX/ROADMAP blocks and LEDGER.md may be stale; run scripts/sprint/regen.mjs" >&2
  git -C "$ROOT" add -- 'docs/sprints/done/*/LEDGER.md' 2>/dev/null || true

  # Stage every dirty tracked file in the primary checkout, not a fixed list and not just
  # docs/ — the land pause routinely edits README.md, AGENTS.md, TODOS.md or an ADR, and a
  # stranded leftover dirty-stops the NEXT sprint's prepare, where it masquerades as a
  # foreign session's mess. Safe to take whole: prepare refused a checkout with tracked
  # changes, and this land has held the lock ever since, so every tracked edit is its own.
  git -C "$ROOT" add -u
  # Files CREATED during the pause (a new ADR, a new doc) — the untracked set minus what was
  # already untracked when land started. Without land's snapshot, only name them.
  NEW_UNTRACKED=$(git -C "$ROOT" ls-files --others --exclude-standard | LC_ALL=C sort)
  if [[ -f "$LOCK_DIR/preland-untracked" ]]; then
    NEW_UNTRACKED=$(LC_ALL=C comm -13 <(LC_ALL=C sort "$LOCK_DIR/preland-untracked") <(printf '%s\n' "$NEW_UNTRACKED") | grep -v '^$' || true)
    while IFS= read -r f; do
      [[ -n $f ]] && git -C "$ROOT" add -- "$f"
    done <<<"$NEW_UNTRACKED"
  elif [[ -n $NEW_UNTRACKED ]]; then
    echo "WARNING: no land snapshot of untracked files — NOT committing these; add any the land pause created yourself:" >&2
    printf '%s\n' "$NEW_UNTRACKED" | sed 's/^/  /' >&2
  fi
  # Everything staged beyond the lifecycle ledger is named in the commit, so the landing
  # sprint visibly owns it (and the orchestrator sees what it is committing).
  EXTRA=$(git -C "$ROOT" diff --cached --name-only | grep -vE '^docs/sprints/|^docs/DOC_HEALTH\.md$' || true)
  BODY=()
  if [[ -n $EXTRA ]]; then
    echo "committing land-pause edits with $CSV:"
    printf '%s\n' "$EXTRA" | sed 's/^/  /'
    BODY=(-m "Edited at the land pause and committed with this completion:
$(printf '%s\n' "$EXTRA" | sed 's/^/- /')")
  fi
  if git -C "$ROOT" diff --cached --name-only | grep -q ' 2\.'; then
    echo 'staged a " 2." sync-duplicate file — unstage it before re-running finish' >&2
    exit 1
  fi
  # No [skip ci] here: this commit is the HEAD of a push whose range contains the
  # land merge (real code); GitHub checks the push HEAD, so a marker here would
  # skip CI for landed code.
  if [[ ${#SPRINTS[@]} -eq 1 ]]; then COMPLETE_MSG="sprint: complete ${SPRINTS[0]} — ${TITLES[0]}"; else COMPLETE_MSG="sprint: complete $CSV"; fi
  if git -C "$ROOT" diff --cached --quiet && [[ $(git -C "$ROOT" log -1 --format=%s) == "$COMPLETE_MSG" ]]; then
    # A previous finish died after its commit and before releasing the lock: the work is done,
    # and a second commit would fail on "nothing to commit" and leave the lock held for good.
    echo "the completion commit for $CSV already exists (an earlier finish died before releasing the lock) — releasing it"
  else
    git -C "$ROOT" commit --no-verify -q -m "$COMPLETE_MSG" ${BODY[@]+"${BODY[@]}"}
  fi

  # grep without -q: -q exits on first match and SIGPIPEs git-show, which trips pipefail
  # into a false FATAL. REL_FILES entries (not hardcoded paths) so bucket homes resolve.
  for rel in "${REL_FILES[@]}"; do
    git -C "$ROOT" show "HEAD:$rel" | grep '^status: done' >/dev/null ||
      { echo "FATAL: committed sprint file $rel is not status: done — inspect HEAD" >&2; exit 1; }
  done

  # Name any tracked leftovers NOW, while the cause is obvious — otherwise
  # they resurface as the next prepare's "primary checkout has tracked
  # changes" refusal, misdiagnosed as a concurrent session's mess.
  LEFTOVER=$(git -C "$ROOT" status --porcelain --untracked-files=no)
  if [[ -n $LEFTOVER ]]; then
    echo "WARNING: uncommitted doc-sync leftovers remain after the completion commit:" >&2
    echo "$LEFTOVER" >&2
    echo "these will dirty-stop the NEXT sprint's prepare — commit or restore them before then." >&2
  fi

  rm -f "$LOCK_DIR/preland-sha" "$LOCK_DIR/preland-untracked"
  "$SELF_DIR/lock.sh" release-label "$LABEL"
  echo "completed $CSV — $MAIN at $(git -C "$ROOT" rev-parse HEAD)"

  # finish never pushes (--no-push is a no-op): local main is shared by every
  # session in this checkout, so pushing it here could carry another session's
  # held completions past their deploy gate. push-main.sh --expect is the one
  # code-bearing pusher — it refuses a range with foreign non-doc groups.
  echo "push deferred — finish never pushes; this push deploys via any connected platform. After the deploy gate (confirm with the user): scripts/sprint/push-main.sh --expect $CSV, then run the verify-ci command it prints (PROTOCOL Phase 3 Step 6). Waves/trains: settle at the next checkpoint per the push policy."
  echo "cleanup: ExitWorktree {action: \"keep\"} · git worktree remove .claude/worktrees/$BRANCH · git branch -d $BRANCH"
  ;;

abort)
  "$SELF_DIR/lock.sh" continue "$LABEL" || { echo "lock not held for $LABEL — nothing to abort" >&2; exit 1; }
  if git -C "$ROOT" rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1; then
    git -C "$ROOT" merge --abort
  fi
  if [[ -s "$LOCK_DIR/preland-sha" ]]; then
    git -C "$ROOT" reset --hard -q "$(cat "$LOCK_DIR/preland-sha")"
    echo "main rolled back to pre-land SHA"
  else
    git -C "$ROOT" reset --hard -q HEAD
  fi
  "$SELF_DIR/lock.sh" release-label "$LABEL"
  echo "aborted; if the worktree has an unfinished pre-land merge: git -C <worktree> merge --abort"
  ;;

*)
  echo "usage: merge-sprint.sh prepare|land|finish|abort <branch>" >&2
  exit 1
  ;;
esac
