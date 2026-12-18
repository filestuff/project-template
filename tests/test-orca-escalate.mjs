#!/usr/bin/env node
// scripts/orca/escalate.mjs against a fake `orca`. An escalation touches NOTHING in Linear: it
// records the pending question in the gitignored cache, marks the Orca workspace unread and
// refreshes the sidebar status line (status.mjs). --resolve undoes that, and — once, for installs
// upgraded from the release that posted to Linear — removes the label and assignment the older
// script left. Like everything in the add-on it is best-effort: no orca → one line, exit 0.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { harness, makeRepo, sprintFile } from "./orca-fixture.mjs";

const { check, done } = harness("test-orca-escalate");
const NO_ORCA = "/usr/bin:/bin";
const esc = (r, args, opts) => r.script("scripts/orca/escalate.mjs", args, opts);
const Q = ["--sprint", "S-001", "--class", "reserved", "--question", "Adopt row-level security for tenants? Stake: schema change.", "--options", "yes|no|defer"];
const cache = (r) => JSON.parse(readFileSync(join(r.root, ".claude/orca/linear-map.json"), "utf8"));
const linearCalls = (r) => r.calls().filter((c) => c.argv[0] === "linear");
const wtSets = (r) => r.called("worktree", "set");

function repo(opts) {
  const r = makeRepo(opts);
  r.write("docs/sprints/backlog/S-001-a.md", sprintFile({ id: "S-001", name: "A", plan: "2026-12-01" }));
  return r;
}

// ---- 1. an escalation: recorded, flagged in Orca, nothing in Linear
{
  const r = repo();
  const res = esc(r, Q);
  check(res.code === 0, `escalate exits 0 (${res.err})`);
  check(r.calls().every((c) => c.argv[0] === "worktree"), `no Linear call at all (${r.calls().map((c) => c.argv.slice(0, 2).join(" "))})`);
  const rec = cache(r).escalations["S-001"];
  check(rec?.question.includes("Adopt row-level security") && rec.class === "reserved" && rec.options.join("|") === "yes|no|defer" && /^\d{4}-\d\d-\d\dT/.test(rec.at) && /^[0-9a-f]{8}$/.test(rec.fp), `the question, class, options and time are recorded in the cache (${JSON.stringify(rec)})`);
  const w = r.state().worktree;
  check(w?.unread === true && w.comment === "needs you: S-001 (reserved)", `the workspace is marked unread and the status line says who needs you (${JSON.stringify(w)})`);
  check(w.selector === `path:${r.root}`, `…on the primary checkout's workspace by path (${w.selector})`);
  const set = wtSets(r);
  check(set.length === 1 && set[0].argv.includes("--unread") && set[0].argv.includes("--comment"), "one `orca worktree set` carries both the unread mark and the comment");

  // ---- 2. idempotent; a different question replaces the pending one
  r.clearLog();
  const again = esc(r, Q);
  check(again.code === 0 && r.calls().length === 0 && /already pending/.test(again.out), `the same question again: recorded once, nothing re-flagged (${again.out.trim()})`);
  esc(r, ["--sprint", "S-001", "--question", "Different thing?"]);
  const rec2 = cache(r).escalations["S-001"];
  check(rec2.question === "Different thing?" && rec2.class === "other" && Object.keys(cache(r).escalations).length === 1, "a different question replaces the pending one");
  esc(r, ["--sprint", "S-002", "--class", "finding", "--question", "A finding?"]);
  check(r.state().worktree.comment === "needs you: S-001 (other), S-002 (finding)", `two pending questions are listed (${r.state().worktree.comment})`);

  // ---- 3. resolve
  const res2 = esc(r, ["--resolve", "--sprint", "S-001"]);
  check(res2.code === 0 && !cache(r).escalations["S-001"] && cache(r).escalations["S-002"], `resolve clears only that sprint's record (${res2.err})`);
  check(r.state().worktree.unread === false && r.state().worktree.comment === "needs you: S-002 (finding)", `…marks the workspace read and refreshes the line (${r.state().worktree.comment})`);
  esc(r, ["--resolve", "--sprint", "S-002"]);
  check(r.state().worktree.comment === "idle", `with nothing pending the line says idle (${r.state().worktree.comment})`);
  check(linearCalls(r).length === 0, "resolve touched Linear not at all when nothing was left behind");
  r.clearLog();
  esc(r, Q);
  check(wtSets(r).length === 1, "after a resolve the same question can be raised again");
}

