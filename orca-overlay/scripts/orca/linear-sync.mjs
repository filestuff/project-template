#!/usr/bin/env node
// One-way mirror of OPEN work to Linear (git → Linear), through Orca's `orca linear` CLI.
// Git stays the system of record: sprint files, their directory-as-status, the main lock,
// claims and lints are untouched, and nothing is written back into a sprint file.
//
//   linear-sync.mjs sync [--dry-run] [--json] [--quiet] [--auto] [--strict]
//                        [--only S-NNN|P-NNN] [--max-creates N] [--deadline SECS]
//       Idempotent reconcile. Mirrors docs/sprints/backlog/ and in-progress/ sprints plus one
//       parent issue per proposal that is not finished; moves an issue whose sprint landed
//       (done/) or was rejected (rejected/) to the done / canceled state and does nothing else
//       with it. --dry-run prints the writes it WOULD make (it still reads Linear).
//       --auto is what the PostToolUse hook passes: refuses to run before a first manual sync
//       and caps creates, so a hook can never fill a shared free-tier workspace on its own.
//   linear-sync.mjs count [--json] [--strict]
//       Non-archived issues in the whole Linear workspace vs linear.issueWarnThreshold.
//   linear-sync.mjs status [--json]
//       Config, whether `orca` and Linear are reachable, and the key → issue mapping.
//   linear-sync.mjs pull-todos [--dry-run] [--json] [--strict]
//       The capture inbox: an open issue in the team that belongs to this repo ("[<project>] …"
//       or labelled repo:<project>) and is NOT a mirror issue becomes a row of docs/TODOS.md,
//       then is moved to the done state. Edits the working-tree file only, never commits.
//       Run by a person or by /plan and /sprint create — never from the background hook.
//
// Identity without write-back: an issue belongs to a sprint by its TITLE —
// "[<project>] S-NNN: <sprint name>" (proposals: "[<project>] P-NNN: <title>"). Issues are
// found with `orca linear list-issues --team <key> --query …` and matched on the exact prefix.
// The gitignored cache (.claude/orca/linear-map.json) is never trusted over a lookup when
// creating: a duplicate issue is the failure this script exists to avoid.
//
// Best-effort: no `orca` on PATH, Linear not connected, or a failed call → ONE line on stderr
// and exit 0 (--strict exits 1 instead). Exit 2 is a usage error.
import { existsSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseFrontmatter } from "../sprint/frontmatter.mjs";
import { listSprintFiles } from "../sprint/paths.mjs";
import {
  acquireLock,
  bail,
  cacheDir,
  describeFailure,
  isClosed,
  issuesOf,
  loadConfig,
  logLine,
  orca,
  orcaWrite,
  parseFlags,
  parseTitle,
  readCache,
  resolveName,
  rootDir,
  safe,
  stateOf,
  takeDirty,
  titlePrefix,
  trimLog,
  writeCache,
  wsArgs,
} from "./orca-lib.mjs";

const AUTO_CREATE_CAP = 25;
const DEFAULT_MAX_CREATES = 100;

class SyncAbort extends Error {
  constructor(failure) {
    super(describeFailure(failure));
    this.failure = failure;
  }
}

// ---------------------------------------------------------------- reading the repo

const clip = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));
const numOf = (v) => {
  const d = String(v ?? "").replace(/\D/g, "");
  return d === "" ? null : Number(d);
};
const asList = (v) => (Array.isArray(v) ? v.map(String) : []);

