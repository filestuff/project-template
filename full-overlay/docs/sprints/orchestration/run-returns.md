# What a run returns, and the decider (Step 4)

Read this when a `sprint-flow` run returns anything but `READY_TO_LAND` (`PARKED`, `NEEDS_CLAIM`, `PLAN_GAP`, `DIED`), when a decider question reaches you, or when you need what a return's fields mean. Step, section and checkpoint names (Step 5, "Push policy", P3, T6 …) are the ones listed in the map at the end of `docs/sprints/ORCHESTRATION.md`; this file holds the detail for the ones named in its title.

## What a run returns

> **Driver.** `wave.mjs record <result.json>` takes a run's return (bare, or wrapped in `{result}` / `{output}` / a JSON string): it writes `W-<id>/S-NNN-result.json` and `W-<id>/S-NNN-review.md` (the outcome line, the `review_record` verbatim, every finding with its disposition — what the ledger rules below ask you to save the moment a return arrives), sets the sprint's line in `wave-progress.md`, stamps the `wait` mark for a `PARKED` return, prints a short summary (a question in full), and names the next step. It never acts on the status. `wave.mjs relaunch S-NNN --resume "<text>" | --resume-file <path>` prints the `sprint-flow` args for the re-launch (`sprint.tier` = the tier the last run returned, `assignedTier`, `attempt` = the run count + 1, `resume`, and `kind` for a `kind: spike` sprint) and sets the line back to `running`, stamping the `resume` mark. Both are safe to re-run; `--dry-run` changes nothing.


Every run ends with a `status`, the executor's `commits` / `gate` / `close_check` lines,
the `doc_sync` return (what you draft the main-owned semantic docs from — DOC_HEALTH rows
for a new doc, ROADMAP), the `review` summary, a `review_record` (the lines for the sprint's `### Review` section —
you paste them at land, Step 5), the arbiter `decisions` made along the way, the `decider` entries (one per taste question
the decider path handled), any `escalations`, the `tier` it finished on, and an `outcome` line (assigned and final tier,
runs, escalations, arbiter calls, fix rounds, findings — you write it into the done-file
at land; `tiers.mjs` calibrates the rubric on it; its `findings=<confirmed>/<raised>` leaves
out `pre_existing` findings, which are counted apart in `review.counts.pre_existing`). Act on the status; record one line per sprint in wave-progress.md.

