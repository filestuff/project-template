#!/usr/bin/env node
// Syntax-checks and executes Antigravity's Python dynamic workflows
// (.agents/workflows/*.py) against a stub Antigravity workflow runtime + mock
// cross-review.mjs runner, asserting orchestration logic, Gemini 4 peer model tiers,
// and cross-provider Claude review dispatch.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(join(tmpdir(), "agy-wf-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));

let failed = 0;
const check = (cond, msg) => {
  if (!cond) {
    failed++;
    console.error(`FAIL ${msg}`);
  }
};
const eq = (a, b, msg) =>
  check(
    JSON.stringify(a) === JSON.stringify(b),
    `${msg}\n   got:      ${JSON.stringify(a)}\n   expected: ${JSON.stringify(b)}`,
  );

const SCRIPTS = [
  "lite/.agents/workflows/design_review.py",
  "full-overlay/.agents/workflows/plan_flow.py",
  "full-overlay/.agents/workflows/sprint_flow.py",
];

// 1. Python syntax check (wrapped in async def since run_workflow allows top-level await)
const HARNESS = join(tmp, "harness.py");
writeFileSync(
  HARNESS,
  `
import asyncio, json, os, re, sys

script_path = sys.argv[1]
spec_path = sys.argv[2]
with open(spec_path, "r", encoding="utf-8") as f:
    spec = json.load(f)

args = spec["args"]
canned_agents = spec.get("agents", [])
calls = []
logs = []
phases = []

def log(*parts):
    logs.append(" ".join(str(p) for p in parts))

def phase(name):
    phases.append(name)

async def _run_agent(prompt, schema=None, role=None, type_name="self", workspace="inherit", model=None):
    idx = len(calls)
    calls.append({"role": role, "type_name": type_name, "model": model, "has_schema": schema is not None, "prompt": prompt})
    # Match first matching rule in canned_agents (consuming sequentially if marked)
    for rule in canned_agents:
        if rule.get("used"):
            continue
        if rule.get("type_name") and rule["type_name"] != type_name:
            continue
        if rule.get("role_prefix") and not (role or "").startswith(rule["role_prefix"]):
            continue
        if rule.get("role_exact") and role != rule["role_exact"]:
            continue
        if rule.get("once"):
            rule["used"] = True
        if rule.get("raise"):
            raise RuntimeError(rule["raise"])
        ret = rule.get("returns")
        # A verifier returns one entry per finding id its prompt names: a rule that scripts one flat
        # verdict / result answers every id in the prompt with it (verdicts / results pass through).
        if isinstance(ret, dict) and (role or "").startswith(("verify:", "recheck:")) and "verdicts" not in ret and "results" not in ret:
            ids = re.findall(r"^(F\\d+)$", prompt or "", re.M)
            if ids:
                return {("verdicts" if role.startswith("verify:") else "results"): [dict(ret, id=i) for i in ids]}
        return ret
    raise RuntimeError(f"No canned response for agent role={role} type_name={type_name}")

def agent(prompt=None, schema=None, role=None, type_name="self", workspace="inherit", model=None):
    return _run_agent(prompt, schema=schema, role=role, type_name=type_name, workspace=workspace, model=model)

with open(script_path, "r", encoding="utf-8") as f:
    src = f.read()

indented = "\\n".join("    " + line for line in src.splitlines())
wrapped = "async def __wf_main__():\\n" + indented + "\\n"
ns = {"args": args, "log": log, "phase": phase, "agent": agent, "WORKSPACES": (args.get("repoRoot", "."),)}
exec(compile(wrapped, script_path, "exec"), ns)

import io, contextlib
buf = io.StringIO()
try:
    with contextlib.redirect_stdout(buf):
        asyncio.run(ns["__wf_main__"]())
except SystemExit:
    pass

out_text = buf.getvalue().strip()
result = json.loads(out_text) if out_text else None
print(json.dumps({"result": result, "calls": calls, "logs": logs, "phases": phases}))
`,
);

// Mock cross-review.mjs script that reads canned responses from MOCK_REVIEWS_FILE and logs its argv
const MOCK_CR = join(tmp, "mock-cross-review.mjs");
writeFileSync(
  MOCK_CR,
  `#!/usr/bin/env node
import { readFileSync, appendFileSync } from "node:fs";
const argv = process.argv.slice(2);
const flag = (k) => { const i = argv.indexOf("--" + k); return i >= 0 ? argv[i + 1] : null; };
const lens = flag("lens") || "review";
const logFile = process.env.MOCK_CR_LOG;
if (logFile) appendFileSync(logFile, JSON.stringify({ role: flag("role"), host: flag("host"), tier: flag("tier"), risk: flag("risk"), panelIndex: flag("panel-index"), lens, modelClass: flag("model-class"), effort: flag("effort"), sprintFiles: flag("sprint-files") }) + "\\n");
const table = JSON.parse(readFileSync(process.env.MOCK_CR_TABLE, "utf8"));
const entry = table[lens] ?? table["*"];
if (!entry || entry.fail) { process.stderr.write("mock review failed\\n"); process.exit(1); }
process.stderr.write("[cross-review] mock lens=" + lens + "\\n");
process.stdout.write(JSON.stringify(entry));
`,
);
chmodSync(MOCK_CR, 0o755);

let caseId = 0;
function runPyWorkflow(relScript, spec, crossReviews = {}) {
  caseId++;
  const specFile = join(tmp, `spec-${caseId}.json`);
  const crTable = join(tmp, `cr-${caseId}.json`);
  const crLog = join(tmp, `cr-log-${caseId}.jsonl`);
  writeFileSync(specFile, JSON.stringify(spec));
  writeFileSync(crTable, JSON.stringify(crossReviews));
  writeFileSync(crLog, "");
  const r = spawnSync("python3", [HARNESS, join(REPO, relScript), specFile], {
    encoding: "utf8",
    env: { ...process.env, CROSS_REVIEW_SCRIPT: MOCK_CR, MOCK_CR_TABLE: crTable, MOCK_CR_LOG: crLog },
  });
  if (r.status !== 0) {
    check(false, `${relScript} crashed (exit ${r.status}): ${r.stderr}`);
    return { result: null, calls: [], logs: [], crCalls: [] };
  }
  const parsed = JSON.parse(r.stdout);
  const rawCr = readFileSync(crLog, "utf8").trim();
  parsed.crCalls = rawCr ? rawCr.split("\n").map((l) => JSON.parse(l)) : [];
  return parsed;
}

// Verify compile check on all 3 scripts (no syntax errors, no stray {{...}} tokens)
for (const rel of SCRIPTS) {
  const src = readFileSync(join(REPO, rel), "utf8");
  check(!/\{\{[^}]*\}\}/.test(src), `${rel}: must not contain doubled-brace template tokens`);
  const wrapped = `async def _check():\n${src.split("\n").map((l) => `    ${l}`).join("\n")}\n`;
  const checkFile = join(tmp, `syntax-${rel.replace(/\W+/g, "_")}.py`);
  writeFileSync(checkFile, wrapped);
  execFileSync("python3", ["-m", "py_compile", checkFile]);
}

