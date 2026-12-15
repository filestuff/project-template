#!/usr/bin/env node
// Shape limits, enforced at commit: functions that do too much, inheritance used for reuse,
// comments that narrate code. A stack-neutral runner with per-stack adapters (ruff, Biome,
// ESLint) and three built-in checks, held to a base-relative RATCHET and no committed baseline
// file: a file may keep the violations it already has and may not gain any, so existing code
// never blocks a commit and parallel sprint branches never conflict over a baseline.
//
//   quality-check.mjs --staged            pre-commit: HEAD vs the index        (the git hook)
//   quality-check.mjs --base <ref|auto>   the branch vs merge-base(ref), working tree as NEW
//                                         (gate.sh; `auto` = the main branch, or HEAD on it)
//   quality-check.mjs --all               every violation in every tracked code file, no
//                                         ratchet, always exit 0 — diagnostics, never a gate
//   quality-check.mjs --init [--force]    write scripts/sprint/quality.json for the detected
//                                         stack (without --force, never overwrites)
//   options: --json  --quiet  --root <dir>  --config <quality.json>
//
// Exit 0 pass · 1 new violations · 2 usage or config error. A bug in this checker itself fails
// OPEN (a loud INTERNAL ERROR line, exit 0), like guard.mjs: it must never be why work stops.
// A configured tool that is missing
// or cannot run is reported on one line; `onMissingTool` ("warn" default | "fail") decides
// whether that fails the run — a repo without the linter installed is not bricked, but is told.
//
// Settings: scripts/sprint/quality.json (seeded; omitted keys use the defaults in
// quality/config.mjs). The thresholds there reach every tool, so there is ONE place to tune.
// Loosening one is the user's decision (docs/DECISION_POLICY.md). Details and limits of the
// built-in checks: quality/builtin.mjs. Link mode: tool binaries are called directly as
// configured and no package manager is ever invoked here.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ADAPTERS, runAdapter } from "./quality/adapters.mjs";
import { runBuiltins } from "./quality/builtin.mjs";
import { addedLines, collectChanges, GitError, readBase, readNew, repoRoot, resolveBaseRef, writeTree } from "./quality/changes.mjs";
import { ConfigError, initConfig, loadConfig } from "./quality/config.mjs";
import { compileGlobs } from "./quality/glob.mjs";
import { ratchet } from "./quality/ratchet.mjs";
import { formatFailure } from "./quality/report.mjs";

const USAGE = "usage: quality-check.mjs (--staged | --base <ref|auto> | --all | --init [--force]) [--json] [--quiet] [--root <dir>] [--config <file>]";

class UsageError extends Error {}

const BOOLEAN_FLAGS = new Set(["--json", "--quiet", "--force", "--init"]);
const MODE_FLAGS = new Set(["--staged", "--all"]);
const VALUE_FLAGS = new Set(["--root", "--config"]);

function applyFlag(flags, arg, rest) {
  if (BOOLEAN_FLAGS.has(arg)) flags[arg.slice(2)] = true;
  else if (MODE_FLAGS.has(arg)) flags.mode = arg.slice(2);
  else if (VALUE_FLAGS.has(arg)) flags[arg.slice(2)] = rest.shift();
  else if (arg === "--base") {
    flags.mode = "base";
    flags.base = rest.shift();
  } else throw new UsageError(`unknown argument ${arg}`);
}

function parseArgs(argv) {
  const flags = { json: false, quiet: false, mode: null, base: null, root: null, config: null, init: false, force: false };
  const rest = [...argv];
  while (rest.length > 0) applyFlag(flags, rest.shift(), rest);
  if (!flags.init && !flags.mode) throw new UsageError("choose one of --staged, --base <ref>, --all, --init");
  if (flags.mode === "base" && !flags.base) throw new UsageError("--base needs a ref");
  return flags;
}

// ---------------------------------------------------------------- which files, which exemptions
function selectCodeChanges(changes, config) {
  const included = compileGlobs(config.code.include);
  const excluded = compileGlobs(config.code.exclude);
  return changes.filter((c) => included(c.path) && !excluded(c.path));
}

