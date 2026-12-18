#!/usr/bin/env node
// scripts/orca/status.mjs — the sidebar status line: derived (never authored) from the primary
// checkout's board and the pending questions in the cache, written as the Orca workspace's
// comment. Against the fake `orca`: the three shapes of the line and their priority, the cap,
// the target workspace, the switch, --dry-run, the best-effort contract, and the hook that
// refreshes it after a lifecycle script.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { harness, makeRepo, sprintFile } from "./orca-fixture.mjs";

const { check, done } = harness("test-orca-status");
const NO_ORCA = "/usr/bin:/bin";
const status = (r, args = [], opts) => r.script("scripts/orca/status.mjs", args, opts);
const line = (r) => r.state().worktree?.comment;
const sets = (r) => r.called("worktree", "set");

const landed = (id, { end, summary, name = "Landed" }) => sprintFile({ id, name, status: "done" }).replace("end_date: null", `end_date: ${end}`).replace("summary: null", `summary: ${JSON.stringify(summary)}`);
const building = (r, ...ids) => {
  for (const id of ids) r.write(`docs/sprints/in-progress/${id}-x.md`, sprintFile({ id, name: `Name of ${id}`, status: "in-progress" }));
};
const escalate = (r, key, klass = "reserved") => r.script("scripts/orca/escalate.mjs", ["--sprint", key, "--class", klass, "--question", "Q?"]);

// ---- the three shapes
{
  const r = makeRepo();
  let res = status(r);
  check(res.code === 0 && line(r) === "idle" && /status: idle/.test(res.out), `an empty board: idle (${line(r)})`);
  check(r.state().worktree.selector === `path:${r.root}`, "it targets the primary checkout's workspace by path");
  const a = sets(r)[0].argv;
  check(a.includes("--comment") && !a.includes("--unread") && !a.includes("--read"), "it sets the comment and leaves the unread dot alone");

  r.write("docs/sprints/done/0000-0099/S-002-a.md", landed("S-002", { end: "2026-12-17", summary: "Added the retry loop" }));
  r.write("docs/sprints/done/0000-0099/S-009-b.md", landed("S-009", { end: "2026-12-01", summary: "Older, higher id" }));
  status(r);
  check(line(r) === "idle · last landed S-002: Added the retry loop", `idle names the most recently landed sprint (by end_date, not by id) and its summary (${line(r)})`);
  r.write("docs/sprints/done/0000-0099/S-002-a.md", landed("S-002", { end: "2026-12-17", summary: null }).replace('summary: null', "summary: null"));
  status(r);
  check(line(r) === "idle · last landed S-002", `no summary: just the id (${line(r)})`);

  building(r, "S-014");
  status(r);
  check(line(r) === "building S-014 Name of S-014", `one sprint in progress: id and name (${line(r)})`);
  building(r, "S-015");
  status(r);
  check(line(r) === "building S-014, S-015", `two: ids only (${line(r)})`);
  building(r, "S-016", "S-017");
  status(r);
  check(line(r) === "building S-014, S-015 (+2)", `four: the first two and a count (${line(r)})`);

  escalate(r, "S-014");
  check(line(r) === "needs you: S-014 (reserved) · building S-014, S-015 (+2)", `a pending question comes first (${line(r)})`);
  escalate(r, "S-020", "finding");
  escalate(r, "S-021", "other");
  check(line(r).startsWith("needs you: S-014 (reserved), S-020 (finding) (+1)"), `several questions: two and a count (${line(r)})`);
  status(r, ["--json"]);
}

// ---- the cap, and text from files is data
{
  const r = makeRepo();
  r.write("docs/sprints/done/0000-0099/S-002-a.md", landed("S-002", { end: "2026-12-17", summary: `${"long ".repeat(200)}` }));
  status(r);
  check(line(r).length <= 120 && line(r).startsWith("idle · last landed S-002: long long"), `a long summary is cut (${line(r).length} chars)`);
  r.write("docs/sprints/done/0000-0099/S-002-a.md", landed("S-002", { end: "2026-12-17", summary: "evil \u001b[31mred\u001b[0m\u0007 \u0000 text" }));
  status(r);
  check(!/[\u0000-\u001f]/.test(line(r)), `control characters in a summary never reach the sidebar (${JSON.stringify(line(r))})`);
  r.write("docs/sprints/in-progress/S-003-z.md", sprintFile({ id: "S-003", name: "N".repeat(300), status: "in-progress" }));
  status(r);
  check(line(r).length <= 120, "a long sprint name is cut");
}

