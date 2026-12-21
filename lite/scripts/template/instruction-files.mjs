#!/usr/bin/env node
// Which instruction file carries the template block, and does Claude Code actually read it?
//
// Claude Code reads a repo's AGENTS.md only when no CLAUDE.md, CLAUDE.local.md or
// .claude/CLAUDE.md exists in the working directory or any folder above it (the user-level
// ~/.claude/CLAUDE.md does not count). The setting that reads both is per user and cannot be
// committed. So where the block lives, and what sits in the folders above the repo, decide
// whether a session sees the workflow at all. Source: https://code.claude.com/docs/en/memory
//
//   where  [--repo-root <dir>] [--stop-at <dir>] [--json]
//          The file the block belongs in: the one that already has the markers; else CLAUDE.md
//          when any CLAUDE file is in force; else AGENTS.md when the repo has one (creating a
//          CLAUDE.md would switch it off); else CLAUDE.md.
//   check  [--repo-root <dir>] [--stop-at <dir>] [--json]
//          Problems: no block (error); block in AGENTS.md while a CLAUDE file switches AGENTS.md
//          off (error); block in both files; instruction files in folders above the repo, which
//          load into every session here; a nested AGENTS.md with no pointer rule in
//          .claude/rules/; a nested AGENTS.md over 50 lines. Exit 4 on an error, else 0.
//   fix    [--repo-root <dir>]
//          Writes the missing pointer rules: one `.claude/rules/read-<folder>-agents.md` per
//          nested AGENTS.md, scoped with `paths:` to that folder. Never overwrites a file.
//
// --stop-at bounds the walk up through parent folders (default: the filesystem root).
// Zero-dependency.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

const BEGIN = "<!-- BEGIN project-template -->";
const END = "<!-- END project-template -->";
const CLAUDE_FILES = ["CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md"];
const NESTED_LINE_BUDGET = 50;
const USER_LEVEL = join(homedir(), ".claude", "CLAUDE.md");

function parseArgs(argv) {
  const flags = {};
  const rest = [];
  const queue = [...argv];
  while (queue.length > 0) {
    const a = queue.shift();
    if (a === "--json") flags.json = true;
    else if (a.startsWith("--")) flags[a.slice(2)] = queue.shift();
    else rest.push(a);
  }
  return { cmd: rest[0], flags };
}

const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : null);
const hasBlock = (text) => Boolean(text?.includes(BEGIN) && text.includes(END));

// Instruction files in each folder above the repo, nearest first.
function ancestorFiles(repoRoot, stopAt) {
  const found = [];
  const stop = stopAt ? resolve(stopAt) : null;
  let dir = dirname(repoRoot);
  while (true) {
    for (const name of [...CLAUDE_FILES, "AGENTS.md"]) {
      const p = join(dir, name);
      if (p !== USER_LEVEL && existsSync(p)) found.push(p);
    }
    if (dir === stop || dirname(dir) === dir) break;
    dir = dirname(dir);
  }
  return found;
}

function state(repoRoot, stopAt) {
  const rootClaude = CLAUDE_FILES.filter((f) => existsSync(join(repoRoot, f)));
  const ancestors = ancestorFiles(repoRoot, stopAt);
  const ancestorClaude = ancestors.filter((p) => !p.endsWith("/AGENTS.md"));
  return {
    rootClaude,
    ancestors,
    claudeInForce: rootClaude.length > 0 || ancestorClaude.length > 0,
    agentsExists: existsSync(join(repoRoot, "AGENTS.md")),
    blockInClaude: hasBlock(read(join(repoRoot, "CLAUDE.md"))),
    blockInAgents: hasBlock(read(join(repoRoot, "AGENTS.md"))),
  };
}

function where(s) {
  if (s.blockInClaude) return { target: "CLAUDE.md", reason: "the block is already in CLAUDE.md" };
  if (s.blockInAgents) return { target: "AGENTS.md", reason: "the block is already in AGENTS.md" };
  if (s.claudeInForce) {
    return { target: "CLAUDE.md", reason: "a CLAUDE file is in force here, so Claude Code reads CLAUDE.md, not AGENTS.md" };
  }
  if (s.agentsExists) {
    return { target: "AGENTS.md", reason: "the repo uses AGENTS.md; creating a CLAUDE.md would stop Claude Code reading it" };
  }
  return { target: "CLAUDE.md", reason: "the repo has no instruction file yet" };
}

// Nested AGENTS.md files, tracked or untracked-but-not-ignored. Empty outside a git repo.
function nestedAgents(repoRoot) {
  let out;
  try {
    out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return [];
  }
  const all = out.split("\0").filter((p) => p.endsWith("/AGENTS.md") && !p.startsWith(".claude/worktrees/"));
  return [...new Set(all)].sort();
}

