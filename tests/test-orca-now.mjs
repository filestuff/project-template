#!/usr/bin/env node
// scripts/orca/now.mjs — the read-only digest: in progress, waiting on you, certified backlog,
// landed in the last 24 hours; this repo, or with --all every repo Orca lists (plus
// digest.repos). Against the fake `orca` (whose `repo list` returns state.repos). Other repos'
// files are data: printed through the sanitiser, never acted on, never written.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, harness, makeRepo, sprintFile } from "./orca-fixture.mjs";

const { check, done } = harness("test-orca-now");
const NO_ORCA = "/usr/bin:/bin";
const now = (r, args = [], opts) => r.script("scripts/orca/now.mjs", args, opts);
const day = (offset) => {
  const d = new Date(Date.now() - offset * 86400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const landed = (id, end, summary, name = "Landed") => sprintFile({ id, name, status: "done" }).replace("end_date: null", `end_date: ${end}`).replace("summary: null", `summary: ${JSON.stringify(summary)}`);
const rmDocs = (repo) => rmSync(join(repo.root, "docs/sprints"), { recursive: true, force: true });
const tree = (dir) => readdirSync(dir, { recursive: true }).map(String).sort().join("\n");

function board(r) {
  r.write("docs/sprints/in-progress/S-014-x.md", sprintFile({ id: "S-014", name: "Build the thing", status: "in-progress" }));
  r.write("docs/sprints/backlog/S-015-a.md", sprintFile({ id: "S-015", name: "A", plan: "2026-12-01" }));
  r.write("docs/sprints/backlog/S-016-b.md", sprintFile({ id: "S-016", name: "B", plan: "2026-12-02" }));
  r.write("docs/sprints/backlog/S-017-c.md", sprintFile({ id: "S-017", name: "C" }));
  r.write("docs/sprints/done/0000-0099/S-013-d.md", landed("S-013", day(0), "Shipped the importer"));
  r.write("docs/sprints/done/0000-0099/S-012-e.md", landed("S-012", day(1), "Yesterday counts"));
  r.write("docs/sprints/done/0000-0099/S-011-f.md", landed("S-011", day(5), "Too old to show"));
}

// ---- this repo
{
  const r = makeRepo();
  board(r);
  r.script("scripts/orca/escalate.mjs", ["--sprint", "S-014", "--class", "reserved", "--question", `Adopt row-level security? ${"why ".repeat(60)}`]);
  r.commit("board");
  r.clearLog();
  const before = tree(r.root);
  const res = now(r);
  const lines = res.out.trim().split("\n");
  check(res.code === 0 && res.err === "", `exit 0, nothing on stderr (${res.err})`);
  check(lines[0] === "demo — 1 building, 1 waiting on you, 2 certified in backlog", `the headline counts (${lines[0]})`);
  check(lines.includes("  building: S-014 Build the thing"), "in progress: id and name");
  const w = lines.find((l) => l.startsWith("  waiting on you:"));
  check(w?.includes("S-014 (reserved) — Adopt row-level security?") && w.endsWith("…") && w.length < 160, `the pending question, truncated (${w?.length} chars)`);
  const l = lines.find((x) => x.startsWith("  landed (24h):"));
  check(l?.includes("S-013: Shipped the importer") && l.includes("S-012: Yesterday counts") && !l.includes("S-011"), `what landed in the last day, with summaries, and not the old one (${l})`);
  check(lines.length <= 5, `compact: ${lines.length} lines`);
  check(r.calls().length === 0, "no orca call without --all");
  check(tree(r.root) === before && git(r.root, "status", "--porcelain") === "", "read-only: not a file written or changed");

  const j = JSON.parse(now(r, ["--json"]).out);
  check(j.repos.length === 1 && j.repos[0].building[0].key === "S-014" && j.repos[0].certified === 2 && j.repos[0].waiting[0].question.startsWith("Adopt") && j.repos[0].landed.length === 2, "--json carries the same facts");
  check(now(r, ["--wat"]).code === 2, "an unknown flag is a usage error (exit 2)");
}

// ---- an empty repo, and one that never wrote a cache
{
  const r = makeRepo();
  const res = now(r);
  check(res.code === 0 && res.out.trim() === "demo — nothing building, 0 certified in backlog", `an empty board is two facts on one line (${res.out.trim()})`);
}

// ---- --all
{
  const r = makeRepo();
  board(r);
  const other = makeRepo({ project: "other" });
  other.write("docs/sprints/in-progress/S-002-y.md", sprintFile({ id: "S-002", name: "Other thing", status: "in-progress" }));
  other.write(".claude/orca/linear-map.json", JSON.stringify({ version: 1, issues: {}, escalations: { "S-002": { fp: "x", class: "finding", question: "Is \u001b[31mthis\u001b[0m ok? $(touch /tmp/orca-now-pwned)", options: [], at: "2026-12-18T00:00:00Z" } } }));
  const bare = makeRepo({ project: "bare" });
  rmDocs(bare);
  const extra = makeRepo({ project: "listed" });
  extra.write("docs/sprints/backlog/S-001-a.md", sprintFile({ id: "S-001", plan: "2026-12-01" }));
  const broken = makeRepo({ project: "broken" });
  rmDocs(broken);
  mkdirSync(join(broken.root, "docs/sprints"), { recursive: true });
  writeFileSync(join(broken.root, "docs/sprints/backlog"), "not a directory");
  r.setState({
    repos: [
      { id: "1", path: r.root, kind: "git", displayName: "demo" },
      { id: "2", path: other.root, kind: "git", displayName: "other" },
      { id: "3", path: bare.root, kind: "git", displayName: "bare" },
      { id: "4", path: "/nonexistent/stale/checkout", kind: "git", displayName: "stale" },
      { id: "5", path: broken.root, kind: "git", displayName: "broken" },
      { id: "6", path: "/", kind: "folder", displayName: "~" },
    ],
  });
  const cfg = JSON.parse(r.read("scripts/orca/config.json"));
  cfg.digest = { repos: [extra.root, "/nonexistent/listed", "relative/path"] }; // a relative entry is ignored
  r.write("scripts/orca/config.json", JSON.stringify(cfg));
  r.commit("cfg");
  const snap = [tree(r.root), tree(other.root), tree(extra.root)];
  const res = now(r, ["--all"]);
  const heads = res.out.split("\n").filter((x) => /^\S/.test(x));
  check(heads.length === 3 && heads[0].startsWith("demo —") && heads[1].startsWith("other —") && heads[2].startsWith("listed —"), `this repo first, then Orca's repos with a board, then digest.repos (${heads.join(" | ")})`);
  check(res.out.includes("  building: S-002 Other thing"), "another repo's in-progress sprint is shown");
  const w = res.out.split("\n").find((x) => x.includes("S-002 (finding)"));
  check(w && w.includes("ok? $(touch /tmp/orca-now-pwned)") && !/[\u0000-\u001f]/.test(w), "its pending question is printed as sanitised data");
  check(!existsSync("/tmp/orca-now-pwned"), "…and nothing in it was executed");
  check(!res.out.includes("bare —") && !res.out.includes("~"), "a repo with no docs/sprints/ is skipped without a word");
  const errs = res.err.trim().split("\n");
  check(errs.some((e) => e.includes("/nonexistent/stale/checkout")) === false && errs.some((e) => e.includes("/nonexistent/listed") && /not found/.test(e)), "a digest.repos path that does not exist: one line, skipped (a stale Orca registration is silent)");
  check(errs.some((e) => /cannot read its board/.test(e)) && errs.length === 2, `an unreadable repo: one line, skipped (${errs.join(" | ")})`);
  check(res.code === 0, "exit 0");
  check(snap.join() === [tree(r.root), tree(other.root), tree(extra.root)].join(), "read-only across repos too");
  check(res.out.split("\n").filter((x) => x.startsWith("demo —")).length === 1, "this repo appears once although Orca lists it too");

  // no orca CLI: this repo and digest.repos, with one line about it
  const none = now(r, ["--all"], { extraEnv: { PATH: NO_ORCA } });
  const heads2 = none.out.split("\n").filter((x) => /^\S/.test(x));
  check(none.code === 0 && heads2.length === 2 && heads2[1].startsWith("listed —") && /not on PATH/.test(none.err), `without the orca CLI: this repo and digest.repos, one line about it (${heads2.join(" | ")})`);
  // orca failing
  r.setState({ faults: [{ when: "repo list", times: 9, kind: "error", code: "boom" }] });
  const bad = now(r, ["--all"]);
  check(bad.code === 0 && /repo list/.test(bad.err) && bad.out.startsWith("demo —"), "a failing `repo list` costs one line, not the digest");
}

done();
