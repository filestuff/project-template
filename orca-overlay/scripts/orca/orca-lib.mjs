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
    needsYouLabel: "needs-you",
    setEstimate: false,
    issueWarnThreshold: 200,
  },
  notify: { orcaUnread: true, linearComment: true },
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

// scripts/orca/config.json merged over DEFAULTS. `enabled` = a Linear team is configured.
export function loadConfig(root) {
  const path = join(root, "scripts/orca/config.json");
  const raw = readJson(path, null);
  const cfg = {
    linear: { ...DEFAULTS.linear, ...(raw?.linear ?? {}) },
    notify: { ...DEFAULTS.notify, ...(raw?.notify ?? {}) },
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
