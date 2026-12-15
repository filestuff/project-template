#!/usr/bin/env node
// scripts/orca/escalate.mjs against a fake `orca`: one Linear comment per distinct question
// (idempotent), the needs-you label only when it exists, an assignment to `me`, an unread mark
// on the current Orca workspace — and --resolve undoes the label, the assignment and the mark.
// Like everything in the add-on it is best-effort: no orca / not connected → one line, exit 0.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { harness, makeRepo, sprintFile } from "./orca-fixture.mjs";

const { check, done } = harness("test-orca-escalate");
const NO_ORCA = "/usr/bin:/bin";
const esc = (r, args, opts) => r.script("scripts/orca/escalate.mjs", args, opts);
const Q = ["--sprint", "S-001", "--class", "reserved", "--question", "Adopt row-level security for tenants? Stake: schema change.", "--options", "yes|no|defer"];

function mirrored(opts) {
  const r = makeRepo(opts);
  r.write("docs/sprints/backlog/S-001-a.md", sprintFile({ id: "S-001", name: "A", plan: "2026-12-01" }));
  r.sync();
  r.clearLog();
  return r;
}

// ---- 1. the full escalation, once
{
  const r = mirrored();
  const res = esc(r, Q);
  check(res.code === 0, `escalate exits 0 (${res.err})`);
  const s = r.state();
  check(s.comments.length === 1, `exactly one comment (${s.comments.length})`);
  const body = s.comments[0]?.body ?? "";
  check(body.includes("Adopt row-level security") && body.includes("- yes") && body.includes("- defer") && /reserved decision/.test(body) && body.includes("S-001"), `the comment carries the question, the options and the class (${body})`);
  const issue = s.issues[0];
  check(issue.labels.some((l) => l.name === "needs-you"), "needs-you label added");
  check(issue.assignee === "me", "assigned to me");
  check(s.worktree?.unread === true && /needs you: S-001 reserved/.test(s.worktree.comment) && s.worktree.comment.includes("ENG-1"), `workspace marked unread with a short comment (${JSON.stringify(s.worktree)})`);
  const wt = r.called("worktree", "set")[0];
  check(wt && wt.argv.includes("--worktree") && wt.argv[wt.argv.indexOf("--worktree") + 1] === "active" && wt.argv.includes("--unread"), "uses `orca worktree set --worktree active --unread --comment …`");
  check(r.called("linear", "comment", "add")[0].argv.includes("--body-file"), "the comment goes through stdin (--body-file -), never an argv string");
  check(existsSync(join(r.root, ".claude/orca/linear-map.json")), "what was sent is recorded in the cache");

  // ---- 2. idempotent: the same question is not posted twice
  const again = esc(r, Q);
  check(again.code === 0 && r.state().comments.length === 1, "the same question again: still one comment");
  check(r.called("linear", "comment", "add").length === 1, "…and no second `comment add` was issued");
  // a different question is a different escalation
  esc(r, ["--sprint", "S-001", "--question", "Different thing?"]);
  check(r.state().comments.length === 2, "a different question posts a new comment");

  // ---- 3. resolve
  const res2 = esc(r, ["--resolve", "--sprint", "S-001"]);
  const after = r.state();
  check(res2.code === 0 && !after.issues[0].labels.some((l) => l.name === "needs-you") && after.issues[0].assignee === null, `resolve clears the label and the assignment (${res2.err})`);
  check(after.worktree.unread === false && after.worktree.comment === "", "resolve marks the workspace read and clears its comment");
  esc(r, Q);
  check(r.state().comments.length === 3, "after a resolve the same question can be raised again");
}

// ---- 4. a missing label is one clear line, not a failure
{
  const r = mirrored();
  r.setState({ labels: ["repo:demo"] });
  const res = esc(r, Q);
  check(res.code === 0 && r.state().comments.length === 1 && r.state().issues[0].assignee === "me", "no needs-you label: the comment and the assignment still happen");
  check(/"needs-you" does not exist/.test(res.err) && res.err.trim().split("\n").length === 1, `…and exactly one line tells the user to create it (${res.err.trim()})`);
}

