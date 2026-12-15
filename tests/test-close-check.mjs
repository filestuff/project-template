#!/usr/bin/env node
// Regression: a sprint could land with a virgin Completion Log (57% of one
// downstream repo's done sprints) because nothing checked the record before the
// in-progress → done move. close-check.mjs is that check; this pins its grammar.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const SCRIPT = new URL("../lite/scripts/sprint/close-check.mjs", import.meta.url).pathname;
const tmp = mkdtempSync(join(tmpdir(), "close-check-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));

function run(name, body, ...flags) {
  const f = join(tmp, name);
  writeFileSync(f, body);
  try {
    const out = execFileSync("node", [SCRIPT, f, ...flags], { encoding: "utf8" });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status, out: e.stdout ?? "" };
  }
}
let failed = 0;
const check = (label, cond, extra = "") => {
  if (!cond) { failed++; console.error(`FAIL ${label}${extra ? `\n${extra}` : ""}`); }
};

const FM = "---\nsprint: S-001\nstatus: in-progress\ngoal: g\nsummary: \"Shipped the thing (TODOS #12).\"\n---\n\n# S-001: X\n\n";
const deliverables = ({ evidence = true, manual = "confirmed", extraUnchecked = false } = {}) => `## Scope

### Deliverables

1. **Thing**
   - Acceptance criteria:
     - Automated:
       - [x] \`npm test\` → 3 passed
${evidence ? "         - Evidence: `npm test` → Tests 3 passed (3)\n" : ""}${extraUnchecked ? "       - [ ] `npm run lint` → clean\n" : ""}     - Manual (user-confirmed at close):
       - [x] Looks right on mobile${manual === "bare" ? "" : ` — ${manual} 2026-09-01`}

### Out of Scope

- [ ] this box is NOT a criterion

## Testing

- [ ] RED: ignored by the lint
`;
const log = ({ outcome = "Shipped the thing; users see X.", review = "— not run: low risk (Step 3.5)", learnings = "- 2026-09-01 S-001 test: a flaky timer → rule: fake timers before render", gate = "gate: all checks passed", deployed = "n/a: docs-only", commits = "_(stamped at land)_" } = {}) => `
## Completion Log

<!-- a comment with - [ ] a fake box that must be ignored -->

### Outcome

${outcome}

### Commits

${commits}

### Review

${review}

### Deviations from brief

— none

### Deferred

— none

### Learnings

${learnings}

### Close checklist

- [x] Gate green — ${gate}
- [x] Docs synced — none: no doc references the changed internals
- [x] New docs registered — none: no new docs
- [x] ADR check — none: no architectural decision
- [x] Deferred work logged — none: nothing deferred
- [x] Deployed — ${deployed}
`;

// 1. complete record passes
let r = run("ok.md", FM + deliverables() + log());
check("complete record exits 0", r.code === 0, r.out);
check("SUMMARY reports 1/1 automated, 1/1 manual, 6/6 checklist",
  /SUMMARY S-001 automated=1\/1 descoped=0 manual=1\/1 checklist=6\/6 sections=ok/.test(r.out), r.out);

// 2. checked criterion without Evidence
r = run("noev.md", FM + deliverables({ evidence: false }) + log());
check("missing Evidence exits 5", r.code === 5);
check("names criterion-unevidenced", /FAIL criterion-unevidenced/.test(r.out), r.out);

// 3. unchecked automated criterion without descoped
r = run("unchecked.md", FM + deliverables({ extraUnchecked: true }) + log());
check("unchecked criterion → criterion-unchecked", r.code === 5 && /criterion-unchecked/.test(r.out), r.out);

// 4. Manual checked without 'confirmed'
r = run("manual.md", FM + deliverables({ manual: "bare" }) + log());
check("manual [x] without confirmed → manual-unconfirmed", r.code === 5 && /manual-unconfirmed/.test(r.out), r.out);

// 4b. Manual 'confirmed' is matched case-insensitively (a capitalised sign-off is still a sign-off)
for (const word of ["Confirmed", "CONFIRMED"]) {
  r = run(`manual-${word}.md`, FM + deliverables({ manual: word }) + log());
  check(`manual [x] '— ${word} <date>' passes`, r.code === 0 && /manual=1\/1/.test(r.out), r.out);
}
// ...but a word that merely contains it is not a sign-off
r = run("manual-unconfirmed.md", FM + deliverables({ manual: "Unconfirmed" }) + log());
check("manual [x] '— Unconfirmed' → manual-unconfirmed", r.code === 5 && /manual-unconfirmed/.test(r.out), r.out);

// 5. vacuous annotations
r = run("vacuous.md", FM + deliverables() + log({ gate: "done", deployed: "n/a" }));
check("'— done' and bare 'n/a' → checklist-unannotated x2", r.code === 5 && (r.out.match(/checklist-unannotated/g) ?? []).length === 2, r.out);

// 6. placeholder left + empty outcome
r = run("placeholder.md", FM + deliverables() + log({ outcome: "_(2–4 sentences at close …)_", review: "_(fill at close: …)_" }));
check("template placeholders → outcome-empty + placeholder-left", r.code === 5 && /outcome-empty/.test(r.out) && /placeholder-left/.test(r.out), r.out);

// 7. legacy log (no subsections) → warning, exit 0
r = run("legacy.md", FM + deliverables({ evidence: false }) + "\n## Completion Log\n\n- [ ] Implementation complete\n- [ ] Tests passing\n");
check("legacy log exits 0 with WARNING legacy-log", r.code === 0 && /WARNING legacy-log/.test(r.out), r.out);
// (criteria checks still run on legacy files — the missing Evidence above is a real failure only when the log is new)
check("legacy summary says sections=legacy", /sections=legacy/.test(r.out), r.out);

// 8. no Completion Log at all
r = run("nolog.md", FM + deliverables());
check("no log → record-missing", r.code === 5 && /record-missing/.test(r.out), r.out);

// 9. --json
r = run("json.md", FM + deliverables() + log(), "--json");
let j; try { j = JSON.parse(r.out); } catch { j = null; }
check("--json parses", j !== null, r.out);
check("--json ok:true, learnings has 1 entry, sprint id", j && j.ok === true && j.learnings.length === 1 && j.sprint === "S-001", r.out);
r = run("json-bad.md", FM + deliverables({ evidence: false }) + log(), "--json");
try { j = JSON.parse(r.out); } catch { j = null; }
check("--json ok:false with failure rule", j && j.ok === false && j.failures[0].rule === "criterion-unevidenced", r.out);

// 11. no `### Deliverables` heading → fails instead of passing 0/0 (1.17.0)
r = run("nodeliv.md", FM + "## Scope\n\n1. **Thing**\n   - [x] `npm test` → ok\n" + log());
check("missing Deliverables heading → deliverables-missing, exit 5", r.code === 5 && /FAIL deliverables-missing/.test(r.out), r.out);
r = run("deliv-variant.md", FM + deliverables({ evidence: false }).replace("### Deliverables", "## Deliverables (execution order)") + log());
check("`## Deliverables (execution order)` is still scanned (unevidenced criterion caught)", r.code === 5 && /criterion-unevidenced/.test(r.out) && !/deliverables-missing/.test(r.out), r.out);
r = run("nodeliv-legacy.md", FM + "## Scope\n\n## Completion Log\n\nShipped it.\n");
check("missing Deliverables on a legacy file → WARNING only, exit 0", r.code === 0 && /WARNING deliverables-missing/.test(r.out), r.out);

// 12. `## Verification` end-to-end criteria use the same grammar (1.17.0)
const verification = ({ checked = true, evidence = true } = {}) => `
## Verification

- Test pattern: follow \`tests/x.test.ts\`
- End-to-end — proves the goal:
  - Automated:
    - [${checked ? "x" : " "}] \`npm run e2e\` → goal visible
${evidence && checked ? "      - Evidence: `npm run e2e` → 1 passed\n" : ""}  - Manual (user-confirmed at close):
    - [x] Looks right — confirmed 2026-11-26
`;
r = run("verif-ok.md", FM + deliverables() + verification() + log());
check("evidenced Verification criteria pass; counted in SUMMARY", r.code === 0 && /automated=2\/2/.test(r.out) && /manual=2\/2/.test(r.out), r.out);
r = run("verif-unchecked.md", FM + deliverables() + verification({ checked: false }) + log());
check("unchecked Verification criterion → criterion-unchecked", r.code === 5 && /criterion-unchecked/.test(r.out), r.out);
r = run("verif-noevidence.md", FM + deliverables() + verification({ evidence: false }) + log());
check("Verification [x] without Evidence → criterion-unevidenced", r.code === 5 && /criterion-unevidenced/.test(r.out), r.out);

// 13. `summary:` — the one-sentence Done-ledger row (1.19.0)
const withSummary = (v) => FM.replace(/^summary: .*$/m, v === undefined ? "" : `summary: ${v}`);
r = run("sum-missing.md", withSummary(undefined) + deliverables() + log());
check("no summary: → summary-field, exit 5", r.code === 5 && /FAIL summary-field/.test(r.out), r.out);
r = run("sum-null.md", withSummary("null") + deliverables() + log());
check("summary: null → summary-field", r.code === 5 && /FAIL summary-field/.test(r.out), r.out);
r = run("sum-placeholder.md", withSummary('"TBD"') + deliverables() + log());
check("summary: TBD → summary-field placeholder", r.code === 5 && /placeholder/.test(r.out), r.out);
r = run("sum-long.md", withSummary(JSON.stringify("x".repeat(201))) + deliverables() + log());
check("summary: over 200 chars → summary-field", r.code === 5 && /201 chars/.test(r.out), r.out);
r = run("sum-unquoted.md", withSummary("Shipped it, unquoted.") + deliverables() + log());
check("an unquoted summary passes", r.code === 0, r.out);
r = run("sum-legacy.md", withSummary(undefined) + deliverables({ evidence: false }) + "\n## Completion Log\n\n- [ ] Implementation complete\n");
check("a legacy file is not held to summary:", r.code === 0 && !/summary-field/.test(r.out), r.out);

// 9b. doc-sync rows: open rows pass only with --awaiting-doc-sync; a "pending" row never passes
{
  const open = log().replace(/- \[x\] (Docs synced|New docs registered|ADR check) — .*/g, "- [ ] $1 — <outcome>");
  r = run("open.md", FM + deliverables() + open);
  check("open doc-sync rows fail the full lint", r.code === 5 && /checklist-unannotated/.test(r.out), r.out);
  r = run("open.md", FM + deliverables() + open, "--awaiting-doc-sync");
  check("--awaiting-doc-sync: open doc-sync rows pass and are counted", r.code === 0 && /awaiting-doc-sync=3/.test(r.out), r.out);
  r = run("open2.md", FM + deliverables() + open.replace("- [x] Deferred work logged", "- [ ] Deferred work logged"), "--awaiting-doc-sync");
  check("--awaiting-doc-sync: any other open row still fails", r.code === 5 && /checklist-unannotated/.test(r.out), r.out);
  r = run("open3.md", FM + deliverables({ evidence: false }) + open, "--awaiting-doc-sync");
  check("--awaiting-doc-sync: every other rule still applies", r.code === 5 && /criterion-unevidenced/.test(r.out), r.out);
  const pend = log().replace(/- \[x\] (Docs synced|New docs registered|ADR check) — .*/g, "- [x] $1 — pending: doc-sync agent at land");
  for (const flags of [[], ["--awaiting-doc-sync"]]) {
    r = run("pend.md", FM + deliverables() + pend, ...flags);
    check(`a "pending" row fails checklist-pending (${flags.join(" ") || "full"})`, r.code === 5 && (r.out.match(/FAIL checklist-pending/g) ?? []).length === 3, r.out);
  }
  r = run("tbd.md", FM + deliverables() + log({ deployed: "TBD after the push" }));
  check("tbd is a deferral too", r.code === 5 && /checklist-pending/.test(r.out), r.out);
}

// 14. evidence levels + failing-first (1.25.0) — optional, report-only, never a failure
{
  // Deliverables with N automated criteria; each entry is the lines written beneath its checkbox.
  const crits = (...evs) => `## Scope

### Deliverables

1. **Thing**
   - Acceptance criteria:
     - Automated:
${evs.map((e, i) => `       - [x] \`check ${i + 1}\` → ok\n${e.map((l) => `         ${l}`).join("\n")}`).join("\n")}

