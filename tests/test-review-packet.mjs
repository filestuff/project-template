#!/usr/bin/env node
// Tests the v1.39.0 Gemini cost work: scripts/sprint/review-packet.mjs (what a packet holds, and that
// nothing is dropped silently), how cross-review.mjs runs a packet review (a read-only agent, no
// structured-output flag, a reply that is checked), the deny rules on every other agy call, the
// `agy usage` pre-flight with its weekly reserve, and the shared deadline.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readAgyUsage } from "../lite/scripts/sprint/agy-usage.mjs";
import { buildPacket, changedSymbols, parseDiffSpec } from "../lite/scripts/sprint/review-packet.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const RUNNER = join(REPO, "lite/scripts/sprint/cross-review.mjs");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "review-packet-test-")));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));

let failed = 0;
const check = (cond, msg) => {
  if (!cond) {
    failed++;
    console.error(`FAIL ${msg}`);
  }
};
const eq = (a, b, msg) => check(JSON.stringify(a) === JSON.stringify(b), `${msg}\n   got:      ${JSON.stringify(a)}\n   expected: ${JSON.stringify(b)}`);

// ---------------------------------------------------------------- the diff spec
eq(parseDiffSpec('git -C "/a b/wt" diff main...HEAD', "/d"), { dir: "/a b/wt", revs: ["main...HEAD"], paths: [] }, "spec: quoted -C");
eq(parseDiffSpec("git diff abc..HEAD -- . ':(exclude)docs/sprints'", "/d"), { dir: "/d", revs: ["abc..HEAD"], paths: [".", ":(exclude)docs/sprints"] }, "spec: the wave-close form, with pathspecs");
for (const bad of ["git diff main; rm -rf x", "git diff $(id)", "git diff `id`", 'git diff "$X"', "git diff --output=x main", "git -c core.pager=x diff main", "git log main", "echo hi", "git diff main | sh", "git diff 'open"]) {
  eq(parseDiffSpec(bad, "/d"), null, `spec: refused — ${bad}`);
}

