#!/usr/bin/env node
// Tests scripts/sprint/cross-review.mjs: provider/model/effort resolution across all
// roles/tiers/lenses/hosts, JSON & text envelope parsing via mock agy/claude binaries,
// automatic claude -> agy-claude fallback with xhigh -> high clamping, fail-closed errors,
// and CROSS_REVIEW=off opt-out.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const RUNNER = join(REPO, "lite/scripts/sprint/cross-review.mjs");
const FULL_ROUTING_DIR = join(REPO, "full-overlay");

const tmp = mkdtempSync(join(tmpdir(), "cross-review-test-"));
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

function run(args, env = {}) {
  return spawnSync("node", [RUNNER, ...args], {
    encoding: "utf8",
    env: { ...process.env, CROSS_REVIEW: "", ...env },
  });
}

function makeMockBin(name, scriptBody) {
  const p = join(tmp, name);
  writeFileSync(p, `#!/usr/bin/env node\n${scriptBody}\n`);
  chmodSync(p, 0o755);
  return p;
}

// ---------------------------------------------------------------- 1. dry-run routing
{
  // Claude host -> Gemini 4 Neon (High) for design-reviewer
  let r = run([
    "--role", "design-reviewer", "--host", "claude", "--kind", "proposal",
    "--lens", "feasibility", "--artifact", "/tmp/p.md", "--repo-root", FULL_ROUTING_DIR,
    "--json", "--dry-run",
  ]);
  check(r.status === 0, `dry-run claude design-reviewer exited ${r.status}: ${r.stderr}`);
  let p = JSON.parse(r.stdout);
  eq([p.provider, p.transports.length, p.transports[0].transport, p.transports[0].model], ["gemini", 1, "agy", "gemini-4-neon-high"], "claude host design-reviewer -> gemini-4-neon-high via agy");

  // Gemini host -> Claude Opus High (primary claude -p, fallback agy claude-opus-5-5-high)
  r = run([
    "--role", "design-reviewer", "--host", "gemini", "--kind", "plan",
    "--lens", "coverage", "--artifact", "/tmp/p.md", "--repo-root", FULL_ROUTING_DIR,
    "--json", "--dry-run",
  ]);
  p = JSON.parse(r.stdout);
  eq(
    [p.provider, p.transports.map((t) => [t.transport, t.model, t.effort])],
    ["claude", [["claude", "opus", "high"], ["agy-claude", "claude-opus-5-5-high", "high"]]],
    "gemini host design-reviewer -> claude opus/high + agy-claude fallback",
  );

  // Per-tier reviewer routing (both hosts)
  for (const [tier, wantGemini, wantClaudeCli, wantAgyClaude] of [
    ["routine", "gemini-4-hydrogen-high", ["sonnet", "high"], "claude-sonnet-5-5-high"],
    ["standard", "gemini-4-neon-high", ["opus", "high"], "claude-opus-5-5-high"],
    ["complex", "gemini-4-neon-high", ["opus", "high"], "claude-opus-5-5-high"],
    ["critical", "gemini-4-neon-xhigh", ["opus", "xhigh"], "claude-opus-5-5-high"],
  ]) {
    r = run(["--role", "reviewer", "--host", "claude", "--tier", tier, "--lens", "review", "--repo-root", FULL_ROUTING_DIR, "--dry-run"]);
    p = JSON.parse(r.stdout);
    eq(p.transports[0].model, wantGemini, `claude host reviewer tier=${tier} -> ${wantGemini}`);

    r = run(["--role", "reviewer", "--host", "gemini", "--tier", tier, "--lens", "review", "--repo-root", FULL_ROUTING_DIR, "--dry-run"]);
    p = JSON.parse(r.stdout);
    eq([p.transports[0].model, p.transports[0].effort], wantClaudeCli, `gemini host reviewer tier=${tier} primary -> ${wantClaudeCli}`);
    eq(p.transports[1].model, wantAgyClaude, `gemini host reviewer tier=${tier} fallback -> ${wantAgyClaude}`);
  }

  // reviewer_lens.tests: cheaper model below critical, full reviewer on critical
  r = run(["--role", "reviewer", "--host", "claude", "--tier", "standard", "--lens", "tests", "--repo-root", FULL_ROUTING_DIR, "--dry-run"]);
  eq(JSON.parse(r.stdout).transports[0].model, "gemini-4-hydrogen-high", "tests lens on standard -> gemini-4-hydrogen-high");

  r = run(["--role", "reviewer", "--host", "claude", "--tier", "critical", "--lens", "tests", "--repo-root", FULL_ROUTING_DIR, "--dry-run"]);
  eq(JSON.parse(r.stdout).transports[0].model, "gemini-4-neon-xhigh", "tests lens on critical -> gemini-4-neon-xhigh (except=[critical])");

  // --no-fallback removes agy-claude
  r = run(["--role", "reviewer", "--host", "gemini", "--tier", "standard", "--no-fallback", "--repo-root", FULL_ROUTING_DIR, "--dry-run"]);
  eq(JSON.parse(r.stdout).transports.length, 1, "--no-fallback keeps only native claude CLI");

  // Works without routing.json (lite tier built-in defaults)
  const liteDir = join(tmp, "lite-repo");
  mkdirSync(liteDir, { recursive: true });
  r = run(["--role", "reviewer", "--host", "claude", "--tier", "standard", "--repo-root", liteDir, "--dry-run"]);
  eq(JSON.parse(r.stdout).transports[0].model, "gemini-4-neon-high", "lite tier uses built-in routing defaults");
}