// ---- --dry-run, --json, the switch
{
  const r = makeRepo();
  building(r, "S-001");
  const dry = status(r, ["--dry-run"]);
  check(dry.code === 0 && r.calls().length === 0 && dry.out.includes('would set "building S-001 Name of S-001"'), `--dry-run prints the line and makes no call (${dry.out.trim()})`);
  const j = JSON.parse(status(r, ["--json"]).out);
  check(j.ok === true && j.line === "building S-001 Name of S-001" && j.selector === `path:${r.root}`, "--json reports the line and the selector");
  check(status(r, ["--quiet"]).out === "", "--quiet is silent on success");
  const cfg = JSON.parse(r.read("scripts/orca/config.json"));
  cfg.notify.statusLine = false;
  r.write("scripts/orca/config.json", JSON.stringify(cfg));
  r.clearLog();
  const off = status(r);
  check(off.code === 0 && r.calls().length === 0 && /statusLine is false/.test(off.out), "notify.statusLine=false: no call, one line says why");
  check(status(r, ["--wat"]).code === 2, "an unknown flag is a usage error (exit 2)");
  check(status(r, ["some text"]).code === 0 && r.calls().length === 0, "there is no text argument: stray words change nothing");
}

// ---- target workspace, best-effort
{
  const r = makeRepo();
  r.setState({ worktrees: [] });
  check(status(r).code === 0 && r.state().worktree.selector === "active" && sets(r).length === 2, "Orca does not know the path: falls back to the active workspace");

  const noOrca = status(r, [], { extraEnv: { PATH: NO_ORCA } });
  check(noOrca.code === 0 && /not on PATH/.test(noOrca.err) && noOrca.err.trim().split("\n").length === 1, `no orca: one line, exit 0 (${noOrca.err.trim()})`);
  check(status(r, ["--strict"], { extraEnv: { PATH: NO_ORCA } }).code === 1, "…--strict exits 1");
  r.setState({ faults: [{ when: "worktree set", times: 9, kind: "error", code: "boom" }] });
  const bad = status(r);
  check(bad.code === 0 && /boom/.test(bad.err) && bad.err.trim().split("\n").length === 1, "a failed call: one line, exit 0");

  const blank = makeRepo({ team: "" });
  building(blank, "S-001");
  check(status(blank).code === 0 && line(blank) === "building S-001 Name of S-001" && blank.calls().every((c) => c.argv[0] === "worktree"), "it needs no Linear: works with linear.team blank");
}

// ---- the hook refreshes it after a lifecycle script (and only then), Linear or not
{
  const hook = (r, command, env = {}) => spawnSync(process.execPath, [join(r.root, "scripts/hooks/orca-sync.mjs")], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: r.root }), encoding: "utf8", env: r.env({ CLAUDE_PROJECT_DIR: r.root, ORCA_SYNC_FOREGROUND: "1", ...env }), timeout: 30_000 });
  const r = makeRepo({ team: "" });
  building(r, "S-001");
  const res = hook(r, "bash scripts/sprint/start.sh S-001");
  check(res.status === 0 && res.stdout === "" && res.stderr === "" && line(r) === "building S-001 Name of S-001", `after start.sh the hook refreshes the status line, with no Linear team (${line(r)})`);
  r.clearLog();
  hook(r, "git status");
  check(r.calls().length === 0, "…and not after an ordinary command");
  const cfg = JSON.parse(r.read("scripts/orca/config.json"));
  cfg.notify.statusLine = false;
  r.write("scripts/orca/config.json", JSON.stringify(cfg));
  hook(r, "bash scripts/sprint/start.sh S-001");
  check(r.calls().length === 0, "notify.statusLine=false: the hook does nothing");

  const t = makeRepo();
  building(t, "S-001");
  t.sync();
  t.clearLog();
  hook(t, "bash scripts/sprint/merge-sprint.sh land S-001");
  check(t.called("linear", "team", "states").length > 0 && sets(t).length === 1, "with a Linear team the hook still syncs, and refreshes the line besides");
}

done();