// Open sprints (backlog/, in-progress/) with the fields the mirror needs. A file whose
// frontmatter does not parse is skipped with a warning — one bad file never stops the sync.
// `states` narrows it (status.mjs and now.mjs only want "in-progress", or "backlog").
export function readOpenSprints(root, warnings, states = ["backlog", "in-progress"]) {
  const out = [];
  for (const f of listSprintFiles(root)) {
    if (!states.includes(f.state)) continue;
    try {
      const text = readFileSync(f.file, "utf8");
      const { fields, lines, bodyStart } = parseFrontmatter(text);
      const h1 = lines.slice(bodyStart).find((l) => /^# /.test(l)) ?? "";
      const named = /^#\s+S-\d+:\s*(.+)$/.exec(h1)?.[1]?.trim();
      const fallback = String(fields.short ?? "").trim() || f.name.replace(/^S-\d+-/, "").replace(/\.md$/, "").replace(/-/g, " ");
      const name = named && !/^\[.*\]$/.test(named) ? named : fallback;
      out.push({ kind: "sprint", key: f.id, num: f.num, dirState: f.state, rel: f.rel, fm: fields, name });
    } catch (e) {
      warnings.push(`skipped ${f.rel}: ${safe(e.message)}`);
    }
  }
  return out;
}

// The most recently landed sprints, newest first: { key, num, end (YYYY-MM-DD | null), name,
// summary (string | null) }. Cheap on purpose — only the `scan` highest-numbered files of done/
// are opened (a sprint that landed lately almost always has one of the highest numbers), so a
// board with hundreds of finished sprints costs a directory listing and a few small reads.
export function readLanded(root, { scan = 60 } = {}) {
  const files = listSprintFiles(root).filter((f) => f.state === "done").sort((a, b) => b.num - a.num).slice(0, scan);
  const out = [];
  for (const f of files) {
    try {
      const { fields } = parseFrontmatter(readFileSync(f.file, "utf8"));
      const end = /^\d{4}-\d{2}-\d{2}/.exec(String(fields.end_date ?? ""))?.[0] ?? null;
      const summary = String(fields.summary ?? "").trim();
      const name = String(fields.short ?? "").trim() || f.name.replace(/^S-\d+-/, "").replace(/\.md$/, "").replace(/-/g, " ");
      out.push({ key: f.id, num: f.num, end, name, summary: summary || null });
    } catch {
      // an unreadable file is simply not a candidate
    }
  }
  return out.sort((a, b) => String(b.end ?? "").localeCompare(String(a.end ?? "")) || b.num - a.num);
}

// Proposals that carry a header. One without a `status:` (a plan filed as-is, or pre-header)
// is not mirrored — those are finished or imported, and the free tier is small.
function readProposals(root, warnings) {
  const dir = join(root, "docs/proposals");
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const m = /^(\d+)-.+\.md$/.exec(name);
    if (!m) continue;
    try {
      const text = readFileSync(join(dir, name), "utf8");
      const { fields, lines, bodyStart } = parseFrontmatter(text);
      const status = String(fields.status ?? "").trim().toLowerCase();
      if (!status) {
        warnings.push(`proposal ${name} has no status in its header — not mirrored`);
        continue;
      }
      const h1 = lines.slice(bodyStart).find((l) => /^# /.test(l)) ?? "";
      const title = /^#\s+Proposal\s+\d+:\s*(.+)$/.exec(h1)?.[1]?.trim() || name.replace(/^\d+-/, "").replace(/\.md$/, "").replace(/-/g, " ");
      out.push({ kind: "proposal", key: `P-${m[1]}`, num: Number(m[1]), status, rig: String(fields.rigor ?? ""), note: String(fields.status_note ?? ""), rel: `docs/proposals/${name}`, name: title });
    } catch (e) {
      warnings.push(`skipped docs/proposals/${name}: ${safe(e.message)}`);
    }
  }
  return out;
}

const PROPOSAL_OPEN = new Set(["draft", "active", "parked"]);

// ---------------------------------------------------------------- desired state

function sprintState(s, cfg) {
  const st = cfg.linear.states;
  if (s.dirState === "in-progress") return st.in_progress;
  return s.fm.plan_date ? st.certified : st.backlog;
}

function proposalState(p, cfg) {
  const st = cfg.linear.states;
  if (p.status === "active") return st.in_progress;
  if (p.status === "delivered") return st.done;
  if (p.status === "stopped" || p.status === "rejected") return st.rejected;
  return st.backlog;
}

function sprintBody(s) {
  const f = s.fm;
  const meta = [
    f.tier && `tier ${f.tier}`,
    f.risk && `risk ${f.risk}`,
    f.story_points != null && `${f.story_points} pt`,
    f.plan_date ? `certified ${f.plan_date}` : "not yet certified",
  ].filter(Boolean);
  const deps = asList(f.depends_on);
  return [
    clip(String(f.goal ?? s.name), 500),
    "",
    `- Sprint file: \`${s.rel}\` (at creation; it moves backlog → in-progress → done/<bucket> — \`node scripts/sprint/paths.mjs find ${s.key}\` finds it)`,
    `- ${meta.join(" · ")}`,
    deps.length ? `- Depends on: ${deps.join(", ")}` : null,
    numOf(f.proposal) != null ? `- Proposal: ${String(f.proposal)}${f.stage != null ? ` (stage ${f.stage})` : ""}` : null,
    "",
    "_Mirrored from git by scripts/orca/linear-sync.mjs. Git is the source of truth: title, state and parent follow the sprint file and are overwritten on the next sync._",
  ]
    .filter((l) => l !== null)
    .join("\n");
}

function proposalBody(p) {
  return [
    `Proposal ${p.key.slice(2)} — ${p.status}${p.rig ? `, rigor ${p.rig}` : ""}${p.note ? ` — ${clip(p.note, 120)}` : ""}`,
    "",
    `- Proposal file: \`${p.rel}\``,
    "- Its sprints are child issues of this one.",
    "",
    "_Mirrored from git by scripts/orca/linear-sync.mjs. Git is the source of truth: title, state and parent follow the file and are overwritten on the next sync._",
  ].join("\n");
}

// ---------------------------------------------------------------- reads from Linear

function readOrAbort(args, opts) {
  const r = orca(args, opts);
  if (!r.ok) throw new SyncAbort(r);
  return r.result;
}

function teamNames(ctx, kind) {
  const result = readOrAbort(["linear", "team", kind, "--team", ctx.cfg.linear.team, ...wsArgs(ctx.cfg)]);
  const rows = result?.[kind] ?? [];
  return rows.map((x) => String(x.name ?? "")).filter(Boolean);
}

// All of THIS repo's open issues in one read. The query is only a coarse filter; every row
// is re-checked against the exact title prefix.
function bulkOpenIssues(ctx) {
  const { team, project } = ctx.cfg.linear;
  const result = readOrAbort(["linear", "list-issues", "--team", team, "--state", "open", "--query", `[${project}]`, ...wsArgs(ctx.cfg)], { timeoutMs: 120_000 });
  const byKey = new Map();
  for (const issue of issuesOf(result)) {
    const t = parseTitle(issue.title, project);
    if (!t) continue;
    if (byKey.has(t.key)) ctx.warnings.push(`duplicate Linear issues for ${t.key}: ${safe(byKey.get(t.key).identifier)} and ${safe(issue.identifier)} — using the first, close the other by hand`);
    else byKey.set(t.key, issue);
  }
  return byKey;
}

// The issue that belongs to `key`, or null. Order: this run's bulk read, then a targeted
// search by exact title prefix (archived included, so a closed-and-archived issue is not
// re-created), then — only as a last resort — the issue the cache remembers, re-read and
// re-verified by title. A miss on all three is the only licence to create.
function findIssue(ctx, key, bulk) {
  if (bulk.has(key)) return bulk.get(key);
  const { team, project } = ctx.cfg.linear;
  const result = readOrAbort(["linear", "list-issues", "--team", team, "--query", titlePrefix(project, key), "--include-archived", ...wsArgs(ctx.cfg)]);
  const hits = issuesOf(result).filter((i) => parseTitle(i.title, project)?.key === key);
  if (hits.length > 0) {
    if (hits.length > 1) ctx.warnings.push(`duplicate Linear issues for ${key}: ${hits.map((h) => safe(h.identifier)).join(", ")} — using the first open one, close the others by hand`);
    return hits.find((h) => !isClosed(h)) ?? hits[0];
  }
  const remembered = ctx.cache.issues[key]?.identifier;
  if (remembered) {
    const r = orca(["linear", "issue", remembered, ...wsArgs(ctx.cfg)]);
    if (r.ok && parseTitle(r.result?.issue?.title, project)?.key === key) return r.result.issue;
  }
  return null;
}

// ---------------------------------------------------------------- planning

// Builds the ordered list of writes. Reads only.
function plan(ctx) {
  const { cfg } = ctx;
  const { project } = cfg.linear;
  const states = ctx.states;
  const stateName = (configured, label) => {
    const real = resolveName(states, configured);
    if (!real && !ctx.warnedStates.has(label)) {
      ctx.warnedStates.add(label);
      ctx.warnings.push(`Linear team ${cfg.linear.team} has no state "${configured}" (linear.states.${label}) — issues for it are left in the team's default state`);
    }
    return real;
  };

  const bulk = bulkOpenIssues(ctx);
  ctx.bulkCount = bulk.size;
  const sprints = readOpenSprints(ctx.root, ctx.warnings);
  const proposals = readProposals(ctx.root, ctx.warnings);
  const openProposals = proposals.filter((p) => PROPOSAL_OPEN.has(p.status));
  const proposalByNum = new Map(openProposals.map((p) => [p.num, p]));
  const wantLabel = cfg.linear.repoLabel ? `repo:${project}` : null;
  const labelReal = wantLabel ? resolveName(ctx.labels, wantLabel) : null;
  if (wantLabel && !labelReal) ctx.warnings.push(`Linear label "${wantLabel}" does not exist in team ${cfg.linear.team} — create it in Linear (Team settings → Labels); the next sync applies it`);

  const desired = [
    ...openProposals.map((p) => ({ item: p, state: stateName(proposalState(p, cfg), p.status === "active" ? "in_progress" : "backlog"), body: proposalBody(p), parentKey: null })),
    ...sprints.map((s) => {
      const pn = numOf(s.fm.proposal);
      const parent = pn == null ? null : proposalByNum.get(pn);
      return { item: s, state: stateName(sprintState(s, cfg), s.dirState === "in-progress" ? "in_progress" : s.fm.plan_date ? "certified" : "backlog"), body: sprintBody(s), parentKey: parent?.key ?? null };
    }),
  ].filter((d) => !ctx.only || ctx.only.has(d.item.key));

  const ops = [];
  const identifierOf = new Map(); // key → identifier of an existing issue
  for (const d of desired) {
    const { item } = d;
    const title = clip(`[${project}] ${item.key}: ${item.name}`, 240);
    const issue = findIssue(ctx, item.key, bulk);
    if (!issue) {
      ops.push({ op: "create", key: item.key, title, state: d.state, body: d.body, parentKey: d.parentKey, label: labelReal, estimate: cfg.linear.setEstimate && item.kind === "sprint" && Number(item.fm.story_points) > 0 ? Number(item.fm.story_points) : null });
      continue;
    }
    identifierOf.set(item.key, issue.identifier);
    ctx.seen.set(item.key, issue);
    if (d.state && stateOf(issue).toLowerCase() !== d.state.toLowerCase()) ops.push({ op: "state", key: item.key, identifier: issue.identifier, from: stateOf(issue), to: d.state });
    const titleChanged = issue.title !== title;
    let parentChanged = false;
    if (item.kind === "sprint") {
      const haveParent = Object.hasOwn(issue, "parent") ? (issue.parent?.identifier ?? null) : (ctx.cache.issues[item.key]?.parent ?? null);
      const wantId = d.parentKey ? (identifierOf.get(d.parentKey) ?? ctx.cache.issues[d.parentKey]?.identifier ?? null) : null;
      if (!d.parentKey) parentChanged = haveParent !== null;
      else if (wantId) parentChanged = wantId !== haveParent;
      else parentChanged = !haveParent && desired.some((x) => x.item.key === d.parentKey); // parent is being created this run
    }
    if (titleChanged || parentChanged) ops.push({ op: "update", key: item.key, identifier: issue.identifier, title: titleChanged ? title : null, parentKey: d.parentKey, parentSet: parentChanged });
    const have = Array.isArray(issue.labels) ? issue.labels.map((l) => String(l.name ?? l).toLowerCase()) : null;
    if (labelReal && have && !have.includes(labelReal.toLowerCase())) ops.push({ op: "label", key: item.key, identifier: issue.identifier, label: labelReal });
  }

  // Close what landed or was rejected. Only issues that are still OPEN in Linear and carry
  // this repo's prefix are looked at, so the work is bounded by what is open — never by
  // how many sprints are in done/.
  if (!ctx.only) {
    const fileState = new Map(listSprintFiles(ctx.root).map((f) => [f.id, f.state]));
    const proposalStatus = new Map(proposals.map((p) => [p.key, p.status]));
    for (const [key, issue] of bulk) {
      if (desired.some((d) => d.item.key === key)) continue;
      const fate = key.startsWith("S-") ? fileState.get(key) : (proposalStatus.get(key) ?? null);
      const to = fate === "done" || fate === "delivered" ? cfg.linear.states.done : fate === "rejected" || fate === "stopped" ? cfg.linear.states.rejected : null;
      if (to) {
        const real = resolveName(states, to);
        if (!real) ctx.warnings.push(`cannot close ${key}: Linear team ${cfg.linear.team} has no state "${to}"`);
        else ops.push({ op: "close", key, identifier: issue.identifier, from: stateOf(issue), to: real, why: fate });
      } else if (!fate) ctx.warnings.push(`${key} (${safe(issue.identifier)}) is open in Linear but has no sprint/proposal file — leaving it alone`);
      // fate is open (backlog/in-progress/draft/…) but not in `desired`: only possible with --only
    }
  }
  return ops;
}

// ---------------------------------------------------------------- executing

const stateLanded = (ctx, identifier, to) => () => {
  const r = orca(["linear", "issue", identifier, ...wsArgs(ctx.cfg)]);
  return r.ok ? stateOf(r.result?.issue).toLowerCase() === to.toLowerCase() : null;
};

function execute(ctx, ops, maxCreates) {
  const { cfg } = ctx;
  const ws = wsArgs(cfg);
  const results = [];
  const idByKey = new Map([...ctx.seen].map(([k, i]) => [k, i.identifier]));
  let creates = 0;
  const done = (op, status, extra = {}) => results.push({ op: op.op, key: op.key, status, ...extra });
  const remember = (key, issue, patch = {}) => {
    ctx.cache.issues[key] = { ...(ctx.cache.issues[key] ?? {}), identifier: issue.identifier, id: issue.id ?? ctx.cache.issues[key]?.id, url: issue.url ?? ctx.cache.issues[key]?.url, syncedAt: new Date().toISOString(), ...patch };
  };

  for (const op of ops) {
    if (Date.now() > ctx.deadline) {
      done(op, "deferred", { reason: "deadline" });
      continue;
    }
    if (op.op === "create") {
      if (creates >= maxCreates) {
        done(op, "deferred", { reason: `create cap ${maxCreates}` });
        ctx.warnings.push(`create cap (${maxCreates}) reached — ${op.key} and later creates wait for the next sync`);
        continue;
      }
      const parentId = op.parentKey ? idByKey.get(op.parentKey) : null;
      const args = ["linear", "create", "--team", cfg.linear.team, "--title", op.title, "--body-file", "-", ...(op.state ? ["--state", op.state] : []), ...(parentId ? ["--parent", parentId] : []), ...(op.label ? ["--label", op.label] : []), ...(op.estimate ? ["--estimate", String(op.estimate)] : []), ...ws];
      const landed = () => {
        const r = orca(["linear", "list-issues", "--team", cfg.linear.team, "--query", titlePrefix(cfg.linear.project, op.key), "--include-archived", ...ws]);
        if (!r.ok) return null;
        return issuesOf(r.result).some((i) => parseTitle(i.title, cfg.linear.project)?.key === op.key);
      };
      const r = orcaWrite(args, { input: op.body, landed });
      if (!r.ok) {
        done(op, "failed", { error: describeFailure(r) });
        if (r.unconfirmed) throw new SyncAbort(r);
        continue;
      }
      creates++;
      let issue = r.result?.issue;
      if (!issue?.identifier) {
        // read-back path: the create landed but its payload was lost — fetch the real row
        const again = findIssue(ctx, op.key, new Map());
        issue = again ?? null;
      }
      if (issue?.identifier) {
        idByKey.set(op.key, issue.identifier);
        remember(op.key, issue, { parent: parentId ?? null, state: op.state ?? null });
      }
      done(op, "ok", { identifier: issue?.identifier ?? null });
    } else if (op.op === "state" || op.op === "close") {
      const r = orcaWrite(["linear", "status", "set", op.identifier, "--to", op.to, ...ws], { landed: stateLanded(ctx, op.identifier, op.to) });
      if (!r.ok) {
        done(op, "failed", { error: describeFailure(r) });
        if (r.unconfirmed) throw new SyncAbort(r);
        continue;
      }
      if (op.op === "close") delete ctx.cache.issues[op.key];
      else remember(op.key, { identifier: op.identifier }, { state: op.to });
      done(op, "ok", { identifier: op.identifier });
    } else if (op.op === "update") {
      const parentId = op.parentSet ? (op.parentKey ? (idByKey.get(op.parentKey) ?? ctx.cache.issues[op.parentKey]?.identifier) : "null") : null;
      if (op.parentSet && op.parentKey && !parentId) {
        done(op, "deferred", { reason: `parent ${op.parentKey} has no issue yet` });
        continue;
      }
      const args = ["linear", "save-issue", op.identifier, ...(op.title ? ["--title", op.title] : []), ...(op.parentSet ? ["--parent-id", parentId] : []), ...ws];
      const landed = () => {
        const r = orca(["linear", "issue", op.identifier, ...ws]);
        if (!r.ok) return null;
        const i = r.result?.issue;
        return (!op.title || i?.title === op.title) && (!op.parentSet || (i?.parent?.identifier ?? "null") === parentId);
      };
      const r = orcaWrite(args, { landed });
      if (!r.ok) {
        done(op, "failed", { error: describeFailure(r) });
        if (r.unconfirmed) throw new SyncAbort(r);
        continue;
      }
      remember(op.key, { identifier: op.identifier }, { ...(op.title ? { title: op.title } : {}), ...(op.parentSet ? { parent: parentId === "null" ? null : parentId } : {}) });
      done(op, "ok", { identifier: op.identifier });
    } else if (op.op === "label") {
      const landed = () => {
        const r2 = orca(["linear", "issue", op.identifier, ...ws]);
        return r2.ok ? (r2.result?.issue?.labels ?? []).some((l) => String(l.name ?? l).toLowerCase() === op.label.toLowerCase()) : null;
      };
      const r = orcaWrite(["linear", "label", "add", op.identifier, "--label", op.label, ...ws], { landed });
      done(op, r.ok ? "ok" : "failed", r.ok ? { identifier: op.identifier } : { error: describeFailure(r) });
      if (r.unconfirmed) throw new SyncAbort(r);
    }
  }
  return results;
}

// ---------------------------------------------------------------- sync

const describeOp = (op) => {
  if (op.op === "create") return `create ${op.key}  "${safe(op.title, 90)}"  [${op.state ?? "default state"}]${op.parentKey ? `  parent ${op.parentKey}` : ""}${op.label ? `  label ${op.label}` : ""}`;
  if (op.op === "state") return `state  ${op.key} ${op.identifier}  ${safe(op.from)} → ${safe(op.to)}`;
  if (op.op === "close") return `close  ${op.key} ${op.identifier}  ${safe(op.from)} → ${safe(op.to)}  (${op.why})`;
  if (op.op === "update") return `update ${op.key} ${op.identifier}${op.title ? `  title "${safe(op.title, 80)}"` : ""}${op.parentSet ? `  parent ${op.parentKey ?? "none"}` : ""}`;
  return `label  ${op.key} ${op.identifier}  + ${op.label}`;
};

// Programmatic entry (escalate.mjs uses it with `only`). Returns
// { ok, skipped?, failure?, ops, results, warnings, counts }. Never throws, never exits.
export function runSync({ root = rootDir(), dryRun = false, auto = false, only = null, maxCreates = DEFAULT_MAX_CREATES, deadlineSecs = 600 } = {}) {
  const loaded = loadConfig(root);
  const out = { ok: true, ops: [], results: [], warnings: [], counts: {} };
  if (!loaded.enabled) return { ...out, skipped: "linear.team is blank in scripts/orca/config.json — Linear sync is off" };
  const cache = readCache(root);
  if (auto && !existsSync(join(cacheDir(root), "linear-map.json"))) return { ...out, skipped: "no first sync yet — run `node scripts/orca/linear-sync.mjs sync --dry-run`, then `sync`, once by hand" };
  const ctx = { root, cfg: loaded.cfg, cache, warnings: out.warnings, only: only ? new Set([].concat(only)) : null, seen: new Map(), warnedStates: new Set(), deadline: Date.now() + deadlineSecs * 1000, states: [], labels: [] };
  try {
    ctx.states = teamNames(ctx, "states");
    ctx.labels = teamNames(ctx, "labels");
    if (cache.team && (cache.team !== loaded.cfg.linear.team || cache.project !== loaded.cfg.linear.project) && Object.keys(cache.issues).length) {
      ctx.warnings.push("linear.team or linear.project changed since the last sync — ignoring the cache");
      cache.issues = {};
    }
    const ops = plan(ctx);
    out.ops = ops;
    if (!dryRun) {
      out.executed = true;
      out.results = execute(ctx, ops, auto ? Math.min(maxCreates, AUTO_CREATE_CAP) : maxCreates);
      // Remember every issue this run found, not only the ones it wrote: the cache is the
      // last-resort check (findIssue) against a search that suddenly returns nothing.
      for (const [key, issue] of ctx.seen) {
        cache.issues[key] = { ...(cache.issues[key] ?? {}), identifier: issue.identifier, id: issue.id ?? cache.issues[key]?.id, url: issue.url ?? cache.issues[key]?.url, syncedAt: new Date().toISOString() };
      }
      cache.team = loaded.cfg.linear.team;
      cache.project = loaded.cfg.linear.project;
      cache.syncedAt = new Date().toISOString();
      cache.escalations = readCache(root).escalations; // escalate.mjs may have written meanwhile — its records are not ours to overwrite
      writeCache(root, cache);
    }
  } catch (e) {
    if (!(e instanceof SyncAbort)) throw e;
    out.ok = false;
    out.failure = e.failure;
    if (out.executed) {
      try {
        cache.escalations = readCache(root).escalations;
        writeCache(root, cache);
      } catch {
        // best effort
      }
    }
  }
  const tally = (s) => out.results.filter((r) => r.status === s).length;
  out.counts = {
    planned: out.ops.length,
    ok: tally("ok"),
    failed: tally("failed"),
    deferred: tally("deferred"),
    unchanged: Math.max(0, ctx.seen.size - new Set(out.ops.filter((o) => o.op !== "create").map((o) => o.key)).size),
  };
  return out;
}

// ---------------------------------------------------------------- count / status

function countIssues(root) {
  const { cfg, enabled } = loadConfig(root);
  const threshold = Number(cfg.linear.issueWarnThreshold) || 200;
  if (!enabled) return { skipped: "linear.team is blank in scripts/orca/config.json", threshold };
  // Whole workspace on purpose (no --team): the free plan's 250-issue cap is shared by every repo and team in it.
  const r = orca(["linear", "list-issues", ...wsArgs(cfg)], { timeoutMs: 120_000 });
  if (!r.ok) return { failure: r, threshold };
  const rows = issuesOf(r.result);
  const truncated = Boolean(r.result?.truncated ?? r.result?.meta?.hasMore);
  return { count: rows.length, truncated, threshold, over: rows.length >= threshold };
}

function statusReport(root) {
  const loaded = loadConfig(root);
  const rep = { configFile: loaded.found ? "scripts/orca/config.json" : "missing (defaults)", enabled: loaded.enabled, team: loaded.cfg.linear.team || null, project: loaded.cfg.linear.project || null, workspace: loaded.cfg.linear.workspace || null };
  const o = orca(["status"], { timeoutMs: 20_000 });
  rep.orca = o.ok ? "reachable" : o.missing ? "not on PATH" : `not reachable (${o.code})`;
  if (loaded.enabled && o.ok) {
    const t = orca(["linear", "team", "states", "--team", loaded.cfg.linear.team, ...wsArgs(loaded.cfg)], { timeoutMs: 30_000 });
    rep.linear = t.ok ? "connected" : `not usable (${t.code}${t.message ? `: ${t.message}` : ""})`;
  } else rep.linear = loaded.enabled ? "unknown (orca unreachable)" : "off (no team)";
  const cache = readCache(root);
  rep.mapping = Object.fromEntries(Object.entries(cache.issues).map(([k, v]) => [k, v.identifier]));
  rep.lastSync = cache.syncedAt ?? null;
  return rep;
}

// ---------------------------------------------------------------- pull-todos (the capture inbox)

const TODOS_FILE = "docs/TODOS.md";
const TODOS_COLUMNS = ["#", "item", "deferred from", "why", "status"];
const TODO_ITEM_MAX = 200;
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9]*-\d+$/;