// ---------------------------------------------------------------- 2. mock CLI execution
const mockAgyOk = makeMockBin(
  "mock-agy-ok",
  `
const args = process.argv.slice(2);
const model = args[args.indexOf("--model") + 1];
const hasSchema = args.includes("--json-schema");
const prompt = args[args.indexOf("-p") + 1] || "";
const isDesign = prompt.includes("design reviewer");
const structured = isDesign
  ? { lens: "feasibility", score: 9, findings: [], summary: "solid (" + model + ")" }
  : { findings: [], summary: "no material issues found (" + model + ")" };
process.stdout.write(JSON.stringify({
  status: "SUCCESS",
  response: hasSchema ? JSON.stringify(structured) : "Clean review from " + model,
  ...(hasSchema ? { structured_output: structured } : {}),
}));
`,
);

const mockClaudeOk = makeMockBin(
  "mock-claude-ok",
  `
const args = process.argv.slice(2);
const model = args[args.indexOf("--model") + 1];
const effort = args[args.indexOf("--effort") + 1];
const hasSchema = args.includes("--json-schema");
const structured = { findings: [{ severity: "Important", confidence: 8, location: "a.js:1", quote: "x()", description: "missing check", fix: "check it" }], summary: "one finding (" + model + "/" + effort + ")" };
process.stdout.write(JSON.stringify({
  is_error: false,
  result: hasSchema ? JSON.stringify(structured) : "Claude review text (" + model + "/" + effort + ")",
  ...(hasSchema ? { structured_output: structured } : {}),
}));
`,
);

const mockFail = makeMockBin("mock-fail", `process.stderr.write("auth expired\\n"); process.exit(1);`);

// Claude host -> Gemini structured JSON
{
  const r = run(
    ["--role", "design-reviewer", "--host", "claude", "--kind", "proposal", "--lens", "feasibility", "--artifact", "/tmp/p.md", "--repo-root", FULL_ROUTING_DIR, "--json"],
    { CROSS_REVIEW_AGY_BIN: mockAgyOk },
  );
  check(r.status === 0, `mock agy design-reviewer failed: ${r.stderr}`);
  const out = JSON.parse(r.stdout);
  eq([out.lens, out.score], ["feasibility", 9], "parses agy structured_output");
  check(/provider=gemini transport=agy model=gemini-4-neon-high/.test(r.stderr), `stderr logs attribution: ${r.stderr}`);
}

// Gemini host -> Claude structured JSON (primary claude -p)
{
  const r = run(
    ["--role", "reviewer", "--host", "gemini", "--tier", "critical", "--lens", "security", "--worktree", "/tmp/wt", "--repo-root", FULL_ROUTING_DIR, "--json"],
    { CROSS_REVIEW_CLAUDE_BIN: mockClaudeOk, CROSS_REVIEW_AGY_BIN: mockAgyOk },
  );
  check(r.status === 0, `mock claude reviewer failed: ${r.stderr}`);
  const out = JSON.parse(r.stdout);
  eq(out.findings.length, 1, "parses claude structured_output");
  check(/opus\/xhigh/.test(out.summary), `passed opus/xhigh to claude: ${out.summary}`);
  check(/provider=claude transport=claude model=opus effort=xhigh/.test(r.stderr), `stderr logs claude transport: ${r.stderr}`);
}

