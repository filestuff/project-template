#!/usr/bin/env node
// Regression: sprint briefs reached execution with unfilled template text, deliverables
// without criteria, Consumes bullets nobody Produces, and risk:high sprints with no
// Production notes. plan-check.mjs lints the BRIEF before the sprint runs (close-check
// lints the record after); this pins its grammar rule by rule.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";

const SCRIPT = new URL("../lite/scripts/sprint/plan-check.mjs", import.meta.url).pathname;
const SPRINT_TEMPLATE = new URL("../lite/docs/sprints/SPRINT_TEMPLATE.md", import.meta.url).pathname;
const tmp = mkdtempSync(join(tmpdir(), "plan-check-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));

let seq = 0;
// Build a fake repo from {relpath: content}; always has two citeable source files.
function mkRoot(files = {}) {
  const root = join(tmp, `root${++seq}`);
  const all = {
    "src/a.js": Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n") + "\n",
    "src/b.js": "one\ntwo\nthree\n",
    // the lint reads the repo's own template to know which `{…}` strings are placeholders
    "docs/sprints/SPRINT_TEMPLATE.md": readFileSync(SPRINT_TEMPLATE, "utf8"),
    ...files,
  };
  for (const [rel, body] of Object.entries(all)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
}
function run(root, args = [], cwd = tmp) {
  try {
    const out = execFileSync("node", [SCRIPT, "--root", root, ...args], { encoding: "utf8", cwd, stdio: ["ignore", "pipe", "pipe"] });
    return { code: 0, out, err: "" };
  } catch (e) {
    return { code: e.status, out: e.stdout ?? "", err: e.stderr ?? "" };
  }
}
let failed = 0;
const check = (label, cond, extra = "") => {
  if (!cond) { failed++; console.error(`FAIL ${label}${extra ? `\n${extra}` : ""}`); }
};
const BL = "docs/sprints/backlog";

// --- sprint builder ---------------------------------------------------------------------------
const sprint = ({
  id = "S-001", points = "3", risk = "low", tier = "standard", depends = "[]", blocks = "[]", proposal = "null", stage = "null", kind = null,
  touches = "[]", deliverables, produces = "— none", consumes = "— none", notes = "", oq, risks, title,
  context = /^\d+$/.test(proposal) ? "- Source: — none\n- Binding constraints: — none" : "- Source: — none",
} = {}) => `---
sprint: ${id}
status: backlog
goal: Make the thing fast
short: Fast thing
tasks: null
proposal: ${proposal}
stage: ${stage}
${kind === null ? "" : `kind: ${kind}\n`}depends_on: ${depends}
blocks: ${blocks}
tags: []
${points === null ? "" : `story_points: ${points}\n`}${risk === null ? "" : `risk: ${risk}\n`}${tier === null ? "" : `tier: ${tier}\n`}plan_date: null
start_date: null
end_date: null
touches: ${touches}
---

# ${title ?? `${id}: Make it fast`}

<!-- a comment: path/to/thing {placeholder} - [ ] fake box; must be ignored -->

## Context

${context}

## Scope

### Deliverables

${deliverables ?? `1. **Add the cache**
   - Files: \`src/a.js\` (modified)
   - Acceptance criteria:
     - Automated:
       - [ ] \`npm test\` → 3 passed

2. **Wire it**
   - Files: \`src/b.js\` (modified)
   - Acceptance criteria:
     - Automated:
       - [ ] \`npm run lint\` → clean
`}
### Out of Scope

- nothing

## Interface Contract

### Produces

${produces}

### Consumes

${consumes}

## Testing

- [ ] RED: failing test written first

## Risks

${risks ?? `| Risk | Mitigation |
|------|-----------|
| Stale cache | TTL of 60s |
`}
${notes}## Open Questions

${oq ?? "- [ ] Which eviction policy? — options: LRU (recommended), FIFO"}
`;
const NOTES = `## Production notes

- Rollback: revert the commit; cache is rebuilt on next start, nothing lost
- Observability: log \`cache.hit_rate\`; alert below 50%
- Security: n/a — cache holds public data only

`;
const A = () => sprint({ id: "S-001", blocks: "[S-002]", produces: "- `Widget` — `src/a.js`: build(opts) returns a Widget" });
const B = (over = {}) => sprint({ id: "S-002", depends: "[S-001]", consumes: "- `Widget` from S-001 — `src/a.js`: build(opts) signature", ...over });
const twoSprints = (over = {}) => ({ [`${BL}/S-001-first.md`]: A(), [`${BL}/S-002-second.md`]: B(over) });

const rejects = (label, files, rule, args = [], expectSprint) => {
  const root = mkRoot(files);
  const r = run(root, args);
  check(`${label}: exits 5`, r.code === 5, r.out + r.err);
  check(`${label}: names ${rule}`, new RegExp(`FAIL ${rule} S-\\d+ L\\d+`).test(r.out), r.out);
  if (expectSprint) check(`${label}: attributed to ${expectSprint}`, new RegExp(`FAIL ${rule} ${expectSprint} `).test(r.out), r.out);
  return r;
};

// 1. valid two-sprint backlog
{
  const root = mkRoot(twoSprints());
  const r = run(root);
  check("valid two-sprint backlog exits 0", r.code === 0, r.out + r.err);
  check("summary line", /SUMMARY plan-check: ok — 2 sprint\(s\), 0 failure\(s\), 0 warning\(s\)/.test(r.out), r.out);
  const rc = run(root, [], root);
  check("works from the root as cwd and from an unrelated cwd", rc.code === 0, rc.out);
}

// 2. frontmatter-invalid
const fmCase = (label, over, patch) => {
  let body = sprint({ id: "S-001", ...over });
  if (patch) body = patch(body);
  return rejects(`frontmatter ${label}`, { [`${BL}/S-001-x.md`]: body }, "frontmatter-invalid");
};
fmCase("story_points 4", { points: "4" });
fmCase("story_points 0", { points: "0" });
fmCase("story_points missing", { points: null });
fmCase("risk medium", { risk: "medium" });
fmCase("tier huge", { tier: "huge" });
fmCase("depends_on not flow array", { depends: "S-002" });
fmCase("blocks bad id", { blocks: "[S-2x]" });
fmCase("sprint id mismatch", {}, (b) => b.replace("sprint: S-001", "sprint: S-002"));
fmCase("sprint not S-NNN", {}, (b) => b.replace("sprint: S-001", "sprint: sprint-one"));
rejects("no frontmatter", { [`${BL}/S-001-x.md`]: "# S-001: no frontmatter\n" }, "frontmatter-invalid");
for (const pts of ["1", "2", "3", "5", "8", "13"]) {
  const r = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint({ points: pts }) }));
  check(`story_points ${pts} is valid`, r.code === 0, r.out);
}

// 3. pre-1.11 file: no risk/tier keys
{
  const r = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint({ risk: null, tier: null }) }), ["--json"]);
  const j = JSON.parse(r.out);
  check("no risk/tier keys passes (read as low/standard)", r.code === 0 && j.sprints[0].risk === null && j.sprints[0].tier === null, r.out);
}

