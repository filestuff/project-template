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
import asyncio, json, os, sys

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
        return rule.get("returns")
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
  check(/"required": \["verdict", "evidence", "note"\]/.test(src) && /"method": \{"enum": \["ran", "read"\]\}/.test(src), "sprint_flow.py: VERDICT_SCHEMA gains optional method; required fields unchanged");
}

if (failed) {
  console.error(`test-agy-workflows: ${failed} check(s) failed`);
  process.exit(1);
}
console.log(`test-agy-workflows: all checks passed (${SCRIPTS.length} scripts)`);
