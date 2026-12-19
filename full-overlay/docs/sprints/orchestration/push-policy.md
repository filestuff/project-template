# Push policy

Read this before any code-bearing push or deploy question, when `push-main.sh`, `ledger-push.sh` or a lifecycle script exits 2 or 3 over a push, or when abandoning or pausing a wave. Step, section and checkpoint names (Step 5, "Push policy", P3, T6 …) are the ones listed in the map at the end of `docs/sprints/ORCHESTRATION.md`; this file holds the detail for the ones named in its title.

A 5-sprint wave running the solo lifecycle scripts unmodified would push to `origin` on every
transaction — reserve, deepen, decisions, N starts, N finishes — roughly 13 pushes, each firing
downstream CI. Waves instead **defer** pushes and settle them at three checkpoints: **during a
wave, every main-mutating script gets `--no-push`; only `scripts/sprint/push-main.sh` pushes.**

`merge-sprint.sh finish` never pushes, in any mode (`--no-push` is accepted there as a no-op).
Local `main` is shared by every session in the checkout, so a push from `finish` could carry
another session's held completions past their deploy gate. The only code-bearing pusher is
`push-main.sh --expect <your sprint ids>`: it refuses (exit 2) a range carrying another
sprint's non-doc commits. The ledger scripts push only through `ledger-push.sh` (below).

- **P1 (wave start).** `reserve-wave.sh` is the sole exception to the no-push rule above — it
  keeps its push as the wave's origin-sync point, backing up the roster. Its commit carries
  `[skip ci]`, so it costs zero CI. The push goes through `ledger-push.sh` and is **ledger-only
  or nothing**: if local `main` already carries unpushed commits touching paths outside
  `docs/`/`.claude/` — typically another session's completions awaiting their own deploy
  gate — it pushes nothing, keeps the reservation commit local (already visible to every
  session sharing this checkout), prints the code-bearing commits and the
  `push-main.sh --expect <their ids>` command their owner settles with, and exits **3**.
  Exit 3 is not a failure of the reservation: read the printed `wave id:`/`pre_wave_sha:` and
  proceed; the reservation rides out with the owner's (or your P3) push.
- **P2 (after the last `start.sh --no-push`).** Run `push-main.sh --expect <the wave's sprint
  ids>` — a ledger-only backup push, zero CI (HEAD is a `[skip ci]` start commit). `--expect`
  makes it refuse rather than carry another session's code out with your bookkeeping.
- **P3 (wave end, mandatory).** After the last `merge-sprint.sh finish <branch>` and any
  `reserve-wave.sh --release`, ask the deploy-gate question (below), then run
  `push-main.sh --expect <the wave's sprint ids>` — the single CI-triggering push of the wave. PROTOCOL Phase 3 Step 6's
  "verify CI green" check runs exactly once here, against this push, covering every sprint
  in the wave.

**Deploy confirmation gate.** A code-bearing push to `main` is a production deploy on any
platform that auto-deploys the default branch (Railway, Vercel, Netlify, Render…). Never
run a code-bearing `push-main.sh` silently — ask first (AskUserQuestion):

- **Push now (deploy)** — run `push-main.sh --expect <ids>`, then verify CI green
  (`verify-ci.sh`, PROTOCOL Phase 3 Step 6). *(recommended)*
- **Hold** — keep commits local; the board's unpushed-ledger check surfaces the held state,
  and the catch-up path is `push-main.sh --expect <ids>` (CI verification rides with the
  eventual push).

The gate applies to code-bearing pushes only: solo `finish`, wave P3, and train checkpoints
(per the T1 policy, in train.md). Ledger-only `[skip ci]` pushes (P1/P2, start, reserve, unstart,
claim) stay automatic — gating bookkeeping would make the workflow unusable — but automatic
is not unconditional: the four ledger scripts push only through `ledger-push.sh`, which
refuses any range that is not ledger-only, so bookkeeping can never carry code past its gate.
Two platform caveats
to note in project docs: commit-marker handling is platform-dependent (Railway honors
`[skip ci]`; Vercel needs its own Ignored Build Step), so configure the platform to ignore
`docs/` + `.claude/` watch paths if ledger-only pushes trigger redeploys; and `push-main.sh`
deliberately *forces* CI on code-bearing ranges whose HEAD carries a skip marker.