| Status | Meaning | You |
|---|---|---|
| `READY_TO_LAND` | executed, reviewed, findings fixed or refuted | land it — Step 5 |
| `PARKED` | a decision that is the user's (`question.class: reserved`; or a taste question the decider handed back — `question.from: decider`, with its `kind` (reserved | disagreement | preference | review), `reason`, `referral_reason` and both `positions`), an unresolved review finding, a review that did not complete, or an escalation past the top of the ladder | put `question` to the user (AskUserQuestion, with its stake and options) — when `scripts/orca/escalate.mjs` exists, run it first (`--sprint S-NNN --class <question.class> --question … --options …`) so the workspace is flagged in Orca's sidebar, then ask in this session as before — then re-launch the sprint's run with `resume: "<the answer>"` |
| `NEEDS_CLAIM` | the sprint needs a file outside its `touches:` | `claims.mjs add S-NNN <path> --no-push` under the lock, then re-launch with `resume: "claim granted for <path> — mirror the touches: addition in your branch copy and proceed"`. Exit 2 from `claims.mjs add` = another sprint holds it: a real conflict — re-launch with `resume` telling the executor to do without the file, or sequence the sprints (re-cutting a seam is the user's call) |
| `PLAN_GAP` | the brief is wrong | Failure handling → PLAN_GAP, then re-launch |
| `DIED` | the executor died twice | read `git -C <worktree> log`; re-launch once, or surface it |

The `review` summary counts findings proven by execution (`verified.ran` against
`verified.read`), and each `review_record` line carries `[method: ran \`cmd\` → output]` or
`[method: read]`. At land, `close-check.mjs` prints an `EVIDENCE` line and one `UNPROVEN` line
per criterion the executor could not prove (`--json`: `unproven`, `evidence_levels`,
`failing_first`) — carry those into the wave close brief (Step 6); they are permitted, not
failures, but they are what the user is trusting on faith.

A re-launched run reads the branch first — committed work persists there — and continues.
Besides `resume`, pass it where the sprint stands on the ladder so an escalation is not
lost and the outcome stays true: `sprint.tier` = the `tier` the previous run **returned**,
`sprint.assignedTier` = the tier in the sprint's frontmatter, and `sprint.attempt` = the
run count (2 for the first re-launch). Confirm each `decisions` entry is in the
sprint file's Pre-Sprint Decisions (the executor was told to record it verbatim); collect
the taste ones for the list you show the user at the wave close (Step 6).

**Never auto-answer a `PARKED` question whose class is `reserved`,** in any autonomy mode,
and never land a `PARKED` sprint over its open findings without the user saying so —
landing unreviewed or over an open Critical is weakening a check
(`docs/DECISION_POLICY.md`).

A parked sprint stops only itself: every other run keeps executing and each finished one is
yours to land (Step 4: one independent run per sprint, no barrier) while the question waits
for the user. Nothing about the decider changes that — it runs inside a sprint's own run.

### The decider

`docs/DECISION_POLICY.md` ("The decider") is the rule; the code is
`scripts/sprint/decider.mjs`, and the run does this for a **BLOCKED** question, unless
`routing.json` has `decider.enabled: false` (then everything is as before 1.29.0):

1. The `arbiter` classifies it. Reserved → `PARKED` for the user, no model in between.
   Mechanical → decided as always. Taste → it runs `decider.mjs admit`. A `critical` tier or
   `risk: high` sprint is **not the decider's**: the run asks the arbiter again, without decider
   mode, and it rules and records the question exactly as before 1.29.0 (the user sees nothing
   new). Fewer than two options, or a wave past `decider.max_per_wave` calls, `PARKED` for the user.
2. Admitted → one `decider` call (`routing.json` `roles.decider`, default `fable`), which
   finishes through `decider.mjs settle`: a reserved verdict escalates and decides nothing; a
   low-confidence, hard-to-reverse or referred answer gets a second opinion from the other
   provider (`cross-review.mjs --role opinion`; a quota-limited one is skipped and recorded).
   It escalates, decides nothing and carries both positions when the decider **or** the second
   opinion refers it to the user (`referral: preference` — it turns on what the user wants;
   `review` — they should see it; a missing or invalid value counts as `review`), when the
   second opinion says reserved, or when it picks a different option.
3. `decided` → the record line (`(wave, taste, decider)`, ending `— by: model, confidence,
   second opinion`) is in the run's `decisions`, and the executor continues. Anything else →
   `PARKED` with `question.from: decider` and `question.kind` (`reserved`, `disagreement`,
   `preference` or `review`); put it to the user like any parked question, and **start the
   question text with the kind** ("Preference question: …", "Review requested: …",
   "Disagreement: …") so they know why it reached them. `escalate.mjs` first as always (it flags the workspace in
   Orca's sidebar; the question itself is asked in the session) (`--class reserved` for kind
   `reserved`, `other` for the rest — it needed no new class).

Every admit and settle is logged to `<ledger-dir>/decider.jsonl`. At the wave close (Step 6)
run `node scripts/sprint/decider.mjs summary --ledger-dir <ledger dir>` and put its
output in the summary you show the user: what the decider answered, what came to the user from it
(counted by kind) and what never reached it (those the arbiter ruled, as before, and those
that went straight to the user). `node scripts/sprint/decisions.mjs --decider decider` lists the
answers across the sprint files; each carries its own `undo:`.
