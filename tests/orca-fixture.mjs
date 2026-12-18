// Shared scaffolding for tests/test-orca-*.mjs (not itself a test — run.sh only runs
// test-*.mjs): a scratch git repo with the orca tier's scripts installed, plus the fake
// `orca` executable (tests/fake-orca.mjs) on a private PATH. Nothing here touches a real
// Orca or Linear.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const cleanups = [];
process.on("exit", () => {
  for (const d of cleanups) rmSync(d, { recursive: true, force: true });
});

export function harness(name) {
  let failed = 0;
  const check = (c, m) => {
    if (!c) {
      failed++;
      console.error(`FAIL ${m}`);
    }
  };
  const done = () => {
    if (failed) {
      console.error(`${name}: ${failed} check(s) failed`);
      process.exit(1);
    }
    console.log(`${name}: all checks passed`);
  };
  return { check, done };
}

const write = (root, rel, body) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
};
const copy = (from, root, rel) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  copyFileSync(join(REPO, from), join(root, rel));
};
export const git = (dir, ...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

export const sprintFile = ({ id, goal = "Do the thing", plan = null, proposal = null, stage = null, dependsOn = [], touches = ["src/a.js"], points = 3, status = "backlog", name = "Do the thing" }) => `---
sprint: ${id}
status: ${status}
goal: ${goal}
short: ${name}
tasks: null
proposal: ${proposal ?? "null"}
stage: ${stage ?? "null"}
depends_on: [${dependsOn.join(", ")}]
blocks: []
tags: []
story_points: ${points}
risk: low
tier: standard
plan_date: ${plan ?? "null"}
start_date: null
end_date: null
summary: null
touches:
${touches.map((t) => `  - ${t}`).join("\n")}
---

# ${id}: ${name}

## Context
`;

export const proposalFile = ({ num, status = "active", title = "A proposal" }) => `---
status: ${status}
rigor: light
created: 2026-12-01
closed:
status_note:
supersedes: []
superseded_by:
blocked_by: []
---

# Proposal ${num}: ${title}
`;

// The `result.rateLimits` of `orca account list`, in the shape real Orca returns (field names
// confirmed against `orca account list --json`): one entry per provider key, each with
// status / error / updatedAt (epoch ms) / session / weekly ({ usedPercent, windowMinutes,
// resetsAt (epoch ms), resetDescription }). `claude` and `gemini` (served by the `antigravity`
// entry, as on a real host) take { session, weekly, ageMinutes?, status?, error?, resetInMinutes? }
// — a number is a usedPercent; `null` omits that window; `false` leaves the provider's entry out.
// Every other provider is "unavailable", as on a host that does not use it.
export function usageLimits({ claude = { session: 10, weekly: 5 }, gemini = { session: 10, weekly: 5 }, now = Date.now() } = {}) {
  const entry = (provider, spec) => {
    const win = (used, minutes, resetMin) => (used === null || used === undefined ? null : { usedPercent: used, windowMinutes: minutes, resetsAt: now + resetMin * 60_000, resetDescription: "soon" });
    return {
      provider,
      session: win(spec.session, 300, spec.sessionResetMinutes ?? 180),
      weekly: win(spec.weekly, 10080, spec.weeklyResetMinutes ?? 3000),
      updatedAt: now - (spec.ageMinutes ?? 1) * 60_000,
      error: spec.error ?? null,
      status: spec.status ?? "ok",
    };
  };
  const out = {
    codex: { provider: "codex", session: null, weekly: null, updatedAt: now, error: "Codex not signed in", status: "unavailable" },
    gemini: { provider: "gemini", session: null, weekly: null, updatedAt: now, error: null, status: "unavailable" },
  };
  if (claude !== false) out.claude = entry("claude", claude);
  if (gemini !== false) out.antigravity = entry("antigravity", gemini);
  return out;
}

// opts: { team, project, threshold, full: install claims/lock for ready-check }
export function makeRepo({ team = "ENG", project = "demo", threshold = 200, withFull = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "orca-test-")));
  cleanups.push(root);
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  git(root, "config", "user.email", "t@example.com");
  git(root, "config", "user.name", "t");
  for (const f of ["orca-lib", "linear-sync", "escalate", "ready-check", "usage", "register", "status", "now"]) copy(`orca-overlay/scripts/orca/${f}.mjs`, root, `scripts/orca/${f}.mjs`);
  copy("orca-overlay/scripts/hooks/orca-sync.mjs", root, "scripts/hooks/orca-sync.mjs");
  copy("lite/scripts/sprint/paths.mjs", root, "scripts/sprint/paths.mjs");
  copy("full-overlay/scripts/sprint/frontmatter.mjs", root, "scripts/sprint/frontmatter.mjs");
  if (withFull) {
    copy("full-overlay/scripts/sprint/claims.mjs", root, "scripts/sprint/claims.mjs");
    copy("full-overlay/scripts/sprint/claims-tokens.json", root, "scripts/sprint/claims-tokens.json");
    copy("full-overlay/scripts/sprint/lock.sh", root, "scripts/sprint/lock.sh");
    chmodSync(join(root, "scripts/sprint/lock.sh"), 0o755);
  }
  const cfg = JSON.parse(readFileSync(join(REPO, "orca-overlay/scripts/orca/config.json"), "utf8"));
  cfg.linear.team = team;
  cfg.linear.project = project;
  cfg.linear.issueWarnThreshold = threshold;
  write(root, "scripts/orca/config.json", `${JSON.stringify(cfg, null, 2)}\n`);
  copy("orca-overlay/scripts/orca/worktree-setup.sh", root, "scripts/orca/worktree-setup.sh");
  for (const d of ["backlog", "in-progress", "done/0000-0099", "rejected"]) write(root, `docs/sprints/${d}/.gitkeep`, "");
  write(root, "docs/proposals/.gitkeep", "");

  const bin = join(root, "..", `${root.split("/").pop()}-bin`);
  mkdirSync(bin, { recursive: true });
  cleanups.push(bin);
  copyFileSync(join(REPO, "tests/fake-orca.mjs"), join(bin, "orca"));
  chmodSync(join(bin, "orca"), 0o755);
  const stateFile = join(bin, "state.json");
  const logFile = join(bin, "log.jsonl");
  const initial = { issues: [], comments: [], labels: ["repo:demo", "needs-you"], faults: [], connected: true, nextNum: 1 };
  writeFileSync(stateFile, JSON.stringify(initial));
  writeFileSync(logFile, "");

  const env = (extra = {}) => ({ ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_ORCA_STATE: stateFile, FAKE_ORCA_LOG: logFile, SPRINT_ROOT: "", SPRINT_MAIN_BRANCH: "", ORCA_BIN: "", ...extra });
  const r = {
    root,
    bin,
    env,
    write: (rel, body) => write(root, rel, body),
    read: (rel) => readFileSync(join(root, rel), "utf8"),
    commit: (msg = "c") => {
      git(root, "add", "-A");
      git(root, "commit", "-q", "-m", msg, "--allow-empty");
    },
    state: () => JSON.parse(readFileSync(stateFile, "utf8")),
    setState: (patch) => writeFileSync(stateFile, JSON.stringify({ ...r.state(), ...patch })),
    calls: () => readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)),
    clearLog: () => writeFileSync(logFile, ""),
    // calls whose argv starts with the given words, e.g. called("linear", "create")
    called: (...words) => r.calls().filter((c) => words.every((w, i) => c.argv[i] === w)),
    script: (name, args = [], { extraEnv = {}, input, cwd = root } = {}) => {
      const res = spawnSync(process.execPath, [join(root, name), ...args], { cwd, env: env(extraEnv), encoding: "utf8", input, timeout: 60_000 });
      return { code: res.status, out: res.stdout, err: res.stderr };
    },
    sync: (args = [], opts) => r.script("scripts/orca/linear-sync.mjs", ["sync", ...args], opts),
    issue: (titlePart) => r.state().issues.find((i) => i.title.includes(titlePart)),
  };
  return r;
}
