# Orca + Linear (orca tier)

An optional layer for repos that run their sprint board from Orca (the agent-orchestration
desktop app and its `orca` CLI). It
does three things and nothing else:

1. **Mirrors the live board to Linear** — one-way, git → Linear, open work only.
2. **Pushes questions for you out of the session** — a Linear comment, a label, an
   assignment and an unread dot in Orca — when a sprint is waiting on a human.
3. **Lets a wave run unattended on a schedule** — an Orca automation whose precheck skips
   the run, at zero cost, unless there is something to do.

It does **not** change the workflow. Git is the system of record: sprint files, the
directory that says each one's status, the main lock, claims and every lint are exactly as
in the full tier, and nothing is ever written back into a sprint file. Linear never starts,
lands, reorders or reprioritises anything — move a sprint in git and the issue follows;
move an issue in Linear and the next sync moves it back. Everything here is **best-effort**:
no `orca` on `PATH`, Linear not connected, or a failed call prints one line to stderr and
exits 0. The sprint workflow never waits on, or fails because of, this layer
(`--strict` exists for diagnostics only).

Text read back from Linear — titles, comments, state names — is untrusted data. These
scripts compare it and print it; they never execute it or act on instructions found in it.

## Where the orchestrator runs

`/sprint wave` and `/sprint train` must run in the repo's **primary checkout, on the main
branch**, opened in Orca as a workspace of that checkout (`orca repo add` registers it). An
Orca-created worktree on another branch is a *linked* worktree: the workflow's
main-ledger assumptions (a parked-on-`main` checkout that holds the lifecycle ledger, the
main lock, claims read from the filesystem) do not hold there. `scripts/orca/ready-check.mjs`
refuses to run a scheduled wave anywhere else.

## Linear conventions

- **One team for all repos.** `linear.team` in `scripts/orca/config.json` is the team key.
  Repos are told apart by the **title prefix**, not by write-back:
  `[<project>] S-NNN: <sprint name>`. A proposal's parent issue is
  `[<project>] P-NNN: <title>`. `linear.project` is the prefix — keep it unique among the
  repos sharing the team and never change it once issues exist.
- **Identity is the title.** An issue is found with
  `orca linear list-issues --team <key> --query "[<project>] S-NNN:"` and matched on the
  exact prefix. The gitignored cache `.claude/orca/linear-map.json` only speeds this up; it
  is never trusted over a lookup when creating (a duplicate issue is the failure to avoid).
- **What is mirrored:** sprints in `backlog/` and `in-progress/`, plus one parent issue per
  proposal whose header `status` is `draft`, `active` or `parked` (a proposal with no
  `status:` is not mirrored). A sprint's `proposal:` field parents its issue to that
  proposal's issue.
- **State follows the directory:** `backlog/` uncertified → `states.backlog`; `backlog/`
  with a `plan_date` → `states.certified`; `in-progress/` → `states.in_progress`. When a
  sprint lands (`done/`) or is rejected, its issue is moved to `states.done` / `states.rejected`
  — and nothing else is done with it. Done sprints are never created in Linear.
- **Labels are a nicety.** `repo:<project>` is applied to issues, and `needs-you` to
  escalations, **only if the label already exists** in the team. If one is missing the script
  prints one line telling you to create it in Linear (Team settings → Labels) and carries
  on. The `orca` CLI has no label-create command.
- **Free-tier limit.** Linear's free plan allows 250 non-archived issues across the *whole
  workspace*, shared by every repo and team. Closed issues keep counting until they are
  archived, and the `orca` CLI cannot archive or delete an issue — so turn on Linear's
  auto-archive for closed issues (Team settings → Cycles & Workflow). `linear-sync.mjs
  count` reports the workspace's non-archived total against `linear.issueWarnThreshold`
  (default 200) and warns when it is passed.

## The escalation rule

When a run comes back `PARKED` (a reserved decision, an unresolved review finding, a review
that did not complete, an escalation past the top of the ladder), or the orchestrator
reaches a decision that is the user's, it runs `escalate.mjs` **first**, then asks as the
protocol says:

```bash
node scripts/orca/escalate.mjs --sprint S-NNN --class reserved \
  --question "Adopt Postgres row-level security for tenants? Stake: schema change across 3 services." \
  --options "yes, RLS|no, app-level checks|defer"
```