// Cells of a markdown table row; `\|` stays inside its cell.
const cellsOf = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim());

// The `| # | Item | Deferred from | Why | Status |` table: { lines, insertAt (just past its last
// row), next (the next #) } — or null when the file has no table with exactly these columns.
export function findTodosTable(text) {
  const lines = text.split("\n");
  for (let i = 0; i + 1 < lines.length; i++) {
    if (!lines[i].trim().startsWith("|")) continue;
    const head = cellsOf(lines[i]).map((c) => c.toLowerCase());
    if (head.length !== TODOS_COLUMNS.length || head.some((c, n) => c !== TODOS_COLUMNS[n])) continue;
    if (!/^\|[\s:|-]+$/.test(lines[i + 1].trim())) continue;
    let end = i + 2;
    let max = 0;
    while (end < lines.length && lines[end].trim().startsWith("|")) {
      const n = Number.parseInt(cellsOf(lines[end])[0], 10);
      if (Number.isFinite(n)) max = Math.max(max, n);
      end++;
    }
    return { lines, insertAt: end, next: max + 1 };
  }
  return null;
}

// A Linear title is data: control characters and line breaks become spaces, the length is
// capped, and `|` is escaped so it cannot end the cell (a backslash before it would undo the
// escape, so those go).
export function todoItem(title) {
  const t = safe(String(title ?? "").replace(/[\u2028\u2029]/g, " "), TODO_ITEM_MAX).replace(/\\*\|/g, "\\|");
  return t || "(untitled)";
}

