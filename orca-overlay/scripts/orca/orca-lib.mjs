// Shared plumbing for the Orca + Linear add-on (docs/sprints/ORCA.md): config, the `orca`
// CLI runner, the gitignored cache, the sync lock. Zero-dep (Node >= 18 built-ins). Imported
// by linear-sync.mjs and escalate.mjs; it has no CLI of its own.
//
// Everything here is best-effort by contract: nothing in the add-on may ever stop the sprint
// workflow, so the runner reports a failure as a value (never throws) and callers print ONE
// line to stderr and exit 0 — unless the operator passed --strict.
//
// Text read back from Linear (titles, comments, state names) is untrusted data. It is only
// ever compared, counted or printed through safe(); nothing in this add-on executes it,
// interpolates it into a shell, or follows instructions found in it.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { repoRoot } from "../sprint/paths.mjs";

export const DEFAULTS = {
  linear: {
    team: "",
    workspace: "",
    project: "",
    states: {
      backlog: "Backlog",
      certified: "Todo",
      in_progress: "In Progress",
      done: "Done",
      rejected: "Canceled",
    },
    repoLabel: true,
    setEstimate: false,
    issueWarnThreshold: 200,
  },
  // orcaUnread: escalate.mjs marks the workspace unread. statusLine: status.mjs writes the one-line
  // board summary into the workspace's Orca comment. (`linearComment` / `linear.needsYouLabel` of
  // earlier releases are ignored if an old config still carries them; only escalate --resolve
  // reads needsYouLabel, to undo what an older escalate.mjs did.)
  notify: { orcaUnread: true, statusLine: true },
  // Other repos `now.mjs --all` reads in addition to the ones `orca repo list` reports.
  digest: { repos: [] },
  // Provider usage (usage.mjs, ready-check.mjs). Percentages are "used", 0-100, for EITHER window
  // (session or weekly). A reading older than maxAgeMinutes is "unknown", not a verdict.
  usage: { lowPercent: 80, exhaustedPercent: 95, maxAgeMinutes: 30, skipWhenLow: false },
  // Limits an unattended wave is told to follow (ORCA.md, "Limits for unattended waves"):
  // at most maxWaveSize sprints reserved without asking, no new sprint admitted after maxMinutes.
  unattended: { maxWaveSize: 3, maxMinutes: 180 },
};

// The primary checkout (the lifecycle ledger), from any worktree. SPRINT_ROOT overrides it.
export function rootDir() {
  try {
    return repoRoot();
  } catch {
    return process.cwd();
  }
}

export function readJson(path, fallback = null) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

// The `usage` section merged over its defaults. A repo's seeded config.json predates this
// section (seeded files are never auto-merged), so every field falls back to DEFAULTS.usage, and
// a nonsense value (non-number, negative, low above exhausted) falls back too.
function usageConfig(raw) {
  const d = DEFAULTS.usage;
  const u = raw && typeof raw === "object" ? raw : {};
  const num = (v, fallback, { min = 0, max = Number.POSITIVE_INFINITY } = {}) =>
    typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : fallback;
  let lowPercent = num(u.lowPercent, d.lowPercent, { max: 100 });
  let exhaustedPercent = num(u.exhaustedPercent, d.exhaustedPercent, { max: 100 });
  if (lowPercent > exhaustedPercent) {
    lowPercent = d.lowPercent;
    exhaustedPercent = d.exhaustedPercent;
  }
  return { lowPercent, exhaustedPercent, maxAgeMinutes: num(u.maxAgeMinutes, d.maxAgeMinutes, { min: 1 }), skipWhenLow: u.skipWhenLow === true };
}

// The `unattended` section over its defaults; a missing section or a non-positive-integer value
// falls back, so an older config gets the limits too.
export function unattendedConfig(raw) {
  const d = DEFAULTS.unattended;
  const u = raw && typeof raw === "object" ? raw : {};
  const pos = (v, fallback) => (Number.isInteger(v) && v >= 1 ? v : fallback);
  return { maxWaveSize: pos(u.maxWaveSize, d.maxWaveSize), maxMinutes: pos(u.maxMinutes, d.maxMinutes) };
}

