// sprint-flow — one started sprint, from execution to "ready to land".
// (A Workflow-tool script, not a Node module: top-level await and return. It must keep its
// .js extension — saved workflows are not discovered as .mjs.)
//
// The orchestrator launches ONE run per started sprint, all in one message. Each run
// notifies it separately when it ends, so a sprint that finishes early lands while its
// neighbours are still executing — there is no barrier across sprints.
//
// Inside a run, in order:
//   Execute  the `sprint-executor`, on the model AND effort routing.json gives the
//            sprint's tier (routine | standard | complex | critical — tier-rubric.md).
//            BLOCKED  → the `arbiter` decides (mechanical / taste) and a fresh executor
//                       continues from the branch with the answer; a reserved decision
//                       parks the sprint for the user. A taste question goes to ONE `decider`
//                       call after `decider.mjs admit` (routing.json `decider`; docs/sprints/
//                       orchestration/run-returns.md "The decider"); critical-tier and risk: high sprints
//                       keep the arbiter's own taste ruling; any other denial parks.
//            ESCALATE → the next tier in routing.escalation continues from the branch.
//            died     → one re-dispatch.
//            NEEDS_CLAIM / PLAN_GAP → returned: only the orchestrator may touch main.
//            The executor's DONE here is `stage: "execute"`: its record must pass
//            close-check.mjs --awaiting-doc-sync (guard.mjs's DONE gate enforces it) — every
//            rule except that the three doc-sync Close rows may still be unchecked.
//   Doc-sync the `doc-sync` agent runs PROTOCOL Phase 3 Steps 2–3 over the branch diff and
//            returns the doc edits it calls for and the three row annotations. The executor
//            is dispatched once more (`stage: "close"`) to make those edits on its branch,
//            tick `Docs synced` / `New docs registered` / `ADR check` with the REAL outcomes,
//            and pass the full close-check. Rows are never ticked "pending", and never by the
//            orchestrator — doc-sync no longer waits for land (docs/sprints/orchestration/landing.md).
//   Review   independent of the author, chosen here and not by the executor: one
//            `reviewer` always; three focused lenses when the sprint is `risk: high`; and ONE
//            `spike` lens, whatever the risk, when the sprint is `kind: spike` (a measurement
//            sprint — docs/sprints/review-calibration.md, "Spike review").
//            The reviewer's model and effort follow the tier the sprint FINISHED on —
//            a sprint that escalated is reviewed at the level that completed it.
//            Cross-provider quota is budgeted by cross-review.mjs: correctness / the single pass
//            always go cross-provider, security / tests only on a `critical` sprint (else the
//            host, fresh context), and a quota limit steps down then falls back to the host —
//            except on `critical` / `risk: high`, which park. `review_record` names who reviewed.
//   Verify   every Critical / Important finding is put to a `finding-verifier` told to refute
//            it: each Critical gets a verifier of its own; the Important findings of the round go
//            together, at most 6 to a verifier, which returns one verdict per finding and judges
//            each on its own evidence. A finding the verifier returns no verdict for is unverified.
//   Fix      the executor fixes what survived, re-gates, commits; verifiers re-check the fixes
//            (a Critical alone, Important findings in groups of at most 6) against the fix commits only (`git diff <reviewed_head>..HEAD`) — code the review
//            already covered is not re-opened. At most two rounds; anything still standing parks
//            the sprint. A finding tagged `pre_existing` (lines this diff did not add or change)
//            is recorded for information: never verified, fixed or blocking, and offered to
//            docs/TODOS.md at land.
//
// Agents spawned by a workflow cannot spawn children, which is why review, advice and
// escalation live in this script and not inside the executor. This script has no shell,
// clock or file access; it never runs lifecycle scripts — it returns, and the orchestrator
// lands (docs/sprints/orchestration/landing.md).
//
// Invoke as:
//   Workflow({ name: "sprint-flow", args: {
//     waveId: "W-…", repoRoot: "/abs/repo", ledgerDir: "/abs/repo/.claude/sprint-orchestration/W-…/",
//     mode: "wave" | "train", autonomy: "gated" | "interactive" | "unattended",
//     sprint: { id: "S-NNN", worktree: "/abs/repo/.claude/worktrees/S-NNN-…",
//               risk: "low" | "high",
//               kind: "spike",                // optional: frontmatter `kind:`; absent = an ordinary sprint
//               tier: "routine" | "standard" | "complex" | "critical",   // where to start
//               assignedTier: "standard",     // re-launch only: the frontmatter tier, when
//                                             //   `tier` is the rung the last run reached
//               attempt: 2,                   // re-launch only: 1-based run count
//               diffBase: "<sha>" },          // train mode only: the predecessor's boundary
//     routing: <contents of scripts/sprint/routing.json>,
//     resume: "claim granted for src/x.ts — mirror it in your branch copy and proceed"
//   } })                                      // resume: optional, when re-launching a parked sprint
//
// Returns { sprint, status, tier, tier_assigned, outcome, commits, gate, close_check,
//           doc_sync, review, review_record, decisions, escalations, decider, question,
//           needs_claim_paths, plan_gap, concerns }
//   decider: one entry per taste question the decider path handled — the wave close lists them
//   doc_sync: the doc-sync return (null if the run stopped before it) — the orchestrator
//           drafts the semantic docs (DOC_HEALTH rows, ROADMAP) from it; the sprint file's
//           Close rows already carry it, ticked by the executor
//   status: READY_TO_LAND | PARKED | NEEDS_CLAIM | PLAN_GAP | DIED
//   tier:   the tier the run ended on (pass it back as sprint.tier when re-launching)
//   outcome: one line for the done-file's `outcome:` frontmatter (tiers.mjs reads it)
export const meta = {
  name: 'sprint-flow',
  description: 'Run one started sprint: execute, arbitrate or escalate as needed, review independently, verify findings, fix',
  whenToUse: 'Launched by /sprint wave and /sprint train, one run per started sprint (docs/sprints/orchestration/start-and-launch.md Step 4)',
  phases: [
    { title: 'Execute', detail: 'sprint-executor on the routed tier; arbiter (and, for taste, the decider) on BLOCKED, next tier on ESCALATE' },
    { title: 'Doc-sync', detail: 'doc-sync pass over the branch; the executor applies its edits and ticks the Close rows' },
    { title: 'Review', detail: 'independent reviewer(s), chosen by risk (one spike lens for kind: spike)' },
    { title: 'Verify', detail: 'a finding-verifier per Critical finding; the Important findings together, at most 6 to a verifier' },
    { title: 'Fix', detail: 'executor fixes surviving findings; verifiers re-check the fixes (max 2 rounds)' },
  ],
}

const MAX_ARBITER_ROUNDS = 2
const MAX_FIX_ROUNDS = 2

