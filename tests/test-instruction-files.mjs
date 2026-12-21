#!/usr/bin/env node
// scripts/template/instruction-files.mjs and upgrade.mjs merge-claude-block in a repo that keeps
// the template block in AGENTS.md. Claude Code reads AGENTS.md only when no CLAUDE file is in
// the repo or a folder above it, so:
//   where  — block's file wins; a CLAUDE file in force → CLAUDE.md; AGENTS.md alone → AGENTS.md.
//   check  — no block = error; block in AGENTS.md under a CLAUDE file (repo or parent) = error;
//            parent-folder files, nested AGENTS.md without a pointer rule, and one over 50 lines
//            are warnings (exit 0).
//   fix    — writes one path-scoped pointer rule per nested AGENTS.md, never overwrites, and
//            the next check is clean.
//   merge-claude-block — updates the block in AGENTS.md and creates no CLAUDE.md.
import { spawnSync, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(REPO, "lite/scripts/template/instruction-files.mjs");
const ENGINE = join(REPO, "lite/scripts/template/upgrade.mjs");
const BLOCK = "<!-- BEGIN project-template -->\nold block\n<!-- END project-template -->\n";

let failed = 0;
const check = (c, m) => {
  if (!c) {
    failed++;
    console.error(`FAIL ${m}`);
  }
};

// <outer>/repo, with --stop-at <outer> so nothing above the temp dir is seen.
function fixture(files, outerFiles = {}) {
  const outer = mkdtempSync(join(tmpdir(), "instr-"));
  const repo = join(outer, "repo");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", repo]);
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, p)), { recursive: true });
    writeFileSync(join(repo, p), body);
  }
  for (const [p, body] of Object.entries(outerFiles)) writeFileSync(join(outer, p), body);
  return { outer, repo };
}

function run(cmd, fx, extra = []) {
  const r = spawnSync("node", [SCRIPT, cmd, "--repo-root", fx.repo, "--stop-at", fx.outer, ...extra], { encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const where = (fx) => JSON.parse(run("where", fx, ["--json"]).out).target;
const kinds = (fx) => JSON.parse(run("check", fx, ["--json"]).out).problems.map((p) => p.kind);

// where
check(where(fixture({})) === "CLAUDE.md", "empty repo → CLAUDE.md");
check(where(fixture({ "AGENTS.md": "# a\n" })) === "AGENTS.md", "AGENTS.md alone → AGENTS.md");
check(where(fixture({ "AGENTS.md": "# a\n", "CLAUDE.local.md": "x\n" })) === "CLAUDE.md", "CLAUDE.local.md in force → CLAUDE.md");
check(where(fixture({ "AGENTS.md": "# a\n" }, { "CLAUDE.md": "parent\n" })) === "CLAUDE.md", "parent CLAUDE.md in force → CLAUDE.md");
check(where(fixture({ "AGENTS.md": BLOCK, "CLAUDE.md": "x\n" })) === "AGENTS.md", "markers in AGENTS.md win");

// check: errors
const none = fixture({ "AGENTS.md": "# a\n" });
check(run("check", none).code === 4, "no block → exit 4");
check(kinds(none).includes("block-missing"), "no block → block-missing");
const off = fixture({ "AGENTS.md": BLOCK }, { "CLAUDE.md": "parent\n" });
check(run("check", off).code === 4, "block in AGENTS.md under a parent CLAUDE.md → exit 4");
check(kinds(off).includes("agents-switched-off"), "→ agents-switched-off");
check(kinds(off).includes("ancestor-instructions"), "parent file reported");

// check: warnings, then fix
const long = `${"line\n".repeat(60)}`;
const nested = fixture({ "AGENTS.md": BLOCK, "packages/vault/AGENTS.md": "# vault\n", "apps/web/AGENTS.md": long });
const before = run("check", nested);
check(before.code === 0, "warnings only → exit 0");
check(kinds(nested).filter((k) => k === "pointer-missing").length === 2, "two nested files without pointer rules");
check(kinds(nested).includes("nested-long"), "nested file over 50 lines reported");
const fixed = run("fix", nested);
check(fixed.code === 0 && /wrote \.claude\/rules\/read-packages-vault-agents\.md/.test(fixed.out), "fix writes the vault rule");
const rule = readFileSync(join(nested.repo, ".claude/rules/read-packages-vault-agents.md"), "utf8");
check(rule.includes('paths:\n  - "packages/vault/**"'), "rule is scoped to the folder");
check(rule.includes("`packages/vault/AGENTS.md`"), "rule names the file to read");
check(!kinds(nested).includes("pointer-missing"), "after fix, no pointer-missing");
writeFileSync(join(nested.repo, ".claude/rules/read-packages-vault-agents.md"), "custom\n");
run("fix", nested);
check(readFileSync(join(nested.repo, ".claude/rules/read-packages-vault-agents.md"), "utf8") === "custom\n", "fix never overwrites");

// merge-claude-block into AGENTS.md
const agy = fixture({ "AGENTS.md": `# Repo\n\nmine\n\n${BLOCK}\n## Hard rules\n` });
const rendered = join(agy.outer, "claude-block.md");
writeFileSync(rendered, "new block\n");
const m = spawnSync("node", [ENGINE, "merge-claude-block", "--rendered", rendered, "--repo-root", agy.repo], { encoding: "utf8" });
check(m.status === 0, `merge-claude-block exits 0 (got ${m.status}: ${m.stderr})`);
const agents = readFileSync(join(agy.repo, "AGENTS.md"), "utf8");
check(agents.includes("new block") && !agents.includes("old block"), "block in AGENTS.md updated");
check(agents.startsWith("# Repo\n\nmine") && agents.endsWith("## Hard rules\n"), "text outside the markers kept");
check(!existsSync(join(agy.repo, "CLAUDE.md")), "no CLAUDE.md created");

// merge-claude-block with markers nowhere still exits 3
const bare = fixture({ "AGENTS.md": "# a\n" });
const b = spawnSync("node", [ENGINE, "merge-claude-block", "--rendered", rendered, "--repo-root", bare.repo], { encoding: "utf8" });
check(b.status === 3, `no markers anywhere → exit 3 (got ${b.status})`);

if (failed) process.exit(1);
console.log("instruction-files: ok");
