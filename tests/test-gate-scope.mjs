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

// 13. suggest: the runner a repo has → one concrete scoped command (v1.33.0)
{
  const suggestIn = (files, ...args) => {
    const root = fixture();
    for (const [rel, body] of Object.entries(files)) write(root, rel, body);
    const r = spawnSync("node", [join(root, "scripts/sprint/gate-scope.mjs"), "suggest", "--root", root, ...args], { cwd: root, encoding: "utf8" });
    return { root, status: r.status, out: r.stdout, err: r.stderr, json: args.includes("--json") && r.stdout ? JSON.parse(r.stdout) : null };
  };
  const pkg = (o) => JSON.stringify(o);
  const cases = [
    ["vitest", { "package.json": pkg({ devDependencies: { vitest: "^2.0.0" } }) }, "./node_modules/.bin/vitest related --run --passWithNoTests {files}", "**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}"],
    ["vitest (config file only)", { "package.json": "{}", "vitest.config.ts": "export default {}" }, "./node_modules/.bin/vitest related --run --passWithNoTests {files}", null],
    ["jest", { "package.json": pkg({ devDependencies: { jest: "^29" } }) }, "./node_modules/.bin/jest --passWithNoTests --findRelatedTests {files}", "**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}"],
    ["jest (key in package.json)", { "package.json": pkg({ jest: { preset: "ts-jest" } }) }, "./node_modules/.bin/jest --passWithNoTests --findRelatedTests {files}", null],
    ["pytest (pytest.ini)", { "pytest.ini": "[pytest]\n" }, "pytest {files}", "tests/**"],
    ["pytest (pyproject)", { "pyproject.toml": "[tool.pytest.ini_options]\ntestpaths = ['tests']\n" }, "pytest {files}", null],
    ["pytest (requirements)", { "requirements-dev.txt": "ruff\npytest>=8\n" }, "pytest {files}", null],
    ["pytest (conftest)", { "tests/conftest.py": "" }, "pytest {files}", null],
    ["go test", { "go.mod": "module x\ngo 1.21\n" }, "go test $(for f in {files}; do dirname \"$f\"; done | sort -u | sed 's|^|./|')", "**/*.go"],
    ["cargo test", { "Cargo.toml": "[package]\nname = \"x\"\n" }, null, "**/*.rs"],
  ];
  for (const [name, files, command, include] of cases) {
    const r = suggestIn(files, "--json");
    check(r.json?.status === "proposal" && (command === null ? /cargo test --manifest-path/.test(r.json.command) : r.json.command === command), `suggest ${name}: proposes ${command ?? "a cargo --manifest-path loop"}, got ${JSON.stringify(r.json)}`);
    check(r.json?.command.includes("{files}") && r.json.include.length > 0 && (!include || r.json.include.includes(include)) && r.json.evidence && r.json.note, `suggest ${name}: carries {files}, include globs, the evidence and a note`);
  }
  // vitest wins over jest when both are present, and says so
  let r = suggestIn({ "package.json": pkg({ devDependencies: { vitest: "1", jest: "29" } }) }, "--json");
  check(r.json?.runner === "vitest" && JSON.stringify(r.json.alsoFound) === '["jest"]', "suggest: vitest wins over jest and names it");
  // two languages: no single command covers them, so it asks instead of proposing
  r = suggestIn({ "package.json": pkg({ devDependencies: { vitest: "1" } }), "go.mod": "module x\n" }, "--json");
  check(r.json?.status === "multiple" && JSON.stringify(r.json.candidates.map((c) => c.runner)) === '["vitest","go test"]' && r.json.candidates.every((c) => c.command.includes("{files}") && c.include.length) && !r.json.command, `suggest: two runners → multiple, each candidate carries its command, no top-level command: ${JSON.stringify(r.json)}`);
  {
    const root = fixture();
    write(root, "package.json", pkg({ devDependencies: { vitest: "1" } }));
    write(root, "go.mod", "module x\n");
    const sg = (...a) => spawnSync("node", [join(root, "scripts/sprint/gate-scope.mjs"), "suggest", "--root", root, ...a], { cwd: root, encoding: "utf8" });
    check(sg("--apply").status === 1 && /--runner/.test(sg("--apply").stderr), "suggest --apply with two runners asks for --runner");
    check(sg("--apply", "--runner", "nope").status === 1, "suggest --apply --runner <unknown> applies nothing");
    check(sg("--apply", "--runner", "go test").status === 0 && JSON.parse(readFileSync(join(root, "scripts/sprint/gate.json"), "utf8")).scoped.command.startsWith("go test "), "suggest --apply --runner <name> writes that candidate");
  }
  // nothing recognised
  r = suggestIn({ "README.md": "x" }, "--json");
  check(r.json?.status === "none", "suggest: no runner → none");
  // a package.json that is not JSON never crashes the read
  r = suggestIn({ "package.json": "{ not json" }, "--json");
  check(r.status === 0 && r.json?.status === "none", "suggest: an unreadable package.json is just no runner");
  // human output names the command and how to apply it
  r = suggestIn({ "pytest.ini": "[pytest]\n" });
  check(r.status === 0 && /command: pytest \{files\}/.test(r.out) && /suggest --apply/.test(r.out), `suggest: text output: ${r.out}`);

  // --apply writes the command and include globs and leaves the rest of gate.json alone; a second look says already-set
  const root = fixture();
  write(root, "package.json", pkg({ devDependencies: { vitest: "1" } }));
  const sg = (...a) => spawnSync("node", [join(root, "scripts/sprint/gate-scope.mjs"), "suggest", "--root", root, ...a], { cwd: root, encoding: "utf8" });
  write(root, "scripts/sprint/gate.json", gateJson({ command: "", alwaysFull: ["keep/**"] }));
  const ap = sg("--apply");
  const saved = JSON.parse(readFileSync(join(root, "scripts/sprint/gate.json"), "utf8")).scoped;
  check(ap.status === 0 && saved.command.startsWith("./node_modules/.bin/vitest related") && saved.include[0].includes("{js,jsx,ts") && JSON.stringify(saved.alwaysFull) === '["keep/**"]', `suggest --apply writes command and include (brace globs intact), keeps other keys: ${JSON.stringify(saved)}`);
  check(JSON.parse(sg("--json").stdout).status === "already-set" && sg("--apply").status === 1, "suggest: once a command is set the offer is already-set and --apply has nothing to do");
  // …and what it wrote is a working scoped gate: a changed source file runs the command on exactly that file
  write(root, "scripts/sprint/gate.json", gateJson({ command: "echo SCOPED-RAN {files}", include: saved.include }));
  // the configuration lands on main first: editing gate.json inside a sprint always runs the full gate
  git(root, "stash", "push", "-u", "-q", "-m", "gate-scope-test-config");
  git(root, "checkout", "-q", "main");
  git(root, "stash", "pop", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "configure");
  git(root, "checkout", "-q", "S-001-thing");
  git(root, "merge", "-q", "main");
  write(root, "src/a.ts", "export const a = 1;\n");
  const gr = gate(root, "--scoped", "--sprint", "S-001");
  check(gr.code === 0 && /SCOPED-RAN src\/a\.ts/.test(gr.out) && !gr.ran, `the include globs a suggestion writes select a changed .ts file: ${gr.out}`);

  // --decline: recorded in gate.json, the next suggest says declined, --apply still works if the owner changes their mind
  const root2 = fixture();
  write(root2, "pytest.ini", "[pytest]\n");
  const sg2 = (...a) => spawnSync("node", [join(root2, "scripts/sprint/gate-scope.mjs"), "suggest", "--root", root2, ...a], { cwd: root2, encoding: "utf8" });
  check(sg2("--decline").status === 0, "suggest --decline succeeds");
  const dj = JSON.parse(readFileSync(join(root2, "scripts/sprint/gate.json"), "utf8"));
  check(dj.scopedGateOffer === "declined" && dj.scoped?.command === undefined, `--decline records the answer without setting a command: ${JSON.stringify(dj)}`);
  check(JSON.parse(sg2("--json").stdout).status === "declined", "a declined offer is not made again");
  check(sg2("--apply").status === 0 && JSON.parse(readFileSync(join(root2, "scripts/sprint/gate.json"), "utf8")).scoped.command === "pytest {files}", "…but --apply (the owner changed their mind) still applies it");
  check(JSON.parse(readFileSync(join(root2, "scripts/sprint/gate.json"), "utf8")).scopedGateOffer === "declined", "the record survives a later configure");
  // a gate.json with the marker is still a valid, blank scoped config: --scoped is the full gate
  const root3 = fixture();
  write(root3, "scripts/sprint/gate.json", `${JSON.stringify({ scopedGateOffer: "declined", scoped: { command: "" } })}\n`);
  write(root3, "src/a.ts", "x\n");
  check(gate(root3, "--scoped", "--sprint", "S-001").ran, "a declined, blank gate.json still means --scoped is the full gate");

  // the go and cargo commands do what they say. go: only the changed packages are tested.
  const have = (bin, ...a) => spawnSync(bin, a, { stdio: "ignore" }).status === 0;
  const runCmd = (command, files, cwd, env = {}) => spawnSync("bash", ["-c", command.replaceAll("{files}", files.map((f) => `'${f}'`).join(" "))], { cwd, encoding: "utf8", env: { ...process.env, ...env } });
  const goCmd = cases.find((c) => c[0] === "go test")[2];
  if (have("go", "version")) {
    const mod = join(tmp, "gomod");
    write(mod, "go.mod", "module ex.com/m\ngo 1.21\n");
    write(mod, "root.go", "package m\nfunc One() int { return 1 }\n");
    write(mod, "root_test.go", 'package m\nimport "testing"\nfunc TestRoot(t *testing.T) { if One() != 1 { t.Fatal("x") } }\n');
    write(mod, "a/a.go", "package a\nfunc A() int { return 2 }\n");
    write(mod, "a/a_test.go", 'package a\nimport "testing"\nfunc TestA(t *testing.T) { t.Log("a") }\n');
    write(mod, "b/b_test.go", 'package b\nimport "testing"\nfunc TestB(t *testing.T) { t.Fatal("b must not run") }\n');
    const g = runCmd(goCmd, ["root.go", "a/a.go"], mod, { GOFLAGS: "-mod=mod", GOCACHE: join(tmp, "gocache") });
    check(g.status === 0 && /ex\.com\/m\s/.test(g.stdout) && /ex\.com\/m\/a/.test(g.stdout) && !/m\/b/.test(g.stdout), `go: tests the packages of the changed files (root and a), not b: ${g.stdout}${g.stderr}`);
    const gb = runCmd(goCmd, ["b/b_test.go"], mod, { GOFLAGS: "-mod=mod", GOCACHE: join(tmp, "gocache") });
    check(gb.status !== 0, "go: a failing package in the changed set fails the scoped gate");
  } else console.log("note: go not installed — go command not executed");
  // cargo: a stand-in `cargo` logs its arguments; each changed file goes to its nearest crate, once, and a failure stops the run
  {
    const ws = join(tmp, "cargows");
    for (const f of ["Cargo.toml", "crates/a/Cargo.toml", "crates/b/Cargo.toml"]) write(ws, f, "[package]\n");
    for (const f of ["crates/a/src/lib.rs", "crates/a/src/x/deep.rs", "crates/b/src/lib.rs", "src/main.rs"]) write(ws, f, "");
    const bin = join(tmp, "cargobin");
    write(bin, "cargo", '#!/bin/sh\necho "$@" >> "$CARGO_LOG"\n[ "${CARGO_FAIL:-}" ] && [ "$3" = "$CARGO_FAIL" ] && exit 101\nexit 0\n');
    spawnSync("chmod", ["+x", join(bin, "cargo")]);
    const log = join(tmp, "cargo.log");
    const env = { PATH: `${bin}:${process.env.PATH}`, CARGO_LOG: log };
    const rc = cases.find((c) => c[0] === "cargo test");
    const cmd = suggestIn(rc[1], "--json").json.command;
    writeFileSync(log, "");
    const c1 = runCmd(cmd, ["crates/a/src/lib.rs", "crates/a/src/x/deep.rs", "crates/b/src/lib.rs"], ws, env);
    check(c1.status === 0 && readFileSync(log, "utf8") === "test --manifest-path crates/a/Cargo.toml\ntest --manifest-path crates/b/Cargo.toml\n", `cargo: each changed crate once, via its own manifest: ${readFileSync(log, "utf8")}`);
    writeFileSync(log, "");
    runCmd(cmd, ["src/main.rs"], ws, env);
    check(readFileSync(log, "utf8") === "test --manifest-path ./Cargo.toml\n", `cargo: a file at the root belongs to the root crate: ${readFileSync(log, "utf8")}`);
    writeFileSync(log, "");
    const c3 = runCmd(cmd, ["crates/a/src/lib.rs", "crates/b/src/lib.rs"], ws, { ...env, CARGO_FAIL: "crates/a/Cargo.toml" });
    check(c3.status !== 0 && readFileSync(log, "utf8") === "test --manifest-path crates/a/Cargo.toml\n", "cargo: a failing crate fails the scoped gate and stops the run");
  }
}

if (failed) {
  console.error(`test-gate-scope: ${failed} check(s) failed`);
  process.exit(1);
}
console.log("test-gate-scope: all checks passed");
