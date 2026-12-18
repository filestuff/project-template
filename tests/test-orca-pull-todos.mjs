#!/usr/bin/env node
// scripts/orca/linear-sync.mjs pull-todos — the capture inbox: a TODO jotted as a Linear issue
// becomes a row of docs/TODOS.md, THEN the issue is closed. Against the fake `orca`: which issues
// count, the row, sanitising a title as data, idempotence, a failed close, the "no table" refusal,
// --dry-run, and the best-effort contract. It must never commit.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO, git, harness, makeRepo, sprintFile } from "./orca-fixture.mjs";

const { check, done } = harness("test-orca-pull-todos");
const NO_ORCA = "/usr/bin:/bin";
const pull = (r, args = [], opts) => r.script("scripts/orca/linear-sync.mjs", ["pull-todos", ...args], opts);
const TODAY = /\(\d{4}-\d\d-\d\d\)/;

let n = 100;
const issue = (title, { labels = [], state = "Backlog", type = "backlog", identifier } = {}) => {
  n++;
  return { id: `u-${n}`, identifier: identifier ?? `ENG-${n}`, title, url: `https://linear.example/${n}`, state: { name: state, type }, labels: labels.map((name) => ({ name })), parent: null };
};
const stateOf = (r, id) => r.state().issues.find((i) => i.identifier === id)?.state.name;
const rows = (r) => r.read("docs/TODOS.md").split("\n").filter((l) => /^\| \d+ \|/.test(l));

function repo(issues = [], { todos = true } = {}) {
  const r = makeRepo();
  if (todos) copyFileSync(join(REPO, "lite/docs/TODOS.md"), join(r.root, "docs/TODOS.md"));
  r.write("docs/sprints/backlog/S-001-a.md", sprintFile({ id: "S-001", name: "A" }));
  r.commit("base");
  r.setState({ issues });
  r.clearLog();
  return r;
}

// ---- 1. which issues count, and the row
{
  const mirror = issue("[demo] S-001: A");
  const prefixed = issue("[demo] Buy milk for the office");
  const labelled = issue("Fix the flaky login test", { labels: ["repo:demo"] });
  const other = issue("[other] belongs elsewhere");
  const plain = issue("A stray note nobody labelled");
  const closed = issue("[demo] already handled", { state: "Done", type: "completed" });
  const foreign = issue("[other] mislabelled", { labels: ["repo:demo"] });
  const proposal = issue("[demo] P-003: a proposal");
  const checkbox = issue("[ ] tick me", { labels: ["repo:demo"] });
  const r = repo([mirror, prefixed, labelled, other, plain, closed, foreign, proposal, checkbox]);
  const head = git(r.root, "rev-parse", "HEAD");
  const res = pull(r);
  check(res.code === 0, `pull-todos exits 0 (${res.err})`);
  const got = rows(r);
  check(got.length === 4, `the example row plus three new ones (${got.length}): ${got.join(" / ")}`);
  check(got[1].startsWith("| 2 | Buy milk for the office | Linear ") && got[1].includes(`Linear ${prefixed.identifier} (`) && TODAY.test(got[1]) && got[1].endsWith("| captured | open |"), `row 2 is the prefixed issue, prefix stripped (${got[1]})`);
  check(got[2].startsWith("| 3 | Fix the flaky login test |") && got[2].includes(prefixed.identifier) === false && got[2].includes(labelled.identifier), `row 3 is the repo:demo-labelled issue (${got[2]})`);
  check(got[3].startsWith("| 4 | [ ] tick me |"), "a title that merely starts with a checkbox is not another repo's prefix");
  const open = (i) => stateOf(r, i.identifier);
  check(open(prefixed) === "Done" && open(labelled) === "Done" && open(checkbox) === "Done", "each captured issue is moved to Done");
  check([mirror, other, plain, foreign, proposal].every((i) => open(i) === "Backlog") && open(closed) === "Done", "mirror issues, another repo's issues, unlabelled strays and a mislabelled foreign prefix are left alone");
  check(/3 row\(s\) added to docs\/TODOS\.md, 3 issue\(s\) closed — commit docs\/TODOS\.md/.test(res.out) && res.out.trim().split("\n").at(-1).includes("pull-todos: 3 row(s) added"), `the last line is the summary and tells the caller to commit (${res.out.trim().split("\n").at(-1)})`);
  check(git(r.root, "rev-parse", "HEAD") === head && git(r.root, "status", "--porcelain").includes("docs/TODOS.md"), "it edits the working tree only — nothing was committed");
  check(!r.calls().some((c) => c.argv[0] === "linear" && c.argv[1] === "list-issues" && c.argv.includes("--limit")), "list-issues is never sent --limit");
  const q = r.called("linear", "list-issues").map((c) => c.argv.join(" "));
  check(q.some((a) => a.includes("--state open") && a.includes("--query [demo]")) && q.some((a) => a.includes("--label repo:demo")), "it asks Linear for open issues by title prefix and by the repo label");

  // ---- 2. idempotent
  r.clearLog();
  const again = pull(r);
  check(again.code === 0 && rows(r).length === 4 && r.called("linear", "status", "set").length === 0 && /0 rows added/.test(again.out), `a second run adds nothing and closes nothing (${again.out.trim()})`);
  // an identifier already in the file is not added again — but is still closed when it is open
  const reopened = issue("[demo] Buy milk for the office", { identifier: prefixed.identifier });
  r.setState({ issues: [reopened] });
  const third = pull(r);
  check(rows(r).length === 4 && stateOf(r, prefixed.identifier) === "Done" && /0 rows added, 1 issue\(s\) closed/.test(third.out), `an identifier already present is not added again, but the open issue is closed (${third.out.trim()})`);
}

