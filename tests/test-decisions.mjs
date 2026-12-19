#!/usr/bin/env node
// decisions.mjs is the audit view of DECISION_POLICY.md: the only way to see, across every
// sprint and proposal, what was decided on the user's behalf. Covers: the full grammar,
// pre-policy lines (`(wave)`, `(train, auto)`), filters, ordering, the `THIN` flag for a
// taste decision missing its rejected option or undo, and that look-alike lines
// (non-decision parentheticals, template comments, code fences) are ignored.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "lite", "scripts", "sprint", "decisions.mjs");
const tmp = mkdtempSync(join(tmpdir(), "decisions-"));
let failed = 0;
const check = (c, m) => { if (!c) { failed++; console.error(`FAIL ${m}`); } };
const run = (...a) => execFileSync("node", [SCRIPT, "--root", tmp, ...a], { encoding: "utf8" });
const w = (rel, body) => { mkdirSync(dirname(join(tmp, rel)), { recursive: true }); writeFileSync(join(tmp, rel), body); };

try {
  check(/SUMMARY decisions: 0 of 0 shown/.test(run()), "empty repo reports 0 of 0");

  w("docs/sprints/in-progress/S-005-a.md", `# S-005: a

## Pre-Sprint Decisions

- 2026-11-10 (gated, taste, arbiter): use the existing retry helper — principle: decision ladder rung 2 — rejected: a new backoff module — undo: swap the call in src/x.ts
- 2026-11-11 (wave, mechanical, agent): keep the v2 schema — principle: ADR-004
- 2026-11-12 (gated wave, taste, orchestrator): name the table sessions_v2 — principle: explicit over clever
- 2026-11-09 (wave): batch size 50 — rationale from the planner
- 2026-11-08 (train, auto): reuse the queue — smaller blast radius
- 2026-11-07 (Tuesday): not a decision line
- 2026-11-06 (interactive, reserved, user): ship behind a flag — rejected: all at once
<!-- - 2026-01-01 (gated, taste, agent): inside a comment -->

\`\`\`
- 2026-01-02 (gated, taste, agent): inside a fence
\`\`\`
`);
  w("docs/sprints/done/archive/S-001-old.md", "## Pre-Sprint Decisions\n\n- 2026-10-01 (wave, in-flight): renamed the hook\n");
  w("docs/proposals/003-thing.md", "## Decision log\n\n- 2026-11-12 (gated, taste, arbiter): one queue not two — principle: KISS — rejected: per-tenant queues — undo: split by tenant id\n");
  w("docs/proposals/PROPOSAL_TEMPLATE.md", "- 2026-11-12 (gated, taste, agent): template example must be ignored\n");

  let out = run();
  check(/SUMMARY decisions: 8 of 8 shown — 1 mechanical, 4 taste, 1 reserved, 2 unclassified; 1 thin/.test(out), `summary counts wrong:\n${out}`);
  check(!/Tuesday|inside a comment|inside a fence|template example/.test(out), "look-alike lines must be ignored");
  const order = out.split("\n").filter((l) => /^\d{4}-/.test(l)).map((l) => l.slice(0, 10));
  check(order[0] === "2026-11-12" && order[order.length - 1] === "2026-10-01", `newest first: ${order.join(",")}`);
  check(/THIN docs\/sprints\/in-progress\/S-005-a\.md:\d+ — taste decision without a rejected option/.test(out), `a taste decision with no rejected option must be flagged THIN:\n${out}`);
  check((out.match(/^THIN /gm) ?? []).length === 1, "the pre-policy (train, auto) line is not THIN — it predates the grammar");
  check(/2026-11-08\s+taste\s+orchestrator\s+S-005: reuse the queue/.test(out), "(train, auto) reads as taste by the orchestrator");
  check(/2026-11-12\s+taste\s+orchestrator\s+S-005: name the table sessions_v2/.test(out), `a space-separated mode tag ("gated wave") must still be read — seen in a live run:\n${out}`);
  check(/principle: decision ladder rung 2 · rejected: a new backoff module · undo: swap the call in src\/x\.ts/.test(out), "principle / rejected / undo are parsed out");
  check(/docs\/proposals\/003-thing\.md:3/.test(out) && /003-thing: one queue not two/.test(out), "proposal decision logs are read, with file:line");

  out = run("--class", "taste", "--decider", "arbiter");
  check(/2 of 2 shown/.test(out) && !/sessions_v2/.test(out), `class + decider filters:\n${out}`);
  out = run("--since", "2026-11-11");
  check(/3 of 3 shown/.test(out), `--since filter:\n${out}`);
  out = run("--limit", "2");
  check(/2 of 8 shown/.test(out), `--limit:\n${out}`);
  const j = JSON.parse(run("--json", "--class", "reserved"));
  check(j.total === 1 && j.entries[0].decider === "user" && j.entries[0].rejected === "all at once" && j.counts.reserved === 1, "--json shape");

  // v1.18: a proposal's numbered Decisions register — `D-n` prefix, `owner`, wrapped lines
  w("docs/proposals/041-register.md", `## Decisions

- D-1 2026-11-20 (interactive, reserved, owner): cache in memory — changes: Direction — rejected: do nothing
- D-2 2026-11-21 (gated, taste, agent): TTL defaults to 60s — changes: Direction — principle: reversible
  — rejected: 5m — undo: change one constant
- D-3 2026-11-22 (interactive, taste, owner): back to 5m — changes: Direction — supersedes: D-2
`);
  out = run("--since", "2026-11-20");
  check(/3 of 3 shown — 0 mechanical, 2 taste, 1 reserved, 0 unclassified; 0 thin/.test(out), `numbered entries are read, owner = user, wrapped rejected/undo keep D-2 from being THIN:\n${out}`);
  check(/2026-11-20\s+reserved\s+user\s+041-register D-1: cache in memory\n/.test(out), `D-n is shown and the decision stops before "— changes:":\n${out}`);
  check(/changes: Direction · principle: reversible · rejected: 5m · undo: change one constant/.test(out), `wrapped parts are joined:\n${out}`);
  const jd = JSON.parse(run("--json", "--since", "2026-11-22"));
  check(jd.total === 1 && jd.entries[0].id === "D-3" && jd.entries[0].decider === "user" && jd.entries[0].supersedes === "D-2" && jd.entries[0].changes === "Direction", `--json carries id / changes / supersedes: ${JSON.stringify(jd.entries[0])}`);
  check(JSON.parse(run("--json", "--decider", "user", "--since", "2026-11-20")).total === 2, "--decider user finds owner decisions");

  // v1.21.0: --proposal NNN — the register plus every decision in a sprint serving it;
  // `— proposal: D-n` write-back links must name a register entry that exists.
  w("docs/proposals/041-register.md", `## Decisions

- D-1 2026-11-20 (interactive, reserved, owner): cache in memory — changes: Direction — rejected: do nothing
- D-2 2026-11-21 (gated, taste, agent): TTL defaults to 60s — changes: Direction — principle: reversible
  — rejected: 5m — undo: change one constant
- D-3 2026-11-22 (interactive, taste, owner): back to 5m — changes: Direction — supersedes: D-2
- D-4 2026-11-24 (interactive, reserved, owner): evict by size, not age — changes: Direction — source: S-041
`);
  w("docs/sprints/done/0000-0099/S-041-linked.md", `---
sprint: S-041
proposal: 041
---

## Pre-Sprint Decisions

- 2026-11-24 (interactive, reserved, user): evict by size, not age — rejected: age-based TTL — proposal: D-4
- 2026-11-25 (interactive, taste, user): log evictions at debug — rejected: info — undo: one line — proposal: D-9
- 2026-11-25 (wave, reserved, arbiter): drop the per-tenant cap — rejected: keep it — proposal: pending
`);
  w("docs/sprints/backlog/S-042-unlinked.md", `---
sprint: S-042
proposal: null
---

## Context

- Source: docs/proposals/041-register.md (stage 2)

## Pre-Sprint Decisions

- 2026-11-26 (interactive, reserved, user): add a size cap per tenant — rejected: one global cap
`);
  w("docs/sprints/backlog/S-043-elsewhere.md", "---\nsprint: S-043\nproposal: 7\n---\n\n## Pre-Sprint Decisions\n\n- 2026-11-27 (interactive, taste, user): unrelated — rejected: x — undo: y\n");
  out = run("--proposal", "41");
  check(/SUMMARY decisions: 8 of 8 shown/.test(out), `--proposal 41 = 4 register + 3 linked + 1 unlinked-but-citing:\n${out}`);
  check(/PENDING docs\/sprints\/done\/0000-0099\/S-041-linked\.md:\d+ — write-back to proposal 41 not yet made: drop the per-tenant cap/.test(out) && /1 pending; 1 dangling$/m.test(out), `proposal: pending is PENDING, not DANGLING:\n${out}`);
  check(!/unrelated/.test(out) && !/one queue not two/.test(out), `--proposal excludes other proposals' sprints and registers:\n${out}`);
  check(/S-042: add a size cap per tenant/.test(out), `an unlinked sprint citing the proposal is included:\n${out}`);
  check(/proposal: D-4/.test(out) && /source: S-041/.test(out), `write-back links are shown on both ends:\n${out}`);
  check(/DANGLING docs\/sprints\/done\/0000-0099\/S-041-linked\.md:\d+ — proposal: D-9 is not in proposal 41's ## Decisions/.test(out), `a write-back to a missing D-n is DANGLING:\n${out}`);
  check((out.match(/^DANGLING /gm) ?? []).length === 1 && /1 dangling$/m.test(out), `exactly one dangling (D-4 resolves):\n${out}`);
  const jp = JSON.parse(run("--json", "--proposal", "041"));
  check(jp.total === 8 && jp.pending.length === 1 && jp.dangling.length === 1 && jp.dangling[0].ref === "D-9" && jp.entries.every((e) => e.proposal === "41"), `--json --proposal shape: ${JSON.stringify(jp.dangling)}`);
  check(JSON.parse(run("--json", "--proposal", "41", "--since", "2026-11-25")).total === 3, "--proposal composes with --since");

  // v1.35.1: a sprint file's decision may wrap over indented lines like a register entry; its
  // tags on a later line must be read. A wrapped `— proposal: pending` was invisible to the
  // wave-close write-back sweep (seen in a live run), and a wrapped `— rejected:` read as THIN.
  const wrapped = mkdtempSync(join(tmpdir(), "decisions-wrap-"));
  try {
    mkdirSync(join(wrapped, "docs/sprints/done/0000-0099"), { recursive: true });
    mkdirSync(join(wrapped, "docs/proposals"), { recursive: true });
    writeFileSync(join(wrapped, "docs/proposals/050-w.md"), "## Decisions\n\n- D-1 2026-12-01 (interactive, reserved, owner): base — changes: Direction\n");
    writeFileSync(join(wrapped, "docs/sprints/done/0000-0099/S-050-w.md"), `---
sprint: S-050
proposal: 050
---

## Pre-Sprint Decisions

- 2026-12-15 (wave, mechanical, agent): the reserved prefix is exactly startswith("v3"), so
  every v3 name is refused — rejected: a regex for v3[-_.] — undo: restore the old check — proposal: pending.
- 2026-12-16 (gated, taste, arbiter): keep one queue — principle: KISS
  — rejected: two queues — undo: split it
`);
    const wout = execFileSync("node", [SCRIPT, "--root", wrapped, "--proposal", "50"], { encoding: "utf8" });
    check(/PENDING docs\/sprints\/done\/0000-0099\/S-050-w\.md:8 — write-back to proposal 50 not yet made: the reserved prefix is exactly startswith\("v3"\), so every v3 name is refused/.test(wout) && /1 pending; 0 dangling$/m.test(wout), `a wrapped sprint decision's proposal: pending is PENDING:\n${wout}`);
    check(/0 thin;/.test(wout) && /rejected: two queues · undo: split it/.test(wout), `a wrapped sprint decision's rejected / undo are read, not THIN:\n${wout}`);
  } finally {
    rmSync(wrapped, { recursive: true, force: true });
  }

  for (const bad of [["--class", "nope"], ["--since", "yesterday"], ["--limit", "0"], ["--decider", "me"], ["--proposal", "abc"]]) {
    const r = spawnSync("node", [SCRIPT, "--root", tmp, ...bad], { encoding: "utf8" });
    check(r.status === 1 && /usage:/.test(r.stderr), `bad args ${bad.join(" ")} should exit 1`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
if (failed) { console.error(`test-decisions: ${failed} check(s) failed`); process.exit(1); }
console.log("test-decisions: all checks passed");
