#!/usr/bin/env node
// What did the guard stop? Reads .claude/sprint-orchestration/guard-blocks.jsonl — one line
// per denied tool call, written by scripts/hooks/guard.mjs — and prints counts by rule family
// and by sprint / agent, plus the few most recent targets. A block is the guard doing its
// job; a run that kept hitting one (an unattended executor retrying a forbidden command, say)
// is worth a look, and without this nobody would know it happened. Zero-dep, both tiers.
//
//   guard-blocks.mjs [--since <ISO time>] [--wave W-<id>] [--sprint S-NNN] [--recent N]
//                    [--json] [--root <repo-root>]
//
//   --since   only blocks at or after this time (the wave's start, or the reservation commit's)
//   --wave    only blocks of that wave: those logged from its planning or train worktree, and
//             those of any sprint named in its ledger (.claude/sprint-orchestration/W-<id>/
//             wave-progress.md or train-progress.md). A block with no sprint in its worktree
//             path (the orchestrator's own, or a subagent run from the main checkout) is
//             attributed by --since, not --wave
//   --sprint  only blocks logged from that sprint's worktree
//   --recent  how many recent targets to list (default 5)
//
// Exit 0 always: no log, an empty selection or a torn line is not an error. Prints "no guard
// blocks" when there is nothing to report. The target of a block is a command head or a path,
// never file contents.
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "./paths.mjs";

const argv = process.argv.slice(2);
const flag = (n) => {
  const i = argv.indexOf(n);
  return i === -1 ? null : (argv[i + 1] ?? "");
};
const json = argv.includes("--json");
const since = flag("--since");
const wave = flag("--wave");
const sprintFilter = flag("--sprint");
const recentN = Number.parseInt(flag("--recent") ?? "5", 10);

let root = flag("--root");
if (!root) {
  try {
    root = repoRoot();
  } catch {
    root = process.cwd();
  }
}

// Sprint ids named in a wave's or train's progress ledger.
function roster(waveId) {
  const ids = new Set();
  for (const name of ["wave-progress.md", "train-progress.md"]) {
    const f = join(root, ".claude/sprint-orchestration", waveId, name);
    if (!existsSync(f)) continue;
    try {
      for (const m of readFileSync(f, "utf8").matchAll(/\bS-\d+\b/g)) ids.add(m[0]);
    } catch {
      /* unreadable ledger — the wave match alone applies */
    }
  }
  return ids;
}
const members = wave ? roster(wave) : new Set();

const file = join(root, ".claude/sprint-orchestration/guard-blocks.jsonl");
const entries = [];
if (existsSync(file)) {
  for (const raw of readFileSync(file, "utf8").split("\n")) {
    if (!raw.trim()) continue;
    let e;
    try {
      e = JSON.parse(raw);
    } catch {
      continue; // a torn line from a crashed write
    }
    if (!e || typeof e !== "object" || !e.ts || !e.rule) continue;
    if (since && e.ts < since) continue;
    if (wave && !(e.wave === wave || (e.sprint && members.has(e.sprint)))) continue;
    if (sprintFilter && e.sprint !== sprintFilter) continue;
    entries.push(e);
  }
}

const tally = (key) => {
  const m = new Map();
  for (const e of entries) {
    const k = key(e);
    if (k) m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
};
// A target is text an agent chose: print it with control characters (ANSI escapes) removed.
const plain = (v) => {
  let t = "";
  for (const ch of String(v ?? "")) {
    const n = ch.codePointAt(0);
    t += n < 32 || (n >= 127 && n <= 159) ? " " : ch;
  }
  return t;
};
const byRule = tally((e) => e.rule);
const bySprint = tally((e) => e.sprint);
const byAgent = tally((e) => e.agent_id && `${e.agent_type ?? "agent"} ${e.agent_id}`);
const unattributed = entries.filter((e) => !e.sprint && !e.agent_id).length;
const recent = entries.slice(-(Number.isFinite(recentN) && recentN > 0 ? recentN : 5)).reverse();

if (json) {
  console.log(
    JSON.stringify({
      total: entries.length,
      by_rule: Object.fromEntries(byRule),
      by_sprint: Object.fromEntries(bySprint),
      by_agent: Object.fromEntries(byAgent),
      recent: recent.map((e) => ({ ts: e.ts, rule: e.rule, tool: e.tool, target: plain(e.target), sprint: e.sprint ?? null, agent_id: e.agent_id ?? null })),
    }),
  );
} else if (entries.length === 0) {
  console.log("no guard blocks");
} else {
  const list = (pairs) => pairs.map(([k, n]) => `${k} ${n}`).join(", ");
  console.log(`Guard blocks: ${entries.length}${since ? ` since ${since}` : ""}${wave ? ` for ${wave}` : ""}`);
  console.log(`  by rule: ${list(byRule)}`);
  if (bySprint.length) console.log(`  by sprint: ${list(bySprint)}`);
  if (byAgent.length) console.log(`  by agent: ${list(byAgent)}`);
  if (unattributed) console.log(`  from the main session or an unattributed call: ${unattributed}`);
  console.log("  most recent:");
  for (const e of recent) console.log(`  - ${e.ts} ${e.rule} ${plain(e.tool)}${e.sprint ? ` (${plain(e.sprint)})` : ""}: ${plain(e.target) || "(no target)"}`);
}
process.exit(0);
