#!/usr/bin/env bash
# scripts/sprint/wave.mjs — the wave driver. Runs a whole wave over a fixture repo (a full-tier
# install, a bare origin, three small backlog sprints) through every subcommand:
#   open (proposal, dry-run, reserve + ledger + planning worktree, re-run), start (planning guard,
#   dry-run, a failing step and its resume, re-run), record (ready / parked / wrapped result),
#   relaunch, status, land (a red gate and its resume, the pause, re-run at the pause), land --finish
#   (pre-existing stop, then the finish and clean-up), close (refusal while unfinished, then the close),
#   plus a train `open`, a skip-everything wave and a non-sprint-flow result. Routes come from the real
#   plan-route.mjs (S-001, S-002 carry a plan_date and skip; S-003 has none and plans), and `plan-record`
#   is run over a hand-written plan-flow return.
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
  # S-002 is a measurement spike: sprint-flow gets `kind: spike` in its args (the other members get no kind key)
  sed 's/^story_points: 2$/story_points: 2\nkind: spike/' "$r/docs/sprints/backlog/S-002-beta.md" >"$r/s2.tmp" && mv "$r/s2.tmp" "$r/docs/sprints/backlog/S-002-beta.md"
  # S-003 has no plan_date: the real plan-route.mjs sends it to the planner (a hand-written file, no `(from /plan` commit)
  sed 's/^plan_date: .*/plan_date: null/' "$r/docs/sprints/backlog/S-003-gamma.md" >"$r/s3.tmp" && mv "$r/s3.tmp" "$r/docs/sprints/backlog/S-003-gamma.md"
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
has 'S-001 .*route: skip' "plan_date set: the real plan-route.mjs skips S-001"; has 'S-003 .*route: plan \(no-plan-provenance\)' "no plan_date, never cut by /plan: S-003 plans, with the why"; has 'routes from: plan-route.mjs' "says where the routes came from"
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
has '"waveId":"'"$WAVE"'"' "args carry the wave id"; has '"autonomy":"gated"' "args carry the autonomy answer"; has '"sprint":\{"id":"S-001","worktree":"[^"]*/.claude/worktrees/S-001-alpha","risk":"low","tier":"standard"\}' "args carry the sprint (no kind key on an ordinary sprint)"
has '"sprint":\{"id":"S-002","worktree":"[^"]*/.claude/worktrees/S-002-beta","risk":"low","tier":"standard","kind":"spike"\}' "a kind: spike sprint's args carry kind spike"
hasnt '"id":"S-00[13]"[^}]*"kind"' "no kind on S-001 or S-003"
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
# the parked run stamped `wait` (the real timings.mjs), and the relaunch below stamps `resume`
TIMINGS_FILE="$(git rev-parse --path-format=absolute --git-common-dir)/sprint-timings/S-002.jsonl"
marks() { node -e 'console.log(require("fs").readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).mark).join(" "))' "$TIMINGS_FILE"; }
[[ $(marks | tr ' ' '\n' | tail -1) == wait ]] || die "record PARKED did not stamp wait (marks: $(marks))"; ok
plain $W status
has 'waiting on the user:' "status lists what waits on the user"; has 'S-002 \[arbiter/reserved\]: Use the old schema' "status shows the parked question"; has 'S-001  READY_TO_LAND' "status shows ready"; short "status"
has "next: $W land|next: node scripts/sprint/wave.mjs land" "status: land is next"

