#!/usr/bin/env node
// agents.mjs turns the hook-written event log into "who is running, for how long" — the
// only view of a wave's agents that does not depend on the orchestrator's own notes.
// Covers: running vs finished pairing, per-type counts and durations, --since, --json,
// a torn line, a stop with no start, and a repo with no log at all.
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "full-overlay", "scripts", "sprint", "agents.mjs");
const tmp = mkdtempSync(join(tmpdir(), "agents-"));
let failed = 0;
const check = (c, m) => { if (!c) { failed++; console.error(`FAIL ${m}`); } };
const run = (...a) => execFileSync("node", [SCRIPT, "--root", tmp, ...a], { encoding: "utf8" });
try {
  check(/running: none/.test(run()) && /0 running, 0 finished/.test(run()), "no log → nothing running, exit 0");
  mkdirSync(join(tmp, ".claude/sprint-orchestration"), { recursive: true });
  const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
  const ev = (event, type, id, min) => JSON.stringify({ ts: ago(min), event, agent_type: type, agent_id: id, session_id: "s" });
  writeFileSync(join(tmp, ".claude/sprint-orchestration/events.jsonl"), [
    ev("start", "sprint-executor", "e1", 60), ev("stop", "sprint-executor", "e1", 40),   // 20 min
    ev("start", "sprint-executor", "e2", 50), ev("stop", "sprint-executor", "e2", 40),   // 10 min
    ev("start", "reviewer", "r1", 30), ev("stop", "reviewer", "r1", 28),                 // 2 min
    ev("start", "sprint-executor", "e3", 25),                                            // still running
    ev("start", "arbiter", "a1", 3),                                                     // still running
    ev("stop", "doc-sync", "d0", 2),                                                     // stop with no start
    '{"ts":"torn line',
    "",
  ].join("\n"));
  const out = run();
  check(/SUMMARY agents: 2 running, 4 finished/.test(out), `summary:\n${out}`);
  const lines = out.split("\n").filter((l) => l.startsWith("running:"));
  check(lines.length === 2 && /sprint-executor\s+25m\s+\(e3/.test(lines[0]) && /arbiter\s+3m\s+\(a1/.test(lines[1]), `running agents, oldest first, with age:\n${out}`);
  check(/finished: sprint-executor\s+×2\s+avg 15m\s+max 20m/.test(out), `per-type count and durations:\n${out}`);
  check(/finished: reviewer\s+×1\s+avg 2m\s+max 2m/.test(out) && /finished: doc-sync\s+×1\s+avg \?\s+max \?/.test(out), `a stop with no start is counted without a duration:\n${out}`);
  const j = JSON.parse(run("--json"));
  check(j.running.length === 2 && j.finished["sprint-executor"].finished === 2 && Math.abs(j.finished["sprint-executor"].avg_ms - 900_000) < 2000 && j.finished["doc-sync"].avg_ms === null, "--json shape");
  check(/1 running, 1 finished/.test(run("--since", ago(10))), "--since drops older events");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
// ---- v1.25.0: the workflow-integration wiring in the agent definitions (both trees stay equivalent) ----
{
  const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
  const read = (rel) => readFileSync(join(REPO, rel), "utf8");
  const has = (rel, label, ...res) => { const t = read(rel); for (const re of res) check(re.test(t), `${rel}: ${label} (${re})`); };
  const pair = (name, base, label, ...res) => { for (const tree of [".claude", ".agents"]) has(`${base}/${tree}/agents/${name}.md`, label, ...res); };

  // finding-verifier: runs the repro (read-only on tracked files), reports method
  pair("finding-verifier", "lite", "runs repros, scratch in a temp dir, labels the method", /\brepro\b/, /mktemp -d/, /Never modify a tracked file/, /method: read/, /^METHOD: ran \| read$/m, /^COMMAND:/m, /^OUTPUT:/m, /does \*\*not\*\* show the claimed failure → `refuted`/);
  const vClaude = read("lite/.claude/agents/finding-verifier.md");
  check(/^tools: .*Bash/m.test(vClaude) && !/^tools: .*\b(Edit|Write)\b/m.test(vClaude), "finding-verifier (claude): can run commands, has no Edit/Write tool");
  const vAgy = read("lite/.agents/agents/finding-verifier.md");
  check(/run_command/.test(vAgy) && !/edit_file|write_file/.test(vAgy) && /commandExecutionPolicy: auto/.test(vAgy), "finding-verifier (agy): can run commands (not sandboxed), has no edit/write tool");

  // sprint-executor: principles + structure first, failing first, levels, the bar is the whole bar
  pair("sprint-executor", "full-overlay", "principles, failing-first, levels, the bar", /docs\/principles\/README\.md/, /state machine/, /one owner per piece of\s+state/, /citation with no\s+decision/, /Failing-first/, /prefer no new test over a bad one/, /never fake one/, /\[unproven\]/, /\[reproduced\]/, /the whole bar/, /no gate, sign-off or review round/);

  // sprint-planner / brief-auditor: the one safety fact for risk: high
  pair("sprint-planner", "full-overlay", "reads blast-radius and writes Safe because", /blast-radius\/SKILL\.md/, /Safe because/, /\[unproven\]/);
  pair("brief-auditor", "lite", "requires a specific Safe because on risk: high", /Safe because/, /blast-radius/, /\*\*blocking\*\*/);
  // brief-auditor on the audit route stands in for the planner's verification: citations, touches, tier
  pair("brief-auditor", "lite", "audit route: spot-checks citations and symbols, touches against Files, confirms every tier, returns questions", /## Audit route/, /Route: audit/, /citation does not resolve/, /touches does not cover/, /tier: standard is too low/, /TIER:/, /QUESTIONS:/, /more than three unchecked/, /CROSS_SPRINT:/, /CONTRACT_DRIFT:/, /wave roster/, /you do not resolve/);
  pair("sprint-planner", "full-overlay", "audit route: a failed audit gets the full pass, not only the repair", /cold-read audit came first/, /duties 1.9 in full/);

  // reviewer: the sharper lenses and repro (claude carries the in-agent text; agy defers to the runner)
  has("lite/.claude/agents/reviewer.md", "sharper lenses + repro", /two-edit test/, /bug-hider/, /fix-root-causes\.md/, /migrate-callers-then-delete-legacy-apis\.md/, /test-behavior-not-implementation\.md/, /repro/);
  has("lite/.agents/agents/reviewer.md", "defers lens text to the runner, mentions repro", /two-edit test/, /repro/);

  // learnings → enforcement pointers
  for (const f of ["lite/.claude/skills/review/SKILL.md", "lite/.agents/skills/review/SKILL.md", "lite/docs/sprints/PROTOCOL.md", "full-overlay/docs/sprints/PROTOCOL.md", "full-overlay/docs/sprints/orchestration/wave-close.md"]) has(f, "RECURRING points at /correct", /\/correct/);
  for (const f of ["lite/docs/sprints/PROTOCOL.md", "full-overlay/docs/sprints/PROTOCOL.md"]) has(f, "execution phase", /docs\/principles\/README\.md/, /Failing-first/, /\[read\|ran\|reproduced\|unproven\]/);
  has("full-overlay/docs/sprints/orchestration/run-returns.md", "land output surfaces unproven items and review method", /UNPROVEN/, /\[method: ran/);
  has("lite/docs/sprints/sprint-file-guide.md", "guide documents levels, failing-first and the safety fact", /Evidence level/, /Failing-first/, /Safe because/, /safety-fact-missing/);
  has("lite/docs/sprints/SPRINT_TEMPLATE.md", "template Production notes carries Safe because", /- Safe because:/);
}

if (failed) { console.error(`test-agents: ${failed} check(s) failed`); process.exit(1); }
console.log("test-agents: all checks passed");