const STATUS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['status', 'stage', 'sprint', 'worktree', 'commits', 'gate', 'close_check', 'concerns'],
  properties: {
    status: { enum: ['DONE', 'BLOCKED', 'NEEDS_CLAIM', 'PLAN_GAP', 'ESCALATE'] },
    stage: { enum: ['execute', 'close', 'fix'], description: 'the stage your prompt names — it decides how the DONE gate lints your record' },
    sprint: { type: 'string', description: 'your sprint id, S-NNN' },
    worktree: { type: 'string', description: 'the absolute worktree path you worked in' },
    commits: { type: 'array', items: { type: 'string' }, description: 'git log --oneline lines for your commits on the branch' },
    gate: { type: 'string', description: 'the literal last line of gate.sh output ("" if not run)' },
    close_check: { type: 'string', description: 'DONE: the SUMMARY line from close-check.mjs on the sprint file — with --awaiting-doc-sync in the execute stage, without it after ("" otherwise)' },
    concerns: { type: 'string', description: 'anything the orchestrator should know; "" if none' },
    question: {
      type: 'object',
      additionalProperties: false,
      required: ['question', 'context', 'options', 'default'],
      description: 'BLOCKED only',
      properties: {
        question: { type: 'string' },
        context: { type: 'string', description: 'file:line, what was tried' },
        options: { type: 'array', items: { type: 'string' } },
        default: { type: 'string', description: 'what you would do if forced to choose' },
      },
    },
    needs_claim_paths: { type: 'array', items: { type: 'string' }, description: 'NEEDS_CLAIM only: the unclaimed repo-relative paths' },
    plan_gap: { type: 'string', description: 'PLAN_GAP only: gaps + evidence + proposed correction (≤10 lines)' },
    escalation: {
      type: 'object',
      additionalProperties: false,
      required: ['reason', 'tried', 'state', 'next'],
      description: 'ESCALATE only: the handover for a stronger executor',
      properties: {
        reason: { enum: ['repeated-failure', 'beyond-capability', 'carve-out-uncertainty'] },
        tried: { type: 'string' },
        state: { type: 'string' },
        next: { type: 'string' },
      },
    },
    fixes: {
      type: 'array',
      description: 'review-fix rounds only: one entry per finding you were handed',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'disposition', 'detail'],
        properties: {
          id: { type: 'string', description: 'the finding id you were given, e.g. F1' },
          disposition: { enum: ['fixed', 'disputed'] },
          detail: { type: 'string', description: 'fixed: the commit sha; disputed: the evidence (file:line) that the finding is wrong' },
        },
      },
    },
  },
}

const ARBITER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['class', 'decision', 'principle', 'needs', 'needs_detail', 'record'],
  properties: {
    class: { enum: ['mechanical', 'taste', 'reserved'] },
    decision: { type: 'string', description: 'the chosen option as an instruction ("" when reserved)' },
    principle: { type: 'string' },
    rejected: { type: 'string' },
    undo: { type: 'string' },
    needs: { enum: ['none', 'claim', 'scope'], description: 'what acting on the decision requires' },
    needs_detail: { type: 'string', description: 'the path(s) to claim, or the scope change; "" for none' },
    record: { type: 'string', description: 'the record line in DECISION_POLICY grammar ("" when reserved)' },
    admission: { type: 'object', additionalProperties: true, description: 'decider mode, taste only: the JSON `decider.mjs admit` printed, verbatim' },
    ask_user: {
      type: 'object',
      additionalProperties: false,
      required: ['question', 'stake', 'options', 'recommended'],
      description: 'reserved only',
      properties: {
        question: { type: 'string' },
        stake: { type: 'string' },
        options: { type: 'array', items: { type: 'string' } },
        recommended: { type: 'string' },
      },
    },
  },
}

// decider.mjs settle's JSON, returned verbatim: the script decides outcome, record and second opinion.
const DECIDER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['outcome', 'settled_by', 'admission'],
  properties: {
    outcome: { enum: ['decided', 'escalate'] },
    settled_by: { type: 'string', description: 'decider.mjs — anything else is not a settled result' },
    admission: { type: 'string' },
    sprint: { type: 'string' },
    chosen: { type: 'string' },
    decision: { type: 'string' },
    confidence: { type: 'integer' },
    record: { type: 'string' },
    second_opinion: { type: 'object', additionalProperties: true },
    class: { enum: ['taste', 'reserved'] },
    kind: { enum: ['reserved', 'disagreement', 'preference', 'review'], description: 'why it reaches the user' },
    reason: { type: 'string' },
    referral_reason: { type: 'string' },
    referred_by: { type: 'string' },
    positions: { type: 'array', items: { type: 'object', additionalProperties: true } },
  },
}

const REVIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['findings', 'summary'],
  properties: {
    summary: { type: 'string', description: 'one sentence; "no material issues found" when clean' },
    reviewed_by: {
      type: 'object',
      additionalProperties: false,
      required: ['provider', 'model', 'via'],
      description: 'who actually ran the review — added by cross-review.mjs, returned verbatim; `reason` (budget | quota-step-down | quota-fallback | quota-preempt | quota-reserve) is present only when it was not the planned cross-provider model. The runner writes it only when it exits 0: without it the lens counts as not reviewed',
      properties: { provider: { type: 'string' }, model: { type: 'string' }, via: { type: 'string' }, reason: { type: 'string' } },
    },
    runner_error: {
      type: 'object',
      additionalProperties: false,
      required: ['exit', 'error'],
      description: 'ONLY when cross-review.mjs exited non-zero: its exit code, and the `error` (and `reason`, if any) from the JSON it wrote to stderr. The review did not run — findings is then [] and reviewed_by absent',
      properties: { exit: { type: 'integer' }, error: { type: 'string' }, reason: { type: 'string' } },
    },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['severity', 'confidence', 'location', 'quote', 'description', 'fix'],
        properties: {
          severity: { enum: ['Critical', 'Important', 'Minor'] },
          confidence: { type: 'integer', minimum: 1, maximum: 10 },
          location: { type: 'string', description: 'file:line' },
          quote: { type: 'string', description: 'the verbatim line(s) that motivate the finding' },
          description: { type: 'string' },
          fix: { type: 'string' },
          also_at: { type: 'array', items: { type: 'string' }, description: 'optional — file:line of every other place the same class of defect appears; one finding names the class' },
          pre_existing: { type: 'boolean', description: 'true when the finding is about lines this diff did not add or change; it is recorded for information and never blocks landing' },
          repro: {
            type: 'object',
            additionalProperties: false,
            required: ['command', 'expected'],
            description: 'optional — a cheap command that would demonstrate the claimed failure, and the output expected; the finding-verifier runs it',
            properties: { command: { type: 'string' }, expected: { type: 'string' } },
          },
        },
      },
    },
    reviewed_head: { type: 'string', description: 'the commit the review read — added by cross-review.mjs, returned verbatim; the fix re-check starts from it' },
  },
}

const DOCSYNC_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['docs_synced', 'new_docs_registered', 'adr_check', 'doc_edits', 'adr_needed', 'evidence'],
  properties: {
    docs_synced: { type: 'string', description: 'the `Docs synced` row annotation as it will read once doc_edits are applied: the docs updated, or "none: <reason>"' },
    new_docs_registered: { type: 'string', description: 'the `New docs registered` annotation: the DOC_HEALTH/PROTOCOL rows for a new doc, or "none: no new docs"' },
    adr_check: { type: 'string', description: 'the `ADR check` annotation: "ADR-NNN" once drafted, or "none: <reason>"' },
    doc_edits: {
      type: 'array',
      description: 'edits the diff calls for in tracked docs on the branch (never INDEX.md / ROADMAP.md / DOC_HEALTH.md — main owns those)',
      items: { type: 'object', additionalProperties: false, required: ['path', 'change'], properties: { path: { type: 'string' }, change: { type: 'string' } } },
    },
    adr_needed: { type: 'string', description: '"no", or the one-line decision an ADR must record' },
    evidence: { type: 'string', description: '"ok", or "gap: <criterion> — <what the citation actually shows>"' },
  },
}

