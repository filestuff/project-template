#!/usr/bin/env node
// gate.sh --scoped (v1.28.0). The scoped gate may only ever run LESS than the full gate when the
// project asked for it AND nothing about the change or the sprint says otherwise. Pins:
//   - no scoped command configured (no file, blank, broken) → identical to the full gate
//   - a configured command runs against exactly the changed files that match `include`
//   - the full gate is forced by: critical tier, risk: high, an unreadable sprint, a deleted file,
//     any alwaysFull path (defaults, project list, and the floor that config cannot remove),
//     a change set no `include` glob covers, and too many files
//   - docs-only changes say so in one line and pass; a failing scoped command fails the gate
//   - a scoped pass leaves no full-gate record; a passing unscoped one does (opted-in projects only)
//   - the reduced worktree gate (link mode) is unaffected by --scoped
//   - gate.sh still merges cleanly into a downstream copy that edited the commands and the top
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const SPRINT = join(REPO, "lite/scripts/sprint");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "gate-scope-")));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
let failed = 0;
const check = (c, m) => {
  if (!c) {
    failed++;
    console.error(`FAIL ${m}`);
  }
};
const git = (dir, ...a) => execFileSync("git", ["-C", dir, "-c", "user.email=t@t", "-c", "user.name=t", ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const write = (root, rel, body) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
};

const sprintFile = (tier, risk) => `---\nsprint: S-001\nstatus: in-progress\ntier: ${tier}\nrisk: ${risk}\n---\n\n# S-001: thing\n`;
const gateJson = (scoped) => `${JSON.stringify({ scoped })}\n`;
let n = 0;

// fixture(): a repo on a sprint branch whose gate prints FULL-RAN. `scoped` is the gate.json
// content (null = no file). Changes are made AFTER this returns, uncommitted, the way an executor works.
function fixture({ scoped = null, tier = "standard", risk = "low", worktreeGate = "" } = {}) {
  const root = join(tmp, `repo${++n}`);
  mkdirSync(join(root, "scripts/sprint/quality"), { recursive: true });
  git(tmp, "init", "-q", "-b", "main", root);
  for (const f of ["gate-scope.mjs", "timings.mjs", "paths.mjs"]) cpSync(join(SPRINT, f), join(root, "scripts/sprint", f));
  for (const d of ["gate-scope", "timings"]) cpSync(join(SPRINT, d), join(root, "scripts/sprint", d), { recursive: true });
  for (const f of ["changes.mjs", "glob.mjs"]) cpSync(join(SPRINT, "quality", f), join(root, "scripts/sprint/quality", f));
  cpSync(join(REPO, "full-overlay/scripts/sprint/worktree-guard.sh"), join(root, "scripts/sprint/worktree-guard.sh"));
  const gate = readFileSync(join(SPRINT, "gate.sh"), "utf8").replace("{{GATE_COMMANDS}}", "echo FULL-RAN").replace("{{WORKTREE_GATE_COMMANDS}}", worktreeGate);
  write(root, "scripts/sprint/gate.sh", gate);
  if (scoped) write(root, "scripts/sprint/gate.json", gateJson(scoped));
  write(root, "docs/sprints/in-progress/S-001-thing.md", sprintFile(tier, risk));
  write(root, ".gitignore", ".claude/\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  git(root, "checkout", "-q", "-b", "S-001-thing");
  return root;
}
const gate = (root, ...args) => {
  const r = spawnSync("bash", [join(root, "scripts/sprint/gate.sh"), ...args], { cwd: root, encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, ran: /FULL-RAN/.test(r.stdout), last: r.stdout.trim().split("\n").at(-1) };
};
const CMD = { command: "echo SCOPED {files}", include: ["src/**", "tests/**"] };

// 1. nothing configured → --scoped IS the full gate
for (const [label, scoped] of [["no gate.json", null], ["blank command", { command: "" }], ["an older file without the key", {}]]) {
  const root = fixture({ scoped });
  write(root, "src/a.py", "x");
  const r = gate(root, "--scoped", "--sprint", "S-001");
  check(r.code === 0 && r.ran && r.last === "gate: all checks passed" && !/scoped/.test(r.out), `${label}: --scoped must run the full gate, silently: ${r.out}`);
}
{
  const root = fixture({ scoped: { command: "" } });
  write(root, "src/a.py", "x");
  check(gate(root).ran, "plain gate.sh (no flag) is the full gate");
}

// 2. configured: runs the command on the changed files that match include, and not the full gate
{
  const root = fixture({ scoped: CMD });
  write(root, "src/a.py", "x");
  write(root, "tests/test_a.py", "x");
  write(root, "docs/notes.md", "x");
  const r = gate(root, "--scoped", "--sprint", "S-001");
  check(r.code === 0 && !r.ran && /^SCOPED src\/a\.py tests\/test_a\.py$/m.test(r.out), `scoped command gets the included changed files only: ${r.out}`);
  check(/NOT a full gate pass/.test(r.last), `the last line says it is not a full pass: ${r.last}`);
  check(!r.out.includes("notes.md"), "an ignored doc is not passed to the command");
  const plain = gate(root);
  check(plain.ran && !/SCOPED/.test(plain.out), "without --scoped the full gate still runs, config or not");
}
{ // committed + uncommitted + untracked are all "the sprint's changes"
  const root = fixture({ scoped: CMD });
  write(root, "src/a.py", "x");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "S-001: a");
  write(root, "tests/test_b.py", "x");
  const r = gate(root, "--scoped", "--sprint", "S-001");
  check(/^SCOPED src\/a\.py tests\/test_b\.py$/m.test(r.out), `committed and untracked files both count: ${r.out}`);
}
{ // a file name with a quote cannot break out of the shell command
  const root = fixture({ scoped: { command: "printf '%s|' {files}", include: ["**"] } });
  write(root, "src/it's.py", "x");
  const r = gate(root, "--scoped", "--sprint", "S-001");
  check(r.code === 0 && r.out.includes("src/it's.py|"), `quoting: ${r.out}`);
}

// 3. nothing runnable
{
  const root = fixture({ scoped: CMD });
  write(root, "docs/guide.md", "x");
  const r = gate(root, "--scoped", "--sprint", "S-001");
  check(r.code === 0 && !r.ran && /only ignored paths changed \(docs\); nothing to run/.test(r.out) && r.out.trim().split("\n").length === 1, `docs only: one line, exit 0: ${r.out}`);
  const clean = fixture({ scoped: CMD });
  const c = gate(clean, "--scoped", "--sprint", "S-001");
  check(c.code === 0 && /nothing has changed/.test(c.out), `no changes at all: ${c.out}`);
}

// 4. always full
for (const [label, file] of [["a lockfile", "pnpm-lock.yaml"], ["package.json in a package", "packages/web/package.json"], ["CI", ".github/workflows/ci.yml"], ["a migration", "db/migrations/001.sql"], ["a tool config", "vite.config.ts"]]) {
  const root = fixture({ scoped: CMD });
  write(root, "src/a.py", "x");
  write(root, file, "x");
  const r = gate(root, "--scoped", "--sprint", "S-001");
  check(r.ran && r.out.includes(`${file} is on the always-full list`), `${label} must force the full gate and name the file: ${r.out}`);
}
{ // the project's own list replaces the defaults...
  const root = fixture({ scoped: { ...CMD, alwaysFull: ["shared/**"] } });
  write(root, "src/a.py", "x");
  write(root, "shared/util.py", "x");
  check(gate(root, "--scoped", "--sprint", "S-001").out.includes("shared/util.py is on the always-full list"), "a project-listed always-full glob forces the full gate");
  const other = fixture({ scoped: { command: "echo SCOPED {files}", include: ["**"], alwaysFull: [] } });
  write(other, "src/a.py", "x");
  write(other, "pnpm-lock.yaml", "x");
  check(!gate(other, "--scoped", "--sprint", "S-001").ran, "an emptied alwaysFull list is honoured (that is the user's decision to make)");
  // ...but the floor cannot be removed by config: editing the gate itself is always gated in full
  for (const f of ["scripts/sprint/gate.sh", "scripts/sprint/gate.json", "scripts/sprint/quality.json", ".github/workflows/x.yml"]) {
    const floor = fixture({ scoped: { command: "echo SCOPED {files}", include: ["**"], alwaysFull: [] } });
    if (existsSync(join(floor, f))) writeFileSync(join(floor, f), `${readFileSync(join(floor, f), "utf8")}\n# edit\n`);
    else write(floor, f, "{}\n");
    check(gate(floor, "--scoped", "--sprint", "S-001").ran, `${f} is on the floor: never scoped, whatever alwaysFull says`);
  }
}

// 5. sprint-level forcing
for (const [label, opts, reason] of [["critical tier", { tier: "critical" }, /tier critical/], ["risk: high", { risk: "high" }, /risk: high/]]) {
  const root = fixture({ scoped: CMD, ...opts });
  write(root, "src/a.py", "x");
  const r = gate(root, "--scoped", "--sprint", "S-001");
  check(r.ran && !/SCOPED/.test(r.out) && reason.test(r.out), `${label}: full gate in the worktree too: ${r.out}`);
}
{
  const root = fixture({ scoped: CMD });
  write(root, "src/a.py", "x");
  const r = gate(root, "--scoped", "--sprint", "S-999");
  check(r.ran && /cannot be read/.test(r.out), `an unknown sprint cannot prove it is low risk → full: ${r.out}`);
  const byBranch = gate(root, "--scoped"); // no --sprint: S-001 comes from the branch name
  check(!byBranch.ran && /SCOPED/.test(byBranch.out), `the sprint is inferred from the branch name: ${byBranch.out}`);
  git(root, "checkout", "-q", "-b", "train-W-1");
  write(root, "docs/sprints/in-progress/S-002-other.md", sprintFile("standard", "low").replace("S-001", "S-002"));
  const train = gate(root, "--scoped");
  check(train.ran && /cannot be read/.test(train.out), `a train branch names no sprint: pass --sprint, else full: ${train.out}`);
}

// 6. the change set decides
{
  const root = fixture({ scoped: CMD });
  write(root, "src/old.py", "x");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base");
  git(root, "checkout", "-q", "main");
  git(root, "merge", "-q", "S-001-thing");
  git(root, "checkout", "-q", "-b", "S-002-del");
  write(root, "docs/sprints/in-progress/S-002-del.md", sprintFile("standard", "low").replace("S-001", "S-002"));
  git(root, "rm", "-q", "src/old.py");
  write(root, "tests/test_x.py", "x");
  const r = gate(root, "--scoped", "--sprint", "S-002");
  check(r.ran && /src\/old\.py was deleted/.test(r.out), `a deleted file forces the full gate: ${r.out}`);
}
{
  const root = fixture({ scoped: CMD });
  write(root, "lib/other.rs", "x");
  const r = gate(root, "--scoped", "--sprint", "S-001");
  check(r.ran && /no changed file matches the include globs/.test(r.out), `code no include glob covers → full, never silently skipped: ${r.out}`);
  const many = fixture({ scoped: { command: "echo {files}", include: ["**"] } });
  for (let i = 0; i < 201; i++) write(many, `src/f${i}.py`, "x");
  check(gate(many, "--scoped", "--sprint", "S-001").out.includes("too many for a narrow run"), "more than 200 changed files → full");
}

// 7. a failing scoped command fails the gate; a broken config falls back to the full gate
{
  const root = fixture({ scoped: { command: "exit 3 # {files}", include: ["**"] } });
  write(root, "src/a.py", "x");
  const r = gate(root, "--scoped", "--sprint", "S-001");
  check(r.code === 1 && !r.ran && /scoped command failed \(exit 3\)/.test(r.out), `failing scoped command: ${r.code} ${r.out}`);
  const broken = fixture();
  write(broken, "scripts/sprint/gate.json", "{ nope");
  write(broken, "src/a.py", "x");
  const b = gate(broken, "--scoped", "--sprint", "S-001");
  check(b.code === 0 && b.ran && /unreadable/.test(b.out), `a broken gate.json runs the full gate: ${b.out}`);
}

// 8. records: only an UNSCOPED pass, only for a project that opted in, only for that exact tree
const recordsOf = (root) => {
  const d = join(root, ".git/sprint-gate");
  return existsSync(d) ? readFileSync(join(d, execFileSync("ls", [d], { encoding: "utf8" }).trim().split("\n")[0]), "utf8") : "";
};
const verdict = (root, rev = "HEAD") => spawnSync("node", [join(root, "scripts/sprint/gate-scope.mjs"), "landing-check", "--rev", rev, "--root", root], { cwd: root, encoding: "utf8" });
{
  const root = fixture({ scoped: CMD });
  write(root, "src/a.py", "x");
  gate(root, "--scoped", "--sprint", "S-001");
  check(recordsOf(root) === "", "a scoped pass leaves no full-gate record");
  gate(root, "--sprint", "S-001");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "S-001: a");
  check(/"kind":"full"/.test(recordsOf(root)) && verdict(root).stdout.trim() === "recorded" && verdict(root).status === 0, "a passing full gate is recorded against the tree that was gated (and the commit made after it has that tree)");
  write(root, "src/b.py", "x");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "S-001: b");
  const stale = verdict(root);
  check(stale.stdout.trim() === "missing" && stale.status === 4, `a later commit changes the tree: the record no longer applies: ${stale.stdout}`);
  const failing = fixture({ scoped: CMD });
  write(failing, "scripts/sprint/gate.sh", readFileSync(join(failing, "scripts/sprint/gate.sh"), "utf8").replace("echo FULL-RAN", "exit 1"));
  write(failing, "src/a.py", "x");
  gate(failing, "--sprint", "S-001");
  check(recordsOf(failing) === "", "a failing gate is never recorded");
  const off = fixture({ scoped: { command: "" } });
  write(off, "src/a.py", "x");
  gate(off, "--sprint", "S-001");
  git(off, "add", "-A");
  git(off, "commit", "-qm", "S-001: a");
  check(!existsSync(join(off, ".git/sprint-gate")) && verdict(off).stdout.trim() === "not-required" && verdict(off).status === 0, "a project that has not opted in: nothing recorded, landing requires nothing (unchanged behaviour)");
  const broken = fixture();
  write(broken, "scripts/sprint/gate.json", "{ nope");
  const v = verdict(broken);
  check(v.stdout.trim() === "missing" && v.status === 4, "an unreadable gate.json counts as opted in at landing — never the loose side");
}