// 4. dependencies
rejects("dependency-unknown", { [`${BL}/S-002-second.md`]: B() }, "dependency-unknown", [], "S-002");
rejects("dependency-rejected", {
  [`${BL}/S-002-second.md`]: B({ consumes: "— none" }),
  "docs/sprints/rejected/S-001-old.md": A(),
}, "dependency-rejected", [], "S-002");
{
  const root = mkRoot({
    [`${BL}/S-002-second.md`]: B({ consumes: "— none" }),
    "docs/sprints/done/S-001-first.md": A(),
  });
  const r = run(root);
  check("dependency found in done/ passes", r.code === 0, r.out);
  const root2 = mkRoot({
    [`${BL}/S-002-second.md`]: B({ consumes: "— none" }),
    "docs/sprints/done/archive/S-001-first.md": A(),
  });
  check("dependency found in done/archive/ passes", run(root2).code === 0, run(root2).out);
  const root3 = mkRoot({
    [`${BL}/S-002-second.md`]: B({ consumes: "— none" }),
    "docs/sprints/in-progress/S-001-first.md": A(),
  });
  check("dependency found in in-progress/ passes", run(root3).code === 0, run(root3).out);
}

// 5. cycle (reported once)
{
  const files = {
    [`${BL}/S-001-first.md`]: sprint({ id: "S-001", depends: "[S-002]" }),
    [`${BL}/S-002-second.md`]: sprint({ id: "S-002", depends: "[S-001]" }),
  };
  const r = rejects("dependency-cycle", files, "dependency-cycle");
  check("cycle reported exactly once", (r.out.match(/FAIL dependency-cycle/g) ?? []).length === 1, r.out);
  check("cycle lists both ids", /S-001/.test(r.out.split("\n").find((l) => l.includes("dependency-cycle")) ?? "") && /S-002/.test(r.out.split("\n").find((l) => l.includes("dependency-cycle")) ?? ""), r.out);
  const three = {
    [`${BL}/S-001-a.md`]: sprint({ id: "S-001", depends: "[S-003]" }),
    [`${BL}/S-002-b.md`]: sprint({ id: "S-002", depends: "[S-001]" }),
    [`${BL}/S-003-c.md`]: sprint({ id: "S-003", depends: "[S-002]" }),
  };
  const r3 = run(mkRoot(three));
  check("3-cycle reported once", (r3.out.match(/FAIL dependency-cycle/g) ?? []).length === 1, r3.out);
}

// 6. placeholder-left
rejects("placeholder S-NNN title", { [`${BL}/S-001-x.md`]: sprint({ title: "S-NNN: [Sprint Name]" }) }, "placeholder-left");
rejects("placeholder path/to in backticks", { [`${BL}/S-001-x.md`]: sprint().replace("`src/a.js` (modified)", "`path/to/file` (new)") }, "placeholder-left");
rejects("placeholder brace", { [`${BL}/S-001-x.md`]: sprint().replace("- nothing", "- {the trust boundary or permission this touches and what enforces it}") }, "placeholder-left");
{
  // Braces that are NOT template placeholders are honest prose, not a lint failure.
  const r = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint().replace("- nothing", "- the handler returns {ok: true} and logs {userId}") }));
  check("prose braces that are not template placeholders pass", r.code === 0, r.out);
}
rejects("placeholder goal sentence", { [`${BL}/S-001-x.md`]: sprint().replace("goal: Make the thing fast", 'goal: One sentence describing what "done" looks like') }, "placeholder-left");
rejects("placeholder risks cells", { [`${BL}/S-001-x.md`]: sprint({ risks: "| Risk | Mitigation |\n|---|---|\n| Description | How to handle |\n" }) }, "placeholder-left");
rejects("placeholder feature name", { [`${BL}/S-001-x.md`]: sprint().replace("**Add the cache**", "**[Feature/Task Name]**") }, "placeholder-left");
{
  const body = sprint().replace("- nothing", "- the `{a: 1}` literal is out of scope\n\n```js\nconst o = {name};\n```");
  const r = run(mkRoot({ [`${BL}/S-001-x.md`]: body }));
  check("braces in code span / fence are not placeholders", r.code === 0, r.out);
}

// 7. deliverables / criteria
rejects("deliverables-missing", { [`${BL}/S-001-x.md`]: sprint({ deliverables: "Just prose, no numbered items.\n" }) }, "deliverables-missing");
{
  const r = rejects("criteria-missing", {
    [`${BL}/S-001-x.md`]: sprint({
      deliverables: `1. **Add the cache**
   - Acceptance criteria:
     - Automated:
       - [ ] \`npm test\` → ok

2. **Wire it**
   - Files: \`src/b.js\` (modified)
`,
    }),
  }, "criteria-missing");
  check("criteria-missing points at deliverable 2", /Wire it/.test(r.out) && !/Add the cache/.test(r.out), r.out);
}

// 8. contract-unproduced
{
  const r = rejects("contract: identifier not in Produces", twoSprints({ consumes: "- `Gadget` from S-001 — `src/a.js`: signature" }), "contract-unproduced", [], "S-002");
  check("names the missing identifier", /Gadget/.test(r.out), r.out);
}
rejects("contract: source not in depends_on", {
  [`${BL}/S-001-first.md`]: A(),
  [`${BL}/S-002-second.md`]: B({ depends: "[]", consumes: "- `Widget` from S-001 — `src/a.js`: sig" }),
}, "contract-unproduced", [], "S-002");
rejects("contract: no source sprint", twoSprints({ consumes: "- `Widget` — `src/a.js`: sig" }), "contract-unproduced", [], "S-002");
{
  const r = run(mkRoot({
    [`${BL}/S-002-second.md`]: B({ consumes: "- `Anything` from S-001 — `src/a.js`: sig" }),
    "docs/sprints/done/S-001-first.md": A(),
  }));
  check("contract: dependency in done/ only checks (a)", r.code === 0, r.out);
  const r2 = run(mkRoot({
    [`${BL}/S-002-second.md`]: B({ depends: "[]", consumes: "- `Anything` from S-001 — `src/a.js`: sig" }),
    "docs/sprints/done/S-001-first.md": A(),
  }));
  check("contract: dependency in done/ still needs (a)", r2.code === 5 && /contract-unproduced/.test(r2.out), r2.out);
  const none = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint({ produces: "none", consumes: "none" }) }));
  check("Consumes/Produces bodies of none pass", none.code === 0, none.out);
}

// 9. production notes
{
  const bad = rejects("production-notes missing section", { [`${BL}/S-001-x.md`]: sprint({ risk: "high" }) }, "production-notes-missing");
  const ok = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint({ risk: "high", notes: NOTES }) }));
  check("risk: high with Production notes passes", ok.code === 0, ok.out);
  const low = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint({ risk: "low" }) }));
  check("risk: low needs no Production notes", low.code === 0, low.out);
  rejects("production-notes missing bullet", { [`${BL}/S-001-x.md`]: sprint({ risk: "high", notes: NOTES.replace(/- Observability:[^\n]*\n/, "") }) }, "production-notes-missing");
  rejects("production-notes bare n/a", { [`${BL}/S-001-x.md`]: sprint({ risk: "high", notes: NOTES.replace("n/a — cache holds public data only", "n/a") }) }, "production-notes-missing");
  rejects("production-notes empty bullet", { [`${BL}/S-001-x.md`]: sprint({ risk: "high", notes: NOTES.replace(/- Rollback:[^\n]*/, "- Rollback:") }) }, "production-notes-missing");
  void bad;
}

