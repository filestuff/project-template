#!/usr/bin/env node
// scripts/sprint/quality-check.mjs on scratch repos (mktemp -d): the shape-limit ratchet, its
// modes, its adapters and its built-in checks.
//
//   - Ratchet semantics use the REAL Biome from this repo's node_modules (rule: useMaxParams,
//     noExcessiveLinesPerFunction, noExcessiveCognitiveComplexity).
//   - The ruff and ESLint adapters are driven by fake binaries that emit each tool's real JSON
//     shape (recorded from the tools' own output), so thresholds-to-tool wiring and parsing are
//     checked deterministically. When a real ruff is installed, one smoke test also runs it;
//     when not, a visible NOTE says the adapter was tested against fixture output only.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const QC = join(REPO, "lite/scripts/sprint/quality-check.mjs");
const BIOME = join(REPO, "node_modules/.bin/biome");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "quality-check-test-")));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY"]) delete GIT_ENV[k];

let failed = 0;
const check = (c, m) => {
  if (!c) {
    failed++;
    console.error(`FAIL ${m}`);
  }
};
const git = (dir, ...a) => execFileSync("git", ["-C", dir, "-c", "commit.gpgsign=false", ...a], { encoding: "utf8", env: GIT_ENV, stdio: ["ignore", "pipe", "pipe"] });
const write = (root, rel, body) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
};
let counter = 0;

// A scratch repo with quality.json (biome real by default) and an initial commit of `files`.
function repo(files, config = {}, { adapters } = {}) {
  const root = join(tmp, `r${++counter}`);
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  const cfg = { adapters: adapters ?? { biome: { enabled: true, command: BIOME } }, ...config };
  write(root, "scripts/sprint/quality.json", JSON.stringify(cfg));
  for (const [rel, body] of Object.entries(files)) write(root, rel, body);
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base", "--no-verify");
  return root;
}
const commit = (root, msg = "next") => {
  git(root, "add", "-A");
  git(root, "commit", "-qm", msg, "--no-verify");
};
function qc(root, args, env = {}) {
  const r = spawnSync("node", [QC, ...args], { cwd: root, encoding: "utf8", env: { ...GIT_ENV, FAKE_LOG: join(tmp, "calls.log"), ...env } });
  return { code: r.status, out: r.stdout, err: r.stderr, all: `${r.stdout}${r.stderr}` };
}
const staged = (root) => {
  git(root, "add", "-A");
  return qc(root, ["--staged"]);
};

const fn = (name, n) => `export function ${name}(${Array.from({ length: n }, (_, i) => `p${i}`).join(", ")}) {\n  return 0;\n}\n`;
const PARAMS2 = { thresholds: { maxParams: 2 } };

// ---------------------------------------------------------------- nothing to check costs nothing
{
  const root = repo({ "src/a.ts": fn("f", 1) });
  write(root, "README.md", "# docs only\n");
  write(root, "docs/guide.md", "text\n");
  write(root, "scripts/sprint/helper.mjs", fn("g", 9)); // template-managed path: excluded by default
  const t0 = Date.now();
  const r = staged(root);
  check(r.code === 0 && r.all === "", `a docs/template-only commit exits 0 silently: ${r.code} ${r.all}`);
  check(Date.now() - t0 < 2000, "a docs-only commit must cost milliseconds, not seconds");
}

// ---------------------------------------------------------------- ratchet (real Biome)
{
  const root = repo({ "src/a.ts": fn("old", 3) }, PARAMS2);
  write(root, "src/a.ts", `${fn("old", 3)}${fn("fine", 1)}`);
  let r = staged(root);
  check(r.code === 0, `touching a file with an existing violation, without adding one, passes: ${r.all}`);
  commit(root);

  write(root, "src/a.ts", `${fn("old", 4)}${fn("fine", 1)}`);
  r = staged(root);
  check(r.code === 1 && /src\/a\.ts:1/.test(r.err) && /you made it worse/.test(r.err) && /was 3/.test(r.err), `making an existing violation worse fails, with file:line and the old value: ${r.all}`);
  git(root, "reset", "-q", "--hard");

  write(root, "src/a.ts", `${fn("old", 3)}${fn("fine", 1)}${fn("brandNew", 3)}`);
  r = staged(root);
  check(r.code === 1 && /src\/a\.ts:7/.test(r.err) && !/made it worse/.test(r.err), `a second violation in the same file fails: ${r.all}`);
  git(root, "reset", "-q", "--hard");

  write(root, "src/clean.ts", fn("c", 2));
  r = staged(root);
  check(r.code === 0, `a new clean file passes: ${r.all}`);
  commit(root);
  write(root, "src/dirty.ts", fn("d", 3));
  r = staged(root);
  check(r.code === 1 && /src\/dirty\.ts:1/.test(r.err), `a new file must be clean: ${r.all}`);
  git(root, "reset", "-q", "--hard");
  rmSync(join(root, "src/dirty.ts"), { force: true });

  git(root, "rm", "-q", "src/a.ts");
  r = qc(root, ["--staged"]);
  check(r.code === 0 && r.all === "", `a deleted file is ignored: ${r.all}`);
  git(root, "reset", "-q", "--hard");
}

