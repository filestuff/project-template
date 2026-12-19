#!/usr/bin/env node
// Cross-artifact view of the decision record (docs/DECISION_POLICY.md). Decisions are
// written where they apply — a sprint file's Pre-Sprint Decisions, a proposal's Decisions
// register (`## Decision log` before v1.18), a Plan record — and nowhere else; this lists
// them, so "what was decided on my behalf this week?" is one command instead of a search.
// Zero-dep, read-only.
//
//   decisions.mjs [--class mechanical,taste,reserved] [--decider agent,arbiter,decider,orchestrator,user]
//                 [--since YYYY-MM-DD] [--proposal NNN] [--limit N] [--root <repo-root>] [--json]
//
// --proposal NNN keeps one proposal's decisions: its own register, plus every decision in a
// sprint that serves it (frontmatter `proposal: NNN`, or — for a sprint that never got the
// link — a body citing docs/proposals/NNN). It is the view /proposal's gate flow reads to
// find sprint decisions that changed the proposal without being written back.
//
// Write-back links (v1.21.0): a sprint decision that changed its proposal ends
// `— proposal: D-n`, and the register entry it produced ends `— source: S-NNN`. A
// `— proposal: D-n` naming an id the sprint's proposal register does not hold is printed
// as DANGLING (with --json: `dangling`). A decision whose write-back could not be made
// where it was taken — an executor cannot edit the proposal, it is outside `touches:` —
// ends `— proposal: pending`, and is printed as PENDING until the orchestrator writes the
// D-n and replaces `pending` with it (with --json: `pending`).
//
// Reads every .md in each sprint folder (scripts/sprint/paths.mjs: backlog/, in-progress/,
// done/<bucket>/ and the legacy done/ + done/archive/, rejected/) and docs/proposals/. A decision line is
//   - YYYY-MM-DD (<mode>[, <class>[, <decider>]]): <decision> [— principle: …] [— rejected: …] [— undo: …]
// Any decision line may wrap over indented lines (tags on a later line are read).
// A proposal's register numbers its entries:
//   - D-7 YYYY-MM-DD (<mode>, <class>, <decider>): <decision> — changes: <section> […] [— supersedes: D-4]
// `owner` is read as the decider `user`.
// A question the `decider` agent answered (full tier) has decider `decider` and ends
// `— by: <model/effort, confidence, second opinion>`; `--decider decider` lists exactly those.
// Lines written before the policy existed carry only a mode — `(wave)`, `(train, auto)`,
// `(wave, in-flight)` — and are listed with class `unclassified` (`(train, auto)` reads
// as taste decided by the orchestrator, which is what it meant).
// Exit 0 (no decisions is not an error) · 1 usage.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { SPRINTS, sprintDirs } from "./paths.mjs";

const argv = process.argv.slice(2);
const flag = (n) => { const i = argv.indexOf(n); return i === -1 ? null : (argv[i + 1] ?? ""); };
const list = (n) => (flag(n) === null ? null : flag(n).split(",").map((s) => s.trim()).filter(Boolean));
const CLASSES = ["mechanical", "taste", "reserved", "unclassified"];
const DECIDERS = ["agent", "arbiter", "decider", "orchestrator", "user", "unknown"];
const classes = list("--class");
const deciders = list("--decider");
const since = flag("--since");
const limit = flag("--limit") === null ? Number.POSITIVE_INFINITY : Number(flag("--limit"));
const root = flag("--root") || process.cwd();
const proposalArg = flag("--proposal");
const json = argv.includes("--json");
const usage = () => { console.error("usage: decisions.mjs [--class mechanical,taste,reserved,unclassified] [--decider agent,arbiter,decider,orchestrator,user] [--since YYYY-MM-DD] [--proposal NNN] [--limit N] [--root <repo-root>] [--json]"); process.exit(1); };
if ((classes?.some((c) => !CLASSES.includes(c))) || (deciders?.some((d) => !DECIDERS.includes(d)))) usage();
if (since !== null && !/^\d{4}-\d{2}-\d{2}$/.test(since)) usage();
if (proposalArg !== null && !/^\d+$/.test(proposalArg)) usage();
if (!(limit === Number.POSITIVE_INFINITY || (Number.isInteger(limit) && limit > 0))) usage();

