# Starting the sprints and launching their runs (worktree mode, Steps 3 and 4)

Read this when `wave.mjs start` stops or fails, when you need the arguments of a `sprint-flow` run or what a run does inside, or when you need the rule for how subagents work in a worktree. Step, section and checkpoint names (Step 5, "Push policy", P3, T6 …) are the ones listed in the map at the end of `docs/sprints/ORCHESTRATION.md`; this file holds the detail for the ones named in its title.

## Worktree mode: path-scoped (verified)

Subagents operate **entirely through `git -C <worktree>` and absolute paths** — they do
**not** call `EnterWorktree`/`ExitWorktree`. This avoids any reliance on session-global
worktree state across concurrent subagents and rests only on per-subagent Bash isolation +
git's own worktree concurrency safety (both confirmed: concurrent subagents each created a
worktree, committed, and saw no `index.lock`/ref contention, with no `cd` leakage between them).

A subagent works in its worktree by either `cd`-ing into it within its own Bash calls (its cwd
is private to that subagent) or prefixing every command with `git -C <path>` / using absolute
paths for file edits. Either is fine; never use `EnterWorktree`.

## Step 3 — Start each sprint + create its worktree (orchestrator, serialized)

> **Driver.** `wave.mjs start [S-A …] [--install "<cmd>"] [--stale-ok] [--no-push]` runs this for each member that is not yet started, one at a time: 3.1's staleness re-check, `start.sh S-NNN --wave W-<id> --no-push` (with `--wait 900` when another wave is live), `git worktree add`, `worktree-link.sh setup`, the install command when `--install` is given and the project is in install mode, and the ledger line; then checkpoint P2. It refuses while the planning worktree still exists (2f removes it). It holds back a member whose brief cites a path a sprint landed since the deepen commit (3.1 hit) and stops: re-dispatch a verify-only `sprint-planner` for it, then `wave.mjs start S-NNN --stale-ok`. It does not run the dependency check (the wave was computed over dependencies at `open`; `start.sh` re-checks claims and is authoritative) and does not show the wave brief. Exit 2 from `start.sh` is passed through: stop and ask the user, never start the sprint by hand.
> Safe to re-run: it skips every step already done. If it exits 1 it names the failed step and the command to resume; to continue by hand, do the numbered steps below from the failed one.


For each remaining member, in the primary checkout:

1. **Staleness re-check (cheap, mechanical — matters when other waves are landing).** List
   sprints landed since this wave's deepen commit:
   `git log --oneline --diff-filter=A <deepen-sha>..HEAD -- docs/sprints/done/`. Empty →
   proceed. Non-empty → grep this member's sprint-file body for paths matched by the landed
   sprints' `touches:`; an intersection means the brief's read-only premises (`Reference:`/
   `Interface:` citations) may cite moved code — re-dispatch a `sprint-planner` for that
   member first (verify-only; the executor's verify-the-brief step remains the backstop).
2. Dependency check → `claims.mjs check --sprint S-NNN` (stop/ask on overlap) →
   `start.sh S-NNN --wave W-<id> --no-push` **without `--touches`** (the file's manifest was
   verified in Step 2; the start commit lands on `main` under the lock; when another wave is
   live, add `--wait 900`) → `git worktree add .claude/worktrees/S-NNN-… -b S-NNN-… main`
   (from the post-start main tip; **no EnterWorktree**) →
   `bash scripts/sprint/worktree-link.sh setup <worktree>` (env files; links in link mode) →
   in install mode only, install deps with `{{PACKAGE_MANAGER}}` (PROTOCOL "Worktree
   toolchain").

These run one-at-a-time: `start.sh` serializes on the lock anyway (each start is a fast
commit, so brief contention). PROTOCOL Phase 1's doc validation and tradeoff questions are
already covered by Step 2 (doc drift recorded as `[plan]` lines in each file's `## Execution
Notes` — a pre-1.17 file's `<!-- PLAN NOTES -->` block; decisions in
Pre-Sprint Decisions).

After the **last** member's start: **checkpoint P2** —
`bash scripts/sprint/push-main.sh --expect <the wave's sprint ids>` (ledger-only; the HEAD
commit carries `[skip ci]`, so this triggers no CI; exit 2 means another session's code sits on
local `main` — leave it for its owner and continue, the ledger rides your P3).

## Step 4 — Launch one `sprint-flow` run per sprint

> **Driver.** `wave.mjs start` ends by printing one `sprint-flow` args line per started member (waveId, repoRoot, ledgerDir, mode, autonomy from `wave-plan.md`, and the sprint's id, worktree, risk and tier, and `kind: spike` when the sprint's frontmatter has it); add `routing:` — the parsed `scripts/sprint/routing.json` — and launch them all in one message. Showing the user the wave brief first, and launching, are yours. As each run returns, record it with `wave.mjs record` (see run-returns.md).


Before launching, show the user the **wave brief**: one short table, a row per sprint (id,
what it builds in a clause, anything it may need the user for), and a sentence on the wave as
a whole. They switch between sessions and repos, and this is what re-orients them; it takes
the place of a start brief per sprint (`sprint-file-guide.md` §Start and close briefs). While
the runs are going there is nothing to add beyond what wave-progress.md already records.

Launch **one `sprint-flow` workflow run per started sprint, all in a single message**.
Each run is independent and notifies you separately when it ends — a sprint that finishes
early is yours to land (Step 5) while its neighbours are still executing. Do not wait for
the slowest sprint.

```
Workflow({ name: "sprint-flow", args: {
  waveId: "W-<id>", repoRoot: "<abs repo root>",
  ledgerDir: "<abs repo root>/.claude/sprint-orchestration/W-<id>/",
  mode: "wave", autonomy: "<gated | interactive>",
  sprint: { id: "S-NNN", worktree: "<abs worktree path>",
            risk: "<low | high>",                                     // from the sprint's frontmatter
            tier: "<routine | standard | complex | critical>",       // from the sprint's frontmatter
            kind: "spike" },                  // only when the frontmatter has `kind: spike`; leave the key out otherwise
  routing: <the parsed contents of scripts/sprint/routing.json>
} })
```

`tier` picks the rung of `routing.json` the sprint starts on — model **and** effort for
its executor and for its reviewers. A missing or unknown tier runs as `standard`.

**File-based handoff:** the run is given the sprint id and worktree — the sprint file *is*
the brief; never paste a sprint's contents into `args`.

Inside a run (the script is `.claude/workflows/sprint-flow.js`; you do none of this by
hand):

1. **Execute** — a `sprint-executor` on the model and effort routing.json gives the
   sprint's `tier:`.
   A **BLOCKED** executor is answered by the `arbiter` (a taste question: by the `decider`,
   see "The decider" in run-returns.md) and a fresh executor continues from the branch; an **ESCALATE** moves the sprint to the next tier in `routing.escalation`;
   a dead executor is re-dispatched once. Its DONE is the **execute stage**: the record
   passes `close-check.mjs --awaiting-doc-sync` — the `Docs synced` / `New docs registered`
   / `ADR check` rows still unchecked.
2. **Doc-sync** — the `doc-sync` agent runs PROTOCOL Phase 3 Steps 2–3 over the branch
   diff and returns the doc edits it calls for and the three row annotations. The executor
   is dispatched again (**close stage**): it makes those edits on its branch (NEEDS_CLAIM
   for a doc outside its `touches:`), drafts an ADR if one is needed, ticks the three rows
   with the **real** outcomes and passes the full `close-check.mjs`. A row is never ticked
   `pending` (close-check refuses it) and never by you: doc-sync used to run at land, which
   left executors only "pending" to write — that is why it runs here now.
3. **Review** — independent of the author by construction: one `reviewer` over the branch
   diff, or three focused lenses (correctness, security and data, tests) when the sprint
   is `risk: high`. A `kind: spike` sprint (a measurement sprint) gets ONE `spike` lens
   whatever its `risk:`, never the three — it checks that the question is answered, the
   method sound, every quoted number reproducible from a committed command, and
   production behaviour unchanged (`review-calibration.md`, "Spike review"); the run reads
   `kind` from `sprint.kind`, which is why the args above carry it. Reviewers run on the reviewer setting of the tier the sprint
   **finished** on — never weaker than the executor that did the work; the one exception
   is the tests lens, which runs on routing.json's `reviewer_lens.tests` on every tier
   below `critical`. The executor
   neither spawns nor briefs them.
4. **Verify** — each Critical finding goes to a `finding-verifier` of its own, told to
   refute it; the Important findings of the round go together to one verifier, at most 6
   to a verifier, which returns a verdict per finding and judges each on its own
   evidence. Refuted findings are dropped and recorded as such. A finding the reviewer
   tagged `pre_existing` (lines this diff did not add or change) is not sent: it is
   information — it never blocks, takes no fix round and is recorded as `pre-existing`. (The
   runner has already cleared the tag on any finding that cites a line the diff added or
   changed, so what reaches you tagged cites only untouched code.)
5. **Fix** — the executor fixes what survived, re-gates and commits; verifiers re-check
   the fixes (a Critical alone, Important findings in groups of at most 6) against the fix commits only (`git diff <reviewed_head>..HEAD`, the commit the
   review returned) — reviewed code the fix did not touch is not re-opened, since
   re-reading it spends fix rounds on things the sprint did not cause. At most two rounds.
   A finding the executor disputes goes to the arbiter. Any later reviewer pass (a
   re-launch, or one you dispatch by hand) is run with `--since <reviewed_head>` and
   `--prior-findings <file>` (the earlier findings and their dispositions, so settled ones
   are not raised again) — `review-calibration.md`, "Bounded re-review".
