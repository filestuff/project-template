#!/usr/bin/env node
// One-command registration of this repo with Orca — the first setup step of the orca tier
// (docs/sprints/ORCA.md → Setup). Idempotent: run it as often as you like.
//
//   register.mjs [--check] [--dry-run] [--json] [--strict]
//
//   1. finds this repo's PRIMARY checkout (also when run from a linked worktree);
//   2. `orca repo list`: if no registered repo has that path → `orca repo add --path <abs>`;
//   3. `orca repo set --repo path:<abs> --external-worktree-visibility show`, so the workflow's
//      own sprint worktrees (.claude/worktrees/S-NNN-…, created by git, not by Orca) appear in
//      Orca's sidebar. Skipped when the repo already shows them;
//   4. prints what it did and the repo id.
//
// --check    report only: registered? worktrees visible? — writes nothing
// --dry-run  print the `orca` commands it would run — runs none of the writes
// --json     one JSON object instead of text
// --strict   exit 1 on any failure, and — with --check or --dry-run — when a change is needed
//
// Best-effort like everything in scripts/orca/: no `orca` on PATH, or a failed call → ONE line
// on stderr and exit 0 (--strict exits 1). Exit 2 = usage error. The only writes are the two
// `orca repo` commands above; nothing in the repo is touched.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { orca, parseFlags, safe } from "./orca-lib.mjs";

function usage(msg) {
  if (msg) console.error(`register: ${msg}`);
  console.error("usage: register.mjs [--check] [--dry-run] [--json] [--strict]");
  process.exit(2);
}

let flags;
try {
  flags = parseFlags(process.argv.slice(2), { bool: ["check", "dry-run", "json", "strict", "help"] }).flags;
} catch (e) {
  usage(e.message);
}
if (flags.help) usage();
const readOnly = Boolean(flags.check || flags["dry-run"]);

// `error` = the run could not do its job (one line on stderr); otherwise the summary goes to stdout.
// The exit code is non-zero only under --strict.
function finish(message, { error = false, code = error ? 1 : 0, data } = {}) {
  if (flags.json) console.log(JSON.stringify({ ok: !error, message, ...data }));
  else if (error) console.error(`register: ${message}`);
  else console.log(`register: ${message}`);
  process.exit(flags.strict ? code : 0);
}

// The primary checkout: where this script lives, resolved through the git common dir, so a
// linked worktree (Orca's own, or a sprint worktree) registers the repo, not itself.
function primaryCheckout() {
  const here = dirname(fileURLToPath(import.meta.url));
  const common = execFileSync("git", ["-C", here, "rev-parse", "--path-format=absolute", "--git-common-dir"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  return realpathSync(resolve(common, ".."));
}

const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(String(p));
  }
};
const reposOf = (result) => (Array.isArray(result?.repos) ? result.repos : Array.isArray(result) ? result : []);
const findRepo = (repos, path) => repos.find((r) => r && typeof r.path === "string" && real(r.path) === path) ?? null;
const idOf = (r) => (r?.id ? String(r.id) : null);

function fail(r, step) {
  if (r.missing) finish("the `orca` CLI is not on PATH — skipping (install Orca, then run this again)", { error: true, data: { skipped: "orca-missing" } });
  const how = r.code === "runtime_unavailable" ? "the Orca app is not running" : `orca failed: ${r.code}${r.message ? ` — ${safe(r.message)}` : ""}`;
  finish(`${step}: ${how}`, { error: true, data: { failed: step } });
}

let primary;
try {
  primary = primaryCheckout();
} catch {
  finish("not inside a git checkout — nothing to register", { error: true });
}

const done = []; // what happened, for the summary
const listed = orca(["repo", "list"]);
if (!listed.ok) fail(listed, "repo list");
let repo = findRepo(reposOf(listed.result), primary);
const wasRegistered = repo !== null;
const addCmd = ["repo", "add", "--path", primary];
const setCmd = ["repo", "set", "--repo", `path:${primary}`, "--external-worktree-visibility", "show"];
const text = (c) => `orca ${c.join(" ")}`;

if (!repo) {
  if (readOnly) done.push(flags.check ? "not registered" : `would run: ${text(addCmd)}`);
  else {
    const added = orca(addCmd);
    if (!added.ok) fail(added, "repo add");
    repo = added.result?.repo ?? added.result ?? null;
    // Some Orca versions answer with a bare ack: read the registration back.
    if (!idOf(repo)) repo = findRepo(reposOf(orca(["repo", "list"]).result), primary) ?? repo;
    done.push(`registered with Orca (${text(addCmd)})`);
  }
} else done.push("already registered");

// Visible unless Orca says so: an older Orca that does not report the field gets the (idempotent) set.
const visibility = repo?.externalWorktreeVisibility ?? null;
const needsSet = visibility !== "show";
if (needsSet) {
  if (readOnly || !repo) done.push(flags.check ? `external worktrees: ${visibility ?? "unknown"} (not "show")` : `would run: ${text(setCmd)}`);
  else {
    const set = orca(setCmd);
    if (!set.ok) fail(set, "repo set");
    done.push(`external worktrees now shown (${text(setCmd)})`);
  }
} else done.push("external worktrees already shown");

const changeNeeded = !wasRegistered || needsSet;
const id = idOf(repo);
const data = { primary, repoId: id, registered: wasRegistered, externalWorktreeVisibility: needsSet ? (readOnly ? (visibility ?? "unknown") : "show") : "show", changed: !readOnly && changeNeeded, changeNeeded, mode: flags.check ? "check" : flags["dry-run"] ? "dry-run" : "apply" };
finish(`${primary} — ${done.join("; ")}${id ? ` [repo id ${id}]` : ""}`, { code: readOnly && changeNeeded && flags.strict ? 1 : 0, data });
