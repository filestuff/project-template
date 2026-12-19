// Shared plumbing for wave.mjs: running the lifecycle scripts, reading the ledger state
// (sprint frontmatter, git, the wave's ledger directory), and the step runner every
// subcommand uses. This file decides nothing about the protocol; docs/sprints/ORCHESTRATION.md and its reference files do.
// It also holds no locking, merging, claims or frontmatter logic: those stay in the scripts.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readSprintFile } from "../frontmatter.mjs";
import { findSprint, listSprintFiles, repoRoot } from "../paths.mjs";

export const SD = join(dirname(fileURLToPath(import.meta.url)), "..");
export const MAIN = process.env.SPRINT_MAIN_BRANCH || "main";
export const CLI = "node scripts/sprint/wave.mjs";
export const MAX_LINES = 30;

/** A mistake in how the command was called, not a failed step. */
export class Usage extends Error {}

let rootMemo;
export const root = () => {
  rootMemo ??= repoRoot();
  return rootMemo;
};

export function sh(cmd, args = [], opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd ?? root(),
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    env: process.env,
    stdio: opts.stdio,
  });
  const out = r.stdout ?? "";
  const err = r.stderr ?? "";
  return { rc: r.status ?? 1, out, err, all: `${out}${err}`.trim() };
}

export const git = (args, cwd) => sh("git", ["-C", cwd ?? root(), ...args]);

/** Run a sibling script by file name: `.sh` under bash, `.mjs` under node. */
export function script(name, args = [], opts = {}) {
  return name.endsWith(".mjs") ? sh("node", [join(SD, name), ...args], opts) : sh("bash", [join(SD, name), ...args], opts);
}

export const tail = (text, n = 8) => String(text ?? "").trim().split("\n").slice(-n).join("\n");

// ------------------------------------------------------------------ sprint state

let sprintCache;
/** Call after anything that moves a sprint file: the next read sees the new state. */
export const refreshSprints = () => {
  sprintCache = undefined;
};
const sprintAt = (f) => ({ state: f.state, dir: f.dir, ...readSprintFile(f.file) });
/** backlog + in-progress sprints with their frontmatter (done sprints are never read in bulk). */
export const activeSprints = () => {
  sprintCache ??= listSprintFiles(root()).filter((f) => f.state === "backlog" || f.state === "in-progress").map(sprintAt);
  return sprintCache;
};
/** One sprint in any state (a done one is read on demand), or null. */
export function sprintById(id) {
  const live = activeSprints().find((s) => s.sprint === id);
  if (live) return live;
  const f = findSprint(root(), id);
  return f ? sprintAt(f) : null;
}
/** The wave's roster: reserved or started sprints, plus members already landed (named in its ledger). */
export function sprintsOf(wave) {
  const list = activeSprints().filter((s) => s.wave === wave);
  for (const id of readProgress(wave).keys()) {
    if (list.some((s) => s.sprint === id)) continue;
    const s = sprintById(id);
    if (s?.state === "done" && s.wave === wave) list.push(s);
  }
  return list;
}
export const byId = (list, id) => list.find((s) => s.sprint === id);
export const baseName = (s) => s.name.replace(/\.md$/, "");
export const relPath = (p) => (p.startsWith(`${root()}/`) ? p.slice(root().length + 1) : p);

/** Another session's work is live: an in-flight sprint or a reservation that is not this wave's. */
export const otherWaveLive = (wave) =>
  activeSprints().some((s) => (s.state === "in-progress" && s.wave !== wave) || (s.state === "backlog" && s.wave && s.wave !== wave));

// ------------------------------------------------------------------ git state