// 9b. safety fact for risk: high (1.25.0) — a WARNING only, never a failure
{
  const planned = (body) => body.replace("plan_date: null", "plan_date: 2026-12-01");
  const withFact = (line) => NOTES + "- Safe because: " + line + "\n\n";
  const only = (label, body, expect, args = ["--json"]) => {
    const r = run(mkRoot({ [`${BL}/S-001-x.md`]: body }), args);
    let j = null; try { j = JSON.parse(r.out); } catch { /* text mode */ }
    const warns = j ? j.sprints[0].warnings.filter((w) => w.rule === "safety-fact-missing") : [];
    check(`${label}: exits 0 (a warning, never a failure)`, r.code === 0, r.out + r.err);
    check(`${label}: ${expect ? "warns safety-fact-missing" : "no safety-fact warning"}`, expect ? warns.length === 1 : warns.length === 0, r.out);
    return { r, warns };
  };
  // pre-1.25.0 shape: planned, high risk, three Production-notes bullets and no Safe because
  const old = only("planned high-risk brief without Safe because (old shape)", planned(sprint({ risk: "high", notes: NOTES })), true);
  check("the old-shape high-risk brief has no FAIL at all", old.r.code === 0 && JSON.parse(old.r.out).sprints[0].failures.length === 0, old.r.out);
  only("unplanned (plan_date null) high-risk brief is not warned", sprint({ risk: "high", notes: NOTES }), false);
  only("risk: low is not warned", planned(sprint({ risk: "low" })), false);
  only("planned high-risk brief with a leveled, specific Safe because", planned(sprint({ risk: "high", notes: withFact("[ran] the new guard only drops already-expired cache entries — `node scripts/check-ttl.mjs` → 12/12 expired, 0 live dropped") })), false);
  only("an [unproven] level is accepted when stated", planned(sprint({ risk: "high", notes: withFact("[unproven] no staging data of this shape — reasoned from src/a.js:4 only") })), false);
  only("Safe because with no level warns", planned(sprint({ risk: "high", notes: withFact("the guard only drops expired entries (src/a.js:4)") })), true);
  only("Safe because left as the template placeholder warns", planned(sprint({ risk: "high", notes: withFact("[read] <the single fact> ") })), true);
  only("Safe because with a bare n/a warns", planned(sprint({ risk: "high", notes: withFact("[read] n/a") })), true);
  const t = run(mkRoot({ [`${BL}/S-001-x.md`]: planned(sprint({ risk: "high", notes: NOTES })) }));
  check("text mode prints the WARN line and the SUMMARY counts it", t.code === 0 && /WARN safety-fact-missing S-001/.test(t.out) && /1 warning\(s\)/.test(t.out), t.out);
}

// 10. open-question-vague
rejects("open-question-vague", { [`${BL}/S-001-x.md`]: sprint({ oq: "- [ ] How should errors be handled?" }) }, "open-question-vague");
{
  const r = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint({ oq: "- [x] Settled already\n- [ ] Pick one — options: A, B" }) }));
  check("checked questions and questions with options: pass", r.code === 0, r.out);
}

// 11. citations
{
  const r = rejects("citation to missing file", { [`${BL}/S-001-x.md`]: sprint().replace("- nothing", "- see src/nope.js:4") }, "citation-unresolved");
  rejects("citation past end of file", { [`${BL}/S-001-x.md`]: sprint().replace("- nothing", "- see `src/b.js:40`") }, "citation-unresolved");
  void r;
  const ok = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint().replace("- nothing", "- see src/b.js:3, `src/a.js:2-5`, http://localhost:3000/x at 12:30, commit S-001: x") }));
  check("valid citations / URL / time / commit grammar pass", ok.code === 0, ok.out);
}

// 12. touches WARN only when claims.mjs exists
{
  const lite = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint() }));
  check("no claims.mjs: no touches warning", lite.code === 0 && !/touches-empty/.test(lite.out), lite.out);
  const full = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint(), "scripts/sprint/claims.mjs": "// stub\n" }));
  check("claims.mjs present: touches-empty is a WARN and exits 0", full.code === 0 && /WARN touches-empty S-001 L\d+/.test(full.out) && /1 warning\(s\)/.test(full.out), full.out);
  const filled = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint({ touches: "[src/a.js]" }), "scripts/sprint/claims.mjs": "// stub\n" }));
  check("claims.mjs present + touches filled: no warning", filled.code === 0 && !/touches-empty/.test(filled.out), filled.out);
}

// 12b. touches entries: one layer of quoting is fine; what survives must be a real claim
{
  const T = { "scripts/sprint/claims.mjs": "// stub\n", "scripts/sprint/claims-tokens.json": JSON.stringify({ tokens: { deps: ["package.json"] } }) };
  const block = (...entries) => sprint({ touches: "" }).replace(/^touches:.*$/m, `touches:\n${entries.map((e) => `  - ${e}`).join("\n")}`);
  const good = run(mkRoot({ [`${BL}/S-001-x.md`]: block('"src/a.js"', "'src/b.js'", "src/new.js   # a new file", "deps", "src/**"), ...T }));
  check("quoted, commented, new-file, token and prefix entries pass", good.code === 0 && !/touches-/.test(good.out), good.out);
  rejects("doubly quoted entry", { [`${BL}/S-001-x.md`]: block(`'"src/a.js"'`), ...T }, "touches-malformed");
  rejects("flow entry with a bracket left in", { [`${BL}/S-001-x.md`]: sprint({ touches: "[src/a.js, [src/b.js]]" }), ...T }, "touches-malformed");
  rejects("unknown token-shaped entry", { [`${BL}/S-001-x.md`]: block("depz"), ...T }, "touches-unresolved");
  const warnOnly = run(mkRoot({ [`${BL}/S-001-x.md`]: block("nopkg/thing.js"), ...T }));
  check("a path under a missing top-level dir is a WARN", warnOnly.code === 0 && /WARN touches-unresolved/.test(warnOnly.out), warnOnly.out);
  const liteRoot = run(mkRoot({ [`${BL}/S-001-x.md`]: block(`'"src/a.js"'`) }));
  check("lite tier (no claims.mjs): touches entries are not linted", liteRoot.code === 0, liteRoot.out);
}