// scripts/orca/config.json merged over DEFAULTS. `enabled` = a Linear team is configured.
export function loadConfig(root) {
  const path = join(root, "scripts/orca/config.json");
  const raw = readJson(path, null);
  const cfg = {
    linear: { ...DEFAULTS.linear, ...(raw?.linear ?? {}) },
    notify: { ...DEFAULTS.notify, ...(raw?.notify ?? {}) },
    usage: usageConfig(raw?.usage),
    digest: { repos: Array.isArray(raw?.digest?.repos) ? raw.digest.repos.filter((p) => typeof p === "string" && p.startsWith("/")) : [] },
    unattended: unattendedConfig(raw?.unattended),
  };
  cfg.linear.states = { ...DEFAULTS.linear.states, ...(raw?.linear?.states ?? {}) };
  cfg.linear.team = String(cfg.linear.team ?? "").trim();
  cfg.linear.project = String(cfg.linear.project ?? "").trim();
  return { cfg, path, found: raw !== null, enabled: cfg.linear.team !== "" && cfg.linear.project !== "" };
}

// Strip control characters (ANSI escapes included) before printing text that came from Linear.
export function safe(s, max = 200) {
  let t = "";
  for (const ch of String(s ?? "")) {
    const n = ch.codePointAt(0);
    t += n < 32 || (n >= 127 && n <= 159) ? " " : ch;
  }
  t = t.replace(/ {2,}/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

// ---------------------------------------------------------------- the orca CLI

// Runs `orca <args> --json`. Never throws. Result:
//   { ok: true,  result }                       the response's `result`
//   { ok: false, code, message, data, missing } `missing` = no orca binary on PATH
// `code` is Orca's error code (e.g. linear_not_connected, linear_write_unconfirmed) when the
// response carried one, else spawn_failed / timeout / exit_<n> / bad_json.
export function orca(args, { input, timeoutMs = 60_000 } = {}) {
  const bin = process.env.ORCA_BIN || "orca";
  const r = spawnSync(bin, [...args, "--json"], {
    encoding: "utf8",
    input,
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
  if (r.error) {
    const missing = r.error.code === "ENOENT";
    return {
      ok: false,
      missing,
      code: missing ? "orca_missing" : r.error.code === "ETIMEDOUT" ? "timeout" : "spawn_failed",
      message: missing ? `\`${bin}\` is not on PATH` : r.error.message,
    };
  }
  let body = null;
  try {
    body = JSON.parse(r.stdout);
  } catch {
    // not JSON — handled below
  }
  if (body && body.ok === false) {
    return {
      ok: false,
      code: body.error?.code ?? `exit_${r.status}`,
      message: safe(body.error?.message ?? "orca reported an error"),
      data: body.error?.data,
    };
  }
  if (r.status !== 0) {
    const line = String(r.stderr || r.stdout || "").split("\n").find((l) => l.trim()) ?? "";
    return { ok: false, code: `exit_${r.status}`, message: safe(line || `orca exited ${r.status}`) };
  }
  if (!body) return { ok: false, code: "bad_json", message: "orca printed no JSON" };
  return { ok: true, result: body.result ?? body };
}

// One write, with the recovery rules of `orca skills get orca-linear` ("Unconfirmed Writes"):
//   linear_write_unconfirmed WITH error.data.writeId → retry exactly once, same arguments plus
//     that --write-id (explicit issue and parent ids stay as given; no --current swap);
//   WITHOUT a writeId → read back first (`landed()` → true | false | null = cannot tell), and
//     only re-run the original command when the change demonstrably did not land.
// A second failure sets `unconfirmed: true` — the caller stops and reports the uncertainty.
// Only these verbs take --write-id (see `orca linear <verb> --help`); for the rest a writeId in
// the error is ignored and the read-back rule applies.
const TAKES_WRITE_ID = /^linear (create|save-issue|comment add|attach)\b/;

export function orcaWrite(args, { input, landed, timeoutMs = 90_000 } = {}) {
  const first = orca(args, { input, timeoutMs });
  if (first.ok || first.code !== "linear_write_unconfirmed") return first;
  const writeId = first.data?.writeId;
  if (writeId && TAKES_WRITE_ID.test(args.slice(0, 3).join(" "))) {
    const again = orca([...args, "--write-id", String(writeId)], { input, timeoutMs });
    return again.ok ? { ...again, retried: true } : { ...again, unconfirmed: true };
  }
  const did = landed ? landed() : null;
  if (did === true) return { ok: true, result: null, readBack: true };
  if (did === false) {
    const again = orca(args, { input, timeoutMs });
    return again.ok ? { ...again, rerun: true } : { ...again, unconfirmed: true };
  }
  return { ...first, unconfirmed: true };
}

export const wsArgs = (cfg) => (cfg.linear.workspace ? ["--workspace", cfg.linear.workspace] : []);

// Issue rows come back as result.issues; tolerate a bare array or result.nodes.
export function issuesOf(result) {
  if (Array.isArray(result)) return result;
  if (Array.isArray(result?.issues)) return result.issues;
  if (Array.isArray(result?.nodes)) return result.nodes;
  return [];
}

// Exact (case-insensitive) match of a configured name against a team's real names, or null.
export function resolveName(names, wanted) {
  if (!wanted) return null;
  return names.find((n) => n.toLowerCase() === String(wanted).toLowerCase()) ?? null;
}

export const stateOf = (issue) => String(issue?.state?.name ?? issue?.state ?? "");
export const stateTypeOf = (issue) => String(issue?.state?.type ?? "");
export const isClosed = (issue) => ["completed", "canceled"].includes(stateTypeOf(issue));

// "[project] S-012: name" → { key: "S-012", name } when the title belongs to this repo.
export function parseTitle(title, project) {
  const prefix = `[${project}] `;
  const t = String(title ?? "");
  if (!t.startsWith(prefix)) return null;
  const m = /^((?:S|P)-\d+): ?(.*)$/s.exec(t.slice(prefix.length));
  return m ? { key: m[1], name: m[2] } : null;
}

export const titlePrefix = (project, key) => `[${project}] ${key}:`;

// ---------------------------------------------------------------- the cache

// .claude/orca/ is runtime scratch: gitignored by its own `*` rule, never committed. The
// cache is an optimisation and a safety net — NEVER the authority when creating an issue
// (a lookup by title prefix is). Losing it costs a few redundant reads, nothing else.
export const cacheDir = (root) => join(root, ".claude/orca");

export function ensureCacheDir(root) {
  const dir = cacheDir(root);
  mkdirSync(dir, { recursive: true });
  const ignore = join(dir, ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, "*\n");
  return dir;
}

export function readCache(root) {
  const c = readJson(join(cacheDir(root), "linear-map.json"), null);
  const base = { version: 1, team: "", project: "", issues: {}, escalations: {} };
  return c && typeof c === "object" ? { ...base, ...c } : base;
}

// The questions waiting on the human: the cache's escalations that carry a question. Records
// left by an older escalate.mjs (a posted comment, an assignment) have none and are not pending.
//   → [{ key, class, question, options, at }], oldest first
export function pendingEscalations(cache) {
  return Object.entries(cache?.escalations ?? {})
    .filter(([, e]) => e && typeof e.question === "string" && e.question !== "")
    .map(([key, e]) => ({ key, class: String(e.class ?? "other"), question: e.question, options: Array.isArray(e.options) ? e.options.map(String) : [], at: String(e.at ?? "") }))
    .sort((a, b) => a.at.localeCompare(b.at) || a.key.localeCompare(b.key));
}

export function writeCache(root, cache) {
  const dir = ensureCacheDir(root);
  const tmp = join(dir, `linear-map.json.${process.pid}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(cache, null, 2)}\n`);
  renameSync(tmp, join(dir, "linear-map.json"));
}

// Keep the log small: past 256 KB, keep the last 64 KB.
export function trimLog(root) {
  const f = join(cacheDir(root), "sync.log");
  try {
    if (statSync(f).size > 256 * 1024) {
      const text = readFileSync(f, "utf8");
      writeFileSync(f, text.slice(-64 * 1024));
    }
  } catch {
    // no log yet
  }
}

export function logLine(root, line) {
  try {
    ensureCacheDir(root);
    appendFileSync(join(cacheDir(root), "sync.log"), `${new Date().toISOString()} ${line}\n`);
  } catch {
    // logging must never matter
  }
}

// ---------------------------------------------------------------- the sync lock

const pidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};

// mkdir is the atomic acquire. Returns a release function, or null when another sync holds it
// (and leaves a .dirty marker so the holder runs once more before it lets go).
export function acquireLock(root, { staleMs = 10 * 60 * 1000 } = {}) {
  const dir = ensureCacheDir(root);
  const lock = join(dir, "sync.lock");
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      mkdirSync(lock);
      writeFileSync(join(lock, "owner"), `${process.pid} ${Date.now()}\n`);
      return () => rmSync(lock, { recursive: true, force: true });
    } catch {
      const owner = String(readFileSyncSafe(join(lock, "owner")) ?? "").trim().split(" ");
      const pid = Number(owner[0]);
      const at = Number(owner[1]);
      const stale = !(Number.isFinite(at) && Date.now() - at < staleMs) || (pid && !pidAlive(pid));
      if (!stale) {
        writeFileSync(join(dir, "sync.dirty"), `${Date.now()}\n`);
        return null;
      }
      rmSync(lock, { recursive: true, force: true });
    }
  }
  return null;
}

function readFileSyncSafe(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

export function takeDirty(root) {
  const f = join(cacheDir(root), "sync.dirty");
  if (!existsSync(f)) return false;
  rmSync(f, { force: true });
  return true;
}

// ---------------------------------------------------------------- argv

// parseFlags(argv, { bool: [...], value: [...] }) → { flags, rest }. Unknown flags throw.
export function parseFlags(argv, { bool = [], value = [] }) {
  const flags = {};
  const rest = [];
  // biome-ignore lint/style/useForOf: the loop consumes a flag's value with ++i
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      rest.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = a.slice(2, eq === -1 ? undefined : eq);
    if (bool.includes(name)) flags[name] = true;
    else if (value.includes(name)) {
      const v = eq === -1 ? argv[++i] : a.slice(eq + 1);
      if (v === undefined) throw new Error(`--${name} needs a value`);
      flags[name] = v;
    } else throw new Error(`unknown flag --${name}`);
  }
  return { flags, rest };
}

// Best-effort exit: ONE line on stderr, exit 0 — unless --strict, which exits `code`.
export function bail(message, { strict = false, code = 1, tag = "orca" } = {}) {
  console.error(`${tag}: ${message}`);
  process.exit(strict ? code : 0);
}

// Why an `orca` failure happened, as one human line.
export function describeFailure(r) {
  if (r.missing) return "the `orca` CLI is not on PATH — skipping (install Orca, or leave linear.team blank)";
  if (r.code === "linear_not_connected") return "Linear is not connected in Orca — skipping (orca linear connect)";
  if (r.code === "runtime_unavailable") return "the Orca app is not running — skipping";
  if (r.unconfirmed) return `Linear write unconfirmed (${r.code}) — stopped; check the issue before re-running`;
  return `orca failed: ${r.code}${r.message ? ` — ${r.message}` : ""}`;
}

// ---------------------------------------------------------------- provider usage

// Orca tracks provider usage: `orca account list --json` → result.rateLimits.<key>, each
//   { provider, status: "ok"|"unavailable"|"error", error, updatedAt (epoch ms),
//     session: {usedPercent, windowMinutes, resetsAt (epoch ms), resetDescription} | null,
//     weekly:  {…same…} | null }
// Gemini is reached through the Antigravity `agy` CLI, so its budget is the `antigravity` entry
// (whose `buckets` split "Gemini Models" from "Claude and GPT models"); a separate `gemini`
// entry exists but reports status "unavailable" on hosts that only use agy. The first usable
// entry in `keys` wins.
export const USAGE_PROVIDERS = { claude: { keys: ["claude"] }, gemini: { keys: ["antigravity", "gemini"] } };

// Epoch seconds or milliseconds → ms, or null.
const toMs = (t) => {
  if (typeof t !== "number" || !Number.isFinite(t) || t <= 0) return null;
  return t < 1e11 ? t * 1000 : t;
};

// One window → { usedPercent, windowMinutes, resetsAtMs } | null (missing, null or malformed).
function usageWindow(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.usedPercent !== "number" || !Number.isFinite(raw.usedPercent) || raw.usedPercent < 0) return null;
  const wm = typeof raw.windowMinutes === "number" && Number.isFinite(raw.windowMinutes) ? raw.windowMinutes : null;
  return { usedPercent: raw.usedPercent, windowMinutes: wm, resetsAtMs: toMs(raw.resetsAt) };
}

