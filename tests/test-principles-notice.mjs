#!/usr/bin/env node
// The pstack files are copied VERBATIM, so the only way a hand edit gets caught is a hash.
// Guards for lite/docs/principles/NOTICE.md and the ten third-party files it lists:
//   1. every path the NOTICE lists exists in lite/ and its sha256 equals the recorded one;
//   2. the NOTICE carries the upstream commit, URL and the MIT copyright line exactly;
//   3. the .claude and .agents copy of each copied skill is byte-identical;
//   4. the README index links exactly the seven principle files present (no more, no fewer);
//   5. no copied file contains `{{` (bootstrap's post-copy check would fail on it);
//   6. the NOTICE lists exactly the 7 principle files + 3 skills x 2 mirrors (13 paths).
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const LITE = join(dirname(fileURLToPath(import.meta.url)), "..", "lite");
let failed = 0;
const check = (c, m) => { if (!c) { failed++; console.error(`FAIL ${m}`); } };
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

const PRINCIPLES = ["test-behavior-not-implementation", "minimize-reader-load", "model-the-domain", "fix-root-causes", "boundary-discipline", "migrate-callers-then-delete-legacy-apis", "make-operations-idempotent"];
const SKILLS = ["correct", "blast-radius", "benchmark-checklist"];
const PDIR = join(LITE, "docs", "principles");

const notice = readFileSync(join(PDIR, "NOTICE.md"), "utf8");

// 2. attribution
check(/https:\/\/github\.com\/cursor\/plugins/.test(notice), "NOTICE.md: must name the upstream URL https://github.com/cursor/plugins");
check(/f99500f/.test(notice), "NOTICE.md: must record the upstream commit");
check(notice.includes("MIT License"), "NOTICE.md: must reproduce the MIT licence text");
check(notice.includes("Copyright (c) 2026 Lauren Tan"), "NOTICE.md: must reproduce the copyright line exactly");
check(notice.includes('THE SOFTWARE IS PROVIDED "AS IS"'), "NOTICE.md: licence text is truncated");

// 1 + 6. every listed path exists and hashes to what the NOTICE says
const rows = [...notice.matchAll(/^\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|\s*`([0-9a-f]{64})`\s*\|\s*$/gm)].map((m) => ({ dest: m[1], src: m[2], hash: m[3] }));
const expected = [
  ...PRINCIPLES.map((n) => `docs/principles/${n}.md`),
  ...SKILLS.flatMap((n) => [`.claude/skills/${n}/SKILL.md`, `.agents/skills/${n}/SKILL.md`]),
];
check(JSON.stringify(rows.map((r) => r.dest).sort()) === JSON.stringify([...expected].sort()), `NOTICE.md lists ${JSON.stringify(rows.map((r) => r.dest))}, expected exactly ${JSON.stringify(expected)}`);
for (const r of rows) {
  const p = join(LITE, r.dest);
  check(existsSync(p), `NOTICE.md lists ${r.dest}, which does not exist`);
  if (!existsSync(p)) continue;
  check(sha(p) === r.hash, `${r.dest}: sha256 ${sha(p)} != NOTICE.md's ${r.hash} — a verbatim copy was edited (re-copy it from upstream and update the NOTICE, never hand-edit)`);
  check(!readFileSync(p, "utf8").includes("{{"), `${r.dest}: contains "{{" (bootstrap's leftover-placeholder check would fail)`);
  const expectSrc = r.dest.startsWith("docs/principles/") ? `skills/principle-${r.dest.split("/").pop().replace(/\.md$/, "")}/SKILL.md` : `skills/${r.dest.split("/")[2]}/SKILL.md`;
  check(r.src === expectSrc, `${r.dest}: NOTICE.md gives upstream source ${r.src}, expected ${expectSrc}`);
}

// 3. mirrors identical (they are also each hashed above, but name the failure precisely)
for (const n of SKILLS) {
  const a = join(LITE, ".claude/skills", n, "SKILL.md");
  const b = join(LITE, ".agents/skills", n, "SKILL.md");
  check(existsSync(a) && existsSync(b) && readFileSync(a).equals(readFileSync(b)), `skill ${n}: .claude and .agents copies must be byte-identical`);
}

// 4. README index = exactly the principle files on disk
const onDisk = readdirSync(PDIR).filter((f) => f.endsWith(".md") && !["README.md", "NOTICE.md"].includes(f)).sort();
check(JSON.stringify(onDisk) === JSON.stringify(PRINCIPLES.map((n) => `${n}.md`).sort()), `docs/principles/ holds ${JSON.stringify(onDisk)}, expected exactly the seven principle files`);
const readme = readFileSync(join(PDIR, "README.md"), "utf8");
const indexed = [...readme.matchAll(/^\|\s*\[([\w-]+\.md)\]\(([\w-]+\.md)\)/gm)];
check(indexed.every((m) => m[1] === m[2]), "docs/principles/README.md: link text and target differ");
check(JSON.stringify(indexed.map((m) => m[2]).sort()) === JSON.stringify(onDisk), `docs/principles/README.md indexes ${JSON.stringify(indexed.map((m) => m[2]).sort())}, expected exactly ${JSON.stringify(onDisk)}`);
const readmeLines = readme.trimEnd().split("\n").length;
check(readmeLines <= 35, `docs/principles/README.md is ${readmeLines} lines; every executor reads it, keep it to 35 or fewer`);

// ENGINEERING_PRINCIPLES links to every principle file that exists
const eng = readFileSync(join(LITE, "docs", "ENGINEERING_PRINCIPLES.md"), "utf8");
check(eng.includes("docs/principles/"), "ENGINEERING_PRINCIPLES.md: must point at docs/principles/README.md");
for (const f of onDisk) check(eng.includes(`principles/${f}`), `ENGINEERING_PRINCIPLES.md: does not link principles/${f}`);

if (failed) { console.error(`test-principles-notice: ${failed} check(s) failed`); process.exit(1); }
console.log(`test-principles-notice: all checks passed (${rows.length} listed paths)`);