# -- relaunch the parked sprint -------------------------------------------------------------------
plain $W relaunch S-002
expect_rc 2 "relaunch without an answer"
plain $W relaunch S-002 --resume "migrate"
expect_rc 0 "relaunch"; has '"resume":"migrate"' "resume in args"; has '"attempt":2' "attempt is the run count + 1"; has '"assignedTier":"standard"' "assignedTier"; has '"tier":"standard"' "tier = what the last run returned"
grep -q 'S-002 .*status=running' $L/wave-progress.md || die "relaunch sets running"; ok
has '"sprint":\{"id":"S-002"[^}]*"kind":"spike"' "relaunch args keep kind spike"
[[ $(marks | tr ' ' '\n' | tail -1) == resume ]] || die "relaunch did not stamp resume (marks: $(marks))"; ok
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
# a landed sprint that sat parked carries waiting_s in its timings: line; close totals it
sed -i.bak 's/^end_date: .*/&\ntimings: {"v":1,"start":"2026-09-01T09:00:00Z","end":"2026-09-01T12:00:00Z","wall_s":10800,"phases":{"execute":3000,"review":3800},"fix_rounds":0,"gate":{"runs":0,"s":0,"full":0,"scoped":0,"reduced":0},"waiting_s":4000}/' docs/sprints/done/0000-0099/S-002-beta.md && rm docs/sprints/done/0000-0099/S-002-beta.md.bak
plain $W close
expect_rc 0 "close"; has "$WAVE: closed" "closed"; has 'Waiting \(parked.*:' "close inputs carry the waiting total"; has '67m over 1 sprint\(s\): S-002 67m' "waiting total names the sprint"
has 'node scripts/sprint/usage.mjs --since [0-9]{4}-[0-9]{2}-[0-9]{2}' "close inputs point at usage.mjs, with the wave start date"; hasnt 'usage report|tokens by role:' "usage.mjs is only pointed at, not run"; grep -q 'usage.mjs --since' $L/close-inputs.md || die "close-inputs.md lacks the usage pointer"; ok
 has "pre_wave_sha $PRE" "pre_wave_sha for the post-wave reviewer"; has "git diff $PRE...HEAD" "diff base spelled out"
has 'Built \(landed\):' "what landed"; has 'S-001  Shipped alpha' "summary line"; has 'yours \(judgment\)' "names what it left to the orchestrator"; short "close"
[[ -s $L/close-inputs.md ]] || die "close-inputs.md missing"; ok
grep -q '^closed: ' $L/wave-plan.md || die "closed marker"; ok
plain $W status
has 'no active wave' "a closed wave is not active"
plain $W close --wave "$WAVE"
expect_rc 0 "close is re-runnable"

# ======================================================================= case 2: --json, plan-route skip (the real script), train
new_case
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
plain $W open S-002 S-003 --train --autonomy gated --push hold
expect_rc 3 "open --train"; WAVE=$(wave_id)
[[ -f .claude/sprint-orchestration/$WAVE/train-plan.md && -f .claude/sprint-orchestration/$WAVE/train-progress.md ]] || die "train ledger files"; ok
[[ ! -e .claude/sprint-orchestration/$WAVE/wave-plan.md ]] || die "a train wrote wave-plan.md"; ok
plain $W start --wave "$WAVE"
expect_rc 2 "start refuses a train"; has 'orchestration/train.md' "points at the train protocol"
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
expect_rc 0 "open (stale case: both members skip planning)"; WAVE=$(wave_id); L=".claude/sprint-orchestration/$WAVE"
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

