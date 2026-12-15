#!/usr/bin/env node
// Push a question for the human out of the session: when a sprint needs you (a PARKED run, a
// reserved decision, an unresolved finding) the orchestrator runs this FIRST, so the question
// reaches you in Linear and in Orca's sidebar instead of sitting in a terminal nobody is
// watching. It never answers anything and never changes sprint state.
//
//   escalate.mjs --sprint S-NNN --question "<text>" [--class reserved|finding|review-incomplete|other]
//                [--options "a|b|c"] [--dry-run] [--json] [--strict]
//       1. posts ONE comment on the sprint's Linear issue (question + options)
//       2. adds the `needs-you` label, if the team has it (otherwise prints how to create it)
//       3. assigns the issue to you (`me`)
//       4. marks the current Orca workspace unread, with a short comment
//   escalate.mjs --resolve --sprint S-NNN [--strict]
//       clears the label, the assignment it made, and the unread mark.
//
// Idempotent: what was sent is recorded in the gitignored cache (.claude/orca/linear-map.json),
// so the same question for the same sprint is not posted twice; --resolve forgets it, so a
// later re-ask goes out again.
//
// Best-effort like everything in scripts/orca/: no `orca`, Linear not connected, or a failed
// call → ONE line on stderr and exit 0 (--strict exits 1). Exit 2 = usage error. With
// linear.team blank only the Orca unread mark is attempted.
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runSync } from "./linear-sync.mjs";
import {
  acquireLock,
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
const CLASS_LABEL = {
  reserved: "a reserved decision — only you can make it",
  finding: "an unresolved review finding",
  "review-incomplete": "a review that did not complete",
  other: "a question",
};

function usage(msg) {
  if (msg) console.error(`escalate: ${msg}`);
  console.error('usage: escalate.mjs --sprint S-NNN --question "<text>" [--class reserved|finding|review-incomplete|other] [--options "a|b|c"] [--dry-run] [--json] [--strict]\n       escalate.mjs --resolve --sprint S-NNN [--strict]');
  process.exit(2);
}

export function commentBody({ key, project, klass, question, options, fp }) {
  const lines = [`**Needs you** — ${CLASS_LABEL[klass]} on ${key} (${project})`, "", question.trim()];
  if (options.length) lines.push("", "Options:", ...options.map((o) => `- ${o}`));
  lines.push("", "_Answer in the Orca session, or reply here. Raised by scripts/orca/escalate.mjs._", `(escalation ${fp})`);
  return lines.join("\n");
}

export const fingerprint = (key, klass, question, options) => createHash("sha256").update(JSON.stringify([key, klass, question.trim(), options])).digest("hex").slice(0, 8);

// The issue for `key` → { identifier } | { failure }. Cache first (it was verified when it was
// written), then an exact-prefix search; a sprint that was never mirrored gets a one-key sync.
function resolveIssue(root, cfg, key) {
  const cached = readCache(root).issues[key]?.identifier;
  if (cached) return { identifier: cached };
  const find = () => {
    const r = orca(["linear", "list-issues", "--team", cfg.linear.team, "--query", titlePrefix(cfg.linear.project, key), ...wsArgs(cfg)]);
    if (!r.ok) return { failure: r };
    const hit = issuesOf(r.result).find((i) => parseTitle(i.title, cfg.linear.project)?.key === key);
    return { identifier: hit?.identifier ?? null };
  };
  const first = find();
  if (first.failure || first.identifier) return first;
  const release = acquireLock(root);
  if (!release) return first;
  try {
    const sync = runSync({ root, only: key });
    return sync.ok && !sync.skipped ? find() : first;
  } finally {
    release();
  }
}

// Read-back for verbs that cannot be replayed by write id: did the change land? → true | false | null
const landedWhen = (identifier, ws, pred) => () => {
  const r = orca(["linear", "issue", identifier, ...ws]);
  return r.ok ? Boolean(pred(r.result?.issue ?? {})) : null;
};

function teamLabelNames(cfg) {
  const r = orca(["linear", "team", "labels", "--team", cfg.linear.team, ...wsArgs(cfg)]);
  return r.ok ? (r.result?.labels ?? []).map((l) => String(l.name ?? "")) : null;
}

function worktreeNote(args, notes) {
  const r = orca(["worktree", "set", "--worktree", "active", ...args]);
  if (!r.ok) notes.push(`Orca workspace not updated: ${describeFailure(r)}`);
  return r.ok;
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

  const cache = readCache(root);
  cache.escalations[key] ??= { sent: {}, assigned: false };
  const sent = cache.escalations[key];
  sent.sent ??= {};
  const fp = fingerprint(key, klass, question, options);

  // ---- Linear side
  let identifier = null;
  if (enabled) {
    const found = resolveIssue(root, cfg, key);
    if (found.failure) fail(found.failure);
    else if (found.identifier) identifier = found.identifier;
    else notes.push(`no Linear issue for ${key} — run \`node scripts/orca/linear-sync.mjs sync\``);
  }

  if (identifier && !failed) {
    const ws = wsArgs(cfg);
    const label = cfg.linear.needsYouLabel;
    if (f.resolve) {
      if (f["dry-run"]) done.push(`would clear label/assignment on ${identifier}`);
      else {
        const labels = label ? teamLabelNames(cfg) : null;
        if (label && labels && resolveName(labels, label)) {
          const real = resolveName(labels, label);
          const r = orcaWrite(["linear", "label", "remove", identifier, "--label", real, ...ws], { landed: landedWhen(identifier, ws, (i) => !(i.labels ?? []).some((l) => l.name === real)) });
          if (r.ok) done.push(`removed label ${label}`);
          else fail(r);
        }
        if (sent.assigned) {
          const r = orcaWrite(["linear", "assignee", "clear", identifier, ...ws], { landed: landedWhen(identifier, ws, (i) => !i.assignee) });
          if (r.ok) {
            sent.assigned = false;
            done.push("cleared assignee");
          } else fail(r);
        }
        sent.sent = {};
      }
    } else if (sent.sent[fp]) {
      done.push(`already escalated (${identifier}) — nothing re-sent`);
    } else if (f["dry-run"]) {
      done.push(`would comment on ${identifier}, label ${label}, assign to me`);
    } else {
      if (cfg.notify.linearComment) {
        const body = commentBody({ key, project: cfg.linear.project, klass, question, options, fp });
        const landed = () => {
          const r = orca(["linear", "issue", identifier, "--comments", ...ws]);
          return r.ok ? (r.result?.comments ?? []).some((c) => String(c.body ?? "").includes(`(escalation ${fp})`)) : null;
        };
        const r = orcaWrite(["linear", "comment", "add", identifier, "--body-file", "-", ...ws], { input: body, landed });
        if (r.ok) {
          sent.sent[fp] = new Date().toISOString();
          done.push(`commented on ${identifier}`);
        } else fail(r);
      } else sent.sent[fp] = new Date().toISOString();
      if (!failed && label) {
        const labels = teamLabelNames(cfg);
        const real = labels ? resolveName(labels, label) : null;
        if (real) {
          const r = orcaWrite(["linear", "label", "add", identifier, "--label", real, ...ws], { landed: landedWhen(identifier, ws, (i) => (i.labels ?? []).some((l) => l.name === real)) });
          if (r.ok) done.push(`labelled ${real}`);
          else fail(r);
        } else if (labels) notes.push(`Linear label "${label}" does not exist in team ${cfg.linear.team} — create it in Linear (Team settings → Labels) to filter on questions for you`);
      }
      if (!failed) {
        const r = orcaWrite(["linear", "assignee", "set", identifier, "--me", ...ws], { landed: landedWhen(identifier, ws, (i) => i.assignee) });
        if (r.ok) {
          sent.assigned = true;
          done.push("assigned to you");
        } else fail(r);
      }
    }
  }

  // ---- Orca side (independent of Linear: works with linear.team blank)
  if (cfg.notify.orcaUnread && !f["dry-run"]) {
    const ref = identifier ? ` (${identifier})` : "";
    const ok = f.resolve
      ? worktreeNote(["--read", "--comment", ""], notes)
      : worktreeNote(["--unread", "--comment", `needs you: ${key} ${klass} question${ref}`], notes);
    if (ok) done.push(f.resolve ? "workspace marked read" : "workspace marked unread");
  }

  if (!f["dry-run"]) {
    try {
      const fresh = readCache(root); // a sync may have written meanwhile — only our entry is ours
      fresh.escalations[key] = sent;
      writeCache(root, fresh);
    } catch {
      // the cache is an optimisation
    }
  }

  if (f.json) console.log(JSON.stringify({ ok: !failed, sprint: key, identifier, fingerprint: fp, done, notes }, null, 2));
  else {
    for (const d of done) console.log(`escalate: ${key}: ${d}`);
    for (const n of notes) console.error(`escalate: ${safe(n, 300)}`);
  }
  process.exit(strict && failed ? 1 : 0);
}

const here = fileURLToPath(import.meta.url);
if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === pathToFileURL(realpathSync(here)).href) main();