// 13. explicit ids
{
  const root = mkRoot({
    [`${BL}/S-001-first.md`]: sprint({ id: "S-001", points: "4" }), // broken, but not asked for
    "docs/sprints/in-progress/S-002-second.md": sprint({ id: "S-002" }),
  });
  const r = run(root, ["S-002"]);
  check("explicit id finds a sprint in in-progress/ and ignores other backlog files", r.code === 0 && /1 sprint\(s\)/.test(r.out), r.out);
  const r2 = run(root, ["S-001"]);
  check("explicit id lints just that sprint", r2.code === 5 && /frontmatter-invalid S-001/.test(r2.out), r2.out);
  const r3 = run(root, ["S-099"]);
  check("unknown id exits 1", r3.code === 1 && /S-099/.test(r3.err), r3.out + r3.err);
  const done = run(mkRoot({ "docs/sprints/done/S-005-old.md": sprint({ id: "S-005" }) }), ["S-005"]);
  check("an id that exists only in done/ is unknown for linting", done.code === 1, done.out);
  const nobl = run(join(tmp, "nonexistent-root"));
  check("no backlog directory exits 1", nobl.code === 1, nobl.out + nobl.err);
  const empty = mkRoot({});
  mkdirSync(join(empty, BL), { recursive: true });
  check("empty backlog exits 0", run(empty).code === 0);
  const bad = run(mkRoot({}), ["bogus"]);
  check("non-id positional exits 1", bad.code === 1, bad.out + bad.err);
}

// 14. --json
{
  const r = run(mkRoot(twoSprints()), ["--json"]);
  let j; try { j = JSON.parse(r.out); } catch { j = null; }
  check("--json parses", j !== null, r.out);
  check("--json shape", j && j.ok === true && j.failures === 0 && j.record === null && j.sprints.length === 2
    && j.sprints[1].sprint === "S-002" && j.sprints[1].risk === "low" && j.sprints[1].tier === "standard"
    && Array.isArray(j.sprints[1].failures) && Array.isArray(j.sprints[1].warnings) && typeof j.sprints[1].file === "string", r.out);
  const b = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint({ points: "4" }) }), ["--json"]);
  const jb = JSON.parse(b.out);
  check("--json failure entries", b.code === 5 && jb.ok === false && jb.failures === 1 && jb.sprints[0].failures[0].rule === "frontmatter-invalid" && typeof jb.sprints[0].failures[0].line === "number", b.out);
}

// 15. THE SHIPPED TEMPLATE must never pass
{
  const r = run(mkRoot({ [`${BL}/S-001-x.md`]: readFileSync(SPRINT_TEMPLATE, "utf8") }));
  check("shipped SPRINT_TEMPLATE.md as S-001-x.md exits 5", r.code === 5, r.out);
  check("template: placeholder-left", /FAIL placeholder-left S-001/.test(r.out), r.out);
  check("template: frontmatter-invalid", /FAIL frontmatter-invalid S-001/.test(r.out), r.out);
}