# ======================================================================= case 7: plan-record over a hand-written plan-flow return
new_case
plain $W open S-001 S-002 S-003 --autonomy gated --push ask
expect_rc 3 "open (plan-record case)"; WAVE=$(wave_id); L=".claude/sprint-orchestration/$WAVE"; PW=".claude/worktrees/wave-$WAVE-plan"
TODAY=$(date +%F)
plan_result() { # plan_result <file> [tier] — S-003 certified by the audit alone, S-002 uncertified, S-001's planner died
  node -e '
    const [file, tier, wave] = process.argv.slice(1);
    const v = (sprint, extra) => ({ sprint, verdict: "READY", tier: "standard", tier_reason: "one module, an existing pattern", contract_drift: "none", cross_sprint: "none", proposal_drift: "none", questions: [], ...extra });
    const j = {
      waveId: wave,
      verdicts: [
        v("S-003", { route: "audit", planner_ran: false, tier, audit: { verdict: "SUFFICIENT", lint: "", blocking: [], assumptions: [] }, cross_sprint: "needs an edit to src/alpha.txt, claimed by S-001", questions: [{ id: "Q-A", question: "Cache the lookup?", options: ["yes", "no"], recommended: "no", ruling: null }] }),
        v("S-002", { verdict: "READY_WITH_QUESTIONS", route: "plan", planner_ran: true, contract_drift: "S-002 expects Produces: a Foo that S-003 does not state", audit: { verdict: "INSUFFICIENT", lint: "", blocking: ["no end-to-end criterion"], assumptions: [] } }),
      ],
      routes: [
        { sprint: "S-003", route: "audit", planner_ran: false, outcome: "audit-only" },
        { sprint: "S-002", route: "plan", planner_ran: true, outcome: "planned" },
      ],
      certified_by_audit: [{ sprint: "S-003", tier, tier_reason: "one module, an existing pattern" }],
      missing: ["S-001"], uncertified: ["S-002"],
      decided: [{ sprint: "S-003", id: "Q-B", class: "taste", decision: "snake_case", principle: "match the module", rejected: "camelCase", undo: "rename", record: "- 2026-12-19 (wave, taste, arbiter): snake_case — principle: match the module — rejected: camelCase — undo: rename" }],
      ask: [{ sprint: "S-003", id: "Q-A", class: "reserved", question: "Cache the lookup?", stake: "stale reads if the cache outlives a write", options: ["yes, with a TTL", "no"], recommended: "no — nothing needs it yet" }],
    };
    require("fs").writeFileSync(file, JSON.stringify(j));' "$1" "${2:-standard}" "$WAVE"
}
plan_result "$TMP/plan.json"
cp "$TMP/plan.json" "$TMP/plan-wrapped.json" && node -e 'const f=process.argv[1],fs=require("fs");fs.writeFileSync(f,JSON.stringify({result:JSON.parse(fs.readFileSync(f,"utf8"))}))' "$TMP/plan-wrapped.json"
S3="$PW/docs/sprints/backlog/S-003-gamma.md"; S2="$PW/docs/sprints/backlog/S-002-beta.md"
node scripts/sprint/frontmatter.mjs set "$S2" plan_date 2026-09-01   # a planner's provisional date, to be reset
plain $W plan-record
expect_rc 2 "plan-record without a file"; has 'usage:' "usage"
plain $W plan-record "$TMP/bad.json" --wave "$WAVE"
expect_rc 2 "plan-record rejects a non-plan-flow object"; has 'not a plan-flow return' "says so"
before=$(state); sum_before=$(cat "$S3" "$S2" "$L"/wave-plan.md | cksum)
plain $W plan-record "$TMP/plan.json" --dry-run
expect_rc 0 "plan-record --dry-run"; has 'dry-run' "dry-run banner"; has 'S-003 plan_date' "dry-run lists the stamp"; has 'S-002 plan_date reset' "dry-run lists the reset"
eq "$(cat "$S3" "$S2" "$L"/wave-plan.md | cksum)" "$sum_before" "plan-record --dry-run changes no file"; eq "$(state)" "$before" "plan-record --dry-run changes no git state"
[[ ! -e $L/plan-result.json ]] || die "dry-run saved the return"; ok
plain $W plan-record "$TMP/plan-wrapped.json" --wave "$WAVE"
expect_rc 3 "plan-record stops for the user's questions"
has "stamped plan_date $TODAY .*: S-003" "names what it stamped"; has '1 of 2 members skipped the planner' "the routes line"; has '1 audit-only \(no planner\), 0 audit then planner, 1 planner first' "route counts"
has 'uncertified \(plan_date reset to null\): S-002' "uncertified named"; has 'missing \(the planner died\): S-001' "missing named"
has 'CROSS_SPRINT S-003: needs an edit to src/alpha.txt' "cross-sprint signal"; has 'CONTRACT_DRIFT S-002: S-002 expects Produces' "contract-drift signal"
has '1\. S-003 Q-A \[reserved\]: Cache the lookup\?' "the ask, in full: the question"; has 'stake: stale reads if the cache outlives a write' "the ask: the stake"
has 'option 1: yes, with a TTL' "the ask: option 1"; has 'option 2: no' "the ask: option 2"; has 'recommended: no — nothing needs it yet' "the ask: the recommendation"
has 'decided by the arbiter: 1 \(1 taste\)' "decided count"; has 'STOP — .*1 question\(s\) for the user' "stops for the question"; has 'S-002 \(defer / proceed-anyway' "uncertified is the user's"; has 'reserve-wave.sh --drop' "missing: re-launch or drop"; has '2 cross-sprint signal\(s\) for 2c' "signals go to 2c"
has 'then: 2c: SPRINT_ROOT=' "names 2c next"
eq "$(node scripts/sprint/frontmatter.mjs get "$S3" plan_date)" "\"$TODAY\"" "S-003's plan_date was stamped in the planning worktree"
eq "$(node scripts/sprint/frontmatter.mjs get "$S3" tier)" '"standard"' "tier set where it was null"; eq "$(node scripts/sprint/frontmatter.mjs get "$S3" tier_reason)" '"one module, an existing pattern"' "tier_reason set where it was null"
eq "$(node scripts/sprint/frontmatter.mjs get "$S2" plan_date)" 'null' "the uncertified member's plan_date was reset to null"
eq "$(node scripts/sprint/frontmatter.mjs get docs/sprints/backlog/S-003-gamma.md plan_date)" 'null' "the primary checkout is untouched (2d copies, under the lock)"
[[ -z $(git status --porcelain --untracked-files=no) ]] || die "primary checkout is dirty after plan-record"; ok
grep -q '^<!-- plan-record:begin -->' $L/wave-plan.md && grep -q '^- CROSS_SPRINT S-003: needs an edit' $L/wave-plan.md && grep -q '^- CONTRACT_DRIFT S-002:' $L/wave-plan.md || die "wave-plan.md lacks the plan record or the signals"; ok
grep -q '^- S-003: READY; route audit (audit-only); audit SUFFICIENT' $L/wave-plan.md || die "wave-plan.md lacks S-003's verdict and audit"; ok
grep -q '^- S-002: READY_WITH_QUESTIONS; route plan (planned); audit INSUFFICIENT, blocking: no end-to-end criterion' $L/wave-plan.md || die "wave-plan.md lacks S-002's verdict and audit"; ok
grep -q "^| S-003 | READY (audit SUFFICIENT) | $TODAY |" $L/wave-plan.md || die "the Members table row for S-003: $(grep '^| S-003' $L/wave-plan.md)"; ok
grep -q 'Cache the lookup?' $L/wave-plan.md || die "the ask is not in wave-plan.md"; ok
[[ -s $L/plan-result.json ]] || die "plan-result.json missing"; ok
grep -q "^S-003 | planned($TODAY) |" $L/wave-progress.md || die "wave-progress.md: $(grep '^S-003' $L/wave-progress.md)"; ok
grep -q '^S-002 | planned(none) |' $L/wave-progress.md || die "an uncertified member is not planned"; ok

