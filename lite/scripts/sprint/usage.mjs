#!/usr/bin/env node
// Where did the tokens go? Tokens by agent role, read from Claude Code's local session transcripts.
//
//   node scripts/sprint/usage.mjs [--since YYYY-MM-DD] [--by-sprint] [--json] [--root <repo>]
//                                 [--transcripts-root <dir>]
//
// Claude Code keeps one JSONL transcript per session under ~/.claude/projects/<slug>/, where <slug> is the
// repo's absolute path with every non-alphanumeric character replaced by "-" (CLAUDE_CONFIG_DIR moves the
// base). Subagent transcripts sit under <session>/subagents/**/agent-*.jsonl, each with an agent-*.meta.json
// beside it carrying `agentType` and `description` (a workflow agent's description is its label, e.g.
// `verify:S-015#6`, which names the sprint). Sprint worktrees (`<repo>/.claude/worktrees/*`) have slugs of
// their own that start with the repo's, and are read too.
//
// Per role it reports runs (transcript files that made a call), calls, the four token counts the API
// reports (input, cache write, cache read, output), the median context per call (input + cache write +
// cache read) and the models used. A top-level session file is the role "main session". Nothing here
// turns tokens into money: the four counts are priced differently and the prices change.
//
// Reads usage numbers, models, timestamps and metadata only. It never prints prompt or message text.
// A call is one assistant message, counted once however many transcript lines carry it (message.id +
// requestId); where the copies differ, the one with the most output tokens is kept.
//
// No transcripts (another host, or cleaned up): says so and exits 0. Zero dependencies, Node >= 18.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const slugOf = (path) => path.replace(/[^A-Za-z0-9]/g, "-");

const MAIN = "main session";
const SPRINT_RE = /\bS-\d+\b/;
const WORKTREE_MARK = "--claude-worktrees-";

function parseArgs(argv) {
  const flags = {};
  const args = [...argv];
  while (args.length) {
    const a = args.shift();
    if (!a.startsWith("--")) continue;
    const name = a.slice(2);
    flags[name] = ["json", "by-sprint", "help"].includes(name) ? true : args.shift();
  }
  return flags;
}

function repoRoot(flags) {
  if (flags.root) return resolve(flags.root);
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return process.cwd();
  }
}

const transcriptsBase = (flags) =>
  flags["transcripts-root"] || process.env.SPRINT_USAGE_TRANSCRIPTS_ROOT || join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");

// The transcript directories that belong to this repo: its own slug, and the slug of each of its worktrees.
function projectDirs(base, root) {
  const slugs = new Set([slugOf(resolve(root))]);
  try {
    slugs.add(slugOf(realpathSync(root)));
  } catch {
    // a root that does not exist on disk still has a slug
  }
  let names = [];
  try {
    names = readdirSync(base);
  } catch {
    return [];
  }
  return names.filter((n) => [...slugs].some((s) => n === s || n.startsWith(`${s}${WORKTREE_MARK}`))).sort().map((n) => join(base, n));
}

function walk(dir, keep, out = []) {
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, keep, out);
    else if (keep(e.name)) out.push(p);
  }
  return out;
}

// [{ file, role, sprint }] — the sprint from the agent's label, else from the worktree the session ran in.
function transcriptFiles(dirs) {
  const files = [];
  for (const dir of dirs) {
    const dirName = dir.slice(dir.lastIndexOf("/") + 1);
    const wtSprint = dirName.includes(WORKTREE_MARK) ? (SPRINT_RE.exec(dirName.slice(dirName.indexOf(WORKTREE_MARK)))?.[0] ?? null) : null;
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isFile() && entry.name.endsWith(".jsonl")) files.push({ file: join(dir, entry.name), role: MAIN, sprint: wtSprint });
      if (!entry.isDirectory()) continue;
      for (const file of walk(join(dir, entry.name, "subagents"), (n) => /^agent-.*\.jsonl$/.test(n))) {
        let meta = {};
        try {
          meta = JSON.parse(readFileSync(file.replace(/\.jsonl$/, ".meta.json"), "utf8"));
        } catch {
          // a transcript with no readable meta is still counted, under a role that says so
        }
        const described = typeof meta.description === "string" ? SPRINT_RE.exec(meta.description)?.[0] : null;
        files.push({ file, role: typeof meta.agentType === "string" && meta.agentType ? meta.agentType : "subagent (no meta)", sprint: described ?? wtSprint });
      }
    }
  }
  return files;
}

const num = (v) => (Number.isFinite(v) ? v : 0);

// Every distinct assistant call in a transcript: [{ key, usage, model, time }].
function callsIn(file, sinceMs) {
  const calls = new Map();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.includes('"usage"')) continue;
    let j;
    try {
      j = JSON.parse(line);
    } catch {
      continue;
    }
    const m = j?.message;
    if (j?.type !== "assistant" || !m?.usage || typeof m.usage !== "object") continue;
    if (sinceMs !== null) {
      const t = Date.parse(j.timestamp);
      if (!Number.isFinite(t) || t < sinceMs) continue;
    }
    // a line with neither id cannot be matched to another copy of itself: count it on its own
    const key = m.id || j.requestId ? `${m.id ?? ""}:${j.requestId ?? ""}` : `unkeyed:${file}:${calls.size}`;
    const u = m.usage;
    const call = { key, input: num(u.input_tokens), write: num(u.cache_creation_input_tokens), read: num(u.cache_read_input_tokens), output: num(u.output_tokens), model: m.model || "unknown" };
    const kept = calls.get(key);
    if (!kept || call.output > kept.output) calls.set(key, call);
  }
  return [...calls.values()];
}