function exemptionsFor(config) {
  const rules = config.overrides.map((o) => ({ matches: compileGlobs(o.globs), exempt: new Set(o.exempt ?? []) }));
  return (diagnostic) => rules.some((r) => r.exempt.has(diagnostic.kind) && r.matches(diagnostic.file));
}

function loadSides(root, mode, baseCommit, changes) {
  const base = new Map();
  const current = new Map();
  const renamed = new Map();
  for (const change of changes) {
    const after = readNew(root, change, mode);
    if (after !== null) current.set(change.path, after);
    const before = readBase(root, change, baseCommit);
    if (before !== null) base.set(change.oldPath ?? change.path, before);
    if (change.oldPath) renamed.set(change.oldPath, change.path);
  }
  return { base, current, renamed };
}

// ---------------------------------------------------------------- adapters
async function runAdapters(ctx, sides) {
  const diagnostics = { base: [], current: [] };
  const skipped = [];
  const notes = [];
  const tasks = Object.entries(ADAPTERS)
    .filter(([name]) => ctx.config.adapters[name]?.enabled)
    .map(([name, adapter]) => adapterTask(name, adapter, sides, ctx));
  for (const result of await Promise.all(tasks)) {
    diagnostics.base.push(...result.base);
    diagnostics.current.push(...result.current);
    skipped.push(...result.skipped);
    notes.push(...result.notes);
  }
  return { diagnostics, skipped, notes };
}

async function adapterTask(name, adapter, sides, { config, root, workDir }) {
  const empty = { base: [], current: [], skipped: [], notes: [] };
  const wanted = (files) => [...files.keys()].some((f) => adapter.extensions.test(f));
  if (!wanted(sides.current)) return empty;
  const common = { settings: config.adapters[name], thresholds: config.thresholds, root };
  const run = (side, files) => {
    const tree = join(workDir, side, name);
    const cfgDir = join(workDir, "cfg", `${side}-${name}`);
    mkdirSync(cfgDir, { recursive: true });
    writeTree(tree, files);
    return runAdapter(adapter, { ...common, tree, cfgDir });
  };
  const [current, base] = await Promise.all([run("new", sides.current), wanted(sides.base) ? run("base", sides.base) : { diagnostics: [], notes: [] }]);
  const failed = current.unavailable ?? base.unavailable;
  if (failed) return { ...empty, skipped: [{ tool: name, reason: failed, checks: adapter.checks }] };
  const remap = (d) => ({ ...d, file: sides.renamed.get(d.file) ?? d.file });
  return { base: base.diagnostics.map(remap), current: current.diagnostics, skipped: [], notes: current.notes };
}

// ---------------------------------------------------------------- built-ins
function runBuiltinChecks(config, sides, added) {
  const out = [];
  for (const [file, content] of sides.current) out.push(...runBuiltins({ file, content, added: added.has(file) ? added.get(file) : new Set(), settings: config.builtin }));
  return out.map((v) => ({ ...v, status: "new" }));
}

// ---------------------------------------------------------------- reporting
function countBy(items, key) {
  const counts = {};
  for (const item of items) counts[item[key]] = (counts[item[key]] ?? 0) + 1;
  return counts;
}

function printSkipped(skipped, notes) {
  for (const s of skipped) process.stderr.write(`quality-check: ${s.tool} unavailable (${s.reason}) — the ${s.tool} checks for ${s.checks} did NOT run. Install it, or set adapters.${s.tool}.enabled to false in scripts/sprint/quality.json.\n`);
  for (const n of notes) process.stderr.write(`quality-check: ${n}\n`);
}

const notRun = (skipped) => (skipped.length ? ` — NOT checked: ${skipped.map((s) => s.tool).join(", ")}` : "");