// ---- 4. cleanup for installs upgraded from the release that posted to Linear
{
  const r = repo();
  r.sync();
  const issue = r.state().issues[0];
  issue.labels.push({ name: "needs-you" });
  issue.assignee = "me";
  r.setState({ issues: [issue] });
  // what the old script wrote: the comment fingerprints it sent and that it assigned the issue
  r.write(".claude/orca/linear-map.json", JSON.stringify({ ...cache(r), escalations: { "S-001": { sent: { abcd1234: "2026-12-01T00:00:00Z" }, assigned: true } } }));
  r.clearLog();
  const res = esc(r, ["--resolve", "--sprint", "S-001"]);
  const after = r.state().issues[0];
  check(res.code === 0 && !after.labels.some((l) => l.name === "needs-you") && after.assignee === null, `--resolve removes the label and the assignment the old script left (${res.err})`);
  check(!cache(r).escalations["S-001"], "…and forgets the record");
  check(/removed the old needs-you label/.test(res.out) && /cleared the old assignment/.test(res.out), `…saying so (${res.out.trim().split("\n").join(" | ")})`);

  // Linear unreachable: one line, the record stays so the next --resolve retries
  const stale = { sent: { abcd1234: "2026-12-01T00:00:00Z" }, assigned: true };
  r.write(".claude/orca/linear-map.json", JSON.stringify({ ...cache(r), escalations: { "S-001": stale } }));
  r.setState({ connected: false });
  const nc = esc(r, ["--resolve", "--sprint", "S-001"]);
  check(nc.code === 0 && /not connected/.test(nc.err) && nc.err.trim().split("\n").length === 1, `Linear not connected: one line, exit 0 (${nc.err.trim()})`);
  check(cache(r).escalations["S-001"]?.assigned === true, "…and the leftovers stay recorded for a retry");
  check(r.state().worktree.unread === false, "…while the Orca side is still cleared");
  r.setState({ connected: true });
  esc(r, ["--resolve", "--sprint", "S-001"]);
  check(!cache(r).escalations["S-001"] && r.state().issues[0].assignee === null, "the retry succeeds once Linear is back");

  // a new escalation over an old record keeps the leftovers so --resolve can still undo them
  const r2 = repo();
  r2.write(".claude/orca/linear-map.json", JSON.stringify({ version: 1, issues: {}, escalations: { "S-001": { sent: { x: "t" }, assigned: true } } }));
  esc(r2, Q);
  const kept = cache(r2).escalations["S-001"];
  check(kept.assigned === true && kept.question && kept.sent?.x === "t", "a new escalation carries an older script's leftovers along");

  // Linear off (blank team): nothing to clean, no Linear call, silent
  const off = makeRepo({ team: "" });
  off.write(".claude/orca/linear-map.json", JSON.stringify({ version: 1, issues: {}, escalations: { "S-001": { sent: { x: "t" }, assigned: true } } }));
  const o = esc(off, ["--resolve", "--sprint", "S-001"]);
  check(o.code === 0 && o.err === "" && linearCalls(off).length === 0, "Linear off: the cleanup is silent and makes no Linear call");
}

