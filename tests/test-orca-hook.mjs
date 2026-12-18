#!/usr/bin/env node
// scripts/hooks/orca-sync.mjs runs after EVERY Bash call of every session in an orca-tier
// repo. It must fire only after a sprint lifecycle script, must never fail or slow the tool
// call, and must reach a downstream repo through the template's existing settings/hooks merge
// (upgrade.mjs merge-settings / merge-hooks) without disturbing the repo's own hooks.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO, harness, makeRepo, sprintFile } from "./orca-fixture.mjs";

const { check, done } = harness("test-orca-hook");

function seeded() {
  const r = makeRepo();
  r.write("docs/sprints/backlog/S-001-a.md", sprintFile({ id: "S-001", name: "A" }));
  r.sync(); // the first sync is a manual one; the hook's --auto sync only follows it
  r.clearLog();
  return r;
}
// Feed the hook a PostToolUse payload. FOREGROUND makes the sync observable in the fake's log.
function hook(r, input, env = {}) {
  const payload = typeof input === "string" ? input : JSON.stringify({ hook_event_name: "PostToolUse", cwd: r.root, ...input });
  const res = spawnSync(process.execPath, [join(r.root, "scripts/hooks/orca-sync.mjs")], { input: payload, encoding: "utf8", cwd: r.root, env: r.env({ CLAUDE_PROJECT_DIR: r.root, ORCA_SYNC_FOREGROUND: "1", ...env }), timeout: 30_000 });
  return { code: res.status, out: res.stdout, err: res.stderr };
}
const bash = (command) => ({ tool_name: "Bash", tool_input: { command } });
const fired = (r) => r.called("linear", "team", "states").length > 0;
const silent = (res) => res.code === 0 && res.out === "" && res.err === "";

// ---- fires only on the lifecycle scripts
{
  const r = seeded();
  for (const cmd of [
    "bash scripts/sprint/start.sh S-001",
    "scripts/sprint/unstart.sh S-001",
    "bash scripts/sprint/merge-sprint.sh land S-001",
    'bash "$CLAUDE_PROJECT_DIR"/scripts/sprint/reserve-wave.sh S-001',
    "cd /repo && ./scripts/sprint/push-main.sh --expect S-001 && echo done",
    "/abs/path/to/repo/scripts/sprint/start.sh S-002 --wave W-1",
  ]) {
    r.clearLog();
    const res = hook(r, bash(cmd));
    check(silent(res) && fired(r), `fires after: ${cmd} (exit ${res.code}, ${JSON.stringify(res.out + res.err)})`);
  }
  for (const cmd of ["git status", "npm test", "bash scripts/sprint/gate.sh", "bash scripts/sprint/lock.sh status", "node scripts/sprint/claims.mjs ready", "bash scripts/sprint/start.sh.bak", "echo start.sh", "bash scripts/sprint/xstart.sh", "cat scripts/orca/config.json"]) {
    r.clearLog();
    const res = hook(r, bash(cmd));
    check(silent(res) && r.calls().length === 0, `does NOT fire after: ${cmd}`);
  }
  r.clearLog();
  check(silent(hook(r, { tool_name: "Edit", tool_input: { file_path: "scripts/sprint/start.sh", command: "scripts/sprint/start.sh" } })) && r.calls().length === 0, "does not fire for a non-Bash tool");
  // Antigravity: run_command with CommandLine
  r.clearLog();
  const agy = hook(r, JSON.stringify({ hookEventName: "PostToolUse", toolCall: { name: "run_command", args: { CommandLine: "bash scripts/sprint/merge-sprint.sh finish S-001" } }, workspacePaths: [r.root] }), { CLAUDE_PROJECT_DIR: "" });
  check(silent(agy) && fired(r), "fires for the Antigravity payload shape");
  check(r.called("linear", "list-issues").length > 0, "the hook ran a real sync (it listed issues)");
  r.clearLog();
  check(silent(hook(r, JSON.stringify({ hookEventName: "PostToolUse", toolCall: { name: "run_command", args: { CommandLine: "ls" } }, workspacePaths: [r.root] }), { CLAUDE_PROJECT_DIR: "" })) && r.calls().length === 0, "…and not for other Antigravity commands");
}