# -- re-running changes nothing: no second stamp, no second block ---------------------------------
sum_before=$(cat "$S3" "$S2" "$L"/wave-progress.md | cksum)
plain $W plan-record "$TMP/plan.json"
expect_rc 3 "plan-record re-run";
eq "$(cat "$S3" "$S2" "$L"/wave-progress.md | cksum)" "$sum_before" "a re-run rewrites no sprint file and no progress line"
eq "$(grep -c 'plan-record:begin' $L/wave-plan.md)" 1 "one plan-record block after a re-run"
eq "$(grep -c '^| S-003 ' $L/wave-plan.md)" 1 "one Members row per member after a re-run"
# a tier the file already holds is kept; a different one is a warning for the decision round
plan_result "$TMP/plan2.json" complex
plain $W plan-record "$TMP/plan2.json"
has 'warning: S-003: the file says tier standard, the audit confirmed complex' "tier mismatch is surfaced, not overwritten"
eq "$(node scripts/sprint/frontmatter.mjs get "$S3" tier)" '"standard"' "the file's tier stands"
plain $W plan-record "$TMP/plan.json" --json
node -e '
  const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  const d = j.data;
  if (j.exit !== 3 || j.ok !== false || d.stamped[0] !== "S-003" || d.uncertified[0] !== "S-002" || d.missing[0] !== "S-001" || d.ask.length !== 1 || d.signals.length !== 2 || d.skipped_planner[0] !== "S-003" || !j.stop) { console.error(JSON.stringify(j)); process.exit(1); }' "$OUT" || die "plan-record --json shape"; ok
