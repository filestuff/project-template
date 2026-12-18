#!/usr/bin/env bash
# Regression: `merge-sprint.sh land` moved a sprint file to done/ flipping only
# status/end_date, so sprints landed with a virgin Completion Log (57% of one
# downstream repo's done sprints) and no record of their own commits. land now
# lints the branch's copy of the record BEFORE merging (exit 5, main untouched,
# re-runnable without a new prepare), honours --allow-incomplete "<reason>" by
# writing the reason into the file, and stamps the `S-NNN:` commits + merge SHA
# under ### Commits after the merge. First test coverage of merge-sprint.sh.
set -euo pipefail
REPO_DIR=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)
R="$TMP/repo"

# --- fixture: a full-tier install with one in-progress sprint on a branch -----
mkdir -p "$R/scripts/sprint" "$R/docs/sprints/"{backlog,in-progress,done,rejected}
cp "$REPO_DIR"/full-overlay/scripts/sprint/*.sh "$REPO_DIR"/full-overlay/scripts/sprint/*.mjs "$REPO_DIR"/full-overlay/scripts/sprint/claims-tokens.json "$R/scripts/sprint/"
cp "$REPO_DIR/lite/scripts/sprint/close-check.mjs" "$REPO_DIR/lite/scripts/sprint/paths.mjs" "$REPO_DIR/lite/scripts/sprint/ledger.mjs" "$R/scripts/sprint/"
cp "$REPO_DIR/full-overlay/docs/sprints/INDEX.md" "$REPO_DIR/full-overlay/docs/sprints/ROADMAP.md" "$R/docs/sprints/"
cp "$REPO_DIR/lite/docs/DOC_HEALTH.md" "$R/docs/"
chmod +x "$R"/scripts/sprint/*.sh

sprint_file() { # $1 = id, $2 = kebab, $3 = "complete" | "incomplete"
  local ev="" log
  [[ $3 == complete ]] && ev="         - Evidence: \`npm test\` → 1 passed"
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
$ev

### Out of Scope

- nothing

## Completion Log

### Outcome

$( [[ $3 == complete ]] && echo "Shipped the thing." || echo "_(2–4 sentences at close …)_" )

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

cd "$R"
git init -q && git branch -M main
printf '.claude/\n' >.gitignore
git config user.email t@t && git config user.name t
sprint_file S-001 alpha incomplete >docs/sprints/in-progress/S-001-alpha.md
sprint_file S-002 beta incomplete  >docs/sprints/in-progress/S-002-beta.md
git add -A && git commit -qm "init ledger"

make_branch() { # $1 = branch, $2 = sprint id, $3 = kebab name
  git worktree add -q "$R/.claude/worktrees/$1" -b "$1" main
  mkdir -p "$R/.claude/worktrees/$1/src"
  echo work >"$R/.claude/worktrees/$1/src/$3.txt"
  git -C "$R/.claude/worktrees/$1" add -A
  git -C "$R/.claude/worktrees/$1" commit -qm "$2: do the thing"
}
make_branch S-001-alpha S-001 alpha
make_branch S-002-beta  S-002 beta

MS="$R/scripts/sprint/merge-sprint.sh"
HEAD0=$(git rev-parse HEAD)

# --- 1. incomplete record: land exits 5, main untouched, lock kept ----------
prep() { set +e; bash "$MS" prepare "$1" --no-push >/dev/null 2>&1; local c=$?; set -e; [[ $c -eq 0 || $c -eq 3 ]] || { echo "prepare $1 exited $c"; exit 1; }; }
prep S-001-alpha
set +e; out=$(bash "$MS" land S-001-alpha 2>&1); code=$?; set -e
[[ $code -eq 5 ]] || { echo "expected land exit 5 on incomplete record, got $code:"; echo "$out"; exit 1; }
echo "$out" | grep -q 'outcome-empty' || { echo "land did not surface the lint failure:"; echo "$out"; exit 1; }
[[ $(git rev-parse HEAD) == "$HEAD0" ]] || { echo "main moved on a failed lint"; exit 1; }
[[ -f docs/sprints/in-progress/S-001-alpha.md ]] || { echo "sprint file moved on a failed lint"; exit 1; }
bash "$R/scripts/sprint/lock.sh" continue land-S-001-alpha >/dev/null || { echo "lock not kept after exit 5"; exit 1; }

# --- 2. fix the record on the branch; land again WITHOUT a new prepare -------
WT="$R/.claude/worktrees/S-001-alpha"
sprint_file S-001 alpha complete >"$WT/docs/sprints/in-progress/S-001-alpha.md"
git -C "$WT" commit -qam "S-001: completion log"
set +e; out=$(bash "$MS" land S-001-alpha 2>&1); code=$?; set -e
[[ $code -eq 4 ]] || { echo "expected land exit 4 after fixing the record, got $code:"; echo "$out"; exit 1; }
DONE="docs/sprints/done/0000-0099/S-001-alpha.md"
[[ -f $DONE ]] || { echo "sprint file not moved to done/"; exit 1; }
grep -q '^status: done' "$DONE" || { echo "status not flipped"; exit 1; }
grep -q '^_(stamped at land)_$' "$DONE" && { echo "stamp placeholder left in place"; exit 1; }
grep -q '^- [0-9a-f]\{7,\} S-001: do the thing$' "$DONE" || { echo "deliverable commit not stamped:"; sed -n '/### Commits/,/### Review/p' "$DONE"; exit 1; }
grep -q '^- [0-9a-f]\{7,\} S-001: completion log$' "$DONE" || { echo "completion-log commit not stamped"; exit 1; }
grep -q "^- merge: $(git rev-parse HEAD)$" "$DONE" || { echo "merge SHA not stamped"; exit 1; }
# the stamp must not swallow the fixture's non-S-001 commit or the merge commit itself
[[ $(grep -c '^- [0-9a-f]\{7,\} ' "$DONE") -eq 2 ]] || { echo "unexpected commit lines stamped:"; grep '^- [0-9a-f]' "$DONE"; exit 1; }
bash "$MS" finish S-001-alpha --no-push >/dev/null
git show HEAD:"$DONE" | grep -q '^- merge: ' || { echo "stamp did not survive the completion commit"; exit 1; }

# --- 3. --allow-incomplete lands and records the reason ----------------------
prep S-002-beta
set +e; out=$(bash "$MS" land S-002-beta --allow-incomplete "wave close, executor gone" 2>&1); code=$?; set -e
[[ $code -eq 4 ]] || { echo "expected land exit 4 with --allow-incomplete, got $code:"; echo "$out"; exit 1; }
echo "$out" | grep -q 'WARNING: landing with an incomplete completion log for S-002' || { echo "no override warning:"; echo "$out"; exit 1; }
DONE2="docs/sprints/done/0000-0099/S-002-beta.md"
grep -q '^- [0-9-]\{10\} landed incomplete — wave close, executor gone$' "$DONE2" || { echo "override reason not recorded:"; sed -n '/### Deviations/,/### Deferred/p' "$DONE2"; exit 1; }
# the placeholder `— none` under Deviations was replaced, not duplicated
[[ $(sed -n '/### Deviations from brief/,/### Deferred/p' "$DONE2" | grep -c '^— none$') -eq 0 ]] || { echo "'— none' left under Deviations alongside the override note"; exit 1; }
bash "$MS" finish S-002-beta --no-push >/dev/null

# --- 4. land generates the Done ledger; finish commits it ------------------------
# The Done row comes from the file's `summary:` (no hand-written INDEX row), the bucket's
# LEDGER.md is written and staged, and no other done file moves (no archive rotation).
sprint_file S-003 gamma complete >docs/sprints/in-progress/S-003-gamma.md
git add -A && git commit -qm "start S-003"
make_branch S-003-gamma S-003 gamma
prep S-003-gamma
before=$(git ls-files docs/sprints/done | grep -v 'S-003\|LEDGER' | sort)
set +e; bash "$MS" land S-003-gamma >/dev/null 2>&1; code=$?; set -e
[[ $code -eq 4 ]] || { echo "expected land exit 4 for S-003, got $code"; exit 1; }
grep -qF '| [S-003](done/0000-0099/S-003-gamma.md) | gamma | 1 |' docs/sprints/INDEX.md || { echo "no generated Done row for S-003:"; sed -n '/recent-done/,/END GENERATED: recent-done/p' docs/sprints/INDEX.md; exit 1; }
grep -qF 'Shipped gamma (TODOS #7).' docs/sprints/INDEX.md || { echo "Done row lost the summary (or its #7)"; exit 1; }
grep -qF '[S-003](S-003-gamma.md)' docs/sprints/done/0000-0099/LEDGER.md || { echo "bucket LEDGER.md missing S-003"; exit 1; }
set +e; out=$(bash "$MS" finish S-003-gamma --no-push 2>&1); code=$?; set -e
[[ $code -eq 0 ]] || { echo "finish S-003 exited $code:"; echo "$out"; exit 1; }
git ls-files --error-unmatch docs/sprints/done/0000-0099/LEDGER.md >/dev/null 2>&1 || { echo "LEDGER.md not committed by finish"; exit 1; }
[[ -z $(git status --porcelain -- docs/sprints) ]] || { echo "finish left docs/sprints dirty:"; git status --porcelain -- docs/sprints; exit 1; }
[[ $(git ls-files docs/sprints/done | grep -v 'S-003\|LEDGER' | sort) == "$before" ]] || { echo "landing S-003 moved other done files"; exit 1; }

# --- 5. train mode: --sprints stamps EACH member with ITS OWN commits ---------
# Regression: the post-merge loop reused `$s` from the lint loop (left on the
# last roster id), so every member's done-file was stamped with the last
# member's `S-NNN:` commits and --allow-incomplete noted only that one.
sprint_file S-004 delta complete   >docs/sprints/in-progress/S-004-delta.md
sprint_file S-005 epsilon incomplete >docs/sprints/in-progress/S-005-epsilon.md
git add -A && git commit -qm "start S-004 + S-005"
TW="$R/.claude/worktrees/train-W-1"
git worktree add -q "$TW" -b train-W-1 main
mkdir -p "$TW/src"
echo d >"$TW/src/delta.txt";   git -C "$TW" add -A && git -C "$TW" commit -qm "S-004: build delta"
echo e >"$TW/src/epsilon.txt"; git -C "$TW" add -A && git -C "$TW" commit -qm "S-005: build epsilon"
prep train-W-1
set +e; out=$(bash "$MS" land train-W-1 --sprints S-004,S-005 --allow-incomplete "train close" 2>&1); code=$?; set -e
[[ $code -eq 4 ]] || { echo "expected train land exit 4, got $code:"; echo "$out"; exit 1; }
D4="docs/sprints/done/0000-0099/S-004-delta.md" D5="docs/sprints/done/0000-0099/S-005-epsilon.md"
grep -q '^- [0-9a-f]\{7,\} S-004: build delta$' "$D4" || { echo "S-004 not stamped with its own commit:"; sed -n '/### Commits/,/### Review/p' "$D4"; exit 1; }
grep -q 'S-005: build epsilon' "$D4" && { echo "S-004 stamped with S-005's commit"; exit 1; }
grep -q '^- [0-9a-f]\{7,\} S-005: build epsilon$' "$D5" || { echo "S-005 not stamped with its own commit"; exit 1; }
grep -q 'S-004: build delta' "$D5" && { echo "S-005 stamped with S-004's commit"; exit 1; }
# only the member that failed the lint carries the override note
grep -q 'landed incomplete — train close$' "$D5" || { echo "override reason missing on the incomplete member"; exit 1; }
grep -q 'landed incomplete' "$D4" && { echo "override reason written to a COMPLETE member"; exit 1; }
bash "$MS" finish train-W-1 --sprints S-004,S-005 --no-push >/dev/null

# --- 6. claims bind at land: a path outside the roster's touches blocks (exit 6) ------
# `touches:` was advisory end to end — nothing ever compared what a branch changed with
# what its sprint claimed, so two "disjoint" sprints could both edit an unclaimed file.
sprint_file S-006 zeta complete >docs/sprints/in-progress/S-006-zeta.md
git add -A && git commit -qm "start S-006"
git worktree add -q "$R/.claude/worktrees/S-006-zeta" -b S-006-zeta main
Z="$R/.claude/worktrees/S-006-zeta"
mkdir -p "$Z/src" "$Z/docs/sprints/evidence/S-006"
echo z >"$Z/src/zeta.txt"; echo stray >"$Z/src/stray.txt"; echo shot >"$Z/docs/sprints/evidence/S-006/out.txt"
echo "run it with npm start" >"$Z/docs/sprints/VERIFY.md" # the run-and-check recipe: claim-exempt for every sprint
git -C "$Z" add -A && git -C "$Z" commit -qm "S-006: zeta plus a stray file"
prep S-006-zeta
HEAD6=$(git rev-parse HEAD)
set +e; out=$(bash "$MS" land S-006-zeta 2>&1); code=$?; set -e
[[ $code -eq 6 ]] || { echo "expected land exit 6 for a path outside claims, got $code:"; echo "$out"; exit 1; }
echo "$out" | grep -qx '  src/stray.txt' || { echo "exit 6 did not list the unclaimed path:"; echo "$out"; exit 1; }
echo "$out" | grep -q 'src/zeta.txt\|evidence/S-006\|S-006-zeta.md\|VERIFY.md' && { echo "exit 6 listed a claimed path, the evidence dir, VERIFY.md, or the sprint's own file:"; echo "$out"; exit 1; }
[[ $(git rev-parse HEAD) == "$HEAD6" ]] || { echo "main moved on a failed claims check"; exit 1; }
[[ -f docs/sprints/in-progress/S-006-zeta.md ]] || { echo "sprint file moved on a failed claims check"; exit 1; }
bash "$R/scripts/sprint/lock.sh" continue land-S-006-zeta >/dev/null || { echo "lock not kept after exit 6"; exit 1; }
# the audited escape lands it and records why, in the file
set +e; out=$(bash "$MS" land S-006-zeta --allow-outside-claims "generated fixture, no other sprint touches it" 2>&1); code=$?; set -e
[[ $code -eq 4 ]] || { echo "expected land exit 4 with --allow-outside-claims, got $code:"; echo "$out"; exit 1; }
grep -q '^- [0-9-]\{10\} landed outside claims — generated fixture, no other sprint touches it: src/stray.txt' docs/sprints/done/0000-0099/S-006-zeta.md ||
  { echo "outside-claims reason not recorded in Deviations:"; sed -n '/### Deviations/,/### Deferred/p' docs/sprints/done/0000-0099/S-006-zeta.md; exit 1; }
bash "$MS" finish S-006-zeta --no-push >/dev/null

# --- 7. prefix + token claims cover what they should; an unclaimed sprint only warns ---
node -e '
const fs=require("fs"),f=process.argv[1];const j=JSON.parse(fs.readFileSync(f,"utf8"));
j.tokens={deps:["package.json","lock.yaml"]};fs.writeFileSync(f,JSON.stringify(j));' scripts/sprint/claims-tokens.json
sprint_file S-007 eta complete | sed 's#^  - src/eta.txt#  - src/eta/**\n  - deps\n  - scripts/sprint/gate.sh#' >docs/sprints/in-progress/S-007-eta.md
sprint_file S-008 theta complete | sed '/^touches:/,/^---/{/^  - /d;s/^touches:.*/touches: []/;}' >docs/sprints/in-progress/S-008-theta.md
grep -q '^touches: \[\]' docs/sprints/in-progress/S-008-theta.md || { echo "fixture: S-008 should have empty touches"; exit 1; }
git add -A && git commit -qm "start S-007 + S-008 + tokens"
E="$R/.claude/worktrees/S-007-eta"
git worktree add -q "$E" -b S-007-eta main
mkdir -p "$E/src/eta/deep" "$E/scripts/sprint"
echo e >"$E/src/eta/deep/x.txt"; echo '{}' >"$E/package.json"; echo "# gate" >"$E/scripts/sprint/gate.sh"
git -C "$E" add -A && git -C "$E" commit -qm "S-007: eta under a prefix claim, a token claim, and the gate"
prep S-007-eta
set +e; out=$(bash "$MS" land S-007-eta 2>&1); code=$?; set -e
[[ $code -eq 4 ]] || { echo "prefix/token-claimed paths should land (exit 4), got $code:"; echo "$out"; exit 1; }
echo "$out" | grep -q 'GATE-SENSITIVE' && echo "$out" | grep -qx '  scripts/sprint/gate.sh' || { echo "a change to the commit gate was not flagged GATE-SENSITIVE:"; echo "$out"; exit 1; }
bash "$MS" finish S-007-eta --no-push >/dev/null
T8="$R/.claude/worktrees/S-008-theta"
git worktree add -q "$T8" -b S-008-theta main
mkdir -p "$T8/src"; echo t >"$T8/src/anything.txt"
git -C "$T8" add -A && git -C "$T8" commit -qm "S-008: unclaimed sprint"
prep S-008-theta
set +e; out=$(bash "$MS" land S-008-theta 2>&1); code=$?; set -e
[[ $code -eq 4 ]] || { echo "a sprint with no touches cannot be verified and must still land (exit 4), got $code:"; echo "$out"; exit 1; }
echo "$out" | grep -q 'WARNING: claims not checked — NO-CLAIMS: S-008' || { echo "no warning for an unverifiable (unclaimed) sprint:"; echo "$out"; exit 1; }
echo "$out" | grep -q 'GATE-SENSITIVE' && { echo "GATE-SENSITIVE fired with nothing sensitive changed:"; echo "$out"; exit 1; }
bash "$MS" finish S-008-theta --no-push >/dev/null

echo "merge-sprint land: all checks passed"
