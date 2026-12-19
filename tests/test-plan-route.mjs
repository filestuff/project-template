#!/usr/bin/env node
// plan-route.mjs: which wave members need a sprint-planner and which only need the cheap
// cold-read audit (ORCHESTRATION Step 2a). Pinned over a fixture git repo, one case per
// route and per reason: skip, audit, plan (touches-empty, plan_date-stale, uncommitted,
// no-plan-provenance, thin, touches-gap, stale by touched path / cited path / token /
// dependency), the `wave:` line never counting as a brief change, and the error fallback —
// it must never throw and never fail a wave.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const FULL = new URL("../full-overlay/scripts/sprint/", import.meta.url).pathname;
const LITE = new URL("../lite/scripts/sprint/", import.meta.url).pathname;
const TEMPLATE = new URL("../lite/docs/sprints/SPRINT_TEMPLATE.md", import.meta.url).pathname;
const tmp = mkdtempSync(join(tmpdir(), "plan-route-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));

let failed = 0;
const check = (label, cond, extra = "") => {
  if (!cond) {
    failed++;
    console.error(`FAIL ${label}${extra ? `\n${extra}` : ""}`);
  }
};
const git = (repo, ...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" });
const BL = "docs/sprints/backlog";

const put = (repo, rel, body) => {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), body);
};
const commit = (repo, msg) => {
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", msg);
};

function makeRepo(name, { scripts = true } = {}) {
  const repo = join(tmp, name);
  mkdirSync(join(repo, "scripts/sprint"), { recursive: true });
  if (scripts) {
    for (const f of ["plan-route.mjs", "frontmatter.mjs"]) copyFileSync(join(FULL, f), join(repo, "scripts/sprint", f));
    for (const f of ["paths.mjs", "plan-check.mjs"]) copyFileSync(join(LITE, f), join(repo, "scripts/sprint", f));
    put(repo, "scripts/sprint/claims-tokens.json", JSON.stringify({ tokens: { deps: ["package.json"] } }));
  }
  put(repo, "docs/sprints/SPRINT_TEMPLATE.md", readFileSync(TEMPLATE, "utf8"));
  put(repo, "package.json", "{}\n");
  put(repo, "docs/sprints/INDEX.md", "index\n");
  for (const d of ["in-progress", "done/0000-0099"]) mkdirSync(join(repo, "docs/sprints", d), { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "t");
  commit(repo, "init");
  return repo;
}

const lines = (n) => `${Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n")}\n`;

// A brief that passes plan-check and has every section filled. `touches` defaults to the
// two source files it names; override pieces to break one thing at a time.
function brief({ id, planDate = "null", touches, depends = "[]", why = "Callers wait on a cold cache; after this they hit a warm one.", cite = "src/ref.js:2-4", deliverable, verification, extra = "", tier = "standard", risk = "low" } = {}) {
  const n = String(Number(id.replace("S-", "")));
  const own = `src/m${n}.js`;
  const t = touches ?? [own, `tests/m${n}.test.js`];
  return `---
sprint: ${id}
status: backlog
goal: Warm the cache
short: Warm cache
tasks: null
proposal: null
stage: null
depends_on: ${depends}
blocks: []
tags: []
story_points: 3
risk: ${risk}
tier: ${tier}
tier_reason: null
plan_date: ${planDate}
start_date: null
end_date: null
summary: null
${t.length ? `touches:\n${t.map((x) => `  - ${x}`).join("\n")}` : "touches: []"}
${extra}---

# ${id}: Warm the cache

## Context

- Why: ${why}
- Source: — none
- Binding constraints: — none
- Prerequisites: — none

## Open Questions

- [x] Which eviction policy? — options: LRU, FIFO — chose LRU

## Pre-Sprint Decisions

_(none yet)_

## Scope

### Deliverables

${
  deliverable ??
  `1. **Add the warmer**
   - Files: \`${own}\` (new), \`tests/m${n}.test.js\` (new)
   - Reference: \`${cite}\` — follow its shape
   - Interface: \`warm()\` from \`src/ref.js:2-4\`
   - Changes: call warm() on boot and export the result — independent of all prior deliverables
   - Acceptance criteria:
     - Automated:
       - [ ] \`node --test tests/m${n}.test.js\` → 2 passed
`
}
### Out of Scope

- nothing

## Interface Contract

### Produces

— none

### Consumes

— none

## Verification

${verification ?? "- Test pattern: follow `tests/ref.test.js`\n- End-to-end — proves the goal:\n  - Automated:\n    - [ ] `node --test tests/` → all pass, and the first request is served from cache"}

## Risks

| Risk | Mitigation |
|------|-----------|
| Stale cache | TTL of 60s |

---

## Execution Notes

_(none yet)_
`;
}

// Install a brief and commit it the way /plan does (or not).
function addBrief(repo, id, opts = {}, { msg, file } = {}) {
  const name = file ?? `${BL}/${id}-warm.md`;
  put(repo, name, brief({ id, ...opts }));
  commit(repo, msg ?? `sprint: create ${id} — warm cache (from /plan) [skip ci]`);
  return name;
}

const route = (repo, ...ids) => {
  const r = spawnSync("node", [join(repo, "scripts/sprint/plan-route.mjs"), "--root", repo, "--json", ...ids], { cwd: tmp, encoding: "utf8" });
  let out = null;
  try {
    out = JSON.parse(r.stdout);
  } catch {
    /* reported below */
  }
  return { code: r.status, out, err: r.stderr, raw: r.stdout };
};
const one = (repo, id) => { const r = route(repo, id); return r.out?.[0] ?? { route: "?", reason: `(no output) ${r.err} ${r.raw}` }; };
const expect = (label, repo, id, wantRoute, reasonRe) => {
  const r = one(repo, id);
  check(`${label}: route ${wantRoute}, got ${r.route} — ${r.reason}`, r.route === wantRoute);
  if (reasonRe) check(`${label}: reason matches ${reasonRe} — ${r.reason}`, reasonRe.test(r.reason));
};

const repo = makeRepo("main");
put(repo, "src/ref.js", lines(8));
put(repo, "tests/ref.test.js", lines(3));
commit(repo, "code");

// ---- skip: today's 2a conditions, exactly ------------------------------------------------------
addBrief(repo, "S-010", { planDate: "2026-12-01" });
expect("skip", repo, "S-010", "skip", /plan_date 2026-12-01/);

// plan_date set but a dependency landed after it (today's ⚠ stale plan) → plan
put(repo, "docs/sprints/done/0000-0099/S-009-dep.md", "---\nsprint: S-009\nstatus: done\nstory_points: 1\nend_date: 2026-12-05\n---\n\n# S-009\n");
commit(repo, "sprint: complete S-009");
addBrief(repo, "S-011", { planDate: "2026-12-01", depends: "[S-009]" });
expect("plan_date-stale", repo, "S-011", "plan", /^plan_date-stale: S-009 landed 2026-12-05/);
// ...and not when the dependency landed on or before plan_date
addBrief(repo, "S-012", { planDate: "2026-12-05", depends: "[S-009]" });
expect("dependency landed before plan_date still skips", repo, "S-012", "skip");
// plan_date set, touches empty → plan
addBrief(repo, "S-013", { planDate: "2026-12-01", touches: [] });
expect("skip needs touches", repo, "S-013", "plan", /^touches-empty/);

// ---- audit: a fresh /plan brief ------------------------------------------------------------------
addBrief(repo, "S-020");
expect("audit", repo, "S-020", "audit", /fresh \/plan brief/);

// a reservation writes `wave:` — a commit that is not a brief change
{
  const f = join(repo, `${BL}/S-020-warm.md`);
  writeFileSync(f, readFileSync(f, "utf8").replace("plan_date: null", "plan_date: null\nwave: W-20261201-abcd"));
  commit(repo, "sprint: reserve wave W-20261201-abcd — S-020 [skip ci]");
  expect("a wave: reservation commit does not move the brief's date", repo, "S-020", "audit");
}

// ---- plan: risk: high is never audit-first; a certified one still skips --------------------------------
addBrief(repo, "S-014", { risk: "high" });
expect("risk: high goes to the planner", repo, "S-014", "plan", /^risk-high/);
addBrief(repo, "S-015", { risk: "high", planDate: "2026-12-01" });
expect("a certified risk: high member still skips", repo, "S-015", "skip");
addBrief(repo, "S-016", { risk: "low" });
expect("risk: low is unaffected", repo, "S-016", "audit");

// ---- plan: touches empty ----------------------------------------------------------------------------
addBrief(repo, "S-021", { touches: [] });
expect("touches empty", repo, "S-021", "plan", /^touches-empty/);

// ---- plan: uncommitted edit ----------------------------------------------------------------------------
{
  const name = addBrief(repo, "S-022");
  writeFileSync(join(repo, name), `${readFileSync(join(repo, name), "utf8")}\nedit\n`);
  expect("uncommitted edit", repo, "S-022", "plan", /^uncommitted/);
  git(repo, "checkout", "--", name);
}

// ---- plan: never cut by /plan --------------------------------------------------------------------------
addBrief(repo, "S-023", {}, { msg: "sprint: create S-023 — warm cache [skip ci]" });
expect("hand-created sprint", repo, "S-023", "plan", /^no-plan-provenance/);
addBrief(repo, "S-024", {}, { msg: "sprint: amend S-024 — gap (from /plan amend 007) [skip ci]" });
expect("/plan amend counts as /plan", repo, "S-024", "audit");
addBrief(repo, "S-025", {}, { msg: "sprint: recut S-025 — drift (from /plan recut) [skip ci]" });
expect("/plan recut counts as /plan", repo, "S-025", "audit");

// ---- plan: thin ----------------------------------------------------------------------------------------------
addBrief(repo, "S-030", { why: "" });
expect("thin: empty Why", repo, "S-030", "plan", /^thin: .*no Why/);
addBrief(repo, "S-031", { why: "{the problem, what prompted it}" });
expect("thin: template Why", repo, "S-031", "plan", /^thin: /);
addBrief(repo, "S-032", { verification: "- Test pattern: follow `tests/ref.test.js`" });
expect("thin: no End-to-end", repo, "S-032", "plan", /^thin: .*End-to-end/);
addBrief(repo, "S-033", {
  deliverable: "1. **Add the warmer**\n   - Files: `src/m33.js` (new)\n   - Acceptance criteria:\n     - Automated:\n       - [ ] `node --test` → ok\n",
  touches: ["src/m33.js"],
});
expect("thin: deliverable with no Changes", repo, "S-033", "plan", /^thin: .*deliverable 1 has no Changes/);
addBrief(repo, "S-034", {
  deliverable: "1. **Add the warmer**\n   - Files: `path/to/file` (new)\n   - Changes: {what exactly must happen}\n   - Acceptance criteria:\n     - Automated:\n       - [ ] `command to run` → the observable difference it must show\n",
});
expect("thin: template text left", repo, "S-034", "plan", /^thin: .*lint placeholder-left/);
addBrief(repo, "S-035", { cite: "src/ref.js:2-400" });
expect("thin: a citation that does not resolve", repo, "S-035", "plan", /^thin: .*citation-unresolved/);
{
  // guide comments the author forgot to delete are not text in the brief
  const name = addBrief(repo, "S-036");
  put(repo, name, readFileSync(join(repo, name), "utf8").replace("## Context\n", "## Context\n\n<!-- guide: §Context -->\n"));
  commit(repo, "sprint: tidy S-036 (from /plan) [skip ci]");
  expect("guide comments are ignored", repo, "S-036", "audit");
}

// ---- plan: touches does not cover Files ------------------------------------------------------------------------
addBrief(repo, "S-040", { touches: ["tests/m40.test.js"] });
expect("touches-gap", repo, "S-040", "plan", /^touches-gap: Files: src\/m40\.js/);
addBrief(repo, "S-041", { touches: ["src/**", "tests/m41.test.js"] });
expect("touches `dir/**` covers Files", repo, "S-041", "audit");

// ---- plan: stale ------------------------------------------------------------------------------------------------
// a path in touches: changed on main after the brief
addBrief(repo, "S-050");
put(repo, "src/m50.js", "export const x = 1;\n");
commit(repo, "feat: someone else edits it");
expect("stale: touched path changed", repo, "S-050", "plan", /^stale: src\/m50\.js changed in [0-9a-f]+ \(feat: someone else edits it\)/);

// a file the brief CITES (not in touches) changes
{
  // a cited file that exists when the brief is written, then moves
  put(repo, "src/cited52.js", "a\nb\nc\n");
  commit(repo, "code: cited52");
  addBrief(repo, "S-052", { cite: "src/cited52.js:1-2" });
  expect("fresh: the cited file has not moved", repo, "S-052", "audit");
  put(repo, "src/cited52.js", "a\nb\nc\nd\n");
  commit(repo, "code: cited52 grows");
  expect("stale: cited path changed", repo, "S-052", "plan", /^stale: src\/cited52\.js changed/);
}

// a reservation after the staleness does not launder it
{
  addBrief(repo, "S-053");
  put(repo, "src/m53.js", "x\n");
  commit(repo, "code: m53");
  const f = join(repo, `${BL}/S-053-warm.md`);
  writeFileSync(f, readFileSync(f, "utf8").replace("plan_date: null", "plan_date: null\nwave: W-20261201-abcd"));
  commit(repo, "sprint: reserve wave W-20261201-abcd — S-053 [skip ci]");
  expect("stale survives a later wave: reservation", repo, "S-053", "plan", /^stale: src\/m53\.js/);
}

// a directory claim and a token claim
{
  mkdirSync(join(repo, "src/lib"), { recursive: true });
  addBrief(repo, "S-054", { touches: ["src/lib/**", "src/m54.js", "tests/m54.test.js"] });
  put(repo, "src/lib/x.js", "x\n");
  commit(repo, "code: lib");
  expect("stale: `dir/**` claim", repo, "S-054", "plan", /^stale: src\/lib\/x\.js/);
  addBrief(repo, "S-055", { touches: ["deps", "src/m55.js", "tests/m55.test.js"] });
  expect("token claim, nothing moved", repo, "S-055", "audit");
  put(repo, "package.json", '{"a":1}\n');
  commit(repo, "deps: bump");
  expect("stale: token claim expands", repo, "S-055", "plan", /^stale: package\.json/);
}

// the generated ledger files are not a reason
{
  addBrief(repo, "S-056", { touches: ["docs/sprints/INDEX.md", "src/m56.js", "tests/m56.test.js"] });
  put(repo, "docs/sprints/INDEX.md", "index 2\n");
  commit(repo, "sprint: regen [skip ci]");
  expect("INDEX.md churn is not staleness", repo, "S-056", "audit");
}

// a dependency that landed after the brief
{
  addBrief(repo, "S-057", { depends: "[S-058]" });
  put(repo, `${BL}/S-058-late.md`, brief({ id: "S-058" }));
  commit(repo, "sprint: create S-058 (from /plan) [skip ci]");
  expect("dependency not landed yet is not stale", repo, "S-057", "audit");
  git(repo, "mv", `${BL}/S-058-late.md`, "docs/sprints/done/0000-0099/S-058-late.md");
  commit(repo, "sprint: complete S-058");
  expect("stale: a dependency landed after the brief", repo, "S-057", "plan", /^stale: S-058 landed/);
}

// ---- several members, one call; usage; errors never fail the wave ----------------------------------------------------
{
  const r = route(repo, "S-020", "S-050", "S-010");
  check("several members: three results in order", JSON.stringify(r.out?.map((x) => [x.sprint, x.route])) === JSON.stringify([["S-020", "audit"], ["S-050", "plan"], ["S-010", "skip"]]), r.raw);
  const t = spawnSync("node", [join(repo, "scripts/sprint/plan-route.mjs"), "--root", repo, "S-020", "S-050"], { cwd: tmp, encoding: "utf8" });
  check("text output: one `S-NNN  route  reason` line per member", t.status === 0 && /^S-020 {2}audit {2}fresh/m.test(t.stdout) && /^S-050 {2}plan {3}stale:/m.test(t.stdout), t.stdout);
}
{
  const r = route(repo, "S-999");
  check("unknown sprint: exit 0, plan with the error", r.code === 0 && r.out?.[0].route === "plan" && /^error: S-999/.test(r.out[0].reason), r.raw);
  put(repo, "docs/sprints/in-progress/S-998-live.md", brief({ id: "S-998" }));
  commit(repo, "x");
  const r2 = route(repo, "S-998", "S-020");
  check("a member not in backlog: plan with the error, the others unaffected", r2.out?.[0].route === "plan" && /not backlog/.test(r2.out[0].reason) && r2.out?.[1].route === "audit", r2.raw);
}
{
  // not a git repo at all
  const bare = join(tmp, "nogit");
  mkdirSync(join(bare, "scripts/sprint"), { recursive: true });
  for (const f of ["plan-route.mjs", "frontmatter.mjs"]) copyFileSync(join(FULL, f), join(bare, "scripts/sprint", f));
  for (const f of ["paths.mjs", "plan-check.mjs"]) copyFileSync(join(LITE, f), join(bare, "scripts/sprint", f));
  put(bare, `${BL}/S-001-warm.md`, brief({ id: "S-001" }));
  put(bare, `${BL}/S-002-warm.md`, brief({ id: "S-002", planDate: "2026-12-01" }));
  const r = route(bare, "S-001", "S-002");
  check("no git repo: a plan_date member can still skip", r.code === 0 && r.out?.[1].route === "skip", r.raw);
  check("no git repo: exit 0, plan with the error", r.out?.[0].route === "plan" && /^error: /.test(r.out[0].reason), r.raw);
}
{
  // plan-check.mjs missing: a brief that would have been audit-ready is not
  const noLint = makeRepo("nolint");
  rmSync(join(noLint, "scripts/sprint/plan-check.mjs"));
  commit(noLint, "no lint");
  addBrief(noLint, "S-001");
  expect("plan-check.mjs missing", noLint, "S-001", "plan", /^error: plan-check\.mjs/);
}
{
  const bad = makeRepo("badfm");
  put(bad, `${BL}/S-001-broken.md`, "no frontmatter at all\n");
  commit(bad, "sprint: create S-001 (from /plan)");
  expect("unreadable frontmatter", bad, "S-001", "plan", /^error: /);
}
{
  const r = spawnSync("node", [join(repo, "scripts/sprint/plan-route.mjs"), "--root", repo], { cwd: tmp, encoding: "utf8" });
  check("no ids: usage, exit 1", r.status === 1 && /usage: plan-route/.test(r.stderr), r.stderr);
  const r2 = spawnSync("node", [join(repo, "scripts/sprint/plan-route.mjs"), "--bogus", "S-001"], { cwd: tmp, encoding: "utf8" });
  check("unknown flag: usage, exit 1", r2.status === 1, r2.stderr);
  // read-only: nothing in the repo moved
  check("read-only: working tree clean after every case", git(repo, "status", "--porcelain").trim() === "");
}

if (failed) {
  console.error(`test-plan-route: ${failed} check(s) failed`);
  process.exit(1);
}
console.log("test-plan-route: all checks passed");