// One verdict per finding handed to a verifier — a single Critical, or a batch of Important
// findings; `id` is the finding id the prompt gave (F1, F2, …).
const VERDICT_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'verdict', 'evidence', 'note'],
  properties: {
    id: { type: 'string', description: 'the finding id you were given, e.g. F2' },
    verdict: { enum: ['confirmed', 'refuted', 'downgrade-major', 'downgrade-minor', 'unverified'] },
    evidence: { type: 'string' },
    note: { type: 'string' },
    method: { enum: ['ran', 'read'], description: 'ran = the verifier executed a command in the worktree and the output decided it; read = decided by reading (no command could demonstrate it)' },
    command: { type: 'string', description: 'when method is ran: the command executed' },
    output: { type: 'string', description: 'when method is ran: the decisive output line' },
  },
}
const VERDICT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdicts'],
  properties: { verdicts: { type: 'array', description: 'exactly one verdict per finding id you were given', items: VERDICT_ITEM_SCHEMA } },
}

const RECHECK_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'resolved', 'evidence'],
  properties: {
    id: { type: 'string', description: 'the finding id you were given, e.g. F2' },
    resolved: { type: 'boolean', description: 'true iff the finding no longer holds at the branch HEAD' },
    evidence: { type: 'string', description: 'file:line "quoted text" at HEAD that decides it' },
  },
}
const RECHECK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['results'],
  properties: { results: { type: 'array', description: 'exactly one result per finding id you were given', items: RECHECK_ITEM_SCHEMA } },
}

// A Critical finding keeps a verifier of its own; the Important findings of a round go to one
// verifier together, in batches of at most this many.
const VERIFY_BATCH_MAX = 6

// ------------------------------------------------------------------ arguments
const { waveId, repoRoot, ledgerDir, sprint, routing, resume } = args
const mode = args.mode || 'wave'
const autonomy = args.autonomy || 'gated'
if (!sprint || !/^S-\d+$/.test(sprint.id || '') || !sprint.worktree) throw new Error('args.sprint needs id (S-NNN) and worktree')
if (!repoRoot || !routing || !routing.roles || !Array.isArray(routing.escalation)) throw new Error('args.repoRoot and args.routing (scripts/sprint/routing.json) are required')
const id = sprint.id
const wt = sprint.worktree
const highRisk = sprint.risk === 'high'
// `kind: spike` (sprint frontmatter) — a measurement sprint, reviewed by one lens whatever its risk.
// Read from sprint.kind; a top-level args.kind is accepted too. Anything else is an ordinary sprint.
const isSpike = (sprint.kind || args.kind) === 'spike'

const role = (path) => path.split('.').reduce((o, k) => (o ? o[k] : undefined), routing.roles)
const pick = (r) => (r ? { ...(r.model ? { model: r.model } : {}), ...(r.effort ? { effort: r.effort } : {}) } : {})
// Where on the escalation ladder this sprint starts. A tier the table does not know (a
// typo, or a routing.json older than the tier) starts at `standard` — never at the bottom:
// starting too low is the expensive mistake.
const TIERS = ['routine', 'standard', 'complex', 'critical']
const known = (t) => Boolean(role(`executor.${t}`)) && routing.escalation.includes(`executor.${t}`)
const ladderTop = (routing.escalation[routing.escalation.length - 1] || 'executor.standard').split('.').pop()
// Unknown and BELOW standard → standard; unknown and ABOVE standard → the top of the ladder.
const startTier = known(sprint.tier) ? sprint.tier : TIERS.indexOf(sprint.tier) > TIERS.indexOf('standard') ? ladderTop : 'standard'
const assignedTier = TIERS.includes(sprint.assignedTier) ? sprint.assignedTier : startTier
if (sprint.tier && sprint.tier !== startTier) log(`${id}: tier "${sprint.tier}" is not in routing.json — running as ${startTier}`)
let rung = routing.escalation.indexOf(`executor.${startTier}`)
if (rung < 0) rung = Math.max(0, routing.escalation.indexOf('executor.standard'))
const tierName = () => routing.escalation[rung] || `executor.${startTier}`
const tier = () => tierName().split('.').pop()
// The reviewer follows the tier the sprint is on NOW (after any escalation). An older
// routing.json has one reviewer entry for every tier — accept that shape too.
const reviewerRole = () => {
  const r = routing.roles.reviewer
  return r && (r.model || r.effort) ? r : (r && (r[tier()] || r.standard)) || undefined
}
// One lens of the high-risk three-lens review may be routed apart from the tier's reviewer
// (routing.roles.reviewer_lens.<lens key>) — except on the tiers its `except` lists.
const lensRole = (lens) => {
  const o = routing.roles.reviewer_lens && routing.roles.reviewer_lens[lens.key]
  return o && (o.model || o.effort) && !(Array.isArray(o.except) && o.except.includes(tier())) ? o : reviewerRole()
}
const attempt = Number.isInteger(sprint.attempt) && sprint.attempt > 0 ? sprint.attempt : 1

const decisions = []
const escalations = []
const deciderLog = []
const deciderOn = !(routing.decider && routing.decider.enabled === false)
const deciderRole = () => role('decider') || { model: 'fable', effort: 'xhigh' }
const ledger = ledgerDir || `${repoRoot}/.claude/sprint-orchestration/${waveId}/`
let docSync = null // the Doc-sync phase's return, once it has run
const diffSpec = mode === 'train' && sprint.diffBase ? `git -C "${wt}" diff ${sprint.diffBase}..HEAD` : `git -C "${wt}" diff main...HEAD`

const base = `- Sprint: **${id}**
- Worktree (work ONLY here, via git -C / absolute paths): ${wt}
- Repo root: ${repoRoot}
- Wave ledger dir (your pointer report goes here): ${ledgerDir || `${repoRoot}/.claude/sprint-orchestration/${waveId}/`}
- Mode: ${mode}${mode === 'train' && sprint.diffBase ? ` (diff-base SHA ${sprint.diffBase} — never rewrite commits before it)` : ''}`

const STAGE_NOTE = {
  execute: 'Your stage is **execute**: set `stage: "execute"` in your structured output. Fill the Completion Log, but leave the `Docs synced` / `New docs registered` / `ADR check` Close rows UNCHECKED — the doc-sync pass runs after you and you will be handed their outcomes. Lint with `close-check.mjs <file> --awaiting-doc-sync` (the DONE gate does the same).',
  close: 'Your stage is **close**: set `stage: "close"` in your structured output. Your record must now pass the full `close-check.mjs <file>` (no flag).',
  fix: 'Your stage is **fix**: set `stage: "fix"` in your structured output. Your record must keep passing the full `close-check.mjs <file>`.',
}

const executorPrompt = (directive, stage = 'execute') =>
  `You are the sprint-executor subagent for sprint **${id}** — follow your agent instructions (.claude/agents/sprint-executor.md).

${base}
- ${STAGE_NOTE[stage]}
${
  directive
    ? `
**You are continuing this sprint, not starting it.** Read \`git -C "${wt}" log --oneline\` and the sprint file's Pre-Sprint Decisions first — committed work persists on the branch; do not redo it.

${directive}`
    : `
Execute the sprint per your instructions.`
}

