#!/usr/bin/env node
// Regression: two /template-upgrade runs on one repo (Claude Code and Antigravity, say)
// shared <git-dir>/template-update/ with no mutual exclusion. The second run rendered with
// a different engine into the first run's work tree and its finalize step deleted that
// tree mid-run. `upgrade.mjs lock` gives the skill a run lock.
//
// Also pins the skills to rendering with the NEW version's engine: an older installed
// engine renders a sidecar it does not know (v1.22.0's GEMINI.project-block.md) as an
// ordinary dest file and installs it.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = dirname(here);
const engine = join(repo, "lite/scripts/template/upgrade.mjs");

let failed = false;
function fail(msg) {
  console.error(`FAIL: ${msg}`);
  failed = true;
}

function lock(root, ...args) {
  return spawnSync(process.execPath, [engine, "lock", ...args, "--repo-root", root], { encoding: "utf8" });
}

const tmp = mkdtempSync(join(tmpdir(), "upg-lock-"));
try {
  execFileSync("git", ["init", "-q", tmp]);

  let r = lock(tmp, "status");
  if (r.status !== 0 || r.stdout.trim() !== "FREE") fail(`status on a fresh repo: ${r.status} ${r.stdout}`);

  r = lock(tmp, "acquire", "--label", "run A");
  const token = r.stdout.trim();
  if (r.status !== 0 || !/^[0-9a-f]{32}$/.test(token)) fail(`first acquire: ${r.status} ${r.stdout} ${r.stderr}`);

  r = lock(tmp, "acquire", "--label", "run B");
  if (r.status !== 75) fail(`second acquire must exit 75, got ${r.status}`);
  if (!r.stderr.includes('"run A"')) fail(`busy message must name the holder: ${r.stderr}`);

  r = lock(tmp, "status");
  if (!r.stdout.includes('"run A"')) fail(`status must name the holder: ${r.stdout}`);

  r = lock(tmp, "release", "--token", "0".repeat(32));
  if (r.status !== 1) fail(`release with a wrong token must exit 1, got ${r.status}`);
  if (lock(tmp, "status").stdout.trim() === "FREE") fail("a wrong-token release freed the lock");

  r = lock(tmp, "steal");
  if (r.status !== 1) fail(`steal without --force must exit 1, got ${r.status}`);

  r = lock(tmp, "release", "--token", token);
  if (r.status !== 0) fail(`release with the right token: ${r.status} ${r.stderr}`);
  if (lock(tmp, "status").stdout.trim() !== "FREE") fail("lock not free after release");

  r = lock(tmp, "acquire", "--label", "run C");
  if (r.status !== 0) fail(`re-acquire after release: ${r.status} ${r.stderr}`);
  r = lock(tmp, "steal", "--force");
  if (r.status !== 0 || lock(tmp, "status").stdout.trim() !== "FREE") fail("steal --force did not free the lock");

  // The lock lives beside STATE/work, so finalize (rm -rf STATE/work) never drops it.
  const gd = execFileSync("git", ["-C", tmp, "rev-parse", "--absolute-git-dir"], { encoding: "utf8" }).trim();
  lock(tmp, "acquire", "--label", "run D");
  const st = spawnSync("test", ["-d", join(gd, "template-update", "upgrade.lock")]);
  if (st.status !== 0) fail("lock directory is not at <git-dir>/template-update/upgrade.lock");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

// Both skill copies take the lock, release it at finalize, and run every engine call from
// Step 6 on with the fetched NEW engine.
for (const harness of [".claude", ".agents"]) {
  const path = join(repo, "lite", harness, "skills/template-upgrade/SKILL.md");
  const text = readFileSync(path, "utf8");
  if (!text.includes("lock acquire")) fail(`${harness} skill does not take the run lock`);
  if (!text.includes("lock release")) fail(`${harness} skill does not release the run lock`);
  if (!text.includes('ENGINE="$STATE/work/new/lite/scripts/template/upgrade.mjs"')) {
    fail(`${harness} skill does not define ENGINE as the fetched new engine`);
  }
  for (const sub of ["render", "plan", "apply", "merge-claude-block", "merge-gemini-block", "merge-settings", "merge-hooks"]) {
    if (new RegExp(`node scripts/template/upgrade\\.mjs ${sub}\\b`).test(text)) {
      fail(`${harness} skill runs \`${sub}\` with the installed engine — use "$ENGINE"`);
    }
  }
}

if (failed) process.exit(1);
console.log("ok: upgrade lock + new-engine skills");