// ---- 3. a title is data
{
  const nasty = issue(`[demo] line one\nline two\t| pipe \\| escaped \u001b[31mred\u001b[0m ${"x".repeat(300)}`);
  const evil = issue('[demo] "; touch /tmp/orca-pull-pwned; $(touch /tmp/orca-pull-pwned2) `id`');
  const r = repo([nasty, evil]);
  pull(r);
  const [, a, b] = rows(r);
  check(!/[\u0000-\u0008\u000b-\u001f\u007f]/.test(a), "control characters are stripped from the row");
  check(r.read("docs/TODOS.md").split("\n").filter((l) => l.includes("line one")).length === 1, "a newline in the title does not start a new line");
  const cells = a.replace(/\\\|/g, "§").split("|").map((c) => c.trim()).filter(Boolean);
  check(cells.length === 5, `a pipe in the title cannot add a column (${cells.length} cells)`);
  check(a.includes("pipe \\| escaped") && !a.includes("\\\\|"), "pipes are escaped exactly once");
  check(cells[1].length <= 205, `the title is capped (${cells[1].length} chars)`);
  check(b.includes("touch /tmp/orca-pull-pwned") && !existsSync("/tmp/orca-pull-pwned") && !existsSync("/tmp/orca-pull-pwned2"), "shell metacharacters are written verbatim and never executed");
  // an identifier that is not shaped like one is never used
  const weird = issue("[demo] odd one", { identifier: "ENG-1; rm -rf /" });
  const r2 = repo([weird]);
  pull(r2);
  check(rows(r2).length === 1 && r2.called("linear", "status", "set").length === 0, "an issue whose identifier is not KEY-123 is skipped");
}

