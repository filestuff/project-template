#!/usr/bin/env node
// Flag a question for the human: when a sprint needs you (a PARKED run, a reserved decision, an
// unresolved finding) the orchestrator runs this FIRST, then asks the question IN THE SESSION as
// the protocol says. This script puts nothing in Linear. It records what is pending, so the
// sidebar and `now.mjs` can show it, and marks the Orca workspace unread. It never answers
// anything and never changes sprint state.
//
//   escalate.mjs --sprint S-NNN --question "<text>" [--class reserved|finding|review-incomplete|other]
//                [--options "a|b|c"] [--dry-run] [--json] [--strict]
//       1. records the pending question (text, class, options, time) in the gitignored cache,
//          .claude/orca/linear-map.json → escalations[S-NNN]
//       2. marks the Orca workspace unread and refreshes its status line (status.mjs:
//          "needs you: S-NNN (reserved)")
//   escalate.mjs --resolve --sprint S-NNN [--dry-run] [--json] [--strict]
//       clears the pending record, marks the workspace read and refreshes the status line. For a
//       repo upgraded from the release that DID post to Linear it also removes, once, the
//       `needs-you` label and the assignment that older script left on the issue.
//
// Idempotent: the same question for the same sprint is not recorded (or re-flagged) twice;
// --resolve forgets it, so a later re-ask is flagged again. A different question replaces the
// pending one.
//
// Best-effort like everything in scripts/orca/: no `orca`, Orca not running or a failed call →
// ONE line on stderr and exit 0 (--strict exits 1). Exit 2 = usage error.
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { refreshStatus } from "./status.mjs";
import {
  describeFailure,
  issuesOf,
  loadConfig,
  orca,
  orcaWrite,
  parseFlags,
  parseTitle,
  readCache,
  resolveName,
  rootDir,
  safe,
  titlePrefix,
  wsArgs,
  writeCache,
} from "./orca-lib.mjs";

const CLASSES = ["reserved", "finding", "review-incomplete", "other"];

function usage(msg) {
  if (msg) console.error(`escalate: ${msg}`);
  console.error('usage: escalate.mjs --sprint S-NNN --question "<text>" [--class reserved|finding|review-incomplete|other] [--options "a|b|c"] [--dry-run] [--json] [--strict]\n       escalate.mjs --resolve --sprint S-NNN [--dry-run] [--json] [--strict]');
  process.exit(2);
}

export const fingerprint = (key, klass, question, options) => createHash("sha256").update(JSON.stringify([key, klass, question.trim(), options])).digest("hex").slice(0, 8);

// ---- one-time cleanup for installs upgraded from the release that posted to Linear

// An older escalate.mjs recorded `sent` (the comment fingerprints) and `assigned`; that is the
// only trace it left of having labelled and assigned the issue.
const leftBehindByOlderScript = (rec) => Object.keys(rec?.sent ?? {}).length > 0 || rec?.assigned === true;

// The Linear issue of `key` → { identifier } | { failure }. Cache first, then an exact-prefix search.
function findIssue(root, cfg, key) {
  const cached = readCache(root).issues[key]?.identifier;
  if (cached) return { identifier: cached };
  const r = orca(["linear", "list-issues", "--team", cfg.linear.team, "--query", titlePrefix(cfg.linear.project, key), ...wsArgs(cfg)]);
  if (!r.ok) return { failure: r };
  return { identifier: issuesOf(r.result).find((i) => parseTitle(i.title, cfg.linear.project)?.key === key)?.identifier ?? null };
}

// Read-back for verbs that cannot be replayed by write id: did the change land? → true | false | null
const landedWhen = (identifier, ws, pred) => () => {
  const r = orca(["linear", "issue", identifier, ...ws]);
  return r.ok ? Boolean(pred(r.result?.issue ?? {})) : null;
};

// Removes the needs-you label and the assignment the older script left. → { done: [...], failure? }
function undoOlderScript(root, cfg, key, rec) {
  const done = [];
  const found = findIssue(root, cfg, key);
  if (found.failure) return { done, failure: found.failure };
  const id = found.identifier;
  if (!id) return { done };
  const ws = wsArgs(cfg);
  const labelWanted = cfg.linear.needsYouLabel ?? "needs-you"; // only an old config still carries this key
  const labels = orca(["linear", "team", "labels", "--team", cfg.linear.team, ...ws]);
  if (!labels.ok) return { done, failure: labels };
  const real = resolveName((labels.result?.labels ?? []).map((l) => String(l.name ?? "")), labelWanted);
  if (real) {
    const r = orcaWrite(["linear", "label", "remove", id, "--label", real, ...ws], { landed: landedWhen(id, ws, (i) => !(i.labels ?? []).some((l) => l.name === real)) });
    if (!r.ok) return { done, failure: r };
    done.push(`removed the old ${real} label from ${id}`);
  }
  if (rec.assigned === true) {
    const r = orcaWrite(["linear", "assignee", "clear", id, ...ws], { landed: landedWhen(id, ws, (i) => !i.assignee) });
    if (!r.ok) return { done, failure: r };
    done.push(`cleared the old assignment on ${id}`);
  }
  return { done };
}