// Antigravity reports Gemini and non-Gemini models in separate buckets. When "gemini…" buckets
// are present they are the Gemini budget: the shortest window is the session, the longest the
// weekly. Otherwise the entry's own session/weekly stand.
function entryWindows(provider, entry) {
  if (provider === "gemini" && Array.isArray(entry.buckets)) {
    const own = entry.buckets
      .filter((b) => /^gemini/i.test(String(b?.id ?? b?.name ?? "")))
      .map((b) => usageWindow(b))
      .filter((w) => w && w.windowMinutes !== null)
      .sort((a, b) => a.windowMinutes - b.windowMinutes);
    if (own.length) {
      const short = own[0];
      const long = own[own.length - 1];
      return { session: short, weekly: long === short ? null : long };
    }
  }
  return { session: usageWindow(entry.session), weekly: usageWindow(entry.weekly) };
}

const minutesAgo = (ms, now) => Math.max(0, Math.round((now - ms) / 60_000));

// A verdict for one provider from `rateLimits`. Never throws; anything unreadable is "unknown"
// and `reason` says why. A window whose reset time has passed is ignored: its percentage
// describes the window before it rolled over.
//   → { provider, verdict: ok|low|exhausted|unknown, source, reason?, updatedAt, ageMinutes,
//       session, weekly, binding }   (session/weekly/binding: { usedPercent, windowMinutes,
//       resetsAt (ISO|null), expired? } | null; binding = the window that decided low/exhausted)
export function usageVerdict(provider, rateLimits, thresholds, now = Date.now()) {
  const unknown = (reason, extra = {}) => ({ provider, verdict: "unknown", source: null, reason, updatedAt: null, ageMinutes: null, session: null, weekly: null, binding: null, ...extra });
  try {
    const keys = USAGE_PROVIDERS[provider]?.keys;
    if (!keys) return unknown(`no usage mapping for provider "${provider}"`);
    if (!rateLimits || typeof rateLimits !== "object") return unknown("orca reported no rateLimits");
    const why = [];
    for (const key of keys) {
      const entry = rateLimits[key];
      if (!entry || typeof entry !== "object") {
        why.push(`${key}: no entry`);
        continue;
      }
      if (entry.status !== undefined && entry.status !== "ok") {
        why.push(`${key}: status ${safe(entry.status, 40)}`);
        continue;
      }
      if (entry.error) {
        why.push(`${key}: error ${safe(entry.error, 80)}`);
        continue;
      }
      const updated = toMs(entry.updatedAt);
      if (updated === null) {
        why.push(`${key}: no updatedAt`);
        continue;
      }
      const age = minutesAgo(updated, now);
      if (age > thresholds.maxAgeMinutes) {
        why.push(`${key}: stale (updated ${age}m ago, limit ${thresholds.maxAgeMinutes}m)`);
        continue;
      }
      const raw = entryWindows(provider, entry);
      const shape = (w) => (w ? { usedPercent: w.usedPercent, windowMinutes: w.windowMinutes, resetsAt: w.resetsAtMs ? new Date(w.resetsAtMs).toISOString() : null, ...(w.resetsAtMs && w.resetsAtMs <= now ? { expired: true } : {}) } : null);
      const live = (w) => (w && !(w.resetsAtMs && w.resetsAtMs <= now) ? w : null);
      const windows = [["session", raw.session], ["weekly", raw.weekly]].filter(([, w]) => live(w));
      const base = { provider, source: key, updatedAt: new Date(updated).toISOString(), ageMinutes: age, session: shape(raw.session), weekly: shape(raw.weekly) };
      if (windows.length === 0) {
        why.push(`${key}: no usable window`);
        continue;
      }
      const hit = (floor) => windows.filter(([, w]) => w.usedPercent >= floor);
      const exhausted = hit(thresholds.exhaustedPercent);
      const low = hit(thresholds.lowPercent);
      // The binding window: for exhausted, the one that resets last (the run cannot resume before it);
      // for low, the fullest one.
      const pick = (rows, byReset) => rows.slice().sort((a, b) => (byReset ? (b[1].resetsAtMs ?? 0) - (a[1].resetsAtMs ?? 0) : 0) || b[1].usedPercent - a[1].usedPercent)[0];
      const verdict = exhausted.length ? "exhausted" : low.length ? "low" : "ok";
      const bound = verdict === "exhausted" ? pick(exhausted, true) : verdict === "low" ? pick(low, false) : null;
      return { ...base, verdict, binding: bound ? { window: bound[0], ...shape(bound[1]) } : null };
    }
    return unknown(why.join("; ") || "no entry");
  } catch (e) {
    return unknown(`could not read usage (${safe(e?.message, 80)})`);
  }
}