// 16. --record
const RECORD = (over = {}) => `# Proposal 007: Cache

**Status**: active (stage 1/1)

## Problem

Slow.

## Plan record

<!-- ${over.comment ?? ""} -->

### 2026-09-01 — stage 1 breakdown (S-001..S-002)

${over.coverage ?? "| Requirement | Sprint |\n|---|---|\n| cache | S-001 |\n| wiring | S-002 |\n"}
${over.tail ?? "NO UNRESOLVED DECISIONS"}
`;
const withRecord = (rec, name = "007-cache.md", files = twoSprints()) => {
  const root = mkRoot({ ...files, [`docs/proposals/${name}`]: rec });
  return { root, rec: `docs/proposals/${name}` };
};
{
  const { root, rec } = withRecord(RECORD());
  const r = run(root, ["--record", rec]);
  check("valid record exits 0", r.code === 0, r.out + r.err);
  const rj = JSON.parse(run(root, ["--record", rec, "--json"]).out);
  check("--json record object present and ok", rj.record && rj.record.ok === true && Array.isArray(rj.record.failures), JSON.stringify(rj.record));
  const abs = run(root, ["--record", join(root, rec)]);
  check("absolute --record path works", abs.code === 0, abs.out);
}
const recordRejects = (label, rec, rule, name) => {
  const { root, rec: p } = withRecord(rec, name);
  const r = run(root, ["--record", p]);
  check(`${label}: exits 5`, r.code === 5, r.out + r.err);
  check(`${label}: names ${rule}`, new RegExp(`FAIL ${rule} record L\\d+`).test(r.out), r.out);
};
recordRejects("record-missing", "# Proposal 007\n\n## Problem\n\nSlow.\n", "record-missing");
recordRejects("record-missing (heading only inside a comment)", "# P\n\n<!-- ## Plan record\n\n### 2026 — x\n\n| a | S-001 |\n\nNO UNRESOLVED DECISIONS\n-->\n", "record-missing");
recordRejects("record-coverage-missing", RECORD({ coverage: "Sprints were created." }), "record-coverage-missing");
recordRejects("record-coverage-missing (table without S-ids)", RECORD({ coverage: "| Requirement | Sprint |\n|---|---|\n| cache | none yet |\n" }), "record-coverage-missing");
recordRejects("record-sentinel-missing", RECORD({ tail: "All decisions are made." }), "record-sentinel-missing");
recordRejects("record-sentinel-missing (sentinel not last)", RECORD({ tail: "NO UNRESOLVED DECISIONS\n\nSee also notes." }), "record-sentinel-missing");
recordRejects("record-unresolved", RECORD({ tail: "UNRESOLVED DECISIONS:\n- which store to use?\n- who owns rollout?" }), "record-unresolved");
{
  // latest entry wins for the coverage map
  const rec = `# P\n\n## Plan record\n\n### 2026-09-01 — stage 1 breakdown\n\n| a | S-001 |\n\n### 2026-09-05 — recut\n\nNothing mapped here.\n\nNO UNRESOLVED DECISIONS\n`;
  const { root, rec: p } = withRecord(rec);
  const r = run(root, ["--record", p]);
  check("coverage map must be in the LATEST entry", r.code === 5 && /record-coverage-missing/.test(r.out), r.out);
}
{
  // coverage-ghost: backlog sprints citing the record's proposal number
  const files = {
    [`${BL}/S-001-first.md`]: sprint({ id: "S-001", proposal: "7", blocks: "[S-002]", produces: "- `Widget` — `src/a.js`: sig" }),
    [`${BL}/S-002-second.md`]: B({ proposal: "7" }),
  };
  const ghost = { [`${BL}/S-003-third.md`]: sprint({ id: "S-003", proposal: "7" }) };
  const other = { [`${BL}/S-004-fourth.md`]: sprint({ id: "S-004", proposal: "8" }) };
  const ok = withRecord(RECORD(), "007-cache.md", { ...files, ...other });
  const r = run(ok.root, ["--record", ok.rec]);
  check("coverage-ghost: all proposal-7 sprints covered (proposal 8 ignored) passes", r.code === 0, r.out);
  const bad = withRecord(RECORD(), "007-cache.md", { ...files, ...ghost });
  const rb = run(bad.root, ["--record", bad.rec]);
  check("coverage-ghost: uncovered backlog sprint fails", rb.code === 5 && /FAIL coverage-ghost S-003 L\d+/.test(rb.out), rb.out);
  const re = run(bad.root, ["--record", bad.rec, "S-001", "S-002"]);
  check("coverage-ghost: not applied in explicit-id mode", re.code === 0, re.out);
  const noRec = run(bad.root);
  check("coverage-ghost: not applied without --record", noRec.code === 0, noRec.out);
  const numeric = withRecord(RECORD(), "7-cache.md", { ...files, ...ghost });
  check("coverage-ghost: proposal number compared numerically (7 vs 007)", run(numeric.root, ["--record", numeric.rec]).code === 5);
  const prefixTrap = withRecord(RECORD(), "007-cache.md", { [`${BL}/S-001-first.md`]: sprint({ id: "S-001", proposal: "7" }) });
  const rp = run(prefixTrap.root, ["--record", prefixTrap.rec]);
  check("coverage-ghost: S-001 is covered by the S-001 mention (word-bounded)", rp.code === 0, rp.out);
}
{
  // v1.21.0: /plan amend appends a one-sprint entry; coverage-ghost reads it with the entry it follows
  const files = {
    [`${BL}/S-001-first.md`]: sprint({ id: "S-001", proposal: "7", blocks: "[S-002]", produces: "- `Widget` — `src/a.js`: sig" }),
    [`${BL}/S-002-second.md`]: B({ proposal: "7" }),
    [`${BL}/S-003-third.md`]: sprint({ id: "S-003", proposal: "7" }),
  };
  const amend = (id, gap) => `### 2026-09-10 — amend (${id}) — ${gap}\n\nExpected: x. Found: y.\n\n| Requirement | Sprint |\n|---|---|\n| ${gap} | ${id} |\n\nNO UNRESOLVED DECISIONS\n`;
  const withAmend = RECORD({ tail: `NO UNRESOLVED DECISIONS\n\n${amend("S-003", "eviction")}`.replace(/\nNO UNRESOLVED DECISIONS\n$/, "\nNO UNRESOLVED DECISIONS") });
  const ok = withRecord(withAmend, "007-cache.md", files);
  const r = run(ok.root, ["--record", ok.rec]);
  check("coverage-ghost: an amend entry covers its sprint and keeps the breakdown's", r.code === 0, r.out + r.err);
  const two = withRecord(RECORD({ tail: `NO UNRESOLVED DECISIONS\n\n${amend("S-003", "eviction")}\n${amend("S-004", "metrics")}`.replace(/\n+$/, "") }), "007-cache.md", { ...files, [`${BL}/S-004-fourth.md`]: sprint({ id: "S-004", proposal: "7" }) });
  const r2 = run(two.root, ["--record", two.rec]);
  check("coverage-ghost: consecutive amend entries all count", r2.code === 0, r2.out + r2.err);
  const unlisted = withRecord(withAmend, "007-cache.md", { ...files, [`${BL}/S-005-fifth.md`]: sprint({ id: "S-005", proposal: "7" }) });
  const r3 = run(unlisted.root, ["--record", unlisted.rec]);
  check("coverage-ghost: a sprint in no entry still fails after an amend", r3.code === 5 && /FAIL coverage-ghost S-005/.test(r3.out), r3.out);
  const recutAfter = RECORD({ tail: `NO UNRESOLVED DECISIONS\n\n${amend("S-003", "eviction")}\n### 2026-09-12 — recut (S-002 → S-006)\n\n| wiring | S-006 |\n\nNO UNRESOLVED DECISIONS` });
  const r4 = run(withRecord(recutAfter, "007-cache.md", files).root, ["--record", "docs/proposals/007-cache.md"]);
  check("coverage-ghost: a later recut resets the window (amend entries before it no longer count)", r4.code === 5 && /FAIL coverage-ghost S-003/.test(r4.out), r4.out);
}
{
  // v1.18: a proposal's records may live beside it, in <proposal>/record.md
  const CORE = "---\nstatus: active\nrigor: light\ncreated: 2026-09-01\n---\n\n# Proposal 007: Cache\n\n## Problem\n\nSlow.\n";
  const SIDE = RECORD().replace(/^[\s\S]*?(?=## Plan record)/, "# Record — proposal 007\n\n");
  const files = {
    [`${BL}/S-001-first.md`]: sprint({ id: "S-001", proposal: "7", blocks: "[S-002]", produces: "- `Widget` — `src/a.js`: sig" }),
    [`${BL}/S-002-second.md`]: B({ proposal: "7" }),
  };
  const side = { "docs/proposals/007-cache/record.md": SIDE };
  const ok = withRecord(CORE, "007-cache.md", { ...files, ...side });
  const r = run(ok.root, ["--record", ok.rec]);
  check("record folder: the core path resolves <proposal>/record.md", r.code === 0, r.out + r.err);
  const rj = JSON.parse(run(ok.root, ["--record", ok.rec, "--json"]).out);
  check("record folder: --json names the file actually read", rj.record && rj.record.ok === true && /007-cache\/record\.md$/.test(rj.record.file), JSON.stringify(rj.record));
  const direct = run(ok.root, ["--record", "docs/proposals/007-cache/record.md"]);
  check("record folder: record.md may be passed directly", direct.code === 0, direct.out + direct.err);
  const ghost = { [`${BL}/S-003-third.md`]: sprint({ id: "S-003", proposal: "7" }) };
  const bad = withRecord(CORE, "007-cache.md", { ...files, ...side, ...ghost });
  for (const arg of [bad.rec, "docs/proposals/007-cache/record.md"]) {
    const rb = run(bad.root, ["--record", arg]);
    check(`record folder: coverage-ghost still fires via ${arg}`, rb.code === 5 && /FAIL coverage-ghost S-003 L\d+/.test(rb.out), rb.out);
  }
  const noSection = withRecord(RECORD(), "007-cache.md", { ...files, "docs/proposals/007-cache/record.md": "## Review record\n\nREVIEW: PASS\n" });
  check("record folder: a record.md without ## Plan record falls back to the proposal", run(noSection.root, ["--record", noSection.rec]).code === 0);
  const neither = withRecord(CORE, "007-cache.md", { ...files, "docs/proposals/007-cache/record.md": "## Review record\n\nREVIEW: PASS\n" });
  const rn = run(neither.root, ["--record", neither.rec]);
  check("record folder: no Plan record anywhere is record-missing", rn.code === 5 && /record-missing/.test(rn.out), rn.out);
}
{
  const missing = run(mkRoot(twoSprints()), ["--record", "docs/proposals/nope.md"]);
  check("unreadable --record exits 1", missing.code === 1, missing.out + missing.err);
}

// tiers — four values; both ends are earned: routine must meet its checklist, complex/critical must name a signal
{
  const withReason = (body, reason) => body.replace(/^tier: (\w+)$/m, (m) => `${m}\ntier_reason: ${reason}`);
  for (const t of ["routine", "standard", "complex", "critical"]) {
    const body = withReason(sprint({ tier: t, points: "2", oq: "— none" }), "follows src/a.js:1-3 — same shape");
    const r = run(mkRoot({ [`${BL}/S-001-x.md`]: body }));
    check(`tier ${t} with a reason is valid`, r.code === 0, r.out);
  }
  rejects("tier: routine without a reason", { [`${BL}/S-001-x.md`]: sprint({ tier: "routine", points: "2", oq: "— none" }) }, "tier-unjustified");
  rejects("tier: routine with tier_reason: null", { [`${BL}/S-001-x.md`]: withReason(sprint({ tier: "routine", points: "2", oq: "— none" }), "null") }, "tier-unjustified");
  rejects("tier: routine on a 5-point sprint", { [`${BL}/S-001-x.md`]: withReason(sprint({ tier: "routine", points: "5", oq: "— none" }), "follows src/a.js:1") }, "tier-unjustified");
  {
    const r = run(mkRoot({ [`${BL}/S-001-x.md`]: withReason(sprint({ tier: "routine", points: "2", risk: "high", notes: NOTES, oq: "— none" }), "follows src/a.js:1") }));
    check("tier: routine with risk: high is rejected", r.code === 5 && /tier-unjustified.*risk: high/.test(r.out), r.out);
  }
  {
    const r = run(mkRoot({ [`${BL}/S-001-x.md`]: withReason(sprint({ tier: "routine", points: "2", oq: "- [ ] Which cache? — options: A lru, B ttl" }), "follows src/a.js:1") }));
    check("tier: routine with an open question is rejected", r.code === 5 && /tier-unjustified.*open question/.test(r.out), r.out);
    const ok = run(mkRoot({ [`${BL}/S-001-x.md`]: withReason(sprint({ tier: "standard", points: "2", oq: "- [ ] Which cache? — options: A lru, B ttl" }), "x") }));
    check("the same open question on a standard sprint is fine", ok.code === 0, ok.out);
  }
  for (const t of ["complex", "critical"]) {
    rejects(`tier: ${t} without a reason`, { [`${BL}/S-001-x.md`]: sprint({ tier: t }) }, "tier-unreasoned");
    rejects(`tier: ${t} with tier_reason: null`, { [`${BL}/S-001-x.md`]: withReason(sprint({ tier: t }), "null") }, "tier-unreasoned");
    const r = run(mkRoot({ [`${BL}/S-001-x.md`]: withReason(sprint({ tier: t, risk: "high", notes: NOTES }), "new retry state machine across two services") }));
    check(`tier: ${t} with a reason on a high-risk sprint is valid`, r.code === 0, r.out);
  }
  {
    const r = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint({ tier: "standard" }) }));
    check("tier: standard needs no reason and does not warn", r.code === 0 && !/tier-un/.test(r.out), r.out);
  }
}