// ---------------------------------------------------------------- design_review.py
{
  const base = { kind: "proposal", artifact: "/r/docs/proposals/001-x.md", repoRoot: "/r", lenses: ["feasibility", "architecture"] };

  // Clean pass: Claude cross-review for both lenses, no verifier needed
  let r = runPyWorkflow(
    "lite/.agents/workflows/design_review.py",
    { args: base, agents: [] },
    {
      feasibility: { lens: "feasibility", score: 9, findings: [], summary: "ok" },
      architecture: { lens: "architecture", score: 8, findings: [], summary: "ok" },
    },
  );
  check(r.result?.pass === true, "design_review.py: clean pass");
  eq(r.calls.length, 0, "design_review.py: zero verifiers when clean");
  check(r.crCalls.every((c) => c.host === "gemini" && c.role === "design-reviewer" && c.modelClass === "opus"), "design_review.py: dispatches cross-review with host=gemini");

  // Confirmed blocker fails; minor not verified; verifier uses Gemini flash
  r = runPyWorkflow(
    "lite/.agents/workflows/design_review.py",
    {
      args: base,
      agents: [{ type_name: "finding-verifier", returns: { verdict: "confirmed", evidence: "a.js:1", note: "real" } }],
    },
    {
      feasibility: {
        lens: "feasibility",
        score: 9,
        summary: "gap",
        findings: [
          { severity: "blocker", claim: "c", evidence: "a.js:1", fix: "f" },
          { severity: "minor", claim: "m", evidence: "a.js:2", fix: "f" },
        ],
      },
      architecture: { lens: "architecture", score: 8, findings: [], summary: "ok" },
    },
  );
  check(r.result?.pass === false, "design_review.py: confirmed blocker fails gate");
  eq(r.calls.length, 1, "design_review.py: minor finding skipped verification");
  eq([r.calls[0].type_name, r.calls[0].model], ["finding-verifier", "flash"], "design_review.py: finding-verifier runs on Gemini flash");

  // Dead cross-reviewer fails gate (never a silent pass)
  r = runPyWorkflow(
    "lite/.agents/workflows/design_review.py",
    { args: base, agents: [] },
    {
      feasibility: { lens: "feasibility", score: 9, findings: [], summary: "ok" },
      architecture: { fail: true },
    },
  );
  check(r.result?.pass === false, "design_review.py: failed cross-review fails gate");
  eq(r.result?.failing, ["architecture"], "design_review.py: failed lens listed in failing");

  // Panel index: each lens is told its 0-based position; reviewed_by reaches the result
  r = runPyWorkflow(
    "lite/.agents/workflows/design_review.py",
    { args: base, agents: [] },
    {
      feasibility: { lens: "feasibility", score: 9, findings: [], summary: "ok", reviewed_by: { provider: "claude", model: "opus", via: "claude" } },
      architecture: { lens: "architecture", score: 8, findings: [], summary: "ok", reviewed_by: { provider: "gemini", model: "gemini-4-neon-high", via: "agy", reason: "budget" } },
    },
  );
  // Lenses run in parallel, so the call order varies — compare order-independently.
  eq(
    Object.fromEntries(r.crCalls.map((c) => [c.lens, c.panelIndex]).sort(([a], [b]) => a.localeCompare(b))),
    { architecture: "1", feasibility: "0" },
    "design_review.py: passes --panel-index per lens",
  );
  eq(r.result?.lenses.map((l) => l.reviewed_by?.reason ?? null), [null, "budget"], "design_review.py: reviewed_by reaches the returned lenses");

  // Plan kind forwards sprintFiles
  r = runPyWorkflow(
    "lite/.agents/workflows/design_review.py",
    { args: { ...base, kind: "plan", lenses: ["coverage"], sprintFiles: ["/r/docs/sprints/backlog/S-001-a.md"] }, agents: [] },
    { coverage: { lens: "coverage", score: 9, findings: [], summary: "ok" } },
  );
  eq(r.crCalls[0].sprintFiles, "/r/docs/sprints/backlog/S-001-a.md", "design_review.py: plan kind forwards sprintFiles");
}

// ---------------------------------------------------------------- plan_flow.py
{
  const ROUTING = JSON.parse(readFileSync(join(REPO, "full-overlay/scripts/sprint/routing.json"), "utf8"));
  const base = {
    waveId: "W-1",
    repoRoot: "/r",
    autonomy: "gated",
    rosterSummary: "S-001 touches [a.js]",
    routing: ROUTING,
    members: [{ sprint: "S-001", file: "/r/wt/S-001.md", landedSince: "none" }],
  };
  const ready = {
    verdict: "READY_WITH_QUESTIONS",
    tier: "standard",
    tier_reason: "single module",
    touches_delta: "unchanged",
    staleness: [],
    contract_drift: "none",
    proposal_drift: "contradicts Non-Goal 1",
    questions: [{ id: "Q-A", question: "cache?", options: ["a", "b"], recommended: "a" }],
    cross_sprint: "none",
  };
  const r = runPyWorkflow("full-overlay/.agents/workflows/plan_flow.py", {
    args: base,
    agents: [
      { type_name: "sprint-planner", returns: ready },
      { type_name: "brief-auditor", once: true, returns: { verdict: "INSUFFICIENT", lint: "ok", blocking: ["missing path"], assumptions: [] } },
      { type_name: "brief-auditor", returns: { verdict: "SUFFICIENT", lint: "ok", blocking: [], assumptions: [] } },
      { type_name: "arbiter", returns: { class: "taste", decision: "a", principle: "KISS", rejected: "b", undo: "swap", record: "- 2026-12-15 (wave, taste, arbiter): a" } },
    ],
  });
  eq(r.calls.map((c) => [c.role, c.model]), [["plan:S-001", "pro"], ["audit:S-001", "flash"], ["repair:S-001", "pro"], ["audit:S-001 (re-audit)", "flash"], ["decide:S-001:Q-A", "pro"]], "plan_flow.py: Gemini peer tiers + repair loop + arbiter");
  eq(r.result?.uncertified, [], "plan_flow.py: repaired brief certified");
  eq(r.result?.decided.length, 1, "plan_flow.py: arbiter taste ruling returned in decided");
  eq(r.result?.ask[0]?.id, "PROPOSAL", "plan_flow.py: proposal_drift surfaced first as reserved");
}

