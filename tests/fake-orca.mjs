#!/usr/bin/env node
// A fake `orca` executable for the orca-overlay tests: a tiny stateful stand-in for the
// handful of `orca linear …` / `orca worktree set` / `orca account list` / `orca repo …` commands
// the add-on issues. Installed
// as `orca` on a scratch PATH by tests/orca-fixture.mjs; never shipped.
//
//   FAKE_ORCA_STATE  JSON file: { issues, comments, labels, states, faults, connected,
//                    searchBroken, nextNum, assignee, account, repos }   (read + rewritten on every call)
//   account  the `result` of `orca account list` (tests build it with usageLimits() in
//            tests/orca-fixture.mjs); absent = the command is unsupported (an old Orca) → an error.
//            { "$fail": "<code>" } makes it fail with that error code.
//   worktrees  optional: the paths `orca worktree set --worktree path:<p>` knows; a `path:` selector
//            outside the list fails with worktree_not_found (`active` always works). Absent = any path works.
//   repos    the registered repos `orca repo list` returns, [{ id, path, kind, displayName,
//            externalWorktreeVisibility }]; `repo add` appends (visibility "hide", Orca's default),
//            `repo set --repo path:<p> --external-worktree-visibility show|hide|inherit` edits.
//   FAKE_ORCA_LOG    JSONL file: one { argv, stdin } line per invocation
//
// Faults (one-shot or counted): { when: "<substring of argv joined by space>", times: 1,
//   kind: "unconfirmed" | "error", code?, writeId?, apply?: boolean }
//   unconfirmed + apply:true performs the write, then reports linear_write_unconfirmed;
//   a call carrying --write-id is never faulted as unconfirmed (it is the retry).
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
let stdin = "";
try {
  stdin = readFileSync(0, "utf8");
} catch {
  // no stdin
}
appendFileSync(process.env.FAKE_ORCA_LOG, `${JSON.stringify({ argv, stdin })}\n`);
const state = JSON.parse(readFileSync(process.env.FAKE_ORCA_STATE, "utf8"));
const save = () => writeFileSync(process.env.FAKE_ORCA_STATE, JSON.stringify(state, null, 2));

const args = argv.filter((a) => a !== "--json");
const flagIdx = (n) => args.indexOf(`--${n}`);
const flag = (n) => (flagIdx(n) === -1 ? undefined : args[flagIdx(n) + 1]);
const flagAll = (n) => args.flatMap((a, i) => (a === `--${n}` ? [args[i + 1]] : []));
const has = (n) => flagIdx(n) !== -1;
const out = (result) => {
  console.log(JSON.stringify({ id: "fake", ok: true, result }));
  process.exit(0);
};
const fail = (code, message, data) => {
  console.log(JSON.stringify({ id: "fake", ok: false, error: { code, message, data } }));
  process.exit(1);
};

const COMMANDS = ["linear team states", "linear team labels", "linear list-issues", "linear create", "linear status set", "linear save-issue", "linear label add", "linear label remove", "linear issue", "linear comment add", "linear assignee set", "linear assignee clear", "worktree set", "status", "account list", "repo list", "repo add", "repo set"];
const joined = args.join(" ");
const cmd = COMMANDS.find((c) => joined === c || joined.startsWith(`${c} `));
if (!cmd) fail("unknown_command", `fake orca does not know: ${joined}`);
const rest = args.slice(cmd.split(" ").length);
const positional = rest[0] && !rest[0].startsWith("--") ? rest[0] : undefined;

if (cmd.startsWith("linear") && state.connected === false) fail("linear_not_connected", "Linear is not connected");

const TYPES = { Backlog: "backlog", Todo: "unstarted", "In Progress": "started", Done: "completed", Canceled: "canceled" };
const find = (id) => state.issues.find((i) => i.identifier === id);
const row = (i) => ({ ...i });

// ---- faults
const fault = (state.faults ?? []).find((f) => f.times > 0 && joined.includes(f.when) && !(f.kind === "unconfirmed" && has("write-id") && !f.persist));
let pendingFault = null;
if (fault) {
  fault.times -= 1;
  save();
  if (fault.kind === "error") fail(fault.code ?? "boom", "injected failure");
  pendingFault = fault;
}
const finish = (result) => {
  if (pendingFault) fail("linear_write_unconfirmed", "write unconfirmed", pendingFault.writeId ? { writeId: pendingFault.writeId, nextSteps: ["retry"] } : { nextSteps: ["read back"] });
  out(result);
};
const skipWrite = pendingFault && pendingFault.apply === false;

