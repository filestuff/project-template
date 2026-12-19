#!/usr/bin/env bash
# scripts/sprint/wave.mjs — the wave driver. Runs a whole wave over a fixture repo (a full-tier
# install, a bare origin, three small backlog sprints) through every subcommand:
#   open (proposal, dry-run, reserve + ledger + planning worktree, re-run), start (planning guard,
#   dry-run, a failing step and its resume, re-run), record (ready / parked / wrapped result),
#   relaunch, status, land (a red gate and its resume, the pause, re-run at the pause), land --finish
#   (pre-existing stop, then the finish and clean-up), close (refusal while unfinished, then the close),
#   plus a train `open`, a skip-everything wave (plan-route.mjs stub) and a non-sprint-flow result.
# Each --dry-run is checked to change nothing: HEAD, worktrees, branches and the ledger directory.
set -euo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY
REPO_DIR=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)
export GATE_FAIL_FILE="$TMP/gate-fails"
RC=0
OUT="$TMP/out"
PASS=0

die() { echo "FAIL: $1" >&2; echo "--- last output (rc=$RC):" >&2; tail -40 "$OUT" >&2; exit 1; }
ok() { PASS=$((PASS + 1)); }
plain() {
  RC=0
  "$@" >"$OUT" 2>&1 || RC=$?
  if [[ -n ${SHOW:-} ]]; then echo "\$ $* (exit $RC)"; cat "$OUT"; fi
}
expect_rc() { [[ $RC -eq $1 ]] || die "$2: expected exit $1, got $RC"; ok; }
has() { grep -qE -- "$1" "$OUT" || die "$2: output lacks /$1/"; ok; }
hasnt() { ! grep -qE -- "$1" "$OUT" || die "$2: output unexpectedly has /$1/"; ok; }
short() { [[ $(wc -l <"$OUT") -le 30 ]] || die "$1: output is $(wc -l <"$OUT") lines (limit 30)"; ok; }
eq() { [[ $1 == "$2" ]] || die "$3: got '$1', wanted '$2'"; ok; }

