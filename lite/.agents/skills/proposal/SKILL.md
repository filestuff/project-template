---
name: proposal
description: >
  Turn an idea into a decision-ready proposal (RFC) in docs/proposals/ — the SPEC step
  before /plan. Use when asked to "explore an idea", "draft a spec/proposal/RFC",
  "should we build X", or when a feature request arrives with no design document yet.
  Also decides stage gates of active multi-stage proposals ("decide the gate for
  proposal NNN") and converts an older proposal to the current format on request
  ("/proposal NNN restructure"). Skips itself when a proposal already exists.
---

# Proposal Skill

Produces `docs/proposals/NNN-kebab-case-title.md` shaped by `docs/proposals/PROPOSAL_TEMPLATE.md`. The proposal is the input to `/plan <NNN>`; the chosen direction later becomes an ADR.

## The document (these four rules govern every step)

1. **State lives in the header.** `status`, `rigor`, `created`, `closed`, a one-line `status_note`, and `supersedes` / `superseded_by` / `blocked_by`. Never write a status paragraph; reasoning behind a status is a Decisions entry.
2. **The body is current truth.** When something changes after acceptance, edit the section to say what is true NOW and add a `D-n` line to `## Decisions`. Never append an "Amended <date>" block.
3. **History is append-only and lives apart.** Review, plan and gate records go in `docs/proposals/NNN-title/record.md` when that folder exists, otherwise at the end of the proposal. The folder is created for staged and critical proposals.
4. **Only the next stage is specified.** Later stages are rows in the `## Status` table until the gate before them is decided.

## Boundaries

In scope: exploring a problem and alternatives BEFORE commitment. Out of scope: deliverables, file lists, acceptance criteria (`/plan`), recording the final decision (`/adr`), and plan execution. Trivial decision-free changes return `"no proposal needed — [reason]"`.

## Question protocol (all steps)

Every decision the user must make routes through `ask_question` — one decision per call, 2–4 concrete options, recommended first, highest-ambiguity first. Questions carrying a real trade-off name the stakes in one line and give each option a one-line consequence. With 5+ real options, split independent items sequentially or narrow mutually exclusive options in two rounds.

## Autonomy (`docs/DECISION_POLICY.md`)

A proposal's **direction** and **scope appetite** are always reserved (Steps 1.5 and 3 always ask). Everything else defaults to **interactive**. When the user asks for **gated** mode, decide mechanical and taste calls per `docs/DECISION_POLICY.md`, skip Step 5, and present ONE approval gate after Step 6. Every decision is written into `## Decisions` as a numbered `D-n` line.

## Entry gates — pick exactly one

1. **Idea only** (no document exists): run the method below.
2. **Finished plan/spec handed in**: ask via `ask_question` whether to file it as `docs/proposals/NNN-*.md` and continue to `/plan <NNN>`, or go straight to `/plan <path>`.
3. **Proposal already exists** (`docs/proposals/*.md`): point to it and offer `/plan <NNN>`. Exception — **gate due**: if `status: active` and a stage is `delivered …` with no `gate:` decision, run the Gate flow (unless it is the LAST stage, where you run the success signal check in `docs/sprints/PROTOCOL.md` Step 3.6 and, only if it passes, mark the proposal `delivered` and commit). `/proposal NNN restructure` runs the Restructure flow. A proposal whose next stage is still a sketch (routed here by `/plan`) runs the Gate flow's step 5 alone.

## Method (gate 1)

### Step 0 — Ground in code before asking anything
Explore the codebase BEFORE the first question. Cite findings as `file:line`. When spanning several modules, dispatch 1–3 parallel `research` subagents via `invoke_subagent` (each returning conclusions with `file:line` evidence). Also read `docs/decisions/` (ADRs), newest 20 entries of `docs/sprints/PLANNING_LEARNINGS.md` (if present), and `docs/TODOS.md`, and record what you consulted on `Prior decisions consulted:`.

### Step 1 — Premise interrogation
Answer the five anchors (Who, What IS happening now verified in code, What should happen instead, Why now, Observable success signal) and challenge the premise ("what happens if we do nothing?"). Quantify claims or mark `"unknown — measure by [method]"`.

### Step 1.5 — Scope appetite
One `ask_question` (minimal cut / complete version / staged), skipped if already stated.

### Step 1.6 — Rigor tier
Classify mechanically from Step 0 findings (`critical` / `standard` / `light`) and set header `rigor:`. State the tier and the one fact that set it.

### Step 2 — Scope lock
State non-goals early; route genuinely contested scope calls through `ask_question`.

### Step 2.5 — Landscape check
Use `search_web` for each new pattern/component introduced: framework built-ins, off-the-shelf options, known footguns. Fail-soft if search is unavailable.

### Step 3 — Alternatives with equal weight
Draft 2–3 genuinely different approaches with equal weight (including minimal-viable cut and, where low-cost, "do nothing").
- **Design it twice (`standard` and `critical` rigor)**: when adding a module, service, or data model, dispatch two `design-explorer` subagents in parallel via `invoke_subagent` (`TypeName: "design-explorer"`, Gemini 4 Neon / `pro`), one structurally different shape each, blind to each other. Include each explorer's `WEAKEST POINT` verbatim.
- **Production readiness**: fill required subsections for the rigor tier.
- Put the direction to the user via `ask_question` (recommended first); write the chosen approach as `## Direction` and log `D-1`. For staged directions, write `### Stage 1` only and keep later stages as sketches in `## Status`. The stage block carries three things the user approves with the proposal:
  - `Estimate: N–M sprints` — how many sprints the stage should take, spikes included, at 5–8 points each, derived from what the stage `Delivers`. `/plan` holds its cut to the upper bound; a recut or amend that passes it must say why in the Plan record.
  - Evidence items written as `<signal> — could change: <option>`. An item that could change no option decides nothing; cut it.
  - `Evidence cost:` — how many of the stage's estimated sprints exist only to produce gate evidence (a spike, a measurement tool the stage would not otherwise build); `0` when the gate session collects the evidence itself by running the named commands and reading landed Completion Logs. A nonzero cost also needs the tool named in `Delivers:`.
  - **Measure now, spike later**: if an Evidence item or the Estimate rests on a number you can get read-only right now (a baseline, a count), get it during drafting and cite it. A measurement that needs code that does not exist is a `kind: spike` sprint (one named question, a measurement, a decision) and counts in the Estimate and the Evidence cost. Never specify a spike for something a command run in the gate session answers.

### Step 4 — Self-review before showing the draft
Number and write `docs/proposals/{NNN}-{kebab-title}.md` (and `record.md` for staged/critical), rate 0–10 against the checklist (file under 400 lines, `## Summary` written last, all decisions in `## Decisions`, stage block has `Estimate:` and — unless last — `Evidence cost:`, each Evidence item tied to an option), and run:
```bash
node scripts/sprint/proposal-check.mjs docs/proposals/{NNN}-{kebab-title}.md
```
Fix until exit 0 and paste its SUMMARY line. The lint checks the `Estimate:` and `Evidence cost:` lines of any stage block that carries either; older stage blocks with neither pass unchanged.

### Step 5 — Draft review with the user
(Interactive mode; skipped in gated mode.) Present the draft and confirm via `ask_question`: **"Looks right — proceed to reviewer"** (recommended) / **"Needs changes"**.

### Step 6 — Cross-Provider Review Panel (Claude review, Gemini verification)

After confirmation, the proposal is reviewed by independent fresh-context reviewers — one per lens, in parallel, blind to each other and to this conversation; the panel's first lens runs on **Claude** (cross-provider), the rest on host Gemini, to spare the limited Claude quota (a quota limit retries, steps down, then falls back to the host; each result's `reviewed_by` says who ran it) — and every `blocker` / `major` finding is then checked by a host **Gemini** `finding-verifier` (adversarial cross-provider verification). `docs/proposals/review-lenses.md` defines the lenses and scoring scale:

| Rigor | Lenses |
|---|---|
| light | feasibility |
| standard | feasibility, architecture, scope |
| critical | feasibility, architecture, scope, operability, tests — plus security (auth, secrets, payments, trust boundary) and data (stored data or schema) when touched |

**Running it (primary path — `run_workflow`):**
```python
run_workflow(
  ScriptPath="<abs repo root>/.agents/workflows/design_review.py",
  Description="Cross-provider proposal design review",
  Args={
    "kind": "proposal",
    "artifact": "<abs path to proposal>",
    "repoRoot": "<abs repo root>",
    "lenses": ["feasibility", "architecture", "scope"],
  },
)
```
`design_review.py` invokes `node scripts/sprint/cross-review.mjs --role design-reviewer --host gemini --panel-index <n> --json` in parallel per lens (lens 0 runs **Claude Opus / High** via `claude -p`, with fallback to `agy -p --model claude-opus-5-5-high`) and pipelines each `blocker`/`major` finding into a host **Gemini** `finding-verifier` (`flash` / Gemini 4 Hydrogen).

**Fallback without `run_workflow`**: invoke `node <repo-root>/scripts/sprint/cross-review.mjs --role design-reviewer --host gemini --kind proposal --lens <lens> --panel-index <n> --artifact "<abs-path>" --repo-root "<abs-repo-root>" --json` per lens (or dispatch `.agents/agents/design-reviewer.md` via `invoke_subagent`), then dispatch one `finding-verifier` subagent (`TypeName: "finding-verifier"`) per `blocker` / `major` finding in parallel.

