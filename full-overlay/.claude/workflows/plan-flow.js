// plan-flow — the planning pass of a wave or train (docs/sprints/orchestration/planning.md, Step 2b–2e).
// (A Workflow-tool script, not a Node module: top-level await and return. It must keep its
// .js extension — saved workflows are not discovered as .mjs.)
//
// Each member flows on its own — a pipeline, no barrier between stages. Its `route`
// (from scripts/sprint/plan-route.mjs; absent means `plan`) picks the order of the first two:
//   route `plan`   Plan, then Audit — a stale or thin brief needs the planner first.
//   route `audit`  Audit, then Plan only if the audit finds the brief insufficient — a fresh
//                  /plan brief is cold-read first. A SUFFICIENT audit certifies it with no
//                  planner run at all; the auditor has then also done the planner's
//                  verification (citations, touches, tier), and the orchestrator stamps
//                  plan_date (the `certified_by_audit` list in the return).
//   Plan    `sprint-planner` verifies and deepens the sprint file against current code.
//   Audit   `brief-auditor` cold-reads it; INSUFFICIENT → one planner repair → re-audit
//           (on the audit route: INSUFFICIENT → the planner's full pass, given the
//           auditor's blocking list → one re-audit).
//           A planner cannot certify its own brief: only a SUFFICIENT audit lets
//           plan_date stand (the orchestrator resets it for `uncertified` members).
//           A planner's PROPOSAL_DRIFT (the brief departs from its proposal) is never
//           ruled on by anyone but the user: it is returned in `ask` as reserved.
//   Decide  (gated / unattended runs) each open question goes to the `arbiter`, which
//           classifies it under docs/DECISION_POLICY.md: mechanical and taste decisions
//           come back decided, with their record line; reserved ones come back shaped
//           for the user. In an interactive run this stage is skipped and every
//           question is returned for the user.
//
// Everything around the fan-out stays with the orchestrator: the reservation, the
// constraints check, writing decisions into sprint files, and both locked commits.
//
// Invoke as:
//   Workflow({ name: "plan-flow", args: {
//     waveId: "W-…", repoRoot: "/abs/repo", autonomy: "gated" | "interactive" | "unattended",
//     rosterSummary: "S-AAA touches [...]; S-BBB touches [...]",
//     members: [{ sprint: "S-NNN",
//                 file: "/abs/…/.claude/worktrees/wave-W-…-plan/docs/sprints/backlog/S-NNN-….md",
//                 landedSince: "S-CCC (docs/sprints/done/…), …",   // or "none"
//                 route: "audit" | "plan" }],   // from plan-route.mjs; absent = "plan"
//     routing: <contents of scripts/sprint/routing.json>               // optional
//   } })
//
// Returns { waveId, verdicts: [{ sprint, verdict, …, audit, route, planner_ran, questions: [{ …, ruling }] }],
//           routes: [{ sprint, route, planner_ran, outcome }],      // outcome: planned | audit-only | audit-then-planned
//           certified_by_audit: [{ sprint, tier, tier_reason }],    // SUFFICIENT with no planner: stamp plan_date
//           missing, uncertified, decided: [{ sprint, id, class, decision, record }],
//           ask: [{ sprint, id, question, stake, options, recommended }] }
export const meta = {
  name: 'plan-flow',
  description: 'Plan a wave: one planner per member, a cold-read audit, and arbiter rulings on open questions',
  whenToUse: 'Launched by /sprint wave and /sprint train for the planning pass (docs/sprints/orchestration/planning.md Step 2)',
  phases: [
    { title: 'Plan', detail: 'one sprint-planner per unplanned/stale member' },
    { title: 'Audit', detail: 'one brief-auditor cold-read per planned member; one repair round' },
    { title: 'Decide', detail: 'arbiter classifies each open question (gated/unattended runs)' },
  ],
}

