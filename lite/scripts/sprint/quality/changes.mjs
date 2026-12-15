// The change set behind quality-check.mjs: which code files changed, what each looked like
// BASE (before) and NEW (after), and which lines were added. All git, all read-only.
//
//   staged   BASE = HEAD            NEW = the index        (the pre-commit hook)
//   base     BASE = merge-base(ref) NEW = the working tree (the gate on a sprint branch)
//   all      no BASE                NEW = every tracked file in the working tree (diagnostics)
//
// A change is { path, oldPath, status: "A" | "M" | "R" }; oldPath is set for a rename git
// detected, so a renamed file is compared with itself and not treated as brand new.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const MAX_BUFFER = 512 * 1024 * 1024;
const REGULAR_FILE_MODES = new Set(["100644", "100755"]);

export class GitError extends Error {}

export function git(root, args, { allowFail = false } = {}) {
  try {
    return execFileSync("git", ["-c", "core.quotepath=false", ...args], { cwd: root, encoding: "utf8", maxBuffer: MAX_BUFFER, stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    if (allowFail) return null;
    throw new GitError(`git ${args.join(" ")}: ${String(e.stderr ?? e.message).trim()}`);
  }
}

export function repoRoot(cwd) {
  return git(cwd, ["rev-parse", "--show-toplevel"]).trim();
}

const refExists = (root, ref) => git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { allowFail: true }) !== null;

// "auto" is what gate.sh passes: the main branch when it exists and we are not on it, else HEAD.
export function resolveBaseRef(root, requested) {
  if (requested !== "auto") return requested;
  const main = process.env.SPRINT_MAIN_BRANCH || "main";
  const current = git(root, ["rev-parse", "--abbrev-ref", "HEAD"], { allowFail: true })?.trim();
  if (current === main) return "HEAD";
  return [main, `origin/${main}`].find((ref) => refExists(root, ref)) ?? "HEAD";
}

export function mergeBase(root, ref) {
  const out = git(root, ["merge-base", ref, "HEAD"], { allowFail: true });
  if (out === null) throw new GitError(`cannot find a merge-base between ${ref} and HEAD`);
  return out.trim();
}

// One record of `git diff --raw -z -M` is ":oldmode newmode oldsha newsha STATUS", then the path, then a second path for a rename or copy.
function readRawRecord(parts, at) {
  const [, newMode, , , status] = parts[at].split(" ");
  const letter = status[0];
  const twoPaths = letter === "R" || letter === "C";
  const paths = parts.slice(at + 1, at + (twoPaths ? 3 : 2));
  const next = at + 1 + paths.length;
  if (letter === "D" || !REGULAR_FILE_MODES.has(newMode)) return { change: null, next };
  const renamed = letter === "R";
  const change = { path: paths.at(-1), oldPath: renamed ? paths[0] : null, status: renamed ? "R" : letter === "A" ? "A" : "M" };
  return { change, next };
}

function parseRaw(output) {
  const parts = output.split("\0");
  const changes = [];
  let at = 0;
  while (at < parts.length && parts[at].startsWith(":")) {
    const { change, next } = readRawRecord(parts, at);
    if (change) changes.push(change);
    at = next;
  }
  return changes;
}

export function collectChanges(root, mode, baseRef) {
  if (mode === "all") {
    const files = git(root, ["ls-files", "-z"]).split("\0").filter(Boolean);
    return { baseCommit: null, changes: files.map((path) => ({ path, oldPath: null, status: "A" })) };
  }
  if (mode === "staged") {
    const hasHead = refExists(root, "HEAD");
    const raw = git(root, ["diff", "--cached", "--raw", "-z", "-M", ...(hasHead ? ["HEAD"] : [])]);
    return { baseCommit: hasHead ? "HEAD" : null, changes: parseRaw(raw) };
  }
  const baseCommit = mergeBase(root, baseRef);
  const tracked = parseRaw(git(root, ["diff", "--raw", "-z", "-M", baseCommit]));
  const known = new Set(tracked.map((c) => c.path));
  const untracked = git(root, ["ls-files", "--others", "--exclude-standard", "-z"]).split("\0").filter((p) => p && !known.has(p));
  return { baseCommit, changes: [...tracked, ...untracked.map((path) => ({ path, oldPath: null, status: "A" }))] };
}

const showBlob = (root, spec) => git(root, ["show", spec], { allowFail: true });

export function readBase(root, change, baseCommit) {
  if (change.status === "A" || baseCommit === null) return null;
  return showBlob(root, `${baseCommit}:${change.oldPath ?? change.path}`);
}

export function readNew(root, change, mode) {
  if (mode === "staged") return showBlob(root, `:${change.path}`);
  try {
    return readFileSync(join(root, change.path), "utf8");
  } catch {
    return null;
  }
}

// Adds each hunk's new-side line numbers to the file's Set, reading `git diff -U0` output.
function collectHunks(diff, added) {
  let current = null;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      const name = line.slice(4).replace(/\t.*$/, "");
      current = name === "/dev/null" ? null : name.replace(/^b\//, "");
      if (current && !added.has(current)) added.set(current, new Set());
    } else if (current && line.startsWith("@@")) {
      addHunk(added.get(current), line);
    }
  }
}

function addHunk(set, header) {
  const m = /\+(\d+)(?:,(\d+))?/.exec(header);
  if (!(m && set)) return;
  const first = Number(m[1]);
  for (let n = first; n < first + Number(m[2] ?? 1); n++) set.add(n);
}

// path -> Set of added line numbers in NEW. `null` for a path means every line is new.
export function addedLines(root, mode, baseCommit, changes) {
  if (mode === "all") return new Map(changes.map((c) => [c.path, null]));
  const added = new Map(changes.filter((c) => c.status === "A").map((c) => [c.path, null]));
  if (changes.every((c) => c.status === "A")) return added;
  const args = ["diff", ...(mode === "staged" ? ["--cached"] : []), "-U0", "-M", "--no-color", ...(baseCommit ? [baseCommit] : [])];
  collectHunks(git(root, args), added);
  return added;
}

export function writeTree(dir, files) {
  for (const [path, content] of files) {
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}