const median = (values) => {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
};

const blank = () => ({ runs: 0, calls: 0, input: 0, cache_write: 0, cache_read: 0, output: 0, contexts: [], models: {} });
function add(row, calls) {
  row.runs++;
  for (const c of calls) {
    row.calls++;
    row.input += c.input;
    row.cache_write += c.write;
    row.cache_read += c.read;
    row.output += c.output;
    row.contexts.push(c.input + c.write + c.read);
    row.models[c.model] = (row.models[c.model] ?? 0) + 1;
  }
}
const finish = (row) => ({ runs: row.runs, calls: row.calls, input: row.input, cache_write: row.cache_write, cache_read: row.cache_read, output: row.output, median_context: median(row.contexts), models: row.models });
const written = (r) => r.input + r.cache_write + r.output;

// { found, dirs, roles: { role: row }, sprints?: { sprint: { total, roles } } }
export function collect({ root, base, since = null, bySprint = false }) {
  const dirs = projectDirs(base, root);
  const files = dirs.length ? transcriptFiles(dirs) : [];
  if (files.length === 0) return { found: false, base, dirs: dirs.length };
  const sinceMs = since ? Date.parse(`${since}T00:00:00Z`) : null;
  const seen = new Set(); // one call, once — across files too
  const roles = {};
  const sprints = {};
  for (const f of files) {
    const calls = callsIn(f.file, sinceMs).filter((c) => !seen.has(c.key) && seen.add(c.key));
    if (calls.length === 0) continue;
    roles[f.role] ??= blank();
    add(roles[f.role], calls);
    if (bySprint) {
      const key = f.sprint ?? "(no sprint)";
      sprints[key] ??= { total: blank(), roles: {} };
      sprints[key].roles[f.role] ??= blank();
      add(sprints[key].total, calls);
      add(sprints[key].roles[f.role], calls);
    }
  }
  const byWritten = (a, b) => written(b[1]) - written(a[1]);
  const out = { found: true, base, dirs: dirs.length, transcripts: files.length, since, roles: Object.fromEntries(Object.entries(roles).map(([k, v]) => [k, finish(v)]).sort(byWritten)) };
  if (bySprint) {
    out.sprints = Object.fromEntries(
      Object.entries(sprints)
        .map(([k, v]) => [k, { ...finish(v.total), roles: Object.fromEntries(Object.entries(v.roles).map(([r, row]) => [r, finish(row)]).sort(byWritten)) }])
        .sort(byWritten),
    );
  }
  return out;
}

const compact = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n));
const modelsText = (models) =>
  Object.entries(models)
    .sort((a, b) => b[1] - a[1])
    .map(([m, c]) => `${m.replace(/^claude-/, "")}×${c}`)
    .join(" ");

function table(rows, label) {
  const head = [label, "runs", "calls", "input", "cache-wr", "cache-rd", "output", "ctx/call", "models"];
  const widths = [Math.max(label.length, ...rows.map((r) => r.name.length)), 5, 6, 8, 8, 8, 8, 8, 0];
  const line = (cells) => cells.map((c, i) => (i === 0 || i === cells.length - 1 ? String(c).padEnd(widths[i]) : String(c).padStart(widths[i]))).join("  ").trimEnd();
  const lines = [line(head)];
  for (const r of rows) lines.push(line([r.name, r.runs, r.calls, compact(r.input), compact(r.cache_write), compact(r.cache_read), compact(r.output), compact(r.median_context), modelsText(r.models)]));
  return lines;
}

export function render(result) {
  if (!result.found) {
    return `no Claude Code session transcripts found for this repo (looked under ${result.base}). Either this host keeps none (Antigravity does not write them) or they have been cleaned up; there is nothing to report.`;
  }
  const lines = [`tokens by agent role — ${result.transcripts} transcript file(s)${result.since ? ` since ${result.since}` : ""}; counts are the API's own, sorted by input + cache write + output`, ""];
  lines.push(...table(Object.entries(result.roles).map(([name, r]) => ({ name, ...r })), "role"));
  if (result.sprints) {
    lines.push("", "by sprint (a role line is indented under its sprint)", "");
    const rows = [];
    for (const [sprint, s] of Object.entries(result.sprints)) {
      rows.push({ name: sprint, ...s });
      for (const [role, r] of Object.entries(s.roles)) rows.push({ name: `  ${role}`, ...r });
    }
    lines.push(...table(rows, "sprint"));
  }
  return lines.join("\n");
}

function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    console.log("usage: usage.mjs [--since YYYY-MM-DD] [--by-sprint] [--json] [--root <repo>] [--transcripts-root <dir>]");
    return 0;
  }
  if (flags.since !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(flags.since)) {
    console.error("usage.mjs: --since expects YYYY-MM-DD");
    return 2;
  }
  const result = collect({ root: repoRoot(flags), base: transcriptsBase(flags), since: flags.since ?? null, bySprint: Boolean(flags["by-sprint"]) });
  console.log(flags.json ? JSON.stringify(result, null, 2) : render(result));
  return 0;
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exit(main());