Return your status via the structured output (always include your sprint id and worktree path).`

let arbiterCalls = 0
// One line for the done-file's `outcome:` frontmatter — what tiers.mjs calibrates on.
const outcome = (review) =>
  `assigned=${assignedTier} final=${tier()} runs=${attempt} escalations=${escalations.length} arbiter=${arbiterCalls} fix_rounds=${review ? review.rounds : 0} findings=${review ? review.counts.confirmed : 0}/${review ? review.counts.raised : 0}`

const result = (status, last, extra) => ({
  sprint: id,
  status,
  tier: tier(),
  tier_assigned: assignedTier,
  outcome: outcome(extra && extra.review),
  commits: (last && last.commits) || [],
  gate: (last && last.gate) || '',
  close_check: (last && last.close_check) || '',
  doc_sync: docSync,
  concerns: (last && last.concerns) || '',
  review: null,
  review_record: [],
  decisions,
  escalations,
  decider: deciderLog,
  ...extra,
})

const admitCommand = (q) =>
  `node "${repoRoot}/scripts/sprint/decider.mjs" admit --repo-root "${repoRoot}" --ledger-dir "${ledger}" --sprint ${id} --class taste --tier ${tier()} --risk ${highRisk ? 'high' : 'low'} --options ${(q.options || []).length}`

const deciderModeNote = (q) =>
  `\n\nDECIDER MODE: classify only. If you class this question taste, do not decide it — leave DECISION and RECORD empty, run this command verbatim and return its JSON output as \`admission\`:\n${admitCommand(q)}\nFor mechanical and reserved questions do not run it.`

const askArbiter = (question, where) => {
  arbiterCalls++
  return agent(
    `You are the arbiter subagent. Follow your agent instructions (.claude/agents/arbiter.md) and docs/DECISION_POLICY.md.

${where}
- Sprint file: the single file matching ${wt}/docs/sprints/in-progress/${id}-*.md
- Repo root: ${repoRoot}
- Autonomy mode of this run: ${autonomy}
- Mode tag for your RECORD line (one word, exactly): ${mode}

${question}

Classify and decide per the policy, and return via the structured output. If acting on your decision needs a file outside the sprint's touches:, set needs to "claim" and name the path(s); if it changes the sprint's scope, set needs to "scope".`,
    { agentType: 'arbiter', schema: ARBITER_SCHEMA, label: `arbiter:${id}`, phase: 'Execute', ...pick(role('arbiter')) },
  )
}

const LABELS = 'abcdefghij'
const labelled = (q) => (q.options || []).map((o, i) => `  ${LABELS[i]}) ${o}`).join('\n')

const deciderPrompt = (q, adm) => {
  const settle = `node "${repoRoot}/scripts/sprint/decider.mjs" settle --repo-root "${repoRoot}" --ledger-dir "${ledger}" --admission ${adm.admission} --host claude --mode ${mode} --sprint-file "${wt}/docs/sprints/in-progress/${id}-*.md"`
  return `You are the decider subagent. Follow your agent instructions (.claude/agents/decider.md) and docs/DECISION_POLICY.md.

- Sprint: **${id}** — sprint file: the single file matching ${wt}/docs/sprints/in-progress/${id}-*.md
- Repo root: ${repoRoot}
- Admission id: ${adm.admission}
- Question: ${q.question}
- Context: ${q.context}
- Options (choose by id):
${labelled(q)}
- What the asking agent would do if forced: ${q.default}

Finish by piping your JSON result into this command (a quoted heredoc) and returning its JSON output verbatim as your structured output:
${settle} <<'DECIDER_JSON'
<your result as JSON>
DECIDER_JSON`
}

// Returns { answer } to continue the executor with, { park: <question> } for the user, or
// { legacy: true } when the sprint's tier or risk keeps the arbiter's own ruling (pre-1.29).
async function settleTaste(q, a) {
  const adm = a.admission
  const park = (reason, extra) => ({ park: { ...q, from: 'decider', class: 'taste', reason, ...extra } })
  if (adm && adm.allowed === false && /^excluded-(tier|risk)-/.test(adm.reason || '')) {
    deciderLog.push({ outcome: 'arbiter-ruled', reason: adm.reason })
    return { legacy: true }
  }
  if (!adm || adm.allowed !== true || !adm.admission) {
    const why = adm ? adm.reason || 'denied' : 'the arbiter returned no admission'
    deciderLog.push({ outcome: 'not-admitted', reason: why })
    return park(`the decider was not used (${why}) — a taste question goes to the user then`)
  }
  const d = await agent(deciderPrompt(q, adm), { agentType: 'decider', schema: DECIDER_SCHEMA, label: `decider:${id}`, phase: 'Execute', ...pick(deciderRole()) })
  if (!d || d.settled_by !== 'decider.mjs' || d.admission !== adm.admission) {
    deciderLog.push({ outcome: 'escalate', reason: 'no settled result' })
    return park('the decider did not return a settled result')
  }
  deciderLog.push({ outcome: d.outcome, kind: d.kind || '', reason: d.reason || '', chosen: d.chosen || '', second_opinion: d.second_opinion || null, record: d.record || '' })
  if (d.outcome !== 'decided' || !d.record) {
    const kind = d.kind || 'review'
    return park(`${kind}: the decider escalated (${d.reason}${d.referral_reason ? ` — ${d.referral_reason}` : ''})`, { class: d.class || 'reserved', kind, referral_reason: d.referral_reason || '', referred_by: d.referred_by || '', positions: d.positions || [] })
  }
  return { answer: d }
}

// ------------------------------------------------------------------ Execute
// Drive one executor stage to DONE. BLOCKED → arbiter, ESCALATE → next tier, died → one
// re-dispatch; NEEDS_CLAIM / PLAN_GAP / a parked decision end the run. Returns
// { done: <status> } or { ret: <the run's result> }. `task` is restated on every
// continuation so a fresh executor knows which stage it is finishing.
let last = null

