#!/usr/bin/env node
// scripts/orca/ready-check.mjs is the precheck of a scheduled Orca automation: exit 0 runs an
// unattended `/sprint wave`, any other exit skips it at zero cost. A false positive wakes an
// agent for nothing (or into a half-finished tree); a false negative silently stops the
// schedule. This drives scratch repos through every condition, one at a time.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { git, harness, makeRepo, sprintFile, usageLimits } from "./orca-fixture.mjs";

const { check, done } = harness("test-orca-ready-check");

// A committed, clean primary checkout on main with one certified, unblocked sprint.
function ready() {
  const r = makeRepo();
  r.write("docs/sprints/backlog/S-001-a.md", sprintFile({ id: "S-001", name: "A", plan: "2026-12-01" }));
  r.commit("base");
  return r;
}
const run = (r, args = [], opts = {}) => {
  const res = r.script("scripts/orca/ready-check.mjs", args, { cwd: opts.cwd ?? r.root, extraEnv: opts.env });
  return { ...res, line: res.out.trim() };
};
const no = (res, re, msg) => check(res.code === 1 && /^ready-check: no — /.test(res.line) && re.test(res.line) && res.line.split("\n").length === 1, `${msg} (exit ${res.code}: ${res.line})`);

// ---- the happy path
{
  const r = ready();
  const res = run(r);
  check(res.code === 0 && /^ready-check: yes — 1 certified, unblocked sprint: S-001/.test(res.line), `ready: exit 0 (${res.line})`);
  const j = JSON.parse(run(r, ["--json"]).out);
  check(j.ready === true && j.ready_sprints.join() === "S-001" && j.root === r.root, "--json reports ready_sprints and the root it checked");
  // the root comes from the script's location, not the cwd (an automation promises no cwd)
  check(run(r, [], { cwd: "/" }).code === 0, "cwd does not matter: the root is where the script lives");
  const elsewhere = spawnSync(process.execPath, [join(r.root, "scripts/orca/ready-check.mjs"), "--root", r.root], { cwd: "/", encoding: "utf8" });
  check(elsewhere.status === 0, "--root works too");
}

// ---- each condition on its own
{
  let r = makeRepo();
  r.commit("empty");
  no(run(r), /no unblocked backlog sprint/, "nothing in the backlog");

  r = makeRepo();
  r.write("docs/sprints/backlog/S-001-a.md", sprintFile({ id: "S-001", plan: null }));
  r.commit("x");
  no(run(r), /none certified/, "an unblocked but uncertified sprint does not count");

  r = makeRepo();
  r.write("docs/sprints/backlog/S-001-a.md", sprintFile({ id: "S-001", plan: "2026-12-01", dependsOn: ["S-009"] }));
  r.write("docs/sprints/backlog/S-009-b.md", sprintFile({ id: "S-009", plan: "2026-12-01", touches: ["src/b.js"] }));
  r.commit("x");
  const dep = run(r);
  check(dep.code === 0 && /S-009/.test(dep.line) && !/S-001/.test(dep.line), `a blocked sprint is not counted, its unblocked sibling is (${dep.line})`);
  r.write("docs/sprints/backlog/S-009-b.md", sprintFile({ id: "S-009", plan: "2026-12-01", touches: ["src/b.js"], dependsOn: ["S-001"] }));
  r.commit("cycle");
  no(run(r), /no unblocked backlog sprint/, "a dependency cycle: nothing is startable");

  r = makeRepo();
  r.write("docs/sprints/backlog/S-001-a.md", sprintFile({ id: "S-001", plan: "2026-12-01" }));
  r.write("docs/sprints/in-progress/S-002-b.md", sprintFile({ id: "S-002", status: "in-progress", plan: "2026-12-01", touches: ["src/b.js"] }));
  r.commit("x");
  no(run(r), /1 sprint in progress \(S-002\)/, "a sprint in progress");

  r = ready();
  r.write("src/untracked.js", "x");
  no(run(r), /working tree is dirty/, "an untracked file");
  r = ready();
  r.write("docs/sprints/backlog/S-001-a.md", `${sprintFile({ id: "S-001", plan: "2026-12-01" })}edit\n`);
  no(run(r), /working tree is dirty/, "a modified tracked file");

  r = ready();
  git(r.root, "checkout", "-q", "-b", "feature/x");
  no(run(r), /on branch 'feature\/x', not 'main'/, "not on the main branch");
  git(r.root, "checkout", "-q", "main");
  check(run(r).code === 0, "…and back on main it is ready again");
  git(r.root, "checkout", "-q", "--detach");
  no(run(r), /on branch 'HEAD'/, "a detached HEAD");

  // a non-`main` default branch is read from SPRINT_MAIN_BRANCH or .claude/settings.json
  r = ready();
  git(r.root, "branch", "-m", "master");
  no(run(r), /not 'main'/, "branch master with no setting");
  check(run(r, [], { env: { SPRINT_MAIN_BRANCH: "master" } }).code === 0, "SPRINT_MAIN_BRANCH=master is honoured");
  r.write(".claude/settings.json", JSON.stringify({ env: { SPRINT_MAIN_BRANCH: "master" } }));
  r.commit("settings");
  check(run(r).code === 0, "env.SPRINT_MAIN_BRANCH in .claude/settings.json is honoured");

  // the sprint-main lock
  r = ready();
  mkdirSync(join(r.root, ".git/sprint-main.lock"));
  writeFileSync(join(r.root, ".git/sprint-main.lock/owner"), `LABEL=wave\nEPOCH=${Math.floor(Date.now() / 1000)}\nTOKEN=x\n`);
  no(run(r), /sprint-main lock is not free \(LOCKED\)/, "the sprint-main lock is held");

  // a linked worktree is never the place to run a wave
  r = ready();
  const wt = join(dirname(r.root), `${r.root.split("/").pop()}-wt`);
  git(r.root, "worktree", "add", "-q", "-b", "side", wt);
  const inWt = spawnSync(process.execPath, [join(wt, "scripts/orca/ready-check.mjs")], { cwd: wt, encoding: "utf8" });
  check(inWt.status === 1 && /linked worktree/.test(inWt.stdout), `a linked worktree: not ready (${inWt.stdout.trim()})`);
  git(r.root, "worktree", "remove", "--force", wt);

  // not a full-tier install
  r = makeRepo({ withFull: false });
  r.commit("lite");
  no(run(r), /not a full-tier install/, "scripts/sprint/claims.mjs missing");

  // not a git checkout at all
  const plain = spawnSync(process.execPath, [join(r.root, "scripts/orca/ready-check.mjs"), "--root", "/tmp"], { encoding: "utf8" });
  check(plain.status === 1 && /not a git checkout|linked worktree|not a/.test(plain.stdout), `a directory that is no checkout: not ready (${plain.stdout.trim()})`);
}