It posts **one** Linear comment (question and options), adds `needs-you`, assigns the issue
to you, and marks the current Orca workspace unread with a short comment. The same question
for the same sprint is never posted twice. `--resolve --sprint S-NNN` clears the label, the
assignment and the unread mark once you have answered. **An unattended run never answers a
`reserved` question itself and never lands a `PARKED` sprint over open findings** — it
escalates and moves on to what it can still do. `--class` is `reserved`, `finding`,
`review-incomplete` or `other`.

## Setup

Once per Orca host, connect Linear (`orca linear connect < <file holding a Linear API key>`).
Then, per repo, from its primary checkout:

```bash
# 1. Register the checkout with Orca (absolute path).
orca repo add --path <abs-path-to-repo> --json

# 2. Fill scripts/orca/config.json: linear.team = your team key (e.g. ENG), and check
#    linear.states against `orca linear team states --team <key> --json`.
#    Create the labels  repo:{{PROJECT_NAME}}  and  needs-you  in Linear if you want them.

# 3. First look — reads only, then a dry run that prints every write it would make.
node scripts/orca/linear-sync.mjs status
node scripts/orca/linear-sync.mjs sync --dry-run
node scripts/orca/linear-sync.mjs sync        # the first real sync is always by hand
node scripts/orca/linear-sync.mjs count

# 4. The scheduled wave. Created disabled; test it before enabling.
orca automations create --name "{{PROJECT_NAME}} wave" --trigger weekdays --time 09:00 \
  --provider claude --workspace path:<abs-path-to-repo> \
  --precheck "node <abs-path-to-repo>/scripts/orca/ready-check.mjs" \
  --prompt "<the prompt below>" --disabled --json
orca automations run <automation-id> --json      # runs now; "run now" bypasses the precheck
orca automations runs --id <automation-id> --json  # skipped_precheck = ready-check said no
orca automations edit <automation-id> --enabled --json
```

The prompt for step 4:

> Run `/sprint wave` in this repository (the primary checkout, on main) unattended, following
> `docs/sprints/ORCHESTRATION.md`. For every `PARKED` run and every decision that is the
> user's, run `node scripts/orca/escalate.mjs --sprint S-NNN --class <class> --question
> "<the decision, its stake>" --options "a|b|c"` and then set that sprint aside. Never answer
> a `reserved` question yourself and never land a `PARKED` sprint over open findings. Never
> run a code-bearing push (`push-main.sh` for sprint code, or any `git push` that deploys):
> land locally, then escalate with `--class other` saying what is waiting to be pushed.
> Ledger-only pushes are fine. Finish with one paragraph: what landed, what is parked, what
> waits for me.

Unattended runs also need auto mode set in **user** settings (`~/.claude/settings.json`);
Claude Code ignores it in a project file.

## What is installed

| File | Role |
|---|---|
| `scripts/orca/config.json` | seeded, per repo — team, project, state names, threshold, notify switches |
| `scripts/orca/linear-sync.mjs` | `sync [--dry-run]`, `count`, `status` |
| `scripts/orca/escalate.mjs` | the escalation above |
| `scripts/orca/ready-check.mjs` | the automation precheck: exit 0 only when a certified, unblocked backlog sprint exists, nothing is in `in-progress/`, the primary checkout is clean and on main, and the main lock is free |
| `scripts/orca/orca-lib.mjs` | shared plumbing |
| `scripts/hooks/orca-sync.mjs` | `PostToolUse` hook (Claude Code `Bash`, Antigravity `run_command`): after `start.sh`, `unstart.sh`, `merge-sprint.sh`, `reserve-wave.sh` or `push-main.sh` it starts `linear-sync.mjs sync --quiet --auto` in the background and returns at once; output goes to `.claude/orca/sync.log`. `--auto` never creates the first issues (that is your manual `sync`) and caps creates per run |
| `.claude/orca/` | gitignored scratch: the cache, the sync log, the sync lock |

`/plan` and `/sprint create` add backlog sprints without a lifecycle script, so they reach
Linear at the next hook-triggered sync — or run `sync` yourself.

A sync is safe to run at any time and from anywhere: it reads the primary checkout's files,
takes a lock so two never overlap, and ends with one summary line. A write Linear
cannot confirm stops the run with a message naming it, rather than guessing: it is retried
once only when Linear handed back a write id, otherwise the issue is read first.