const DIRS = [...sprintDirs(root).map((d) => `${SPRINTS}/${d.dir}`), "docs/proposals"];
const LINE = /^\s*-\s+(?:D-(\d+)\s+)?(\d{4}-\d{2}-\d{2})\s+\(([^)]+)\):\s*(.+)$/;
const KEYS = "principle|rejected|undo|changes|supersedes|proposal|source|by";
const part = (text, key) => {
  const m = text.match(new RegExp(`—\\s*${key}:\\s*(.*?)(?=\\s+—\\s*(?:${KEYS}):|$)`, "i"));
  return m ? m[1].trim() : "";
};

const entries = [];
for (const dir of DIRS) {
  const abs = join(root, dir);
  if (!existsSync(abs)) continue;
  for (const name of readdirSync(abs)) {
    if (!name.endsWith(".md") || /TEMPLATE|README|LEDGER/.test(name)) continue;
    const lines = readFileSync(join(abs, name), "utf8").split("\n");
    // Which proposal this file belongs to: a proposal's own number, a sprint's
    // `proposal:` key, or (an unlinked sprint) the first docs/proposals/NNN it cites.
    let owner = null;
    if (dir === "docs/proposals") owner = (name.match(/^(\d+)/) ?? [null, null])[1];
    else {
      const fmEnd = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
      for (let i = 1; i < fmEnd; i++) {
        const pm = /^proposal:\s*["']?(\d+)["']?\s*(?:#.*)?$/.exec(lines[i]);
        if (pm) owner = pm[1];
      }
      if (owner === null) owner = (lines.join("\n").match(/docs\/proposals\/(\d+)/) ?? [null, null])[1];
    }
    let fence = false;
    let comment = false;
    lines.forEach((raw, i) => {
      if (/^\s*```/.test(raw)) fence = !fence;
      if (raw.includes("<!--")) comment = true;
      const skip = fence || comment;
      if (raw.includes("-->")) comment = false;
      if (skip) return;
      const m = raw.match(LINE);
      if (!m) return;
      // Tags are comma-separated, but agents also write `(gated wave, taste, arbiter)` —
      // a decision that is recorded and then invisible here is worse than a loose parse,
      // so split on spaces too. Only lines whose parenthetical is made of decision tags
      // count — not `- 2026-01-02 (Tuesday): …`.
      const tags = m[3].toLowerCase().split(/[,\s]+/).filter(Boolean).map((t) => (t === "owner" ? "user" : t));
      const MODES = ["interactive", "gated", "unattended", "wave", "train", "in-flight", "auto", "solo", "start", "plan", "proposal", "recut"];
      if (!tags.every((t) => MODES.includes(t) || CLASSES.includes(t) || DECIDERS.includes(t))) return;
      let cls = tags.find((t) => ["mechanical", "taste", "reserved"].includes(t)) ?? "unclassified";
      let decider = tags.find((t) => ["agent", "arbiter", "decider", "orchestrator", "user"].includes(t)) ?? "unknown";
      if (cls === "unclassified" && tags.includes("auto")) { cls = "taste"; decider = "orchestrator"; }
      const mode = tags.filter((t) => MODES.includes(t)).join(", ") || "unknown";
      const id = m[1] ? `D-${m[1]}` : null;
      let text = m[4].trim();
      // Any decision may wrap — a register entry or a sprint file's Decisions line: indented lines
      // up to the next item belong to it, so its `— rejected:` / `— proposal:` tags on a later line
      // are read (a wrapped `— proposal: pending` was once invisible to the write-back sweep).
      for (let j = i + 1; j < lines.length && /^\s+\S/.test(lines[j]) && !/^\s*[-*]\s/.test(lines[j]); j++) text += ` ${lines[j].trim()}`;
      const decision = text.split(new RegExp(`\\s+—\\s*(?:${KEYS}):`, "i"))[0].trim();
      const sprint = (name.match(/^S-\d+/) ?? [null])[0];
      const where = sprint ?? name.replace(/\.md$/, "");
      entries.push({ date: m[2], mode, class: cls, decider, decision, principle: part(text, "principle"), rejected: part(text, "rejected"), undo: part(text, "undo"), changes: part(text, "changes"), supersedes: part(text, "supersedes"), proposalRef: part(text, "proposal"), source: part(text, "source"), by: part(text, "by"), proposal: owner === null ? null : String(Number(owner)), id, where: id ? `${where} ${id}` : where, file: `${dir}/${name}`, line: i + 1 });
    });
  }
}
entries.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.file.localeCompare(b.file) || a.line - b.line));
const wantProposal = proposalArg === null ? null : String(Number(proposalArg));
const picked = entries.filter((e) => (!classes || classes.includes(e.class)) && (!deciders || deciders.includes(e.decider)) && (since === null || e.date >= since) && (wantProposal === null || e.proposal === wantProposal));
// A sprint decision that says it was written back must point at a register entry that exists.
const register = new Set(entries.filter((e) => e.id && e.file.startsWith("docs/proposals/")).map((e) => `${e.proposal} ${e.id}`));
const pending = picked.filter((e) => !e.id && /^pending\b/i.test(e.proposalRef));
const dangling = picked.filter((e) => !e.id && e.proposalRef && !/^pending\b/i.test(e.proposalRef)).filter((e) => {
  const ids = e.proposalRef.match(/D-\d+/g) ?? [];
  return e.proposal === null || ids.length === 0 || ids.some((d) => !register.has(`${e.proposal} ${d}`));
});
const shown = picked.slice(0, limit);
const count = (k) => picked.filter((e) => e.class === k).length;
// A taste decision with no rejected option or no undo is not auditable — flag it.
const thin = picked.filter((e) => e.class === "taste" && e.decider !== "user" && (!e.rejected || !e.undo) && e.mode !== "train, auto");

if (json) {
  console.log(JSON.stringify({ total: picked.length, shown: shown.length, counts: { mechanical: count("mechanical"), taste: count("taste"), reserved: count("reserved"), unclassified: count("unclassified") }, thin: thin.length, pending: pending.map((e) => ({ file: e.file, line: e.line, proposal: e.proposal, decision: e.decision })), dangling: dangling.map((e) => ({ file: e.file, line: e.line, proposal: e.proposal, ref: e.proposalRef })), entries: shown }, null, 2));
} else {
  for (const e of shown) {
    console.log(`${e.date}  ${e.class.padEnd(12)} ${e.decider.padEnd(12)} ${e.where}: ${e.decision}`);
    const extra = [e.changes && `changes: ${e.changes}`, e.principle && `principle: ${e.principle}`, e.rejected && `rejected: ${e.rejected}`, e.undo && `undo: ${e.undo}`, e.supersedes && `supersedes: ${e.supersedes}`, e.proposalRef && `proposal: ${e.proposalRef}`, e.source && `source: ${e.source}`, e.by && `by: ${e.by}`].filter(Boolean).join(" · ");
    if (extra) console.log(`            ${extra}`);
    console.log(`            ${e.file}:${e.line}`);
  }
  for (const e of thin) console.log(`THIN ${e.file}:${e.line} — taste decision without ${!e.rejected ? "a rejected option" : "an undo"}`);
  for (const e of pending) console.log(`PENDING ${e.file}:${e.line} — write-back to proposal ${e.proposal ?? "(unlinked)"} not yet made: ${e.decision}`);
  for (const e of dangling) console.log(`DANGLING ${e.file}:${e.line} — proposal: ${e.proposalRef} ${e.proposal === null ? "but the sprint links no proposal" : `is not in proposal ${e.proposal}'s ## Decisions`}`);
  console.log(`SUMMARY decisions: ${shown.length} of ${picked.length} shown — ${count("mechanical")} mechanical, ${count("taste")} taste, ${count("reserved")} reserved, ${count("unclassified")} unclassified; ${thin.length} thin; ${pending.length} pending; ${dangling.length} dangling`);
}