sprint_file() { # sprint_file <repo> <dir> <id> <kebab> — a complete record with a pending Review line
  local r=$1 dir=$2 id=$3 kebab=$4
  cat >"$r/docs/sprints/$dir/$id-$kebab.md" <<EOS
---
sprint: $id
status: $dir
goal: Build the $kebab thing
short: $kebab
depends_on: []
blocks: []
tags: []
story_points: 2
plan_date: 2026-09-01
start_date: null
end_date: null
summary: "Shipped $kebab (TODOS #7)."
touches:
  - src/$kebab.txt
---

# $id: $kebab

## Open Questions

- [ ] a question?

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

— pending: independent review before land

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

build_base() { # build_base <dest>: S-001..S-003 in backlog, a bare origin in step
  local d=$1 r="$1/repo"
  mkdir -p "$r/scripts/sprint" "$r/docs/sprints/"{backlog,in-progress,done,rejected}
  cp -R "$REPO_DIR"/lite/scripts/sprint/. "$r/scripts/sprint/"
  cp -R "$REPO_DIR"/full-overlay/scripts/sprint/. "$r/scripts/sprint/"
  cat >"$r/scripts/sprint/gate.sh" <<'EOS'
#!/usr/bin/env bash
# the fixture's gate: red while $GATE_FAIL_FILE exists; a green run leaves the record gate.sh would
if [ -f "${GATE_FAIL_FILE:-/nonexistent}" ]; then echo "gate: FAIL — src/alpha.txt is broken"; exit 1; fi
echo "gate: all checks passed"
node "$(dirname "${BASH_SOURCE[0]}")/gate-scope.mjs" record --kind full --rc 0 --seconds 0 >/dev/null 2>&1 || true
EOS
  cp "$REPO_DIR/full-overlay/docs/sprints/INDEX.md" "$REPO_DIR/full-overlay/docs/sprints/ROADMAP.md" "$r/docs/sprints/"
  cp "$REPO_DIR/lite/docs/DOC_HEALTH.md" "$r/docs/"
  chmod +x "$r"/scripts/sprint/*.sh
  touch "$r"/docs/sprints/{backlog,in-progress,done,rejected}/.gitkeep
  sprint_file "$r" backlog S-001 alpha
  sprint_file "$r" backlog S-002 beta
  sprint_file "$r" backlog S-003 gamma
  (
    cd "$r"
    git init -q -b main --template=
    git config user.email t@t && git config user.name t && git config commit.gpgsign false
    printf '.claude/\n' >.gitignore
    git add -A && git commit -qm "init ledger"
    git clone -q --bare --template= "$r" "$d/origin.git"
    git remote add origin "$d/origin.git"
    git fetch -q origin
    git branch -q --set-upstream-to=origin/main main
  )
}

CASEN=0
new_case() { # new_case — a private copy of the base fixture; sets R and cd's into it
  CASEN=$((CASEN + 1))
  local c="$TMP/case$CASEN"
  rm -rf "$c" && cp -R "$TMP/base" "$c"
  R="$c/repo"
  git -C "$R" remote set-url origin "$c/origin.git"
  cd "$R"
}
W="node scripts/sprint/wave.mjs"
wave_id() { grep -oE 'W-[0-9]{8}-[0-9a-f]{4}' "$OUT" | head -1; }
state() { echo "$(git rev-parse HEAD) $(git worktree list | wc -l) $(git branch | wc -l) $(ls .claude/sprint-orchestration 2>/dev/null | tr '\n' ' ')"; }
commit_in() { # commit_in <worktree> <id> <kebab> — one deliverable commit that stays inside the sprint's claims
  mkdir -p "$1/src"
  echo "work $3" >"$1/src/$3.txt"
  git -C "$1" add -A && git -C "$1" commit -qm "$2: build $3"
}
result_json() { # result_json <id> <status> <tier> [pre] — a sprint-flow return
  local file=$TMP/result-$1.json
  node -e '
    const [id, status, tier, pre] = process.argv.slice(1);
    const record = [
      "- Important (correctness) src/x.txt:1 — a thing [method: read] — fixed abc123",
      "- Critical (correctness) src/x.txt:2 — another — refuted on verification: not real",
    ];
    if (pre) record.push("- Minor (correctness) src/old.txt:9 — old code — pre-existing: not in this diff, offer to docs/TODOS.md");
    record.push("- Reviewed by: correctness — opus (claude via host)");
    const j = {
      sprint: id, status, tier, tier_assigned: "standard",
      outcome: `assigned=standard final=${tier} runs=1 escalations=0 arbiter=1 fix_rounds=1 findings=1/2`,
      commits: [`abc1234 ${id}: build`], gate: "gate: all checks passed", close_check: "SUMMARY ok", doc_sync: null, concerns: "",
      review: {
        lenses: [], rounds: 1,
        counts: { raised: 2, confirmed: 1, fixed: 1, refuted: 1, overturned: 0, noted: 0, open: 0, ...(pre ? { pre_existing: 1 } : {}) },
        verified: { ran: 1, read: 1 },
        findings: [
          { id: "F1", severity: "Important", lens: "correctness", location: "src/x.txt:1", description: "a thing", disposition: "fixed", detail: "abc123" },
          { id: "F2", severity: "Critical", lens: "correctness", location: "src/x.txt:2", description: "another", disposition: "refuted", detail: "" },
        ],
      },
      review_record: record, decisions: [], escalations: [], decider: [],
    };
    if (status === "PARKED") j.question = { question: "Use the old schema or migrate it?", context: "src/x.txt:1 — tried both", options: ["keep the old schema", "migrate"], default: "keep", from: "arbiter", class: "reserved", kind: "reserved", reason: "reserved decision — the user’s in every mode" };
    require("fs").writeFileSync(process.argv[5], JSON.stringify(j));' "$1" "$2" "$3" "${4:-}" "$file"
  echo "$file"
}

echo "building the fixture…"
mkdir -p "$TMP/base"
build_base "$TMP/base"

# ======================================================================= case 1: the whole wave
new_case
SPRINT_COUNT=3

# -- open, no members: the proposal, read-only, stops for the user's answers ----------------------
before=$(state)
plain $W open
expect_rc 3 "open (proposal)"; has 'wave 1: 3 startable' "proposal"; has 'S-001  2pt  low/standard' "proposal row"; has 'open-Q 1' "open question count"
has 'confirm the roster with the user' "proposal stops"; has 'open S-001 S-002 S-003 --autonomy gated --push ask' "proposal names the command"; short "proposal"
eq "$(state)" "$before" "proposal changes nothing"

# -- open with members but without the user's answers is a usage error ---------------------------
plain $W open S-001 S-002
expect_rc 2 "open without --autonomy/--push"; has 'both are the user' "usage text"

# -- open --dry-run changes nothing ---------------------------------------------------------------
plain $W open S-001 S-002 S-003 --autonomy gated --push ask --dry-run
expect_rc 0 "open --dry-run"; has 'dry-run' "dry-run banner"; has 'reserve-wave.sh' "dry-run lists reserve"
eq "$(state)" "$before" "open --dry-run changes nothing"

# -- open: reserve, ledger, plan routes, planning worktree ----------------------------------------
PRE=$(git rev-parse main)
plain $W open S-001 S-002 S-003 --autonomy gated --push ask
expect_rc 3 "open"; WAVE=$(wave_id); [[ -n $WAVE ]] || die "no wave id printed"
has "pre_wave_sha: $PRE" "pre_wave_sha is main's tip before the reservation"
has 'S-001 .*route: plan' "every member plans without plan-route.mjs"; has 'plan-route.mjs not shipped' "says why"
has "planning worktree: .claude/worktrees/wave-$WAVE-plan" "planning worktree named"; has 'Step 2 is the orchestrator' "stops before Step 2"
has "start --wave $WAVE" "names the next command"; short "open"
L=".claude/sprint-orchestration/$WAVE"
[[ -f $L/wave-plan.md && -f $L/wave-progress.md ]] || die "ledger files missing"; ok
grep -q "^autonomy: gated" $L/wave-plan.md && grep -q "^push_policy: ask" $L/wave-plan.md || die "wave-plan.md lacks the answers"; ok
grep -q "pre_wave_sha: $PRE" $L/wave-plan.md || die "wave-plan.md lacks pre_wave_sha"; ok
[[ $(grep -c '^S-00' $L/wave-progress.md) -eq 3 ]] || die "wave-progress.md lines"; ok
grep -q '^wave: '"$WAVE" docs/sprints/backlog/S-002-beta.md || die "frontmatter wave: not set"; ok
[[ -d .claude/worktrees/wave-$WAVE-plan ]] || die "planning worktree not created"; ok
eq "$(cat .claude/sprint-orchestration/.gitignore)" '*' "self-ignoring ledger root"
eq "$(git log --format=%s | grep -c 'reserve wave')" 1 "one reservation commit"
eq "$(git rev-parse main)" "$(git rev-parse origin/main)" "P1 pushed the reservation"

# -- re-running open after it finished reserves nothing new ---------------------------------------
before=$(state)
plain $W open S-001 S-002 S-003 --autonomy gated --push ask
expect_rc 3 "open re-run"; has "wave $WAVE" "same wave"; eq "$(state)" "$before" "open re-run changes nothing"
# -- ... and a half-done open (the reservation made, the ledger lost) is completed from state -----
rm -rf "$L" && git worktree remove --force ".claude/worktrees/wave-$WAVE-plan" && git branch -D "wave-$WAVE-plan" >/dev/null
plain $W open S-001 S-002 S-003 --autonomy gated --push ask
expect_rc 3 "open completes a partial run"; has "wave $WAVE" "same wave id"; eq "$(git log --format=%s | grep -c 'reserve wave')" 1 "still one reservation"
[[ -f $L/wave-progress.md && -d .claude/worktrees/wave-$WAVE-plan ]] || die "partial open not completed"; ok

# -- start refuses while the planning worktree exists ---------------------------------------------
plain $W status
expect_rc 0 "status"; has "next: Step 2 \(planning\) is in flight" "status says planning is in flight"; has 'reserved \(not started\)' "members reserved"; short "status"
plain $W start
expect_rc 3 "start during planning"; has 'planning worktree .* still exists' "start refuses"
git worktree remove --force ".claude/worktrees/wave-$WAVE-plan" && git branch -D "wave-$WAVE-plan" >/dev/null   # Step 2f

# -- start --dry-run changes nothing --------------------------------------------------------------
before=$(state)
plain $W start --dry-run
expect_rc 0 "start --dry-run"; has 'start S-001' "dry-run lists start"; has 'checkpoint P2 push' "dry-run lists P2"; eq "$(state)" "$before" "start --dry-run changes nothing"

# -- start fails at the first broken step, names it, prints the resume command, and resumes -------
mkdir -p .claude/worktrees/S-002-beta   # an unregistered directory where S-002's worktree belongs
plain $W start
expect_rc 1 "start with a broken step"; has 'FAILED step 6/13' "names the step"; has 'worktree S-002' "names S-002's worktree step"; has 'not a registered worktree' "the message is the step's own"
has "resume: node scripts/sprint/wave.mjs start --wave $WAVE" "prints the resume command"
[[ -f docs/sprints/in-progress/S-001-alpha.md && -f docs/sprints/in-progress/S-002-beta.md && -f docs/sprints/backlog/S-003-gamma.md ]] || die "state after the partial start"; ok
rmdir .claude/worktrees/S-002-beta
plain $W start --wave "$WAVE"
expect_rc 0 "start resumes"; has 'wave .* 3 started' "all three started"; has 'sprint-flow args' "args block"; has 'P2 push pushed' "P2"; short "start"
eq "$(git log --format=%s | grep -c 'sprint: start S-001')" 1 "S-001 was started once, not again on resume"
eq "$(git rev-parse main)" "$(git rev-parse origin/main)" "P2 pushed"
has '"waveId":"'"$WAVE"'"' "args carry the wave id"; has '"autonomy":"gated"' "args carry the autonomy answer"; has '"sprint":\{"id":"S-001","worktree":"[^"]*/.claude/worktrees/S-001-alpha","risk":"low","tier":"standard"\}' "args carry the sprint"
grep '^  {"waveId"' "$OUT" | while read -r line; do echo "$line" | node -e 'JSON.parse(require("fs").readFileSync(0,"utf8"))' || exit 1; done || die "an args line is not JSON"; ok
for k in alpha beta gamma; do ls -d .claude/worktrees/S-00?-$k >/dev/null || die "worktree $k"; done; ok
grep -q 'S-001 .*| started | worktree=.claude/worktrees/S-001-alpha | status=running' $L/wave-progress.md || die "wave-progress.md line: $(cat $L/wave-progress.md)"; ok
before=$(state)
plain $W start
expect_rc 0 "start re-run"; eq "$(state)" "$before" "start re-run changes nothing"

# -- the runs happen (here: deliverable commits), and their returns are recorded -----------------
commit_in .claude/worktrees/S-001-alpha S-001 alpha
commit_in .claude/worktrees/S-002-beta S-002 beta
commit_in .claude/worktrees/S-003-gamma S-003 gamma
R1=$(result_json S-001 READY_TO_LAND standard)
plain $W record "$R1" --dry-run
expect_rc 0 "record --dry-run"; [[ ! -f $L/S-001-review.md ]] || die "record --dry-run wrote a file"; ok
plain $W record "$R1"
expect_rc 0 "record READY_TO_LAND"; has 'S-001  status READY_TO_LAND  tier standard' "status + tier"; has 'findings confirmed/raised 1/2' "confirmed/raised"; has 'fix rounds 1' "fix rounds"
has 'proven by running 1, by reading 1' "verified counts"; has 'next: ready to land' "next"; short "record"
grep -q '^outcome: assigned=standard final=standard runs=1' $L/S-001-review.md || die "outcome line"; ok
grep -q '^- Important (correctness) src/x.txt:1 — a thing \[method: read\] — fixed abc123$' $L/S-001-review.md || die "review_record not verbatim"; ok
grep -q '^- F2 Critical (correctness) src/x.txt:2 → refuted' $L/S-001-review.md || die "finding dispositions"; ok
grep -q 'S-001 .*status=READY_TO_LAND' $L/wave-progress.md || die "progress status"; ok
# a return wrapped by whatever saved it is accepted
WRAPPED="$TMP/wrapped.json"; node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(JSON.stringify({result:j}))' "$(result_json S-003 READY_TO_LAND standard pre)" >"$WRAPPED"
plain $W record "$WRAPPED"
expect_rc 0 "record wrapped"; has 'pre-existing 1' "pre-existing counted"
grep -q 'pre-existing: not in this diff' $L/S-003-review.md || die "pre-existing line saved"; ok
echo '{"hello":1}' >"$TMP/bad.json"
plain $W record "$TMP/bad.json"
expect_rc 2 "record rejects a non-sprint-flow object"; has 'not a sprint-flow return' "says so"
# parked: the question comes out in full
plain $W record "$(result_json S-002 PARKED standard)"
expect_rc 0 "record PARKED"; has 'Use the old schema or migrate it\?' "question in full"; has 'option 2: migrate' "options in full"; has 'class reserved' "class shown"
has 'never auto-answer' "reserved question is the user's"; has 'relaunch S-002' "names relaunch"
plain $W status
has 'waiting on the user:' "status lists what waits on the user"; has 'S-002 \[arbiter/reserved\]: Use the old schema' "status shows the parked question"; has 'S-001  READY_TO_LAND' "status shows ready"; short "status"
has "next: $W land|next: node scripts/sprint/wave.mjs land" "status: land is next"

# -- relaunch the parked sprint -------------------------------------------------------------------
plain $W relaunch S-002
expect_rc 2 "relaunch without an answer"
plain $W relaunch S-002 --resume "migrate"
expect_rc 0 "relaunch"; has '"resume":"migrate"' "resume in args"; has '"attempt":2' "attempt is the run count + 1"; has '"assignedTier":"standard"' "assignedTier"; has '"tier":"standard"' "tier = what the last run returned"
grep -q 'S-002 .*status=running' $L/wave-progress.md || die "relaunch sets running"; ok
plain $W record "$(result_json S-002 READY_TO_LAND standard)"
expect_rc 0 "record S-002 again"

# -- close refuses while sprints are unfinished ---------------------------------------------------
plain $W close
expect_rc 3 "close too early"; has 'S-001 is READY_TO_LAND' "names what is unfinished"

# -- land: a red gate stops the batch; the resume re-uses the assembled branch ---------------------
touch "$GATE_FAIL_FILE"
HEAD0=$(git rev-parse main)
plain $W land
expect_rc 1 "land with a red gate"; has 'FAILED step 3/6: gate' "names the gate step"; has 'gate: FAIL' "the gate's own output"; has 'implicated: S-001' "implicated sprints named"
has "resume: node scripts/sprint/wave.mjs land --wave $WAVE" "resume command"
eq "$(git rev-parse main)" "$HEAD0" "main is untouched by a red gate"
eq "$(git branch --list --format='%(refname:short)' "land-$WAVE-*" | wc -l | tr -d ' ')" 1 "one integration branch"
rm "$GATE_FAIL_FILE"
plain $W land --dry-run
expect_rc 0 "land --dry-run"; has '\[done\] assemble' "assemble already done"; eq "$(git rev-parse main)" "$HEAD0" "land --dry-run changes nothing"
plain $W land
expect_rc 3 "land to the pause"; has 'resuming the assembled batch' "re-used the assembled branch"; has 'paused for the semantic docs' "the pause"
has 'S-001: docs/sprints/done/0000-0099/S-001-alpha.md' "done file named"; has 'NO DRAFT' "missing drafts are flagged"; has "land --finish --wave $WAVE" "next command"; short "land"
eq "$(git branch --list --format='%(refname:short)' "land-$WAVE-*" | wc -l | tr -d ' ')" 1 "still one integration branch (no -2)"
[[ -f docs/sprints/done/0000-0099/S-001-alpha.md && -f docs/sprints/done/0000-0099/S-003-gamma.md ]] || die "files not moved to done/"; ok
bash scripts/sprint/lock.sh continue "land-$(git branch --list --format='%(refname:short)' "land-$WAVE-*")" 2>/dev/null || die "the lock is not held at the pause"; ok
plain $W status
has "next: $W land --finish|next: node scripts/sprint/wave.mjs land --finish" "status at the pause"; has 'paused' "status shows the paused branch"
plain $W land
expect_rc 3 "land re-run at the pause"; has 'paused for the semantic docs' "re-running at the pause only reports it"

# -- land --finish: pre-existing findings are the user's; then the finish and the clean-up --------
echo "doc note" >>docs/DOC_HEALTH.md   # the orchestrator's semantic-docs edit at the pause
plain $W land --finish --dry-run
expect_rc 3 "finish --dry-run still stops on pre-existing"; has 'S-003 carry pre-existing findings' "pre-existing stop"
plain $W land --finish
expect_rc 3 "finish stops on pre-existing"; has 'offer each to the user for docs/TODOS.md' "says whose it is"; has 'pre-existing-handled' "names the flag"
grep -q 'pending: independent review' docs/sprints/done/0000-0099/S-001-alpha.md || die "finish started before the stop"; ok
plain $W land --finish --pre-existing-handled
expect_rc 0 "land --finish"; has 'landed S-001, S-002, S-003 on main' "landed"; has 'not pushed' "never pushes"; has 'Step 5.5: nothing is newly startable' "admission facts"; short "finish"
for id in S-001-alpha S-002-beta S-003-gamma; do
  f=docs/sprints/done/0000-0099/$id.md
  ! grep -q 'pending: independent review' $f || die "$id: pending Review line remains"
  grep -q '^- Important (correctness) src/x.txt:1 — a thing \[method: read\] — fixed abc123$' $f || die "$id: review_record not pasted verbatim"
  grep -q '^outcome: .*runs=1 .*findings=1/2' $f || die "$id: outcome not set"
  [[ ! -d .claude/worktrees/$id ]] || die "$id: worktree not removed"
  ! git rev-parse --verify -q "refs/heads/$id" >/dev/null || die "$id: branch not deleted"
done; ok
grep -q 'pre-existing: not in this diff' docs/sprints/done/0000-0099/S-003-gamma.md || die "pre-existing line pasted"; ok
eq "$(git branch --list --format='%(refname:short)' 'land-*' | wc -l | tr -d ' ')" 0 "integration branch removed"
eq "$(git log -1 --format=%s)" "sprint: complete S-001,S-002,S-003" "completion commit"
git show HEAD:docs/DOC_HEALTH.md | grep -q 'doc note' || die "the pause's edit rode into the completion commit"; ok
[[ -z $(git status --porcelain --untracked-files=no) ]] || die "primary checkout is dirty after finish"; ok
[[ $(git rev-parse main) != "$(git rev-parse origin/main)" ]] || die "land --finish pushed"; ok
[[ ! -d .git/sprint-main.lock ]] || die "lock still held"; ok
grep -q 'S-001 .*status=landed@land-' $L/wave-progress.md || die "landed not marked"; ok
plain $W land --finish
expect_rc 2 "finish re-run with nothing paused"
plain $W land
expect_rc 0 "land with nothing ready"; has 'nothing is READY_TO_LAND' "says so"

# -- close ----------------------------------------------------------------------------------------
plain $W status
has "next: $W close|next: node scripts/sprint/wave.mjs close" "status: close is next"; has 'S-001  landed' "members landed"
before=$(state)
plain $W close --dry-run
expect_rc 0 "close --dry-run"; eq "$(state)" "$before" "close --dry-run changes nothing"; ! grep -q '^closed:' $L/wave-plan.md || die "dry-run closed the wave"; ok
plain $W close
expect_rc 0 "close"; has "$WAVE: closed" "closed"; has "pre_wave_sha $PRE" "pre_wave_sha for the post-wave reviewer"; has "git diff $PRE...HEAD" "diff base spelled out"
has 'Built \(landed\):' "what landed"; has 'S-001  Shipped alpha' "summary line"; has 'yours \(judgment\)' "names what it left to the orchestrator"; short "close"
[[ -s $L/close-inputs.md ]] || die "close-inputs.md missing"; ok
grep -q '^closed: ' $L/wave-plan.md || die "closed marker"; ok
plain $W status
has 'no active wave' "a closed wave is not active"
plain $W close --wave "$WAVE"
expect_rc 0 "close is re-runnable"

# ======================================================================= case 2: --json, plan-route skip, train
new_case
mkdir -p "$TMP/stub" && cat >scripts/sprint/plan-route.mjs <<'EOS'
// stub of the router another change ships: one `<id> <route>` line per member
for (const id of process.argv.slice(2)) console.log(`${id} skip`);
EOS
git add -A && git commit -qm "stub plan-route" && git push -q origin main
plain $W open S-001 S-002 --autonomy interactive --push hold --json
expect_rc 0 "open --json, every member skips planning"
node -e '
  const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  if (!/^W-\d{8}-[0-9a-f]{4}$/.test(j.wave) || j.data.routes["S-001"] !== "skip" || j.data.planning_worktree !== null || j.ok !== true) { console.error(JSON.stringify(j)); process.exit(1); }' "$OUT" || die "open --json shape"; ok
[[ -z $(git worktree list | grep -- '-plan') ]] || die "a planning worktree was created for a wave that skips planning"; ok
WAVE=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).wave)' "$OUT")
plain $W start --json --no-push
expect_rc 0 "start --json"
node -e '
  const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  if (j.data.started.length !== 2 || j.data.args[0].autonomy !== "interactive" || j.data.args[0].sprint.id !== "S-001" || j.data.p2 !== "") process.exit(1);' "$OUT" || die "start --json shape"; ok
