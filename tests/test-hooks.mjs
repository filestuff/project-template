#!/usr/bin/env node
// scripts/hooks/guard.mjs and agent-log.mjs run on every Bash / file-edit tool call of
// every session and subagent. Two ways to get that wrong are both expensive: a guard that
// misses what it exists to stop (claims stay advisory), and a guard that blocks legitimate
// work (people turn it off). This feeds the scripts the hook-input JSON Claude Code sends
// (shape recorded from a live fixture run with 2.1.322: absolute tool_input.file_path,
// agent_id/agent_type present only for subagent calls, cwd = the main session's) and
// asserts allow / deny for each rule, the fail-open behaviour, and that the done-gate holds.
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, copyFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const GUARD = join(REPO, "lite/scripts/hooks/guard.mjs");
const LOG = join(REPO, "lite/scripts/hooks/agent-log.mjs");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "hooks-")));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
let failed = 0;
const check = (c, m) => { if (!c) { failed++; console.error(`FAIL ${m}`); } };

const write = (root, rel, body) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), body); };
const git = (dir, ...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
function hook(script, root, input, env = {}) {
  const r = spawnSync("node", [script], { input: typeof input === "string" ? input : JSON.stringify({ session_id: "s", cwd: root, hook_event_name: "PreToolUse", ...input }), encoding: "utf8", cwd: root, env: { ...process.env, CLAUDE_PROJECT_DIR: root, SPRINT_MAIN_BRANCH: "", SPRINT_GUARD: "", ...env } });
  let decision = null, reason = "";
  try { const j = JSON.parse(r.stdout); decision = j.hookSpecificOutput?.permissionDecision ?? null; reason = j.hookSpecificOutput?.permissionDecisionReason ?? ""; } catch { /* no opinion */ }
  return { code: r.status, decision, reason, stderr: r.stderr, stdout: r.stdout };
}
const allowed = (r) => r.code === 0 && r.decision === null;
const denied = (r) => r.code === 0 && r.decision === "deny";
const SUB = { agent_id: "a1", agent_type: "sprint-executor" };

const sprint = (id, { touches = [], wave = null, complete = false } = {}) => `---
sprint: ${id}
status: in-progress
goal: g
short: s
depends_on: []
blocks: []
tags: []
story_points: 1
plan_date: 2026-11-01
start_date: 2026-11-01
end_date: null
${complete ? `summary: "Shipped the thing."\n` : ""}${wave ? `wave: ${wave}\n` : ""}touches:${touches.length ? "\n" + touches.map((t) => `  - ${t}`).join("\n") : " []"}
---

# ${id}: thing

## Scope

### Deliverables

1. **Thing**
   - Acceptance criteria:
     - Automated:
       - [x] \`npm test\` → 1 passed
${complete ? "         - Evidence: `npm test` → 1 passed\n" : ""}
### Out of Scope

- nothing

## Completion Log

### Outcome

${complete ? "Shipped the thing." : "_(2–4 sentences at close …)_"}

### Commits

_(stamped at land)_

### Review

— not run: low risk (Step 3.5)

### Deviations from brief

— none

### Deferred

— none

### Learnings

— none

### Close checklist

- [x] Gate green — gate: all checks passed
- [x] Docs synced — none: nothing referenced
- [x] New docs registered — none: no new docs
- [x] ADR check — none: no decision
- [x] Deferred work logged — none: nothing deferred
- [x] Deployed — n/a: test fixture
`;

// ---------------------------------------------------------------- fixture: a full-tier repo
function fullRepo(name) {
  const root = join(tmp, name);
  write(root, "scripts/sprint/claims.mjs", "// presence marks the full tier\n");
  write(root, "scripts/sprint/claims-tokens.json", JSON.stringify({ tokens: { deps: ["package.json", "pnpm-lock.yaml"], schema: ["db/schema.sql", "db/migrations/**"] } }));
  copyFileSync(join(REPO, "lite/scripts/sprint/close-check.mjs"), join(root, "scripts/sprint/close-check.mjs"));
  return root;
}
const root = fullRepo("full");
const WT = join(root, ".claude/worktrees/S-001-thing");
write(root, "docs/sprints/in-progress/S-001-thing.md", sprint("S-001", { touches: ["src/a.ts", "src/feature/**", "deps", "docs/arch.md", "src/granted-on-main.ts"] }));
write(WT, "docs/sprints/in-progress/S-001-thing.md", sprint("S-001", { touches: ["src/a.ts", "src/feature/**", "deps", "docs/arch.md"] }));
const edit = (rel, extra = SUB, tool = "Edit", base = WT) => hook(GUARD, root, { tool_name: tool, tool_input: tool === "NotebookEdit" ? { notebook_path: join(base, rel) } : { file_path: join(base, rel) }, ...extra });

// ---- claim-guard: allowed paths
for (const rel of ["src/a.ts", "src/feature/x/y.ts", "package.json", "pnpm-lock.yaml", "docs/arch.md", "docs/sprints/in-progress/S-001-thing.md", "docs/sprints/evidence/S-001/shot.png", "docs/sprints/VERIFY.md", "src/granted-on-main.ts"]) {
  check(allowed(edit(rel)), `claim-guard should allow ${rel} (claimed, own sprint file, evidence, the VERIFY.md recipe, or granted on main)`);
}
// ---- claim-guard: denied paths
for (const rel of ["src/b.ts", "src/featurex/y.ts", "docs/sprints/INDEX.md", "docs/sprints/in-progress/S-002-other.md", "docs/sprints/evidence/S-002/x.png", "db/schema.sql"]) {
  const r = edit(rel);
  check(denied(r), `claim-guard should deny ${rel} (outside touches)`);
  check(r.reason.includes(rel) && r.reason.includes("S-001"), `deny reason should name the path and the sprint (${rel}): ${r.reason}`);
}
let r = edit("src/b.ts");
check(/NEEDS_CLAIM/.test(r.reason) && !/claims\.mjs add/.test(r.reason), `a subagent is told to return NEEDS_CLAIM, never to claim itself: ${r.reason}`);
r = edit("src/b.ts", {});
check(denied(r) && /claims\.mjs add S-001 src\/b\.ts/.test(r.reason), `the main session is told how to claim the path: ${r.reason}`);
check(denied(edit("src/b.ts", SUB, "Write")) && denied(edit("src/b.ipynb", SUB, "NotebookEdit")) && denied(edit("src/b.ts", SUB, "MultiEdit")), "claim-guard covers Write, NotebookEdit (notebook_path) and MultiEdit");
// ---- claim-guard: no opinion
check(allowed(hook(GUARD, root, { tool_name: "Edit", tool_input: { file_path: join(root, "src/anything.ts") }, ...SUB })), "a file outside any worktree is not the claim-guard's business");
check(allowed(edit("src/b.ts", SUB, "Edit", join(root, ".claude/worktrees/my-experiment"))), "a worktree this workflow does not manage gets no opinion");
check(allowed(edit("src/b.ts", SUB, "Edit", join(root, ".claude/worktrees/land-W-1-1"))), "the landing integration worktree gets no opinion");
write(root, "docs/sprints/in-progress/S-003-unclaimed.md", sprint("S-003"));
check(allowed(edit("src/b.ts", SUB, "Edit", join(root, ".claude/worktrees/S-003-unclaimed"))), "a sprint with empty touches runs unclaimed — nothing to enforce");
check(allowed(edit("src/b.ts", SUB, "Edit", join(root, ".claude/worktrees/S-099-ghost"))), "no sprint file for the worktree → fail open");
check(allowed(hook(GUARD, root, { tool_name: "Read", tool_input: { file_path: join(WT, "src/b.ts") }, ...SUB })), "reads are never claim-guarded");
check(allowed(edit("src/b.ts", SUB, "Edit", WT, )) === false, "sanity: the denied case is still denied");
check(allowed(hook(GUARD, root, { tool_name: "Edit", tool_input: { file_path: join(WT, "src/b.ts") }, ...SUB }, { SPRINT_GUARD: "off" })), "SPRINT_GUARD=off disables the guard");
// lite tier: same path, no claims.mjs
const lite = join(tmp, "lite");
write(lite, ".claude/worktrees/S-001-thing/docs/sprints/in-progress/S-001-thing.md", sprint("S-001", { touches: ["src/a.ts"] }));
check(allowed(hook(GUARD, lite, { tool_name: "Edit", tool_input: { file_path: join(lite, ".claude/worktrees/S-001-thing/src/b.ts") }, ...SUB })), "lite tier (no claims.mjs): claim-guard has no opinion");
// planning worktree
const PLAN = join(root, ".claude/worktrees/wave-W-2026-11-12-ab12-plan");
check(allowed(edit("docs/sprints/backlog/S-004-next.md", { agent_id: "p", agent_type: "sprint-planner" }, "Edit", PLAN)), "a planner may edit a backlog sprint file in the planning worktree");
for (const rel of ["src/a.ts", "docs/sprints/INDEX.md", "docs/sprints/in-progress/S-001-thing.md"]) check(denied(edit(rel, { agent_id: "p", agent_type: "sprint-planner" }, "Edit", PLAN)), `a planner may not edit ${rel} in the planning worktree`);
// train worktree: union of the wave's started members
write(root, "docs/sprints/in-progress/S-010-car1.md", sprint("S-010", { touches: ["lib/one.ts"], wave: "W-2026-11-12-cd34" }));
write(root, "docs/sprints/in-progress/S-011-car2.md", sprint("S-011", { touches: ["lib/two/**"], wave: "W-2026-11-12-cd34" }));
write(root, "docs/sprints/in-progress/S-012-other-wave.md", sprint("S-012", { touches: ["lib/three.ts"], wave: "W-2026-11-12-zz99" }));
const TRAIN = join(root, ".claude/worktrees/train-W-2026-11-12-cd34");
for (const rel of ["lib/one.ts", "lib/two/deep/x.ts", "docs/sprints/in-progress/S-011-car2.md", "docs/sprints/evidence/S-010/a.txt"]) check(allowed(edit(rel, SUB, "Edit", TRAIN)), `train worktree should allow ${rel} (union of its members)`);
for (const rel of ["lib/three.ts", "src/a.ts"]) check(denied(edit(rel, SUB, "Edit", TRAIN)), `train worktree should deny ${rel} (another wave's / nobody's claim)`);
// fail open on garbage
r = hook(GUARD, root, "this is not json");
check(r.code === 0 && r.decision === null && /internal error, allowing/.test(r.stderr), `malformed hook input must fail open with a warning: ${r.stderr}`);
check(allowed(hook(GUARD, root, { tool_name: "Edit", tool_input: {} })), "a tool call with no path is ignored");

// ---------------------------------------------------------------- Bash guards (need real git for branch lookups)
const gr = fullRepo("gitrepo");
git(tmp, "init", "-q", gr);
git(gr, "checkout", "-q", "-b", "main");
git(gr, "config", "user.email", "t@t"); git(gr, "config", "user.name", "t");
write(gr, "f.txt", "x\n"); git(gr, "add", "-A"); git(gr, "commit", "-qm", "init");
const feature = join(tmp, "featurewt");
git(gr, "worktree", "add", "-q", feature, "-b", "feature/x");
const bash = (command, extra = {}, env = {}, cwdRoot = gr) => hook(GUARD, cwdRoot, { tool_name: "Bash", tool_input: { command }, ...extra }, env);

// main-guard: applies to everyone
for (const c of [
  "git push --force origin main", "git push -f origin main", "git push -fu origin main", "git push --force-with-lease origin main",
  "git push origin +main", "git push origin HEAD:main --force", "git -C . push --force origin main", "git -c push.default=current push -f origin main",
  "/usr/bin/git push --force origin main", "bash -c 'git push -f origin main'", "cd /tmp && git push --force origin main", "npm test; git push -f origin main",
  "echo $(git push -f origin main)", "FOO=1 git push --force origin refs/heads/main", "git push --force", "git push -f origin", "git push --mirror --force origin",
  "git push origin :main", "git push --delete origin main", "sudo git push --force origin main", "timeout 30 git push -f origin main",
]) {
  check(denied(bash(c)), `main-guard should deny: ${c}`);
  check(denied(bash(c, SUB)), `main-guard should deny from a subagent too: ${c}`);
}
for (const c of [
  "git push origin main", "git push", "git push --force origin feature/x", "git push -f origin my-branch", "git push --force-with-lease origin claude/topic",
  "git push -o ci.skip origin main", "git push -u origin main", "echo 'git push --force origin main'", "git log --oneline -n 5", "grep -rn 'push --force' docs/",
  `git -C ${feature} push --force`, "git push --follow-tags origin main", "git pull --force origin main", "git fetch --force",
]) check(allowed(bash(c)), `main-guard should allow: ${c}`);
check(denied(bash(`git -C ${gr} push --force`)) && allowed(bash(`git -C ${feature} push -f`)), "a bare force-push is judged by the branch of the checkout it targets (-C)");
check(denied(bash("git push --force origin trunk", {}, { SPRINT_MAIN_BRANCH: "trunk" })) && allowed(bash("git push --force origin main", {}, { SPRINT_MAIN_BRANCH: "trunk" })), "SPRINT_MAIN_BRANCH names the protected branch");
check(denied(bash("git push --force origin main", {}, {}, lite)), "main-guard also runs in the lite tier");

// lifecycle-guard: subagents in the full tier
for (const c of [
  "bash scripts/sprint/start.sh S-001 --no-push", "scripts/sprint/merge-sprint.sh land S-001-thing", `bash ${gr}/scripts/sprint/merge-sprint.sh prepare S-001-x`,
  "scripts/sprint/lock.sh acquire mine", "scripts/sprint/lock.sh steal --force", "bash scripts/sprint/reserve-wave.sh S-1 S-2", "bash scripts/sprint/push-main.sh",
  "bash scripts/sprint/unstart.sh S-001 --reason x", "node scripts/sprint/claims.mjs add S-001 src/b.ts --no-push", "cd /x && bash scripts/sprint/start.sh S-2",
  "git push origin S-001-thing", "git -C /wt push", "bash scripts/sprint/assemble-train.sh W-1 S-1",
  // the wave driver: every subcommand that mutates, in the shapes a subagent could type it
  "node scripts/sprint/wave.mjs open S-001 S-002 --autonomy gated --push ask", "node scripts/sprint/wave.mjs start", "node scripts/sprint/wave.mjs record /tmp/r.json",
  "node scripts/sprint/wave.mjs relaunch S-001 --resume go", "node scripts/sprint/wave.mjs land", "node scripts/sprint/wave.mjs land --finish", "node scripts/sprint/wave.mjs close",
  "node scripts/sprint/wave.mjs plan-record /tmp/plan.json", "node scripts/sprint/wave.mjs open", `node ${gr}/scripts/sprint/wave.mjs land --wave W-20260101-abcd`,
  "cd /x && node ./scripts/sprint/wave.mjs close --abandon-ready", "node --no-warnings scripts/sprint/wave.mjs start", "bash -c 'node scripts/sprint/wave.mjs land'",
  "node scripts/sprint/wave.mjs frobnicate", "FOO=1 node scripts/sprint/wave.mjs record /tmp/r.json --wave W-1", "timeout 60 node scripts/sprint/wave.mjs land --finish",
]) {
  const d = bash(c, SUB);
  check(denied(d) && /LIFECYCLE-GUARD/.test(d.reason), `lifecycle-guard should deny a subagent: ${c}`);
  check(allowed(bash(c)), `lifecycle-guard must not touch the main session: ${c}`);
  check(allowed(bash(c, SUB, {}, lite)), `lifecycle-guard has no opinion in the lite tier: ${c}`);
}
for (const c of [
  "scripts/sprint/gate.sh", "bash scripts/sprint/gate.sh && git -C /wt commit -m 'S-001: thing'", "node scripts/sprint/claims.mjs check --sprint S-001", "node scripts/sprint/claims.mjs waves",
  "scripts/sprint/lock.sh status", "node scripts/sprint/close-check.mjs docs/sprints/in-progress/S-001-thing.md", "git -C /wt commit -am 'S-001: fix -n handling'",
  "git -C /wt commit --amend --no-edit", "git -C /wt log --oneline -n 3", "cat scripts/sprint/start.sh", "grep -n lock scripts/sprint/merge-sprint.sh", "npm test",
  // the wave driver: read-only and dry-run forms stay free, as does reading its source
  "node scripts/sprint/wave.mjs status", "node scripts/sprint/wave.mjs status --wave W-20260101-abcd", "node scripts/sprint/wave.mjs status --json", "node scripts/sprint/wave.mjs --help", "node scripts/sprint/wave.mjs",
  "node scripts/sprint/wave.mjs land --dry-run", "node scripts/sprint/wave.mjs open S-001 S-002 --autonomy gated --push ask --dry-run", "node scripts/sprint/wave.mjs plan-record /tmp/plan.json --dry-run",
  "node scripts/sprint/wave.mjs close --dry-run --wave W-1", "node scripts/sprint/wave.mjs start --dry-run", "cat scripts/sprint/wave.mjs", "grep -n land scripts/sprint/wave/land.mjs", "node --check scripts/sprint/wave.mjs",
  "node scripts/sprint/wave-other.mjs land", "git -C /wt commit -am 'S-001: document wave.mjs land'",
]) check(allowed(bash(c, SUB)), `lifecycle-guard should allow a subagent: ${c}`);
check(allowed(bash("", SUB)) && allowed(hook(GUARD, gr, { tool_name: "Bash", tool_input: {}, ...SUB })), "an empty command is ignored");

// quality-guard: the shape-limit hook and its thresholds — subagents, both tiers
for (const c of ["git commit --no-verify -m wip", "git commit -n -m wip", "git -C /wt commit -anm wip", "bash scripts/sprint/install-git-hooks.sh --uninstall", "scripts/sprint/install-git-hooks.sh --uninstall", "cd /x && bash scripts/sprint/install-git-hooks.sh --uninstall"]) {
  for (const repo of [gr, lite]) {
    const d = bash(c, SUB, {}, repo);
    check(denied(d) && /QUALITY-GUARD/.test(d.reason), `quality-guard should deny a subagent (${repo === gr ? "full" : "lite"} tier): ${c}`);
  }
  check(allowed(bash(c)), `quality-guard must not touch the main session: ${c}`);
}
for (const c of ["bash scripts/sprint/install-git-hooks.sh", "bash scripts/sprint/install-git-hooks.sh --check", "node scripts/sprint/quality-check.mjs --staged", "cat scripts/sprint/install-git-hooks.sh", "git -C /wt commit -am 'S-001: handle --uninstall'"]) check(allowed(bash(c, SUB, {}, lite)), `quality-guard should allow a subagent: ${c}`);
for (const rel of ["scripts/sprint/quality.json", "scripts/sprint/gate.json", "scripts/sprint/quality/ruff.toml", "nested/scripts/sprint/quality/biome.template.jsonc"]) {
  const d = hook(GUARD, lite, { tool_name: "Write", tool_input: { file_path: join(lite, rel) }, ...SUB });
  check(denied(d) && /QUALITY-GUARD/.test(d.reason), `quality-guard should deny a subagent editing ${rel}`);
  check(allowed(hook(GUARD, lite, { tool_name: "Write", tool_input: { file_path: join(lite, rel) } })), `quality-guard leaves the main session free to edit ${rel}`);
}
check(allowed(hook(GUARD, lite, { tool_name: "Edit", tool_input: { file_path: join(lite, "scripts/sprint/quality-check.mjs") }, ...SUB })), "quality-guard only guards the settings, not the checker's own code");

// ---------------------------------------------------------------- block log (guard-blocks.jsonl)
// Every deny leaves one JSON line beside events.jsonl; recording never changes the decision.
{
  const logOf = (repo) => join(repo, ".claude/sprint-orchestration/guard-blocks.jsonl");
  const lines = (repo) => (existsSync(logOf(repo)) ? readFileSync(logOf(repo), "utf8").split("\n").filter(Boolean) : []);
  const last = (repo) => JSON.parse(lines(repo).at(-1));

  const before = lines(gr).length;
  const d = bash("git push origin S-001-thing", SUB);
  check(denied(d) && lines(gr).length === before + 1, "a deny appends exactly one line");
  const e = last(gr);
  check(e.rule === "LIFECYCLE-GUARD" && e.tool === "Bash" && e.target === "git push origin S-001-thing" && e.agent_id === "a1" && e.agent_type === "sprint-executor" && !Number.isNaN(Date.parse(e.ts)), `the line carries ts, rule, tool, target, agent: ${JSON.stringify(e)}`);
  check(Object.keys(e).sort().join() === "agent_id,agent_type,rule,sprint,target,tool,ts,wave", `the line has the documented fields: ${Object.keys(e)}`);
  check(allowed(bash("git log --oneline")) && lines(gr).length === before + 1, "an allowed call writes nothing");
  check(denied(bash("git push --force origin main")) && last(gr).rule === "MAIN-GUARD" && last(gr).agent_id === null, "MAIN-GUARD from the main session is recorded, with no agent");
  check(denied(bash("git commit --no-verify -m x", SUB)) && last(gr).rule === "QUALITY-GUARD", "QUALITY-GUARD is recorded");
  check(readFileSync(join(gr, ".claude/sprint-orchestration/.gitignore"), "utf8") === "*\n", "the log directory is self-ignoring");
  let ignored = true;
  try { git(gr, "check-ignore", "-q", ".claude/sprint-orchestration/guard-blocks.jsonl"); } catch { ignored = false; }
  check(ignored, "git ignores the log in an installed repo (check-ignore)");

  // the target is a command head or a path, never a secret prefix or file contents
  bash("TOKEN=hunter2 DB_URL=x git push --force origin main");
  check(!lines(gr).at(-1).includes("hunter2") && last(gr).target.startsWith("git push --force"), "a leading VAR=value is not logged");
  bash(`git push origin ${"x".repeat(300)}`, SUB);
  check(last(gr).target.length <= 100, "a long command is truncated");
  const file = hook(GUARD, root, { tool_name: "Write", tool_input: { file_path: join(WT, "src/b.ts"), content: "SECRET-BODY" }, ...SUB });
  check(denied(file) && /CLAIM-GUARD/.test(file.reason), "(fixture) the claim-guard denies the write");
  const c = last(root);
  check(c.rule === "CLAIM-GUARD" && c.tool === "Write" && c.target === "src/b.ts" && c.sprint === "S-001" && !JSON.stringify(c).includes("SECRET-BODY"), `a path is logged repo-relative with its sprint, never contents: ${JSON.stringify(c)}`);

  // the lite tier logs too (main-guard / quality-guard), and a repo with no log dir gets one
  const lb = lines(lite).length;
  check(denied(bash("git push --force origin main", {}, {}, lite)) && lines(lite).length === lb + 1 && last(lite).rule === "MAIN-GUARD", "the lite tier records its blocks");

  // the off switch records nothing
  const off = lines(gr).length;
  check(allowed(bash("git push --force origin main", {}, { SPRINT_GUARD: "off" })) && lines(gr).length === off, "SPRINT_GUARD=off records nothing");

  // an unwritable log never changes the decision or the exit code
  const blockedDir = fullRepo("blocked-dir");
  write(blockedDir, ".claude/sprint-orchestration", "a file where the directory should be\n");
  const r1 = hook(GUARD, blockedDir, { tool_name: "Bash", tool_input: { command: "git push origin x" }, ...SUB });
  check(denied(r1) && /LIFECYCLE-GUARD/.test(r1.reason) && !/internal error/.test(r1.stderr), `no log directory: still denied, quietly (${r1.stderr})`);
  const blockedFile = fullRepo("blocked-file");
  mkdirSync(join(blockedFile, ".claude/sprint-orchestration/guard-blocks.jsonl"), { recursive: true });
  const r2 = hook(GUARD, blockedFile, { tool_name: "Bash", tool_input: { command: "git push origin x" }, ...SUB });
  check(denied(r2) && !/internal error/.test(r2.stderr), `log path is a directory: still denied, quietly (${r2.stderr})`);
  check(allowed(hook(GUARD, blockedFile, { tool_name: "Bash", tool_input: { command: "git status" }, ...SUB })), "…and an allowed call is still allowed");
}

// ---------------------------------------------------------------- done-gate
const dg = fullRepo("donegate");
git(tmp, "init", "-q", dg);
git(dg, "checkout", "-q", "-b", "main");
git(dg, "config", "user.email", "t@t"); git(dg, "config", "user.name", "t");
write(dg, ".gitignore", ".claude/\n");
write(dg, "docs/sprints/in-progress/S-020-rec.md", sprint("S-020", { touches: ["src/a.ts"] }));
git(dg, "add", "-A"); git(dg, "commit", "-qm", "init");
const DWT = join(dg, ".claude/worktrees/S-020-rec");
git(dg, "worktree", "add", "-q", DWT, "-b", "S-020-rec");
const done = (out, extra = { agent_id: "ex1", agent_type: "sprint-executor" }) => hook(GUARD, dg, { tool_name: "StructuredOutput", tool_input: out, ...extra });
const DONE = { status: "DONE", sprint: "S-020", worktree: DWT, commits: [], gate: "ok", report_path: "" };

r = done(DONE);
check(r.code === 2 && /DONE-GATE \(refusal 1\)/.test(r.stderr) && /outcome-empty/.test(r.stderr) && /criterion-unevidenced/.test(r.stderr), `an incomplete record must be refused with the lint failures:\n${r.stderr}`);
check(done({ ...DONE, status: "BLOCKED" }).code === 0, "done-gate only looks at DONE");
check(done(DONE, { agent_id: "x", agent_type: "sprint-planner" }).code === 0, "done-gate only looks at sprint-executor");
// A DONE the gate cannot check is refused, never waved through (it used to be "no opinion").
check(done({ status: "DONE" }, { agent_id: "nw", agent_type: "sprint-executor" }).code === 2, "no worktree named → refused");
r = done({ ...DONE, worktree: join(dg, "nope") }, { agent_id: "nf", agent_type: "sprint-executor" });
check(r.code === 2 && /found 0 files/.test(r.stderr), `an unlocatable record → refused:\n${r.stderr}`);
check(/DONE-GATE \(refusal 2\)/.test(done(DONE).stderr) && /DONE-GATE \(refusal 3\)/.test(done(DONE).stderr), "refusals are counted per agent");
// The gate HOLDS: no let-through after N refusals (S-041's leak). After 3 the reason sends the executor to BLOCKED.
for (let n = 4; n <= 6; n++) {
  r = done(DONE);
  check(r.code === 2 && /Do NOT return DONE again/.test(r.stderr) && /return BLOCKED/i.test(r.stderr), `refusal ${n}: a failing DONE must still be refused: code ${r.code}\n${r.stderr}`);
}
check(done(DONE, { agent_id: "ex2", agent_type: "sprint-executor" }).code === 2, "a different executor has its own count");
check(readFileSync(join(dg, ".claude/sprint-orchestration/.gitignore"), "utf8") === "*\n", "gate state lives in a self-ignoring directory");
// complete record, clean tree → through
const REC = join(DWT, "docs/sprints/in-progress/S-020-rec.md");
writeFileSync(REC, sprint("S-020", { touches: ["src/a.ts"], complete: true }));
r = done(DONE, { agent_id: "ex3", agent_type: "sprint-executor" });
check(r.code === 2 && /uncommitted changes/.test(r.stderr) && !/outcome-empty/.test(r.stderr), `a complete but uncommitted record is refused for the uncommitted change only:\n${r.stderr}`);
git(DWT, "commit", "-qam", "S-020: completion log");
r = done(DONE, { agent_id: "ex4", agent_type: "sprint-executor" });
check(r.code === 0 && r.stderr === "", `a complete, committed record passes: code ${r.code} ${r.stderr}`);
check(done({ status: "DONE", worktree: DWT }, { agent_id: "ex5", agent_type: "sprint-executor" }).code === 0, "the sprint id is derived from the worktree name when not given");
// Phase timings (v1.28.0): an ACCEPTED DONE stamps its stage mark (execute / close / fix), a refused
// one stamps nothing, and a repo without timings.mjs is unaffected (every check above ran without it).
const stampsOf = () => { const f = join(dg, ".git/sprint-timings/S-020.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l).mark) : []; };
check(stampsOf().length === 0, "no stamp without scripts/sprint/timings.mjs");
copyFileSync(join(REPO, "lite/scripts/sprint/timings.mjs"), join(dg, "scripts/sprint/timings.mjs"));
copyFileSync(join(REPO, "lite/scripts/sprint/paths.mjs"), join(dg, "scripts/sprint/paths.mjs"));
for (const f of ["store.mjs", "fold.mjs", "report.mjs"]) write(dg, `scripts/sprint/timings/${f}`, readFileSync(join(REPO, "lite/scripts/sprint/timings", f), "utf8"));
check(done({ ...DONE, stage: "execute" }, { agent_id: "tm1", agent_type: "sprint-executor" }).code === 0 && done({ ...DONE, stage: "fix" }, { agent_id: "tm2", agent_type: "sprint-executor" }).code === 0, "setup: complete record passes");
check(JSON.stringify(stampsOf()) === JSON.stringify(["execute", "fix"]), `an accepted DONE must stamp its stage: ${JSON.stringify(stampsOf())}`);
check(done({ ...DONE, stage: "review" }, { agent_id: "tm3", agent_type: "sprint-executor" }).code === 0 && stampsOf().length === 2, "a DONE with no executor stage stamps nothing");
const rec0 = readFileSync(REC, "utf8");
writeFileSync(REC, `${rec0}\nuncommitted\n`);
check(done({ ...DONE, stage: "close" }, { agent_id: "tm4", agent_type: "sprint-executor" }).code === 2 && stampsOf().length === 2, "a REFUSED DONE must not stamp");
writeFileSync(REC, rec0);
rmSync(join(dg, "scripts/sprint/timings.mjs"));
check(done({ ...DONE, stage: "close" }, { agent_id: "tm5", agent_type: "sprint-executor" }).code === 0, "a missing timings.mjs never refuses a DONE");
// Stages: the execute-stage DONE comes before the run's doc-sync pass, so the three doc-sync
// rows may still be open; every later DONE needs them ticked with real outcomes.
const complete = readFileSync(REC, "utf8");
const open = complete.replace(/- \[x\] (Docs synced|New docs registered|ADR check) — .*/g, "- [ ] $1 — <outcome>");
writeFileSync(REC, open);
git(DWT, "commit", "-qam", "S-020: rows open");
check(done({ ...DONE, stage: "execute" }, { agent_id: "st1", agent_type: "sprint-executor" }).code === 0, "stage execute: open doc-sync rows pass (--awaiting-doc-sync)");
r = done({ ...DONE, stage: "close" }, { agent_id: "st2", agent_type: "sprint-executor" });
check(r.code === 2 && /checklist-unannotated/.test(r.stderr), `stage close: open doc-sync rows are refused:\n${r.stderr}`);
check(done(DONE, { agent_id: "st3", agent_type: "sprint-executor" }).code === 2, "no stage given → the full lint");
writeFileSync(REC, complete.replace(/- \[x\] (Docs synced|New docs registered|ADR check) — .*/g, "- [x] $1 — pending: doc-sync agent at land"));
git(DWT, "commit", "-qam", "S-020: rows pending");
r = done({ ...DONE, stage: "close" }, { agent_id: "st4", agent_type: "sprint-executor" });
check(r.code === 2 && /checklist-pending/.test(r.stderr), `a "pending" row is refused:\n${r.stderr}`);
// An unconfirmed Manual criterion is the user's to settle at close — the one failure not held.
writeFileSync(REC, complete.replace(/(### Deliverables\n)/, "$1\n0. **Manual thing**\n   - Manual\n   - [ ] the user sees it\n"));
git(DWT, "commit", "-qam", "S-020: manual criterion");
r = done({ ...DONE, stage: "close" }, { agent_id: "st5", agent_type: "sprint-executor" });
check(r.code === 0, `an unconfirmed Manual criterion alone does not hold DONE: code ${r.code}\n${r.stderr}`);
writeFileSync(REC, complete);
git(DWT, "commit", "-qam", "S-020: restore");
check(done(DONE, { agent_id: "ex6", agent_type: "sprint-executor" }).code === 0 && hook(GUARD, lite, { tool_name: "StructuredOutput", tool_input: DONE, agent_id: "e", agent_type: "sprint-executor" }).code === 0, "lite tier: done-gate has no opinion");

// ---------------------------------------------------------------- agent-log
const ev = (root_, name, extra) => spawnSync("node", [LOG], { input: JSON.stringify({ session_id: "sess", cwd: root_, hook_event_name: name, ...extra }), encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: root_ } });
const lg = fullRepo("logrepo");
check(ev(lg, "SubagentStart", { agent_id: "a1", agent_type: "sprint-executor" }).status === 0, "agent-log exits 0");
ev(lg, "SubagentStop", { agent_id: "a1", agent_type: "sprint-executor" });
ev(lg, "SubagentStop", { agent_id: "a2", agent_type: "" }); // internal helper agent
ev(lg, "PreToolUse", { agent_id: "a3", agent_type: "x" }); // not an agent lifecycle event
const events = readFileSync(join(lg, ".claude/sprint-orchestration/events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
check(events.length === 2 && events[0].event === "start" && events[1].event === "stop" && events[0].agent_type === "sprint-executor" && events[0].agent_id === "a1" && events[0].session_id === "sess" && !Number.isNaN(Date.parse(events[0].ts)), `agent-log should record exactly the start and stop: ${JSON.stringify(events)}`);
check(readFileSync(join(lg, ".claude/sprint-orchestration/.gitignore"), "utf8") === "*\n", "the log directory ignores itself");
ev(lite, "SubagentStart", { agent_id: "a1", agent_type: "reviewer" });
check(!existsSync(join(lite, ".claude/sprint-orchestration/events.jsonl")), "lite tier: nothing is logged");
check(spawnSync("node", [LOG], { input: "garbage", encoding: "utf8" }).status === 0, "agent-log never fails the session");

// ---------------------------------------------------------------- Antigravity payloads
function agyHook(script, root_, payload, env = {}) {
  const r = spawnSync("node", [script], {
    input: JSON.stringify({ conversationId: "conv-1", workspacePaths: [root_], cwd: root_, hookEventName: "PreToolUse", ...payload }),
    encoding: "utf8",
    cwd: root_,
    env: { ...process.env, CLAUDE_PROJECT_DIR: "", SPRINT_MAIN_BRANCH: "", SPRINT_GUARD: "", SPRINT_SUBAGENT: "", ...env },
  });
  let decision = null;
  let reason = "";
  try {
    const j = JSON.parse(r.stdout);
    decision = j.decision ?? null;
    reason = j.reason ?? "";
  } catch {
    /* no opinion */
  }
  return { code: r.status, decision, reason, stderr: r.stderr, stdout: r.stdout };
}

// main-guard in Antigravity
r = agyHook(GUARD, gr, { toolCall: { id: "t1", name: "run_command", args: { CommandLine: "git push --force origin main" } } });
check(r.code === 0 && r.decision === "deny" && /MAIN-GUARD/.test(r.reason), `Antigravity main-guard should deny force-push: ${JSON.stringify(r)}`);

// main session in Antigravity MUST NOT be blocked by lifecycle-guard (conversationId != subagent)
r = agyHook(GUARD, gr, { toolCall: { id: "t2", name: "run_command", args: { CommandLine: "bash scripts/sprint/start.sh S-001 --no-push" } } });
check(r.code === 0 && r.decision === null, `Antigravity main session must be allowed to run lifecycle scripts: ${JSON.stringify(r)}`);

// claim-guard in Antigravity (edit_file / write_file with Path)
r = agyHook(GUARD, root, { toolCall: { id: "t3", name: "edit_file", args: { Path: join(WT, "src/b.ts") } } });
check(r.code === 0 && r.decision === "deny" && /CLAIM-GUARD/.test(r.reason), `Antigravity edit_file outside touches must be denied: ${JSON.stringify(r)}`);
r = agyHook(GUARD, root, { toolCall: { id: "t4", name: "write_file", args: { Path: join(WT, "src/a.ts") } } });
check(r.code === 0 && r.decision === null, `Antigravity write_file inside touches must be allowed: ${JSON.stringify(r)}`);

// done-gate in Antigravity (finish tool emits decision: "deny", exit 0 — never non-zero)
writeFileSync(REC, sprint("S-020", { touches: ["src/a.ts"], complete: false }));
git(DWT, "commit", "-qam", "S-020: incomplete for agy done-gate");
r = agyHook(GUARD, dg, { toolCall: { id: "t5", name: "finish", args: { status: "DONE", stage: "close", sprint: "S-020", worktree: DWT } } });
check(r.code === 0 && r.decision === "deny" && /DONE-GATE/.test(r.reason), `Antigravity finish with incomplete record must emit decision=deny exit 0: ${JSON.stringify(r)}`);
writeFileSync(REC, sprint("S-020", { touches: ["src/a.ts"], complete: true }));
git(DWT, "commit", "-qam", "S-020: complete for agy done-gate");
r = agyHook(GUARD, dg, { toolCall: { id: "t6", name: "finish", args: { status: "DONE", stage: "close", sprint: "S-020", worktree: DWT } } });
check(r.code === 0 && r.decision === null, `Antigravity finish with complete record must pass: ${JSON.stringify(r)}`);

// agent-log PostToolUse on invoke_subagent in Antigravity
const agyLogRes = agyHook(LOG, lg, { hookEventName: "PostToolUse", toolCall: { id: "t7", name: "invoke_subagent", args: { TypeName: "brief-auditor", Role: "Brief Auditor" } } });
check(agyLogRes.code === 0, "agent-log exits 0 on Antigravity PostToolUse");
const agyEvents = readFileSync(join(lg, ".claude/sprint-orchestration/events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
check(agyEvents.some((e) => e.agent_type === "brief-auditor" && e.agent_id === "t7" && e.session_id === "conv-1"), `agent-log should record Antigravity invoke_subagent: ${JSON.stringify(agyEvents)}`);

if (failed) { console.error(`test-hooks: ${failed} check(s) failed`); process.exit(1); }
console.log("test-hooks: all checks passed");