// ---- 5. the status line is the one writer of the comment; switches and fallbacks
{
  const r = repo();
  r.write("docs/sprints/in-progress/S-002-b.md", sprintFile({ id: "S-002", name: "Build B", status: "in-progress" }));
  esc(r, Q);
  check(r.state().worktree.comment === "needs you: S-001 (reserved) · building S-002 Build B", `pending first, then what is being built (${r.state().worktree.comment})`);

  const noLine = repo();
  const cfg = JSON.parse(noLine.read("scripts/orca/config.json"));
  cfg.notify.statusLine = false;
  noLine.write("scripts/orca/config.json", JSON.stringify(cfg));
  esc(noLine, Q);
  const a = wtSets(noLine)[0].argv;
  check(a.includes("--unread") && !a.includes("--comment"), "notify.statusLine=false: the unread mark only, no comment");

  const noDot = repo();
  const cfg2 = JSON.parse(noDot.read("scripts/orca/config.json"));
  cfg2.notify.orcaUnread = false;
  noDot.write("scripts/orca/config.json", JSON.stringify(cfg2));
  esc(noDot, Q);
  const b = wtSets(noDot)[0].argv;
  check(!b.includes("--unread") && b.includes("--comment"), "notify.orcaUnread=false: the comment only, no unread mark");
  check(JSON.parse(readFileSync(join(noDot.root, ".claude/orca/linear-map.json"), "utf8")).escalations["S-001"], "…and the question is still recorded");

  // an old config that still carries the removed keys is tolerated and they change nothing
  const old = repo();
  const oc = JSON.parse(old.read("scripts/orca/config.json"));
  oc.notify.linearComment = true;
  oc.linear.needsYouLabel = "needs-you";
  old.write("scripts/orca/config.json", JSON.stringify(oc));
  esc(old, Q);
  check(linearCalls(old).length === 0 && old.state().worktree?.unread === true, "an old config with linearComment / needsYouLabel: ignored, still no Linear call");

  // Orca does not know the primary checkout's path → fall back to `active`
  const fb = repo();
  fb.setState({ worktrees: [] });
  const res = esc(fb, Q);
  check(res.code === 0 && wtSets(fb).length === 2 && wtSets(fb)[1].argv.includes("active") && fb.state().worktree.selector === "active", `an unknown path falls back to the active workspace (${wtSets(fb).map((c) => c.argv[3])})`);
}

// ---- 6. best-effort: no orca, failures, blank team, dry run
{
  const r = repo();
  const noOrca = esc(r, Q, { extraEnv: { PATH: NO_ORCA } });
  check(noOrca.code === 0 && /not on PATH/.test(noOrca.err) && noOrca.err.trim().split("\n").length === 1, `no orca on PATH: exit 0 with one line (${noOrca.err.trim()})`);
  check(cache(r).escalations["S-001"]?.question, "…the question is recorded anyway");
  check(esc(r, [...Q, "--sprint", "S-009", "--strict"], { extraEnv: { PATH: NO_ORCA } }).code === 1, "…--strict exits 1");

  const blank = makeRepo({ team: "" });
  blank.write("docs/sprints/backlog/S-001-a.md", sprintFile({ id: "S-001" }));
  const b = esc(blank, Q);
  check(b.code === 0 && blank.calls().every((c) => c.argv[0] === "worktree") && blank.state().worktree?.unread === true, "blank linear.team: works the same — only the Orca workspace is touched");

  const f = repo();
  f.setState({ faults: [{ when: "worktree set", times: 9, kind: "error", code: "boom" }] });
  const fr = esc(f, Q);
  check(fr.code === 0 && /boom/.test(fr.err) && cache(f).escalations["S-001"], "a failing workspace update is one line, exit 0, and the question is still recorded");

  const d = repo();
  const dry = esc(d, [...Q, "--dry-run"]);
  check(dry.code === 0 && d.calls().length === 0 && !existsSync(join(d.root, ".claude/orca/linear-map.json")), "--dry-run: no call, nothing recorded");
  const dryResolve = esc(d, ["--resolve", "--sprint", "S-001", "--dry-run"]);
  check(dryResolve.code === 0 && d.calls().length === 0, "--resolve --dry-run: no call either");
}

// ---- 7. text is data; usage errors are 2; --json
{
  const r = repo();
  const nasty = '"; touch /tmp/orca-escalate-pwned; $(touch /tmp/orca-escalate-pwned2) `id`';
  esc(r, ["--sprint", "S-001", "--question", nasty]);
  check(cache(r).escalations["S-001"]?.question === nasty, "shell metacharacters in the question are stored verbatim");
  check(!existsSync("/tmp/orca-escalate-pwned") && !existsSync("/tmp/orca-escalate-pwned2"), "…and nothing was executed");
  check(!r.state().worktree.comment.includes("touch"), "…and the question text never reaches the sidebar line");
  check(esc(r, []).code === 2, "no arguments: usage, exit 2");
  check(esc(r, ["--sprint", "S-001"]).code === 2, "--question is required");
  check(esc(r, ["--sprint", "banana", "--question", "x"]).code === 2, "a bad sprint id is a usage error");
  check(esc(r, ["--sprint", "S-001", "--question", "x", "--class", "wat"]).code === 2, "an unknown class is a usage error");
  const j = JSON.parse(esc(r, [...Q, "--sprint", "S-003", "--json"]).out);
  check(j.ok === true && j.sprint === "S-003" && j.status.startsWith("needs you:"), "--json reports the outcome and the line");
}

done();