# a clean return — nothing for the user — ends in a next command, not a stop
node -e '
  const f = process.argv[1], fs = require("fs"), j = JSON.parse(fs.readFileSync(f, "utf8"));
  j.ask = []; j.missing = []; j.uncertified = []; j.decided = []; j.verdicts.forEach((v) => { v.cross_sprint = "none"; v.contract_drift = "none"; v.questions = []; v.audit = { verdict: "SUFFICIENT", lint: "", blocking: [], assumptions: [] }; });
  fs.writeFileSync(f, JSON.stringify(j));' "$TMP/plan.json"
plain $W plan-record "$TMP/plan.json"
expect_rc 0 "plan-record, nothing for the user"; has 'for the user: nothing' "no questions"; has 'next: 2c:' "next is the constraints check"
# after 2f the planning worktree is gone: plan-record says so rather than stamping nothing
git worktree remove --force "$PW" && git branch -D "wave-$WAVE-plan" >/dev/null
plain $W plan-record "$TMP/plan.json"
expect_rc 2 "plan-record after the planning worktree is gone"; has 'planning worktree .* is gone' "says why"

# ======================================================================= case 8: plan-route.mjs missing or unreadable — every member plans
new_case
rm scripts/sprint/plan-route.mjs && git add -A && git commit -qm "no plan-route" && git push -q origin main
plain $W open S-001 S-002 --autonomy gated --push ask
expect_rc 3 "open without plan-route.mjs"; has 'S-001 .*route: plan' "S-001 plans"; has 'plan-route.mjs not shipped' "says why"; has 'planning worktree: .claude/worktrees/wave-' "a planning worktree is made"
node --input-type=module -e '
  import { parseRoutes } from "'"$PWD"'/scripts/sprint/wave/open.mjs";
  const ids = ["S-001", "S-002", "S-003"];
  const a = parseRoutes(JSON.stringify([{ sprint: "S-001", route: "skip", reason: "x" }, { sprint: "S-002", route: "audit", reason: "y" }, { sprint: "S-009", route: "skip", reason: "z" }]), ids);
  if (a.routes["S-001"] !== "skip" || a.routes["S-002"] !== "audit" || a.routes["S-003"] !== "plan" || "S-009" in a.routes) { console.error(JSON.stringify(a)); process.exit(1); }
  const b = parseRoutes(JSON.stringify([{ sprint: "S-001", route: "banana" }]), ids);
  if (b.routes["S-001"] !== "plan") process.exit(1);
  let threw = false; try { parseRoutes("{}", ids); } catch { threw = true; }
  if (!threw) process.exit(1);' || die "parseRoutes: an unnamed member, an unknown route, or a non-array return must plan"; ok

echo "OK: test-wave-driver ($PASS checks)"