async function drive(stage, phase, task, firstDirective) {
  let directive = firstDirective
  let arbiterRounds = 0
  let died = 0
  const withTask = (d) => [task, d].filter(Boolean).join('\n\n') || null
  for (;;) {
    const r = await agent(executorPrompt(withTask(directive), stage), { agentType: 'sprint-executor', schema: STATUS_SCHEMA, label: `${stage === 'execute' ? 'exec' : stage}:${id}`, phase, ...pick(role(tierName())) })

    if (!r) {
      if (++died > 1) return { ret: result('DIED', last, { concerns: `executor died twice in the ${stage} stage — committed work persists on the branch` }) }
      log(`${id}: executor died (${stage}) — one re-dispatch from the branch`)
      directive = 'The previous executor for this sprint died mid-run. Continue from the branch.'
      continue
    }
    last = r

    if (r.status === 'DONE') {
      // The DONE gate linted the record for the stage the executor CLAIMED; a close-stage
      // DONE that claims "execute" was only checked with --awaiting-doc-sync.
      if (r.stage !== stage) return { ret: result('PARKED', r, { question: { question: `${id}: executor returned DONE for stage "${r.stage}" when dispatched for "${stage}"`, from: 'executor', reason: 'protocol error — the record was not linted for this stage' } }) }
      return { done: r }
    }
    if (r.status === 'NEEDS_CLAIM') return { ret: result('NEEDS_CLAIM', r, { needs_claim_paths: r.needs_claim_paths || [] }) }
    if (r.status === 'PLAN_GAP') return { ret: result('PLAN_GAP', r, { plan_gap: r.plan_gap || '' }) }

    if (r.status === 'BLOCKED') {
      const q = r.question || { question: r.concerns || 'executor returned BLOCKED without a question', context: '', options: [], default: '' }
      if (autonomy === 'interactive') return { ret: result('PARKED', r, { question: { ...q, from: 'executor', reason: 'interactive mode — every non-mechanical decision is the user’s' } }) }
      if (++arbiterRounds > MAX_ARBITER_ROUNDS) return { ret: result('PARKED', r, { question: { ...q, from: 'executor', reason: `still blocked after ${MAX_ARBITER_ROUNDS} arbiter decisions` } }) }
      const blocked = `A sprint-executor is BLOCKED on a decision it may not make.\n- Question: ${q.question}\n- Context: ${q.context}\n- Options it sees: ${(q.options || []).join(' | ') || '(none given)'}\n- What it would do if forced: ${q.default}`
      let a = await askArbiter(blocked + (deciderOn ? deciderModeNote(q) : ''), '')
      if (!a) return { ret: result('PARKED', r, { question: { ...q, from: 'executor', reason: 'arbiter did not return' } }) }
      if (deciderOn && a.class === 'taste') {
        const t = await settleTaste(q, a)
        if (t.park) return { ret: result('PARKED', r, { question: t.park }) }
        if (t.answer) {
          decisions.push(t.answer.record)
          log(`${id}: decider decided (taste) — continuing`)
          directive = `You returned BLOCKED; the decider has decided (taste).\nANSWER: ${t.answer.decision}\nRecord this line verbatim in the sprint file's Pre-Sprint Decisions and include it in your next commit:\n${t.answer.record}`
          continue
        }
        a = await askArbiter(blocked, '')
        if (!a) return { ret: result('PARKED', r, { question: { ...q, from: 'executor', reason: 'arbiter did not return' } }) }
      }
      if (a.class === 'reserved') return { ret: result('PARKED', r, { question: { ...(a.ask_user || q), from: 'arbiter', class: 'reserved', kind: 'reserved', reason: 'reserved decision — the user’s in every mode' } }) }
      if (a.record) decisions.push(a.record)
      if (a.needs === 'claim') return { ret: result('NEEDS_CLAIM', r, { needs_claim_paths: [a.needs_detail], concerns: `arbiter decided: ${a.decision} — needs the claim first` }) }
      if (a.needs === 'scope') return { ret: result('PARKED', r, { question: { question: `Arbiter's answer changes the sprint's scope: ${a.needs_detail}`, stake: a.principle, options: [a.decision, q.default].filter(Boolean), recommended: a.decision, from: 'arbiter', class: 'reserved', reason: 'scope change' } }) }
      log(`${id}: arbiter decided (${a.class}) — continuing`)
      directive = `You returned BLOCKED; the arbiter has decided (${a.class}).\nANSWER: ${a.decision}\nPrinciple: ${a.principle}\nRecord this line verbatim in the sprint file's Pre-Sprint Decisions and include it in your next commit:\n${a.record}`
      continue
    }

    if (r.status === 'ESCALATE') {
      const e = r.escalation || { reason: 'beyond-capability', tried: r.concerns || '', state: '', next: '' }
      let advice = ''
      // A doubt at a carve-out is a question first and a capability gap second.
      if (e.reason === 'carve-out-uncertainty' && autonomy !== 'interactive') {
        const a = await askArbiter(`A sprint-executor escalated with carve-out uncertainty (a trust boundary, a data-loss path, auth).\n- What it tried: ${e.tried}\n- Branch state: ${e.state}\n- The question to settle: ${e.next}`, '')
        if (a && a.class === 'reserved') return { ret: result('PARKED', r, { question: { ...(a.ask_user || { question: e.next }), from: 'arbiter', class: 'reserved', reason: 'carve-out decision' } }) }
        if (a && a.record) {
          decisions.push(a.record)
          advice = `\nThe arbiter has ruled on the open question (${a.class}): ${a.decision}\nRecord verbatim in Pre-Sprint Decisions: ${a.record}`
        }
      }
      const from = tier()
      if (rung + 1 >= routing.escalation.length) {
        return { ret: result('PARKED', r, { question: { question: `${id} escalated past the top of the routing ladder (${from}): ${e.next}`, context: `tried: ${e.tried} — state: ${e.state}`, options: [], default: '', from: 'executor', reason: `escalation exhausted (${e.reason})` } }) }
      }
      rung++
      escalations.push({ from, to: tier(), reason: e.reason })
      log(`${id}: ESCALATE (${e.reason}) — ${from} → ${tier()}`)
      directive = `The previous executor (${from}) escalated this sprint to you: ${e.reason}.\nTRIED: ${e.tried}\nSTATE: ${e.state}\nNEXT: ${e.next}${advice}\nLeave the sprint file's \`tier:\` as the planner assigned it — the orchestrator records the escalation at land.`
      continue
    }

    return { ret: result('PARKED', r, { question: { question: `executor returned an unknown status: ${r.status}`, from: 'executor', reason: 'protocol error' } }) }
  }
}

{
  const ran = await drive('execute', 'Execute', null, resume ? `The orchestrator resolved what stopped the previous run:\n${resume}` : null)
  if (ran.ret) return ran.ret
}

// ------------------------------------------------------------------ Doc-sync
// PROTOCOL Phase 3 Steps 2–3 run HERE, before review, so the Close rows carry real outcomes
// ticked by the executor — never "pending", never by the orchestrator at land.
docSync = await agent(
  `You are the doc-sync subagent. Follow your agent instructions (.claude/agents/doc-sync.md).

- Worktree (read-only for you; operate via git -C and absolute paths, never EnterWorktree, never edit, never commit): ${wt}
- The sprint's diff: \`${diffSpec}\`
- Sprint file: the single file matching ${wt}/docs/sprints/in-progress/${id}-*.md
- Repo root: ${repoRoot}
- Wave ledger dir: ${ledgerDir || `${repoRoot}/.claude/sprint-orchestration/${waveId}/`}

You run inside the sprint's run, after execution and before review: the executor applies the doc edits you name on its branch and ticks the three Close rows with your annotations. Return via the structured output.`,
  { agentType: 'doc-sync', schema: DOCSYNC_SCHEMA, label: `doc-sync:${id}`, phase: 'Doc-sync', ...pick(role('doc-sync')) },
)
if (!docSync) return result('PARKED', last, { question: { question: `${id}: the doc-sync pass did not return — re-launch the run, or settle the Close rows another way?`, from: 'doc-sync', reason: 'the Close rows cannot carry real outcomes without it' } })

const closeTask = `**Close stage — the doc-sync pass over your branch has returned.** Do exactly this, then return DONE:
1. Apply these doc edits on your branch (a path outside your \`touches:\` → return NEEDS_CLAIM naming it; never edit INDEX.md / ROADMAP.md / DOC_HEALTH.md):
${docSync.doc_edits.length ? docSync.doc_edits.map((e) => `   - ${e.path}: ${e.change}`).join('\n') : '   - none'}
2. ${/^no\b/i.test(docSync.adr_needed.trim()) ? 'No ADR is needed.' : `An ADR is needed: ${docSync.adr_needed} — draft it on your branch per .claude/skills/adr/SKILL.md (\`/adr create\`; next free number on your branch; \`docs/decisions/\` must be in your touches:, else NEEDS_CLAIM).`}
3. ${/^ok\b/i.test(docSync.evidence.trim()) ? 'Evidence spot-check: ok.' : `Evidence spot-check found a gap — fix the citation (or uncheck the criterion and return BLOCKED): ${docSync.evidence}`}
4. Tick the three Close rows with the REAL outcome — what you actually did in 1–2, starting from these annotations (never "pending", never "awaiting"):
   - [x] Docs synced — ${docSync.docs_synced}
   - [x] New docs registered — ${docSync.new_docs_registered}
   - [x] ADR check — ${docSync.adr_check}
5. Run scripts/sprint/gate.sh --scoped --sprint ${id} if you changed anything but the sprint file, then \`close-check.mjs <file>\` with NO flag until exit 0, and commit \`${id}: close checklist — doc-sync outcomes\`.`
{
  const ran = await drive('close', 'Doc-sync', closeTask, null)
  if (ran.ret) return ran.ret
}

