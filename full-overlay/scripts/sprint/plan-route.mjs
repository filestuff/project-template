#!/usr/bin/env node
// Planning route for each wave/train member — decided mechanically, before any agent runs
// (orchestration/planning.md, Step 2a). A sprint-planner costs about forty times what a brief-auditor
// does, and most briefs are fresh: /plan wrote them a day or two ago and nothing they
// stand on has moved. So the cold-read audit goes first and the planner runs only when the
// audit finds the brief insufficient — or when this script says the brief cannot be trusted
// to be audited cold.
//
//   plan-route.mjs <S-NNN> [S-NNN …] [--json] [--root <repo-root>]
//
// One line per member: `S-NNN  skip|audit|plan  <one-line reason>` (--json: an array of
// { sprint, route, reason }). Members are read from backlog/ on <root> (default: the
// primary checkout, else cwd); the git history is the primary checkout's `main`
// (SPRINT_MAIN_BRANCH, else main, else HEAD).
//
//   skip   today's 2a skip conditions, unchanged: `plan_date` is set, no `depends_on`
//          sprint's `end_date` is after it, `touches:` is populated. (2c's cross-sprint
//          signal is a planner report and cannot be seen here — the orchestrator re-routes
//          a skipped member to `plan` when one implicates it.)
//   plan   the brief is stale or thin, or it was never cut by /plan:
//            risk-high            `risk: high` — checked after skip, so a certified high-risk
//                                 member still skips
//            touches-empty        `touches:` has no entries
//            uncommitted          the sprint file differs from what is committed
//            no-plan-provenance   no commit that touched the file has `(from /plan` in its
//                                 subject — /plan Phase 3, /plan amend and /plan recut all
//                                 stamp it — so it was written by hand (`/sprint create`)
//                                 and nothing has ever checked it against a source plan
//            thin                 a required section is empty or still template text
//                                 (plan-check.mjs FAIL rules, plus: no `Why:`, a deliverable
//                                 with no `Files:` / `Changes:`, no End-to-end criterion)
//            touches-gap          a path in a deliverable's `Files:` is outside `touches:`
//            stale                a path in `touches:`, a path the brief cites as
//                                 `file:line` or lists under `Files:`, changed on main
//                                 after the brief was last committed — or a `depends_on`
//                                 sprint landed after it
//            plan_date-stale      today's own rule: a dependency's `end_date` is after
//                                 `plan_date`
//            error                anything this script could not work out
//   audit  everything else: a fresh, well-formed /plan brief goes to the brief-auditor
//          first.
//
// "The brief was last committed" = the newest commit that changed the sprint file other
// than its `wave:` line (reserve-wave.sh writes that line, so the file's last commit is
// the reservation, which says nothing about the brief).
//
// Read-only, and it never fails a wave: any error for a member prints `plan` with the error
// as the reason. Exit 0 always, except exit 1 for a usage error (no ids, unknown flag).
// Zero dependencies beyond its siblings; uses git and, for the `thin` check,
// plan-check.mjs (which ships in every tier).

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseFrontmatter } from "./frontmatter.mjs";
import { findSprint, repoRoot } from "./paths.mjs";

const SELF_DIR = dirname(fileURLToPath(import.meta.url));
const USAGE = "usage: plan-route.mjs <S-NNN> [S-NNN …] [--json] [--root <repo-root>]";

const git = (root, args) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });

// --- the brief ------------------------------------------------------------------------------

const blank = (s) => s.replace(/[^\n]/g, " ");
const stripComments = (t) => t.replace(/\r\n/g, "\n").replace(/<!--[\s\S]*?-->/g, blank);

// A brief is everything above the `---` divider that closes it (sprint-file-guide §Brief
// vs record); an unmarked file is read whole.
function briefLines(text) {
  const { bodyStart, lines } = parseFrontmatter(text);
  const body = stripComments(lines.slice(bodyStart).join("\n")).split("\n");
  const cut = body.findIndex((l) => /^---\s*$/.test(l));
  return cut === -1 ? body : body.slice(0, cut);
}