[[ $(git rev-parse main) != "$(git rev-parse origin/main)" ]] || die "start --no-push pushed"; ok
plain $W land
expect_rc 0 "land with nothing READY_TO_LAND"; has 'nothing is READY_TO_LAND' "no batch from running sprints"
plain $W land S-001
expect_rc 2 "land names a sprint that is not ready"; has 'S-001 is not READY_TO_LAND' "says so"

# ======================================================================= case 3: a train opens, and nothing else of it is driven
new_case
plain $W open S-001 S-002 --train --autonomy gated --push hold
expect_rc 3 "open --train"; WAVE=$(wave_id)
[[ -f .claude/sprint-orchestration/$WAVE/train-plan.md && -f .claude/sprint-orchestration/$WAVE/train-progress.md ]] || die "train ledger files"; ok
[[ ! -e .claude/sprint-orchestration/$WAVE/wave-plan.md ]] || die "a train wrote wave-plan.md"; ok
plain $W start --wave "$WAVE"
expect_rc 2 "start refuses a train"; has 'serial train' "points at the train protocol"
plain $W status
expect_rc 0 "status of a train"; has '\(train\)' "labelled"

# ======================================================================= case 4: usage
new_case
plain $W frobnicate
expect_rc 2 "unknown subcommand"
plain $W status --bogus
expect_rc 2 "unknown option"
plain $W status
expect_rc 0 "status with no wave"; has 'no active wave' "says so"
plain $W start
expect_rc 2 "start with no wave"; has 'no active wave' "says so"