**The gate.** Passes iff no `blocker` survives verification AND every lens scored ≥ 7. Otherwise fix verified findings (mechanical directly; material changes back to user via `ask_question` after rounds), re-run only failing lenses (max 2 rounds). Surviving blockers after round 2 go to `## Open questions` and require explicit user decision via `ask_question` (never waved through).

**Record it.** Append dated round rows to `## Review record` (in `record.md` if folder exists, else end of proposal; one row per lens with `reviewed_by` — model, plus its reason when not the planned cross-provider model) ending with `REVIEW: PASS` or `REVIEW: OPEN — [n] finding(s) carried to Open questions`. Re-run `proposal-check.mjs` until exit 0. Fail-soft honestly: if cross-provider review cannot run, write `REVIEW: OPEN — panel could not run ([why])` — never a pass.

## Gate flow (staged proposals)

1. Run `node scripts/sprint/decisions.mjs --proposal NNN --since <plan-date>`, write back every `PENDING` line and any untagged sprint deviation that changed the proposal, then re-ground against landed `docs/sprints/done/` Completion Logs.
2. **Collect the evidence in this session**: run each command the Gate's Evidence spec names and read each landed Completion Log it points to, and write what each returned against its Evidence line. This is a step of the gate flow, never a sprint. If collecting needs code that does not exist, that code belonged in the stage's `Delivers:` line: say so, do not decide on a guess, and route to `/plan amend NNN "<gap>"`; decide the gate once it has landed.
3. Decide via `ask_question` using the stage's Gate spec verbatim with the gathered evidence quoted against it.
4. Update stage state (`gate: [choice] YYYY-MM-DD`, or `status: stopped`), add `D-n` to `## Decisions`, append to `## Gate record`.
5. Update body sections to current truth, elaborate the next stage's `### Stage` block (Delivers, `Estimate:`, assumption tested, Gate spec with options, Evidence items each tied to an option, and `Evidence cost:`), run `proposal-check.mjs` until exit 0.
6. Commit `docs: proposal {NNN} — stage {k} gate: [choice]` and offer `/plan {NNN}`.

## Restructure flow (`/proposal NNN restructure`)

Opt-in, one proposal at a time, two commits: (1) pure move of record sections to `docs/proposals/{NNN}-{kebab-title}/record.md`, then (2) reshape body to v1.18+ header/table/Decisions format, confirm via `ask_question`, run `proposal-check.mjs`, commit `docs: proposal {NNN} — restructure to v2`.

## Output

1. Number sequentially from `docs/proposals/*.md` (001 if none).
2. Write `docs/proposals/{NNN}-{kebab-title}.md` (and `record.md` for staged/critical) with zero placeholders or template HTML comments.
3. `node scripts/sprint/proposal-check.mjs <file>` must exit 0; commit `docs: proposal {NNN} — {title}`.
4. Always end by offering `/plan {NNN}`.