// ---------------------------------------------------------------- renames compare against the old path
{
  const body = `${fn("old", 3)}${Array.from({ length: 12 }, (_, i) => fn(`pad${i}`, 1)).join("")}`;
  const root = repo({ "src/before.ts": body }, PARAMS2);
  git(root, "mv", "src/before.ts", "src/after.ts");
  let r = qc(root, ["--staged"]);
  check(r.code === 0, `a pure rename keeps its old violation without failing: ${r.all}`);
  commit(root, "rename");
  git(root, "mv", "src/after.ts", "src/again.ts");
  write(root, "src/again.ts", body.replace("export function old(p0, p1, p2)", "export function old(p0, p1, p2, p3)"));
  r = staged(root);
  check(r.code === 1 && /src\/again\.ts/.test(r.err) && /you made it worse/.test(r.err), `a rename that also worsens the violation fails: ${r.all}`);
}

// ---------------------------------------------------------------- --staged reads the index, not the working tree
{
  const root = repo({ "src/a.ts": fn("f", 1) }, PARAMS2);
  write(root, "src/a.ts", fn("f", 1) + fn("g", 3));
  git(root, "add", "src/a.ts"); // staged: a violation
  write(root, "src/a.ts", fn("f", 1)); // working tree: fixed again, not staged
  let r = qc(root, ["--staged"]);
  check(r.code === 1, `--staged judges what is staged even when the working tree is clean: ${r.all}`);
  git(root, "reset", "-q", "--hard");
  write(root, "src/a.ts", fn("f", 1) + fn("g", 1));
  git(root, "add", "src/a.ts"); // staged: clean
  write(root, "src/a.ts", fn("f", 1) + fn("g", 3)); // working tree: dirty, not staged
  r = qc(root, ["--staged"]);
  check(r.code === 0, `--staged ignores unstaged working-tree changes: ${r.all}`);
}

// ---------------------------------------------------------------- --base uses the merge-base, and the working tree
{
  const root = repo({ "src/a.ts": fn("old", 3) }, PARAMS2);
  git(root, "checkout", "-q", "-b", "feature");
  git(root, "checkout", "-q", "main");
  write(root, "src/main-only.ts", fn("mainOnly", 5)); // a violation that lands on main after the branch point
  commit(root, "main moves on");
  git(root, "checkout", "-q", "feature");
  write(root, "src/f.ts", fn("ok", 2));
  commit(root, "feature work");
  let r = qc(root, ["--base", "main"]);
  check(r.code === 0, `--base compares with the merge-base, so main's later violation is not the branch's: ${r.all}`);
  write(root, "src/g.ts", fn("bad", 3)); // uncommitted + untracked: still part of the change
  r = qc(root, ["--base", "main"]);
  check(r.code === 1 && /src\/g\.ts:1/.test(r.err), `--base sees uncommitted and untracked files: ${r.all}`);
  r = qc(root, ["--base", "auto"]);
  check(r.code === 1, `--base auto resolves the main branch: ${r.all}`);
  git(root, "checkout", "-q", "main");
  rmSync(join(root, "src/g.ts"));
  r = qc(root, ["--base", "auto"]);
  check(r.code === 0, `--base auto on the main branch compares with HEAD: ${r.all}`);
  r = qc(root, ["--base", "no-such-ref"]);
  check(r.code === 2, `an unknown base is a usage error (exit 2): ${r.code} ${r.all}`);
}

// ---------------------------------------------------------------- --all reports everything, never gates
{
  const root = repo({ "src/a.ts": fn("old", 3), "src/b.ts": fn("old2", 4) }, PARAMS2);
  const r = qc(root, ["--all"]);
  check(r.code === 0 && /2 violation/.test(r.out) && /useMaxParams/.test(r.out), `--all counts violations per rule and exits 0: ${r.all}`);
  const j = JSON.parse(qc(root, ["--all", "--json"]).out);
  check(j.violations.length === 2 && j.violations[0].file && j.violations[0].line && j.violations[0].rule && j.violations[0].kind === "params", `--json carries file/line/rule: ${JSON.stringify(j)}`);
}