// ---------------------------------------------------------------- plan_flow.py — routes
{
  const ROUTING = JSON.parse(readFileSync(join(REPO, "full-overlay/scripts/sprint/routing.json"), "utf8"));
  const member = (id, route) => ({ sprint: id, file: `/r/wt/${id}.md`, landedSince: "none", ...(route ? { route } : {}) });
  const base = (members) => ({ waveId: "W-1", repoRoot: "/r", autonomy: "gated", rosterSummary: "s", routing: ROUTING, members });
  const ready = { verdict: "READY", tier: "standard", tier_reason: "single module", touches_delta: "unchanged", staleness: [], contract_drift: "none", proposal_drift: "none", questions: [], cross_sprint: "none" };
  const sufficient = { verdict: "SUFFICIENT", lint: "ok", blocking: [], assumptions: [], tier: "standard", tier_reason: "follows src/a.js:3", questions: [] };
  const insufficient = { verdict: "INSUFFICIENT", lint: "ok", blocking: ["which table?"], assumptions: [], tier: "standard", tier_reason: "x", questions: [] };
  const roles = (r) => r.calls.map((c) => c.role);

  // audit route, sufficient: no planner
  let r = runPyWorkflow("full-overlay/.agents/workflows/plan_flow.py", { args: base([member("S-001", "audit")]), agents: [{ type_name: "brief-auditor", returns: sufficient }] });
  eq(r.calls.map((c) => [c.role, c.model]), [["audit:S-001", "flash"]], "plan_flow.py audit route: a SUFFICIENT audit certifies with no planner (auditor stays on flash)");
  check(r.calls[0].prompt.includes("Route: audit"), "plan_flow.py audit route: the auditor is told it stands in for the planner");
  check(r.calls[0].has_schema, "plan_flow.py audit route: the auditor is dispatched with a schema");
  eq(r.result?.routes, [{ sprint: "S-001", route: "audit", planner_ran: false, outcome: "audit-only" }], "plan_flow.py audit route: the output says no planner ran");
  eq(r.result?.certified_by_audit, [{ sprint: "S-001", tier: "standard", tier_reason: "follows src/a.js:3" }], "plan_flow.py audit route: the orchestrator is told to stamp plan_date");
  eq([r.result?.verdicts[0].verdict, r.result?.verdicts[0].planner_ran, r.result?.uncertified], ["READY", false, []], "plan_flow.py audit route: verdict shaped like a planner's");

  // cross-sprint signals from an audit-only member reach the output
  r = runPyWorkflow("full-overlay/.agents/workflows/plan_flow.py", { args: base([member("S-001", "audit")]), agents: [{ type_name: "brief-auditor", returns: { ...sufficient, cross_sprint: "needs edits to src/shared.js claimed by S-002", contract_drift: "S-002: expects build(opts), Produces build(opts, ctx)" } }] });
  eq(roles(r), ["audit:S-001"], "plan_flow.py audit route: a signal alone does not send the member to the planner");
  eq([r.result?.verdicts[0].cross_sprint, r.result?.verdicts[0].contract_drift, r.result?.certified_by_audit.length], ["needs edits to src/shared.js claimed by S-002", "S-002: expects build(opts), Produces build(opts, ctx)", 1], "plan_flow.py audit route: CROSS_SPRINT and CONTRACT_DRIFT land on the verdict");
  check(r.calls[0].prompt.includes("Wave roster: s"), "plan_flow.py audit route: the auditor is handed the wave roster");
  r = runPyWorkflow("full-overlay/.agents/workflows/plan_flow.py", { args: base([member("S-001", "audit")]), agents: [{ type_name: "brief-auditor", returns: sufficient }] });
  eq([r.result?.verdicts[0].cross_sprint, r.result?.verdicts[0].contract_drift], ["none", "none"], "plan_flow.py audit route: no signal reads as none");

  // routing.json's brief-auditor-first routes the audit route's first read only (model only under Antigravity)
  r = runPyWorkflow("full-overlay/.agents/workflows/plan_flow.py", {
    args: { ...base([member("S-001", "audit")]), routing: { ...ROUTING, roles: { ...ROUTING.roles, "brief-auditor-first": { model: "opus", effort: "high" } } } },
    agents: [{ type_name: "brief-auditor", once: true, returns: { ...insufficient } }, { type_name: "sprint-planner", returns: ready }, { type_name: "brief-auditor", returns: sufficient }],
  });
  eq(r.calls.filter((c) => c.type_name === "brief-auditor").map((c) => c.model), ["pro", "flash"], "plan_flow.py audit route: brief-auditor-first sets the first read's model; the re-audit keeps the auditor's");

  // audit route, insufficient: planner with the blocking list, one re-audit
  r = runPyWorkflow("full-overlay/.agents/workflows/plan_flow.py", {
    args: base([member("S-001", "audit")]),
    agents: [
      { type_name: "brief-auditor", once: true, returns: insufficient },
      { type_name: "sprint-planner", returns: ready },
      { type_name: "brief-auditor", returns: { verdict: "SUFFICIENT", lint: "ok", blocking: [], assumptions: [] } },
    ],
  });
  eq(r.calls.map((c) => [c.role, c.model]), [["audit:S-001", "flash"], ["plan:S-001", "pro"], ["audit:S-001 (re-audit)", "flash"]], "plan_flow.py audit route: insufficient -> planner (pro) -> one re-audit");
  check(r.calls[1].prompt.includes("A cold-read audit came first") && r.calls[1].prompt.includes("which table?") && !r.calls[1].prompt.includes("Audit-repair mode"), "plan_flow.py audit route: the planner does its full pass with the blocking list");
  check(!r.calls[2].prompt.includes("Route: audit"), "plan_flow.py audit route: the re-audit is a plain audit");
  eq([r.result?.routes[0].outcome, r.result?.certified_by_audit, r.result?.uncertified], ["audit-then-planned", [], []], "plan_flow.py audit route: planner ran, nothing for the orchestrator to stamp");

  // audit route, insufficient twice -> uncertified; dead auditor -> planner runs
  r = runPyWorkflow("full-overlay/.agents/workflows/plan_flow.py", { args: base([member("S-001", "audit")]), agents: [{ type_name: "brief-auditor", returns: insufficient }, { type_name: "sprint-planner", returns: ready }] });
  eq([roles(r), r.result?.uncertified], [["audit:S-001", "plan:S-001", "audit:S-001 (re-audit)"], ["S-001"]], "plan_flow.py audit route: insufficient twice is uncertified, no third round");
  r = runPyWorkflow("full-overlay/.agents/workflows/plan_flow.py", {
    args: base([member("S-001", "audit")]),
    agents: [{ type_name: "brief-auditor", once: true, raise: "boom" }, { type_name: "sprint-planner", returns: ready }, { type_name: "brief-auditor", returns: sufficient }],
  });
  eq(roles(r), ["audit:S-001", "plan:S-001", "audit:S-001"], "plan_flow.py audit route: a dead auditor falls back to the planner, then a normal audit");

  // no route, "plan", or anything else: planner first, as before routes existed
  for (const route of [undefined, "plan", "skip"]) {
    r = runPyWorkflow("full-overlay/.agents/workflows/plan_flow.py", { args: base([member("S-001", route)]), agents: [{ type_name: "sprint-planner", returns: ready }, { type_name: "brief-auditor", returns: sufficient }] });
    eq(roles(r), ["plan:S-001", "audit:S-001"], `plan_flow.py: route ${JSON.stringify(route)} runs the planner first`);
    check(!r.calls[1].prompt.includes("Route: audit"), `plan_flow.py: route ${JSON.stringify(route)} audit is not on the audit route`);
    eq(r.result?.routes, [{ sprint: "S-001", route: "plan", planner_ran: true, outcome: "planned" }], `plan_flow.py: route ${JSON.stringify(route)} is reported as planned`);
  }
}