const VERDICT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'tier', 'tier_reason', 'touches_delta', 'staleness', 'contract_drift', 'proposal_drift', 'questions', 'cross_sprint'],
  properties: {
    verdict: { enum: ['READY', 'READY_WITH_QUESTIONS', 'NOT_READY', 'SPLIT_SUGGESTED'] },
    verdict_detail: { type: 'string', description: 'reason for NOT_READY / how to SPLIT; empty otherwise' },
    risk_tier: { type: 'string', description: '"<risk>/<tier>" plus "unchanged" or "raised: <why>"' },
    tier: { enum: ['routine', 'standard', 'complex', 'critical'], description: 'the tier you assigned per docs/sprints/tier-rubric.md and wrote to the frontmatter' },
    tier_reason: { type: 'string', description: 'the one-line reason you wrote to tier_reason: — the signal or the pattern followed' },
    lint: { type: 'string', description: 'the SUMMARY line from plan-check.mjs ("" if not run)' },
    touches_delta: { type: 'string', description: '"unchanged" or "+added / -removed" paths' },
    staleness: { type: 'array', items: { type: 'string' }, description: 'one line per fixed finding; empty if none' },
    contract_drift: { type: 'string', description: '"none" or what changed and how Consumes was updated / needs decision' },
    proposal_drift: { type: 'string', description: '"none" (also when the sprint cites no proposal) or where the brief departs from its proposal — the Non-Goal / D-n / Direction line it contradicts, a constraint missing from Binding constraints, a D-n newer than the old plan_date it conflicts with' },
    questions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'question', 'options', 'recommended'],
        properties: {
          id: { type: 'string', description: 'Q-A, Q-B, … (sprint-local; D-n names belong to the proposal register)' },
          question: { type: 'string' },
          options: { type: 'array', items: { type: 'string' }, description: '2-4 concrete options with plan/touches implications' },
          recommended: { type: 'string', description: 'the option you recommend, a one-line why, and the stake if it is wrong' },
        },
      },
    },
    cross_sprint: { type: 'string', description: '"none" or the signal, e.g. "needs edits to a file claimed by S-MMM"' },
  },
}

const AUDIT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'lint', 'blocking', 'assumptions'],
  properties: {
    verdict: { enum: ['SUFFICIENT', 'INSUFFICIENT'] },
    lint: { type: 'string', description: 'the SUMMARY line from plan-check.mjs' },
    blocking: { type: 'array', items: { type: 'string' }, description: 'what an executor would have to ask; empty if none' },
    assumptions: { type: 'array', items: { type: 'string' }, description: 'assumptions an executor would have to make; empty if none' },
  },
}

// The audit route's verdict also stands in for the planner's verification: it must name the
// tier it confirmed, hand back the decision-ready open questions it found (the decision
// round needs them, and no planner is going to harvest them), and report the cross-sprint
// signals a planner would have (contract_drift, cross_sprint), which Step 2c reads.
const AUDIT_ROUTE_SCHEMA = {
  ...AUDIT_SCHEMA,
  required: [...AUDIT_SCHEMA.required, 'tier', 'tier_reason', 'questions', 'contract_drift', 'cross_sprint'],
  properties: {
    ...AUDIT_SCHEMA.properties,
    tier: { enum: ['routine', 'standard', 'complex', 'critical'], description: 'the tier in the file, confirmed against tier-rubric.md; when you could not confirm it, the tier the brief reads as and a blocking item' },
    tier_reason: { type: 'string', description: 'one line: the signal or the pattern that confirms the tier' },
    questions: VERDICT_SCHEMA.properties.questions,
    contract_drift: { type: 'string', description: '"none" or where this brief expects something of a dependency\'s Produces that the dependency\'s own file does not state — reported, not resolved' },
    cross_sprint: VERDICT_SCHEMA.properties.cross_sprint,
  },
}