switch (cmd) {
  case "status":
    out({ app: { running: true }, runtime: { reachable: true } });
    break;
  case "linear team states":
    out({ team: { key: flag("team") }, states: (state.states ?? Object.keys(TYPES)).map((name) => ({ name, type: TYPES[name], id: name })) });
    break;
  case "linear team labels":
    out({ team: { key: flag("team") }, labels: (state.labels ?? []).map((name) => ({ name, id: name })) });
    break;
  case "linear list-issues": {
    let rows = state.issues.filter((i) => has("include-archived") || !i.archived);
    if (flag("state") === "open") rows = rows.filter((i) => !["completed", "canceled"].includes(i.state.type));
    for (const name of flagAll("label")) {
      if (!(state.labels ?? []).includes(name)) fail("linear_invalid_label", `no label ${name}`);
      rows = rows.filter((i) => (i.labels ?? []).some((l) => (l.name ?? l) === name));
    }
    if (has("query")) rows = state.searchBroken ? [] : rows.filter((i) => i.title.toLowerCase().includes(flag("query").toLowerCase()));
    if (has("limit") && Number(flag("limit")) > 250) fail("invalid_argument", "Too big: expected number to be <=250");
    if (has("limit")) rows = rows.slice(0, Number(flag("limit")));
    out({ issues: rows.map(row), truncated: false, meta: { hasMore: false, limit: has("limit") ? Number(flag("limit")) : null } });
    break;
  }
  case "linear create": {
    if (skipWrite) finish();
    const n = (state.nextNum ?? 1);
    state.nextNum = n + 1;
    const parent = flag("parent");
    const stateName = flag("state") ?? "Backlog";
    const issue = { id: `uuid-${n}`, identifier: `ENG-${n}`, title: flag("title"), url: `https://linear.example/ENG-${n}`, state: { name: stateName, type: TYPES[stateName] }, labels: flagAll("label").map((name) => ({ name })), parent: parent ? { identifier: parent } : null, body: stdin, estimate: flag("estimate") ?? null };
    state.issues.push(issue);
    save();
    finish({ issue: row(issue), meta: { deduplicated: false } });
    break;
  }
  case "linear status set": {
    const issue = find(positional);
    if (!issue) fail("linear_issue_not_found", `no issue ${positional}`);
    const to = flag("to");
    if (!(to in TYPES)) fail("linear_invalid_state", `no state ${to}`, { states: Object.keys(TYPES) });
    if (!skipWrite) {
      issue.state = { name: to, type: TYPES[to] };
      save();
    }
    finish({ issue: row(issue), state: issue.state, meta: {} });
    break;
  }
  case "linear save-issue": {
    const issue = find(positional);
    if (!issue) fail("linear_issue_not_found", `no issue ${positional}`);
    if (!skipWrite) {
      if (has("title")) issue.title = flag("title");
      if (has("parent-id")) issue.parent = flag("parent-id") === "null" ? null : { identifier: flag("parent-id") };
      save();
    }
    finish({ issue: row(issue), meta: { created: false } });
    break;
  }
  case "linear label add":
  case "linear label remove": {
    const issue = find(positional);
    if (!issue) fail("linear_issue_not_found", `no issue ${positional}`);
    for (const name of flagAll("label")) {
      if (!(state.labels ?? []).includes(name)) fail("linear_invalid_label", `no label ${name}`);
      issue.labels = issue.labels.filter((l) => l.name !== name);
      if (cmd.endsWith("add")) issue.labels.push({ name });
    }
    save();
    finish({ issue: row(issue), operation: "labels", meta: {} });
    break;
  }
  case "linear issue": {
    const issue = find(positional);
    if (!issue) fail("linear_issue_not_found", `no issue ${positional}`);
    out({ issue: row(issue), ...(has("comments") ? { comments: (state.comments ?? []).filter((c) => c.issue === positional).map((c) => ({ id: c.id, body: c.body })) } : {}), meta: { sections: {} } });
    break;
  }
  case "linear comment add": {
    const issue = find(positional);
    if (!issue) fail("linear_issue_not_found", `no issue ${positional}`);
    if (!skipWrite) {
      state.comments ??= [];
      state.comments.push({ id: `c-${state.comments.length + 1}`, issue: positional, body: stdin });
      save();
    }
    finish({ comment: { id: "c" }, issue: row(issue), meta: {} });
    break;
  }
  case "linear assignee set":
  case "linear assignee clear": {
    const issue = find(positional);
    if (!issue) fail("linear_issue_not_found", `no issue ${positional}`);
    issue.assignee = cmd.endsWith("set") ? "me" : null;
    save();
    finish({ issue: row(issue), operation: "assignee", meta: {} });
    break;
  }
  case "account list":
    if (!state.account) fail("unknown_command", "fake orca has no account state");
    if (state.account.$fail) fail(state.account.$fail, "injected account failure");
    out({ claude: { accounts: [], activeAccountId: null }, rateLimits: state.account });
    break;
  case "repo list":
    out({ repos: state.repos ?? [], repoIconIds: [] });
    break;
  case "repo add": {
    state.repos ??= [];
    const path = flag("path");
    if (!path) fail("invalid_argument", "--path is required");
    if (state.repos.some((r) => r.path === path)) fail("repo_exists", "already registered");
    const repo = { id: `repo-${state.repos.length + 1}`, path, displayName: path.split("/").pop(), kind: "git", externalWorktreeVisibility: "hide" };
    state.repos.push(repo);
    save();
    out({ repo });
    break;
  }
  case "repo set": {
    const sel = flag("repo") ?? "";
    const repo = (state.repos ?? []).find((r) => sel === `path:${r.path}` || sel === `id:${r.id}` || sel === `name:${r.displayName}`);
    if (!repo) fail("repo_not_found", `no repo ${sel}`);
    if (has("external-worktree-visibility")) repo.externalWorktreeVisibility = flag("external-worktree-visibility");
    save();
    out({ repo });
    break;
  }
  case "worktree set": {
    const sel = flag("worktree") ?? "";
    if (sel.startsWith("path:") && state.worktrees && !state.worktrees.includes(sel.slice(5))) fail("worktree_not_found", `no worktree ${sel}`);
    state.worktree = { selector: sel, unread: has("unread") ? true : has("read") ? false : (state.worktree?.unread ?? false), comment: flag("comment") ?? state.worktree?.comment ?? "" };
    save();
    out({ worktree: state.worktree });
    break;
  }
  default:
    fail("unknown_command", joined);
}