const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// Open issues of the team that belong to this repo and are not mirror issues:
// [{ identifier, item }]. Belongs = title starts with "[<project>] ", or the issue carries the
// repo:<project> label (asked of Linear with --label, since list rows need not carry labels) and
// does not start with another repo's "[prefix] ".
function capturedIssues(cfg, warnings) {
  const { team, project } = cfg.linear;
  const ws = wsArgs(cfg);
  const prefix = `[${project}] `;
  const found = new Map();
  const take = (result, byLabel) => {
    if (result?.truncated || result?.meta?.hasMore) warnings.push("Linear held some issues back — run pull-todos again for the rest");
    for (const i of issuesOf(result)) {
      const identifier = String(i.identifier ?? "");
      const title = String(i.title ?? "");
      if (!IDENTIFIER.test(identifier) || isClosed(i) || found.has(identifier) || parseTitle(title, project)) continue;
      if (title.startsWith(prefix)) found.set(identifier, { identifier, item: title.slice(prefix.length) });
      else if (byLabel && !/^\[[\w.-]+\] /.test(title)) found.set(identifier, { identifier, item: title });
    }
  };
  take(readOrAbort(["linear", "list-issues", "--team", team, "--state", "open", "--query", `[${project}]`, ...ws], { timeoutMs: 120_000 }), false);
  const label = resolveName(teamNames({ cfg }, "labels"), `repo:${project}`);
  if (label) take(readOrAbort(["linear", "list-issues", "--team", team, "--state", "open", "--label", label, ...ws], { timeoutMs: 120_000 }), true);
  return [...found.values()];
}

