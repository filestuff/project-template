#!/usr/bin/env node
// Pre-execution lint for sprint BRIEFS (close-check.mjs lints the completion record
// AFTER a sprint; this lints the brief BEFORE it runs) and, with --record, for the
// plan record /plan appends to a proposal. Zero-dep on purpose: it ships in the lite
// tier, which has no frontmatter.mjs (it reads sprint locations from paths.mjs beside it).
//
//   plan-check.mjs [--root <repo-root>] [--record <file>] [--json] [S-NNN …]
//
// With no ids: every sprint file in <root>/docs/sprints/backlog/. With ids: those
// sprints, found in backlog/ or in-progress/. Dependency lookups consult every sprint
// folder scripts/sprint/paths.mjs knows (backlog/, in-progress/, done/<bucket>/ and the
// legacy done/ + done/archive/, rejected/; files named S-NNN-*.md).
// --root defaults to cwd; --record is resolved against --root (then cwd).
//
// Exit 0 = ok · 5 = failures · 1 = usage / unreadable / unknown id.
//
// HTML comments are blanked before any rule runs (line numbers are preserved).
// Per-sprint rules:
//   duplicate-id            another file holds the same sprint number (any state)
//   frontmatter-invalid     sprint is S-NNN and matches the filename prefix; story_points is
//                           one of 1,2,3,5,8,13 (0/missing fails); risk (if present) low|high;
//                           tier (if present) routine|standard|complex|critical; kind (if present)
//                           spike (absent = an ordinary build sprint); depends_on/blocks are flow
//                           arrays of S-NNN ids (a key that is absent counts as empty)
//   dependency-unknown      a depends_on id has no sprint file anywhere
//   dependency-rejected     a depends_on id lives in rejected/
//   dependency-cycle        a depends_on cycle (reported once per cycle, ids listed)
//   placeholder-left        template text survives: `S-NNN: [Sprint Name]`, `[Feature/Task Name]`,
//                           `path/to/…` (even in backticks), `{…}` outside code spans/fences,
//                           the template goal sentence, `Description` / `How to handle` Risks cells
//   deliverables-missing    no numbered `1. **…**` deliverable under ### Deliverables
//   criteria-missing        a deliverable has no `- [ ]` criterion before the next deliverable/heading
//   contract-unproduced     a ### Consumes bullet `… from S-NNN — …` names a sprint not in
//                           depends_on, or its first backticked identifier is absent from that
//                           sprint's ### Produces (b is skipped when it is done or rejected)
//   production-notes-missing  risk: high without ## Production notes carrying Rollback:,
//                           Observability:, Security: bullets with real (non-bare-n/a) content
//   safety-fact-missing     WARN only (1.25.0): `risk: high` with a `plan_date` whose ## Production notes has
//                           no `- Safe because: [read|ran|reproduced|unproven] <the one fact the change is
//                           safe because of>` bullet with real content. Never a failure — briefs certified
//                           before 1.25.0 do not carry it; the brief-auditor requires it from now on.
//   open-question-vague     an unchecked `- [ ]` under ## Open Questions lacks `options:`
//   citation-unresolved     a `path/file.ext:LINE[-LINE]` citation (an `L` before the number is
//                           accepted) whose file is missing under --root or too short
//   tier-unjustified        `tier: routine` — the cheapest execution setting — without what
//                           docs/sprints/tier-rubric.md demands for it: a `tier_reason:`,
//                           risk low, at most 3 story points, no open question. (Lowering
//                           needs every criterion; the ones a lint can see are checked
//                           here, the brief-auditor checks the rest.)
//   tier-unreasoned         `tier: complex|critical` — the most expensive settings — with
//                           no `tier_reason:` naming the rubric signal that decided it.
//                           (Whether the named signal holds is the brief-auditor's check.)
//   proposal-unlinked       WARN only: the body cites `docs/proposals/NNN` while `proposal:` is
//                           null — the sprint serves a proposal that cannot see it (stage
//                           close, the gate flow, coverage-ghost and the fidelity checks all
//                           key on the frontmatter link)
//   constraints-missing     `proposal: NNN` set, but ## Context has no `- Binding constraints:`
//                           line with content (`— none` counts; presence, not correctness —
//                           whether it matches the proposal is the planner's and the
//                           brief-auditor's check)
//   touches-empty           WARN only, and only when <root>/scripts/sprint/claims.mjs exists
//                           (full tier): `touches:` has no entries
//   touches-malformed       (full tier) a `touches:` entry that, after one layer of YAML quoting,
//                           still holds a quote, bracket, comma or surrounding space — it would
//                           match no path, so every claims check would pass vacuously
//   touches-unresolved      (full tier) FAIL: a token-shaped entry (no `/` or `.`) that is neither
//                           a claims-tokens.json token nor a path at the repo root; WARN: a path
//                           entry that does not exist under a top-level directory that does not
//                           exist either (new files under existing directories are fine)
// Plan record (--record <file>), a proposal or plan doc. A proposal's records may live
// beside it: when `<file-without-.md>/record.md` exists and holds a `## Plan record`, it
// is read instead of <file>. Passing that record.md directly works too.
//   record-missing          no `## Plan record` section
//   record-coverage-missing the latest entry has no table/list line referencing an S-NNN
//   record-sentinel-missing the section's last line is not `NO UNRESOLVED DECISIONS` (and no
//                           UNRESOLVED DECISIONS: bullet list)
//   record-unresolved       the section carries an `UNRESOLVED DECISIONS:` list with bullets
//   coverage-ghost          (backlog mode only) a linted sprint whose `proposal:` equals the
//                           record file's number is not mentioned in the latest entry — or,
//                           when the latest entries are `— amend` entries (/plan amend), in
//                           them or in the breakdown/recut entry they follow
// Sizing rules (v1.33). They read the latest entry's heading for the sprints it cut — the
// parenthesised ids, `(S-001..S-004)`, or the replacements after the arrow in a recut — and
// bind ONLY what opts in, so every older record, sprint and proposal passes unchanged:
//   - an entry opts in by carrying a `Sizing:` line (the planner writes one in every new entry);
//   - a proposal stage opts in by carrying an `Estimate: N–M sprints` line in its stage block,
//     which only a stage written under v1.33 has, and which also makes `Sizing:` mandatory.
//   record-sizing-missing   the entry cut sprints of a stage whose block has an Estimate, but has
//                           no `Sizing:` line
//   record-undersized       the entry has a `Sizing:` line and cut a sprint under 5 points (a
//                           `kind: spike` sprint and a `tags: [hardening]` sprint — the stage's
//                           follow-up collector — are exempt) whose id the Sizing block does not
//                           name with a reason of at least three words
//   record-over-estimate    a stage the entry cut sprints for has an Estimate, and the sprints cut
//                           for it so far (breakdown + every recut and amend; rejected ones not
//                           counted) exceed its upper bound, with no `Over estimate:` line carrying
//                           a reason in the entry
//
// Success signal (v1.38). Binds the latest entry of a PROPOSAL record (file name starts with its
// number) when it is a breakdown or recut, not an amend, dated 2026-12-21 or later; older entries
// predate the rule and pass unchanged. The proposal's Problem section ends with the observable
// signal that says the problem is solved; the entry must say which sprint will prove it:
//   `Success signal: <signal> → S-NNN` (a sprint that exists and is not rejected),
//   `Success signal: <signal> → after release — <how and when it is measured>`, or
//   `Success signal: <signal> → later stage — <which stage proves it>`.
//   record-signal-missing   the entry has no `Success signal:` line
//   record-signal-unmapped  the line names no signal, or maps it to none of the three above
//
// Human output: `FAIL <rule> <S-NNN> L<n>: <excerpt>` / `WARN …` lines, then
// `SUMMARY plan-check: <ok|FAILED> — <k> sprint(s), <n> failure(s), <w> warning(s)`.
// --json: {ok, sprints:[{sprint, file, risk, tier, failures, warnings}], record, failures}.

