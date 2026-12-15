// What the gate proved, and for which exact content. A passing UNSCOPED gate is recorded
// against the git tree of the working directory it ran in (tracked + untracked, ignoring what
// .gitignore ignores). Landing asks whether the branch tip's tree has such a record — so the
// full gate runs once on exactly what lands, and a merge, an amend or a stray edit made after
// the run changes the tree and demands a fresh run.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../quality/changes.mjs";

const MAX_AGE_MS = 30 * 86_400_000;
const recordsDir = (root) => join(git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim(), "sprint-gate");

// The tree of the working directory as it is now, computed in a throwaway index.
export function workingTreeId(root) {
  const real = git(root, ["rev-parse", "--path-format=absolute", "--git-path", "index"]).trim();
  const dir = mkdtempSync(join(tmpdir(), "gate-index-"));
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, "index") };
  try {
    if (existsSync(real)) copyFileSync(real, env.GIT_INDEX_FILE);
    execFileSync("git", ["add", "-A"], { cwd: root, env, stdio: "ignore" });
    return execFileSync("git", ["write-tree"], { cwd: root, env, encoding: "utf8" }).trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const treeOf = (root, rev) => git(root, ["rev-parse", `${rev}^{tree}`]).trim();

export function writeRecord(root, tree, kind) {
  const dir = recordsDir(root);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, tree), `${JSON.stringify({ kind, at: new Date().toISOString() })}\n`);
  const cutoff = Date.now() - MAX_AGE_MS;
  for (const name of readdirSync(dir)) if (statSync(join(dir, name)).mtimeMs < cutoff) rmSync(join(dir, name), { force: true });
}

export const hasRecord = (root, tree) => existsSync(join(recordsDir(root), tree));

// { id -> Set(files) } from the `S-NNN:` commits on base..branch. A branch carries its
// members' own commits however it was assembled (one sprint, a batch merge, a train), so
// attribution needs no roster and no per-sprint branch.
function filesBySprint(root, base, branch) {
  const log = git(root, ["log", "--no-merges", "--name-only", "--format=%x01%s", `${base}..${branch}`]);
  const byId = new Map();
  for (const block of log.split("\x01").slice(1)) {
    const [subject, ...names] = block.split("\n");
    const id = /^(S-\d+):/.exec(subject)?.[1];
    if (!id) continue;
    const set = byId.get(id) ?? new Set();
    for (const n of names) if (n.trim()) set.add(n.trim());
    byId.set(id, set);
  }
  return byId;
}

// Which sprints' commits touch files the failure output names? [{ id, files[] }], most first.
export function implicate(root, base, branch, output) {
  return [...filesBySprint(root, base, branch)]
    .map(([id, set]) => ({ id, files: [...set].filter((f) => output.includes(f)) }))
    .filter((s) => s.files.length > 0)
    .sort((a, b) => b.files.length - a.files.length);
}