// ------------------------------------------------------------------ Review → Verify → Fix
const SPIKE_FOCUS = 'a measurement spike (kind: spike) — the one question it answers is named in the sprint file. Judge four things: is the question answered (or does the result say plainly that it could not be); is the method sound (it measures what the question asks, on enough representative input, with the comparison it needs); can every number the result quotes be reproduced from a committed command in the diff (a number with no such command is a finding); and does the diff leave production behaviour unchanged. If the diff changes a production code path or switches behaviour on, report that as a Critical finding: then it is not a spike.'
const LENSES = isSpike
  ? [{ key: 'spike', focus: SPIKE_FOCUS }]
  : highRisk
  ? [
      { key: 'correctness', focus: 'correctness and logic — high-risk: deep pass. Trace the callers of changed shared code; run the failure-modes check per new codepath. Name any bug-hider the diff adds — a guard for a state that should never exist, a retry, a swallowed error, a clamp, discarded state (docs/principles/fix-root-causes.md) — and any leftover compatibility shim or parallel old+new API with no external users (docs/principles/migrate-callers-then-delete-legacy-apis.md). Also flag inheritance used for reuse and comments that narrate code (docs/ENGINEERING_PRINCIPLES.md, Shape limits).' },
      { key: 'security', focus: 'security and data — auth and permissions, input crossing a trust boundary, secrets, irreversible data mutation, migrations, and any public contract, or existing contract that has consumers, this diff changes. High-risk: deep pass.' },
      { key: 'tests', focus: 'tests — do they assert the observable behaviour the change introduces; was any test loosened, skipped or deleted to make the diff pass; is each acceptance criterion actually demonstrated. Apply the two-edit test (docs/principles/test-behavior-not-implementation.md): break the behaviour and the test must fail; change only internals and it must keep passing. Flag a test whose expected value is computed by the code under test, or that asserts on data the test built itself.' },
    ]
  : [{ key: 'review', focus: 'the standard pass across correctness, security, tests and quality. Two things in brief: tests must fail when the behaviour breaks and survive an internals-only change (docs/principles/test-behavior-not-implementation.md); and flag bug-hiders the diff adds (guards for impossible states, retries, swallowed errors, clamps — docs/principles/fix-root-causes.md) and compatibility shims or parallel old+new APIs with no external users (docs/principles/migrate-callers-then-delete-legacy-apis.md). Also flag inheritance used for reuse and comments that narrate code (docs/ENGINEERING_PRINCIPLES.md, Shape limits).' }]

const reviewPrompt = (lens) => {
  const lr = lensRole(lens) || { model: 'opus', effort: 'high' }
  return `You are the reviewer subagent. Follow your agent instructions (.claude/agents/reviewer.md).

- Worktree (read-only for you; operate via git -C and absolute paths, never EnterWorktree, never edit, never commit): ${wt}
- Review exactly this diff: \`${diffSpec}\`
- Sprint file (its acceptance criteria are the review target): the single file matching ${wt}/docs/sprints/in-progress/${id}-*.md
- Repo root: ${repoRoot}
- Focus: ${lens.focus}

Execute the mandatory review immediately via Bash — the script decides which provider runs it (cross-provider Gemini by default; the host in a fresh context when its budget or a quota limit says so) — and return its JSON verbatim as your structured output, \`reviewed_by\` included:
\`node "${repoRoot}/scripts/sprint/cross-review.mjs" --role reviewer --host claude --tier ${tier()} --risk ${highRisk ? 'high' : 'low'} --lens ${lens.key} --model-class ${lr.model || 'opus'} --effort ${lr.effort || 'high'} --worktree "${wt}" --diff-spec '${diffSpec}' --sprint-file "${wt}/docs/sprints/in-progress/${id}-*.md" --repo-root "${repoRoot}" --json\`

Give the Bash call a 600000 ms timeout. If the command exits non-zero, the review did not run. Do NOT substitute a self-review, and do NOT report the failure as a finding: return \`findings: []\`, the runner's error as \`summary\`, and \`runner_error\` — \`{ exit: <its exit code>, error, reason }\` from the JSON it wrote to stderr — with no \`reviewed_by\`. The run records the lens as not reviewed.

Not findings: in the sprint file's Completion Log, the \`### Review\` line (\`— pending: independent review before land\` — your record replaces it at land) and the \`Deployed\` row (settles at the push). Every other Close-checklist row must carry a real outcome; a \`pending\` one there IS a finding.

You have been given nothing of the author's reasoning, on purpose. Return your findings via the structured output — every Critical/Important with its file:line and the verbatim quote that motivates it; an empty findings list when the diff is clean.`
}

let reviewedHead = '' // the commit the first review read; a fix re-check looks at what changed since
const key = (f) => `${f.location}::${f.description}`.toLowerCase().replace(/\s+/g, ' ').slice(0, 160)

// How findings are grouped for a verifier: each Critical alone, the Important ones together in
// batches of at most VERIFY_BATCH_MAX. `items` are { f, n, fid } (fid = the id the fix prompt uses).
const verifierGroups = (items) => {
  const groups = items.filter((x) => x.f.severity === 'Critical').map((x) => ({ items: [x], batch: 0 }))
  const rest = items.filter((x) => x.f.severity !== 'Critical')
  for (let i = 0; i < rest.length; i += VERIFY_BATCH_MAX) groups.push({ items: rest.slice(i, i + VERIFY_BATCH_MAX), batch: groups.filter((g) => g.batch).length + 1 })
  return groups
}

const verifyBlock = ({ f, fid }) => `${fid}
- Severity claimed: ${f.severity} (code-review scale: Critical = correctness/security/data-loss bug; Important = will bite; Minor = note only). Map a downgrade to downgrade-major (→ Important) or downgrade-minor (→ Minor).
- Location: ${f.location}${alsoAt(f)}
- Quoted: ${f.quote}
- Claim: ${f.description}
- Proposed fix: ${f.fix}
${f.repro ? `- Reviewer's repro (run it in the worktree — see your agent instructions; a repro that does not show the claimed failure refutes the finding): \`${f.repro.command}\` → expected: ${f.repro.expected}\n` : ''}`

const verifyPrompt = (items) => `You are the finding-verifier subagent. Follow your agent instructions (.claude/agents/finding-verifier.md).

${items.length === 1 ? 'A code reviewer raised this finding' : `A code reviewer raised these ${items.length} findings`} on \`${diffSpec}\`. Try to refute ${items.length === 1 ? 'it' : 'each one'} against the code at the branch HEAD.${items.length === 1 ? '' : ' Judge each finding on its own evidence: one that stands, or one that falls, says nothing about the others. Return exactly one verdict per finding id; a finding you return no verdict for is treated as unverified.'}

${items.map(verifyBlock).join('\n')}
- Worktree: ${wt}

Return your verdict${items.length === 1 ? '' : 's'} via the structured output: a \`verdicts\` entry per finding id, each with \`method\` (ran | read) — and \`command\` and the decisive \`output\` line when you ran something.`