function emit(flags, result, label) {
  const { violations, skipped, notes, fileCount, mode } = result;
  if (flags.json) {
    process.stdout.write(`${JSON.stringify({ ok: violations.length === 0, mode, base: label, files: fileCount, violations, skipped, notes })}\n`);
    return;
  }
  printSkipped(skipped, notes);
  if (mode === "all") {
    const perRule = Object.entries(countBy(violations, "rule")).sort((a, b) => b[1] - a[1]);
    process.stdout.write(`quality-check --all: ${violations.length} violation(s) in ${fileCount} code file(s) (information only)\n${perRule.map(([r, n]) => `  ${String(n).padStart(5)}  ${r}`).join("\n")}\n`);
  } else if (violations.length > 0) process.stderr.write(`${formatFailure(violations, label)}\n`);
  else if (!flags.quiet) process.stdout.write(`quality-check: ok — ${fileCount} code file(s), no new shape violations ${label}${notRun(skipped)}\n`);
}

// ---------------------------------------------------------------- main
async function check(flags, root, config) {
  const baseRef = flags.mode === "base" ? resolveBaseRef(root, flags.base) : null;
  const { baseCommit, changes: all } = collectChanges(root, flags.mode, baseRef);
  const changes = selectCodeChanges(all, config);
  const label = flags.mode === "staged" ? "(staged vs HEAD)" : flags.mode === "all" ? "(whole repo)" : `(vs ${baseRef})`;
  if (changes.length === 0) return { empty: true, label };
  const sides = loadSides(root, flags.mode, baseCommit, changes);
  const added = addedLines(root, flags.mode, baseCommit, changes);
  // realpath: macOS tmp is a symlink, and tools report canonical paths
  const workDir = realpathSync(mkdtempSync(join(tmpdir(), "quality-check-")));
  try {
    const { diagnostics, skipped, notes } = await runAdapters({ config, root, workDir }, sides);
    const exempt = exemptionsFor(config);
    const kept = (list) => list.filter((d) => !exempt(d));
    const found = flags.mode === "all" ? kept(diagnostics.current).map((d) => ({ ...d, status: "new" })) : ratchet(kept(diagnostics.base), kept(diagnostics.current));
    const violations = [...found, ...runBuiltinChecks(config, sides, added)];
    return { mode: flags.mode, violations, skipped, notes, fileCount: changes.length, label };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function exitCodeFor(result, config, mode) {
  if (mode === "all") return 0;
  if (result.violations.length > 0) return 1;
  if (result.skipped.length > 0 && config.onMissingTool === "fail") {
    process.stderr.write("quality-check: failing because onMissingTool is \"fail\" and a configured tool did not run.\n");
    return 1;
  }
  return 0;
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  const root = flags.root ?? repoRoot(process.cwd());
  const configPath = flags.config ?? join(root, "scripts/sprint/quality.json");
  if (flags.init) {
    const detected = initConfig(root, configPath, { force: flags.force });
    process.stdout.write(detected ? `quality-check: wrote ${configPath}\n${detected.notes.map((n) => `  ${n}`).join("\n")}\n` : `quality-check: ${configPath} already exists — left alone\n`);
    return 0;
  }
  const { config } = loadConfig(configPath);
  if (!config) {
    process.stderr.write(`quality-check: not configured (${configPath} does not exist) — nothing checked. Run: node scripts/sprint/quality-check.mjs --init\n`);
    return 0;
  }
  const result = await check(flags, root, config);
  if (result.empty) return 0;
  emit(flags, result, result.label);
  return exitCodeFor(result, config, flags.mode);
}

main().then(
  (code) => process.exit(code),
  (e) => {
    if (e instanceof UsageError || e instanceof ConfigError || e instanceof GitError) {
      process.stderr.write(`quality-check: ${e.message}\n${e instanceof UsageError ? `${USAGE}\n` : ""}`);
      process.exit(2);
    }
    process.stderr.write(`quality-check: INTERNAL ERROR — the check did not run and is NOT blocking this commit. Report it. ${e.stack}\n`);
    process.exit(0);
  },
);