// 9. gate runs are timed (scoped and full) when the sprint is known
{
  const root = fixture({ scoped: CMD });
  write(root, "src/a.py", "x");
  gate(root, "--scoped", "--sprint", "S-001");
  gate(root, "--sprint", "S-001");
  const lines = readFileSync(join(root, ".git/sprint-timings/S-001.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  check(lines.length === 2 && lines[0].mark === "gate" && lines[0].kind === "scoped" && lines[1].kind === "full" && lines.every((l) => l.rc === 0), `each gate run is stamped with its kind: ${JSON.stringify(lines)}`);
  const timingsDir = join(root, "scripts/sprint/timings.mjs");
  rmSync(timingsDir);
  const r = gate(root, "--scoped", "--sprint", "S-001");
  check(r.code === 0, "a gate with no timings script still passes (the record hook fails open)");
}

// 10. the reduced worktree gate (link mode / worktree gate commands) is unaffected by --scoped
{
  const root = fixture({ scoped: CMD, worktreeGate: "echo REDUCED-RAN" });
  write(root, "src/a.py", "x");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "S-001: a");
  const wt = join(tmp, `linked${n}`);
  git(root, "worktree", "add", "-q", wt, "-b", "S-001-wt");
  const r = spawnSync("bash", [join(wt, "scripts/sprint/gate.sh"), "--scoped", "--sprint", "S-001"], { cwd: wt, encoding: "utf8" });
  check(r.status === 0 && /REDUCED-RAN/.test(r.stdout) && !/SCOPED/.test(r.stdout), `in a linked worktree the reduced gate decides, --scoped or not: ${r.stdout}${r.stderr}`);
  const rec = readFileSync(join(root, ".git/sprint-gate", execFileSync("ls", [join(root, ".git/sprint-gate")], { encoding: "utf8" }).trim().split("\n")[0]), "utf8");
  check(/"kind":"reduced"/.test(rec), "a reduced pass is recorded as reduced — the worktree's own full-strength gate in link mode");
}

// 11. configure
{
  const root = fixture();
  const cfg = (...a) => spawnSync("node", [join(root, "scripts/sprint/gate-scope.mjs"), "configure", ...a], { cwd: root, encoding: "utf8" });
  check(cfg().status === 1, "configure needs a command");
  const r = cfg("--command", "pytest {files}", "--include", "tests/**, **/test_*.py");
  const saved = JSON.parse(readFileSync(join(root, "scripts/sprint/gate.json"), "utf8"));
  check(r.status === 0 && saved.scoped.command === "pytest {files}" && JSON.stringify(saved.scoped.include) === JSON.stringify(["tests/**", "**/test_*.py"]), `configure writes the keys it is given: ${JSON.stringify(saved)}`);
  write(root, "scripts/sprint/gate.json", gateJson({ command: "old", alwaysFull: ["keep/**"] }));
  cfg("--command", "new {files}");
  const kept = JSON.parse(readFileSync(join(root, "scripts/sprint/gate.json"), "utf8")).scoped;
  check(kept.command === "new {files}" && JSON.stringify(kept.alwaysFull) === JSON.stringify(["keep/**"]), "configure keeps the keys it was not given");
  check(/no \{files\} placeholder/.test(cfg("--command", "pytest -q").stderr), "a command with no {files} gets a note");
}

// 12. an install that edited gate.sh still merges the new one cleanly (the upgrade is a three-way merge)
{
  const gateNew = readFileSync(join(SPRINT, "gate.sh"), "utf8");
  const drop = (text, from, to, tail = 2) => {
    const lines = text.split("\n");
    const a = lines.findIndex((l) => l.startsWith(from));
    const b = lines.findIndex((l, i) => i > a && (to === "fi" ? l === "fi" : l.startsWith(to)));
    return [...lines.slice(0, a), ...lines.slice(b + tail)].join("\n");
  };
  const gateOld = drop(drop(gateNew, "# Scoped gate + run record", "trap gate_record EXIT"), "# Scoped mode (--scoped)", "fi", 1).replace("      GATE_KIND=reduced\n", "");
  check(!gateOld.includes("gate_record") && !gateOld.includes("GATE_SCOPED") && gateOld.includes("{{GATE_COMMANDS}}"), "could not derive the pre-v1.28.0 gate");
  const render = (t, cmds, wt) => t.replace("{{GATE_COMMANDS}}", cmds).replace("{{WORKTREE_GATE_COMMANDS}}", wt);
  const dir = join(tmp, "merge");
  mkdirSync(dir);
  writeFileSync(join(dir, "old.sh"), render(gateOld, "echo base", ""));
  writeFileSync(join(dir, "new.sh"), render(gateNew, "echo base", ""));
  writeFileSync(join(dir, "local.sh"), render(gateOld, "uv run ruff check . && uv run pytest -q", "./node_modules/.bin/biome check .").replace("set -euo pipefail\n", "set -euo pipefail\nexport PYTHONHASHSEED=0 # local edit\n"));
  const m = spawnSync("git", ["merge-file", join(dir, "local.sh"), join(dir, "old.sh"), join(dir, "new.sh")], { encoding: "utf8" });
  const merged = readFileSync(join(dir, "local.sh"), "utf8");
  check(m.status === 0, `gate.sh's three-way merge conflicts with a downstream copy (${m.status})`);
  check(merged.includes("uv run pytest -q") && merged.includes("biome check .") && merged.includes("PYTHONHASHSEED=0 # local edit") && merged.includes("gate_record") && merged.includes('GATE_SCOPED" = 1'), "the merge kept their commands and edit and brought the scoped gate");
  check(spawnSync("bash", ["-n", join(dir, "local.sh")]).status === 0, "the merged gate is valid bash");
}

if (failed) {
  console.error(`test-gate-scope: ${failed} check(s) failed`);
  process.exit(1);
}
console.log("test-gate-scope: all checks passed");