// ---- check 7: Claude has headroom (v1.27.0). Unknown never blocks; Gemini never blocks.
{
  const r = ready();
  const withUsage = (limits) => r.setState({ account: limits });
  const line = (args = []) => run(r, args);

  withUsage(usageLimits({ claude: { session: 40, weekly: 10 }, gemini: { session: 20, weekly: 20 } }));
  let res = line();
  check(res.code === 0 && /^ready-check: yes — 1 certified, unblocked sprint: S-001$/.test(res.line), `healthy usage: ready, and the line is unchanged (${res.line})`);
  const j = JSON.parse(line(["--json"]).out);
  check(j.ready === true && j.usage.claude.verdict === "ok" && j.usage.gemini.verdict === "ok", "--json carries both providers' readings when ready");

  // exhausted: skip, one line naming provider, window and reset time
  withUsage(usageLimits({ claude: { session: 30, weekly: 97, weeklyResetMinutes: 2 * 24 * 60 + 180 } }));
  res = line();
  no(res, /^ready-check: no — claude usage exhausted: weekly 97% used, resets \d{4}-\d\d-\d\dT\d\d:\d\dZ \(in 2d 3h\)$/, "Claude exhausted: skipped, naming the provider, the window and its reset time");
  const jb = JSON.parse(line(["--json"]).out);
  check(jb.ready === false && jb.usage.claude.verdict === "exhausted" && jb.usage.gemini.verdict === "ok", "--json says why, with both readings");
  withUsage(usageLimits({ claude: { session: 96, weekly: 10, sessionResetMinutes: 95 } }));
  no(line(), /claude usage exhausted: session 96% used, resets .* \(in 1h 35m\)$/, "the session window is named when it is the exhausted one");

  // low: only blocks with skipWhenLow
  withUsage(usageLimits({ claude: { session: 85, weekly: 10 } }));
  res = line();
  check(res.code === 0 && /^ready-check: yes — 1 certified, unblocked sprint: S-001 \(note: claude usage low: session 85% used, resets /.test(res.line) && res.line.split("\n").length === 1, `Claude low, skipWhenLow unset: still ready, with a note (${res.line})`);
  const cfg = JSON.parse(r.read("scripts/orca/config.json"));
  cfg.usage = { ...cfg.usage, skipWhenLow: true };
  r.write("scripts/orca/config.json", JSON.stringify(cfg));
  r.commit("skipWhenLow");
  no(line(), /^ready-check: no — claude usage low \(usage\.skipWhenLow is set\): session 85% used, resets /, "Claude low + skipWhenLow: skipped");
  withUsage(usageLimits({ claude: { session: 30, weekly: 30 } }));
  check(line().code === 0, "skipWhenLow does nothing while Claude has headroom");
  cfg.usage.skipWhenLow = false;
  r.write("scripts/orca/config.json", JSON.stringify(cfg));
  r.commit("skipWhenLow off");

  // unknown never blocks
  for (const [label, limits] of [
    ["stale", usageLimits({ claude: { session: 99, weekly: 99, ageMinutes: 90 } })],
    ["unavailable", usageLimits({ claude: { session: 99, weekly: 99, status: "unavailable" } })],
    ["errored", usageLimits({ claude: { session: 99, weekly: 99, error: "token expired" } })],
    ["missing", usageLimits({ claude: false })],
    ["account list failing", { $fail: "runtime_unavailable" }],
    ["account list unsupported", undefined],
  ]) {
    withUsage(limits);
    res = line();
    check(res.code === 0 && /^ready-check: yes — /.test(res.line), `unknown never blocks (${label}): ${res.line}`);
  }
  res = run(r, [], { env: { ORCA_BIN: "/nonexistent/orca" } });
  check(res.code === 0, "no orca binary: unknown, still ready");

  // Gemini never blocks — but is in the diagnostics
  withUsage(usageLimits({ claude: { session: 10, weekly: 10 }, gemini: { session: 99, weekly: 99 } }));
  res = line();
  check(res.code === 0 && /^ready-check: yes — /.test(res.line), "Gemini exhausted does not block a wave (reviews have a host fallback)");
  check(JSON.parse(line(["--json"]).out).usage.gemini.verdict === "exhausted", "…but --json reports it");
}

// ---- the usage call is the LAST check: a run that is skipped anyway never asks Orca
{
  const r = ready();
  r.setState({ account: usageLimits({ claude: { session: 99, weekly: 99 } }) });
  r.write("src/untracked.js", "x");
  const res = run(r);
  check(res.code === 1 && /working tree is dirty/.test(res.line) && r.called("account").length === 0, `a dirty tree is reported without calling orca (${res.line}; ${r.called("account").length} account call(s))`);
  const j = JSON.parse(run(r, ["--json"]).out);
  check(j.ready === false && j.usage === undefined, "…and --json has no usage block when it never asked");
  const fresh = ready();
  fresh.setState({ account: usageLimits() });
  run(fresh);
  check(fresh.called("account", "list").length === 1, "a ready run asks orca exactly once");
}

// ---- --limits: the unattended limits the prompt reads with a command (v1.31.0)
{
  const r = ready();
  r.setState({ account: usageLimits() });
  let res = run(r, ["--limits"]);
  check(res.code === 0 && res.line === "unattended limits: maxWaveSize=3 maxMinutes=180", `--limits prints the shipped defaults (${res.line})`);
  check(r.called("account").length === 0, "--limits runs no check and never asks orca");
  res = run(r, ["--limits", "--json"]);
  check(res.code === 0 && JSON.stringify(JSON.parse(res.out)) === JSON.stringify({ maxWaveSize: 3, maxMinutes: 180 }), `--limits --json (${res.out})`);

  const cfg = JSON.parse(r.read("scripts/orca/config.json"));
  cfg.unattended = { maxWaveSize: 2, maxMinutes: 45 };
  r.write("scripts/orca/config.json", JSON.stringify(cfg));
  check(run(r, ["--limits"]).line === "unattended limits: maxWaveSize=2 maxMinutes=45", "config.json sets the limits");
  cfg.unattended = { maxWaveSize: 0, maxMinutes: "soon" };
  r.write("scripts/orca/config.json", JSON.stringify(cfg));
  check(run(r, ["--limits"]).line === "unattended limits: maxWaveSize=3 maxMinutes=180", "a nonsense value falls back to the default");
  cfg.unattended = { maxWaveSize: 5 };
  r.write("scripts/orca/config.json", JSON.stringify(cfg));
  check(run(r, ["--limits"]).line === "unattended limits: maxWaveSize=5 maxMinutes=180", "one key set, the other defaults");
  delete cfg.unattended; // a seeded config.json written before this section existed
  r.write("scripts/orca/config.json", JSON.stringify(cfg));
  check(run(r, ["--limits"]).line === "unattended limits: maxWaveSize=3 maxMinutes=180", "a config.json without the section gets the defaults from the code");
  r.write("scripts/orca/config.json", "{ not json");
  check(run(r, ["--limits"]).code === 0 && /maxWaveSize=3/.test(run(r, ["--limits"]).line), "an unreadable config.json still works (defaults)");
}

done();
