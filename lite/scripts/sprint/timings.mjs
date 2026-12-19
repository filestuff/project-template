#!/usr/bin/env node
// Phase timings — where does a sprint's wall time go? Zero-dep; ships in both tiers.
//
//   timings.mjs stamp [S-NNN] <start|execute|close|fix|land|done>   one mark, now
//   timings.mjs stamp [S-NNN] wait|resume   the sprint is parked / picks up again (see below)
//   timings.mjs gate  [S-NNN] --kind full|scoped|reduced --seconds N [--rc N]   one gate run
//   timings.mjs fold  [S-NNN] [--file <sprint file>]   write the `timings:` line into the sprint file
//   timings.mjs reset [S-NNN]                          forget a sprint's stamps (unstart)
//   timings.mjs report [--json] [--root <repo-root>]   per-phase totals over every done sprint
//
// Stamps go to <git-common-dir>/sprint-timings/ (never into the tracked tree, so parallel
// branches cannot conflict); `fold` copies the summary into the sprint file once, on main,
// at land. S-NNN is optional: omitted, it comes from the branch name or the one in-progress
// sprint. Stamping NEVER fails a lifecycle step: any error prints one line to stderr and
// exits 0. Missing timings are never an error anywhere.
//
// wait / resume: stamp `wait` when a sprint is parked on something that is not work (a question
// for the user, an overnight pause, a quota stop) and `resume` when it picks up. The time
// between them is reported as waiting, apart from the working phases, so a sprint parked
// overnight no longer inflates its review phase. A `wait` never closed by a `resume` ends at
// the next phase mark.
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { findSprint, repoRoot } from "./paths.mjs";
import { summarize, writeTimings } from "./timings/fold.mjs";
import { collect, render, summarizeAll } from "./timings/report.mjs";
import { appendEvent, clearEvents, currentSprintId, readEvents } from "./timings/store.mjs";

const MARKS = new Set(["start", "execute", "close", "fix", "land", "done", "wait", "resume"]);
const ID = /^S-\d+$/;

function parse(argv) {
  const flags = {};
  const rest = [];
  const args = [...argv];
  while (args.length) {
    const a = args.shift();
    if (!a.startsWith("--")) rest.push(a);
    else if (a === "--json") flags.json = true;
    else flags[a.slice(2)] = args.shift();
  }
  return { flags, rest };
}

function resolveId(rest, cwd) {
  const id = rest.find((a) => ID.test(a)) ?? currentSprintId(cwd);
  if (!id) throw new Error("no sprint id given and none could be inferred from the branch or in-progress/");
  return id;
}

function stamp({ rest }, cwd) {
  const mark = rest.find((a) => MARKS.has(a));
  if (!mark) throw new Error(`stamp needs a mark: ${[...MARKS].join(" | ")}`);
  appendEvent(cwd, resolveId(rest, cwd), { mark });
}

function gate({ flags, rest }, cwd) {
  appendEvent(cwd, resolveId(rest, cwd), { mark: "gate", kind: flags.kind ?? "full", s: Number(flags.seconds) || 0, rc: Number(flags.rc) || 0 });
}

function fold({ flags, rest }, cwd) {
  const id = resolveId(rest, cwd);
  if (readEvents(cwd, id).length > 0) appendEvent(cwd, id, { mark: "done" });
  const summary = summarize(readEvents(cwd, id));
  if (!summary) return console.log(`timings: nothing recorded for ${id} — sprint file left as it is`);
  const file = flags.file ?? findSprint(repoRoot(), id)?.file;
  if (!(file && writeTimings(file, summary))) return console.log(`timings: no sprint file with frontmatter found for ${id} — not written`);
  console.log(`timings: ${id} recorded — wall ${summary.wall_s}s, ${Object.entries(summary.phases).map(([k, v]) => `${k} ${v}s`).join(", ")}${summary.waiting_s ? `, waiting ${summary.waiting_s}s` : ""}`);
}

function report({ flags }, cwd) {
  const result = summarizeAll(collect(flags.root ?? repoRoot() ?? cwd));
  console.log(flags.json ? JSON.stringify(result, null, 2) : render(result));
}

const COMMANDS = { stamp, gate, fold, report, reset: ({ rest }, cwd) => clearEvents(cwd, resolveId(rest, cwd)) };

function main() {
  const [cmd, ...argv] = process.argv.slice(2);
  const run = COMMANDS[cmd];
  if (!run) {
    console.error("usage: timings.mjs stamp|gate|fold|reset|report … (see the header)");
    process.exit(cmd ? 1 : 0);
  }
  try {
    run(parse(argv), process.cwd());
  } catch (e) {
    console.error(`timings: ${cmd} skipped — ${e.message}`);
    // report is a read-only view the user asked for; the lifecycle commands fail open.
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main();