// ---- it never fails the tool call and never prints
{
  const r = seeded();
  for (const bad of ["", "not json", "{", "null", "[]", '{"tool_name":"Bash"}', '{"tool_name":"Bash","tool_input":{"command":42}}']) {
    const res = hook(r, bad);
    check(silent(res), `garbage input ${JSON.stringify(bad)}: exit 0, silent (${res.code})`);
  }
  // orca missing / failing / not connected: still exit 0 and silent
  r.clearLog();
  check(silent(hook(r, bash("bash scripts/sprint/start.sh S-001"), { PATH: "/usr/bin:/bin" })), "no orca on PATH: exit 0, silent");
  r.setState({ connected: false });
  check(silent(hook(r, bash("bash scripts/sprint/start.sh S-001"))), "Linear not connected: exit 0, silent");
  r.setState({ connected: true, faults: [{ when: "linear", times: 99, kind: "error", code: "boom" }] });
  check(silent(hook(r, bash("bash scripts/sprint/start.sh S-001"))), "every call failing: exit 0, silent");
  r.setState({ faults: [] });

  // blank team / missing script / missing config: does nothing, calls nothing
  // The status line (status.mjs) needs no Linear, so what these cases rule out is any LINEAR call.
  const linear = (r) => r.calls().filter((c) => c.argv[0] === "linear");
  const blank = makeRepo({ team: "" });
  check(silent(hook(blank, bash("bash scripts/sprint/start.sh S-001"))) && linear(blank).length === 0, "blank linear.team: no Linear call (only the sidebar status line is refreshed)");
  const noCfg = seeded();
  rmSync(join(noCfg.root, "scripts/orca/config.json"));
  noCfg.clearLog();
  check(silent(hook(noCfg, bash("bash scripts/sprint/start.sh S-001"))) && noCfg.calls().length === 0, "no config.json: nothing happens");
  const noScript = seeded();
  rmSync(join(noScript.root, "scripts/orca/linear-sync.mjs"));
  noScript.clearLog();
  check(silent(hook(noScript, bash("bash scripts/sprint/start.sh S-001"))) && linear(noScript).length === 0, "no linear-sync.mjs: no Linear call");
  const noStatus = seeded();
  rmSync(join(noStatus.root, "scripts/orca/status.mjs"));
  noStatus.clearLog();
  check(silent(hook(noStatus, bash("bash scripts/sprint/start.sh S-001"))) && noStatus.called("worktree").length === 0 && fired(noStatus), "no status.mjs: the sync still runs, no workspace call");

  // before the first manual sync, --auto refuses to create anything
  const fresh = makeRepo();
  fresh.write("docs/sprints/backlog/S-001-a.md", sprintFile({ id: "S-001" }));
  check(silent(hook(fresh, bash("bash scripts/sprint/start.sh S-001"))) && fresh.state().issues.length === 0 && linear(fresh).length === 0, "before the first manual sync the hook creates nothing");
}

