// Where phase stamps live, and who a stamp belongs to.
//
// A stamp is one JSON line appended to <git-common-dir>/sprint-timings/S-NNN.jsonl. That is
// OUTSIDE the tracked tree on purpose: parallel sprint worktrees all see the same file (they
// share the common dir), nothing is ever staged or committed from a branch, so two sprints
// stamping at once cannot conflict with each other, with a batch merge, or with the generated
// Done ledger. The durable copy is written once, on main, at land (fold.mjs).
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { listSprintFiles } from "../paths.mjs";

const DIR_NAME = "sprint-timings";
const MAX_AGE_MS = 30 * 86_400_000;

const git = (cwd, args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

export const storeDir = (cwd) => join(git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]), DIR_NAME);
const fileFor = (cwd, id) => join(storeDir(cwd), `${id}.jsonl`);

function pruneOld(dir) {
  const cutoff = Date.now() - MAX_AGE_MS;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).mtimeMs < cutoff) rmSync(path, { force: true });
  }
}

export function appendEvent(cwd, id, event) {
  const dir = storeDir(cwd);
  mkdirSync(dir, { recursive: true });
  appendFileSync(fileFor(cwd, id), `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
  pruneOld(dir);
}

export function readEvents(cwd, id) {
  const file = fileFor(cwd, id);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .flatMap((line) => {
      try {
        return line.trim() ? [JSON.parse(line)] : [];
      } catch {
        return []; // a torn line from a crashed write
      }
    });
}

export const clearEvents = (cwd, id) => rmSync(fileFor(cwd, id), { force: true });

// The sprint this checkout is working on: its branch name (S-NNN-…), else the one sprint
// in docs/sprints/in-progress/ (a lite checkout runs one at a time). null = cannot tell.
export function currentSprintId(cwd) {
  const branch = git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const named = /^(S-\d+)(?:-|$)/.exec(branch);
  if (named) return named[1];
  const open = listSprintFiles(git(cwd, ["rev-parse", "--show-toplevel"])).filter((s) => s.state === "in-progress");
  return open.length === 1 ? open[0].id : null;
}