async function reviewAndVerify(round) {
  const reviews = await parallel(LENSES.map((lens) => () => agent(reviewPrompt(lens), { agentType: 'reviewer', schema: REVIEW_SCHEMA, label: `review:${id}:${lens.key}${round > 1 ? ` r${round}` : ''}`, phase: 'Review', ...pick(lensRole(lens)) })))
  // A lens counts as reviewed only on the runner's own attestation: cross-review.mjs writes
  // `reviewed_by` when it exits 0 and never otherwise. A reviewer that returned nothing,
  // reported a runner failure, or returned no attestation is a lens that did not run — and
  // whatever it put in `findings` is not a review finding, so it never reaches the verifiers
  // (before 1.39.0 a quota exit 5 came back as a "review incomplete" pseudo-finding, was
  // refuted as "not a code defect", and the run said READY_TO_LAND).
  const ran = LENSES.map((lens, i) => {
    const r = reviews[i]
    const ok = Boolean(r && r.reviewed_by && !r.runner_error)
    const e = r && r.runner_error
    const summary = !r ? 'reviewer did not return' : e ? `runner failed (exit ${e.exit}${e.reason ? `, ${e.reason}` : ''}): ${e.error}` : ok ? r.summary : `no reviewed_by — not a runner result: ${r.summary}`
    return { lens: lens.key, ok, summary, ...(ok ? { reviewed_by: r.reviewed_by } : {}), ...(e ? { runner_error: e } : {}) }
  })
  const seen = new Set()
  const raised = []
  reviews.forEach((r, i) => {
    if (!ran[i].ok) return
    for (const f of r.findings || []) {
      if (seen.has(key(f))) continue // two lenses raising the same line is one finding
      seen.add(key(f))
      raised.push({ ...f, lens: LENSES[i].key })
    }
  })
  // Findings that go to a verifier: not pre-existing (information only, never blocks) and not Minor.
  // Each carries the id the fix prompt will use later (F<position in the round>).
  const items = raised.map((f, i) => ({ f, n: i + 1, fid: `F${i + 1}` }))
  const toVerify = items.filter((x) => !x.f.pre_existing && x.f.severity !== 'Minor')
  const groups = verifierGroups(toVerify)
  const returned = await parallel(
    groups.map((g) => () =>
      agent(verifyPrompt(g.items), {
        agentType: 'finding-verifier',
        schema: VERDICT_SCHEMA,
        label: g.batch ? `verify:${id}#batch${g.batch}` : `verify:${id}#${g.items[0].n}`,
        phase: 'Verify',
        ...pick(role('finding-verifier')),
      }),
    ),
  )
  // One verdict per finding id; the first for an id wins, an id nobody asked about is ignored,
  // and a finding the verifier returned nothing for (or a verifier that died) is unverified.
  const verdictOf = new Map()
  groups.forEach((g, gi) => {
    const asked = new Set(g.items.map((x) => x.fid))
    for (const v of (returned[gi] && returned[gi].verdicts) || []) if (v && asked.has(v.id) && !verdictOf.has(v.id)) verdictOf.set(v.id, v)
  })
  const findings = items.map(({ f, fid }) => {
    if (f.pre_existing) return { ...f, verdict: 'not-verified-pre-existing' } // information only: it never blocks, so it is not worth a verifier
    if (f.severity === 'Minor') return { ...f, verdict: 'not-verified-minor' }
    const v = verdictOf.get(fid)
    if (!v) return { ...f, verdict: 'unverified' }
    const severity = v.verdict === 'downgrade-major' ? 'Important' : v.verdict === 'downgrade-minor' ? 'Minor' : f.severity
    return { ...f, severity, raised_as: f.severity, verdict: v.verdict, verifier_note: v.note, ...(v.method ? { method: v.method, ...(v.method === 'ran' ? { verified_command: v.command || '', verified_output: v.output || '' } : {}) } : {}) }
  })
  const head = (reviews.find((r, i) => ran[i].ok && r.reviewed_head && /^[0-9a-f]{7,64}$/i.test(r.reviewed_head)) || {}).reviewed_head
  if (head && !reviewedHead) reviewedHead = head
  return { ran, findings }
}

const alsoAt = (f) => (f.also_at && f.also_at.length ? ` (also at ${f.also_at.join(', ')})` : '')
const mustFix = (f) => !f.pre_existing && f.verdict !== 'refuted' && (f.severity === 'Critical' || f.severity === 'Important')

let { ran, findings } = await reviewAndVerify(1)
const all = findings.map((f, i) => ({ ...f, id: `F${i + 1}`, disposition: f.pre_existing ? 'pre-existing' : f.verdict === 'refuted' ? 'refuted' : mustFix(f) ? 'open' : 'noted' }))
let rounds = 0

// A lens the runner did not review (see `ok` above) is a review that did not happen — never a clean pass.
const unreviewed = ran.filter((r) => !r.ok).map((r) => r.lens)

while (all.some((f) => f.disposition === 'open') && rounds < MAX_FIX_ROUNDS) {
  rounds++
  const open = all.filter((f) => f.disposition === 'open')
  log(`${id}: fix round ${rounds} — ${open.length} finding(s)`)
  const fix = await agent(
    executorPrompt(
      `An independent review of your branch raised these findings, each confirmed by a second agent (or left unverified — then check it yourself). Fix every one: change the code, re-run scripts/sprint/gate.sh --scoped --sprint ${id}, commit as \`${id}: address review — <finding>\`. Do not touch the sprint file's \`### Review\` section — the orchestrator records the review at land. If you are certain a finding is wrong, do not argue it in a commit: mark it \`disputed\` with the file:line evidence.

${open.map((f) => `${f.id} [${f.severity}${f.verdict === 'unverified' ? ', unverified' : ''}] ${f.location}${alsoAt(f)} — ${f.description}\n    quoted: ${f.quote}\n    suggested fix: ${f.fix}`).join('\n')}

Return status DONE with one \`fixes\` entry per finding id (fixed: the commit sha; disputed: your evidence).`,
      'fix',
    ),
    { agentType: 'sprint-executor', schema: STATUS_SCHEMA, label: `fix:${id} r${rounds}`, phase: 'Fix', ...pick(role(tierName())) },
  )
  if (!fix) {
    log(`${id}: fix executor died in round ${rounds}`)
    continue
  }
  if (fix.status === 'NEEDS_CLAIM') return result('NEEDS_CLAIM', fix, { needs_claim_paths: fix.needs_claim_paths || [], concerns: 'raised while fixing review findings' })
  last = { ...last, commits: fix.commits && fix.commits.length ? fix.commits : last.commits, gate: fix.gate || last.gate, close_check: fix.close_check || last.close_check }
  const byId = new Map((fix.fixes || []).map((x) => [x.id, x]))

  // Re-check each handed finding against the new HEAD — the author's "fixed" is a claim. A disputed
  // finding is the arbiter's call; the rest go to a verifier: a Critical alone, the Important ones
  // together in batches of at most VERIFY_BATCH_MAX, one result per finding.
  const settleDispute = async (f, claim) => {
    // A disputed Critical is not the executor's call, nor this script's.
    const a = autonomy === 'interactive' ? null : await askArbiter(`An executor disputes a review finding. Decide on the evidence whether the finding stands.\n- Finding (${f.severity}) at ${f.location}: ${f.description}\n- Quoted by the reviewer: ${f.quote}\n- The executor's rebuttal: ${claim.detail}\nDECISION must begin with the word STANDS or OVERTURNED.`, `- Review diff: \`${diffSpec}\``)
    if (a && a.class !== 'reserved' && /^\s*OVERTURNED/i.test(a.decision)) {
      if (a.record) decisions.push(a.record)
      return { id: f.id, disposition: 'overturned', detail: a.principle }
    }
    return { id: f.id, disposition: 'open', detail: a ? `arbiter: finding stands — ${a.principle}` : 'disputed; not arbitrated' }
  }
  const recheckBlock = (f) => {
    const claim = byId.get(f.id)
    return `${f.id}
- Finding (${f.severity}) at ${f.location}${alsoAt(f)}: ${f.description}
- Originally quoted: ${f.quote}
${f.repro ? `- Re-run the reviewer's repro at HEAD: \`${f.repro.command}\` (it showed: ${f.repro.expected})\n` : ''}- The author says: ${claim ? `fixed in ${claim.detail}` : 'nothing — no fix was reported for it'}`
  }
  const recheckPrompt = (fs) => `You are the finding-verifier subagent. Follow your agent instructions (.claude/agents/finding-verifier.md).

${fs.length === 1 ? 'A review finding was reported fixed' : `${fs.length} review findings were reported fixed`}. Check the branch HEAD in ${wt}: ${fs.length === 1 ? 'does the finding still hold' : 'does each finding still hold'}? The fix is what changed since the review${reviewedHead ? `: \`git -C "${wt}" diff ${reviewedHead}..HEAD\`` : ` (\`${diffSpec}\`)`}. Look there and at the code it touches; code the review already covered that the fix did not touch is not re-opened, because re-reading it spends fix rounds on things this sprint did not cause. A fix that broke something it touched leaves the finding unresolved — say what broke.${fs.length === 1 ? '' : ' Judge each finding on its own evidence and return exactly one result per finding id; a finding you return no result for stays open.'}