function ruleTexts(repoRoot) {
  const dir = join(repoRoot, ".claude", "rules");
  if (!existsSync(dir)) return [];
  const walk = (d) =>
    readdirSync(d).flatMap((n) => {
      const p = join(d, n);
      if (statSync(p).isDirectory()) return walk(p);
      return n.endsWith(".md") ? [readFileSync(p, "utf8")] : [];
    });
  return walk(dir);
}

function missingPointers(repoRoot) {
  const rules = ruleTexts(repoRoot);
  return nestedAgents(repoRoot).filter((p) => !rules.some((t) => t.includes(p)));
}

function blockProblems(s) {
  const problems = [];
  if (!(s.blockInClaude || s.blockInAgents)) {
    problems.push({ level: "error", kind: "block-missing", detail: "neither CLAUDE.md nor AGENTS.md has the template markers" });
  }
  if (s.blockInClaude && s.blockInAgents) {
    problems.push({ level: "warn", kind: "block-in-both", detail: "CLAUDE.md and AGENTS.md both carry the block; keep one" });
  }
  if (s.blockInAgents && !s.blockInClaude && s.claudeInForce) {
    const why = s.rootClaude.length > 0 ? s.rootClaude.join(", ") : "a CLAUDE file in a folder above the repo";
    problems.push({
      level: "error",
      kind: "agents-switched-off",
      detail: `the block is in AGENTS.md, but ${why} stops Claude Code reading AGENTS.md`,
    });
  }
  return problems;
}

function check(repoRoot, stopAt) {
  const s = state(repoRoot, stopAt);
  const problems = blockProblems(s);
  for (const p of s.ancestors) {
    problems.push({ level: "warn", kind: "ancestor-instructions", detail: `${p} is above the repo and may load into every session here` });
  }
  for (const p of missingPointers(repoRoot)) {
    problems.push({ level: "warn", kind: "pointer-missing", detail: `${p} has no pointer rule in .claude/rules/ (run: instruction-files.mjs fix)` });
  }
  for (const p of nestedAgents(repoRoot)) {
    const lines = (read(join(repoRoot, p)) ?? "").split("\n").length;
    if (lines > NESTED_LINE_BUDGET) {
      problems.push({ level: "warn", kind: "nested-long", detail: `${p} is ${lines} lines; keep a folder's file under ${NESTED_LINE_BUDGET}` });
    }
  }
  return { where: where(s), problems };
}

function ruleFor(agentsPath) {
  const folder = dirname(agentsPath);
  const name = `read-${folder.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "")}-agents.md`;
  const body = [
    "---",
    "paths:",
    `  - "${folder}/**"`,
    "---",
    "",
    `Before you edit anything under \`${folder}/\`, read \`${agentsPath}\`: it holds that folder's own rules.`,
    "",
  ].join("\n");
  return { name, body };
}

function fix(repoRoot) {
  const written = [];
  const skipped = [];
  for (const p of missingPointers(repoRoot)) {
    const { name, body } = ruleFor(p);
    const dest = join(repoRoot, ".claude", "rules", name);
    if (existsSync(dest)) {
      skipped.push(relative(repoRoot, dest));
      continue;
    }
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, body);
    written.push(relative(repoRoot, dest));
  }
  return { written, skipped };
}

function printCheck(result) {
  console.log(`block: ${result.where.target} — ${result.where.reason}`);
  if (result.problems.length === 0) console.log("no problems found");
  for (const p of result.problems) console.log(`${p.level.toUpperCase()} ${p.kind}: ${p.detail}`);
}

function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  const repoRoot = resolve(flags["repo-root"] ?? process.cwd());
  if (cmd === "where") {
    const w = where(state(repoRoot, flags["stop-at"]));
    console.log(flags.json ? JSON.stringify(w) : `${w.target} — ${w.reason}`);
    return;
  }
  if (cmd === "check") {
    const result = check(repoRoot, flags["stop-at"]);
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else printCheck(result);
    if (result.problems.some((p) => p.level === "error")) process.exit(4);
    return;
  }
  if (cmd === "fix") {
    const { written, skipped } = fix(repoRoot);
    for (const w of written) console.log(`wrote ${w}`);
    for (const s of skipped) console.log(`kept ${s} (exists; check it points at the right file)`);
    if (written.length === 0 && skipped.length === 0) console.log("no pointer rules missing");
    return;
  }
  console.error("usage: instruction-files.mjs where|check|fix [--repo-root <dir>] [--stop-at <dir>] [--json]");
  process.exit(1);
}

main();