// Turns each captured issue into a TODOS.md row, THEN closes it (a failed close leaves the row;
// a row already there is not added again). Edits the working-tree file only — the caller
// commits it. Returns { ok, skipped?, failure?, added, present, closed, failed, warnings }.
// Never throws, never exits.
export function pullTodos({ root = rootDir(), dryRun = false } = {}) {
  const out = { ok: true, dryRun, added: [], present: [], closed: [], failed: [], warnings: [] };
  const loaded = loadConfig(root);
  if (!loaded.enabled) return { ...out, skipped: "linear.team is blank in scripts/orca/config.json — nothing to pull" };
  const file = join(root, TODOS_FILE);
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return { ...out, skipped: `${TODOS_FILE} not found — nothing written, nothing closed` };
  }
  const table = findTodosTable(text);
  if (!table) return { ...out, skipped: `${TODOS_FILE} has no | # | Item | Deferred from | Why | Status | table — nothing written, nothing closed` };
  const { cfg } = loaded;
  const ws = wsArgs(cfg);
  const cr = text.includes("\r\n") ? "\r" : "";
  try {
    const done = resolveName(teamNames({ cfg }, "states"), cfg.linear.states.done);
    if (!done) return { ...out, skipped: `Linear team ${cfg.linear.team} has no state "${cfg.linear.states.done}" (linear.states.done) — nothing written, nothing closed` };
    for (const issue of capturedIssues(cfg, out.warnings)) {
      const there = new RegExp(`(?<![A-Za-z0-9-])${issue.identifier}(?![A-Za-z0-9-])`).test(text);
      if (there) out.present.push(issue.identifier);
      else {
        const row = { number: table.next, identifier: issue.identifier, item: todoItem(issue.item) };
        out.added.push(row);
        if (!dryRun) {
          table.lines.splice(table.insertAt, 0, `| ${row.number} | ${row.item} | Linear ${row.identifier} (${localDate()}) | captured | open |${cr}`);
          table.insertAt++;
          table.next++;
          text = table.lines.join("\n");
          const tmp = `${file}.${process.pid}.tmp`;
          writeFileSync(tmp, text);
          renameSync(tmp, file);
        }
      }
      if (dryRun) continue;
      const r = orcaWrite(["linear", "status", "set", issue.identifier, "--to", done, ...ws], { landed: stateLanded({ cfg }, issue.identifier, done) });
      if (r.ok) out.closed.push(issue.identifier);
      else {
        out.failed.push({ identifier: issue.identifier, error: describeFailure(r) });
        if (r.unconfirmed) throw new SyncAbort(r);
      }
    }
  } catch (e) {
    if (!(e instanceof SyncAbort)) throw e;
    out.ok = false;
    out.failure = e.failure;
  }
  return out;
}