**The `[skip ci]` convention:** ledger-only lifecycle commits (start, unstart, claim expansions,
deepen, decisions, reservations, drops, releases) carry a trailing ` [skip ci]`, stamped by the
scripts themselves. The marker is safe only because `ledger-push.sh` never lets such a HEAD ride
out over code. The `sprint: complete` commit written by
`merge-sprint.sh finish` deliberately does **not** — it is the HEAD of a code-bearing push, and a
skip marker there would skip CI for landed code.

**`push-main.sh [--wait <secs>] [--expect <csv>] [--allow-foreign] [--self-test]` contract:**
acquires the sprint-main lock (label `push-main`); fetches `origin` and refuses with a hard error
if the remote has diverged (it never auto-rebases the ledger); exits 0 ("nothing to push") when
local `main` already matches `origin`. Then it **classifies the about-to-be-pushed range before
pushing**: commits are grouped by the sprint id in their subject (`S-NNN: …`,
`<type>(S-NNN): …` / `<type>(S-NNN)!: …`, `sprint: <verb> S-NNN …`; anything else is
`(unattributed)`) and each group is printed as doc-only (`docs/`, `.claude/`) or code. With
`--expect <csv>` (the sprint ids the caller owns), any code group not in the list is FOREIGN and
the script **refuses (exit 2)** — nothing pushed, no commit added — printing the
`--allow-foreign` re-run command; use it only after the user confirms the foreign code may ship.
Without `--expect` it classifies and pushes (no refusal) — always pass it from the workflow.
Next it guards a `[skip ci]` HEAD: if the HEAD commit carries a skip marker but the range touches
paths outside `docs/` and `.claude/`, it adds an empty, unmarked
`ci: run checks for wave push (<range>)` commit **on `main`** (built with `commit-tree` +
`update-ref`, so it never lands on whatever branch happens to be checked out) so code pushes
still trigger CI. Then it pushes and, for a code-bearing push, prints the exact CI check to run:
`scripts/sprint/verify-ci.sh <new sha> --base <old origin sha>` (PROTOCOL Phase 3 Step 6).
`--self-test` runs scratch-repo cases and never touches the real lock, `origin`, or `git push`.

**`ledger-push.sh <root> <branch> [--self-test]` contract:** the one push path for
`start.sh`, `unstart.sh`, `reserve-wave.sh` and `claims.mjs add` (each skips it under
`--no-push`). Called while the caller already holds the sprint-main lock — it never touches
`lock.sh`. Fetches `origin`; exits 0 when there is nothing to push (a missing remote branch is
fine — first push); exits 1 on an unreachable origin, a diverged remote or a failed push; and
otherwise inspects **every commit** in `origin/<branch>..<branch>` (merges diffed against their
first parent, so a land merge's code counts): all paths under `docs/`/`.claude/` → push;
anything else → push nothing, list the code-bearing commits, print
`push-main.sh --expect <the sprint ids found in their subjects>`, exit **3**. Each caller still
prints its normal summary on 3 and then exits 3 ("committed locally, push withheld") — distinct
from 2 ("rolled back, nothing committed"). History is linear, so the caller's own ledger commit
cannot be pushed alone; refusing is the only safe option. `--self-test` runs scratch-repo cases
against a bare origin plus a read-only sentinel that fails if any script in `scripts/sprint/`
other than `push-main.sh` and `ledger-push.sh` contains a raw `push origin`.

On a long-running (multi-hour) wave, the orchestrator **may** run `push-main.sh` after any
individual sprint's finish for backup, at the cost of one CI cycle per extra push — a deliberate
tradeoff, not a violation of the checkpoint schedule.

**Abandoning or pausing a wave:** always **settle** the push before walking away — run
`bash scripts/sprint/push-main.sh --expect <your sprint ids>` (asking the deploy-gate question
if the range carries code; exit 2 means another session's code is on local `main` — that is its
owner's to settle, not yours), or record an explicit user *hold* decision. A user-confirmed hold is a deliberate,
board-visible state; what must never happen is local `main` left silently ahead of `origin`
with nobody having decided that. Applies equally to abandonment (Failure handling) and to
any pause longer than a session (e.g. a decision round parked overnight).

Solo (non-wave) `/sprint start` keeps its push-per-transaction (ledger-only, `[skip ci]`).
Solo `/sprint done` runs `finish` (which never pushes) and settles its code-bearing push
through the same deploy gate: ask, then `push-main.sh --expect S-NNN`.