// ---------------------------------------------------------------- thresholds reach real Biome; tests are exempt from length only
{
  const long = `export function long() {\n${Array.from({ length: 8 }, (_, i) => `  const v${i} = ${i};`).join("\n")}\n  return v0;\n}\n`;
  const root = repo({ "README.md": "x\n" }, { thresholds: { maxFunctionLines: 4, maxCognitiveComplexity: 2 } });
  write(root, "src/long.ts", long);
  write(root, "src/__tests__/long.test.ts", long);
  write(root, "tests/long.ts", long);
  let r = staged(root);
  check(r.code === 1 && /src\/long\.ts:1/.test(r.err) && !/long\.test\.ts/.test(r.err) && !/tests\/long\.ts/.test(r.err), `maxFunctionLines reaches Biome; test files are exempt from the length rule: ${r.all}`);
  git(root, "reset", "-q", "--hard");
  rmSync(join(root, "src"), { recursive: true, force: true });
  rmSync(join(root, "tests"), { recursive: true, force: true });
  write(root, "src/nested.ts", "export function n(a) {\n  if (a) {\n    for (const x of a) {\n      if (x) {\n        return x;\n      }\n    }\n  }\n  return 0;\n}\n");
  r = staged(root);
  check(r.code === 1 && /noExcessiveCognitiveComplexity/.test(r.err), `maxCognitiveComplexity reaches Biome: ${r.all}`);
  write(root, "scripts/sprint/quality.json", JSON.stringify({ adapters: { biome: { enabled: true, command: BIOME } }, thresholds: { maxCognitiveComplexity: 40 } }));
  r = qc(root, ["--staged"]);
  check(r.code === 0, `a looser threshold in quality.json is honoured: ${r.all}`);
  write(root, "scripts/sprint/quality.json", JSON.stringify({ adapters: { biome: { enabled: true, command: BIOME } }, thresholds: { maxCognitiveComplexity: 2 }, code: { exclude: ["src/nested.ts"] } }));
  r = qc(root, ["--staged"]);
  check(r.code === 0, `code.exclude removes a file from every check: ${r.all}`);
}

// ---------------------------------------------------------------- a missing tool is said, not silent
{
  const missing = { biome: { enabled: true, command: "/nonexistent/bin/biome" } };
  const root = repo({ "src/a.ts": "export const a = 1;\n" }, {}, { adapters: missing });
  write(root, "src/b.ts", fn("b", 9));
  let r = staged(root);
  check(r.code === 0 && /biome unavailable/.test(r.err) && /did NOT run/.test(r.err) && /NOT checked: biome/.test(r.out), `warn: one clear line says which tool and which checks did not run, exit 0: ${r.all}`);
  write(root, "src/c.ts", "export class C extends Base {}\n");
  r = staged(root);
  check(r.code === 1 && /inherits from Base/.test(r.err) && /biome unavailable/.test(r.err), `the built-in checks still run when a tool is missing: ${r.all}`);
  git(root, "reset", "-q", "--hard");
  rmSync(join(root, "src/c.ts"), { force: true });
  write(root, "scripts/sprint/quality.json", JSON.stringify({ onMissingTool: "fail", adapters: missing }));
  write(root, "src/b.ts", fn("b", 9));
  r = staged(root);
  check(r.code === 1 && /onMissingTool/.test(r.err), `onMissingTool "fail" fails the run: ${r.all}`);
}