// proposal anchor (v1.21.0): an unlinked citation warns; a linked sprint must carry its constraints
{
  const cites = "- Source: `docs/proposals/007-cache.md` (stage 1/2 — gate on completion: keep it?)";
  const r = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint({ context: cites }) }));
  check("proposal-unlinked: a body citation with proposal: null warns, does not fail", r.code === 0 && /WARN proposal-unlinked S-001 L\d+/.test(r.out), r.out);
  const once = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint({ context: `${cites}\n- Why: see docs/proposals/007-cache.md again` }) }));
  check("proposal-unlinked: reported once per sprint", (once.out.match(/proposal-unlinked/g) ?? []).length === 1, once.out);
  const linked = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint({ proposal: "7", context: `${cites}\n- Binding constraints: — none` }) }));
  check("proposal-unlinked: silent once proposal: is set", linked.code === 0 && !/proposal-unlinked/.test(linked.out), linked.out);
  const inComment = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint({ context: "- Source: — none\n<!-- was docs/proposals/007-cache.md -->" }) }));
  check("proposal-unlinked: a citation inside an HTML comment is ignored", !/proposal-unlinked/.test(inComment.out), inComment.out);

  rejects("constraints-missing: proposal set, no Binding constraints line", { [`${BL}/S-001-x.md`]: sprint({ proposal: "7", context: cites }) }, "constraints-missing", [], "S-001");
  rejects("constraints-missing: an empty Binding constraints line", { [`${BL}/S-001-x.md`]: sprint({ proposal: "7", context: `${cites}\n- Binding constraints:` }) }, "constraints-missing");
  for (const [label, line] of [
    ["inline value", "- Binding constraints: Node 20 only (proposal §Constraints)"],
    ["`— none`", "- Binding constraints: — none"],
    ["bold label", "- **Binding constraints**: p95 < 200 ms"],
    ["indented sub-list", "- Binding constraints:\n  - Node 20 only\n  - no new datastore"],
  ]) {
    const ok = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint({ proposal: "7", context: `${cites}\n${line}` }) }));
    check(`constraints-missing: passes with ${label}`, ok.code === 0, ok.out);
  }
  const unlinked = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint({ context: "- Source: — none" }) }));
  check("constraints-missing: not applied to a standalone sprint", unlinked.code === 0 && !/constraints-missing/.test(unlinked.out), unlinked.out);
}

// kind: spike (v1.33) — an optional key; absent means an ordinary build sprint
{
  const ok = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint({ kind: "spike", points: "2" }) }));
  check("kind: spike is accepted", ok.code === 0, ok.out);
  const none = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint({}) }));
  check("a sprint with no kind key still passes", none.code === 0, none.out);
  const nul = run(mkRoot({ [`${BL}/S-001-x.md`]: sprint({ kind: "null" }) }));
  check("kind: null reads as absent", nul.code === 0, nul.out);
  rejects("kind: build is not a value", { [`${BL}/S-001-x.md`]: sprint({ kind: "build" }) }, "frontmatter-invalid");
  rejects("kind: a typo", { [`${BL}/S-001-x.md`]: sprint({ kind: "spke" }) }, "frontmatter-invalid");
}