// Gemini host -> claude missing/failing -> falls back to agy claude-opus-5-5-high (clamped from xhigh)
{
  const r = run(
    ["--role", "reviewer", "--host", "gemini", "--tier", "critical", "--lens", "security", "--worktree", "/tmp/wt", "--repo-root", FULL_ROUTING_DIR, "--json"],
    { CROSS_REVIEW_CLAUDE_BIN: mockFail, CROSS_REVIEW_AGY_BIN: mockAgyOk },
  );
  check(r.status === 0, `fallback to agy-claude failed: ${r.stderr}`);
  const out = JSON.parse(r.stdout);
  check(/claude-opus-5-5-high/.test(out.summary), `fallback clamped xhigh -> claude-opus-5-5-high: ${out.summary}`);
  check(/transport=agy-claude model=claude-opus-5-5-high/.test(r.stderr), `stderr logs agy-claude fallback: ${r.stderr}`);
}

// Text mode includes attribution comment
{
  const r = run(
    ["--role", "reviewer", "--host", "gemini", "--tier", "standard", "--worktree", "/tmp/wt", "--repo-root", FULL_ROUTING_DIR],
    { CROSS_REVIEW_CLAUDE_BIN: mockClaudeOk },
  );
  check(r.status === 0 && r.stdout.startsWith("<!-- reviewed-by: opus (claude via claude) -->"), `text mode attribution header: ${r.stdout}`);
}

// Fail-closed when all transports fail
{
  const r = run(
    ["--role", "reviewer", "--host", "gemini", "--tier", "standard", "--worktree", "/tmp/wt", "--repo-root", FULL_ROUTING_DIR, "--json"],
    { CROSS_REVIEW_CLAUDE_BIN: mockFail, CROSS_REVIEW_AGY_BIN: mockFail },
  );
  check(r.status === 1, `should fail closed with exit 1, got ${r.status}`);
  const err = JSON.parse(r.stderr);
  check(err.ok === false && err.attempts.length === 2, `structured error lists both failed attempts: ${r.stderr}`);
}

// CROSS_REVIEW=off exits 4
{
  const r = run(["--role", "reviewer", "--host", "claude", "--dry-run"], { CROSS_REVIEW: "off" });
  check(r.status === 4, `CROSS_REVIEW=off must exit 4, got ${r.status}`);
}

// Sprint-file glob is resolved, the learnings command matches the Claude allowlist, and a
// successful --json run leaves no temp dir behind (v1.22.2)
{
  const wt = join(tmp, "wt-glob");
  mkdirSync(join(wt, "docs/sprints/in-progress"), { recursive: true });
  writeFileSync(join(wt, "docs/sprints/in-progress/S-033-calibration.md"), "x");
  const childTmp = join(tmp, "child-tmp");
  mkdirSync(childTmp);
  const echoPrompt = makeMockBin(
    "agy-echo-prompt",
    'const prompt = process.argv[process.argv.indexOf("-p") + 1];\nconsole.log(JSON.stringify({ status: "SUCCESS", structured_output: { findings: [], summary: prompt } }));',
  );
  const base = ["--role", "reviewer", "--host", "claude", "--tier", "standard", "--worktree", wt, "--repo-root", FULL_ROUTING_DIR, "--json"];
  let r = run([...base, "--sprint-file", join(wt, "docs/sprints/in-progress/S-033-*.md")], { CROSS_REVIEW_AGY_BIN: echoPrompt, TMPDIR: childTmp });
  check(r.status === 0, `glob run exited ${r.status}: ${r.stderr}`);
  const prompt = JSON.parse(r.stdout).summary;
  check(prompt.includes(join(wt, "docs/sprints/in-progress/S-033-calibration.md")), "a unique --sprint-file glob resolves to the real file");
  check(!prompt.includes("S-033-*.md"), "the literal glob never reaches the reviewer when it resolves");
  check(prompt.includes("node scripts/sprint/learnings.mjs --root"), "learnings command is the relative form the Claude allowlist permits");
  eq(readdirSync(childTmp), [], "a successful --json run removes its schema temp dir");

  r = run([...base, "--sprint-file", join(wt, "docs/sprints/in-progress/S-999-*.md")], { CROSS_REVIEW_AGY_BIN: echoPrompt, TMPDIR: childTmp });
  check(JSON.parse(r.stdout).summary.includes("S-999-*.md"), "an unmatched glob is passed through unchanged");
}

if (failed) {
  console.error(`test-cross-review: ${failed} check(s) failed`);
  process.exit(1);
}
console.log("test-cross-review: all checks passed");
