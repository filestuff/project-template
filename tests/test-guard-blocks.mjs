#!/usr/bin/env node
// scripts/sprint/guard-blocks.mjs reads the guard's block log (written by scripts/hooks/guard.mjs)
// and prints counts by rule, sprint and agent plus the most recent targets, at the wave close.
// It is a summary for a person: it must always exit 0, say "no guard blocks" when there is
// nothing, filter by time / wave / sprint, and never choke on a torn line.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO, "lite/scripts/sprint/guard-blocks.mjs");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "guard-blocks-")));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
let failed = 0;
const check = (c, m) => {
  if (!c) {
    failed++;
    console.error(`FAIL ${m}`);
  }
};
const run = (root, ...args) => {
  const r = spawnSync(process.execPath, [SCRIPT, "--root", root, ...args], { encoding: "utf8" });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr };
};
const dir = (root) => join(root, ".claude/sprint-orchestration");
const entry = (ts, rule, extra = {}) => ({ ts, rule, tool: "Bash", target: "git push origin x", agent_id: null, agent_type: null, sprint: null, wave: null, ...extra });
const seed = (root, entries, raw = "") => {
  mkdirSync(dir(root), { recursive: true });
  writeFileSync(join(dir(root), "guard-blocks.jsonl"), `${entries.map((e) => JSON.stringify(e)).join("\n")}\n${raw}`);
};

// no log at all, and an empty log: "no guard blocks", exit 0
const none = join(tmp, "none");
mkdirSync(none);
let r = run(none);
check(r.code === 0 && r.out === "no guard blocks", `no log: ${r.out}`);
seed(none, []);
r = run(none);
check(r.code === 0 && r.out === "no guard blocks", `empty log: ${r.out}`);
r = run(none, "--json");
check(r.code === 0 && JSON.parse(r.out).total === 0, "empty log, --json: total 0");

const root = join(tmp, "repo");
mkdirSync(root);
seed(
  root,
  [
    entry("2026-12-01T10:00:00Z", "LIFECYCLE-GUARD", { agent_id: "a1", agent_type: "sprint-executor", sprint: "S-001", target: "bash scripts/sprint/start.sh S-002" }),
    entry("2026-12-01T10:05:00Z", "LIFECYCLE-GUARD", { agent_id: "a1", agent_type: "sprint-executor", sprint: "S-001", target: "git push origin S-001-a" }),
    entry("2026-12-01T10:10:00Z", "CLAIM-GUARD", { tool: "Edit", target: "src/other.ts", agent_id: "a2", agent_type: "sprint-executor", sprint: "S-002" }),
    entry("2026-12-01T10:15:00Z", "QUALITY-GUARD", { target: "git commit --no-verify -m x", agent_id: "a3", agent_type: "sprint-executor" }),
    entry("2026-12-01T10:20:00Z", "MAIN-GUARD", { target: "git push --force origin main" }),
    entry("2026-12-01T10:25:00Z", "CLAIM-GUARD", { tool: "Write", target: "docs/x.md", agent_id: "p1", agent_type: "sprint-planner", wave: "W-2026-aaa" }),
  ],
  "{ a torn line\n",
);
mkdirSync(join(dir(root), "W-2026-aaa"));
writeFileSync(join(dir(root), "W-2026-aaa/wave-progress.md"), "S-002 | planned | started | status=running\n");

r = run(root);
check(r.code === 0 && /^Guard blocks: 6$/m.test(r.out), `counts all six, skipping the torn line: ${r.out}`);
check(/by rule: CLAIM-GUARD 2, LIFECYCLE-GUARD 2, MAIN-GUARD 1, QUALITY-GUARD 1/.test(r.out), `by rule: ${r.out}`);
check(/by sprint: S-001 2, S-002 1/.test(r.out) && /by agent: sprint-executor a1 2/.test(r.out), `by sprint and agent: ${r.out}`);
check(/from the main session or an unattributed call: 1/.test(r.out), "an unattributed block (the main session's) is counted apart");
const recent = r.out.split("\n").filter((l) => l.startsWith("  - "));
check(recent.length === 5 && /docs\/x\.md/.test(recent[0]) && !/start\.sh/.test(r.out.split("most recent:")[1]), `five most recent first: ${recent[0]}`);
check(run(root, "--recent", "2").out.split("\n").filter((l) => l.startsWith("  - ")).length === 2, "--recent N");

r = run(root, "--since", "2026-12-01T10:12:00Z");
check(/^Guard blocks: 3 since /m.test(r.out) && !/LIFECYCLE/.test(r.out), `--since drops older blocks: ${r.out}`);
r = run(root, "--since", "2027-01-01T00:00:00Z");
check(r.out === "no guard blocks", "--since after everything: no guard blocks");

r = run(root, "--sprint", "S-002");
check(/^Guard blocks: 1$/m.test(r.out) && /by sprint: S-002 1/.test(r.out), `--sprint: ${r.out}`);
r = run(root, "--wave", "W-2026-aaa");
check(/^Guard blocks: 2 for W-2026-aaa$/m.test(r.out), `--wave: members named in the ledger plus the wave's own worktree: ${r.out}`);
r = run(root, "--wave", "W-2026-nope");
check(r.code === 0 && r.out === "no guard blocks", "--wave with no ledger: no guard blocks, exit 0");

const j = JSON.parse(run(root, "--json").out);
check(j.total === 6 && j.by_rule["CLAIM-GUARD"] === 2 && j.by_sprint["S-001"] === 2 && j.recent.length === 5, "--json mirrors the text");

// text from an agent is printed without control characters
seed(root, [entry("2026-12-01T11:00:00Z", "MAIN-GUARD", { target: "echo \u001b[31mred\u001b[0m" })]);
check(!/\u001b/.test(run(root).out), "escape sequences in a target are not printed");

// run from inside a git repo with no --root: finds the primary checkout's log
const g = join(tmp, "gitroot");
mkdirSync(g);
spawnSync("git", ["init", "-q", g]);
seed(g, [entry("2026-12-01T11:00:00Z", "MAIN-GUARD")]);
const noRoot = spawnSync(process.execPath, [SCRIPT], { cwd: g, encoding: "utf8", env: { ...process.env, SPRINT_ROOT: "" } });
check(noRoot.status === 0 && /^Guard blocks: 1$/m.test(noRoot.stdout), `default root is the primary checkout: ${noRoot.stdout}`);

if (failed) {
  console.error(`test-guard-blocks: ${failed} check(s) failed`);
  process.exit(1);
}
console.log("test-guard-blocks: all checks passed");