// `orca account list` → { claude: verdict, gemini: verdict }. Never throws; a failed call makes
// every requested provider "unknown" with the failure as the reason.
export function usageReport(cfg, { providers = ["claude", "gemini"], now = Date.now(), timeoutMs = 15_000 } = {}) {
  try {
    const r = orca(["account", "list"], { timeoutMs });
    const out = {};
    for (const p of providers) {
      out[p] = r.ok
        ? usageVerdict(p, r.result?.rateLimits, cfg.usage, now)
        : { provider: p, verdict: "unknown", source: null, reason: r.missing ? "the `orca` CLI is not on PATH" : `orca account list failed: ${r.code}`, updatedAt: null, ageMinutes: null, session: null, weekly: null, binding: null };
    }
    return out;
  } catch (e) {
    const out = {};
    for (const p of providers) out[p] = { provider: p, verdict: "unknown", source: null, reason: `usage check failed (${safe(e?.message, 80)})`, updatedAt: null, ageMinutes: null, session: null, weekly: null, binding: null };
    return out;
  }
}

const fmtIn = (ms) => {
  const m = Math.max(0, Math.round(ms / 60_000));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m % 60}m` : `${m}m`;
};

// "weekly 97% used, resets 2026-12-18T09:00Z (in 2d 3h)" — one window.
export function describeWindow(name, w, now = Date.now()) {
  if (!w) return `${name} n/a`;
  const at = w.resetsAt ? Date.parse(w.resetsAt) : Number.NaN;
  const reset = Number.isFinite(at) ? (at > now ? `resets ${w.resetsAt.slice(0, 16)}Z (in ${fmtIn(at - now)})` : `reset ${w.resetsAt.slice(0, 16)}Z passed`) : "reset time unknown";
  return `${name} ${Math.round(w.usedPercent)}% used, ${reset}`;
}
