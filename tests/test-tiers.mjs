#!/usr/bin/env node
// tiers.mjs is the feedback loop for model routing: it reads the `outcome:` line each
// landed sprint carries and says whether a tier is assigned to work that is too hard for
// it (UNDER), finishes but not cleanly (STRAINED), or may be over-provisioned (OVER?).
// A wrong flag here moves spend or quality in the wrong direction, so the thresholds and
// the minimum sample are pinned. The outcome line is written with the real frontmatter.mjs
// — the same command the orchestrator runs at land — to prove it survives the round trip.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, mkdirSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Installed layout: lite's scripts/sprint (paths.mjs) and the full overlay share one folder.
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = mkdtempSync(join(tmpdir(), "tiers-bin-"));
for (const src of ["lite/scripts/sprint", "full-overlay/scripts/sprint"])
  for (const f of readdirSync(join(REPO, src))) if (f.endsWith(".mjs")) copyFileSync(join(REPO, src, f), join(DIR, f));
const SCRIPT = join(DIR, "tiers.mjs");
const FM = join(DIR, "frontmatter.mjs");
const tmp = mkdtempSync(join(tmpdir(), "tiers-"));
let failed = 0;
const check = (c, m) => { if (!c) { failed++; console.error(`FAIL ${m}`); } };
const eq = (a, b, m) => check(JSON.stringify(a) === JSON.stringify(b), `${m}\n   got:      ${JSON.stringify(a)}\n   expected: ${JSON.stringify(b)}`);
const run = (...a) => execFileSync("node", [SCRIPT, "--root", tmp, ...a], { encoding: "utf8" });
let n = 0;
// landed(tier, outcome | null, { dir, end }) → writes a done-file, outcome set via frontmatter.mjs
function landed(tier, outcome, { dir = "done", end = "2026-11-01", reason = "x" } = {}) {
  const id = `S-${String(++n).padStart(3, "0")}`;
  const f = join(tmp, "docs/sprints", dir, `${id}-s.md`);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, `---\nsprint: ${id}\nstatus: done\nstory_points: 2\nrisk: low\ntier: ${tier}\ntier_reason: ${reason}\nend_date: ${end}\ntouches: []\n---\n\n# ${id}: s\n`);
  if (outcome) execFileSync("node", [FM, "set", f, "outcome", outcome]);
  return id;
}
const O = (assigned, final, { runs = 1, esc = 0, arb = 0, fix = 0, findings = "0/0" } = {}) => `assigned=${assigned} final=${final} runs=${runs} escalations=${esc} arbiter=${arb} fix_rounds=${fix} findings=${findings}`;