// ---------------------------------------------------------------- a repo with a change
const repo = join(tmp, "repo");
mkdirSync(join(repo, "src"), { recursive: true });
mkdirSync(join(repo, "docs/sprints/in-progress"), { recursive: true });
const git = (...a) => {
  const r = spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  check(r.status === 0, `git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const filler = (n) => Array.from({ length: n }, (_, i) => `  step(${i});`).join("\n");
const price = (line) => `export function computePrice(order) {\n  // FIRST LINE OF THE FUNCTION\n${filler(30)}\n${line}\n}\n`;
git("init", "-q", "-b", "main");
writeFileSync(join(repo, "src/price.js"), price("  return order.total;"));
writeFileSync(join(repo, "src/checkout.js"), 'import { computePrice } from "./price.js";\nexport const pay = (o) => charge(computePrice(o));\n');
writeFileSync(join(repo, "package-lock.json"), "{}\n");
git("add", ".");
git("commit", "-qm", "base");
git("checkout", "-qb", "feature");
writeFileSync(join(repo, "src/price.js"), price("  return order.total * 2;"));
writeFileSync(join(repo, "package-lock.json"), '{ "LOCKED": 1 }\n');
const sprint = join(repo, "docs/sprints/in-progress/S-001-price.md");
writeFileSync(sprint, "# S-001\n- [ ] AC1: the price doubles\n");
git("add", ".");
git("commit", "-qm", "change");
const spec = `git -C "${repo}" diff main...HEAD`;
const pack = (over = {}) => buildPacket({ diffSpec: spec, worktree: repo, repoRoot: repo, sprintFile: sprint, scratchDir: null, ...over });

{
  const p = pack();
  eq([p.how, p.files], ["inline", 3], "packet: a small diff is inline and every file is counted");
  check(p.text.includes("+  return order.total * 2;") && p.text.includes("FIRST LINE OF THE FUNCTION"), "packet: the diff carries the whole enclosing function");
  check(p.text.includes("AC1: the price doubles"), "packet: the sprint file is inline");
  check(/computePrice:\n {2}src\/checkout\.js:1:.*\n {2}src\/checkout\.js:2:/.test(p.text), `packet: callers of the changed function are listed:\n${p.text}`);
  check(/Lockfile changes left out of the diff below: package-lock\.json/.test(p.text) && !p.text.includes("LOCKED"), "packet: a lockfile is left out, and named");
  eq(pack({ diffSpec: "echo no" }), null, "packet: none for a spec it cannot parse");
  eq(pack({ diffSpec: `git -C "${repo}" diff HEAD..HEAD` }), null, "packet: none for an empty diff");
  eq(pack({ diffSpec: `git -C "${repo}" diff nope...HEAD` }), null, "packet: none for an unreadable diff");
  eq(changedSymbols("@@ -1 +1 @@ def outer(x):\n+class Foo:\n-  func gone()\n+    const local = 1\n+const TOP = 1\n+++ b/function.js"), ["outer", "Foo", "gone", "TOP"], "symbols: enclosing, added and removed definitions; not indented locals or file headers");
}

// a diff too large to inline goes to a file whole — never cut
{
  git("checkout", "-qb", "big");
  writeFileSync(join(repo, "src/big.js"), Array.from({ length: 6000 }, (_, i) => `line_${i}_padding();`).join("\n"));
  git("add", ".");
  git("commit", "-qm", "big");
  const scratch = join(tmp, "scratch");
  mkdirSync(scratch);
  const p = pack({ scratchDir: scratch });
  const file = join(scratch, "review.diff");
  check(p.how === "file" && p.text.includes(file) && /read ALL of it/.test(p.text) && p.bytes < 30_000, `large diff: the packet points at the file (${p.how}, ${p.bytes} bytes)`);
  check(existsSync(file) && readFileSync(file, "utf8").includes("line_0_padding") && readFileSync(file, "utf8").includes("line_5999_padding"), "large diff: the file holds all of it");
  git("checkout", "-q", "feature");
}

// ---------------------------------------------------------------- the runner
const log = join(tmp, "agy.json");
const usageLog = join(tmp, "usage.log");
const mock = join(tmp, "agy");
writeFileSync(
  mock,
  `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv[2] === "models") { process.stdout.write(["neon","hydrogen"].flatMap((c) => ["low","medium","high","xhigh"].map((e) => "gemini-4-" + c + "-" + e)).join("\\n")); process.exit(0); }
const args = process.argv.slice(2);
if (args[0] === "usage") {
  fs.appendFileSync(${JSON.stringify(usageLog)}, "x");
  if (!process.env.MOCK_USAGE) process.exit(1);
  process.stdout.write(process.env.MOCK_USAGE);
  process.exit(0);
}
const agent = process.cwd() + "/.agents/agents/cross-reviewer.md";
fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args, cwd: process.cwd(), agent: fs.existsSync(agent) ? fs.readFileSync(agent, "utf8") : null }));
process.stdout.write(JSON.stringify({ status: "SUCCESS", response: process.env.MOCK_REPLY ?? '{"findings":[],"summary":"clean"}' }));
`,
);
chmodSync(mock, 0o755);
const claude = join(tmp, "claude");
writeFileSync(claude, `#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify({ is_error: false, structured_output: { findings: [], summary: process.argv[process.argv.indexOf("-p") + 1].includes("# Review packet") ? "packet" : "explore", lens: "x", score: 8 } }));\n`);
chmodSync(claude, 0o755);
const run = (args, env = {}) => {
  rmSync(log, { force: true });
  writeFileSync(usageLog, "");
  const r = spawnSync("node", [RUNNER, "--host", "claude", "--repo-root", repo, "--json", ...args], { encoding: "utf8", env: { ...process.env, CROSS_REVIEW: "", CROSS_REVIEW_QUOTA_WAIT: "0", CROSS_REVIEW_AGY_BIN: mock, CROSS_REVIEW_CLAUDE_BIN: claude, ...env } });
  const call = existsSync(log) ? JSON.parse(readFileSync(log, "utf8")) : null;
  return { r, call, out: r.status === 0 ? JSON.parse(r.stdout) : null, asked: readFileSync(usageLog, "utf8").length, arg: (name) => call?.args[call.args.indexOf(name) + 1] };
};
const code = ["--role", "reviewer", "--tier", "standard", "--lens", "review", "--worktree", repo, "--diff-spec", spec, "--sprint-file", join(repo, "docs/sprints/in-progress/S-001-*.md")];

{
  const { r, call, out, arg } = run(code);
  eq([r.status, out?.reviewed_by], [0, { provider: "gemini", model: "gemini-4-neon-high", via: "agy" }], `packet review runs: ${r.stderr}`);
  eq(arg("--agent"), "cross-reviewer", "packet review: runs as the read-only agent");
  const tools = /^tools:\n((?: {2}- .*\n)+)/m.exec(call.agent ?? "")?.[1];
  eq(tools, "  - read_file\n", "packet review: the agent's only tool is read_file");
  check(/excludeDefaultComponents: true/.test(call.agent), "packet review: the default prompt and tools are off");
  check(call.args.includes("--add-dir") && arg("--add-dir") === repo, "packet review: the checkout is readable");
  check(!call.args.includes("--json-schema"), "packet review: no --json-schema (the lean agent has no tool to answer it with)");
  const prompt = arg("-p");
  check(prompt.includes("# Review packet") && prompt.includes("order.total * 2") && prompt.includes('"findings"') && /at most 8 extra reads/.test(prompt), "packet review: the prompt has the packet, the schema and the read limit");
  check(!prompt.includes("learnings.mjs"), "packet review: the reviewer is not told to run a script it cannot run");
  check(!existsSync(call.cwd), "packet review: the scratch directory is removed");
}

// the reply is asked for as JSON, not enforced: it is checked and put in the schema's shape
{
  const f = { severity: "important", location: "src/price.js:33", description: "doubles twice", confidence: 99, extra: "x" };
  let { out } = run(code, { MOCK_REPLY: `Here you go:\n${JSON.stringify({ findings: [f], summary: "one", note: 1 })}\nDone.` });
  eq(out?.findings, [{ severity: "Important", confidence: 10, location: "src/price.js:33", quote: "", description: "doubles twice", fix: "" }], "reply: prose around the JSON is tolerated, unknown fields dropped, gaps filled");
  ({ out } = run(code, { MOCK_REPLY: JSON.stringify({ findings: [{ ...f, severity: "High" }], summary: "s" }) }));
  eq(out?.findings[0].severity, "Important", "reply: an unknown severity is read as Important, so it is still verified");
  for (const [reply, why] of [["I found nothing wrong.", "no JSON"], ['{"findings":[{"severity":"Critical"}],"summary":"s"}', "a finding with no location or description"], ['{"summary":"s"}', "no findings array"]]) {
    const { r } = run(code, { MOCK_REPLY: reply });
    eq(r.status, 1, `reply: ${why} fails the review — never a clean pass`);
  }
}

// what does not use the packet
{
  writeFileSync(join(tmp, "p.md"), "x");
  const deny = (c) => JSON.parse(c.arg("--settings")).permissions.deny;
  const design = run(["--role", "design-reviewer", "--lens", "scope", "--panel-index", "0", "--artifact", join(tmp, "p.md")], { MOCK_REPLY: '{"lens":"scope","score":8,"findings":[],"summary":"s"}' });
  check(design.r.status === 0 && !design.call.args.includes("--agent") && design.call.args.includes("--json-schema"), `design review: still explores the code, schema enforced (${design.r.stderr})`);
  check(["write_file(*)", "read_url(*)", "command(npm)", "command(pytest)", "command(git push)"].every((x) => deny(design).includes(x)), "design review: writes, web pages, test runners and pushes are denied by agy");
  check(/never start a subagent/.test(design.arg("-p")) && /never run tests/.test(design.arg("-p")), "design review: told not to delegate or run tests");
  const explore = run([...code.slice(0, 8), "--diff-spec", "echo not a diff"]);
  check(explore.r.status === 0 && !explore.call.args.includes("--agent") && /learnings\.mjs/.test(explore.arg("-p")), "no packet can be built → the reviewer explores as before");
  mkdirSync(join(repo, "scripts/sprint"), { recursive: true });
  writeFileSync(join(repo, "scripts/sprint/routing.json"), JSON.stringify({ cross_review: { packet: false } }));
  check(!run(code).call.args.includes("--agent"), "cross_review.packet: false switches it off");
  rmSync(join(repo, "scripts"), { recursive: true });
  eq(run([...code.slice(0, 5), "security", ...code.slice(6)]).out?.summary, "explore", "a claude -p review keeps its own prompt and enforced tool list");
}

// ---------------------------------------------------------------- usage: `agy usage`, no orca tier
const usage = (weeklyLeft, sessionLeft = 1) =>
  JSON.stringify({ command: { data: { groups: [{ buckets: [{ id: "gemini-weekly", window: "weekly", remaining_fraction: weeklyLeft }, { id: "gemini-5h", window: "5h", remaining_fraction: sessionLeft }] }, { buckets: [{ id: "3p-weekly", window: "weekly", remaining_fraction: 0 }] }] } } });
eq(readAgyUsage(JSON.parse(usage(0.89, 0.57))), { verdict: "ok", session: 43, weekly: 11 }, "usage: the Gemini buckets only");
eq([readAgyUsage(JSON.parse(usage(0.5, 0.15))).verdict, readAgyUsage(JSON.parse(usage(0.04))).verdict, readAgyUsage({}).verdict, readAgyUsage(null).verdict], ["low", "exhausted", "unknown", "unknown"], "usage: verdicts");
{
  const high = [...code, "--risk", "high"];
  const by = (x) => [x.r.status, x.out?.reviewed_by.provider, x.out?.reviewed_by.reason, Boolean(x.call), x.asked];
  eq(by(run(code, { MOCK_USAGE: usage(0.5) })), [0, "gemini", undefined, true, 1], "headroom → Gemini, asked once");
  eq(by(run(code, { MOCK_USAGE: usage(0.02) })), [0, "claude", "quota-preempt", false, 1], "exhausted → the host, no doomed call");
  eq(by(run(code, { MOCK_USAGE: usage(0.9, 0.01) })), [0, "claude", "quota-preempt", false, 1], "the 5-hour window counts too");
  eq(by(run(code, { MOCK_USAGE: usage(0.34) })), [0, "claude", "quota-reserve", false, 1], "under the 35% weekly reserve → the host reviews a low-risk sprint");
  eq(by(run(code, { MOCK_USAGE: usage(0.36) })), [0, "gemini", undefined, true, 1], "just above the reserve → Gemini");
  eq(by(run(high, { MOCK_USAGE: usage(0.34) })), [0, "gemini", undefined, true, 1], "the reserve is for risk high: it still goes to Gemini");
  eq(by(run(high, { MOCK_USAGE: usage(0.02) })), [0, "gemini", undefined, true, 1], "risk high with a little left is still attempted");
  const empty = run(high, { MOCK_USAGE: usage(0) });
  eq([empty.r.status, JSON.parse(empty.r.stderr).reason, empty.call], [5, "quota", null], "risk high with nothing left → exit 5, no call");
  eq(by(run(code)), [0, "gemini", undefined, true, 1], "no reading → nothing changes");
}

// ---------------------------------------------------------------- the deadline
{
  const secs = (extra) => run([...code, ...extra]).arg("--print-timeout");
  const s = Number.parseInt(secs([]), 10);
  check(s > 500 && s <= 540, `default deadline leaves room under the caller's 600 s limit (${s}s)`);
  check(Number.parseInt(secs(["--timeout", "300"]), 10) <= 300, "--timeout sets it");
}

if (failed) {
  console.error(`test-review-packet: ${failed} check(s) failed`);
  process.exit(1);
}
console.log("test-review-packet: all checks passed");
