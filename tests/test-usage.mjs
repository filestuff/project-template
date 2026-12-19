#!/usr/bin/env node
// scripts/sprint/usage.mjs: tokens by agent role from Claude Code's session transcripts.
// The transcripts are fixtures under a temp "projects" directory (--transcripts-root / the env override).
// Pins: the slug rule; which directories belong to a repo (its own and its worktrees', never another's);
// role from the top-level file (main session) or agent-*.meta.json; a call counted once however many lines
// carry it (message.id + requestId; the copy with the most output wins); the four counts, median context,
// models; --since; --by-sprint from the agent label or the worktree; --json; no transcripts → says so, exit 0;
// and that no prompt, message or description text is ever printed.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO, "lite/scripts/sprint/usage.mjs");
const { slugOf } = await import(SCRIPT);
const tmp = mkdtempSync(join(tmpdir(), "usage-test-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
let failed = 0;
const check = (c, m) => {
  if (!c) {
    failed++;
    console.error(`FAIL ${m}`);
  }
};
const eq = (a, b, m) => check(JSON.stringify(a) === JSON.stringify(b), `${m}\n   got:      ${JSON.stringify(a)}\n   expected: ${JSON.stringify(b)}`);

const SECRET = "SECRET-PROMPT-TEXT-do-not-print";
const write = (path, body) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
};
const assistant = (id, req, usage, { model = "claude-opus-5-5", ts = "2026-12-10T10:00:00Z", text = SECRET } = {}) =>
  `${JSON.stringify({ type: "assistant", requestId: req, timestamp: ts, message: { id, model, role: "assistant", content: [{ type: "text", text }], usage: { output_tokens: 0, ...usage } } })}\n`;
const user = () => `${JSON.stringify({ type: "user", timestamp: "2026-12-10T10:00:00Z", message: { role: "user", content: SECRET } })}\n`;
const use = (input, write_, read, output) => ({ input_tokens: input, cache_creation_input_tokens: write_, cache_read_input_tokens: read, output_tokens: output });

const ROOT = "/tmp/my repo_x.y/app"; // spaces, underscore and dots: every non-alphanumeric becomes "-"
const SLUG = "-tmp-my-repo-x-y-app";
eq(slugOf(ROOT), SLUG, "the slug is the absolute path with every non-alphanumeric character replaced by -");
eq(slugOf("/Users/a_b/.c"), "-Users-a-b--c", "…so /_. each become one dash");

const base = join(tmp, "projects");
const proj = join(base, SLUG);
// main session: three distinct calls, one of them written as three transcript lines (same ids, growing output)
write(
  join(proj, "sess1.jsonl"),
  user() +
    assistant("m1", "r1", use(10, 1000, 4000, 50)) +
    assistant("m2", "r2", use(20, 0, 6000, 70), { model: "claude-sonnet-5-5" }) +
    assistant("m3", "r3", use(5, 500, 2000, 10), { ts: "2026-12-12T10:00:00Z" }) +
    assistant("m3", "r3", use(5, 500, 2000, 30), { ts: "2026-12-12T10:00:00Z" }) +
    assistant("m3", "r3", use(5, 500, 2000, 20), { ts: "2026-12-12T10:00:00Z" }) +
    "not json at all\n" +
    `${JSON.stringify({ type: "assistant", message: { id: "m9", usage: "garbage" } })}\n`,
);
// subagents: two verifiers (one nested under a workflow dir), a reviewer, an agent with no meta
const sub = (rel, meta, body) => {
  write(join(proj, "sess1/subagents", rel), body);
  if (meta) write(join(proj, "sess1/subagents", rel.replace(/\.jsonl$/, ".meta.json")), JSON.stringify(meta));
};
sub("agent-v1.jsonl", { agentType: "finding-verifier", description: `verify:S-015#6 ${SECRET}` }, assistant("v1", "q1", use(2, 3000, 1000, 100), { model: "claude-sonnet-5-5" }));
sub(
  "workflows/wf1/agent-v2.jsonl",
  { agentType: "finding-verifier", description: "verify:S-016#batch1" },
  assistant("v2", "q2", use(2, 5000, 1000, 200), { model: "claude-sonnet-5-5" }) + assistant("v3", "q3", use(2, 0, 9000, 50), { model: "claude-sonnet-5-5" }),
);
sub("agent-r1.jsonl", { agentType: "reviewer", description: "review:S-015:review" }, assistant("rv1", "p1", use(100, 20000, 0, 900), { model: "claude-opus-5-5" }));
sub("agent-x.jsonl", null, assistant("x1", "p9", use(1, 10, 10, 1)));
write(join(proj, "sess1/subagents/agent-nothing.jsonl"), "no usage in here\n"); // counts no run
// a worktree session of the same repo: its sprint comes from the directory name
write(join(base, `${SLUG}--claude-worktrees-S-020-thing`, "sess2.jsonl"), assistant("w1", "t1", use(7, 700, 7000, 70), { ts: "2026-12-11T10:00:00Z" }));
write(join(base, `${SLUG}--claude-worktrees-S-020-thing/sess2/subagents/agent-e1.jsonl`), assistant("e1", "t2", use(3, 300, 3000, 30), { ts: "2026-12-11T10:00:00Z" }));
write(join(base, `${SLUG}--claude-worktrees-S-020-thing/sess2/subagents/agent-e1.meta.json`), JSON.stringify({ agentType: "sprint-executor", description: "exec:S-020" }));
// another repo whose path merely starts the same way must not be read
write(join(base, `${SLUG}-other`, "sess3.jsonl"), assistant("o1", "z1", use(999, 999, 999, 999)));
write(join(base, "-somewhere-else", "sess4.jsonl"), assistant("o2", "z2", use(999, 999, 999, 999)));

const run = (args, env = {}) => spawnSync("node", [SCRIPT, "--root", ROOT, "--transcripts-root", base, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
const json = (...args) => JSON.parse(run(["--json", ...args]).stdout);

let r = json();
eq(r.found, true, "transcripts are found for the repo");
eq(Object.keys(r.roles).sort(), ["finding-verifier", "main session", "reviewer", "sprint-executor", "subagent (no meta)"], "roles: main session, then each agentType; an agent with no meta is named as such; the other repos' files are not read");
eq(r.transcripts, 8, "eight transcript files belong to the repo (its own and its worktree's), not the lookalike directories");
const main = r.roles["main session"];
eq([main.runs, main.calls], [2, 4], "main session: two files (the repo's and its worktree's); m3 written as three lines is one call; the garbage lines are skipped");
eq([main.input, main.cache_write, main.cache_read, main.output], [42, 2200, 19000, 220], "main session: the four counts (of the three m3 copies the one with the most output wins)");
eq(main.median_context, 5515, "main session: median context per call is input + cache write + cache read (median of 2505, 5010, 6020, 7707)");
eq(main.models, { "claude-opus-5-5": 3, "claude-sonnet-5-5": 1 }, "main session: models used, with call counts");
const fv = r.roles["finding-verifier"];
eq([fv.runs, fv.calls, fv.input, fv.cache_write, fv.cache_read, fv.output], [2, 3, 6, 8000, 11000, 350], "finding-verifier: two runs (one nested under workflows/), three calls");
eq([fv.median_context, fv.models], [6002, { "claude-sonnet-5-5": 3 }], "finding-verifier: median context and models");
eq([r.roles.reviewer.runs, r.roles.reviewer.median_context, r.roles["subagent (no meta)"].calls], [1, 20100, 1], "reviewer and the no-meta agent are counted");
eq(Object.keys(r.roles)[0], "reviewer", "roles are sorted by tokens written (input + cache write + output), most first");

// --since: only calls at or after the date (m3, the worktree's two calls)
r = json("--since", "2026-12-11");
eq([r.roles["main session"].calls, r.roles["main session"].runs, r.roles["sprint-executor"].calls, Object.keys(r.roles).includes("finding-verifier")], [2, 2, 1, false], "--since drops earlier calls and the runs that made none");
r = json("--since", "2026-12-12");
eq([r.roles["main session"].calls, Object.keys(r.roles)], [1, ["main session"]], "--since 2026-12-12 keeps the one call from that day");
check(run(["--since", "12/12/2026"]).status === 2, "a malformed --since is a usage error");

// --by-sprint: the label names the sprint; a worktree's sessions take the worktree's; the rest have none
r = json("--by-sprint");
eq(Object.keys(r.sprints).sort(), ["(no sprint)", "S-015", "S-016", "S-020"], "by sprint: S-015 and S-016 from agent labels, S-020 from the worktree directory, the rest in (no sprint)");
eq([r.sprints["S-015"].calls, Object.keys(r.sprints["S-015"].roles).sort()], [2, ["finding-verifier", "reviewer"]], "S-015: its verifier and its reviewer");
eq([r.sprints["S-016"].calls, r.sprints["S-016"].roles["finding-verifier"].runs], [2, 1], "S-016: the verifier nested under workflows/");
eq([r.sprints["S-020"].calls, Object.keys(r.sprints["S-020"].roles).sort()], [2, ["main session", "sprint-executor"]], "S-020: the worktree's main session and its executor");
eq(r.sprints["(no sprint)"].roles["main session"].calls, 3, "the repo's own main session has no sprint");
eq(r.roles["main session"].calls, 4, "--by-sprint does not change the per-role totals");

// text output: a table, the roles, no prompt/message/description text, and nothing priced
const t = run(["--by-sprint"]);
check(t.status === 0 && /^role\s+runs\s+calls/m.test(t.stdout) && /finding-verifier/.test(t.stdout) && /main session/.test(t.stdout) && /^sprint\s+runs/m.test(t.stdout) && /^S-015\s/m.test(t.stdout), `text output has the role and sprint tables: ${t.stdout}`);
check(!/cost|\$|price/i.test(t.stdout), "the report does not price tokens");
for (const out of [t.stdout, t.stderr, run(["--json", "--by-sprint"]).stdout]) check(!out.includes("SECRET"), "no prompt, message or description text is ever printed");

// no transcripts: says so, exit 0 (text and json)
const none = spawnSync("node", [SCRIPT, "--root", "/tmp/never-used-here", "--transcripts-root", base], { encoding: "utf8" });
check(none.status === 0 && /no Claude Code session transcripts found/.test(none.stdout), `no transcripts → a plain sentence, exit 0: ${none.stdout}`);
const noneJson = spawnSync("node", [SCRIPT, "--root", "/tmp/never-used-here", "--transcripts-root", join(tmp, "missing"), "--json"], { encoding: "utf8" });
check(noneJson.status === 0 && JSON.parse(noneJson.stdout).found === false, "…and --json says found: false");
// a repo directory with no files in it is the same
mkdirSync(join(base, "-tmp-empty-repo"), { recursive: true });
check(spawnSync("node", [SCRIPT, "--root", "/tmp/empty-repo", "--transcripts-root", base], { encoding: "utf8" }).status === 0, "an empty transcript directory exits 0 too");

// the transcripts root can come from the environment (and CLAUDE_CONFIG_DIR is honoured last)
const viaEnv = spawnSync("node", [SCRIPT, "--root", ROOT, "--json"], { encoding: "utf8", env: { ...process.env, SPRINT_USAGE_TRANSCRIPTS_ROOT: base } });
eq(JSON.parse(viaEnv.stdout).roles["main session"].calls, 4, "SPRINT_USAGE_TRANSCRIPTS_ROOT overrides the transcripts root");
mkdirSync(join(tmp, "cfg"), { recursive: true });
symlinkLike(join(tmp, "cfg/projects"), base);
const viaCfg = spawnSync("node", [SCRIPT, "--root", ROOT, "--json"], { encoding: "utf8", env: { ...process.env, SPRINT_USAGE_TRANSCRIPTS_ROOT: "", CLAUDE_CONFIG_DIR: join(tmp, "cfg") } });
eq(JSON.parse(viaCfg.stdout).found, true, "CLAUDE_CONFIG_DIR/projects is the default base");

function symlinkLike(link, target) {
  symlinkSync(target, link);
}

if (failed) {
  console.error(`test-usage: ${failed} check(s) failed`);
  process.exit(1);
}
console.log("test-usage: all checks passed");
