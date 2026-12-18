#!/usr/bin/env node
// Precheck for a scheduled Orca automation (`orca automations create … --precheck`): exit 0
// only when an unattended `/sprint wave` has something to do and nothing in the way; any
// other exit skips the run at zero cost. All of these must hold:
//
//   1. this is the PRIMARY checkout (not a linked worktree) — the wave's main-ledger
//      assumptions do not hold anywhere else
//   2. it is on the main branch (SPRINT_MAIN_BRANCH, else .claude/settings.json env, else main)
//   3. its working tree is clean (an unfinished edit would be swept into a ledger commit)
//   4. the sprint-main lock is free (`scripts/sprint/lock.sh status`)
//   5. nothing is in docs/sprints/in-progress/ (a previous wave or train is still going, or
//      died and needs a human)
//   6. at least one backlog sprint is CERTIFIED (has a plan_date) and startable right now
//      (`claims.mjs ready`: dependencies landed, claims non-empty and disjoint, unreserved)
//   7. Claude has headroom: not `exhausted` (a window at or past `usage.exhaustedPercent`),
//      and not `low` when scripts/orca/config.json sets `usage.skipWhenLow` (default false).
//      The line names the provider, the window and its reset time. An `unknown` reading (no
//      orca, stale or errored data) NEVER blocks. Gemini's headroom is reported in --json only:
//      reviews have a host-provider fallback, so it cannot stop a run.
//
//   ready-check.mjs [--root <repo-root>] [--json]
//   ready-check.mjs --limits [--json] [--root <repo-root>]
//
// `--limits` runs no check: it prints the `unattended` limits from scripts/orca/config.json
// (defaults when absent) and exits 0, so the unattended prompt can read them with a command.
// The precheck runs before the session and cannot stop one mid-run — the limits are
// instructions the session follows, not something this script enforces.
//
// Exit 0 ready · 1 not ready (ONE line on stdout says why). The root defaults to the repo this
// script lives in — not the cwd — because an automation's precheck does not promise a cwd.
// Checks run cheapest first, so a skipped run costs a few git calls; the one `orca account list`
// of check 7 happens only when everything else already says "go".
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
const json = argv.includes("--json");
const ri = argv.indexOf("--root");
const root = resolve(ri === -1 ? join(dirname(fileURLToPath(import.meta.url)), "../..") : (argv[ri + 1] ?? "."));

const git = (...a) => execFileSync("git", ["-C", root, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

function mainBranch() {
  if (process.env.SPRINT_MAIN_BRANCH) return process.env.SPRINT_MAIN_BRANCH;
  try {
    const s = JSON.parse(readFileSync(join(root, ".claude/settings.json"), "utf8"));
    if (s?.env?.SPRINT_MAIN_BRANCH) return String(s.env.SPRINT_MAIN_BRANCH);
  } catch {
    // no settings, or not JSON — the default applies
  }
  return "main";
}

// Check 7. Never throws: any failure of the usage machinery is "unknown", which never blocks.
// → { usage?: { claude, gemini }, blocked?: string, note?: string }
async function usageGate() {
  try {
    const { loadConfig, usageReport, describeWindow } = await import("./orca-lib.mjs");
    const { cfg } = loadConfig(root);
    const now = Date.now();
    const usage = usageReport(cfg, { now });
    const c = usage.claude;
    const why = c.binding ? `${describeWindow(c.binding.window, c.binding, now)}` : "";
    if (c.verdict === "exhausted") return { usage, blocked: `claude usage exhausted: ${why}` };
    if (c.verdict === "low" && cfg.usage.skipWhenLow) return { usage, blocked: `claude usage low (usage.skipWhenLow is set): ${why}` };
    return { usage, note: c.verdict === "low" ? `claude usage low: ${why}` : undefined };
  } catch {
    return {};
  }
}

// → { ready: boolean, reason: string, ready_sprints?: [...], usage?: {...} }
async function check() {
  const no = (reason) => ({ ready: false, reason });
  try {
    const gitDir = git("rev-parse", "--path-format=absolute", "--git-dir").trim();
    const common = git("rev-parse", "--path-format=absolute", "--git-common-dir").trim();
    if (gitDir !== common) return no("this is a linked worktree, not the primary checkout");
    const branch = git("rev-parse", "--abbrev-ref", "HEAD").trim();
    const main = mainBranch();
    if (branch !== main) return no(`on branch '${branch}', not '${main}'`);
    const dirty = git("status", "--porcelain").split("\n").filter(Boolean);
    if (dirty.length) return no(`working tree is dirty (${dirty.length} path${dirty.length === 1 ? "" : "s"}, e.g. ${dirty[0].slice(3)})`);
  } catch (e) {
    return no(`not a git checkout (${String(e.message).split("\n")[0]})`);
  }

  const lock = join(root, "scripts/sprint/lock.sh");
  const claims = join(root, "scripts/sprint/claims.mjs");
  if (!(existsSync(lock) && existsSync(claims))) return no("scripts/sprint/lock.sh or claims.mjs missing — not a full-tier install");
  const l = spawnSync("bash", [lock, "status"], { cwd: root, encoding: "utf8", timeout: 20_000 });
  const lockState = String(l.stdout).split("\n")[0].trim();
  if (l.status !== 0 || lockState !== "FREE") return no(`sprint-main lock is not free (${lockState || `exit ${l.status}`})`);

  const inProgress = join(root, "docs/sprints/in-progress");
  const running = existsSync(inProgress) ? readdirSync(inProgress).filter((f) => /^S-\d+.*\.md$/.test(f)) : [];
  if (running.length) return no(`${running.length} sprint${running.length === 1 ? "" : "s"} in progress (${running.slice(0, 3).map((f) => /^S-\d+/.exec(f)[0]).join(", ")})`);

  const r = spawnSync("node", [claims, "ready", "--json"], { cwd: root, encoding: "utf8", timeout: 60_000 });
  if (r.status !== 0) return no(`claims.mjs ready failed (exit ${r.status})`);
  let parsed;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    return no("claims.mjs ready printed no JSON");
  }
  const certified = (parsed.ready ?? []).filter((s) => s.plan === "fresh" || s.plan === "stale");
  if (certified.length === 0) {
    const n = (parsed.ready ?? []).length;
    return no(n ? `${n} sprint${n === 1 ? "" : "s"} unblocked but none certified (/sprint plan stamps plan_date)` : "no unblocked backlog sprint");
  }
  const gate = await usageGate();
  if (gate.blocked) return { ready: false, reason: gate.blocked, ...(gate.usage ? { usage: gate.usage } : {}) };
  const reason = `${certified.length} certified, unblocked sprint${certified.length === 1 ? "" : "s"}: ${certified.map((s) => s.sprint).join(", ")}${gate.note ? ` (note: ${gate.note})` : ""}`;
  return { ready: true, reason, ready_sprints: certified.map((s) => s.sprint), ...(gate.usage ? { usage: gate.usage } : {}) };
}

if (argv.includes("--limits")) {
  const { loadConfig } = await import("./orca-lib.mjs");
  const u = loadConfig(root).cfg.unattended;
  console.log(json ? JSON.stringify(u) : `unattended limits: maxWaveSize=${u.maxWaveSize} maxMinutes=${u.maxMinutes}`);
  process.exit(0);
}

const res = await check();
if (json) console.log(JSON.stringify({ root, ...res }));
else console.log(`ready-check: ${res.ready ? "yes" : "no"} — ${res.reason}`);
process.exit(res.ready ? 0 : 1);
