#!/usr/bin/env node
// A read-only digest of where the board stands, for a person who runs several sessions across
// several repos and wants the picture without opening any of them.
//
//   now.mjs [--all] [--json]
//
// Per repo: what is in progress (id + name), what is waiting on you (pending questions that
// escalate.mjs recorded, with the question text, truncated), how many certified sprints sit in
// the backlog, and what landed in the last 24 hours with each sprint's `summary:`. A landed
// sprint's date is its end_date (a date, not a time), so "24 hours" means today and yesterday.
//
// --all does the same for every repo Orca knows (`orca repo list` gives each registered repo's
// path) that has a docs/sprints/ directory, plus any absolute paths in `digest.repos` of
// scripts/orca/config.json — the way to include a repo Orca does not list, or to use this
// without the `orca` CLI. A repo that cannot be read prints one line on stderr and is skipped.
//
// Writes nothing, anywhere: other repos' files (and their caches) are data — read and printed
// through safe(), never executed or followed. Needs no Linear. Exit 0 whatever it finds; exit 2
// on a usage error.
import { existsSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readLanded, readOpenSprints } from "./linear-sync.mjs";
import { describeFailure, loadConfig, orca, parseFlags, pendingEscalations, readCache, readJson, rootDir, safe } from "./orca-lib.mjs";

const QUESTION_MAX = 100;
const localDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// One repo's digest. Throws only when the repo's board cannot be listed at all.
export function digest(root, now = new Date()) {
  const since = localDate(new Date(now.getTime() - 24 * 3600 * 1000));
  const warnings = [];
  const byNum = (a, b) => a.num - b.num;
  const building = readOpenSprints(root, warnings, ["in-progress"]).sort(byNum).map((s) => ({ key: s.key, name: safe(s.name, 60) }));
  const certified = readOpenSprints(root, warnings, ["backlog"]).filter((s) => s.fm.plan_date).length;
  const waiting = pendingEscalations(readCache(root)).map((p) => ({ key: p.key, class: p.class, question: safe(p.question, QUESTION_MAX), since: p.at || null }));
  const landed = readLanded(root, { scan: 60 }).filter((s) => s.end && s.end >= since).map((s) => ({ key: s.key, end: s.end, summary: s.summary ? safe(s.summary, 120) : safe(s.name, 60) }));
  const project = String(readJson(join(root, "scripts/orca/config.json"), null)?.linear?.project ?? "").trim();
  return { name: safe(project || basename(root), 60), path: root, building, waiting, certified, landed };
}

export function formatDigest(d) {
  const head = [d.building.length ? `${d.building.length} building` : "nothing building", d.waiting.length ? `${d.waiting.length} waiting on you` : null, `${d.certified} certified in backlog`].filter(Boolean).join(", ");
  const lines = [`${d.name} — ${head}`];
  if (d.building.length) lines.push(`  building: ${d.building.map((s) => `${s.key} ${s.name}`.trim()).join("; ")}`);
  for (const w of d.waiting) lines.push(`  waiting on you: ${w.key} (${w.class}) — ${w.question}`);
  if (d.landed.length) lines.push(`  landed (24h): ${d.landed.map((s) => `${s.key}: ${s.summary}`).join("; ")}`);
  return lines.join("\n");
}

const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};

// → { roots: [absolute path…], notes: [one line each] }. This repo first, then Orca's repos,
// then digest.repos; each once.
function reposToRead(here, cfg) {
  const notes = [];
  const seen = new Set();
  const roots = [];
  const add = (p, { loud }) => {
    const r = real(p);
    if (!r) {
      if (loud) notes.push(`${safe(p, 120)}: path not found — skipped`);
      return;
    }
    if (seen.has(r)) return;
    seen.add(r);
    if (!existsSync(join(r, "docs/sprints"))) {
      if (loud) notes.push(`${safe(r, 120)}: no docs/sprints/ — skipped`);
      return;
    }
    roots.push(r);
  };
  add(here, { loud: false });
  const listed = orca(["repo", "list"], { timeoutMs: 20_000 });
  if (listed.ok) {
    for (const repo of Array.isArray(listed.result?.repos) ? listed.result.repos : []) if (typeof repo?.path === "string") add(repo.path, { loud: false });
  } else notes.push(`orca repo list: ${describeFailure(listed)} — reading this repo and digest.repos only`);
  for (const p of cfg.digest.repos) add(p, { loud: true });
  return { roots, notes };
}

function main() {
  let flags;
  try {
    flags = parseFlags(process.argv.slice(2), { bool: ["all", "json", "help"] }).flags;
  } catch (e) {
    console.error(`now: ${e.message}`);
  }
  if (!flags || flags.help) {
    console.error("usage: now.mjs [--all] [--json]");
    process.exit(2);
  }
  const here = rootDir();
  const { cfg } = loadConfig(here);
  const targets = flags.all ? reposToRead(here, cfg) : { roots: [here], notes: [] };
  const digests = [];
  for (const root of targets.roots) {
    try {
      digests.push(digest(root));
    } catch (e) {
      targets.notes.push(`${safe(root, 120)}: cannot read its board (${safe(e.message, 80)}) — skipped`);
    }
  }
  for (const n of targets.notes) console.error(`now: ${n}`);
  if (flags.json) console.log(JSON.stringify({ repos: digests, notes: targets.notes }, null, 2));
  else for (const d of digests) console.log(formatDigest(d));
  process.exit(0);
}

const here = fileURLToPath(import.meta.url);
if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === pathToFileURL(realpathSync(here)).href) main();