### Out of Scope

- none
`;
  const mix = crits(
    ["- Evidence: [ran] `npm test` → Tests 3 passed", "- Failing-first: AssertionError: expected 4, got 3 (tests/x.test.js:12)"],
    ["- Evidence: [read] src/a.ts:12", "- Failing-first: none — only an e2e harness reaches this; no cheap honest test"],
    ["- Evidence: [reproduced] drove the staging form; the new error showed"],
    ["- Evidence: [unproven] could not run the migration against prod-shaped data"],
    ["- Evidence: `npm run lint` → clean"], // old shape: no level
  );
  r = run("levels.md", FM + mix + log(), "--json");
  try { j = JSON.parse(r.out); } catch { j = null; }
  check("levels: record with every level still exits 0", r.code === 0 && j?.ok === true, r.out);
  check("levels: counts per level (read/ran/reproduced/unproven/unlevelled)", j && JSON.stringify(j.evidence_levels) === JSON.stringify({ read: 1, ran: 1, reproduced: 1, unproven: 1, unlevelled: 1 }), r.out);
  check("levels: counted per region (deliverables vs verification)", j && j.evidence_levels_by_region.deliverables.ran === 1 && j.evidence_levels_by_region.verification.ran === 0, r.out);
  check("levels: every unproven item is listed with its criterion", j && j.unproven.length === 1 && /check 4/.test(j.unproven[0].criterion) && /\[unproven\]/.test(j.unproven[0].text), r.out);
  check("levels: SUMMARY counts all five criteria as evidenced", j && /automated=5\/5/.test(j.summary), r.out);
  check("failing-first: shown and waived are both counted", j && j.failing_first.shown === 1 && j.failing_first.waived === 1 && j.failing_first.items.length === 2, r.out);
  check("levels: no warnings for a well-formed new-shape record", j && j.warnings.length === 0, r.out);
  r = run("levels.md", FM + mix + log());
  check("text output: one EVIDENCE summary line, plus an UNPROVEN line per unproven item",
    r.code === 0 && /^EVIDENCE S-001 read=1 ran=1 reproduced=1 unproven=1 unlevelled=1 failing-first=1\(waived=1\)$/m.test(r.out) && (r.out.match(/^UNPROVEN /gm) ?? []).length === 1, r.out);
  check("text output: the SUMMARY line keeps its old shape", /^SUMMARY S-001 automated=5\/5 descoped=0 manual=0\/0 checklist=6\/6 sections=ok$/m.test(r.out), r.out);

  // an unproven criterion is permitted — it never fails the record
  r = run("unproven-only.md", FM + crits(["- Evidence: [unproven] not run"]) + log());
  check("[unproven] is an explicit, permitted label (exit 0)", r.code === 0, r.out);

  // a typo or unknown lowercase word warns, is counted unlevelled, and still passes
  r = run("badlevel.md", FM + crits(["- Evidence: [reprodcued] saw it"]) + log(), "--json");
  try { j = JSON.parse(r.out); } catch { j = null; }
  check("unknown level word → warning evidence-level-unknown, counted unlevelled, exit 0", r.code === 0 && j?.evidence_levels.unlevelled === 1 && j.warnings.some((w) => /^evidence-level-unknown/.test(w)), r.out);
  // a bracket that is not a lowercase word (a link, a checkbox-ish tag) is just evidence text
  r = run("bracket.md", FM + crits(["- Evidence: [Tests 3/3] passed"]) + log(), "--json");
  try { j = JSON.parse(r.out); } catch { j = null; }
  check("a bracketed phrase that is not a level word is plain evidence (no warning)", r.code === 0 && j?.warnings.length === 0 && j.evidence_levels.unlevelled === 1, r.out);

  // failing-first hygiene: warnings only
  r = run("ff-empty.md", FM + crits(["- Evidence: [ran] `t` → pass", "- Failing-first:"]) + log(), "--json");
  try { j = JSON.parse(r.out); } catch { j = null; }
  check("empty Failing-first → warning failing-first-empty, exit 0", r.code === 0 && j?.warnings.some((w) => /^failing-first-empty/.test(w)) && j.failing_first.items.length === 0, r.out);
  r = run("ff-bare.md", FM + crits(["- Evidence: [ran] `t` → pass", "- Failing-first: none"]) + log(), "--json");
  try { j = JSON.parse(r.out); } catch { j = null; }
  check("`Failing-first: none` with no reason → warning failing-first-vacuous, not counted, exit 0", r.code === 0 && j?.warnings.some((w) => /^failing-first-vacuous/.test(w)) && j.failing_first.waived === 0, r.out);
  // Failing-first written above Evidence is tolerated (the criterion is still evidenced)
  r = run("ff-first.md", FM + crits(["- Failing-first: sha 1a2b3c4", "- Evidence: [ran] `t` → pass"]) + log(), "--json");
  try { j = JSON.parse(r.out); } catch { j = null; }
  check("Failing-first before Evidence still leaves the criterion evidenced", r.code === 0 && j?.counts.automated_evidenced === 1 && j.failing_first.shown === 1, r.out);
  // there is no bug-fix marker in the format, so a bug-fix-looking sprint with no Failing-first is never reported
  r = run("bugfix-no-ff.md", FM.replace("goal: g", "goal: fix the crash on empty input\ntags: [bugfix]") + crits(["- Evidence: [ran] `t` → pass"]) + log());
  check("no Failing-first on a `bugfix`-tagged sprint: no warning, exit 0", r.code === 0 && !/WARNING/.test(r.out), r.out);

  // levels never rescue a missing Evidence line
  r = run("level-noev.md", FM + deliverables({ evidence: false }) + log());
  check("missing Evidence is still criterion-unevidenced (levels change nothing)", r.code === 5 && /criterion-unevidenced/.test(r.out), r.out);
  // Verification-region evidence is counted under its own region
  r = run("verif-levels.md", FM + deliverables() + verification().replace("- Evidence: `npm run e2e` → 1 passed", "- Evidence: [reproduced] `npm run e2e` → 1 passed") + log(), "--json");
  try { j = JSON.parse(r.out); } catch { j = null; }
  check("Verification evidence levels are counted under region `verification`", r.code === 0 && j?.evidence_levels_by_region.verification.reproduced === 1 && j.evidence_levels_by_region.deliverables.unlevelled === 1, r.out);
}

// 15. backward compatibility: an old-shape record (no levels, no Failing-first) behaves exactly as before
{
  r = run("old-shape.md", FM + deliverables() + log());
  check("old-shape record: exit 0 and no EVIDENCE/UNPROVEN lines in the text output",
    r.code === 0 && !/^EVIDENCE|^UNPROVEN|^WARNING/m.test(r.out) && r.out.trim().split("\n").length === 1, r.out);
  r = run("old-shape.md", FM + deliverables() + log(), "--json");
  try { j = JSON.parse(r.out); } catch { j = null; }
  check("old-shape record: --json gains fields only — unlevelled=1, nothing unproven, nothing failing-first, no warnings",
    j && j.ok === true && j.evidence_levels.unlevelled === 1 && j.unproven.length === 0 && j.failing_first.items.length === 0 && j.warnings.length === 0, r.out);
  // a legacy log with level-bearing evidence is still just a warning, exit 0
  r = run("old-legacy.md", FM + deliverables({ evidence: false }) + "\n## Completion Log\n\n- [ ] Implementation complete\n");
  check("legacy file: unchanged (exit 0, legacy-log warning)", r.code === 0 && /WARNING legacy-log/.test(r.out), r.out);
}

// 16. browser evidence (1.27.0) — a WARNING only: exit codes unchanged, old-shape output byte-identical
{
  const MARK = "- Browser-visible: /settings — the Save button is new\n";
  const mark = (v, line = MARK) => v.replace("## Verification\n\n", `## Verification\n\n${line}`);
  const shot = "docs/sprints/evidence/S-001/settings.png";
  const withEv = (v, ev) => v.replace("- Evidence: `npm run e2e` → 1 passed", ev);
  const warn = (out) => out.split("\n").filter((l) => /^WARNING browser-evidence/.test(l));
  const base = FM + deliverables();

  // Byte-identical for every old-shape file. These literals are what the pre-1.27.0 script printed
  // for these exact fixtures (captured from that script, not from this one).
  const expectText = "SUMMARY S-001 automated=1/1 descoped=0 manual=1/1 checklist=6/6 sections=ok\n";
  r = run("be-old.md", base + log());
  check("old shape (no Verification): output byte-identical to before", r.code === 0 && r.out === expectText, JSON.stringify(r.out));
  r = run("be-old-verif.md", base + verification() + log());
  check("old shape with a Verification section: output byte-identical to before", r.code === 0 && r.out === "SUMMARY S-001 automated=2/2 descoped=0 manual=2/2 checklist=6/6 sections=ok\n", JSON.stringify(r.out));
  r = run("be-old-json.md", base + verification() + log(), "--json");
  j = JSON.parse(r.out);
  check("old shape --json: exactly the pre-1.27.0 keys, no warnings", JSON.stringify(Object.keys(j)) === JSON.stringify(["sprint", "status", "ok", "legacy", "awaiting_doc_sync", "failures", "warnings", "counts", "summary", "evidence_levels", "evidence_levels_by_region", "unproven", "failing_first", "review", "deviations", "deferred", "learnings"]) && j.warnings.length === 0, r.out);

  // marked, no browser evidence → one warning, nothing else changes
  r = run("be-marked-none.md", base + mark(verification()) + log());
  check("marked + no [reproduced] evidence: one browser-evidence WARNING, exit 0", r.code === 0 && warn(r.out).length === 1 && /L\d+: the brief marks this sprint Browser-visible/.test(r.out) && /\[unproven\]/.test(r.out), r.out);
  check("…and the rest of the output is untouched (SUMMARY line is the same)", r.out.includes("SUMMARY S-001 automated=2/2 descoped=0 manual=2/2 checklist=6/6 sections=ok"), r.out);
  r = run("be-marked-json.md", base + mark(verification()) + log(), "--json");
  j = JSON.parse(r.out);
  check("marked --json: the warning is in `warnings`, ok stays true, no new keys", j.ok === true && j.warnings.length === 1 && /^browser-evidence L/.test(j.warnings[0]) && Object.keys(j).length === 17, r.out);

  // the exit code is unchanged by the warning — a failing record still exits 5, a passing one 0
  r = run("be-marked-fail.md", FM + deliverables({ evidence: false }) + mark(verification()) + log());
  check("marked + a real failure: exit 5 as before (the warning does not change it)", r.code === 5 && /FAIL criterion-unevidenced/.test(r.out) && warn(r.out).length === 1, r.out);

  // evidence that satisfies it
  r = run("be-ok.md", base + mark(withEv(verification(), `- Evidence: [reproduced] drove /settings in the browser → ${shot}`)) + log());
  check("[reproduced] citing a file under docs/sprints/evidence/: no warning", r.code === 0 && warn(r.out).length === 0, r.out);
  r = run("be-ok-deliv.md", FM + deliverables().replace("- Evidence: `npm test` → Tests 3 passed (3)", `- Evidence: [reproduced] page drove, text saved → ${shot}`) + mark(verification()) + log());
  check("…also when the evidence is on a deliverable criterion", r.code === 0 && warn(r.out).length === 0, r.out);

  // evidence that does not
  r = run("be-ran.md", base + mark(withEv(verification(), `- Evidence: [ran] \`npm run e2e\` → passed; see ${shot}`)) + log());
  check("[ran] citing the path does not satisfy it", warn(r.out).length === 1, r.out);
  r = run("be-nopath.md", base + mark(withEv(verification(), "- Evidence: [reproduced] looked at the page")) + log());
  check("[reproduced] without a docs/sprints/evidence/ path does not satisfy it", warn(r.out).length === 1, r.out);
  r = run("be-otherpath.md", base + mark(withEv(verification(), "- Evidence: [reproduced] looked at the page → docs/screenshots/a.png")) + log());
  check("[reproduced] citing a file elsewhere does not satisfy it", warn(r.out).length === 1, r.out);
  r = run("be-unproven.md", base + mark(withEv(verification(), "- Evidence: [unproven] no runnable app in the worktree")) + log());
  check("[unproven] with a reason is honest but still draws the warning (it never fails)", r.code === 0 && warn(r.out).length === 1 && /UNPROVEN/.test(r.out), r.out);

  // what counts as "not marked"
  for (const [label, line] of [["none", "- Browser-visible: none\n"], ["no — api only", "- Browser-visible: no — API only\n"], ["n/a", "- Browser-visible: n/a\n"], ["empty", "- Browser-visible:\n"], ["placeholder", "- Browser-visible: <page or route — what changes>\n"], ["commented out", "<!-- - Browser-visible: /settings -->\n"]]) {
    r = run("be-unmarked.md", base + mark(verification(), line) + log());
    check(`not marked (${label}): no warning`, r.code === 0 && warn(r.out).length === 0, r.out);
  }
  // the mark only counts inside ## Verification
  r = run("be-elsewhere.md", base.replace("### Out of Scope", "- Browser-visible: /x — outside Verification\n\n### Out of Scope") + verification() + log());
  check("a Browser-visible line outside ## Verification is ignored", warn(r.out).length === 0, r.out);
  // case-insensitive, with or without the bullet
  r = run("be-case.md", base + mark(verification(), "  browser-visible: /settings\n") + log());
  check("the mark is matched case-insensitively", warn(r.out).length === 1, r.out);
  // a legacy log is never warned (no grammar to hold it to)
  r = run("be-legacy.md", FM + deliverables({ evidence: false }) + mark(verification({ evidence: false })) + "\n## Completion Log\n\n- [ ] Implementation complete\n");
  check("legacy file: no browser-evidence warning", warn(r.out).length === 0, r.out);
}

// 10. usage
r = run("nofm.md", "# no frontmatter\n");
check("no frontmatter exits 1", r.code === 1);

if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log("close-check: all checks passed");
