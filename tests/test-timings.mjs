#!/usr/bin/env node
// scripts/sprint/timings.mjs (v1.28.0): phase stamps kept OUTSIDE the tracked tree, folded into
// the sprint file once at land, summarised by `report`. Pins: the phase arithmetic; that stamping
// never dirties a checkout or conflicts across parallel sprint branches; that old sprint files
// with no timings are never an error anywhere (report, ledger, close-check, plan-check); that
// stamping fails open; that the bucketed done/ layout is read.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { summarize } from "../lite/scripts/sprint/timings/fold.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const SPRINT = join(REPO, "lite/scripts/sprint");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "timings-")));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
let failed = 0;
const check = (c, m) => {
  if (!c) {
    failed++;
    console.error(`FAIL ${m}`);
  }
};
const git = (dir, ...a) => execFileSync("git", ["-C", dir, "-c", "user.email=t@t", "-c", "user.name=t", ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const write = (root, rel, body) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
};
const node = (cwd, script, ...args) => spawnSync("node", [join(cwd, "scripts/sprint", script), ...args], { cwd, encoding: "utf8" });

// ---------------------------------------------------------------- the arithmetic
const at = (s) => new Date(Date.UTC(2026, 11, 1, 0, 0, s)).toISOString();
const ev = (mark, s, extra = {}) => ({ mark, at: at(s), ...extra });
const full = summarize([ev("start", 0), ev("gate", 90, { kind: "scoped", s: 5 }), ev("execute", 600), ev("gate", 650, { kind: "full", s: 40 }), ev("close", 720), ev("fix", 1020), ev("fix", 1220), ev("land", 1320), ev("done", 1380)]);
check(JSON.stringify(full.phases) === JSON.stringify({ execute: 600, close: 120, review_fix: 500, review: 100, land: 60 }), `phases tile the wall time: ${JSON.stringify(full?.phases)}`);
check(full.wall_s === 1380 && full.fix_rounds === 2, `wall and fix rounds: ${full.wall_s} / ${full.fix_rounds}`);
check(full.gate.runs === 2 && full.gate.s === 45 && full.gate.scoped === 1 && full.gate.full === 1, `gate runs: ${JSON.stringify(full.gate)}`);
check(Object.values(full.phases).reduce((a, b) => a + b, 0) === full.wall_s, "the phases sum to the wall time exactly");
const lite = summarize([ev("start", 0), ev("gate", 30, { kind: "full", s: 20 }), ev("done", 900)]);
check(JSON.stringify(lite.phases) === JSON.stringify({ execute: 900 }) && lite.fix_rounds === 0, `lite: start → done is the execute phase: ${JSON.stringify(lite?.phases)}`);
const solo = summarize([ev("start", 0), ev("land", 500), ev("land", 520), ev("done", 560), ev("done", 900)]);
check(JSON.stringify(solo.phases) === JSON.stringify({ execute: 500, land: 60 }), `a re-run prepare/finish must not add a phase: ${JSON.stringify(solo?.phases)}`);
check(summarize([]) === null && summarize([ev("start", 0)]) === null && summarize([ev("gate", 5, { kind: "full", s: 1 })]) === null, "fewer than two marks is no summary, never an error");
const restarted = summarize([ev("start", 0), ev("execute", 100), ev("start", 1000), ev("execute", 1100), ev("done", 1150)]);
check(restarted.phases.execute === 100 && restarted.start === at(1000), `an unstart + start resets the clock: ${JSON.stringify(restarted)}`);

// wait / resume (v1.33.0): parked time is reported apart from the working phases
const parkedRun = summarize([ev("start", 0), ev("execute", 600), ev("close", 700), ev("wait", 800), ev("resume", 40_000), ev("fix", 40_300), ev("land", 40_400), ev("done", 40_460)]);
check(parkedRun.waiting_s === 39_200, `waiting is the wait→resume stretch: ${parkedRun.waiting_s}`);
check(parkedRun.phases.review_fix === 400 && parkedRun.phases.review === 100 && parkedRun.phases.land === 60 && parkedRun.phases.close === 100, `the other phases are untouched: ${JSON.stringify(parkedRun.phases)}`);
check(parkedRun.wall_s === 40_460 && Object.values(parkedRun.phases).reduce((a, b) => a + b, 0) + parkedRun.waiting_s === parkedRun.wall_s, "phases + waiting = wall, exactly");
const parkedInReview = summarize([ev("start", 0), ev("execute", 600), ev("close", 700), ev("wait", 720), ev("resume", 30_720), ev("land", 30_900), ev("done", 30_960)]);
check(parkedInReview.phases.review === 200 && parkedInReview.waiting_s === 30_000, `a sprint parked overnight no longer inflates review: ${JSON.stringify(parkedInReview)}`);
const unclosed = summarize([ev("start", 0), ev("execute", 100), ev("wait", 200), ev("close", 1000), ev("done", 1100)]);
check(unclosed.waiting_s === 800 && unclosed.phases.close === 100, `a wait with no resume ends at the next phase mark: ${JSON.stringify(unclosed)}`);
const stray = summarize([ev("start", 0), ev("resume", 50), ev("wait", 100), ev("wait", 150), ev("resume", 300), ev("resume", 350), ev("done", 400)]);
check(stray.waiting_s === 200 && stray.phases.execute === 200, `a stray resume and a doubled wait are ignored: ${JSON.stringify(stray)}`);
const unparked = summarize([ev("start", 0), ev("execute", 100), ev("done", 200)]);
check(!("waiting_s" in unparked), "a sprint that never parked has no waiting_s (the old line shape)");
check(summarize([ev("start", 0), ev("wait", 10), ev("resume", 20)]) === null, "wait/resume alone are not phase marks");

// ---------------------------------------------------------------- stamping in a real repo
function repo(name) {
  const root = join(tmp, name);
  mkdirSync(join(root, "scripts/sprint"), { recursive: true });
  git(tmp, "init", "-q", "-b", "main", root);
  for (const f of ["timings.mjs", "paths.mjs", "ledger.mjs", "close-check.mjs", "plan-check.mjs"]) cpSync(join(SPRINT, f), join(root, "scripts/sprint", f));
  cpSync(join(SPRINT, "timings"), join(root, "scripts/sprint/timings"), { recursive: true });
  return root;
}
const sprintFile = (id, status, extra = "") => `---\nsprint: ${id}\nstatus: ${status}\ngoal: g\nshort: s\ndepends_on: []\nstory_points: 1\nend_date: 2026-11-01\nsummary: "Shipped ${id}."\n${extra}---\n\n# ${id}: thing\n`;
const R = repo("main");
write(R, "docs/sprints/in-progress/S-001-a.md", sprintFile("S-001", "in-progress"));
write(R, "docs/sprints/in-progress/S-002-b.md", sprintFile("S-002", "in-progress"));
git(R, "add", "-A");
git(R, "commit", "-qm", "init");

// stamping never touches the working tree or the index
let r = node(R, "timings.mjs", "stamp", "S-001", "start");
check(r.status === 0 && r.stdout === "" && r.stderr === "", `a stamp is silent: ${r.stdout}${r.stderr}`);
check(git(R, "status", "--porcelain") === "", `stamping dirtied the checkout: ${git(R, "status", "--porcelain")}`);
check(existsSync(join(R, ".git/sprint-timings/S-001.jsonl")), "stamps live in the git common dir");

// fail open: nothing a stamp can hit becomes a failed lifecycle step
const outside = join(tmp, "not-a-repo");
mkdirSync(join(outside, "scripts"), { recursive: true });
cpSync(join(R, "scripts/sprint"), join(outside, "scripts/sprint"), { recursive: true });
r = node(outside, "timings.mjs", "stamp", "S-001", "start");
check(r.status === 0 && /timings: stamp skipped/.test(r.stderr), `outside a repo: one note, exit 0: ${r.status} ${r.stderr}`);
r = node(R, "timings.mjs", "stamp", "S-001", "nonsense");
check(r.status === 0 && /skipped/.test(r.stderr), `an unknown mark is a note, not a failure: ${r.status} ${r.stderr}`);
r = node(R, "timings.mjs", "stamp", "start");
check(r.status === 0 && /skipped/.test(r.stderr), "no inferable sprint is a note, not a failure (two sprints are in progress)");
writeFileSync(join(R, ".git/sprint-timings/S-009.jsonl"), 'garbage\n{"mark":"start","at":"2026-12-01T00:00:00Z"}\n{"mark":"done","at":"2026-12-01T00:10:00Z"}\n{"mark":\n');
r = node(R, "timings.mjs", "fold", "S-009", "--file", join(R, "docs/sprints/in-progress/S-001-a.md"));
check(r.status === 0 && /timings\.mjs fold|recorded/.test(`${r.stdout}${r.stderr}`), "torn / garbage lines are skipped");
git(R, "checkout", "--", ".");

// inference from the branch name
git(R, "checkout", "-q", "-b", "S-002-b");
node(R, "timings.mjs", "stamp", "execute");
check(readFileSync(join(R, ".git/sprint-timings/S-002.jsonl"), "utf8").includes('"execute"'), "the sprint id is read from the branch name");
git(R, "checkout", "-q", "main");

// ---------------------------------------------------------------- fold: the one tracked write
const target = join(R, "docs/sprints/in-progress/S-001-a.md");
const before = readFileSync(target, "utf8");
const stamps = [ev("start", 0), ev("gate", 50, { kind: "full", s: 30 }), ev("execute", 400), ev("close", 500), ev("land", 560)];
writeFileSync(join(R, ".git/sprint-timings/S-001.jsonl"), `${stamps.map((e) => JSON.stringify(e)).join("\n")}\n`);
r = node(R, "timings.mjs", "fold", "S-001");
const folded = readFileSync(target, "utf8");
check(r.status === 0 && /^timings: \{"v":1,/m.test(folded), `fold writes one timings: line: ${r.stdout}${r.stderr}`);
check(folded.replace(/^timings: .*\n/m, "") === before, "fold changed nothing but that one line");
const once = folded;
node(R, "timings.mjs", "fold", "S-001");
check(readFileSync(target, "utf8").match(/^timings:/gm).length === 1, "folding twice keeps one timings: line");
check(readFileSync(target, "utf8").includes('"execute":400') && once.includes('"land":'), "the phases are in the file");
node(R, "timings.mjs", "reset", "S-002");
r = node(R, "timings.mjs", "fold", "S-002"); // no stamps at all (a sprint older than v1.28.0, or unstamped)
check(r.status === 0 && /nothing recorded/.test(r.stdout) && !/^timings:/m.test(readFileSync(join(R, "docs/sprints/in-progress/S-002-b.md"), "utf8")), "a sprint with no usable stamps is left byte-for-byte alone");
r = node(R, "timings.mjs", "reset", "S-001");
check(!existsSync(join(R, ".git/sprint-timings/S-001.jsonl")), "reset (unstart) forgets the stamps");

// ---------------------------------------------------------------- parallel branches never conflict
const P = repo("parallel");
write(P, "docs/sprints/in-progress/S-001-a.md", sprintFile("S-001", "in-progress"));
write(P, "docs/sprints/in-progress/S-002-b.md", sprintFile("S-002", "in-progress"));
write(P, "src/shared.txt", "base\n");
git(P, "add", "-A");
git(P, "commit", "-qm", "init");
const lane = (id, name, file) => {
  const wt = join(P, ".claude/worktrees", `${id}-${name}`);
  git(P, "worktree", "add", "-q", wt, "-b", `${id}-${name}`, "main");
  node(wt, "timings.mjs", "stamp", id, "start");
  write(wt, file, `${id}\n`);
  git(wt, "add", "-A");
  git(wt, "commit", "-qm", `${id}: work`);
  node(wt, "timings.mjs", "stamp", id, "execute");
  node(wt, "timings.mjs", "gate", id, "--kind", "scoped", "--seconds", "3");
  check(git(wt, "status", "--porcelain") === "", `${id}: stamping left its worktree dirty`);
  return wt;
};
lane("S-001", "a", "src/a.txt");
lane("S-002", "b", "src/b.txt");
const merged = spawnSync("git", ["-C", P, "merge", "--no-ff", "-m", "batch", "S-001-a", "S-002-b"], { encoding: "utf8" });
check(merged.status === 0, `two stamped branches merged cleanly: ${merged.stdout}${merged.stderr}`);
check(readFileSync(join(P, ".git/sprint-timings/S-001.jsonl"), "utf8").trim().split("\n").length === 3 && existsSync(join(P, ".git/sprint-timings/S-002.jsonl")), "each sprint has its own stamp file, shared by every worktree");
// land: fold each into its OWN file on main; the generated Done ledger is untouched by it
for (const [id, name] of [["S-001", "a"], ["S-002", "b"]]) {
  const home = join(P, "docs/sprints/done/0000-0099");
  mkdirSync(home, { recursive: true });
  git(P, "mv", `docs/sprints/in-progress/${id}-${name}.md`, `docs/sprints/done/0000-0099/${id}-${name}.md`);
  const f = join(home, `${id}-${name}.md`);
  writeFileSync(f, readFileSync(f, "utf8").replace("status: in-progress", "status: done"));
  node(P, "timings.mjs", "fold", id, "--file", f);
}
write(P, "docs/sprints/INDEX.md", "# Index\n\n<!-- BEGIN GENERATED: recent-done -->\n<!-- END GENERATED: recent-done -->\n");
const ledger = node(P, "ledger.mjs");
const ledgerOut = readFileSync(join(P, "docs/sprints/INDEX.md"), "utf8");
check(ledger.status === 0 && ledgerOut.includes("Shipped S-001.") && !ledgerOut.includes("timings"), `the ledger generator ignores the timings line: ${ledger.stdout}${ledger.stderr}`);
check(node(P, "ledger.mjs", "--check").status === 0, "ledger --check is clean with timings in the done files");

// ---------------------------------------------------------------- report: old files, buckets, aggregation
const Q = repo("report");
const withTimings = (wall, phases, extra = {}) => `timings: ${JSON.stringify({ v: 1, start: at(0), end: at(wall), wall_s: wall, phases, fix_rounds: 0, gate: { runs: 1, s: 10, full: 1, scoped: 0, reduced: 0 }, ...extra })}\n`;
write(Q, "docs/sprints/done/0000-0099/S-001-old.md", sprintFile("S-001", "done")); // before v1.28.0: no timings
write(Q, "docs/sprints/done/0000-0099/S-002-old.md", sprintFile("S-002", "done", "timings: not json at all\n")); // hand-edited junk
write(Q, "docs/sprints/done/0100-0199/S-101-new.md", sprintFile("S-101", "done", withTimings(1000, { execute: 600, close: 100, review: 200, land: 100 })));
write(Q, "docs/sprints/done/0100-0199/S-102-new.md", sprintFile("S-102", "done", withTimings(2000, { execute: 1000, close: 200, review_fix: 500, review: 100, land: 200 }, { fix_rounds: 2 })));
write(Q, "docs/sprints/done/S-050-flat-legacy.md", sprintFile("S-050", "done"));
write(Q, "docs/sprints/in-progress/S-200-x.md", sprintFile("S-200", "in-progress", withTimings(5, { execute: 5 })));
r = node(Q, "timings.mjs", "report", "--json", "--root", Q);
const rep = JSON.parse(r.stdout);
check(r.status === 0 && rep.done_sprints === 5 && rep.with_timings === 2, `report counts done sprints across buckets and legacy: ${r.stdout}`);
const row = (p) => rep.phases.find((x) => x.phase === p);
check(row("execute").total_s === 1600 && row("execute").median_s === 800 && row("execute").sprints === 2, `execute: ${JSON.stringify(row("execute"))}`);
check(row("review_fix").sprints === 1 && row("review_fix").total_s === 500, "a phase only some sprints have is counted only over them");
check(Math.abs(row("execute").share - 1600 / 3000) < 1e-9 && rep.wall_s === 3000, "share = phase total / wall time of the sprints that carry timings");
check(rep.fix_rounds.total === 2 && rep.fix_rounds.max === 2 && rep.gate.runs === 2 && rep.gate.s === 20, `fix rounds and gate: ${JSON.stringify(rep.fix_rounds)} ${JSON.stringify(rep.gate)}`);
r = node(Q, "timings.mjs", "report", "--root", Q);
check(r.status === 0 && /2 of 5 done sprints carry timings/.test(r.stdout) && /^execute /m.test(r.stdout) && /^SUMMARY timings:/m.test(r.stdout), `text report: ${r.stdout}`);
// waiting is shown apart from the phases; old lines (no waiting_s) report as before
write(Q, "docs/sprints/done/0100-0199/S-103-parked.md", sprintFile("S-103", "done", withTimings(40_000, { execute: 600, review: 400 }, { waiting_s: 39_000 })));
r = node(Q, "timings.mjs", "report", "--json", "--root", Q);
const rep2 = JSON.parse(r.stdout);
check(rep2.waiting.total_s === 39_000 && rep2.waiting.sprints === 1, `report totals waiting: ${JSON.stringify(rep2.waiting)}`);
check(!rep2.phases.some((p) => p.phase === "waiting") && rep2.phases.find((p) => p.phase === "review").total_s === 700, "waiting is not folded into a phase row");
r = node(Q, "timings.mjs", "report", "--root", Q);
check(/^waiting \(parked/m.test(r.stdout) && /39000s|10\.8h/.test(r.stdout), `text report shows waiting on its own line: ${r.stdout}`);
check(rep.waiting.total_s === 0, "without parked sprints the totals are zero");
rmSync(join(Q, "docs/sprints/done/0100-0199/S-103-parked.md"));
r = node(Q, "timings.mjs", "report", "--root", Q);
check(!/waiting/.test(r.stdout), "no waiting line when nothing was parked (old output unchanged)");
// the stamp command accepts the new marks
r = node(R, "timings.mjs", "stamp", "S-001", "wait");
check(r.status === 0 && r.stderr === "", `stamp wait is accepted: ${r.stderr}`);
r = node(R, "timings.mjs", "stamp", "S-001", "resume");
check(r.status === 0 && r.stderr === "" && readFileSync(join(R, ".git/sprint-timings/S-001.jsonl"), "utf8").includes('"resume"'), "stamp resume is accepted and recorded");
node(R, "timings.mjs", "reset", "S-001");
const none = repo("none");
write(none, "docs/sprints/done/0000-0099/S-001-old.md", sprintFile("S-001", "done"));
r = node(none, "timings.mjs", "report", "--root", none);
check(r.status === 0 && /no done sprint carries timings yet/.test(r.stdout), `a repo with only old sprints is not an error: ${r.stdout}${r.stderr}`);
r = node(none, "timings.mjs", "report", "--json", "--root", join(tmp, "empty-root"));
check(r.status === 0, "a repo with no sprints at all is not an error");

// ---------------------------------------------------------------- the other lints on files with and without the line
const closeable = (extra) => `---\nsprint: S-001\nstatus: in-progress\ngoal: g\nsummary: "Shipped the thing (TODOS #12)."\n${extra}---\n\n# S-001: X\n\n## Scope\n\n### Deliverables\n\n1. **Thing**\n   - Acceptance criteria:\n     - Automated:\n       - [x] \`npm test\` → 1 passed\n         - Evidence: \`npm test\` → 1 passed\n\n### Out of Scope\n\n- nothing\n\n## Completion Log\n\n### Outcome\n\nShipped the thing.\n\n### Commits\n\n_(stamped at land)_\n\n### Review\n\n— not run: low risk (Step 3.5)\n\n### Deviations from brief\n\n— none\n\n### Deferred\n\n— none\n\n### Learnings\n\n— none\n\n### Close checklist\n\n- [x] Gate green — gate: all checks passed\n- [x] Docs synced — none: nothing referenced\n- [x] New docs registered — none: no new docs\n- [x] ADR check — none: no decision\n- [x] Deferred work logged — none: nothing deferred\n- [x] Deployed — n/a: test fixture\n`;
const cc = (body) => {
  write(R, "tmp-close.md", body);
  return spawnSync("node", [join(R, "scripts/sprint/close-check.mjs"), join(R, "tmp-close.md")], { encoding: "utf8" });
};
const plain = cc(closeable(""));
const stamped = cc(closeable(withTimings(900, { execute: 900 })));
check(plain.status === 0 && stamped.status === 0 && plain.stdout === stamped.stdout, `close-check: identical verdict with and without a timings line (${plain.status}/${stamped.status})\n${stamped.stdout}`);
const backlog = (extra) => `---\nsprint: S-300\nstatus: backlog\ngoal: g\nshort: s\ntasks: null\nproposal: null\nstage: null\ndepends_on: []\nblocks: []\ntags: []\nstory_points: 1\nrisk: low\ntier: standard\ntier_reason: null\nplan_date: null\nstart_date: null\nend_date: null\nsummary: null\ntouches: []\n${extra}---\n\n# S-300: t\n\n## Context\n\n- Why: x\n`;
write(R, "docs/sprints/backlog/S-300-x.md", backlog(""));
const pcPlain = spawnSync("node", [join(R, "scripts/sprint/plan-check.mjs"), "S-300", "--root", R], { encoding: "utf8" });
write(R, "docs/sprints/backlog/S-300-x.md", backlog(withTimings(10, { execute: 10 })));
const pcStamped = spawnSync("node", [join(R, "scripts/sprint/plan-check.mjs"), "S-300", "--root", R], { encoding: "utf8" });
check(pcPlain.status === pcStamped.status && pcPlain.stdout === pcStamped.stdout, `plan-check: identical verdict with a timings line (${pcPlain.status} vs ${pcStamped.status})`);

if (failed) {
  console.error(`test-timings: ${failed} check(s) failed`);
  process.exit(1);
}
console.log("test-timings: all checks passed");