try {
  check(/no sprint has an outcome: line yet/.test(run()) && /0 sprint\(s\) with an outcome, 0 without; 0 flag/.test(run()), "empty repo: nothing to report, exit 0");

  // round trip: the line the orchestrator writes is the line tiers.mjs reads
  const first = landed("standard", O("standard", "complex", { esc: 1, fix: 1, findings: "2/3" }));
  let j = JSON.parse(run("--json"));
  check(j.tracked === 1 && j.sprints[0].sprint === first && j.sprints[0].final === "complex" && j.sprints[0].escalations === 1 && j.sprints[0].confirmed === 2 && j.sprints[0].raised === 3, `outcome line survives frontmatter.mjs set → tiers.mjs: ${JSON.stringify(j.sprints[0])}`);
  check(j.flags.length === 0 && /fewer than 4 — too few to judge/.test(run()), "one sprint escalating is not a pattern — below the minimum sample nothing is flagged");

  // UNDER: 2 of 4 standard sprints escalated (≥25%)
  landed("standard", O("standard", "standard"));
  landed("standard", O("standard", "standard"));
  landed("standard", O("standard", "critical", { esc: 2 }));
  let out = run();
  check(/^UNDER standard: 2\/4 standard sprints escalated \(S-001, S-004\)/m.test(out) && /routing\.json/.test(out), `UNDER when ≥25% of a tier escalates:\n${out}`);
  check(/standard\s+4 sprint\(s\)\s+escalated\s+50%/.test(out), `per-tier line:\n${out}`);

  // STRAINED: routine never escalates, but 2 of 4 need two fix rounds / a re-launch
  landed("routine", O("routine", "routine", { fix: 2 }));
  landed("routine", O("routine", "routine", { runs: 2 }));
  landed("routine", O("routine", "routine"));
  landed("routine", O("routine", "routine", { findings: "1/1" }));
  out = run();
  check(/^STRAINED routine: 2\/4 routine sprints/m.test(out) && !/UNDER routine/.test(out), `STRAINED when ≥40% finish uncleanly:\n${out}`);

  // OVER?: 4 complex sprints, none escalated or strained — never for 3, never for a lower tier
  for (let i = 0; i < 3; i++) landed("complex", O("complex", "complex"), { dir: ["done/0000-0099", "done/archive", "done"][i] });
  check(!/OVER\?/.test(run()), "three clean complex sprints are not yet enough to question the tier");
  landed("complex", O("complex", "complex"));
  out = run();
  check(/^OVER\? complex: 4 complex sprints ran clean/m.test(out), `OVER? after 4 clean sprints of a top tier (archive included):\n${out}`);
  check(!/OVER\? (routine|standard)/.test(out), "OVER? is never raised for routine or standard");
  landed("complex", O("complex", "complex", { findings: "1/2" }));
  check(/^OVER\? complex: 5 complex sprints/m.test(run()), "one confirmed finding does not withdraw OVER? — review finds things at every tier");
  landed("complex", O("complex", "complex", { findings: "2/2" }));
  check(!/OVER\?/.test(run()), "a strained sprint withdraws OVER? — the tier is earning its cost");

  // untracked sprints, malformed outcomes, --since
  landed("standard", null);                                    // solo / pre-1.14: no outcome
  landed("standard", "assigned=huge final=standard");          // unknown tier → ignored, counted as untracked
  landed("critical", O("critical", "critical"), { end: "2026-12-05" });
  j = JSON.parse(run("--json"));
  check(j.untracked === 2 && j.tracked === 15, `untracked and malformed outcomes are counted apart: tracked ${j.tracked}, untracked ${j.untracked}`);
  j = JSON.parse(run("--json", "--since", "2026-12-01"));
  check(j.tracked === 1 && j.tiers.critical?.sprints === 1 && !j.tiers.standard, "--since filters on end_date");
  check(spawnSync("node", [SCRIPT, "--root", tmp, "--since", "soon"], { encoding: "utf8" }).status === 1, "bad --since exits 1");

  // v1.31.0: the review signal — raised vs confirmed per tier, with the small-sample caution
  {
    const root2 = mkdtempSync(join(tmpdir(), "tiers-review-"));
    try {
      let m = 0;
      const land2 = (tier, findings) => {
        const id = `S-${String(++m).padStart(3, "0")}`;
        const f = join(root2, "docs/sprints/done", `${id}-s.md`);
        mkdirSync(dirname(f), { recursive: true });
        writeFileSync(f, `---\nsprint: ${id}\nstatus: done\nstory_points: 2\nrisk: low\ntier: ${tier}\ntier_reason: x\nend_date: 2026-11-01\ntouches: []\n---\n\n# ${id}: s\n`);
        execFileSync("node", [FM, "set", f, "outcome", O(tier, tier, { findings })]);
      };
      const run2 = (...a) => execFileSync("node", [SCRIPT, "--root", root2, ...a], { encoding: "utf8" });
      check(!/review signal/.test(run2()), "no landed sprint → no review signal section");
      for (const f of ["1/4", "0/3", "2/2", "1/1"]) land2("standard", f); // 4 sprints: 10 raised, 4 confirmed
      land2("routine", "1/2");
      let out2 = run2();
      check(/review signal \(per tier — the outcome line records no reviewer provider/.test(out2) && /not confirmed = refuted on verification, or a Minor/.test(out2), `the report says it splits per tier and what "not confirmed" covers:\n${out2}`);
      check(/^ {2}standard\s+10 raised\s+4 confirmed\s+6 not confirmed \( 60%\)$/m.test(out2), `standard: 10 raised, 4 confirmed, 60% not confirmed, a big enough sample so no caution:\n${out2}`);
      check(/^ {2}routine\s+2 raised\s+1 confirmed\s+1 not confirmed \( 50%\)\s+\(fewer than 4 sprints or 10 findings — too few to judge\)$/m.test(out2), `routine: one sprint, two findings → the small-sample caution:\n${out2}`);
      check(/^ {2}all\s+12 raised\s+5 confirmed\s+7 not confirmed \( 58%\)$/m.test(out2), `all tiers: 12 raised, 5 confirmed:\n${out2}`);
      const j2 = JSON.parse(run2("--json"));
      eq([j2.review.split, j2.review.all.raised, j2.review.all.not_confirmed, j2.tiers.standard.review, j2.tiers.routine.review.too_few], ["tier", 12, 7, { sprints: 4, raised: 10, confirmed: 4, not_confirmed: 6, not_confirmed_pct: 60, too_few: false }, true], "--json carries the same per-tier numbers and the sample flag");
      check(!("provider" in j2.review), "no per-provider split is claimed: the outcome line does not record one");
      // a malformed or odd count never goes negative or throws
      land2("complex", "5/2");
      const odd = JSON.parse(run2("--json")).tiers.complex.review;
      check(odd.not_confirmed === 0 && odd.not_confirmed_pct === 0, "confirmed above raised (a hand-edited line) is clamped, not negative");
    } finally {
      rmSync(root2, { recursive: true, force: true });
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
  rmSync(DIR, { recursive: true, force: true });
}
if (failed) { console.error(`test-tiers: ${failed} check(s) failed`); process.exit(1); }
console.log("test-tiers: all checks passed");
