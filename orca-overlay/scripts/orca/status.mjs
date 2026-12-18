#!/usr/bin/env node
// The sidebar status line: one short line about this repo's board, written into the Orca
// workspace's comment so every repo's state is readable in Orca's sidebar without opening its
// session. The line is DERIVED, never authored (no text argument): from the primary checkout's
// board and the pending questions in the gitignored cache, in this priority —
//   needs you: S-12 (reserved)          a question is waiting (escalate.mjs recorded it)
//   building S-14 <name>                sprints in docs/sprints/in-progress/ (several: S-14, S-15 (+2))
//   idle · last landed S-13: <summary>  nothing in flight; the newest landed sprint's `summary:`
// joined with " · " and capped at ~120 characters.
//
//   status.mjs [--dry-run] [--json] [--quiet] [--strict]
//       --dry-run  print the line it would set, touch nothing
//       --quiet    say nothing on success (what the PostToolUse hook passes)
//
// The target is the primary checkout's workspace (`path:<primary>`, as register.mjs resolves
// it), falling back to `active` when Orca does not know that path. escalate.mjs calls
// refreshStatus() so there is one writer of the comment. `notify.statusLine` (default true)
// switches the comment off; `notify.orcaUnread` governs the unread dot.
//
// Best-effort like everything in scripts/orca/: no `orca`, Orca not running or a failed call →
// ONE line on stderr and exit 0 (--strict exits 1). Exit 2 = usage error. Needs no Linear.
import { realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readLanded, readOpenSprints } from "./linear-sync.mjs";
import { describeFailure, loadConfig, orca, parseFlags, pendingEscalations, readCache, rootDir, safe } from "./orca-lib.mjs";

export const LINE_MAX = 120;
const NAME_MAX = 40;
const SUMMARY_MAX = 70;

const list = (keys, shown) => `${keys.slice(0, shown).join(", ")}${keys.length > shown ? ` (+${keys.length - shown})` : ""}`;

// → the line (a string, never empty). Reads files only; a board it cannot read is just "idle".
export function statusLine(root) {
  const segments = [];
  const pending = pendingEscalations(readCache(root));
  if (pending.length) segments.push(`needs you: ${list(pending.map((p) => `${p.key} (${p.class})`), 2)}`);

  let building = [];
  try {
    building = readOpenSprints(root, [], ["in-progress"]).sort((a, b) => a.num - b.num);
  } catch {
    // an unreadable board is not worth a failure
  }
  if (building.length === 1) segments.push(`building ${building[0].key}${building[0].name ? ` ${safe(building[0].name, NAME_MAX)}` : ""}`);
  else if (building.length > 1) segments.push(`building ${list(building.map((s) => s.key), 2)}`);

  if (segments.length === 0) {
    let last = null;
    try {
      last = readLanded(root, { scan: 40 })[0] ?? null;
    } catch {
      // no landed sprint to name
    }
    segments.push(last ? `idle · last landed ${last.key}${last.summary ? `: ${safe(last.summary, SUMMARY_MAX)}` : ""}` : "idle");
  }
  return safe(segments.join(" · "), LINE_MAX);
}

// The workspace is Orca's; asking for it by path can miss when Orca knows the checkout under
// another name, so a miss falls back to `active` (the workspace this session runs in). A host
// without Orca, or an Orca that is not running, is not a reason to ask twice.
const GIVE_UP = new Set(["orca_missing", "runtime_unavailable", "timeout", "spawn_failed"]);

function setWorkspace(root, { comment, unread }) {
  let path = root;
  try {
    path = realpathSync(root);
  } catch {
    // keep the path as given
  }
  const extra = [...(comment === undefined ? [] : ["--comment", comment]), ...(unread === true ? ["--unread"] : unread === false ? ["--read"] : [])];
  const first = orca(["worktree", "set", "--worktree", `path:${path}`, ...extra]);
  if (first.ok || GIVE_UP.has(first.code)) return { ...first, selector: `path:${path}` };
  return { ...orca(["worktree", "set", "--worktree", "active", ...extra]), selector: "active" };
}

// Recompute the line and set it (and, when asked, the unread dot) in ONE `orca worktree set`.
//   unread: true | false | undefined (leave the dot alone)
// → { ok, line, skipped?: string, failure?: <orca failure>, selector? }
export function refreshStatus(root, cfg, { unread, dryRun = false } = {}) {
  const wantComment = cfg.notify.statusLine !== false;
  const wantUnread = unread !== undefined && cfg.notify.orcaUnread !== false;
  const line = wantComment || dryRun ? statusLine(root) : null;
  if (!wantComment && !wantUnread) return { ok: true, line, skipped: "notify.statusLine is false — the workspace comment is left alone" };
  if (dryRun) return { ok: true, line, dryRun: true };
  const r = setWorkspace(root, { comment: wantComment ? line : undefined, unread: wantUnread ? unread : undefined });
  return r.ok ? { ok: true, line, selector: r.selector } : { ok: false, line, failure: r };
}

function main() {
  let flags;
  try {
    flags = parseFlags(process.argv.slice(2), { bool: ["dry-run", "json", "quiet", "strict"] }).flags;
  } catch (e) {
    console.error(`status: ${e.message}\nusage: status.mjs [--dry-run] [--json] [--quiet] [--strict]`);
    process.exit(2);
  }
  const root = rootDir();
  const { cfg } = loadConfig(root);
  const res = refreshStatus(root, cfg, { dryRun: Boolean(flags["dry-run"]) });
  if (flags.json) console.log(JSON.stringify({ ok: res.ok, line: res.line, selector: res.selector ?? null, dryRun: Boolean(res.dryRun), skipped: res.skipped ?? null, error: res.failure ? describeFailure(res.failure) : null }));
  else if (!res.ok) console.error(`status: ${describeFailure(res.failure)}`);
  else if (res.skipped) {
    if (!flags.quiet) console.log(`status: ${res.skipped}`);
  } else if (res.dryRun) console.log(`status: would set "${res.line}"`);
  else if (!flags.quiet) console.log(`status: ${res.line}`);
  process.exit(flags.strict && !res.ok ? 1 : 0);
}

const here = fileURLToPath(import.meta.url);
if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === pathToFileURL(realpathSync(here)).href) main();
