#!/usr/bin/env node
// PostToolUse hook (Bash in Claude Code, run_command in Antigravity): after a sprint
// lifecycle script ran, mirror the board to Linear. Part of the optional Orca add-on
// (docs/sprints/ORCA.md); it ships only in the orca tier.
//
// Fires only when the command that just ran was one of scripts/sprint/{start,unstart,
// merge-sprint,reserve-wave,push-main}.sh. It then starts, DETACHED, and returns at once — the
// session never waits on either —
//   1. `scripts/orca/linear-sync.mjs sync --quiet --auto`: only when linear.team is set;
//   2. `scripts/orca/status.mjs --quiet`: refreshes the one-line board summary in Orca's
//      sidebar (needs no Linear; skipped when notify.statusLine is false).
// Their output goes to .claude/orca/sync.log. A stray match (a commit message that mentions
// start.sh) costs one idempotent sync and one comment write, nothing more. It never starts
// `linear-sync.mjs pull-todos`: that edits a tracked file (docs/TODOS.md), and a background
// write to a tracked file collides with the lifecycle scripts' own commits.
//
// Does nothing when scripts/orca/config.json is absent, or on any internal error. Never blocks
// and never fails the tool call: every path ends in exit 0 with no output.
// ORCA_SYNC_FOREGROUND=1 runs them in the foreground (for tests and diagnostics).
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const LIFECYCLE = /(?:^|[^\w.-])(?:\S*\/)?scripts\/sprint\/(?:start|unstart|merge-sprint|reserve-wave|push-main)\.sh(?![\w.-])/;

try {
  const input = JSON.parse(readFileSync(0, "utf8"));
  const command = input.tool_input?.command ?? input.toolCall?.args?.CommandLine;
  const tool = input.tool_name ?? input.toolCall?.name;
  if ((tool === "Bash" || tool === "run_command") && typeof command === "string" && LIFECYCLE.test(command)) {
    const root = process.env.CLAUDE_PROJECT_DIR || (Array.isArray(input.workspacePaths) && input.workspacePaths[0]) || input.cwd || process.cwd();
    let config = null;
    try {
      config = JSON.parse(readFileSync(join(root, "scripts/orca/config.json"), "utf8"));
    } catch {
      // no config — the add-on is off
    }
    const jobs = [];
    const sync = join(root, "scripts/orca/linear-sync.mjs");
    const status = join(root, "scripts/orca/status.mjs");
    if (config && String(config?.linear?.team ?? "").trim() && existsSync(sync)) jobs.push([sync, "sync", "--quiet", "--auto"]);
    if (config && config?.notify?.statusLine !== false && existsSync(status)) jobs.push([status, "--quiet"]);
    if (jobs.length && process.env.ORCA_SYNC_FOREGROUND === "1") {
      for (const args of jobs) spawnSync("node", args, { cwd: root, stdio: "ignore", timeout: 60_000 });
    } else if (jobs.length) {
      const dir = join(root, ".claude/orca");
      mkdirSync(dir, { recursive: true });
      if (!existsSync(join(dir, ".gitignore"))) writeFileSync(join(dir, ".gitignore"), "*\n");
      const log = openSync(join(dir, "sync.log"), "a");
      for (const args of jobs) {
        const child = spawn("node", args, { cwd: root, detached: true, stdio: ["ignore", log, log] });
        child.on("error", () => {});
        child.unref();
      }
    }
  }
} catch {
  // a hook must never be the reason work stops
}
process.exit(0);