// ---- 5. best-effort: no orca, not connected, blank team, failures
{
  const r = mirrored();
  const noOrca = esc(r, Q, { extraEnv: { PATH: NO_ORCA } });
  check(noOrca.code === 0 && /not on PATH/.test(noOrca.err), `no orca on PATH: exit 0 with a line (${noOrca.err.trim()})`);
  check(esc(r, [...Q, "--strict"], { extraEnv: { PATH: NO_ORCA } }).code === 1, "…--strict exits 1");

  r.setState({ connected: false });
  const nc = esc(r, Q);
  check(nc.code === 0 && /not connected/.test(nc.err), "Linear not connected: exit 0 with a line");

  const blank = makeRepo({ team: "" });
  blank.write("docs/sprints/backlog/S-001-a.md", sprintFile({ id: "S-001" }));
  const b = esc(blank, Q);
  check(b.code === 0 && blank.calls().every((c) => c.argv[0] === "worktree"), "blank team: only the Orca unread mark is attempted, no Linear call");
  check(blank.state().worktree?.unread === true, "…and it is made");

  const f = mirrored();
  f.setState({ faults: [{ when: "comment add", times: 1, kind: "error", code: "linear_body_too_large" }] });
  const fr = esc(f, Q);
  check(fr.code === 0 && /linear_body_too_large/.test(fr.err) && f.state().worktree?.unread === true, "a failed comment is one line, exit 0, and the Orca mark is still made");

  const off = makeRepo();
  off.write("docs/sprints/backlog/S-001-a.md", sprintFile({ id: "S-001" }));
  off.setState({ faults: [] });
  const cfgOff = esc(off, [...Q, "--dry-run"]);
  check(cfgOff.code === 0 && off.calls().filter((c) => c.argv[0] === "linear" && ["comment", "label", "assignee"].includes(c.argv[1])).length === 0, "--dry-run issues no write");
}

// ---- 6. an unconfirmed comment that landed is not posted again
{
  const r = mirrored();
  r.setState({ faults: [{ when: "linear comment add", times: 1, kind: "unconfirmed", apply: true }] });
  const res = esc(r, Q);
  check(res.code === 0 && r.state().comments.length === 1 && r.called("linear", "comment", "add").length === 1, "unconfirmed comment, read back, landed: not re-posted");
  const r2 = mirrored();
  r2.setState({ faults: [{ when: "linear comment add", times: 1, kind: "unconfirmed", apply: false }] });
  esc(r2, Q);
  check(r2.state().comments.length === 1 && r2.called("linear", "comment", "add").length === 2, "unconfirmed comment that did not land: re-run once");
}

// ---- 7. a sprint with no issue yet is mirrored first
{
  const r = makeRepo();
  r.write("docs/sprints/backlog/S-001-a.md", sprintFile({ id: "S-001", name: "A", plan: "2026-12-01" }));
  const res = esc(r, Q);
  check(res.code === 0 && r.state().issues.length === 1 && r.state().comments.length === 1, `an un-mirrored sprint gets its issue created, then the comment (${res.err})`);
  const none = esc(r, ["--sprint", "S-077", "--question", "Who?"]);
  check(none.code === 0 && /no Linear issue for S-077/.test(none.err) && r.state().issues.length === 1, "a sprint with no file: one line, nothing invented");
}

// ---- 8. text is passed as data, never through a shell; usage errors are 2
{
  const r = mirrored();
  const nasty = '"; touch /tmp/orca-escalate-pwned; $(touch /tmp/orca-escalate-pwned2) `id`';
  esc(r, ["--sprint", "S-001", "--question", nasty]);
  check(r.state().comments[0]?.body.includes(nasty), "shell metacharacters in the question arrive verbatim");
  check(!existsSync("/tmp/orca-escalate-pwned") && !existsSync("/tmp/orca-escalate-pwned2"), "…and nothing was executed");
  check(esc(r, []).code === 2, "no arguments: usage, exit 2");
  check(esc(r, ["--sprint", "S-001"]).code === 2, "--question is required");
  check(esc(r, ["--sprint", "banana", "--question", "x"]).code === 2, "a bad sprint id is a usage error");
  check(esc(r, ["--sprint", "S-001", "--question", "x", "--class", "wat"]).code === 2, "an unknown class is a usage error");
  const j = JSON.parse(esc(r, [...Q, "--json"]).out);
  check(j.ok === true && j.sprint === "S-001" && j.identifier === "ENG-1", "--json reports the outcome");
}

done();