// ---------------------------------------------------------------- fake ruff: the real JSON shape, thresholds on the command line
const FAKE_RUFF = `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path");
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ tool: "ruff", argv, cwd: process.cwd() }) + "\\n");
const tree = argv[argv.length - 1];
const MSG = { C901: (s, v, l) => "\`" + s + "\` is too complex (" + v + " > " + l + ")", PLR0913: (s, v, l) => "Too many arguments in function definition (" + v + " > " + l + ")", PLR0915: (s, v, l) => "Too many statements (" + v + " > " + l + ")", PLR1702: (s, v, l) => "Too many nested blocks (" + v + " > " + l + ")", PLR0912: (s, v, l) => "Too many branches (" + v + " > " + l + ")" };
const out = [];
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
for (const f of walk(tree).filter((p) => p.endsWith(".py"))) {
  fs.readFileSync(f, "utf8").split("\\n").forEach((line, i) => {
    const m = /# FAKE (\\w+) (\\d+) (\\d+) (\\w+)/.exec(line);
    if (m) out.push({ cell: null, code: m[1], end_location: { column: 10, row: i + 1 }, filename: f, fix: null, location: { column: 5, row: i + 1 }, message: MSG[m[1]](m[4], m[2], m[3]), name: "fake", noqa_row: i + 1, severity: "error", url: "https://docs.astral.sh/ruff/rules/fake" });
  });
  out.push({ cell: null, code: null, end_location: { column: 2, row: 1 }, filename: f, fix: null, location: { column: 1, row: 1 }, message: "SyntaxError: ignore me", name: "syntax-error", noqa_row: null, severity: "error", url: null });
}
process.stdout.write(JSON.stringify(out));
process.exit(out.length ? 1 : 0);
`;
const FAKE_ESLINT = `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path");
const argv = process.argv.slice(2);
const cfg = argv[argv.indexOf("-c") + 1];
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ tool: "eslint", argv, cwd: process.cwd(), thresholds: JSON.parse(fs.readFileSync(path.join(path.dirname(cfg), "thresholds.json"), "utf8")), configExists: fs.existsSync(cfg), repoRoot: process.env.QUALITY_REPO_ROOT }) + "\\n");
const MSG = { complexity: (s, v, l) => "Function '" + s + "' has a complexity of " + v + ". Maximum allowed is " + l + ".", "max-params": (s, v, l) => "Function '" + s + "' has too many parameters (" + v + "). Maximum allowed is " + l + ".", "max-depth": (s, v, l) => "Blocks are nested too deeply (" + v + "). Maximum allowed is " + l + ".", "max-lines-per-function": (s, v, l) => "Function '" + s + "' has too many lines (" + v + "). Maximum allowed is " + l + "." };
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const results = [];
for (const f of walk(process.cwd()).filter((p) => /\\.(ts|js)$/.test(p))) {
  const messages = [];
  fs.readFileSync(f, "utf8").split("\\n").forEach((line, i) => {
    const m = /\\/\\/ FAKE ([\\w-]+) (\\d+) (\\d+) (\\w+)/.exec(line);
    if (m) messages.push({ ruleId: m[1], severity: 2, message: MSG[m[1]](m[4], m[2], m[3]), line: i + 1, column: 8, nodeType: "FunctionDeclaration", messageId: "x", endLine: i + 1, endColumn: 12 });
    if (/FAKE-PARSE-ERROR/.test(line)) messages.push({ ruleId: null, fatal: true, severity: 2, message: "Parsing error: Unexpected token", line: i + 1, column: 1 });
  });
  results.push({ filePath: f, messages, suppressedMessages: [], errorCount: messages.length, fatalErrorCount: 0, warningCount: 0, fixableErrorCount: 0, fixableWarningCount: 0, usedDeprecatedRules: [] });
}
process.stdout.write(JSON.stringify(results));
process.exit(results.some((r) => r.messages.length) ? 1 : 0);
`;
const FAKE_UV = `#!/usr/bin/env node
const fs = require("node:fs"), cp = require("node:child_process");
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ tool: "uv", argv }) + "\\n");
const r = cp.spawnSync(process.env.FAKE_RUFF, argv.slice(argv.indexOf("ruff") + 1), { stdio: "inherit" });
process.exit(r.status);
`;
const fakeBin = (name, body) => {
  const dir = join(tmp, "bin");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, body);
  chmodSync(path, 0o755);
  return path;
};
const FAKE_LOG = join(tmp, "calls.log");
const calls = () => (existsSync(FAKE_LOG) ? readFileSync(FAKE_LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const resetCalls = () => rmSync(FAKE_LOG, { force: true });
const ENV = { FAKE_LOG };
const py = (sym, code, value, limit) => `def ${sym}(a):  # FAKE ${code} ${value} ${limit} ${sym}\n    return a\n`;
{
  const ruff = fakeBin("fake-ruff", FAKE_RUFF);
  const uv = fakeBin("fake-uv", FAKE_UV);
  const adapters = { ruff: { enabled: true, command: ruff } };
  const thresholds = { maxFunctionLines: 40, maxBranches: 7, maxNesting: 3, maxParams: 3, maxComplexity: 9 };
  const root = repo({ "src/m.py": py("legacy", "C901", 12, 9), "README.md": "x\n" }, { thresholds }, { adapters });
  const run = (args = ["--staged"]) => {
    resetCalls();
    return qc(root, args, ENV);
  };

  // docs-only commit: no adapter is spawned at all
  write(root, "README.md", "changed\n");
  git(root, "add", "-A");
  let r = run();
  check(r.code === 0 && calls().length === 0, `a docs-only commit spawns no adapter: ${r.all} ${JSON.stringify(calls())}`);
  commit(root, "docs");

  // unchanged violation in a touched file passes; thresholds are on the command line
  write(root, "src/m.py", py("legacy", "C901", 12, 9) + "x = 1\n");
  git(root, "add", "-A");
  r = run();
  const ruffCall = calls().find((c) => c.tool === "ruff");
  check(r.code === 0, `ruff: an untouched existing violation passes: ${r.all}`);
  check(ruffCall && ["lint.mccabe.max-complexity=9", "lint.pylint.max-branches=7", "lint.pylint.max-args=3", "lint.pylint.max-statements=40", "lint.pylint.max-nested-blocks=3"].every((o) => ruffCall.argv.includes(o)), `ruff: every threshold from quality.json reaches the tool: ${JSON.stringify(ruffCall?.argv)}`);
  check(ruffCall && ruffCall.argv.includes("--config") && ruffCall.argv.some((a) => a.endsWith("quality/ruff.toml")) && ruffCall.argv.includes("json"), `ruff: shipped config passed explicitly, JSON output asked for: ${JSON.stringify(ruffCall?.argv)}`);
  commit(root, "touch");

  write(root, "src/m.py", py("legacy", "C901", 15, 9));
  git(root, "add", "-A");
  r = run();
  check(r.code === 1 && /was 12/.test(r.err) && /C901/.test(r.err) && /`legacy` is too complex/.test(r.err), `ruff: the same function made worse fails and names the symbol: ${r.all}`);
  git(root, "reset", "-q", "--hard");

  write(root, "src/m.py", py("legacy", "C901", 12, 9) + py("fresh", "PLR0913", 6, 3));
  git(root, "add", "-A");
  r = run();
  check(r.code === 1 && /PLR0913/.test(r.err) && /src\/m\.py:3/.test(r.err) && !/PLR0913.*C901/.test(r.err), `ruff: a new violation fails: ${r.all}`);
  check(/docs\/principles\/model-the-domain\.md/.test(r.err) && /docs\/principles\/minimize-reader-load\.md/.test(r.err), `the output names the principle docs: ${r.err}`);
  git(root, "reset", "-q", "--hard");

  // length is exempt in tests, nothing else is
  write(root, "tests/test_m.py", py("long_test", "PLR0915", 80, 40) + py("many_args", "PLR0913", 6, 3));
  git(root, "add", "-A");
  r = run();
  check(r.code === 1 && /PLR0913/.test(r.err) && !/PLR0915/.test(r.err), `test files are exempt from function length only: ${r.all}`);
  git(root, "reset", "-q", "--hard");
  rmSync(join(root, "tests"), { recursive: true, force: true });

  // a command prefix (uv run --no-sync ruff) is split: prefix first, then the tool's own args
  write(root, "scripts/sprint/quality.json", JSON.stringify({ thresholds, adapters: { ruff: { enabled: true, command: `${uv} run --no-sync ruff` } } }));
  write(root, "src/n.py", py("new_fn", "PLR1702", 5, 3));
  git(root, "add", "-A");
  resetCalls();
  r = qc(root, ["--staged"], { ...ENV, FAKE_RUFF: ruff });
  const uvCall = calls().find((c) => c.tool === "uv");
  check(r.code === 1 && uvCall && uvCall.argv.slice(0, 3).join(" ") === "run --no-sync ruff" && uvCall.argv[3] === "check", `a command prefix is honoured (uv run --no-sync ruff check …), and no package manager is ever invoked by the runner itself: ${JSON.stringify(uvCall)} ${r.all}`);
  git(root, "reset", "-q", "--hard");
}

// ---------------------------------------------------------------- fake eslint: real JSON shape, thresholds via a temp config
{
  const eslint = fakeBin("fake-eslint", FAKE_ESLINT);
  const adapters = { eslint: { enabled: true, command: eslint } };
  const thresholds = { maxFunctionLines: 33, maxNesting: 2, maxParams: 4, maxComplexity: 8 };
  const root = repo({ "src/a.ts": "export function old(a) { // FAKE complexity 11 8 old\n  return a;\n}\n" }, { thresholds }, { adapters });
  resetCalls();
  write(root, "src/a.ts", "export function old(a) { // FAKE complexity 11 8 old\n  return a;\n}\nexport const n = 1;\n");
  let r = staged(root);
  check(r.code === 0, `eslint: an existing violation left alone passes: ${r.all}`);
  resetCalls();
  write(root, "src/b.ts", "export function b(a) { // FAKE max-depth 5 2 b\n  return a;\n}\nexport function c(a) { // FAKE max-lines-per-function 60 33 c\n  return a;\n}\n");
  r = qc(root, ["--staged"].concat([]), ENV);
  git(root, "add", "-A");
  resetCalls();
  r = qc(root, ["--staged"], ENV);
  const call = calls().find((c) => c.tool === "eslint");
  check(r.code === 1 && /max-depth/.test(r.err) && /max-lines-per-function/.test(r.err) && /src\/b\.ts:1/.test(r.err), `eslint: new violations fail with file:line: ${r.all}`);
  check(call && Object.entries(thresholds).every(([k, v]) => call.thresholds[k] === v) && call.configExists, `eslint: thresholds reach the config the tool runs: ${JSON.stringify(call)}`);
  check(call && call.argv.includes("--no-config-lookup") && call.argv.includes("json") && call.repoRoot === root, `eslint: project config ignored, JSON asked for, repo root passed to the config: ${JSON.stringify(call)}`);
  git(root, "reset", "-q", "--hard");
  write(root, "src/p.ts", "const x = ;// FAKE-PARSE-ERROR\n");
  r = staged(root);
  check(r.code === 0 && /could not parse 1 file/.test(r.err) && /typescript-eslint/.test(r.err), `eslint: files it cannot parse are reported, not silently passed: ${r.all}`);
}

// ---------------------------------------------------------------- real ruff smoke test
{
  const probe = spawnSync("ruff", ["--version"], { encoding: "utf8" });
  if (probe.status === 0) {
    const root = repo({ "src/m.py": "def old(a, b, c, d):\n    return a\n" }, { thresholds: { maxParams: 3 } }, { adapters: { ruff: { enabled: true, command: "ruff" } } });
    write(root, "src/m.py", "def old(a, b, c, d):\n    return a\n\n\nx = 1\n");
    let r = staged(root);
    check(r.code === 0, `real ruff: an existing violation untouched passes: ${r.all}`);
    commit(root);
    write(root, "src/n.py", "def fresh(a, b, c, d, e):\n    return a\n");
    r = staged(root);
    check(r.code === 1 && /PLR0913/.test(r.err) && /src\/n\.py:1/.test(r.err) && /5 > 3/.test(r.err), `real ruff: a new over-long parameter list fails with its numbers (${probe.stdout.trim()}): ${r.all}`);
    git(root, "reset", "-q", "--hard");
    write(root, "src/deep.py", "def deep(a):\n    if a:\n        for x in a:\n            if x:\n                while x:\n                    if x:\n                        return x\n    return 0\n");
    r = staged(root);
    check(r.code === 1 && /PLR1702/.test(r.err), `real ruff: the preview nesting rule PLR1702 runs from the shipped config: ${r.all}`);
  } else {
    console.log("NOTE: real ruff not available — adapter tested against fixture output only");
  }
}

// ---------------------------------------------------------------- built-in checks (no adapters)
const builtin = (files, cfg = {}) => {
  const root = repo({ "README.md": "x\n" }, cfg, { adapters: {} });
  for (const [rel, body] of Object.entries(files)) write(root, rel, body);
  return staged(root);
};
const flagged = (r, kind) => r.code === 1 && new RegExp(`builtin/${kind}`).test(r.err);
{
  // inheritance — Python
  check(flagged(builtin({ "a.py": "class A(Base):\n    pass\n" }), "inheritance"), "inheritance: class A(Base) is flagged");
  check(flagged(builtin({ "a.py": "class A(\n    Mixin,\n    Base,\n):\n    pass\n" }), "inheritance"), "inheritance: a multi-line base list is read");
  const allowedPy = ["Exception", "ValueError", "MyError", "TimeoutError", "Enum", "IntEnum", "Protocol", "ABC", "NamedTuple", "TypedDict", "Generic[T]", "Protocol[T]", "enum.Enum", "typing.NamedTuple", "unittest.TestCase", "object", "ABC, Generic[T]", "metaclass=ABCMeta", "Exception, metaclass=Meta"];
  for (const bases of allowedPy) {
    const r = builtin({ "a.py": `class A(${bases}):\n    pass\n` });
    check(r.code === 0, `inheritance: class A(${bases}) is allowed: ${r.all}`);
  }
  check(flagged(builtin({ "a.py": "class A(BaseModel):\n    pass\n" }), "inheritance"), "inheritance: BaseModel is flagged until configured");
  check(builtin({ "a.py": "class A(BaseModel):\n    pass\n" }, { builtin: { inheritance: { frameworkBases: ["BaseModel"] } } }).code === 0, "inheritance: a configured framework base is allowed");
  check(builtin({ "a.py": "class A:\n    pass\n\nclass B(A):\n    pass\n", "b.py": "x = 'class C(Base):'\n# class D(Base):\n" }).code === 1, "inheritance: a project base is flagged");
  check(builtin({ "b.py": "x = 'class C(Base):'\ns = \"\"\"\nclass E(Base):\n\"\"\"\n" }).code === 0, "inheritance: a class header inside a string or comment is not a class");
  // inheritance — TypeScript
  check(flagged(builtin({ "a.ts": "export class A extends Base {}\n" }), "inheritance"), "inheritance: class A extends Base is flagged");
  check(flagged(builtin({ "a.ts": "export class A<T> extends Base<T> implements I {}\n" }), "inheritance"), "inheritance: generics and implements do not hide the base");
  check(flagged(builtin({ "a.tsx": "export class V extends React.Component<P> {}\n" }), "inheritance"), "inheritance: React.Component is flagged until configured");
  check(builtin({ "a.tsx": "export class V extends React.Component<P> {}\n" }, { builtin: { inheritance: { frameworkBases: ["Component"] } } }).code === 0, "inheritance: React.Component is allowed once 'Component' is configured (matches the last segment)");
  check(builtin({ "a.ts": "export class E extends Error {}\nexport class F extends TypeError {}\nexport class G implements I {}\ninterface J extends K {}\n" }).code === 0, "inheritance: Error family, implements and interface extends are fine");
  // only ADDED classes are judged
  {
    const root = repo({ "a.py": "class Old(Base):\n    pass\n" }, {}, { adapters: {} });
    write(root, "a.py", "class Old(Base):\n    pass\n\n\nx = 1\n");
    check(staged(root).code === 0, "inheritance: a pre-existing subclass in a touched file is not flagged");
    write(root, "a.py", "class Old(Base):\n    pass\n\n\nclass New(Base):\n    pass\n");
    check(staged(root).code === 1, "inheritance: a newly added subclass is flagged");
  }

  // comments
  const code = (n) => Array.from({ length: n }, (_, i) => `v${i} = ${i}\n`).join("");
  const talk = (n) => Array.from({ length: n }, (_, i) => `# step number ${i} computes the next value\n`).join("");
  check(flagged(builtin({ "a.py": talk(6) + code(10) }), "comments"), "comments: 6 comment lines to 10 code lines (60%) is flagged");
  check(builtin({ "a.py": talk(1) + code(3) }).code === 0, "comments: one explanatory comment never trips it (below the minimum count)");
  check(builtin({ "a.py": talk(5) + code(40) }).code === 0, "comments: 5 comments in 40 code lines (12%) is under the share");
  check(builtin({ "a.py": talk(5) + code(10) }, { builtin: { comments: { maxShare: 0.6 } } }).code === 0, "comments: the share is configurable");
  check(flagged(builtin({ "a.ts": Array.from({ length: 6 }, (_, i) => `// explains step ${i} for the reader\n`).join("") + "export const a = 1;\nexport const b = 2;\n" }), "comments"), "comments: // comments in TypeScript count too");
  const exempt = `#!/usr/bin/env python3\n# Copyright 2026 Someone\n# Licensed under MIT\n# all rights reserved\n\n# fmt: off\n# mypy: strict\n# pragma: no cover\n# coding: utf-8\n${code(8)}`;
  check(builtin({ "a.py": exempt }).code === 0, "comments: shebang, licence header and directives are not counted as comments");
  const docs = `"""Module docstring.\n\nWith several lines\nof explanation\nfor the reader\nand more.\n"""\n\n\ndef f(a):\n    """Doc.\n\n    More doc\n    and more\n    and more.\n    """\n    return a\n\n\n${code(6)}`;
  check(builtin({ "a.py": docs }).code === 0, "comments: docstrings are not counted by default");
  check(flagged(builtin({ "a.py": docs }, { builtin: { comments: { countDocstrings: true } } }), "comments"), "comments: docstrings count when countDocstrings is on");
  check(builtin({ "a.ts": `/**\n * Explains f.\n * More.\n * More.\n * More.\n * More.\n */\nexport function f(a) {\n  return a;\n}\n` }).code === 0, "comments: JSDoc on a declaration is not counted");
  check(flagged(builtin({ "a.py": "# total = compute(items)\nx = 1\n" }), "commented-out-code"), "commented-out code: a single line is always a violation");
  check(flagged(builtin({ "a.ts": "// const total = compute(items);\nexport const x = 1;\n" }), "commented-out-code"), "commented-out code: TypeScript too");
  check(flagged(builtin({ "a.py": "# import os\nx = 1\n" }), "commented-out-code") && flagged(builtin({ "a.py": "# if x > 3:\n#     return y\nx = 1\n" }), "commented-out-code"), "commented-out code: imports and statements");
  check(builtin({ "a.py": "# retry because the upstream API rate-limits at 10/s\nx = 1\n# see RFC 7231: section 6\n" }).code === 0, "commented-out code: a prose comment is not mistaken for code");
  check(builtin({ "a.py": Array.from({ length: 6 }, (_, i) => `x${i} = 'a # not a comment'\n`).join("") }).code === 0, "scanner: a # inside a Python string is not a comment");
  check(builtin({ "a.ts": Array.from({ length: 6 }, (_, i) => `export const t${i} = \`// no ${i} \${1 + 1} // no\`;\nexport const r${i} = /\\/\\//;\nexport const u${i} = 'http://x';\n`).join("") }).code === 0, "scanner: // inside template literals, regex literals and strings is not a comment");

  // suppressions
  check(flagged(builtin({ "a.py": "import os  # noqa\n" }), "suppression"), "suppression: a bare # noqa is flagged");
  check(flagged(builtin({ "a.py": "import os  # noqa: F401\n" }), "suppression"), "suppression: # noqa: F401 without a reason is flagged");
  check(builtin({ "a.py": "import os  # noqa: F401 -- re-exported for plugins\n" }).code === 0, "suppression: a reason on the same line is accepted");
  check(flagged(builtin({ "a.py": "x: int = foo()  # type: ignore\n" }), "suppression"), "suppression: bare # type: ignore is flagged");
  check(flagged(builtin({ "a.ts": "// @ts-expect-error\nfoo();\n" }), "suppression"), "suppression: bare @ts-expect-error is flagged");
  check(builtin({ "a.ts": "// @ts-expect-error the vendor typings omit this overload\nfoo();\n" }).code === 0, "suppression: @ts-expect-error with a reason is accepted");
  check(flagged(builtin({ "a.ts": "// eslint-disable-next-line no-console\nconsole.log(1);\n" }), "suppression"), "suppression: eslint-disable without a reason is flagged");
  check(builtin({ "a.ts": "// biome-ignore lint/suspicious/noExplicitAny: the SDK returns untyped payloads\nexport const x: any = 1;\n" }).code === 0, "suppression: biome-ignore with its reason is accepted");
  check(flagged(builtin({ "a.ts": "// biome-ignore lint/suspicious/noExplicitAny\nexport const x: any = 1;\n" }), "suppression"), "suppression: biome-ignore with no reason is flagged");
  {
    const root = repo({ "a.py": "import os  # noqa\n" }, {}, { adapters: {} });
    write(root, "a.py", "import os  # noqa\nimport sys\n");
    check(staged(root).code === 0, "suppression: one that was already there is not flagged");
  }
  check(builtin({ "a.py": "x = 1\n", "b.py": "y = 2\n" }, { builtin: { inheritance: { enabled: false }, comments: { enabled: false }, suppressions: { enabled: false } } }).code === 0, "built-in checks can each be switched off");
}

// ---------------------------------------------------------------- config, usage, --init
{
  const root = repo({ "a.py": "x = 1\n" }, {}, { adapters: {} });
  check(qc(root, []).code === 2 && /usage/.test(qc(root, []).err), "no mode → usage error, exit 2");
  check(qc(root, ["--bogus"]).code === 2, "an unknown flag → exit 2");
  write(root, "scripts/sprint/quality.json", "{ not json");
  check(qc(root, ["--all"]).code === 2, "an unreadable quality.json → exit 2");
  write(root, "scripts/sprint/quality.json", JSON.stringify({ thresholds: { maxParams: 0 } }));
  check(qc(root, ["--all"]).code === 2, "an invalid threshold → exit 2");
  write(root, "scripts/sprint/quality.json", JSON.stringify({ onMissingTool: "explode" }));
  check(qc(root, ["--all"]).code === 2, "an invalid onMissingTool → exit 2");
  rmSync(join(root, "scripts/sprint/quality.json"));
  const r = qc(root, ["--staged"]);
  check(r.code === 0 && /not configured/.test(r.err), `no quality.json → not configured, exit 0: ${r.all}`);
  write(root, "pyproject.toml", "[project]\nname='x'\ndependencies=['pydantic']\n[tool.uv]\n");
  const init = qc(root, ["--init"]);
  const seeded = JSON.parse(readFileSync(join(root, "scripts/sprint/quality.json"), "utf8"));
  check(init.code === 0 && seeded.adapters.ruff.command === "uv run --no-sync ruff" && seeded.adapters.ruff.enabled === true && seeded.builtin.inheritance.frameworkBases.includes("BaseModel"), `--init detects uv + pydantic: ${init.all}`);
  write(root, "scripts/sprint/quality.json", "{\"thresholds\":{\"maxParams\":3}}");
  check(qc(root, ["--init"]).code === 0 && readFileSync(join(root, "scripts/sprint/quality.json"), "utf8") === "{\"thresholds\":{\"maxParams\":3}}", "--init never overwrites a tuned quality.json");
  const other = qc(root, ["--all", "--root", root, "--config", join(root, "scripts/sprint/quality.json")]);
  check(other.code === 0, `--root and --config are accepted: ${other.all}`);
}

// ---------------------------------------------------------------- the shipped hook, end to end
{
  const root = repo({ "src/a.ts": fn("ok", 1) }, PARAMS2);
  for (const rel of ["scripts/sprint/quality-check.mjs", "scripts/sprint/install-git-hooks.sh", "scripts/hooks/git-pre-commit.sh"]) write(root, rel, readFileSync(join(REPO, "lite", rel), "utf8"));
  execFileSync("cp", ["-R", join(REPO, "lite/scripts/sprint/quality"), join(root, "scripts/sprint/quality")]);
  execFileSync("bash", [join(root, "scripts/sprint/install-git-hooks.sh")], { cwd: root, env: GIT_ENV, stdio: "pipe" });
  write(root, "src/bad.ts", fn("bad", 3));
  git(root, "add", "-A");
  const refused = spawnSync("git", ["-C", root, "commit", "-qm", "bad"], { encoding: "utf8", env: GIT_ENV });
  check(refused.status !== 0 && /src\/bad\.ts:1/.test(refused.stderr), `git commit is refused by the hook, with the file and line: ${refused.stderr}`);
  git(root, "reset", "-q", "--hard");
  write(root, "src/good.ts", fn("good", 2));
  git(root, "add", "-A");
  const ok = spawnSync("git", ["-C", root, "commit", "-qm", "good"], { encoding: "utf8", env: GIT_ENV });
  check(ok.status === 0, `a clean commit goes through the hook: ${ok.stderr}`);
  write(root, "docs/x.md", "docs\n");
  git(root, "add", "-A");
  check(spawnSync("git", ["-C", root, "commit", "-qm", "docs"], { encoding: "utf8", env: GIT_ENV }).status === 0, "a docs-only commit goes straight through the hook");
}

if (failed) {
  console.error(`test-quality-check: ${failed} check(s) failed`);
  process.exit(1);
}
console.log("test-quality-check: all checks passed");