# ======================================================================= case 5: stale premises, NEEDS_CLAIM, a ledger line lost
new_case
echo 'See src/shared/util.txt for the helper.' >>docs/sprints/backlog/S-001-alpha.md
git add -A && git commit -qm "brief cites a path" && git push -q origin main
plain $W open S-001 S-002 --autonomy gated --push auto
expect_rc 3 "open (stale case)"; WAVE=$(wave_id); L=".claude/sprint-orchestration/$WAVE"
git worktree remove --force ".claude/worktrees/wave-$WAVE-plan" && git branch -D "wave-$WAVE-plan" >/dev/null
mkdir -p docs/sprints/done/0000-0099
cat >docs/sprints/done/0000-0099/S-009-shared.md <<'EOS'
---
sprint: S-009
status: done
goal: g
short: shared
depends_on: []
blocks: []
tags: []
story_points: 1
end_date: 2026-09-02
touches:
  - src/shared/util.txt
---

# S-009: shared
EOS
git add -A && git commit -qm "sprint: complete S-009" && git push -q origin main
plain $W start
expect_rc 3 "start holds a member whose brief cites landed paths"; has 'held S-001' "S-001 held"; has 'S-009 claimed and landed' "names the landed sprint"
has 'start S-001 --stale-ok' "names the way on"; [[ -f docs/sprints/in-progress/S-002-beta.md && -f docs/sprints/backlog/S-001-alpha.md ]] || die "S-002 starts, S-001 does not"; ok
plain $W start S-001 --stale-ok
expect_rc 0 "start --stale-ok"; [[ -f docs/sprints/in-progress/S-001-alpha.md ]] || die "S-001 not started"; ok
# a lost ledger line is rebuilt when the member's run is recorded (a member admitted by hand has none)
grep -v '^S-002 ' $L/wave-progress.md >"$TMP/p" && cp "$TMP/p" $L/wave-progress.md
cat >"$TMP/claim.json" <<'EOJ'
{"sprint":"S-002","status":"NEEDS_CLAIM","tier":"standard","tier_assigned":"standard","outcome":"assigned=standard final=standard runs=1 escalations=0 arbiter=0 fix_rounds=0 findings=0/0","needs_claim_paths":["src/y.txt"],"commits":[],"gate":"","close_check":"","concerns":"needs the helper","review":null,"review_record":[],"decisions":[],"escalations":[],"decider":[]}
EOJ
plain $W record "$TMP/claim.json"
expect_rc 0 "record NEEDS_CLAIM"; has 'claims.mjs add S-002 src/y.txt --no-push' "the claim command"; has 'claim granted for src/y.txt — mirror the touches: addition in your branch copy and proceed' "the resume text"
grep -q '^S-002 .*status=NEEDS_CLAIM' $L/wave-progress.md || die "S-002's ledger line was not rebuilt"; ok
plain $W status
has 'S-002  NEEDS_CLAIM' "status shows it"; has 'next: S-002 NEEDS_CLAIM' "status names it"
sed 's/NEEDS_CLAIM/DIED/' "$TMP/claim.json" >"$TMP/died.json"
plain $W record "$TMP/died.json"
expect_rc 0 "record DIED"; has 'relaunch S-002 once, or surface it' "DIED is the orchestrator's call"