import { readFileSync, statSync, existsSync } from "node:fs";
import { resolve, join, basename, dirname, relative, isAbsolute } from "node:path";
import { SPRINTS, listSprintFiles } from "./paths.mjs";

const USAGE = "usage: plan-check.mjs [--root <repo-root>] [--record <file>] [--json] [S-NNN …]";
const die = (msg, code = 1) => { console.error(msg); process.exit(code); };
const argv = process.argv.slice(2);
let json = false;
let root = process.cwd();
let recordArg = null;
const ids = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--json") json = true;
  else if (a === "--root") { if (i + 1 >= argv.length) die(USAGE); root = argv[++i]; }
  else if (a.startsWith("--root=")) root = a.slice(7);
  else if (a === "--record") { if (i + 1 >= argv.length) die(USAGE); recordArg = argv[++i]; }
  else if (a.startsWith("--record=")) recordArg = a.slice(9);
  else if (a.startsWith("--")) die(USAGE);
  else if (/^S-\d+$/.test(a)) ids.push(a);
  else die(`${USAGE}\nnot a sprint id: ${a}`);
}
root = resolve(process.cwd(), root);

// --- shared text helpers (duplicated in proposal-check.mjs on purpose) ---------------
const blank = (s) => s.replace(/[^\n]/g, " ");
const stripComments = (t) => {
  let out = t.replace(/\r\n/g, "\n").replace(/<!--[\s\S]*?-->/g, blank);
  const k = out.indexOf("<!--");
  if (k !== -1) out = out.slice(0, k) + blank(out.slice(k));
  return out;
};
const maskCode = (l) => l.replace(/`+[^`]*`+/g, (m) => " ".repeat(m.length));

const CITE = /(?<![\w./@~-])((?:[\w.@~-]+\/)*[\w.@~-]+\.([A-Za-z0-9]{1,8})):L?(\d+)(?:-L?(\d+))?(?![\w:])/g;
const TLDS = new Set(["com", "org", "net", "io", "dev", "local", "app", "ai", "co", "edu", "gov"]);
const lineCountCache = new Map();
const countLines = (abs) => {
  if (lineCountCache.has(abs)) return lineCountCache.get(abs);
  let n = null;
  try {
    if (statSync(abs).isFile()) {
      const t = readFileSync(abs, "utf8");
      n = t.length === 0 ? 0 : t.split("\n").length - (t.endsWith("\n") ? 1 : 0);
    }
  } catch { n = null; }
  lineCountCache.set(abs, n);
  return n;
};

// Parse a document (comments already blanked) into lines, fences and headings.
// `{…}` placeholders: only the ones the shipped template actually contains count. A
// generic "any braces outside code" rule fails honest prose (`returns {ok: true}`), and a
// lint that cries wolf gets bypassed. The template is read from the repo being linted.
function templatePlaceholders(rootDir, rel) {
  let text;
  try {
    text = readFileSync(join(rootDir, rel), "utf8");
  } catch {
    return null; // no template in this repo — brace placeholders cannot be checked
  }
  const bare = text.replace(/<!--[\s\S]*?-->/g, "");
  return new Set([...bare.matchAll(/\{[^{}\n]*\}/g)].map((m) => m[0]));
}
const hasTemplateBrace = (set, masked) => {
  if (!set) return false;
  for (const m of masked.matchAll(/\{[^{}]*\}/g)) if (set.has(m[0])) return true;
  return false;
};

const TEMPLATE_BRACES = templatePlaceholders(root, "docs/sprints/SPRINT_TEMPLATE.md");

function parseDoc(stripped) {
  const lines = stripped.split("\n");
  const fence = new Array(lines.length).fill(false);
  let open = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) { fence[i] = true; open = !open; continue; }
    fence[i] = open;
  }
  const headings = [];
  for (let i = 0; i < lines.length; i++) {
    if (fence[i]) continue;
    const m = /^(#{1,6})\s+(.+?)\s*$/.exec(lines[i]);
    if (m) headings.push({ i, level: m[1].length, title: m[2].trim() });
  }
  const hset = new Set(headings.map((h) => h.i));
  const isBlank = (i) => lines[i].trim() === "";
  const sectionOf = (title, level, from = 0, to = lines.length) => {
    const h = headings.find((x) => x.level === level && x.i >= from && x.i < to && x.title.toLowerCase() === title.toLowerCase());
    if (!h) return null;
    const next = headings.find((x) => x.i > h.i && x.level <= level);
    return { heading: h.i, start: h.i + 1, end: Math.min(next ? next.i : lines.length, to) };
  };
  const body = (r) => {
    const out = [];
    for (let i = r.start; i < r.end; i++) if (!isBlank(i) && !hset.has(i)) out.push(i);
    return out;
  };
  return { lines, fence, headings, hset, isBlank, sectionOf, body };
}

// Frontmatter (flat `key: value` plus block lists) from blanked lines.
function parseFrontmatter(lines) {
  if (lines[0] !== "---") return { ok: false, end: -1, get: () => null, block: () => [] };
  const end = lines.indexOf("---", 1);
  if (end === -1) return { ok: false, end: -1, get: () => null, block: () => [] };
  const get = (key) => {
    const re = new RegExp(`^${key}:\\s*(.*)$`);
    for (let i = 1; i < end; i++) {
      const m = re.exec(lines[i]);
      if (m) return { value: m[1].trim().replace(/^(["'])(.*)\1$/, "$2"), raw: m[1], line: i };
    }
    return null;
  };
  // Block-list items as written (quotes and `# comments` kept), with their line index.
  const blockLines = (key) => {
    const h = get(key);
    if (!h) return [];
    const out = [];
    for (let i = h.line + 1; i < end && /^\s+-\s+/.test(lines[i]); i++) out.push({ text: lines[i].replace(/^\s+-\s+/, "").replace(/\s#.*$/, ""), line: i });
    return out;
  };
  const block = (key) => blockLines(key).map((e) => e.text.trim());
  return { ok: true, end, get, block, blockLines };
}
// One YAML list item → its value: `"a"` / `'a'` lose one layer of quotes, bare is trimmed.
function unquoteItem(text) {
  const t = text.trim();
  const m = /^"((?:[^"\\]|\\.)*)"$/.exec(t) ?? /^'((?:[^']|'')*)'$/.exec(t);
  if (!m) return t;
  if (t[0] === "'") return m[1].replace(/''/g, "'");
  try { return JSON.parse(`"${m[1]}"`); } catch { return m[1]; }
}
// claims-tokens.json beside claims.mjs (full tier) → its tokens, or null when absent.
function claimTokens(rootDir) {
  try { return JSON.parse(readFileSync(join(rootDir, "scripts/sprint/claims-tokens.json"), "utf8")).tokens ?? {}; } catch { return null; }
}
// Flow array `[S-001, S-002]` → {ids} or {error}.
function flowIds(value) {
  const m = /^\[(.*)\]$/.exec(value);
  if (!m) return { error: `not a flow array: ${value}` };
  const items = m[1].split(",").map((s) => s.trim().replace(/^(["'])(.*)\1$/, "$2")).filter(Boolean);
  const bad = items.filter((s) => !/^S-\d+$/.test(s));
  if (bad.length) return { error: `not S-NNN ids: ${bad.join(", ")}` };
  return { ids: items };
}

// --- locate sprint files -----------------------------------------------------------------
// Every folder that can hold a sprint file (scripts/sprint/paths.mjs); `dir` here is the
// file's state — backlog | in-progress | done | rejected — whatever folder holds it.
const index = new Map(); // id → [{dir, file}] in lookup-preference order
const dirExists = { backlog: existsSync(join(root, SPRINTS, "backlog")) };
for (const s of listSprintFiles(root)) {
  if (!index.has(s.id)) index.set(s.id, []);
  index.get(s.id).push({ dir: s.state, file: s.file });
}
const order = { backlog: 0, "in-progress": 1, done: 2, rejected: 3 };
for (const locs of index.values()) locs.sort((a, b) => order[a.dir] - order[b.dir]);

const locate = (id) => index.get(id)?.[0] ?? null;

const cache = new Map(); // file → parsed sprint
function load(file) {
  if (cache.has(file)) return cache.get(file);
  let raw;
  try { raw = readFileSync(file, "utf8"); } catch (e) { die(`cannot read ${file}: ${e.message}`); }
  const doc = parseDoc(stripComments(raw));
  const fm = parseFrontmatter(doc.lines);
  const o = { file, doc, fm };
  cache.set(file, o);
  return o;
}
const depsOf = (file) => {
  const o = load(file);
  const d = o.fm.get("depends_on");
  if (!d) return [];
  const r = flowIds(d.value);
  return r.ids ?? [];
};
// Bullets under `## Interface Contract` → `### <which>`; `null` body = none.
function contractBullets(o, which) {
  const { doc } = o;
  const ic = doc.sectionOf("Interface Contract", 2);
  if (!ic) return { bullets: [], none: true };
  const sub = doc.sectionOf(which, 3, ic.start, ic.end);
  if (!sub) return { bullets: [], none: true };
  const content = doc.body(sub);
  const bullets = content.filter((i) => /^\s*[-*]\s+/.test(doc.lines[i])).map((i) => ({ i, text: doc.lines[i].replace(/^\s*[-*]\s+/, "") }));
  return { bullets, none: bullets.length === 0 };
}

// --- choose the sprints to lint --------------------------------------------------------------
const targets = [];
if (ids.length === 0) {
  if (!dirExists.backlog) die(`no backlog directory: ${join(root, SPRINTS, "backlog")}`);
  for (const [id, locs] of [...index.entries()].sort()) for (const l of locs) if (l.dir === "backlog") targets.push({ id, ...l });
} else {
  for (const id of ids) {
    const l = (index.get(id) ?? []).find((x) => x.dir === "backlog" || x.dir === "in-progress");
    if (!l) die(`unknown sprint ${id}: no ${id}-*.md in backlog/ or in-progress/ under ${join(root, "docs/sprints")}`);
    targets.push({ id, ...l });
  }
}
const explicit = ids.length > 0;
const relFile = (f) => relative(root, f) || f;

// --- per-sprint lint -----------------------------------------------------------------------------
const fullTier = existsSync(join(root, "scripts/sprint/claims.mjs"));
const listed = listSprintFiles(root);
const results = [];
for (const t of targets) {
  const o = load(t.file);
  const { doc, fm } = o;
  const { lines } = doc;
  const failures = [];
  const warnings = [];
  const fail = (rule, i, text) => failures.push({ rule, line: Math.max(i, 0) + 1, text: String(text ?? lines[i]).trim().slice(0, 120) });
  const warn = (rule, i, text) => warnings.push({ rule, line: Math.max(i, 0) + 1, text: String(text ?? lines[i]).trim().slice(0, 120) });
  const start = fm.ok ? fm.end + 1 : 0;
  const prefix = (/^(S-\d+)-/.exec(basename(t.file)) ?? [])[1];

  // duplicate-id — two files claiming one sprint number (ids come from `paths.mjs next-id`)
  const twins = listed.filter((x) => x.num === Number(t.id.slice(2)));
  if (twins.length > 1) fail("duplicate-id", 0, `${t.id} is held by ${twins.length} files: ${twins.map((x) => x.rel).join(", ")}`);

  // frontmatter-invalid
  let depends = [];
  if (!fm.ok) fail("frontmatter-invalid", 0, "no frontmatter (file must start with --- and close it)");
  else {
    const sp = fm.get("sprint");
    if (!sp) fail("frontmatter-invalid", 0, "missing `sprint:`");
    else if (!/^S-\d+$/.test(sp.value)) fail("frontmatter-invalid", sp.line, `sprint: ${sp.value} — must match S-NNN`);
    else if (sp.value !== prefix) fail("frontmatter-invalid", sp.line, `sprint: ${sp.value} does not match filename prefix ${prefix}`);
    const pts = fm.get("story_points");
    if (!pts) fail("frontmatter-invalid", 0, "missing `story_points:` (one of 1,2,3,5,8,13)");
    else if (![1, 2, 3, 5, 8, 13].includes(Number(pts.value)) || pts.value === "") fail("frontmatter-invalid", pts.line, `story_points: ${pts.value} — must be one of 1,2,3,5,8,13`);
    const risk = fm.get("risk");
    if (risk && !["low", "high"].includes(risk.value)) fail("frontmatter-invalid", risk.line, `risk: ${risk.value} — must be low | high`);
    const tier = fm.get("tier");
    if (tier && !["routine", "standard", "complex", "critical"].includes(tier.value)) fail("frontmatter-invalid", tier.line, `tier: ${tier.value} — must be routine | standard | complex | critical`);
    const kind = fm.get("kind");
    if (kind && !["", "null", "~", "spike"].includes(kind.value)) fail("frontmatter-invalid", kind.line, `kind: ${kind.value} — the only value is spike (leave the key out for an ordinary build sprint)`);
    for (const key of ["depends_on", "blocks"]) {
      const h = fm.get(key);
      if (!h) continue;
      const r = flowIds(h.value);
      if (r.error) fail("frontmatter-invalid", h.line, `${key}: ${r.error}`);
      else if (key === "depends_on") depends = r.ids;
    }
  }
  const riskVal = fm.ok ? fm.get("risk")?.value ?? null : null;
  const tierVal = fm.ok ? fm.get("tier")?.value ?? null : null;

  // tier-unjustified / tier-unreasoned — both ends of the rubric are earned
  // (docs/sprints/tier-rubric.md). Going DOWN to routine needs every criterion and a
  // recorded reason, so the mechanical ones are checked here. Going UP to complex or
  // critical needs a named signal: with no tier_reason the sprint cannot be certified
  // (a pre-1.14 brief carrying a bare `tier: complex` gets its reason, or a lower tier,
  // at /sprint plan). Whether the reason holds is the brief-auditor's check, not a lint's.
  if (fm.ok && tierVal) {
    const tierLine = fm.get("tier").line;
    const reason = (fm.get("tier_reason")?.value ?? "").trim();
    const hasReason = reason !== "" && reason !== "null" && reason !== "~";
    if (tierVal === "routine") {
      if (!hasReason) fail("tier-unjustified", tierLine, "tier: routine needs tier_reason: naming the existing pattern it follows (file:line)");
      if (riskVal === "high") fail("tier-unjustified", tierLine, "tier: routine with risk: high — routine needs risk: low; a high-risk sprint is at least standard");
      const pts = Number(fm.get("story_points")?.value);
      if (pts > 3) fail("tier-unjustified", tierLine, `tier: routine with story_points: ${pts} — routine is at most 3 points`);
    } else if ((tierVal === "complex" || tierVal === "critical") && !hasReason) {
      fail("tier-unreasoned", tierLine, `tier: ${tierVal} has no tier_reason: — name the rubric signal that decided it, or lower the tier to standard`);
    }
  }

  // dependency-unknown / dependency-rejected
  const depLine = fm.ok ? fm.get("depends_on")?.line ?? 0 : 0;
  for (const d of depends) {
    const locs = index.get(d);
    if (!locs) fail("dependency-unknown", depLine, `${d} has no sprint file in backlog/, in-progress/, done/ or rejected/`);
    else if (locs.every((l) => l.dir === "rejected")) fail("dependency-rejected", depLine, `${d} lives in rejected/ — re-wire or drop the edge`);
  }

  // placeholder-left (one failure per line)
  let inRisks = false;
  for (let i = 0; i < lines.length; i++) {
    if (doc.fence[i]) continue;
    const l = lines[i];
    const h = doc.headings.find((x) => x.i === i);
    if (h && h.level <= 2) inRisks = h.level === 2 && /^risks$/i.test(h.title);
    let hit = false;
    if (/One sentence describing what "done" looks like/.test(l)) hit = true;
    if (i >= start) {
      if (/^#\s+S-NNN\b/.test(l) || l.includes("[Sprint Name]") || l.includes("[Feature/Task Name]")) hit = true;
      else if (/\bpath\/to\//.test(l)) hit = true;
      else if (hasTemplateBrace(TEMPLATE_BRACES, maskCode(l))) hit = true;
      else if (inRisks && l.trim().startsWith("|")) {
        const cells = l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
        if (cells.some((c) => c === "Description" || c === "How to handle")) hit = true;
      }
    }
    if (hit) fail("placeholder-left", i, l);
  }

  // deliverables-missing / criteria-missing
  const deliv = doc.sectionOf("Deliverables", 3);
  if (!deliv) fail("deliverables-missing", 0, "no `### Deliverables` section");
  else {
    const items = [];
    for (let i = deliv.start; i < deliv.end; i++) if (!doc.fence[i] && /^\d+\.\s+\*\*/.test(lines[i])) items.push(i);
    if (items.length === 0) fail("deliverables-missing", deliv.heading, "no numbered `1. **…**` deliverable under ### Deliverables");
    items.forEach((s, k) => {
      const e = k + 1 < items.length ? items[k + 1] : deliv.end;
      let has = false;
      for (let i = s + 1; i < e; i++) if (/^\s*- \[[ xX]\]/.test(lines[i])) { has = true; break; }
      if (!has) fail("criteria-missing", s, `${lines[s].trim()}  ← no \`- [ ]\` acceptance criterion`);
    });
  }

  // contract-unproduced
  {
    const cons = contractBullets(o, "Consumes");
    for (const b of cons.bullets) {
      if (/^(—|–|-)?\s*none\b/i.test(b.text)) continue;
      const m = /\bfrom\s+(S-\d+)\b/.exec(b.text);
      if (!m) { fail("contract-unproduced", b.i, `${b.text}  ← no \`from S-NNN\` source sprint`); continue; }
      const dep = m[1];
      if (!depends.includes(dep)) { fail("contract-unproduced", b.i, `${b.text}  ← ${dep} is not in depends_on`); continue; }
      const loc = locate(dep);
      if (!loc || loc.dir === "done" || loc.dir === "rejected") continue; // (b) only for live dependencies
      const idm = /`([^`]+)`/.exec(b.text);
      if (!idm) { fail("contract-unproduced", b.i, `${b.text}  ← no backticked identifier to check`); continue; }
      const prod = contractBullets(load(loc.file), "Produces");
      if (!prod.bullets.some((p) => p.text.includes(idm[1]))) fail("contract-unproduced", b.i, `${b.text}  ← \`${idm[1]}\` is not in ${dep}'s ### Produces`);
    }
  }

  // production-notes-missing
  if (riskVal === "high") {
    const pn = doc.sectionOf("Production notes", 2);
    if (!pn) fail("production-notes-missing", 0, "risk: high requires a ## Production notes section");
    else {
      for (const key of ["Rollback", "Observability", "Security"]) {
        const re = new RegExp(`^\\s*[-*]\\s*(?:\\*\\*)?${key}(?:\\*\\*)?:\\s*(.*)$`, "i");
        let found = null;
        for (let i = pn.start; i < pn.end; i++) {
          const m = re.exec(lines[i]);
          if (!m) continue;
          let v = m[1];
          for (let j = i + 1; j < pn.end && /^\s+\S/.test(lines[j]) && !/^\s*[-*]\s/.test(lines[j]); j++) v += ` ${lines[j]}`;
          found = { i, v: v.trim() };
          break;
        }
        if (!found) { fail("production-notes-missing", pn.heading, `## Production notes has no \`- ${key}:\` bullet`); continue; }
        const na = /^(n\/a|none)\b\.?(.*)$/i.exec(found.v);
        const reason = na ? na[2].replace(/^[\s—–:.-]+/, "").trim() : "";
        if (found.v === "" || found.v.startsWith("{") || /^<.*>$/.test(found.v) || /^\[.*\]$/.test(found.v) || (na && reason === "")) {
          fail("production-notes-missing", found.i, `${key}: needs a concrete answer or \`n/a — <why>\``);
        }
      }
    }
  }

  // safety-fact-missing — WARN only. A high-risk brief names the one fact its change is safe
  // because of and how far that fact was proven (the `blast-radius` skill's ladder).
  if (riskVal === "high" && fm.ok) {
    const pd = (fm.get("plan_date")?.value ?? "").trim();
    const pn = doc.sectionOf("Production notes", 2);
    if (pn && pd !== "" && pd !== "null" && pd !== "~") {
      const re = /^\s*[-*]\s*(?:\*\*)?Safe because(?:\*\*)?:\s*(.*)$/i;
      let hit = null;
      for (let i = pn.start; i < pn.end && !hit; i++) {
        const m = re.exec(lines[i]);
        if (!m) continue;
        let v = m[1];
        for (let j = i + 1; j < pn.end && /^\s+\S/.test(lines[j]) && !/^\s*[-*]\s/.test(lines[j]); j++) v += ` ${lines[j]}`;
        hit = { i, v: v.trim() };
      }
      const body = hit ? hit.v.replace(/^\[(read|ran|reproduced|unproven)\]\s*/i, "") : "";
      if (!hit) warn("safety-fact-missing", pn.heading, "risk: high — ## Production notes has no `- Safe because: [read|ran|reproduced|unproven] <the one fact this is safe because of>` bullet (blast-radius skill)");
      else if (!/^\[(read|ran|reproduced|unproven)\]/i.test(hit.v)) warn("safety-fact-missing", hit.i, "Safe because: names no evidence level — lead with [read], [ran], [reproduced] or [unproven]");
      else if (body === "" || body.startsWith("{") || /^<.*>$/.test(body) || /^(n\/a|none|tbd)\b/i.test(body)) warn("safety-fact-missing", hit.i, "Safe because: needs the specific fact, not a placeholder or n/a");
    }
  }

  // open-question-vague
  {
    const oq = doc.sectionOf("Open Questions", 2);
    if (oq) {
      for (let i = oq.start; i < oq.end; i++) {
        if (!/^\s*[-*]\s+\[ \]/.test(lines[i])) continue;
        let tx = lines[i];
        for (let j = i + 1; j < oq.end && !doc.isBlank(j) && !/^\s*[-*]\s+\[/.test(lines[j]) && !doc.hset.has(j); j++) tx += ` ${lines[j]}`;
        if (!tx.toLowerCase().includes("options:")) fail("open-question-vague", i, `${lines[i].trim()}  ← no \`options:\``);
        if (tierVal === "routine") fail("tier-unjustified", i, "tier: routine with an open question — a sprint with an undecided choice is at least standard");
      }
    }
  }

  // citation-unresolved (body only, outside fences)
  for (let i = start; i < lines.length; i++) {
    if (doc.fence[i]) continue;
    const l = lines[i];
    CITE.lastIndex = 0;
    for (let m = CITE.exec(l); m; m = CITE.exec(l)) {
      const [raw, p, ext, a, b] = m;
      const before = l[m.index - 1] ?? "";
      if (/[{}<>]/.test(before) || /[{}<>]/.test(p) || /^https?/i.test(p)) continue;
      if (!/[A-Za-z]/.test(ext)) continue;
      if (!p.includes("/") && TLDS.has(ext.toLowerCase())) continue;
      const n = countLines(resolve(root, p));
      const s = Number(a);
      const e = b === undefined ? s : Number(b);
      if (n === null) fail("citation-unresolved", i, `${raw} — file not found under ${root}`);
      else if (s < 1 || e < s || e > n) fail("citation-unresolved", i, `${raw} — file has only ${n} line(s)`);
    }
  }

  // touches-empty (WARN) · touches-malformed / touches-unresolved (FAIL) — full tier only
  if (fullTier && fm.ok) {
    const h = fm.get("touches");
    const raw = h ? h.raw.replace(/\s#.*$/, "").trim() : "";
    const flow = /^\[(.*)\]$/.exec(raw);
    const entries = h
      ? flow
        ? flow[1].split(",").map((x) => ({ text: x, line: h.line })).filter((e) => e.text.trim())
        : raw && raw !== "null" ? [{ text: raw, line: h.line }] : fm.blockLines("touches")
      : [];
    if (entries.length === 0) warn("touches-empty", h ? h.line : 0, "touches: has no entries — /sprint plan should populate the file-claims manifest");
    const tokens = claimTokens(root);
    for (const e of entries) {
      // One layer of YAML quoting is legal; what is left must be a bare claim.
      const v = unquoteItem(e.text);
      if (/["'`,[\]]/.test(v) || v === "" || v !== v.trim()) {
        fail("touches-malformed", e.line, `touches: ${e.text.trim()}  ← a claim is a bare path, \`dir/**\` or token; this one would match nothing`);
        continue;
      }
      if (tokens && Object.hasOwn(tokens, v)) continue;
      const path = v.endsWith("/**") ? v.slice(0, -3) : v;
      if (existsSync(join(root, path))) continue;
      if (!/[/.]/.test(v)) {
        fail("touches-unresolved", e.line, `touches: ${v}  ← neither a claims-tokens.json token nor a path at the repo root`);
        continue;
      }
      // A new file is a legal claim; a new file under a top-level directory that does not
      // exist is usually a typo (it may be a new package — then say so in the brief).
      const top = path.split("/")[0];
      if (path.includes("/") && !existsSync(join(root, top))) warn("touches-unresolved", e.line, `touches: ${v}  ← no such path, and no top-level \`${top}/\` either — a typo, or a new package?`);
    }
  }

  // proposal-unlinked (WARN) · constraints-missing (FAIL) — the proposal anchor
  const propH = fm.ok ? fm.get("proposal") : null;
  const propVal = propH && /^\d+$/.test(propH.value) ? propH.value : null;
  if (propVal === null) {
    for (let i = start; i < lines.length; i++) {
      const m = /docs\/proposals\/(\d+)/.exec(lines[i]);
      if (!m) continue;
      warn("proposal-unlinked", i, `body cites proposal ${m[1]} but \`proposal:\` is null — link it (frontmatter proposal:/stage:) so stage close, the gate flow and the fidelity checks see this sprint`);
      break;
    }
  } else {
    const ctx = doc.sectionOf("Context", 2);
    let ok = false;
    if (ctx) {
      for (let i = ctx.start; i < ctx.end; i++) {
        const m = /^\s*[-*]\s+(?:\*\*)?Binding constraints:?(?:\*\*)?:?\s*(.*)$/.exec(lines[i]);
        if (!m) continue;
        // Content on the line, or an indented sub-list right below it.
        if (m[1].trim() !== "" || (i + 1 < ctx.end && /^\s{2,}[-*]\s+\S/.test(lines[i + 1]))) ok = true;
        break;
      }
    }
    if (!ok) fail("constraints-missing", ctx ? ctx.heading : 0, `proposal: ${propVal} but ## Context has no filled \`- Binding constraints:\` line — copy the proposal's constraints verbatim, or write \`— none\``);
  }

  results.push({ id: t.id, file: t.file, dir: t.dir, failures, warnings, risk: riskVal, tier: tierVal, proposal: propVal, proposalLine: propH?.line ?? 0 });
}

// --- dependency-cycle ----------------------------------------------------------------------------------
{
  const color = new Map(); // id → 1 gray, 2 black
  const reported = new Set();
  const stack = [];
  const visit = (id, owner) => {
    color.set(id, 1);
    stack.push(id);
    const loc = locate(id);
    for (const d of loc ? depsOf(loc.file) : []) {
      if (color.get(d) === 1) {
        const cyc = stack.slice(stack.indexOf(d));
        const key = [...cyc].sort().join(",");
        if (!reported.has(key)) {
          reported.add(key);
          const r = owner;
          r.failures.push({ rule: "dependency-cycle", line: 1, text: [...cyc, d].join(" -> ") });
        }
      } else if (!color.has(d)) visit(d, owner);
    }
    stack.pop();
    color.set(id, 2);
  };
  for (const r of results) if (!color.has(r.id)) visit(r.id, r);
}

// --- sizing rules (v1.33) -----------------------------------------------------------------------------
// See the header: these bind only a record entry that carries a `Sizing:` line, or a proposal
// stage whose block carries an `Estimate:` line. Everything written before v1.33 has neither.
const labelRe = (label) => new RegExp(`^\\s*(?:[-*]\\s*)?(?:\\*\\*)?${label}(?:\\*\\*)?:\\s*(.*)$`, "i");
const indentOf = (l) => /^\s*/.exec(l)[0].length;
const wordsOf = (t) => t.replace(/\bS-\d+\b/g, " ").replace(/\(\s*\d+\s*(?:pts?|points?)?\s*\)/gi, " ").replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean).length;
// A labelled line and what hangs under it: indented continuation lines and deeper bullets,
// up to a blank line, a heading, or a sibling bullet.
function labelBlock(doc, idxs, label) {
  const re = labelRe(label);
  const at = idxs.find((i) => re.test(doc.lines[i]));
  if (at === undefined) return null;
  const ind = indentOf(doc.lines[at]);
  const out = [at];
  for (let j = at + 1; j < doc.lines.length; j++) {
    if (doc.isBlank(j) || doc.hset.has(j)) break;
    if (indentOf(doc.lines[j]) <= ind && /^\s*[-*]\s/.test(doc.lines[j])) break;
    out.push(j);
  }
  return { at, idx: out, text: out.map((i) => doc.lines[i]).join("\n") };
}
// The sprint ids a Plan record entry cut, from its heading: `(S-001..S-004)`, `(S-003)`, or the
// replacements after the arrow in `recut (S-002 → S-006)`.
function cutIds(heading) {
  const m = /\(([^)]*S-\d+[^)]*)\)/.exec(heading);
  if (!m) return [];
  const arrow = /(?:→|->)/.exec(m[1]);
  const part = arrow ? m[1].slice(arrow.index + arrow[0].length) : m[1];
  const ids = [];
  for (const r of part.matchAll(/S-(\d+)(?:\s*\.\.\s*S-(\d+))?/g)) {
    const a = Number(r[1]);
    const b = r[2] === undefined ? a : Number(r[2]);
    for (let n = a; n <= b && n - a < 200; n++) ids.push(`S-${String(n).padStart(3, "0")}`);
  }
  return ids;
}
// `Estimate: 13–18 sprints` / `Estimate: 6 sprints` → {lo, hi}; anything else → null.
function parseEstimate(text) {
  const m = /^~?\s*(\d+)(?:\s*[–-]\s*(\d+))?\s+sprints?\b/i.exec(text.trim());
  if (!m) return null;
  const lo = Number(m[1]);
  const hi = m[2] === undefined ? lo : Number(m[2]);
  return lo >= 1 && hi >= lo ? { lo, hi } : null;
}
// stage id → {lo, hi} for every `### Stage k` block of the proposal that carries a valid Estimate.
function stageEstimates(file) {
  let raw;
  try { raw = readFileSync(file, "utf8"); } catch { return new Map(); }
  const d = parseDoc(stripComments(raw));
  const stages = d.sectionOf("Stages", 2);
  const out = new Map();
  if (!stages) return out;
  for (const h of d.headings) {
    if (h.level !== 3 || h.i < stages.start || h.i >= stages.end) continue;
    const id = /^stage\s*(\d+[a-z]?)\b/i.exec(h.title)?.[1]?.toLowerCase();
    if (!id) continue;
    const next = d.headings.find((x) => x.i > h.i && x.level <= 3);
    const end = Math.min(next ? next.i : d.lines.length, stages.end);
    const idxs = [];
    for (let i = h.i + 1; i < end; i++) if (!d.fence[i]) idxs.push(i);
    const b = labelBlock(d, idxs, "Estimate");
    const est = b ? parseEstimate(d.lines[b.at].replace(labelRe("Estimate"), "$1")) : null;
    if (est) out.set(id, est);
  }
  return out;
}
const hasTag = (id, tag) => {
  const loc = (index.get(id) ?? []).find((l) => l.dir !== "rejected");
  if (!loc) return false;
  const fm = load(loc.file).fm;
  const flow = /^\[(.*)\]$/.exec(fm.get("tags")?.value ?? "");
  const tags = flow ? flow[1].split(",").map((t) => t.trim().replace(/^(["'])(.*)\1$/, "$2")) : fm.block("tags");
  return tags.includes(tag);
};
const sprintField = (id, key) => {
  const loc = (index.get(id) ?? []).find((l) => l.dir !== "rejected");
  if (!loc) return null;
  return load(loc.file).fm.get(key)?.value ?? null;
};
function sizingChecks({ doc, sec, subs, es, entry, owner, propFile, fail }) {
  if (subs.length === 0) return;
  const heading = doc.lines[subs[subs.length - 1].i];
  const cut = cutIds(heading).filter((id) => (index.get(id) ?? []).some((l) => l.dir !== "rejected"));
  const num = /^(\d+)/.exec(owner)?.[1];
  const estimates = num ? stageEstimates(propFile) : new Map();
  // The estimated stages this entry cut sprints for (sprint `proposal:` = this proposal, `stage:` = k).
  const covered = new Set();
  for (const id of cut) {
    const p = sprintField(id, "proposal");
    const st = sprintField(id, "stage");
    if (num && p && /^\d+$/.test(p) && Number(p) === Number(num) && st && estimates.has(st.toLowerCase())) covered.add(st.toLowerCase());
  }
  const sizing = labelBlock(doc, entry, "Sizing");
  if (covered.size > 0 && !sizing) {
    fail("record-sizing-missing", es, `entry cuts sprints for stage ${[...covered].join(", ")}, which has an Estimate, but has no \`Sizing:\` line — state each sprint under 5 points with its reason, or that none is`);
  }
  if (sizing) {
    for (const id of cut) {
      const pts = Number(sprintField(id, "story_points"));
      const kind = sprintField(id, "kind");
      if (!(pts >= 1 && pts < 5) || kind === "spike" || hasTag(id, "hardening")) continue;
      // The reason is what follows the id on its line: "S-002 (3) — S-003 is blocked on it and merging would hold it up".
      const reasoned = sizing.idx.some((i) => {
        const l = doc.lines[i].replace(labelRe("Sizing"), "$1");
        const m = new RegExp(`\\b${id}\\b`).exec(l);
        return m !== null && wordsOf(l.slice(m.index + id.length)) >= 3;
      });
      if (!reasoned) fail("record-undersized", sizing.at, `${id} is ${pts} points (under 5) and the Sizing block gives no reason — merge it into a neighbour, or say why it stands alone (e.g. "${id} (${pts}) — S-NNN is blocked on it and merging would hold that one up")`);
    }
  }
  // Cumulative count per covered stage: every sprint cut for it, in any folder but rejected/.
  for (const k of covered) {
    const { lo, hi } = estimates.get(k);
    let count = 0;
    for (const id of index.keys()) {
      const p = sprintField(id, "proposal");
      const st = sprintField(id, "stage");
      if (p && /^\d+$/.test(p) && Number(p) === Number(num) && st && st.toLowerCase() === k) count++;
    }
    if (count <= hi) continue;
    const over = labelBlock(doc, entry, "Over estimate");
    const range = lo === hi ? `${hi}` : `${lo}–${hi}`;
    if (!over || wordsOf(over.text.replace(labelRe("Over estimate"), "$1")) < 3) {
      fail("record-over-estimate", over ? over.at : es, `stage ${k}: ${count} sprints cut so far (rejected excluded) against an estimate of ${range} — add an \`Over estimate:\` line to this entry giving the reason, or merge sprints`);
    }
  }
}

// --- success signal (v1.38) ------------------------------------------------------------------------------
const SIGNAL_FROM = "2026-12-21";
function signalChecks({ doc, subs, entry, owner, fail }) {
  if (subs.length === 0 || !/^\d+/.test(owner)) return;
  const es = subs[subs.length - 1].i;
  const heading = doc.lines[es];
  const date = /^#{3}\s+(\d{4}-\d{2}-\d{2})\b/.exec(heading)?.[1];
  if (!date || date < SIGNAL_FROM || /—\s*amend\b/i.test(heading)) return;
  const re = labelRe("Success signal");
  const at = entry.find((i) => re.test(doc.lines[i]));
  if (at === undefined) {
    fail("record-signal-missing", es, "entry has no `Success signal:` line — map the proposal's success signal to the sprint whose End-to-end Verification proves it (`→ S-NNN`), or say `→ after release — <how, when>` or `→ later stage — <which>`");
    return;
  }
  const text = doc.lines[at].replace(re, "$1");
  const m = /^(.*?)(?:→|->)\s*(.*)$/.exec(text);
  const signal = m ? m[1].trim() : "";
  const target = m ? m[2].trim() : "";
  const id = /^(S-\d+)\b/.exec(target)?.[1];
  const live = id ? (index.get(id) ?? []).some((l) => l.dir !== "rejected") : false;
  const ok = signal !== "" && (live || /^after release\s*[—–-]\s*\S/i.test(target) || /^later stage\s*[—–-]\s*\S/i.test(target));
  if (!ok) fail("record-signal-unmapped", at, id && !live ? `${id} is not a live sprint — map the signal to the sprint that proves it` : "write `Success signal: <signal> → S-NNN`, `→ after release — <how, when>` or `→ later stage — <which>`");
}

// --- plan record ---------------------------------------------------------------------------------------
let record = null;
let recordFailures = 0;
if (recordArg !== null) {
  let rf = isAbsolute(recordArg) ? recordArg : resolve(root, recordArg);
  if (!existsSync(rf) && !isAbsolute(recordArg) && existsSync(resolve(process.cwd(), recordArg))) rf = resolve(process.cwd(), recordArg);
  let raw;
  try { raw = readFileSync(rf, "utf8"); } catch (e) { die(`cannot read ${recordArg}: ${e.message}`); }
  // `owner` names the proposal the record belongs to (its number drives coverage-ghost);
  // `rf` becomes the file the record is actually read from.
  let owner = basename(rf);
  let propFile = rf; // the proposal document (its stage blocks carry the Estimate lines)
  if (owner === "record.md") {
    owner = basename(dirname(rf));
    propFile = join(dirname(dirname(rf)), `${owner}.md`);
  } else {
    const side = join(rf.replace(/\.md$/i, ""), "record.md");
    let sideRaw = null;
    try { sideRaw = readFileSync(side, "utf8"); } catch { /* no record folder */ }
    if (sideRaw !== null && parseDoc(stripComments(sideRaw)).sectionOf("Plan record", 2)) { raw = sideRaw; rf = side; }
  }
  const doc = parseDoc(stripComments(raw));
  const { lines } = doc;
  const failures = [];
  const fail = (rule, i, text) => failures.push({ rule, line: Math.max(i, 0) + 1, text: String(text ?? lines[i]).trim().slice(0, 120) });
  const sec = doc.sectionOf("Plan record", 2);
  let entryText = "";
  if (!sec) fail("record-missing", 0, "no `## Plan record` section (an entry inside an HTML comment does not count)");
  else {
    const subs = doc.headings.filter((h) => h.level === 3 && h.i >= sec.start && h.i < sec.end);
    const es = subs.length ? subs[subs.length - 1].i : sec.start;
    const entry = [];
    for (let i = es; i < sec.end; i++) if (!doc.fence[i]) entry.push(i);
    // coverage-ghost reads the newest breakdown/recut entry plus every `— amend` entry
    // appended after it: an amend adds one sprint without re-mapping the whole stage.
    let from = subs.length - 1;
    while (from > 0 && /—\s*amend\b/i.test(lines[subs[from].i])) from--;
    const ghostStart = subs.length ? subs[from].i : sec.start;
    const ghostLines = [];
    for (let i = ghostStart; i < sec.end; i++) if (!doc.fence[i]) ghostLines.push(lines[i]);
    entryText = ghostLines.join("\n");
    const cov = entry.filter((i) => /^\s*(\||[-*]\s|\d+\.\s)/.test(lines[i]) && /S-\d+/.test(lines[i]));
    if (cov.length === 0) fail("record-coverage-missing", es, "latest Plan record entry has no coverage map (a table/list whose lines reference S-NNN)");
    let last = -1;
    for (let i = sec.end - 1; i >= sec.start; i--) if (!doc.isBlank(i)) { last = i; break; }
    if (last !== -1 && lines[last].trim() === "NO UNRESOLVED DECISIONS") { /* sentinel ok */ }
    else {
      let u = -1;
      for (let i = sec.start; i < sec.end; i++) if (/^\s*UNRESOLVED DECISIONS:/.test(lines[i])) u = i;
      let bullets = false;
      if (u !== -1) for (let i = u + 1; i < sec.end && !doc.hset.has(i); i++) if (/^\s*[-*]\s+\S/.test(lines[i])) { bullets = true; break; }
      if (u !== -1 && bullets) fail("record-unresolved", u, "Plan record lists UNRESOLVED DECISIONS — resolve them before execution");
      else fail("record-sentinel-missing", last === -1 ? sec.heading : last, "Plan record must end with exactly `NO UNRESOLVED DECISIONS` (or an `UNRESOLVED DECISIONS:` bullet list)");
    }
    sizingChecks({ doc, sec, subs, es, entry, owner, propFile, fail });
    signalChecks({ doc, subs, entry, owner, fail });
  }
  // coverage-ghost: backlog mode only
  if (!explicit && sec) {
    const num = /^(\d+)/.exec(owner);
    if (num) {
      for (const r of results) {
        if (r.proposal === null || !/^\d+$/.test(r.proposal) || Number(r.proposal) !== Number(num[1])) continue;
        if (!new RegExp(`\\b${r.id}\\b`).test(entryText)) {
          r.failures.push({ rule: "coverage-ghost", line: r.proposalLine + 1, text: `${r.id} cites proposal ${r.proposal} but is not in the latest Plan record entry of ${owner}` });
        }
      }
    }
  }
  recordFailures = failures.length;
  record = { file: rf, ok: failures.length === 0, failures };
}

// --- report ----------------------------------------------------------------------------------------------
const nFail = results.reduce((n, r) => n + r.failures.length, 0) + recordFailures;
const nWarn = results.reduce((n, r) => n + r.warnings.length, 0);
const ok = nFail === 0;
const summary = `SUMMARY plan-check: ${ok ? "ok" : "FAILED"} — ${results.length} sprint(s), ${nFail} failure(s), ${nWarn} warning(s)`;
if (json) {
  console.log(JSON.stringify({
    ok,
    sprints: results.map((r) => ({ sprint: r.id, file: relFile(r.file), risk: r.risk, tier: r.tier, failures: r.failures, warnings: r.warnings })),
    record,
    failures: nFail,
  }, null, 2));
} else {
  for (const r of results) {
    for (const w of r.warnings) console.log(`WARN ${w.rule} ${r.id} L${w.line}: ${w.text}`);
    for (const f of r.failures) console.log(`FAIL ${f.rule} ${r.id} L${f.line}: ${f.text}`);
  }
  if (record) for (const f of record.failures) console.log(`FAIL ${f.rule} record L${f.line}: ${f.text}`);
  console.log(summary);
}
process.exit(ok ? 0 : 5);