// ---- 4. no table → nothing written, nothing closed, one line
{
  const todo = issue("[demo] something");
  const r = repo([todo]);
  r.write("docs/TODOS.md", "# TODOS\n\njust prose, no table\n\n| a | b |\n|---|---|\n| 1 | 2 |\n");
  const before = r.read("docs/TODOS.md");
  const res = pull(r);
  check(res.code === 0 && r.read("docs/TODOS.md") === before && stateOf(r, todo.identifier) === "Backlog" && r.called("linear", "status", "set").length === 0, "no table with those columns: nothing written, nothing closed");
  check(res.err.trim().split("\n").length === 1 && /no \| # \| Item/.test(res.err), `…and one line says why (${res.err.trim()})`);
  const none = repo([todo], { todos: false });
  const res2 = pull(none);
  check(res2.code === 0 && stateOf(none, todo.identifier) === "Backlog" && /not found/.test(res2.err), "no docs/TODOS.md at all: same");
  check(pull(r, ["--strict"]).code === 1, "…--strict exits 1");
}

// ---- 5. a failed close leaves the row; the next run closes it without duplicating
{
  const todo = issue("[demo] stubborn");
  const r = repo([todo]);
  r.setState({ faults: [{ when: "status set", times: 1, kind: "error", code: "boom" }] });
  const res = pull(r);
  check(res.code === 0 && rows(r).length === 2 && stateOf(r, todo.identifier) === "Backlog", "a failed close leaves the row and the issue open");
  check(/could not close/.test(res.err) && /boom/.test(res.err) && res.err.trim().split("\n").length === 1, `…with one line on stderr (${res.err.trim()})`);
  check(/1 row\(s\) added to docs\/TODOS\.md, 0 issue\(s\) closed/.test(res.out), "…and the summary counts what really happened");
  const again = pull(r);
  check(rows(r).length === 2 && stateOf(r, todo.identifier) === "Done" && /0 rows added, 1 issue\(s\) closed/.test(again.out), "the next run closes it and adds no second row");
  r.setState({ issues: [issue("[demo] stubborn two")], faults: [{ when: "status set", times: 1, kind: "error", code: "boom" }] });
  check(pull(r, ["--strict"]).code === 1, "--strict exits 1 on a failed close");
}

// ---- 6. --dry-run and --json
{
  const todo = issue("[demo] preview me");
  const r = repo([todo]);
  const before = r.read("docs/TODOS.md");
  const res = pull(r, ["--dry-run"]);
  check(res.code === 0 && r.read("docs/TODOS.md") === before && stateOf(r, todo.identifier) === "Backlog" && r.called("linear", "status", "set").length === 0, "--dry-run writes nothing and closes nothing");
  check(/would add #2 /.test(res.out) && /dry run — would add 1 row\(s\)/.test(res.out), `…and says what it would do (${res.out.trim().split("\n").join(" | ")})`);
  const j = JSON.parse(pull(r, ["--json"]).out);
  check(j.ok === true && j.added.length === 1 && j.added[0].number === 2 && j.closed.length === 1 && /1 row/.test(j.summary), "--json reports rows added and issues closed");
}

// ---- 7. best-effort, the lock, the label that is not there
{
  const todo = issue("[demo] offline");
  const r = repo([todo]);
  const noOrca = pull(r, [], { extraEnv: { PATH: NO_ORCA } });
  check(noOrca.code === 0 && /not on PATH/.test(noOrca.err) && rows(r).length === 1, `no orca: one line, exit 0, nothing written (${noOrca.err.trim()})`);
  r.setState({ connected: false });
  const nc = pull(r);
  check(nc.code === 0 && /not connected/.test(nc.err) && rows(r).length === 1, "Linear not connected: one line, exit 0, nothing written");
  r.setState({ connected: true });
  const blank = makeRepo({ team: "" });
  check(pull(blank).code === 0 && /linear\.team is blank/.test(pull(blank).err) && blank.calls().length === 0, "blank linear.team: one line, no call");

  // the sync lock is respected
  mkdirSync(join(r.root, ".claude/orca/sync.lock"), { recursive: true });
  writeFileSync(join(r.root, ".claude/orca/sync.lock/owner"), `${process.pid} ${Date.now()}\n`);
  const locked = pull(r);
  check(locked.code === 0 && /another sync is running/.test(locked.err) && rows(r).length === 1 && stateOf(r, todo.identifier) === "Backlog", "a held sync lock: one line, nothing written");
  rmSync(join(r.root, ".claude/orca/sync.lock"), { recursive: true, force: true });

  // no repo:demo label in the team: prefix captures still work and the label is never asked for
  r.setState({ labels: [] });
  r.clearLog();
  pull(r);
  check(rows(r).length === 2 && !r.calls().some((c) => c.argv.includes("--label")), "no repo:<project> label in the team: prefix captures work, the label query is skipped");
}

// ---- 8. the background hook never runs it
{
  const todo = issue("[demo] hands off");
  const r = repo([todo]);
  r.sync();
  r.clearLog();
  const { spawnSync } = await import("node:child_process");
  spawnSync(process.execPath, [join(r.root, "scripts/hooks/orca-sync.mjs")], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "bash scripts/sprint/start.sh S-001" }, cwd: r.root }), env: r.env({ CLAUDE_PROJECT_DIR: r.root, ORCA_SYNC_FOREGROUND: "1" }), timeout: 30_000 });
  check(stateOf(r, todo.identifier) === "Backlog" && rows(r).length === 1, "the PostToolUse hook does not pull TODOs (they stay open, the file is untouched)");
}

done();