export function worktrees() {
  const list = [];
  let cur = null;
  for (const line of git(["worktree", "list", "--porcelain"]).out.split("\n")) {
    if (line.startsWith("worktree ")) {
      cur = { path: line.slice(9), branch: "" };
      list.push(cur);
    } else if (line.startsWith("branch ") && cur) cur.branch = line.slice(7).replace(/^refs\/heads\//, "");
  }
  return list;
}
export const worktreeOf = (branch) => worktrees().find((w) => w.branch === branch)?.path ?? null;
export const branchExists = (b) => git(["rev-parse", "--verify", "-q", `refs/heads/${b}`]).rc === 0;
export const headSha = (ref = MAIN) => git(["rev-parse", ref]).out.trim();
export const isAncestor = (a, b) => git(["merge-base", "--is-ancestor", a, b]).rc === 0;

export function reservationSha(wave) {
  return git(["log", MAIN, "--fixed-strings", `--grep=sprint: reserve wave ${wave} `, "--format=%H", "-n1"]).out.trim() || null;
}
export function preWaveSha(wave) {
  const sha = reservationSha(wave);
  if (!sha) return null;
  return /^pre_wave_sha: (\S+)/m.exec(git(["show", "-s", "--format=%B", sha]).out)?.[1] ?? null;
}
export const waveStartIso = (wave) => {
  const sha = reservationSha(wave);
  return sha ? git(["show", "-s", "--format=%cI", sha]).out.trim() : null;
};

// ------------------------------------------------------------------ the ledger directory

export const ledgerRoot = () => join(root(), ".claude/sprint-orchestration");
export const ledgerDir = (wave) => join(ledgerRoot(), wave);
export const isTrain = (wave) => existsSync(join(ledgerDir(wave), "train-progress.md"));
export const planPath = (wave) => join(ledgerDir(wave), isTrain(wave) ? "train-plan.md" : "wave-plan.md");
export const progressPath = (wave) => join(ledgerDir(wave), isTrain(wave) ? "train-progress.md" : "wave-progress.md");
export const readIf = (p) => (existsSync(p) ? readFileSync(p, "utf8") : "");
export const planField = (wave, key) => new RegExp(`^${key}: *(.*)$`, "m").exec(readIf(planPath(wave)))?.[1]?.trim() || null;

export function ensureLedgerRoot() {
  mkdirSync(ledgerRoot(), { recursive: true });
  const ig = join(ledgerRoot(), ".gitignore");
  if (!existsSync(ig)) writeFileSync(ig, "*\n");
}

const ledgerWaves = () => (existsSync(ledgerRoot()) ? readdirSync(ledgerRoot()).filter((n) => /^W-\d{8}-[0-9a-f]{4}$/.test(n)) : []);
const isClosed = (wave) => /^closed: /m.test(readIf(planPath(wave)));

/**
 * Waves with a reservation on main that nobody has closed: those holding backlog / in-progress
 * members, and those this driver opened (`opened:` in the plan file) whose `close` has not run yet.
 * A ledger written by hand in an earlier wave has no `opened:` and never counts.
 */
export function liveWaves() {
  const ids = new Set(activeSprints().filter((s) => s.wave && (s.state === "backlog" || s.state === "in-progress")).map((s) => s.wave));
  for (const w of ledgerWaves()) if (!isClosed(w) && /^opened: /m.test(readIf(planPath(w))) && reservationSha(w)) ids.add(w);
  return [...ids].sort();
}

export function pickWave(flags) {
  if (flags.wave) {
    if (!/^W-\d{8}-[0-9a-f]{4}$/.test(flags.wave)) throw new Usage(`--wave ${flags.wave} is not a wave id (W-<8 digits>-<4 hex>)`);
    return flags.wave;
  }
  const live = liveWaves();
  if (live.length === 1) return live[0];
  if (live.length === 0) throw new Usage(`no active wave here — start one with: ${CLI} open`);
  throw new Usage(`several waves are active (${live.join(", ")}) — pass --wave W-<id>`);
}

// wave-progress.md: one line per sprint — the document's "Durable progress ledger" format:
//   S-NNN | planned(date) | decisions: … | reserved|started | worktree=… | status=… | runs=n | admitted(…)
const segOf = (segs, prefix) => segs.findIndex((s) => s.startsWith(prefix));
export function progressLine(id, v = {}) {
  return [id, `planned(${v.planned ?? "none"})`, "decisions: none", v.phase ?? "reserved", `worktree=${v.worktree ?? "-"}`, `status=${v.status ?? "reserved"}`, "runs=0", `admitted(${v.admitted ?? "initial"})`].join(" | ");
}
export function readProgress(wave) {
  const map = new Map();
  for (const line of readIf(progressPath(wave)).split("\n")) {
    const id = /^(S-\d+) \|/.exec(line)?.[1];
    if (!id) continue;
    const segs = line.split(" | ");
    const get = (p) => segs.find((s) => s.startsWith(p))?.slice(p.length) ?? "";
    map.set(id, { status: get("status="), worktree: get("worktree="), runs: Number(get("runs=") || 0), tier: get("tier="), line });
  }
  return map;
}
/** patch: { planned, phase, worktree, status, runs, tier } — only the segments named are rewritten. */
export function patchProgress(wave, id, patch) {
  const file = progressPath(wave);
  const lines = readIf(file).split("\n");
  const at = lines.findIndex((l) => l.startsWith(`${id} |`));
  if (at === -1) {
    // admitted by hand (reserve-wave.sh --add): the ledger line did not exist yet
    const s = sprintById(id);
    if (!s || s.wave !== wave) return false;
    addProgressLine(wave, progressLine(id, { planned: s.plan_date ?? "none", admitted: "later" }));
    return patchProgress(wave, id, patch);
  }
  const segs = lines[at].split(" | ");
  const set = (prefix, text) => {
    const i = segOf(segs, prefix);
    if (i === -1) segs.push(text);
    else segs[i] = text;
  };
  if (patch.planned !== undefined) {
    const i = segOf(segs, "planned(");
    if (i === -1) segs.splice(1, 0, `planned(${patch.planned})`);
    else segs[i] = `planned(${patch.planned})`;
  }
  if (patch.phase) {
    const i = segs.findIndex((s) => s === "reserved" || s === "started");
    if (i === -1) segs.splice(3, 0, patch.phase);
    else segs[i] = patch.phase;
  }
  for (const [key, field] of [["worktree", "worktree="], ["status", "status="], ["runs", "runs="], ["tier", "tier="]]) {
    if (patch[key] !== undefined) set(field, `${field}${patch[key]}`);
  }
  lines[at] = segs.join(" | ");
  writeFileSync(file, lines.join("\n"));
  return true;
}
export function addProgressLine(wave, line) {
  const file = progressPath(wave);
  const id = line.split(" | ")[0];
  if (readProgress(wave).has(id)) return;
  const text = readIf(file);
  appendFileSync(file, `${text && !text.endsWith("\n") ? "\n" : ""}${line}\n`);
}

// ------------------------------------------------------------------ install mode

/** Install mode: worktree-links.json links nothing, so each worktree installs its own dependencies. */
export function installMode() {
  const file = process.env.WORKTREE_LINKS_FILE || join(SD, "worktree-links.json");
  if (!existsSync(file)) return true;
  try {
    return (JSON.parse(readFileSync(file, "utf8")).links ?? []).length === 0;
  } catch {
    return true;
  }
}

// ------------------------------------------------------------------ small readers

export function openQuestions(file) {
  const body = readIf(file);
  const at = body.search(/^## Open Questions/m);
  if (at === -1) return 0;
  const rest = body.slice(at + 1);
  const end = rest.search(/^## /m);
  return (rest.slice(0, end === -1 ? undefined : end).match(/^\s*- \[ \]/gm) ?? []).length;
}

export const flowArgs = (wave, s, worktree) => ({
  waveId: wave,
  repoRoot: root(),
  ledgerDir: `${ledgerDir(wave)}/`,
  mode: "wave",
  autonomy: planField(wave, "autonomy") ?? "gated",
  // `kind: spike` selects the single spike review lens; omitted for every other sprint.
  sprint: { id: s.sprint, worktree, risk: s.risk ?? "low", tier: s.tier ?? "standard", ...(s.kind === "spike" ? { kind: "spike" } : {}) },
});

// ------------------------------------------------------------------ output + step runner

export function newOut(command, wave = null) {
  return { command, wave, lines: [], steps: [], stop: null, failed: null, next: null, data: {} };
}

/**
 * Run steps in order, stopping at the first that fails. A step is
 *   { name, cmd: string | () => string, done?: () => bool, run: () => {ok, rc, all} }
 * `done` is read from state, so a re-run after a partial run skips what already happened.
 * Dry-run never calls `run`.
 */
export function execSteps(out, steps, { dry, resume }) {
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    const cmd = typeof s.cmd === "function" ? s.cmd() : s.cmd;
    const done = s.done ? s.done() : false;
    if (dry) {
      out.steps.push({ name: s.name, status: done ? "done" : "would-run", cmd });
      continue;
    }
    if (done) {
      out.steps.push({ name: s.name, status: "skipped" });
      continue;
    }
    const r = s.run();
    refreshSprints();
    if (r.ok === false) {
      out.steps.push({ name: s.name, status: "failed", cmd });
      out.failed = { step: i + 1, of: steps.length, name: s.name, cmd, rc: r.rc ?? 1, message: tail(r.all ?? r.message ?? ""), resume: resume() };
      return false;
    }
    out.steps.push({ name: s.name, status: "ok" });
  }
  return true;
}

export const stopFor = (out, reason, next) => {
  out.stop = { reason, next };
  return out;
};

export function resumeCommand(sub, argv, wave) {
  const args = argv.filter((a) => a !== "--dry-run");
  if (wave && !args.includes("--wave")) args.push("--wave", wave);
  return `${CLI} ${sub} ${args.map((a) => (/^[\w./@:,=+-]+$/.test(a) ? a : JSON.stringify(a))).join(" ")}`.trim();
}

function capLines(lines) {
  if (lines.length <= MAX_LINES) return lines;
  return [...lines.slice(0, MAX_LINES - 2), `… ${lines.length - (MAX_LINES - 2)} more line(s) — rerun with --json for all`, lines.at(-1)];
}

export function render(out, flags) {
  const exit = out.failed ? 1 : out.stop ? 3 : 0;
  if (flags.json) {
    const { lines: _lines, uncapped: _uncapped, ...rest } = out;
    return { text: JSON.stringify({ ok: exit === 0, exit, ...rest }, null, 2), exit };
  }
  const lines = [...out.lines];
  if (flags["dry-run"]) {
    lines.push("dry-run — nothing was run:");
    for (const s of out.steps) lines.push(`  [${s.status === "done" ? "done" : "run "}] ${s.name}${s.cmd && s.status !== "done" ? ` — ${s.cmd}` : ""}`);
  }
  if (out.failed) {
    const f = out.failed;
    lines.push(`FAILED step ${f.step}/${f.of}: ${f.name} (exit ${f.rc}) — ${f.cmd}`, ...f.message.split("\n").map((l) => `  ${l}`), `resume: ${f.resume}`);
  } else if (out.stop) {
    lines.push(`STOP — ${out.stop.reason}`);
    if (out.stop.next) lines.push(`then: ${out.stop.next}`);
  } else if (out.next) lines.push(`next: ${out.next}`);
  return { text: (out.uncapped ? lines : capLines(lines)).join("\n"), exit };
}