function section(lines, title, level) {
  const mark = "#".repeat(level);
  const at = lines.findIndex((l) => l.trim().toLowerCase() === `${mark} ${title}`.toLowerCase());
  if (at === -1) return null;
  const stop = new RegExp(`^#{1,${level}}\\s`);
  let end = lines.length;
  for (let i = at + 1; i < lines.length; i++) {
    if (stop.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(at + 1, end);
}

const FIELD = /^\s*-\s*(?:\*\*)?(Files|Reference|Interface|Setup|Changes|Acceptance criteria)(?:\*\*)?:\s*(.*)$/i;

// [{ n, text, files: [path…], hasChanges, hasCriterion }] per numbered deliverable.
function deliverables(lines) {
  const sec = section(lines, "Deliverables", 3);
  if (!sec) return [];
  const items = [];
  let cur = null;
  let field = null;
  for (const l of sec) {
    const head = /^(\d+)\.\s+\*\*/.exec(l);
    if (head) {
      cur = { n: Number(head[1]), text: l.trim(), filesText: "", changes: "", hasCriterion: false };
      items.push(cur);
      field = null;
      continue;
    }
    if (!cur) continue;
    const f = FIELD.exec(l);
    if (f) field = f[1].toLowerCase();
    if (f && field === "files") cur.filesText += `${f[2]}\n`;
    else if (f && field === "changes") cur.changes += `${f[2]}\n`;
    else if (!f && field === "files") cur.filesText += `${l}\n`;
    else if (!f && field === "changes") cur.changes += `${l}\n`;
    if (/^\s*-\s*\[[ xX]\]/.test(l)) cur.hasCriterion = true;
  }
  const looksLikePath = (p) => /^[\w@~./-]+$/.test(p) && (p.includes("/") || /\.\w+$/.test(p)) && !p.includes("path/to");
  for (const d of items) {
    d.files = [...d.filesText.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim()).filter(looksLikePath);
  }
  return items;
}

// `path/file.ext:LINE[-LINE]` citations — the same shape plan-check.mjs resolves.
const CITE = /(?<![\w./@~-])((?:[\w.@~-]+\/)*[\w.@~-]+\.([A-Za-z0-9]{1,8})):L?(\d+)(?:-L?(\d+))?(?![\w:])/g;
const TLDS = new Set(["com", "org", "net", "io", "dev", "local", "app", "ai", "co", "edu", "gov"]);
function citedPaths(lines) {
  const out = new Set();
  let fenced = false;
  for (const l of lines) {
    if (/^\s*(```|~~~)/.test(l)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    CITE.lastIndex = 0;
    for (let m = CITE.exec(l); m; m = CITE.exec(l)) {
      const [, p, ext] = m;
      const before = l[m.index - 1] ?? "";
      if (/[{}<>]/.test(before) || /[{}<>]/.test(p) || /^https?/i.test(p)) continue;
      if (!/[A-Za-z]/.test(ext)) continue;
      if (!p.includes("/") && TLDS.has(ext.toLowerCase())) continue;
      out.add(p);
    }
  }
  return [...out];
}

// What the brief is missing, as short phrases. Empty = nothing missing that a reader of the
// file alone could see (plan-check.mjs covers the rest: placeholders, citations, contracts).
function ownThinness(lines) {
  const out = [];
  const ctx = section(lines, "Context", 2);
  const why = ctx?.find((l) => /^\s*-\s*Why:/i.test(l));
  const whyText = why ? why.replace(/^\s*-\s*Why:\s*/i, "").trim() : "";
  if (!ctx) out.push("no ## Context");
  else if (whyText === "" || /^\{.*\}$/.test(whyText)) out.push("Context has no Why");
  const items = deliverables(lines);
  for (const d of items) {
    const gaps = [];
    if (d.filesText.trim() === "") gaps.push("Files");
    if (d.changes.trim() === "" || /^\{.*\}$/.test(d.changes.trim())) gaps.push("Changes");
    if (!d.hasCriterion) gaps.push("a criterion");
    if (gaps.length) out.push(`deliverable ${d.n} has no ${gaps.join(" / ")}`);
  }
  const ver = section(lines, "Verification", 2);
  if (!ver) out.push("no ## Verification");
  else if (!ver.some((l) => /end-to-end/i.test(l))) out.push("Verification has no End-to-end criterion");
  return out;
}

// --- claims: which paths does `touches:` hold ----------------------------------------------

function claimTokens(root) {
  for (const f of [join(root, "scripts/sprint/claims-tokens.json"), join(SELF_DIR, "claims-tokens.json")]) {
    try {
      return JSON.parse(readFileSync(f, "utf8")).tokens ?? {};
    } catch {
      /* try the next */
    }
  }
  return {};
}

// [{ prefix: bool, value }] — `dir/**` is a prefix claim, a token expands, anything else is exact.
function expandClaims(touches, tokens) {
  const out = [];
  for (const claim of touches) {
    const sources = Object.hasOwn(tokens, claim) ? tokens[claim] : [claim];
    for (const s of sources) out.push(s.endsWith("/**") ? { prefix: true, value: s.slice(0, -2) } : { prefix: false, value: s });
  }
  return out;
}
const covered = (path, claims) => claims.some((c) => (c.prefix ? path.startsWith(c.value) : path === c.value));

// --- git: when was the brief last written, and what has moved since -------------------------

const mainRef = (root) => {
  const want = process.env.SPRINT_MAIN_BRANCH || "main";
  try {
    git(root, ["rev-parse", "--verify", "--quiet", `${want}^{commit}`]);
    return want;
  } catch {
    return "HEAD";
  }
};

// The file's history, newest first: [{ sha, subject, bodyChanged }]. `bodyChanged` is false
// for a commit that only touched the `wave:` line (a reservation or its release).
function history(root, rel) {
  const raw = git(root, ["log", "--no-color", "-p", "-U0", "--format=@@@%H%x09%s", "--", rel]);
  const commits = [];
  let cur = null;
  let inHunk = false;
  for (const l of raw.split("\n")) {
    if (l.startsWith("@@@")) {
      const [sha, ...s] = l.slice(3).split("\t");
      cur = { sha, subject: s.join("\t"), bodyChanged: false };
      commits.push(cur);
      inHunk = false;
    } else if (!cur) continue;
    else if (l.startsWith("diff --git")) inHunk = false;
    else if (l.startsWith("@@")) inHunk = true;
    else if (inHunk && (l.startsWith("+") || l.startsWith("-")) && !/^[+-]wave:/.test(l)) cur.bodyChanged = true;
  }
  return commits;
}

const literal = (p) => `:(literal)${p}`;
const IGNORED = [":(exclude)docs/sprints/INDEX.md", ":(exclude)docs/sprints/ROADMAP.md", ":(exclude)docs/sprints/done/**/LEDGER.md"];

// The first path of `paths` that changed on main after `base`, as "path (sha subject)", or null.
function movedSince(root, base, main, paths) {
  if (paths.length === 0) return null;
  const out = git(root, ["log", "-n", "1", "--name-only", "--format=@@@%h%x09%s", `${base}..${main}`, "--", ...paths.map(literal), ...IGNORED]);
  const lines = out.split("\n").filter(Boolean);
  if (lines.length === 0) return null;
  const [sha, ...s] = lines[0].replace(/^@@@/, "").split("\t");
  const hit = lines.slice(1).find((n) => paths.some((p) => n === p || n.startsWith(p.endsWith("/") ? p : `${p}/`))) ?? lines[1] ?? paths[0];
  return `${hit} changed in ${sha} (${s.join(" ").slice(0, 60)})`;
}

// --- the verdict ------------------------------------------------------------------------------

// plan-check.mjs over one member: the rules it FAILs on. Throws when it cannot run — the
// caller turns that into `plan`, because a brief whose lint did not run is not audit-ready.
function lintFailures(root, id) {
  const lint = join(SELF_DIR, "plan-check.mjs");
  if (!existsSync(lint)) throw new Error("plan-check.mjs is not installed beside plan-route.mjs");
  let stdout;
  try {
    stdout = execFileSync("node", [lint, "--root", root, "--json", id], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    if (e.status !== 5 || !e.stdout) throw new Error(`plan-check.mjs failed: ${String(e.stderr || e.message).trim().split("\n")[0]}`);
    stdout = e.stdout;
  }
  return (JSON.parse(stdout).sprints?.[0]?.failures ?? []).map((f) => f.rule);
}

const depState = (root, id) => {
  const s = findSprint(root, id);
  if (!s) return null;
  const end = /^end_date:\s*"?([^"\s#]+)/m.exec(readFileSync(s.file, "utf8"));
  return { state: s.state, rel: s.rel, end_date: end ? end[1] : null };
};

function routeMember(root, id) {
  const found = findSprint(root, id);
  if (!found) return { route: "plan", reason: `error: ${id} has no sprint file under ${root}` };
  if (found.state !== "backlog") return { route: "plan", reason: `error: ${id} is in ${found.state}/, not backlog/` };
  const text = readFileSync(found.file, "utf8");
  const { fields } = parseFrontmatter(text);
  const touches = Array.isArray(fields.touches) ? fields.touches : [];
  const deps = Array.isArray(fields.depends_on) ? fields.depends_on : [];
  const planDate = fields.plan_date ? String(fields.plan_date) : null;

  if (planDate) {
    // Today's 2a rule, kept exactly: a dependency whose end_date is after plan_date.
    const lateDep = deps.map((d) => ({ d, s: depState(root, d) })).find(({ s }) => s?.state === "done" && s.end_date && String(s.end_date) > planDate);
    if (touches.length === 0) return { route: "plan", reason: "touches-empty: plan_date is set but `touches:` has no entries" };
    if (lateDep) return { route: "plan", reason: `plan_date-stale: ${lateDep.d} landed ${lateDep.s.end_date}, after plan_date ${planDate}` };
    return { route: "skip", reason: `plan_date ${planDate}, no dependency landed since, touches populated` };
  }

  // On a high-risk brief the planner proves the safety fact by running something; the auditor
  // only checks it is present and specific. So high risk is never audit-first.
  if (fields.risk === "high") return { route: "plan", reason: "risk-high: the planner proves the safety fact by running it; the auditor only checks it is stated" };
  if (touches.length === 0) return { route: "plan", reason: "touches-empty: `touches:` has no entries" };
  if (git(root, ["status", "--porcelain", "--", found.rel]).trim() !== "") return { route: "plan", reason: "uncommitted: the sprint file differs from what is committed" };

  const hist = history(root, found.rel);
  const brief = hist.find((c) => c.bodyChanged);
  if (!brief) return { route: "plan", reason: "error: the sprint file has no commit history" };
  if (!hist.some((c) => /\(from \/plan\b/.test(c.subject))) {
    return { route: "plan", reason: "no-plan-provenance: no commit of this file says `(from /plan` — it was written by hand and never checked against a source plan" };
  }

  const lines = briefLines(text);
  const thin = [...lintFailures(root, id).slice(0, 3).map((r) => `lint ${r}`), ...ownThinness(lines)];
  if (thin.length) return { route: "plan", reason: `thin: ${thin.slice(0, 4).join("; ")}${thin.length > 4 ? `; +${thin.length - 4} more` : ""}` };

  const files = [...new Set(deliverables(lines).flatMap((d) => d.files))];
  const claims = expandClaims(touches, claimTokens(root));
  const gap = files.find((p) => !covered(p, claims));
  if (gap) return { route: "plan", reason: `touches-gap: Files: ${gap} is outside \`touches:\`` };

  const main = mainRef(root);
  const paths = [...new Set([...claims.map((c) => c.value).filter((v) => !v.startsWith("REPLACE")), ...citedPaths(lines), ...files])];
  const moved = movedSince(root, brief.sha, main, paths);
  if (moved) return { route: "plan", reason: `stale: ${moved}, after the brief was written (${brief.sha.slice(0, 7)})` };
  for (const d of deps) {
    const s = depState(root, d);
    if (s?.state !== "done") continue;
    const landed = git(root, ["log", "-n", "1", "--diff-filter=A", "--format=%h", `${brief.sha}..${main}`, "--", literal(s.rel)]).trim();
    if (landed) return { route: "plan", reason: `stale: ${d} landed (${landed}) after the brief was written (${brief.sha.slice(0, 7)})` };
  }

  return { route: "audit", reason: `fresh /plan brief (${brief.sha.slice(0, 7)}): nothing it stands on has changed, no thin section` };
}

export function routeAll(root, ids) {
  return ids.map((id) => {
    try {
      return { sprint: id, ...routeMember(root, id) };
    } catch (e) {
      return { sprint: id, route: "plan", reason: `error: ${String(e.message || e).trim().split("\n")[0]}` };
    }
  });
}

function cli() {
  const argv = process.argv.slice(2);
  const ids = [];
  let json = false;
  let root = null;
  const args = argv[Symbol.iterator]();
  for (const a of args) {
    if (a === "--json") json = true;
    else if (a === "--root") root = args.next().value;
    else if (a.startsWith("--root=")) root = a.slice(7);
    else if (/^S-\d+$/.test(a)) ids.push(a);
    else {
      console.error(`${USAGE}\nunknown argument: ${a}`);
      process.exit(1);
    }
  }
  if (ids.length === 0 || root === undefined) {
    console.error(USAGE);
    process.exit(1);
  }
  if (!root) {
    try {
      root = repoRoot();
    } catch {
      root = process.cwd();
    }
  }
  const results = routeAll(resolve(process.cwd(), root), ids);
  if (json) console.log(JSON.stringify(results, null, 2));
  else for (const r of results) console.log(`${r.sprint}  ${r.route.padEnd(5)}  ${r.reason}`);
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) cli();