${fs.map(recheckBlock).join('\n')}

Return resolved=true only if the code at HEAD no longer has the problem; quote the line that decides it. Results go in a \`results\` entry per finding id.`
  const disputed = open.filter((f) => (byId.get(f.id) || {}).disposition === 'disputed')
  const regroup = verifierGroups(open.filter((f) => !disputed.includes(f)).map((f) => ({ f, n: 0, fid: f.id })))
  const checks = await parallel([
    ...disputed.map((f) => async () => [await settleDispute(f, byId.get(f.id))]),
    ...regroup.map((g) => async () => {
      const fs = g.items.map((x) => x.f)
      const r = await agent(recheckPrompt(fs), { agentType: 'finding-verifier', schema: RECHECK_SCHEMA, label: g.batch ? `recheck:${id}:batch${g.batch}` : `recheck:${id}:${fs[0].id}`, phase: 'Fix', ...pick(role('finding-verifier')) })
      const got = new Map()
      for (const x of (r && r.results) || []) if (x && fs.some((f) => f.id === x.id) && !got.has(x.id)) got.set(x.id, x)
      return fs.map((f) => {
        const x = got.get(f.id)
        const claim = byId.get(f.id)
        if (x && x.resolved) return { id: f.id, disposition: 'fixed', detail: claim ? claim.detail : '' }
        return { id: f.id, disposition: 'open', detail: x ? x.evidence : 're-check did not return' }
      })
    }),
  ])
  for (const upd of checks.flat().filter(Boolean)) {
    const f = all.find((x) => x.id === upd.id)
    if (f) Object.assign(f, { disposition: upd.disposition, detail: upd.detail })
  }
}

// ------------------------------------------------------------------ result
// How a finding was verified (omitted when the verifier did not say): executed, or read.
const methodTag = (f) => (f.method === 'ran' ? ` [method: ran${f.verified_command ? ` \`${f.verified_command.slice(0, 100)}\`` : ''}${f.verified_output ? ` → ${f.verified_output.slice(0, 100)}` : ''}]` : f.method === 'read' ? ' [method: read]' : '')
const line = (f) => {
  const head = `- ${f.severity} (${f.lens}) ${f.location}${alsoAt(f)} — ${f.description}${methodTag(f)}`
  if (f.disposition === 'pre-existing') return `${head} — pre-existing: not in this diff, not fixed here; offer to docs/TODOS.md`
  if (f.disposition === 'fixed') return `${head} — fixed ${f.detail}`.trim()
  if (f.disposition === 'refuted') return `${head} — refuted on verification: ${f.verifier_note || ''}`.trim()
  if (f.disposition === 'overturned') return `${head} — overturned by arbiter: ${f.detail}`
  if (f.disposition === 'noted') return `${head} — declined: ${f.severity === 'Minor' ? 'minor, noted' : 'downgraded on verification'}`
  return `${head} — OPEN: ${f.detail || 'not resolved'}`
}
const stillOpen = all.filter((f) => f.disposition === 'open')
const review_record = all.length
  ? all.map(line)
  : unreviewed.length === ran.length
    ? ['— no independent review ran']
    : [`— no material issues found (${ran.filter((r) => r.ok).map((r) => r.lens).join(', ')}; independent review, ${isSpike ? 'spike review' : highRisk ? 'high-risk deep pass' : 'standard pass'})`]
// Who actually reviewed — a degraded review (budget / quota step-down / quota fallback) is never silent.
const reviewers = ran.filter((r) => r.reviewed_by)
if (reviewers.length) review_record.push(`- Reviewed by: ${reviewers.map((r) => `${r.lens} — ${r.reviewed_by.model} (${r.reviewed_by.provider} via ${r.reviewed_by.via}${r.reviewed_by.reason ? `; ${r.reviewed_by.reason}` : ''})`).join('; ')}`)
// Only pre-existing findings: the change itself is clean — say so ahead of them.
if (all.length && all.every((f) => f.disposition === 'pre-existing') && !unreviewed.length) review_record.unshift(`— no material issues found in this change (${ran.map((r) => r.lens).join(', ')}); pre-existing code noted below`)
if (unreviewed.length) review_record.push(`- REVIEW INCOMPLETE — lens(es) that did not run: ${unreviewed.join(', ')}`)

const review = {
  lenses: ran,
  rounds,
  counts: {
    // findings about this diff; pre-existing ones are information and were never put to a verifier
    raised: all.filter((f) => f.disposition !== 'pre-existing').length,
    ...(all.some((f) => f.disposition === 'pre-existing') ? { pre_existing: all.filter((f) => f.disposition === 'pre-existing').length } : {}),
    // confirmed = stood after verification as Critical/Important, whatever happened next
    confirmed: all.filter((f) => ['fixed', 'open', 'overturned'].includes(f.disposition)).length,
    fixed: all.filter((f) => f.disposition === 'fixed').length,
    refuted: all.filter((f) => f.disposition === 'refuted').length,
    overturned: all.filter((f) => f.disposition === 'overturned').length,
    noted: all.filter((f) => f.disposition === 'noted').length,
    open: stillOpen.length,
  },
  // how the verified findings were settled: by executing a command (ran) or by reading (read)
  verified: { ran: all.filter((f) => f.method === 'ran').length, read: all.filter((f) => f.method === 'read').length },
  findings: all.map((f) => ({ id: f.id, severity: f.severity, lens: f.lens, location: f.location, description: f.description, disposition: f.disposition, detail: f.detail || '', ...(f.also_at && f.also_at.length ? { also_at: f.also_at } : {}), ...(f.method ? { method: f.method } : {}) })),
}

if (stillOpen.length || unreviewed.length) {
  return result('PARKED', last, {
    review,
    review_record,
    question: {
      question: unreviewed.length && !stillOpen.length ? `${id}: the independent review did not complete (${unreviewed.join(', ')}) — land unreviewed, or re-run the review?` : `${id}: ${stillOpen.length} review finding(s) still stand after ${rounds} fix round(s) — fix further, accept, or spin a follow-up?`,
      context: [...stillOpen.map((f) => `${f.id} ${f.severity} ${f.location}: ${f.description}`), ...ran.filter((r) => !r.ok).map((r) => `${r.lens} not reviewed: ${r.summary}`)].join(' | '),
      options: [],
      default: '',
      from: 'review',
      class: 'reserved',
      reason: 'landing with open Critical/Important findings, or without a review, weakens a check',
    },
  })
}
log(`${id}: ready to land — ${review.counts.raised} finding(s): ${review.counts.fixed} fixed, ${review.counts.refuted} refuted, ${review.counts.noted} noted`)
return result('READY_TO_LAND', last, { review, review_record })