// ---------------------------------------------------------------- CLI

function usage() {
  console.error("usage: linear-sync.mjs sync [--dry-run] [--json] [--quiet] [--auto] [--strict] [--only S-NNN] [--max-creates N] [--deadline SECS]\n       linear-sync.mjs count [--json] [--strict]\n       linear-sync.mjs status [--json]\n       linear-sync.mjs pull-todos [--dry-run] [--json] [--strict]");
  process.exit(2);
}

function main() {
  const [cmd, ...argv] = process.argv.slice(2);
  let parsed;
  try {
    parsed = parseFlags(argv, { bool: ["dry-run", "json", "quiet", "auto", "strict"], value: ["only", "max-creates", "deadline"] });
  } catch (e) {
    console.error(`linear-sync: ${e.message}`);
    usage();
  }
  const f = parsed.flags;
  const strict = Boolean(f.strict);
  const root = rootDir();
  const tag = "linear-sync";

  if (cmd === "count") {
    const c = countIssues(root);
    if (c.skipped) return f.json ? console.log(JSON.stringify({ skipped: c.skipped })) : bail(c.skipped, { strict, tag });
    if (c.failure) return bail(describeFailure(c.failure), { strict, tag });
    if (f.json) console.log(JSON.stringify(c));
    else {
      console.log(`${c.count}${c.truncated ? "+" : ""} non-archived Linear issues in the workspace (warn at ${c.threshold}; the free plan caps a workspace at 250).`);
      if (c.over) console.log(`WARNING: ${c.count} >= ${c.threshold}. Closed issues keep counting until they are archived — turn on auto-archive for closed issues in Linear (Team settings → Cycles & Workflow → auto-archive), or archive/delete old issues by hand. The orca CLI cannot archive or delete issues.`);
    }
    process.exit(strict && c.over ? 3 : 0);
  }

  if (cmd === "status") {
    const r = statusReport(root);
    if (f.json) console.log(JSON.stringify(r, null, 2));
    else {
      console.log(`config:   ${r.configFile}  team=${r.team ?? "(blank — sync off)"}  project=${r.project ?? "(blank)"}${r.workspace ? `  workspace=${r.workspace}` : ""}`);
      console.log(`orca:     ${r.orca}`);
      console.log(`linear:   ${r.linear}`);
      console.log(`last sync: ${r.lastSync ?? "never"}`);
      const entries = Object.entries(r.mapping);
      console.log(`mapping:  ${entries.length === 0 ? "(empty)" : entries.map(([k, v]) => `${k}=${v}`).join("  ")}`);
    }
    process.exit(0);
  }

  if (cmd === "pull-todos") {
    const dryRun = Boolean(f["dry-run"]);
    let release = null;
    if (!dryRun) {
      release = acquireLock(root);
      if (!release) return bail("another sync is running — run pull-todos again in a moment", { strict, tag });
    }
    let res;
    try {
      res = pullTodos({ root, dryRun });
    } catch (e) {
      res = { ok: false, dryRun, added: [], present: [], closed: [], failed: [], warnings: [], failure: { code: "internal", message: safe(e.message) } };
    } finally {
      release?.();
    }
    if (res.skipped) return f.json ? console.log(JSON.stringify({ skipped: res.skipped })) : bail(res.skipped, { strict, tag });
    const summary = dryRun
      ? `pull-todos: dry run — would add ${res.added.length} row(s) to docs/TODOS.md and close ${res.added.length + res.present.length} issue(s); nothing written`
      : res.added.length
        ? `pull-todos: ${res.added.length} row(s) added to docs/TODOS.md, ${res.closed.length} issue(s) closed — commit docs/TODOS.md (this command never commits)`
        : `pull-todos: 0 rows added, ${res.closed.length} issue(s) closed — nothing to commit`;
    if (f.json) {
      console.log(JSON.stringify({ ok: res.ok, dryRun, added: res.added, present: res.present, closed: res.closed, failed: res.failed, warnings: res.warnings, error: res.failure ? describeFailure(res.failure) : null, summary }, null, 2));
    } else {
      for (const w of res.warnings) console.error(`${tag}: warning: ${w}`);
      for (const a of res.added) console.log(`${dryRun ? "would add" : "added"} #${a.number} ${a.identifier}: ${a.item}`);
      for (const x of res.failed) console.error(`${tag}: could not close ${x.identifier} (its row is in docs/TODOS.md): ${x.error}`);
      console.log(`${tag}: ${summary}`);
    }
    if (res.failure) return bail(describeFailure(res.failure), { strict, tag });
    process.exit(strict && res.failed.length > 0 ? 1 : 0);
  }

  if (cmd !== "sync") usage();
  const dryRun = Boolean(f["dry-run"]);
  const opts = { root, dryRun, auto: Boolean(f.auto), only: f.only ?? null, maxCreates: f["max-creates"] ? Number(f["max-creates"]) : DEFAULT_MAX_CREATES, deadlineSecs: f.deadline ? Number(f.deadline) : 600 };
  if (f.only && !/^[SP]-\d+$/.test(f.only)) {
    console.error("linear-sync: --only takes S-NNN or P-NNN");
    process.exit(2);
  }

  let release = null;
  if (!dryRun) {
    release = acquireLock(root);
    if (!release) {
      if (!f.quiet) console.error(`${tag}: another sync is running — it will pick this change up`);
      process.exit(0);
    }
    trimLog(root);
  }
  let res;
  try {
    res = runSync(opts);
    // A sync that was refused the lock while this one ran left a marker: go round once more.
    if (!dryRun && res.ok && takeDirty(root)) res = runSync(opts);
  } catch (e) {
    res = { ok: false, ops: [], results: [], warnings: [], counts: {}, failure: { code: "internal", message: safe(e.message) } };
  } finally {
    release?.();
  }

  if (res.skipped) {
    if (f.json) console.log(JSON.stringify({ skipped: res.skipped }));
    else if (!f.quiet) console.error(`${tag}: ${res.skipped}`);
    if (f.quiet) logLine(root, `skipped: ${res.skipped}`);
    process.exit(0);
  }
  if (f.json) {
    console.log(JSON.stringify({ ok: res.ok, dryRun, counts: res.counts, ops: res.ops, results: res.results, warnings: res.warnings, error: res.failure ? describeFailure(res.failure) : null }, null, 2));
  } else {
    for (const w of res.warnings) console.error(`${tag}: warning: ${w}`);
    if (dryRun) {
      for (const op of res.ops) console.log(`would ${describeOp(op)}`);
      if (!f.quiet || res.ops.length) console.log(`${tag}: dry run — ${res.ops.length} write(s) planned, none performed`);
    } else {
      for (const r of res.results.filter((x) => x.status === "failed")) console.error(`${tag}: ${r.op} ${r.key} failed: ${r.error}`);
      const c = res.counts;
      if (!f.quiet || c.planned) console.log(`${tag}: ${c.ok} done, ${c.failed} failed, ${c.deferred} deferred, ${c.unchanged} unchanged`);
    }
  }
  if (res.failure) {
    if (f.quiet) logLine(root, describeFailure(res.failure));
    return bail(describeFailure(res.failure), { strict, tag });
  }
  if (f.quiet) logLine(root, `ok: ${JSON.stringify(res.counts)}`);
  process.exit(strict && res.counts.failed > 0 ? 1 : 0);
}

const here = fileURLToPath(import.meta.url);
if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === pathToFileURL(realpathSync(here)).href) main();