// ---------------------------------------------------------------- sprint_flow.py
{
  const ROUTING = JSON.parse(readFileSync(join(REPO, "full-overlay/scripts/sprint/routing.json"), "utf8"));
  const baseArgs = (sprintExtra = {}) => ({
    waveId: "W-1",
    repoRoot: "/r",
    ledgerDir: "/r/l/",
    mode: "wave",
    autonomy: "gated",
    routing: ROUTING,
    sprint: { id: "S-001", worktree: "/r/wt/S-001-x", risk: "low", tier: "standard", ...sprintExtra },
  });
  const doneSt = (stage, extra = {}) => ({ status: "DONE", stage, sprint: "S-001", worktree: "/r/wt/S-001-x", commits: ["abc S-001: ok"], gate: "gate ok", close_check: "SUMMARY ok", concerns: "", ...extra });
  const syncOk = { docs_synced: "none: clean", new_docs_registered: "none: no new docs", adr_check: "none: no decision", doc_edits: [], adr_needed: "no", evidence: "ok" };

  // Happy path + escalation standard (flash) -> complex (pro) + high-risk 3-lens Claude review + Gemini verify + fix
  const r = runPyWorkflow(
    "full-overlay/.agents/workflows/sprint_flow.py",
    {
      args: baseArgs({ risk: "high", tier: "standard" }),
      agents: [
        { role_exact: "exec:S-001", once: true, returns: { status: "ESCALATE", stage: "execute", sprint: "S-001", worktree: "/r/wt/S-001-x", commits: [], gate: "", close_check: "", concerns: "", escalation: { reason: "repeated-failure", tried: "x", state: "wip", next: "y" } } },
        { role_exact: "exec:S-001", once: true, returns: doneSt("execute") },
        { type_name: "doc-sync", returns: syncOk },
        { role_exact: "close:S-001", returns: doneSt("close") },
        { role_prefix: "verify:", returns: { verdict: "confirmed", evidence: "a.ts:3", note: "real" } },
        { role_prefix: "fix:", returns: doneSt("fix", { commits: ["abc S-001: ok", "def S-001: fix"], fixes: [{ id: "F1", disposition: "fixed", detail: "def" }] }) },
        { role_prefix: "recheck:", returns: { resolved: true, evidence: "a.ts:3 fixed" } },
      ],
    },
    {
      correctness: { findings: [{ severity: "Critical", confidence: 9, location: "a.ts:3", quote: "bad()", description: "null crash", fix: "guard" }], summary: "1 issue", reviewed_by: { provider: "claude", model: "claude-opus-5-5-high", via: "claude" } },
      security: { findings: [], summary: "clean", reviewed_by: { provider: "claude", model: "opus", via: "claude", reason: "budget" } },
      tests: { findings: [], summary: "clean" },
    },
  );
  eq(r.result?.status, "READY_TO_LAND", "sprint_flow.py: escalated high-risk sprint lands after fix");
  eq([r.result?.tier_assigned, r.result?.tier], ["standard", "complex"], "sprint_flow.py: records escalation standard -> complex");
  // First exec on flash, escalated exec on pro, doc-sync on flash, verify/recheck on flash
  eq(r.calls[0].model, "flash", "sprint_flow.py: standard executor runs on Gemini flash");
  eq(r.calls[1].model, "pro", "sprint_flow.py: escalated complex executor runs on Gemini pro");
  // High-risk 3-lens cross-review: correctness & security on opus/high, tests on sonnet/high
  const crByLens = Object.fromEntries(
    [...r.crCalls].sort((a, b) => a.lens.localeCompare(b.lens)).map((c) => [c.lens, [c.host, c.modelClass, c.effort]]),
  );
  eq(crByLens, { correctness: ["gemini", "opus", "high"], security: ["gemini", "opus", "high"], tests: ["gemini", "sonnet", "high"] }, "sprint_flow.py: 3-lens Claude cross-review respects reviewer_lens.tests");
  check(r.crCalls.every((c) => c.risk === "high"), "sprint_flow.py: a high-risk sprint passes --risk high to every lens");
  const by = (r.result?.review_record ?? []).find((l) => l.startsWith("- Reviewed by:")) ?? "";
  check(by.includes("security — opus (claude via claude; budget)") && by.includes("correctness — claude-opus-5-5-high"), `sprint_flow.py: the review record names who reviewed each lens: ${by}`);
}