// ---- default mode: detached, returns at once, the sync still happens
{
  const r = seeded();
  const t0 = Date.now();
  const res = hook(r, bash("bash scripts/sprint/start.sh S-001"), { ORCA_SYNC_FOREGROUND: "" });
  const took = Date.now() - t0;
  check(silent(res), "detached mode: exit 0, silent");
  check(took < 5000, `detached mode returns promptly (${took} ms)`);
  const deadline = Date.now() + 15_000;
  while (!fired(r) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  check(fired(r), "…and the background sync ran");
  while (r.called("worktree", "set").length === 0 && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  check(r.called("worktree", "set").length === 1, "…and so did the sidebar status refresh");
  check(existsSync(join(r.root, ".claude/orca/sync.log")) && existsSync(join(r.root, ".claude/orca/.gitignore")), "its output goes to the gitignored .claude/orca/sync.log");
}

// ---- wiring: the overlay's settings contribute their hook through merge-settings / merge-hooks
{
  const engine = join(REPO, "lite/scripts/template/upgrade.mjs");
  const tmp = mkdtempSync(join(tmpdir(), "orca-merge-"));
  process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
  const read = (p) => JSON.parse(readFileSync(p, "utf8"));
  const render = (rel) => {
    const out = join(tmp, rel.replaceAll("/", "_"));
    writeFileSync(out, readFileSync(join(REPO, rel), "utf8").replaceAll("{{PACKAGE_MANAGER}}", "npm"));
    return out;
  };
  const guard = (s) => (s.hooks.PreToolUse ?? []).filter((g) => g.hooks.some((h) => h.command.includes("guard.mjs")));
  const orcaGroups = (s) => (s.hooks.PostToolUse ?? []).filter((g) => g.hooks.some((h) => h.command.includes("orca-sync.mjs")));

  // a repo installed at full tier, with a hook group of its own
  const repo = join(tmp, "repo");
  mkdirSync(join(repo, ".claude"), { recursive: true });
  mkdirSync(join(repo, ".agents"), { recursive: true });
  execFileSync("git", ["init", "-q", repo]);
  const liteSettings = read(render("lite/.claude/settings.json"));
  liteSettings.hooks.PostToolUse = [{ matcher: "^Bash$", hooks: [{ type: "command", command: "echo mine" }] }];
  liteSettings.hooks.PreToolUse.push({ matcher: "^Write$", hooks: [{ type: "command", command: "node my-own-check.mjs" }] });
  writeFileSync(join(repo, ".claude/settings.json"), JSON.stringify(liteSettings, null, 2));
  const merge = () => execFileSync("node", [engine, "merge-settings", "--new", render("orca-overlay/.claude/settings.json"), "--repo-root", repo], { encoding: "utf8" });
  merge();
  let s = read(join(repo, ".claude/settings.json"));
  check(orcaGroups(s).length === 1, "merge-settings adds the Orca PostToolUse group");
  check(s.hooks.PostToolUse.some((g) => g.hooks[0].command === "echo mine"), "…without touching the repo's own PostToolUse hook");
  check(guard(s).length === 1 && s.hooks.PreToolUse.some((g) => g.hooks[0].command === "node my-own-check.mjs"), "…nor the guard group or the repo's own PreToolUse hook");
  check(s.permissions.allow.includes("Bash(node scripts/orca/*)"), "…and the permission to run scripts/orca/* is unioned in");
  merge();
  merge();
  s = read(join(repo, ".claude/settings.json"));
  check(orcaGroups(s).length === 1 && guard(s).length === 1, "re-merging is idempotent (no duplicate groups)");

  // a repo with no settings.json at all is simply given the overlay's copy
  const bare = join(tmp, "bare");
  mkdirSync(bare, { recursive: true });
  execFileSync("node", [engine, "merge-settings", "--new", render("orca-overlay/.claude/settings.json"), "--repo-root", bare]);
  s = read(join(bare, ".claude/settings.json"));
  check(orcaGroups(s).length === 1 && guard(s).length === 1, "a fresh install gets guard + Orca hooks");

  // Antigravity
  mkdirSync(join(repo, ".agents"), { recursive: true });
  const liteHooks = read(join(REPO, "lite/.agents/hooks.json"));
  liteHooks["my-own"] = { PostToolUse: [{ matcher: "run_command", hooks: [{ type: "command", command: "echo mine" }] }] };
  writeFileSync(join(repo, ".agents/hooks.json"), JSON.stringify(liteHooks, null, 2));
  const mergeHooks = () => execFileSync("node", [engine, "merge-hooks", "--new", join(REPO, "orca-overlay/.agents/hooks.json"), "--repo-root", repo]);
  mergeHooks();
  mergeHooks();
  const h = read(join(repo, ".agents/hooks.json"));
  check(h["project-template-orca-sync"]?.PostToolUse?.length === 1 && h["project-template-guard"] && h["my-own"], "merge-hooks adds project-template-orca-sync, idempotently, beside the guard and the repo's own entry");
}

done();