function main() {
  let parsed;
  try {
    parsed = parseFlags(process.argv.slice(2), { bool: ["resolve", "dry-run", "json", "strict"], value: ["sprint", "question", "class", "options"] });
  } catch (e) {
    usage(e.message);
  }
  const f = parsed.flags;
  const strict = Boolean(f.strict);
  const key = f.sprint;
  if (!key || !/^[SP]-\d+$/.test(key)) usage("--sprint S-NNN is required");
  const klass = f.class ?? "other";
  if (!CLASSES.includes(klass)) usage(`--class must be one of ${CLASSES.join(", ")}`);
  if (!f.resolve && !f.question?.trim()) usage("--question is required (or use --resolve)");
  const question = String(f.question ?? "").slice(0, 4000);
  const options = String(f.options ?? "").split("|").map((o) => o.trim()).filter(Boolean).slice(0, 12);

  const root = rootDir();
  const { cfg, enabled } = loadConfig(root);
  const notes = [];
  const done = [];
  let failed = null;
  const fail = (r) => {
    failed ??= describeFailure(r);
    notes.push(failed);
  };

  const fp = fingerprint(key, klass, question, options);
  const cache = readCache(root);
  const rec = cache.escalations[key] ?? {};
  let line = null;

  if (f.resolve) {
    if (f["dry-run"]) {
      done.push(`would clear the pending question${leftBehindByOlderScript(rec) && enabled ? ", the old needs-you label and assignment" : ""}, mark the workspace read and refresh its status line`);
    } else {
      // The older script's leftovers first: only when the cache says it set them, only with Linear on.
      let keep = null;
      if (enabled && leftBehindByOlderScript(rec)) {
        const undone = undoOlderScript(root, cfg, key, rec);
        done.push(...undone.done);
        if (undone.failure) {
          fail(undone.failure);
          keep = { sent: rec.sent ?? {}, assigned: rec.assigned === true }; // retry on the next --resolve
        }
      }
      try {
        const fresh = readCache(root); // a sync may have written meanwhile — only our entry is ours
        if (keep) fresh.escalations[key] = keep;
        else delete fresh.escalations[key];
        writeCache(root, fresh);
        done.push("pending question cleared");
      } catch {
        // the cache is an optimisation
      }
      const s = refreshStatus(root, cfg, { unread: false });
      line = s.line;
      if (s.ok && !s.skipped) done.push("workspace marked read, status line refreshed");
      else if (!s.ok) fail(s.failure);
    }
  } else if (rec.fp === fp && typeof rec.question === "string") {
    done.push("already pending — nothing re-flagged");
  } else if (f["dry-run"]) {
    done.push("would record the question, mark the workspace unread and refresh its status line");
  } else {
    const at = new Date().toISOString();
    try {
      const fresh = readCache(root);
      // carry an older script's leftovers along so --resolve can still undo them
      fresh.escalations[key] = { ...(fresh.escalations[key] ?? {}), fp, class: klass, question, options, at };
      writeCache(root, fresh);
      done.push("question recorded");
    } catch (e) {
      notes.push(`could not record the question (${safe(e.message, 80)}) — the sidebar will not show it`);
    }
    const s = refreshStatus(root, cfg, { unread: true });
    line = s.line;
    if (s.ok && !s.skipped) done.push("workspace marked unread, status line refreshed");
    else if (!s.ok) fail(s.failure);
  }

  if (f.json) console.log(JSON.stringify({ ok: !failed, sprint: key, fingerprint: fp, status: line, done, notes }, null, 2));
  else {
    for (const d of done) console.log(`escalate: ${key}: ${d}`);
    for (const n of notes) console.error(`escalate: ${safe(n, 300)}`);
  }
  process.exit(strict && failed ? 1 : 0);
}

const here = fileURLToPath(import.meta.url);
if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === pathToFileURL(realpathSync(here)).href) main();