// sizing rules (v1.33): the 5-point floor and the stage estimate. They bind only what opts in —
// an entry with a `Sizing:` line, a stage block with an `Estimate:` line.
{
  const PROPOSAL = (est, record) => `---
status: active
rigor: standard
created: 2026-09-01
---

# Proposal 007: Cache

## Status

| Stage | Outcome | Gate question | State |
|---|---|---|---|
| 1 | faster reads | is the hit rate high enough? | planned (S-001..S-002) |
| 2 | warm restarts | — | pending |

## Stages

### Stage 1 — Cache
- Delivers: faster reads
${est === null ? "" : `- Estimate: ${est}\n`}- Tests: that a map is enough
- Gate: is the hit rate high enough?
  - Options: A, stop here
  - Evidence: hit rate

## Plan record

${record}
`;
  const ENTRY = (heading, body = "", tail = "NO UNRESOLVED DECISIONS") => `### ${heading}\n\n| Requirement | Sprint |\n|---|---|\n| cache | S-001 |\n| wiring | S-002 |\n\n${body}${tail}`;
  const sp = (id, points, over = {}) => sprint({ id, points, proposal: "7", stage: "1", ...over });
  const files = (pts, extra = {}) => ({
    [`${BL}/S-001-first.md`]: sp("S-001", pts[0]),
    [`${BL}/S-002-second.md`]: sp("S-002", pts[1]),
    ...extra,
  });
  const go = (est, record, f) => {
    const root = mkRoot({ ...f, "docs/proposals/007-cache.md": PROPOSAL(est, record) });
    return run(root, ["--record", "docs/proposals/007-cache.md"]);
  };
  const BREAK = "2026-09-01 — stage 1 breakdown (S-001..S-002)";

  // the 5-point floor
  const okAll = go("2–3 sprints", ENTRY(BREAK, "- Sizing: all sprints are 5–8 points\n\n"), files(["5", "8"]));
  check("sizing: two sprints at 5 and 8 points with a Sizing line pass", okAll.code === 0, okAll.out);
  const missing = go("2–3 sprints", ENTRY(BREAK), files(["5", "8"]));
  check("sizing: a stage with an Estimate and an entry with no Sizing line fails", missing.code === 5 && /FAIL record-sizing-missing record L\d+/.test(missing.out), missing.out);
  const bare = go("2–3 sprints", ENTRY(BREAK, "- Sizing: under 5 points: S-002 (3)\n\n"), files(["5", "3"]));
  check("sizing: a 3-point sprint named without a reason fails", bare.code === 5 && /FAIL record-undersized record L\d+: S-002 is 3 points/.test(bare.out), bare.out);
  const unnamed = go("2–3 sprints", ENTRY(BREAK, "- Sizing: all sprints are 5–8 points\n\n"), files(["5", "3"]));
  check("sizing: a 3-point sprint the Sizing block never names fails", unnamed.code === 5 && /FAIL record-undersized record L\d+: S-002/.test(unnamed.out), unnamed.out);
  const reasoned = go("2–3 sprints", ENTRY(BREAK, "- Sizing: under 5 points\n  - S-002 (3) — S-003 is blocked on it and merging would hold that one up\n\n"), files(["5", "3"]));
  check("sizing: a 3-point sprint with a reason in the Sizing block passes", reasoned.code === 0, reasoned.out);
  const inline = go("2–3 sprints", ENTRY(BREAK, "- Sizing: S-002 (3) — blocks S-001 and merging would hold S-001 up\n\n"), files(["5", "3"]));
  check("sizing: a reason on the Sizing line itself passes", inline.code === 0, inline.out);
  const spike = go("2–3 sprints", ENTRY(BREAK, "- Sizing: all sprints are 5–8 points, the spike excepted\n\n"), { [`${BL}/S-001-first.md`]: sp("S-001", "5"), [`${BL}/S-002-second.md`]: sp("S-002", "2", { kind: "spike" }) });
  check("sizing: a kind: spike sprint under 5 points needs no reason", spike.code === 0, spike.out);

  const hard = go("2–3 sprints", ENTRY(BREAK, "- Sizing: all sprints are 5–8 points, the hardening sprint excepted\n\n"), { [`${BL}/S-001-first.md`]: sp("S-001", "5"), [`${BL}/S-002-second.md`]: sp("S-002", "2").replace("tags: []", "tags: [hardening]") });
  check("sizing: a hardening-tagged sprint under 5 points needs no reason", hard.code === 0, hard.out);
  const hardBlock = go("2–3 sprints", ENTRY(BREAK, "- Sizing: all sprints are 5–8 points\n\n"), { [`${BL}/S-001-first.md`]: sp("S-001", "5"), [`${BL}/S-002-second.md`]: sp("S-002", "2").replace("tags: []", "tags:\n  - hardening") });
  check("sizing: the hardening tag is read from a block list too", hardBlock.code === 0, hardBlock.out);

  // pre-existing records and stages are not bound
  const oldStage = go(null, ENTRY(BREAK), files(["3", "2"]));
  check("pre-existing: a stage with no Estimate and no Sizing line passes with 3- and 2-point sprints", oldStage.code === 0, oldStage.out);
  const unstaged = withRecord(RECORD(), "007-cache.md", { [`${BL}/S-001-first.md`]: sp("S-001", "3", { blocks: "[S-002]", produces: "- `Widget` — `src/a.js`: sig" }), [`${BL}/S-002-second.md`]: sprint({ id: "S-002", proposal: "7", stage: "1", points: "2", depends: "[S-001]", consumes: "- `Widget` from S-001 — `src/a.js`: sig" }) });
  const ru = run(unstaged.root, ["--record", unstaged.rec]);
  check("pre-existing: a plan record with no Sizing line and no stages passes with small sprints", ru.code === 0, ru.out);
  const optIn = go(null, ENTRY(BREAK, "- Sizing: all sprints are 5–8 points\n\n"), files(["3", "5"]));
  check("opt-in: an entry that carries a Sizing line is held to it even when the stage has no Estimate", optIn.code === 5 && /record-undersized/.test(optIn.out), optIn.out);

  // the stage estimate, cumulative and excluding rejected sprints
  const THREE = { [`${BL}/S-003-third.md`]: sp("S-003", "5") };
  const SIZED = "- Sizing: all sprints are 5–8 points\n\n";
  const over = go("1–2 sprints", ENTRY("2026-09-01 — stage 1 breakdown (S-001..S-003)", SIZED), files(["5", "5"], THREE));
  check("estimate: three sprints against 1–2 with no reason fails", over.code === 5 && /FAIL record-over-estimate record L\d+: stage 1: 3 sprints/.test(over.out), over.out);
  const excused = go("1–2 sprints", ENTRY("2026-09-01 — stage 1 breakdown (S-001..S-003)", `${SIZED}- Over estimate: the cache needs a separate invalidation sprint the estimate did not anticipate\n\n`), files(["5", "5"], THREE));
  check("estimate: an Over estimate line with a reason passes", excused.code === 0, excused.out);
  const thin = go("1–2 sprints", ENTRY("2026-09-01 — stage 1 breakdown (S-001..S-003)", `${SIZED}- Over estimate: n/a\n\n`), files(["5", "5"], THREE));
  check("estimate: an Over estimate line with no reason fails", thin.code === 5 && /record-over-estimate/.test(thin.out), thin.out);
  const atBound = go("1–3 sprints", ENTRY("2026-09-01 — stage 1 breakdown (S-001..S-003)", SIZED), files(["5", "5"], THREE));
  check("estimate: a count equal to the upper bound passes", atBound.code === 0, atBound.out);
  const single = go("2 sprints", ENTRY("2026-09-01 — stage 1 breakdown (S-001..S-003)", SIZED), files(["5", "5"], THREE));
  check("estimate: a single-number estimate is its own upper bound", single.code === 5 && /against an estimate of 2/.test(single.out), single.out);
  const rejectedOne = go("1–2 sprints", ENTRY("2026-09-01 — stage 1 breakdown (S-001..S-002)", SIZED), files(["5", "5"], { "docs/sprints/rejected/S-003-third.md": sp("S-003", "5") }));
  check("estimate: a sprint in rejected/ is not counted", rejectedOne.code === 0, rejectedOne.out);
  const otherStage = go("1–2 sprints", ENTRY("2026-09-01 — stage 1 breakdown (S-001..S-002)", SIZED), files(["5", "5"], { "docs/sprints/in-progress/S-003-third.md": sp("S-003", "5", { stage: "2" }) }));
  check("estimate: sprints of another stage are not counted", otherStage.code === 0, otherStage.out);
  const otherProposal = go("1–2 sprints", ENTRY("2026-09-01 — stage 1 breakdown (S-001..S-002)", SIZED), files(["5", "5"], { "docs/sprints/in-progress/S-003-third.md": sprint({ id: "S-003", points: "5", proposal: "8", stage: "1" }) }));
  check("estimate: sprints of another proposal are not counted", otherProposal.code === 0, otherProposal.out);

  // recuts and amends count too: the overrun this rule exists for happened there
  const amend = (id, body) => `### 2026-09-10 — amend (${id}) — eviction\n\n| eviction | ${id} |\n\n${body}NO UNRESOLVED DECISIONS`;
  const grown = go("1–2 sprints", `${ENTRY(BREAK, SIZED)}\n\n${amend("S-003", SIZED)}`, files(["5", "5"], THREE));
  check("estimate: an amend that takes the stage past the bound fails", grown.code === 5 && /record-over-estimate/.test(grown.out), grown.out);
  const grownOk = go("1–2 sprints", `${ENTRY(BREAK, SIZED)}\n\n${amend("S-003", `${SIZED}- Over estimate: review found a gap the breakdown could not have seen\n\n`)}`, files(["5", "5"], THREE));
  check("estimate: the same amend with an Over estimate reason passes", grownOk.code === 0, grownOk.out);
  const lateReason = go("1–2 sprints", `${ENTRY(BREAK, `${SIZED}- Over estimate: an earlier reason that covered an earlier count\n\n`)}\n\n${amend("S-003", SIZED)}`, files(["5", "5"], THREE));
  check("estimate: a reason in an earlier entry does not excuse the amend", lateReason.code === 5 && /record-over-estimate/.test(lateReason.out), lateReason.out);
  const recutRec = `${ENTRY(BREAK, SIZED)}\n\n### 2026-09-12 — recut (S-002 → S-003)\n\n| wiring | S-003 |\n\n${SIZED}NO UNRESOLVED DECISIONS`;
  const recutFiles = (pts) => ({ "docs/sprints/in-progress/S-001-first.md": sp("S-001", pts), "docs/sprints/rejected/S-002-second.md": sp("S-002", pts), [`${BL}/S-003-third.md`]: sp("S-003", pts) });
  const recut = go("1–2 sprints", recutRec, recutFiles("5"));
  check("estimate: a recut that replaces a rejected sprint stays within the estimate", recut.code === 0, recut.out);
  const recutSmall = go("1–2 sprints", recutRec, recutFiles("3"));
  check("sizing: a recut checks the replacement ids (after the arrow), not the rejected ones", recutSmall.code === 5 && /record-undersized record L\d+: S-003/.test(recutSmall.out) && !/record-undersized[^\n]*S-002/.test(recutSmall.out), recutSmall.out);

  // an estimate in a record folder: --record on the core file still finds the stage blocks
  {
    const root = mkRoot({ ...files(["5", "5"], THREE), "docs/proposals/007-cache.md": PROPOSAL("1–2 sprints", "(records live beside)"), "docs/proposals/007-cache/record.md": `# Record — proposal 007\n\n## Plan record\n\n${ENTRY("2026-09-01 — stage 1 breakdown (S-001..S-003)", SIZED)}\n` });
    const viaCore = run(root, ["--record", "docs/proposals/007-cache.md"]);
    const viaSide = run(root, ["--record", "docs/proposals/007-cache/record.md"]);
    check("estimate: found from a record folder, via the core path", viaCore.code === 5 && /record-over-estimate/.test(viaCore.out), viaCore.out);
    check("estimate: found from a record folder, via record.md", viaSide.code === 5 && /record-over-estimate/.test(viaSide.out), viaSide.out);
  }
}