const RULING_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['class', 'decision', 'principle', 'record'],
  properties: {
    class: { enum: ['mechanical', 'taste', 'reserved'] },
    decision: { type: 'string', description: 'the chosen option, as it should be written into the sprint file ("" when reserved)' },
    principle: { type: 'string' },
    rejected: { type: 'string' },
    undo: { type: 'string' },
    record: { type: 'string', description: 'the record line in DECISION_POLICY grammar ("" when reserved)' },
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

const { waveId, repoRoot, rosterSummary, members, routing } = args
const autonomy = args.autonomy || 'gated'
if (!Array.isArray(members) || members.length === 0) throw new Error('args.members must be a non-empty array')
const roles = (routing && routing.roles) || {}
const pick = (r) => (r ? { ...(r.model ? { model: r.model } : {}), ...(r.effort ? { effort: r.effort } : {}) } : {})
// The audit route's first read stands in for the planner, so it runs at `high` effort: the
// `brief-auditor-first` role in routing.json, else the `brief-auditor` model at `high`.
const firstAuditRole = roles['brief-auditor-first'] || { ...(roles['brief-auditor'] || {}), effort: 'high' }
log(`planning ${members.length} member(s) of ${waveId} (${autonomy})`)

const plannerPrompt = (m, repair, findings) =>
  `You are the sprint-planner subagent for **${m.sprint}**. Follow your agent instructions (.claude/agents/sprint-planner.md).

- Sprint file (edit ONLY this file, do not commit — it lives in the wave's planning worktree): ${m.file}
- Repo root: ${repoRoot}
- Wave roster: ${rosterSummary}
- Landed since this sprint's plan_date: ${m.landedSince || 'none'}
${
  repair
    ? `
**Audit-repair mode.** A brief-auditor cold-read this file and could not execute it without guessing. Fix exactly these gaps in the file, re-run the lint, and return your report again:
${repair.map((b) => `  - ${b}`).join('\n')}`
    : `
Verify and deepen the sprint file against the CURRENT code, set plan_date if it reaches the readiness bar, and return your findings via the structured output (same fields as your instructions' report format).${
        findings
          ? `

**A cold-read audit came first.** No planner had verified this brief; a brief-auditor read it and found it insufficient. Do your full duties, and make sure each of these blocking gaps is fixed in the file:
${findings.map((b) => `  - ${b}`).join('\n')}`
          : ''
      }`
}`

const auditPrompt = (m, onAuditRoute) =>
  `You are the brief-auditor subagent. Follow your agent instructions (.claude/agents/brief-auditor.md).

- Sprint file: ${m.file}
- Repo root: ${repoRoot}
${
  onAuditRoute
    ? `- Wave roster: ${rosterSummary}
- Route: audit — no sprint-planner has verified this brief; your cold read stands in for the planner's verification. Do the "Audit route" checks in your agent instructions as well (citations and symbols, touches against Files, the tier, the cross-sprint signals against the roster above), and return tier, tier_reason, questions, contract_drift and cross_sprint.
`
    : ''
}
Cold-read the brief as the agent that must execute it and return your verdict via the structured output.`

const audit = (m, round, onAuditRoute) =>
  agent(auditPrompt(m, onAuditRoute), { agentType: 'brief-auditor', schema: onAuditRoute ? AUDIT_ROUTE_SCHEMA : AUDIT_SCHEMA, label: `audit:${m.sprint}${round > 1 ? ' (re-audit)' : ''}`, phase: 'Audit', ...pick(onAuditRoute ? firstAuditRole : roles['brief-auditor']) })

const certifiable = (v) => v.verdict === 'READY' || v.verdict === 'READY_WITH_QUESTIONS'

const onAuditRoute = (m) => m.route === 'audit'

// The audit route's SUFFICIENT audit, shaped as the verdict a planner would have returned.
const certifiedByAudit = (a) => ({
  verdict: (a.questions || []).length ? 'READY_WITH_QUESTIONS' : 'READY',
  tier: a.tier,
  tier_reason: a.tier_reason,
  lint: a.lint,
  touches_delta: 'unchanged',
  staleness: [],
  contract_drift: a.contract_drift || 'none',
  proposal_drift: 'none',
  questions: a.questions || [],
  cross_sprint: a.cross_sprint || 'none',
})

const results = await pipeline(
  members,
  // Stage 1 — plan; or, on the audit route, the cold read first, and the planner only when it
  // finds the brief insufficient. A dead auditor falls back to the planner: unaudited and
  // unplanned is not a brief anyone has read.
  async (m) => {
    if (!onAuditRoute(m)) {
      const v = await agent(plannerPrompt(m), { agentType: 'sprint-planner', schema: VERDICT_SCHEMA, label: `plan:${m.sprint}`, phase: 'Plan', ...pick(roles.planner) })
      return v ? { v, plannerRan: true, firstAudit: null } : null
    }
    const first = await audit(m, 1, true)
    if (first && first.verdict === 'SUFFICIENT') {
      log(`${m.sprint}: audit route — SUFFICIENT, no planner run`)
      return { v: certifiedByAudit(first), plannerRan: false, firstAudit: first }
    }
    log(first ? `${m.sprint}: audit route — insufficient (${first.blocking.length} blocking): planner runs with the auditor's list` : `${m.sprint}: audit route — the auditor did not return: planner runs`)
    const v = await agent(plannerPrompt(m, null, first ? first.blocking : null), { agentType: 'sprint-planner', schema: VERDICT_SCHEMA, label: `plan:${m.sprint}`, phase: 'Plan', ...pick(roles.planner) })
    return v ? { v, plannerRan: true, firstAudit: first } : null
  },
  // Stage 2 — cold read; one repair round when the brief is insufficient. On the audit route
  // the first read has happened already: the planner's pass was the repair, so one re-audit.
  async (st, m) => {
    if (!st) return null
    let { v } = st
    const route = onAuditRoute(m) ? 'audit' : 'plan'
    const stamped = (aud) => ({ sprint: m.sprint, ...v, audit: aud, route, planner_ran: st.plannerRan })
    if (!st.plannerRan) return stamped(st.firstAudit)
    if (!certifiable(v)) return stamped(null)
    let a
    if (st.firstAudit) {
      a = (await audit(m, 2)) || st.firstAudit
    } else {
      a = await audit(m, 1)
      if (a && a.verdict === 'INSUFFICIENT') {
        log(`${m.sprint}: brief insufficient (${a.blocking.length} blocking) — one planner repair round`)
        const repaired = await agent(plannerPrompt(m, a.blocking), { agentType: 'sprint-planner', schema: VERDICT_SCHEMA, label: `repair:${m.sprint}`, phase: 'Plan', ...pick(roles.planner) })
        if (repaired) v = repaired
        if (certifiable(v)) a = (await audit(m, 2)) || a
      }
    }
    // audit === null means the auditor never returned: unaudited, which is not SUFFICIENT.
    return stamped(a || { verdict: 'INSUFFICIENT', lint: '', blocking: ['brief-auditor did not return — brief is unaudited'], assumptions: [] })
  },
  // Stage 3 — rulings on open questions. A question is never silently dropped: without a
  // ruling (interactive run, or an arbiter that did not return) it is the user's.
  async (v, m) => {
    if (!v) return null
    const questions = v.questions || []
    if (autonomy === 'interactive' || questions.length === 0) return { ...v, questions: questions.map((q) => ({ ...q, ruling: null })) }
    const rulings = await parallel(
      questions.map((q) => () =>
        agent(
          `You are the arbiter subagent. Follow your agent instructions (.claude/agents/arbiter.md) and docs/DECISION_POLICY.md.

${v.planner_ran === false ? 'A brief-auditor found this question open in the brief of' : 'A sprint-planner left this question open while planning'} **${m.sprint}**. Classify it and, if it is mechanical or taste, decide it.

- Sprint file: ${m.file}
- Repo root: ${repoRoot}
- Autonomy mode of this run: ${autonomy}
- Mode tag for your RECORD line (one word, exactly): wave
- Question ${q.id}: ${q.question}
- Options: ${(q.options || []).join(' | ')}
- ${v.planner_ran === false ? 'The brief recommends' : 'The planner recommends'}: ${q.recommended}

Return via the structured output.`,
          { agentType: 'arbiter', schema: RULING_SCHEMA, label: `decide:${m.sprint}:${q.id}`, phase: 'Decide', ...pick(roles.arbiter) },
        ),
      ),
    )
    return { ...v, questions: questions.map((q, i) => ({ ...q, ruling: rulings[i] || null })) }
  },
)

const missing = members.filter((_, i) => !results[i]).map((m) => m.sprint)
if (missing.length) log(`planner(s) died for: ${missing.join(', ')} — re-dispatch or --drop them`)
const verdicts = results.filter(Boolean)
const uncertified = verdicts.filter((v) => certifiable(v) && v.audit && v.audit.verdict !== 'SUFFICIENT').map((v) => v.sprint)
if (uncertified.length) log(`audit INSUFFICIENT after repair: ${uncertified.join(', ')} — reset their plan_date (wave.mjs plan-record does it; orchestration/planning.md 2b)`)

// What each member's route cost, so the saving is visible: which ran a planner and which did not.
const routes = verdicts.map((v) => ({ sprint: v.sprint, route: v.route, planner_ran: v.planner_ran, outcome: v.route !== 'audit' ? 'planned' : v.planner_ran ? 'audit-then-planned' : 'audit-only' }))
const countOf = (o) => routes.filter((r) => r.outcome === o).length
log(`routes: ${countOf('audit-only')} audit-only (no planner), ${countOf('audit-then-planned')} audit then planner, ${countOf('planned')} planner first`)
// Certified by the audit alone: no planner wrote plan_date, so the orchestrator stamps it.
const certified_by_audit = verdicts
  .filter((v) => !v.planner_ran && v.audit && v.audit.verdict === 'SUFFICIENT')
  .map((v) => ({ sprint: v.sprint, tier: v.tier, tier_reason: v.tier_reason }))

// What the orchestrator writes into sprint files as decided, and what it must ask.
const decided = []
const ask = []
for (const v of verdicts) {
  for (const q of v.questions || []) {
    const r = q.ruling
    if (r && r.class !== 'reserved' && r.record) decided.push({ sprint: v.sprint, id: q.id, class: r.class, decision: r.decision, principle: r.principle, rejected: r.rejected || '', undo: r.undo || '', record: r.record })
    else if (r && r.class === 'reserved' && r.ask_user) ask.push({ sprint: v.sprint, id: q.id, class: 'reserved', ...r.ask_user })
    else ask.push({ sprint: v.sprint, id: q.id, class: r ? r.class : 'unclassified', question: q.question, stake: '', options: q.options || [], recommended: q.recommended || '' })
  }
}
// A brief that departs from its proposal is the user's call in every mode: the user
// approved the proposal (docs/DECISION_POLICY.md — overturning the user).
for (const v of verdicts) {
  const d = typeof v.proposal_drift === 'string' ? v.proposal_drift.trim() : ''
  if (d && !/^none\b/i.test(d)) ask.unshift({ sprint: v.sprint, id: 'PROPOSAL', class: 'reserved', question: `${v.sprint} departs from its proposal: ${d}`, stake: 'the sprint would build against what the proposal says, and the next sprint cut from the proposal would not know', options: ['Change the brief to match the proposal', 'Change the proposal — the planner writes it back as a D-n (`— source: S-NNN`)'], recommended: 'Change the brief, unless execution evidence shows the proposal is wrong' })
}
log(`decisions: ${decided.length} decided by the arbiter (${decided.filter((d) => d.class === 'taste').length} taste), ${ask.length} for the user`)
return { waveId, verdicts, routes, certified_by_audit, missing, uncertified, decided, ask }