// ---------------------------------------------------------------- sprint_flow.py: reproduce-or-drop (v1.25.0)
{
  const ROUTING = JSON.parse(readFileSync(join(REPO, "full-overlay/scripts/sprint/routing.json"), "utf8"));
  const args = { waveId: "W-1", repoRoot: "/r", ledgerDir: "/r/l/", mode: "wave", autonomy: "gated", routing: ROUTING, sprint: { id: "S-001", worktree: "/r/wt/S-001-x", risk: "low", tier: "standard" } };
  const doneSt = (stage, extra = {}) => ({ status: "DONE", stage, sprint: "S-001", worktree: "/r/wt/S-001-x", commits: ["abc S-001: ok"], gate: "gate ok", close_check: "SUMMARY ok", concerns: "", ...extra });
  const syncOk = { docs_synced: "none: clean", new_docs_registered: "none: no new docs", adr_check: "none: no decision", doc_edits: [], adr_needed: "no", evidence: "ok" };
  const REPRO = { command: "node -e 'f(null)'", expected: "TypeError" };
  const finding = (extra = {}) => ({ severity: "Critical", confidence: 9, location: "a.ts:3", quote: "bad()", description: "null crash", fix: "guard", ...extra });
  const play = (verdict, review) => [
    { role_exact: "exec:S-001", returns: doneSt("execute") },
    { type_name: "doc-sync", returns: syncOk },
    { role_exact: "close:S-001", returns: doneSt("close") },
    { role_prefix: "verify:", returns: verdict },
    { role_prefix: "fix:", returns: doneSt("fix", { fixes: [{ id: "F1", disposition: "fixed", detail: "def" }] }) },
    { role_prefix: "recheck:", returns: { resolved: true, evidence: "a.ts:3 guarded" } },
  ];

  let r = runPyWorkflow("full-overlay/.agents/workflows/sprint_flow.py", { args, agents: play({ verdict: "confirmed", evidence: "a.ts:3", note: "reproduced", method: "ran", command: REPRO.command, output: "TypeError: x is null" }) }, { review: { findings: [finding({ repro: REPRO })], summary: "1 issue" } });
  eq(r.result?.status, "READY_TO_LAND", "sprint_flow.py: a run-verified finding lands once fixed");
  const v = r.calls.find((c) => (c.role ?? "").startsWith("verify:"));
  check(v.prompt.includes(REPRO.command) && /Reviewer's repro/.test(v.prompt) && /refutes the finding/.test(v.prompt) && /`method` \(ran \| read\)/.test(v.prompt), "sprint_flow.py: the verifier prompt carries the reviewer's repro and asks for method");
  check(r.calls.find((c) => (c.role ?? "").startsWith("recheck:")).prompt.includes(REPRO.command), "sprint_flow.py: the re-check re-runs the same repro");
  check(/\[method: ran `node -e 'f\(null\)'` → TypeError: x is null\]/.test(r.result?.review_record[0] ?? "") && /— fixed def$/.test(r.result.review_record[0]), `sprint_flow.py: record line shows method, command and output: ${r.result?.review_record?.[0]}`);
  eq([r.result?.review.verified, r.result?.review.findings[0].method], [{ ran: 1, read: 0 }, "ran"], "sprint_flow.py: the review summary counts findings proven by execution");

  r = runPyWorkflow("full-overlay/.agents/workflows/sprint_flow.py", { args, agents: play({ verdict: "refuted", evidence: "ran", note: "repro printed ok", method: "ran", command: REPRO.command, output: "ok" }) }, { review: { findings: [finding({ repro: REPRO })], summary: "1 issue" } });
  eq([r.result?.status, /refuted on verification: repro printed ok/.test(r.result?.review_record[0] ?? ""), r.calls.some((c) => (c.role ?? "").startsWith("fix:"))], ["READY_TO_LAND", true, false], "sprint_flow.py: a repro that does not show the failure refutes the finding — no fix round");

  r = runPyWorkflow("full-overlay/.agents/workflows/sprint_flow.py", { args, agents: play({ verdict: "refuted", evidence: "a.ts:1", note: "handled", method: "read" }) }, { review: { findings: [finding()], summary: "1 issue" } });
  check(/\[method: read\] — refuted on verification/.test(r.result?.review_record[0] ?? "") && r.result.review.verified.read === 1, `sprint_flow.py: read-only verification is labelled: ${r.result?.review_record?.[0]}`);

  // a verifier that says nothing about method → byte-identical to the old record line
  r = runPyWorkflow("full-overlay/.agents/workflows/sprint_flow.py", { args, agents: play({ verdict: "refuted", evidence: "e", note: "n" }) }, { review: { findings: [finding()], summary: "1 issue" } });
  check(r.result?.review_record[0] === "- Critical (review) a.ts:3 — null crash — refuted on verification: n" && !("method" in r.result.review.findings[0]), `sprint_flow.py: no method → no tag: ${r.result?.review_record?.[0]}`);

  // the VERDICT_SCHEMA grew optional method/command/output only
  const src = readFileSync(join(REPO, "full-overlay/.agents/workflows/sprint_flow.py"), "utf8");
  check(/"required": \["id", "verdict", "evidence", "note"\]/.test(src) && /"method": \{"enum": \["ran", "read"\]\}/.test(src), "sprint_flow.py: a verdict has an optional method; id, verdict, evidence and note are required");
}

// ---------------------------------------------------------------- sprint_flow.py: bounded re-review (v1.31.0)
{
  const ROUTING = JSON.parse(readFileSync(join(REPO, "full-overlay/scripts/sprint/routing.json"), "utf8"));
  const args = { waveId: "W-1", repoRoot: "/r", ledgerDir: "/r/l/", mode: "wave", autonomy: "gated", routing: ROUTING, sprint: { id: "S-001", worktree: "/r/wt/S-001-x", risk: "low", tier: "standard" } };
  const doneSt = (stage, extra = {}) => ({ status: "DONE", stage, sprint: "S-001", worktree: "/r/wt/S-001-x", commits: ["abc S-001: ok"], gate: "gate ok", close_check: "SUMMARY ok", concerns: "", ...extra });
  const syncOk = { docs_synced: "none: clean", new_docs_registered: "none: no new docs", adr_check: "none: no decision", doc_edits: [], adr_needed: "no", evidence: "ok" };
  const HEAD = "0123abcd4567ef89";
  const finding = (extra = {}) => ({ severity: "Critical", confidence: 9, location: "a.ts:3", quote: "bad()", description: "null crash", fix: "guard", ...extra });
  const PRE = finding({ severity: "Important", location: "old.ts:40", description: "unchecked cast", pre_existing: true });
  const agents = [
    { role_exact: "exec:S-001", returns: doneSt("execute") },
    { type_name: "doc-sync", returns: syncOk },
    { role_exact: "close:S-001", returns: doneSt("close") },
    { role_prefix: "verify:", returns: { verdict: "confirmed", evidence: "a.ts:3", note: "real" } },
    { role_prefix: "fix:", returns: doneSt("fix", { fixes: [{ id: "F1", disposition: "fixed", detail: "def" }, { id: "F2", disposition: "fixed", detail: "def" }] }) },
    { role_prefix: "recheck:", returns: { resolved: true, evidence: "a.ts:3 guarded" } },
  ];
  const go = (review) => runPyWorkflow("full-overlay/.agents/workflows/sprint_flow.py", { args, agents }, { review });
  const roles = (r) => r.calls.map((c) => c.role ?? "");

  let r = go({ findings: [PRE], summary: "s", reviewed_head: HEAD });
  check(!roles(r).some((x) => /^(verify|fix|recheck):/.test(x)), "sprint_flow.py: a pre-existing finding costs no verifier and no fix round");
  eq([r.result?.status, r.result?.review.findings[0].disposition, r.result?.review.counts.raised, r.result?.review.counts.pre_existing, r.result?.outcome.endsWith("findings=0/0")], ["READY_TO_LAND", "pre-existing", 0, 1, true], "sprint_flow.py: it lands, counted apart, and stays out of the outcome line");
  check(/^— no material issues found in this change/.test(r.result?.review_record[0] ?? "") && /^- Important \(review\) old\.ts:40 — unchecked cast — pre-existing: .*docs\/TODOS\.md$/.test(r.result?.review_record[1] ?? ""), `sprint_flow.py: the record says the change is clean, then lists it for TODOS: ${JSON.stringify(r.result?.review_record)}`);
  r = go({ findings: [{ ...PRE, severity: "Critical" }], summary: "s" });
  eq([r.result?.status, r.result?.review.counts.open], ["READY_TO_LAND", 0], "sprint_flow.py: a pre-existing Critical does not park the sprint");

  r = go({ findings: [PRE, finding({ also_at: ["b.ts:7", "c.ts:12"] })], summary: "s", reviewed_head: HEAD });
  eq([roles(r).filter((x) => x.startsWith("verify:")).length, r.result?.status, r.result?.review.counts.raised, r.result?.review.counts.pre_existing, r.result?.review.counts.fixed], [1, "READY_TO_LAND", 1, 1, 1], "sprint_flow.py: a mixed review verifies and fixes only the finding about this diff");
  check(r.calls.find((c) => (c.role ?? "").startsWith("fix:")).prompt.includes("a.ts:3 (also at b.ts:7, c.ts:12) — null crash") && r.result.review_record.some((l) => l.includes("a.ts:3 (also at b.ts:7, c.ts:12)")) && r.result.review.findings[1].also_at.length === 2, "sprint_flow.py: a class finding lists every place in the fix prompt, the record and the summary");

  check(["verify:", "recheck:"].every((l) => r.calls.find((c) => (c.role ?? "").startsWith(l)).prompt.includes("a.ts:3 (also at b.ts:7, c.ts:12)")), "sprint_flow.py: the verifier and the re-check are told every place of a class finding");

  // the re-check looks at the fix commits only, from the commit the review read
  const rc = r.calls.find((c) => (c.role ?? "").startsWith("recheck:")).prompt;
  check(rc.includes(`diff ${HEAD}..HEAD`) && !rc.includes("main...HEAD") && /not re-opened/.test(rc) && /broke something it touched/.test(rc), `sprint_flow.py: the re-check is scoped to <reviewed_head>..HEAD and told what is out of scope: ${rc}`);
  check(r.calls.find((c) => (c.role ?? "").startsWith("verify:")).prompt.includes("diff main...HEAD"), "sprint_flow.py: the first verification still sees the sprint diff");
  for (const head of [undefined, "HEAD; rm -rf /"]) {
    r = go({ findings: [finding()], summary: "s", ...(head ? { reviewed_head: head } : {}) });
    const rc2 = r.calls.find((c) => (c.role ?? "").startsWith("recheck:")).prompt;
    check(rc2.includes("diff main...HEAD") && !rc2.includes("rm -rf"), `sprint_flow.py: reviewed_head ${JSON.stringify(head)} falls back to the sprint diff`);
  }
}

// ---------------------------------------------------------------- sprint_flow.py: one verifier per round, spikes (v1.33.0)
{
  const ROUTING = JSON.parse(readFileSync(join(REPO, "full-overlay/scripts/sprint/routing.json"), "utf8"));
  const args = (sprint = {}, extra = {}) => ({ waveId: "W-1", repoRoot: "/r", ledgerDir: "/r/l/", mode: "wave", autonomy: "gated", routing: ROUTING, sprint: { id: "S-001", worktree: "/r/wt/S-001-x", risk: "low", tier: "standard", ...sprint }, ...extra });
  const doneSt = (stage, extra = {}) => ({ status: "DONE", stage, sprint: "S-001", worktree: "/r/wt/S-001-x", commits: ["abc S-001: ok"], gate: "gate ok", close_check: "SUMMARY ok", concerns: "", ...extra });
  const syncOk = { docs_synced: "none: clean", new_docs_registered: "none: no new docs", adr_check: "none: no decision", doc_edits: [], adr_needed: "no", evidence: "ok" };
  const f = (severity, n) => ({ severity, confidence: 9, location: `a${n}.ts:1`, quote: "bad()", description: `issue ${n}`, fix: "guard" });
  const idsIn = (p) => [...p.matchAll(/^(F\d+)$/gm)].map((m) => m[1]);
  const base = [
    { role_exact: "exec:S-001", returns: doneSt("execute") },
    { type_name: "doc-sync", returns: syncOk },
    { role_exact: "close:S-001", returns: doneSt("close") },
  ];
  const roles = (r) => r.calls.map((c) => c.role ?? "");

  // F1 Critical, F2..F8 Important (7), F9 Critical, F10 Minor
  const found = [f("Critical", 1), ...[2, 3, 4, 5, 6, 7, 8].map((n) => f("Important", n)), f("Critical", 9), f("Minor", 10)];
  // the harness shim answers every id in a prompt with a flat verdict; F3 / F5 get their own verdicts via roles
  let r = runPyWorkflow(
    "full-overlay/.agents/workflows/sprint_flow.py",
    {
      args: args(),
      agents: [
        ...base,
        { role_exact: "verify:S-001#batch1", returns: { verdicts: [{ id: "F99", verdict: "refuted", evidence: "e", note: "n" }, { id: "F2", verdict: "confirmed", evidence: "e", note: "first" }, { id: "F2", verdict: "refuted", evidence: "e", note: "second" }, { id: "F3", verdict: "refuted", evidence: "a3.ts:1", note: "handled", method: "ran", command: "node t.js", output: "ok" }, { id: "F4", verdict: "downgrade-minor", evidence: "e", note: "cosmetic" }, { id: "F6", verdict: "confirmed", evidence: "e", note: "real" }, { id: "F7", verdict: "confirmed", evidence: "e", note: "real" }] } },
        { role_prefix: "verify:", returns: { verdict: "confirmed", evidence: "e", note: "real" } },
        { role_prefix: "fix:", returns: doneSt("fix", { fixes: ["F1", "F2", "F5", "F6", "F7", "F8", "F9"].map((id) => ({ id, disposition: "fixed", detail: "def" })) }) },
        { role_prefix: "recheck:", returns: { resolved: true, evidence: "guarded" } },
      ],
    },
    { review: { findings: found, summary: "many" } },
  );
  const v = r.calls.filter((c) => (c.role ?? "").startsWith("verify:"));
  eq(v.map((c) => c.role), ["verify:S-001#1", "verify:S-001#9", "verify:S-001#batch1", "verify:S-001#batch2"], "sprint_flow.py: each Critical gets its own verifier; the Important findings share one, six to a verifier");
  eq(v.map((c) => idsIn(c.prompt)), [["F1"], ["F9"], ["F2", "F3", "F4", "F5", "F6", "F7"], ["F8"]], "sprint_flow.py: the verifier prompts name exactly their own findings (the Minor goes to none)");
  check(v.every((c) => c.type_name === "finding-verifier" && c.model === "flash"), "sprint_flow.py: verifiers run on the routed Gemini tier");
  check(/Judge each finding on its own evidence/.test(v[2].prompt) && /exactly one verdict per finding id/.test(v[2].prompt) && /treated as unverified/.test(v[2].prompt) && !/Judge each finding/.test(v[0].prompt), "sprint_flow.py: a batch prompt says to refute each finding on its own evidence; a Critical's prompt does not");
  const byId = Object.fromEntries((r.result?.review.findings ?? []).map((x) => [x.id, x]));
  eq([byId.F3?.disposition, byId.F3?.method, byId.F4?.severity, byId.F4?.disposition, byId.F10?.disposition], ["refuted", "ran", "Minor", "noted", "noted"], "sprint_flow.py: each finding takes its own verdict from the batch");
  eq(byId.F2?.disposition, "fixed", "sprint_flow.py: the first verdict for an id wins and an unknown id is ignored");
  check(r.calls.find((c) => (c.role ?? "").startsWith("fix:")).prompt.includes("F5 [Important, unverified]"), "sprint_flow.py: a finding the batch returned no verdict for is unverified");
  const rc = r.calls.filter((c) => (c.role ?? "").startsWith("recheck:"));
  eq(rc.map((c) => c.role), ["recheck:S-001:F1", "recheck:S-001:F9", "recheck:S-001:batch1"], "sprint_flow.py: the re-check gives a Critical its own verifier and batches the Important findings");
  eq(idsIn(rc[2].prompt), ["F2", "F5", "F6", "F7", "F8"], "sprint_flow.py: the re-check batch holds the open Important findings only");
  eq([r.result?.status, r.result?.review.counts.fixed, r.result?.review.counts.open], ["READY_TO_LAND", 7, 0], "sprint_flow.py: every confirmed finding lands fixed via the batched re-check");

  // a re-check batch that omits a finding leaves it open; a dead verifier leaves its batch unverified
  r = runPyWorkflow(
    "full-overlay/.agents/workflows/sprint_flow.py",
    { args: args(), agents: [...base, { role_prefix: "verify:", returns: { verdicts: [{ id: "F1", verdict: "confirmed", evidence: "e", note: "n" }, { id: "F2", verdict: "confirmed", evidence: "e", note: "n" }] } }, { role_prefix: "fix:", returns: doneSt("fix", { fixes: [{ id: "F1", disposition: "fixed", detail: "d" }, { id: "F2", disposition: "fixed", detail: "d" }] }) }, { role_prefix: "recheck:", returns: { results: [{ id: "F1", resolved: true, evidence: "ok" }] } }] },
    { review: { findings: [f("Important", 1), f("Important", 2)], summary: "s" } },
  );
  eq([r.result?.status, r.result?.review.findings.map((x) => x.disposition)], ["PARKED", ["fixed", "open"]], "sprint_flow.py: a re-check with no result for a finding leaves that finding open");
  r = runPyWorkflow(
    "full-overlay/.agents/workflows/sprint_flow.py",
    { args: args(), agents: [...base, { role_prefix: "verify:", raise: "verifier died" }, { role_prefix: "fix:", returns: doneSt("fix", { fixes: [{ id: "F1", disposition: "fixed", detail: "d" }, { id: "F2", disposition: "fixed", detail: "d" }] }) }, { role_prefix: "recheck:", returns: { resolved: true, evidence: "ok" } }] },
    { review: { findings: [f("Important", 1), f("Important", 2)], summary: "s" } },
  );
  eq([r.result?.status, roles(r).filter((x) => x.startsWith("verify:")).length, r.result?.review.counts.refuted], ["READY_TO_LAND", 1, 0], "sprint_flow.py: two Important findings cost one verifier; a dead verifier refutes nothing");
  const fixPrompt = r.calls.find((c) => (c.role ?? "").startsWith("fix:")).prompt;
  check(fixPrompt.includes("F1 [Important, unverified]") && fixPrompt.includes("F2 [Important, unverified]"), "sprint_flow.py: a dead verifier leaves both findings unverified");
  r = runPyWorkflow("full-overlay/.agents/workflows/sprint_flow.py", { args: args(), agents: [...base, { role_prefix: "verify:", returns: { verdict: "refuted", evidence: "e", note: "n" } }] }, { review: { findings: [1, 2, 3, 4, 5, 6].map((n) => f("Important", n)), summary: "s" } });
  eq(roles(r).filter((x) => x.startsWith("verify:")).length, 1, "sprint_flow.py: six Important findings are a single verifier");

  // spikes: one lens whatever the risk
  for (const risk of ["low", "high"]) {
    r = runPyWorkflow("full-overlay/.agents/workflows/sprint_flow.py", { args: args({ risk, kind: "spike" }), agents: base }, { "*": { findings: [], summary: "no material issues found" } });
    eq([r.crCalls.map((c) => c.lens), r.crCalls.map((c) => c.risk)], [["spike"], [risk]], `sprint_flow.py: a ${risk}-risk spike is reviewed by the one spike lens and keeps --risk ${risk}`);
    check(/spike review/.test(r.result?.review_record[0] ?? "") && !/high-risk deep pass/.test(r.result?.review_record[0] ?? ""), "sprint_flow.py: a clean spike record names the spike review");
  }
  r = runPyWorkflow("full-overlay/.agents/workflows/sprint_flow.py", { args: args({}, { kind: "spike" }), agents: base }, { "*": { findings: [], summary: "clean" } });
  eq(r.crCalls.map((c) => c.lens), ["spike"], "sprint_flow.py: a top-level args.kind: spike is accepted");
  r = runPyWorkflow("full-overlay/.agents/workflows/sprint_flow.py", { args: args({ risk: "high", kind: "feature" }), agents: base }, { "*": { findings: [], summary: "clean" } });
  eq(r.crCalls.map((c) => c.lens).sort(), ["correctness", "security", "tests"], "sprint_flow.py: a kind other than spike is an ordinary sprint");
  r = runPyWorkflow("full-overlay/.agents/workflows/sprint_flow.py", { args: args({ risk: "high" }), agents: base }, { "*": { findings: [], summary: "clean" } });
  eq(r.crCalls.length, 3, "sprint_flow.py: no kind is an ordinary sprint");
}

// ---------------------------------------------------------------- sprint_flow.py: the decider (v1.29.0)
// Mirrors the Claude workflow's decider block in tests/test-workflows.mjs, on the Antigravity tree.
{
  const SHIPPED = JSON.parse(readFileSync(join(REPO, "full-overlay/scripts/sprint/routing.json"), "utf8"));
  const off = { ...SHIPPED, decider: { ...SHIPPED.decider, enabled: false } };
  const args = (routing = SHIPPED, sprint = {}) => ({ waveId: "W-1", repoRoot: "/r", ledgerDir: "/r/l/", mode: "wave", autonomy: "gated", routing, sprint: { id: "S-001", worktree: "/r/wt/S-001-x", risk: "low", tier: "standard", ...sprint } });
  const doneSt = (stage) => ({ status: "DONE", stage, sprint: "S-001", worktree: "/r/wt/S-001-x", commits: ["abc S-001: ok"], gate: "gate ok", close_check: "SUMMARY ok", concerns: "" });
  const BLOCKED = { status: "BLOCKED", stage: "execute", sprint: "S-001", worktree: "/r/wt/S-001-x", commits: [], gate: "", close_check: "", concerns: "", question: { question: "which cache?", context: "src/a.ts:1", options: ["lru", "ttl"], default: "lru" } };
  const syncOk = { docs_synced: "none: clean", new_docs_registered: "none: no new docs", adr_check: "none: no decision", doc_edits: [], adr_needed: "no", evidence: "ok" };
  const adm = { allowed: true, reason: "ok", admission: "S-001-abc123", model: "fable", effort: "xhigh" };
  const rec = "- 2026-12-15 (wave, taste, decider): use lru — principle: p — rejected: ttl — undo: swap — by: fable/xhigh, confidence 9/10, second opinion none";
  const settled = (o = {}) => ({ outcome: "decided", settled_by: "decider.mjs", admission: "S-001-abc123", sprint: "S-001", chosen: "a", decision: "use lru", confidence: 9, second_opinion: { status: "none" }, record: rec, ...o });
  const classed = (o = {}) => ({ class: "taste", decision: "", principle: "ladder", needs: "none", needs_detail: "", record: "", admission: adm, ...o });
  const play = (arbiter, decider, extra = []) => [
    { role_exact: "exec:S-001", once: true, returns: BLOCKED },
    { role_exact: "exec:S-001", returns: doneSt("execute") },
    { type_name: "arbiter", returns: arbiter },
    ...(decider === undefined ? [] : [{ type_name: "decider", returns: decider }]),
    { type_name: "doc-sync", returns: syncOk },
    { role_exact: "close:S-001", returns: doneSt("close") },
    ...extra,
  ];
  const go = (a, agents) => runPyWorkflow("full-overlay/.agents/workflows/sprint_flow.py", { args: a, agents }, { review: { findings: [], summary: "no material issues found" } });
  const types = (r) => r.calls.map((c) => c.type_name);
  const parked = (r) => [r.result?.status, r.result?.question?.from, r.result?.question?.class, r.result?.decisions];

  let r = go(args(), play(classed(), settled()));
  eq([r.result?.status, r.result?.decisions, r.result?.decider.map((d) => d.outcome)], ["READY_TO_LAND", [rec], ["decided"]], "sprint_flow.py decider: an admitted taste question is answered by one decider call and recorded");
  const dc = r.calls.find((c) => c.type_name === "decider");
  eq([dc?.model, dc?.role], ["pro", "decider:S-001"], "sprint_flow.py decider: runs on Antigravity's strongest tier (pro)");
  check(/--host gemini/.test(dc?.prompt ?? "") && dc.prompt.includes("--admission S-001-abc123") && dc.prompt.includes("a) lru") && dc.prompt.includes(".agents/agents/decider.md"), "sprint_flow.py decider: host gemini, admission id, labelled options, its own agent file");
  const ar = r.calls.find((c) => c.type_name === "arbiter");
  check(/DECIDER MODE: classify only/.test(ar.prompt) && /--class taste --tier standard --risk low --options 2/.test(ar.prompt), "sprint_flow.py decider: the arbiter classifies only and runs admit with tier, risk, option count");
  check(r.calls.find((c) => c.role === "exec:S-001" && /ANSWER: use lru/.test(c.prompt)), "sprint_flow.py decider: the executor continues with the answer");

  r = go(args(), play({ class: "reserved", decision: "", principle: "security", needs: "none", needs_detail: "", record: "", admission: adm, ask_user: { question: "relax auth?", stake: "s", options: ["no", "yes"], recommended: "no" } }));
  eq([parked(r), types(r).includes("decider")], [["PARKED", "arbiter", "reserved", []], false], "sprint_flow.py decider: a reserved question never reaches the decider (even with an admission attached)");

  const arbTaste = { class: "taste", decision: "use lru", principle: "ladder", rejected: "ttl", undo: "swap", needs: "none", needs_detail: "", record: "- 2026-11-12 (wave, taste, arbiter): use lru — principle: ladder — rejected: ttl — undo: swap" };
  const twice = (first, second) => [
    { role_exact: "exec:S-001", once: true, returns: BLOCKED },
    { role_exact: "exec:S-001", returns: doneSt("execute") },
    { type_name: "arbiter", once: true, returns: first },
    { type_name: "arbiter", returns: second },
    { type_name: "doc-sync", returns: syncOk },
    { role_exact: "close:S-001", returns: doneSt("close") },
  ];
  for (const reason of ["excluded-tier-critical", "excluded-risk-high"]) {
    r = go(args(), twice(classed({ admission: { allowed: false, reason, admission: null } }), arbTaste));
    eq([r.result?.status, r.result?.decisions, types(r).filter((t) => t === "arbiter").length, types(r).includes("decider")], ["READY_TO_LAND", [arbTaste.record], 2, false], `sprint_flow.py decider: ${reason} is not parked: the arbiter rules it, as before 1.29.0`);
    check(!/DECIDER MODE/.test(r.calls.filter((c) => c.type_name === "arbiter")[1].prompt) && r.result?.decider.map((d) => d.outcome).join() === "arbiter-ruled", `sprint_flow.py decider: ${reason}: the second arbiter call is the plain one, and the run lists it`);
  }
  r = go(args(), twice(classed({ admission: { allowed: false, reason: "excluded-tier-critical", admission: null } }), { class: "reserved", decision: "", principle: "p", needs: "none", needs_detail: "", record: "", ask_user: { question: "which cache?", options: ["lru", "ttl"] } }));
  eq(parked(r), ["PARKED", "arbiter", "reserved", []], "sprint_flow.py decider: an excluded question the plain arbiter calls reserved parks as reserved");

  for (const [why, admission] of [["cap", { allowed: false, reason: "cap", admission: null }], ["fewer-than-two-options", { allowed: false, reason: "fewer-than-two-options", admission: null }], ["no admission", undefined]]) {
    r = go(args(), play(classed({ admission })));
    check(r.result?.status === "PARKED" && r.result.question.from === "decider" && r.result.question.class === "taste" && r.result.question.reason.includes(why) && !types(r).includes("decider"), `sprint_flow.py decider: not admitted (${why}) parks for the user`);
  }
  r = go(args(SHIPPED, { tier: "critical" }), play(classed()));
  check(/--tier critical/.test(r.calls.find((c) => c.type_name === "arbiter").prompt), "sprint_flow.py decider: the admit command carries the real tier (the script refuses critical)");
  r = go(args(SHIPPED, { risk: "high" }), play(classed()));
  check(/--risk high/.test(r.calls.find((c) => c.type_name === "arbiter").prompt), "sprint_flow.py decider: …and the real risk (the script refuses high)");

  r = go(args(), play(classed(), { outcome: "escalate", settled_by: "decider.mjs", admission: "S-001-abc123", class: "reserved", kind: "reserved", reason: "upward-reclass", positions: [] }));
  eq(parked(r), ["PARKED", "decider", "reserved", []], "sprint_flow.py decider: an upward reclassification parks as reserved");
  const two = [{ by: "decider", chosen: "a" }, { by: "second opinion", chosen: "b" }];
  r = go(args(), play(classed(), { outcome: "escalate", settled_by: "decider.mjs", admission: "S-001-abc123", class: "taste", kind: "disagreement", reason: "disagreement", positions: two }));
  eq([parked(r), r.result?.question.positions, r.result?.question.kind], [["PARKED", "decider", "taste", []], two, "disagreement"], "sprint_flow.py decider: a disagreement parks with both positions");
  for (const kind of ["preference", "review"]) {
    r = go(args(), play(classed(), { outcome: "escalate", settled_by: "decider.mjs", admission: "S-001-abc123", class: "taste", kind, reason: "referral", referral_reason: `${kind} because`, referred_by: "decider", positions: two }));
    eq([parked(r), r.result?.question.kind, r.result?.question.referral_reason, r.result?.question.positions.length], [["PARKED", "decider", "taste", []], kind, `${kind} because`, 2], `sprint_flow.py decider: a ${kind} referral parks with its kind, reason and positions, and records nothing`);
    check(r.result?.question.reason.startsWith(`${kind}:`) && r.result?.decider[0].kind === kind, `sprint_flow.py decider: the ${kind} parks with the kind leading the reason`);
  }
  for (const [what, d] of [["no settled_by", settled({ settled_by: "me" })], ["no record", settled({ record: "" })], ["no return", null]]) {
    r = go(args(), play(classed(), d));
    eq([r.result?.status, r.result?.decisions, r.result?.question?.from], ["PARKED", [], "decider"], `sprint_flow.py decider: ${what} → parked, nothing recorded`);
  }

  // off switch: the arbiter decides taste itself and is not told about the decider
  r = go(args(off), play({ class: "taste", decision: "use lru", principle: "ladder", rejected: "ttl", undo: "swap", needs: "none", needs_detail: "", record: "- 2026-12-15 (wave, taste, arbiter): use lru" }));
  check(r.result?.status === "READY_TO_LAND" && !types(r).includes("decider") && !/DECIDER MODE/.test(r.calls.find((c) => c.type_name === "arbiter").prompt) && r.result.decisions[0].includes("arbiter"), "sprint_flow.py decider: enabled:false → the arbiter's own path, byte for byte as before");
}

if (failed) {
  console.error(`test-agy-workflows: ${failed} check(s) failed`);
  process.exit(1);
}
console.log(`test-agy-workflows: all checks passed (${SCRIPTS.length} scripts)`);