# ======================================================================= case 6: a deferred member is released at close
new_case
plain $W open S-001 S-002 --autonomy gated --push auto
WAVE=$(wave_id); L=".claude/sprint-orchestration/$WAVE"
git worktree remove --force ".claude/worktrees/wave-$WAVE-plan" && git branch -D "wave-$WAVE-plan" >/dev/null
plain $W start S-001 --install 'mkdir -p .claude && touch .claude/installed'
expect_rc 0 "start one member"; has '1 started' "only S-001"; [[ -f docs/sprints/backlog/S-002-beta.md ]] || die "S-002 must stay in backlog"; ok
[[ -f .claude/worktrees/S-001-alpha/.claude/installed ]] || die "--install did not run in the new worktree (install mode)"; ok
hasnt 'install mode \(worktree-links' "no install reminder when --install was given"
commit_in .claude/worktrees/S-001-alpha S-001 alpha
plain $W record "$(result_json S-001 READY_TO_LAND standard)"
plain $W land --install 'mkdir -p .claude && touch .claude/installed'
expect_rc 3 "land S-001"; has 'paused for the semantic docs' "pause"
ls .claude/worktrees/land-*/.claude/installed >/dev/null || die "--install did not run in the integration worktree"; ok
plain $W land --finish
expect_rc 0 "finish S-001"; has 'Step 5.5: claims.mjs ready admits S-002' "admission facts name S-002"
plain $W close
expect_rc 3 "close while ready members remain"; has 'still admits S-002' "says what is admittable"; has 'close --abandon-ready' "the way on"
plain $W close --abandon-ready
expect_rc 0 "close --abandon-ready"; has 'reservation released' "released"
grep -q '^wave: null' docs/sprints/backlog/S-002-beta.md || die "S-002 still reserved"; ok
eq "$(git log --format=%s | grep -c "release wave $WAVE")" 1 "one release commit"
[[ $(git rev-parse main) != "$(git rev-parse origin/main)" ]] || die "close pushed (push is the user's decision)"; ok

echo "OK: test-wave-driver ($PASS checks)"
