#!/usr/bin/env node
// PostToolUse hook (Bash in Claude Code, run_command in Antigravity): after a sprint
// lifecycle script ran, mirror the board to Linear. Part of the optional Orca add-on
// (docs/sprints/ORCA.md); it ships only in the orca tier.
//
// Fires only when the command that just ran was one of scripts/sprint/{start,unstart,
// merge-sprint,reserve-wave,push-main}.sh. It then starts `scripts/orca/linear-sync.mjs sync
// --quiet --auto` DETACHED and returns at once — the session never waits on Linear — and the
// sync's output goes to .claude/orca/sync.log. A stray match (a commit message that mentions
// start.sh) costs one idempotent sync, nothing more.
//
// Does nothing when scripts/orca/config.json has no linear.team, when linear-sync.mjs is
// absent, or on any internal error. Never blocks and never fails the tool call: every path
// ends in exit 0 with no output. ORCA_SYNC_FOREGROUND=1 runs the sync in the foreground
// (for tests and diagnostics).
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
    const script = join(root, "scripts/orca/linear-sync.mjs");
    let team = "";
    try {
      team = String(JSON.parse(readFileSync(join(root, "scripts/orca/config.json"), "utf8"))?.linear?.team ?? "").trim();
    } catch {
      // no config — sync is off
    }
    if (team && existsSync(script)) {
      const args = [script, "sync", "--quiet", "--auto"];
      if (process.env.ORCA_SYNC_FOREGROUND === "1") {
        spawnSync("node", args, { cwd: root, stdio: "ignore", timeout: 60_000 });
      } else {
        const dir = join(root, ".claude/orca");
        mkdirSync(dir, { recursive: true });
        if (!existsSync(join(dir, ".gitignore"))) writeFileSync(join(dir, ".gitignore"), "*\n");
        const log = openSync(join(dir, "sync.log"), "a");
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