// success signal (v1.38): a proposal entry dated 2026-12-21 or later maps the signal to a sprint
{
  const PROP = (record) => `---\nstatus: active\nrigor: standard\ncreated: 2026-12-01\n---\n\n# Proposal 009: Export\n\n## Problem\n\nUsers copy rows by hand. Solved when an export runs without a manual step.\n\n## Plan record\n\n${record}\n`;
  const ENT = (heading, line) => `### ${heading}\n\n| Requirement | Sprint |\n|---|---|\n| export | S-001 |\n| format | S-002 |\n\n- Sizing: all sprints are 5–8 points\n${line === null ? "" : `- Success signal: ${line}\n`}\nNO UNRESOLVED DECISIONS`;
  const sp = (id) => sprint({ id, points: "5", proposal: "9" });
  const F = { [`${BL}/S-001-a.md`]: sp("S-001"), [`${BL}/S-002-b.md`]: sp("S-002"), "docs/sprints/rejected/S-003-c.md": sp("S-003") };
  const go = (record, name = "009-export.md") => run(mkRoot({ ...F, [`docs/proposals/${name}`]: PROP(record) }), ["--record", `docs/proposals/${name}`]);
  const NEW = "2026-12-21 — breakdown (S-001..S-002)";
  const mapped = go(ENT(NEW, "an export runs without a manual step → S-002"));
  check("signal: mapped to a live sprint passes", mapped.code === 0, mapped.out);
  const missing = go(ENT(NEW, null));
  check("signal: a new entry with no Success signal line fails", missing.code === 5 && /FAIL record-signal-missing record L\d+/.test(missing.out), missing.out);
  const after = go(ENT(NEW, "weekly manual copies drop to zero → after release — count support tickets for 4 weeks"));
  check("signal: after release with how and when passes", after.code === 0, after.out);
  const later = go(ENT(NEW, "exports replace copying → later stage — stage 2 measures it"));
  check("signal: later stage with which passes", later.code === 0, later.out);
  const bare = go(ENT(NEW, "an export runs → after release"));
  check("signal: after release with no how/when fails", bare.code === 5 && /record-signal-unmapped/.test(bare.out), bare.out);
  const rejected = go(ENT(NEW, "an export runs → S-003"));
  check("signal: mapped to a rejected sprint fails", rejected.code === 5 && /record-signal-unmapped[^\n]*S-003 is not a live sprint/.test(rejected.out), rejected.out);
  const noSignal = go(ENT(NEW, "→ S-001"));
  check("signal: an arrow with no signal before it fails", noSignal.code === 5 && /record-signal-unmapped/.test(noSignal.out), noSignal.out);
  const old = go(ENT("2026-12-20 — breakdown (S-001..S-002)", null));
  check("signal: an entry dated before 2026-12-21 is not bound", old.code === 0, old.out);
  const amendRec = `${ENT(NEW, "an export runs → S-002")}\n\n### 2026-12-22 — amend (S-001) — gap\n\n| gap | S-001 |\n\nNO UNRESOLVED DECISIONS`;
  const amended = go(amendRec);
  check("signal: an amend entry needs no Success signal line", amended.code === 0, amended.out);
  const planDoc = go(ENT(NEW, null), "export-plan.md");
  check("signal: a plan doc that is not a numbered proposal is not bound", planDoc.code === 0, planDoc.out);
}

if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log("plan-check: all checks passed");
