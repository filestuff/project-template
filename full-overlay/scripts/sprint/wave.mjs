// Wave driver: one command per mechanical phase of the wave protocol (docs/sprints/ORCHESTRATION.md, the run card; `wave.mjs --help`).
// Zero-dep. It sequences the lifecycle scripts and decides nothing the document leaves to judgment.
import { CLI, Usage, render } from "./wave/core.mjs";
import { close } from "./wave/close.mjs";
import { land } from "./wave/land.mjs";
import { open } from "./wave/open.mjs";
import { planRecord } from "./wave/plan-record.mjs";
import { record, relaunch } from "./wave/record.mjs";
import { start } from "./wave/start.mjs";
import { status } from "./wave/status.mjs";

const USAGE = `
Wave driver — one command per mechanical phase of the wave protocol (docs/sprints/ORCHESTRATION.md).
Zero-dep. It SEQUENCES the existing lifecycle scripts (reserve-wave.sh, start.sh,
assemble-train.sh, merge-sprint.sh, worktree-link.sh, push-main.sh, claims.mjs, close-check.mjs,
…); it has no locking, merging, claims or frontmatter logic of its own, and it never makes a
decision the document gives to the orchestrator's judgment or to the user: it stops before it,
says so, and prints the command to continue with.

  wave.mjs open                              Step 1.1: the proposal (read-only), then stop for the user
  wave.mjs open S-A S-B … --autonomy gated|interactive --push ask|auto|hold [--train] [--no-push]
                                             Steps 1.5 → 2b: reserve, ledger dir, plan routes, planning worktree
  wave.mjs plan-record <plan-flow result.json>
                                             Step 2b: stamp plan_date (and tier) on audit-certified members, reset
                                             uncertified ones, write verdicts/routes/signals to wave-plan.md, print the asks
  wave.mjs start [S-A …] [--install "<cmd>"] [--stale-ok] [--no-push]
                                             Step 3: start + worktree + link per member; P2; the sprint-flow args
  wave.mjs record <result.json>              Step 4: a run's return → ledger files, wave-progress, summary
  wave.mjs relaunch S-NNN --resume "<text>" | --resume-file <path>
                                             Step 4: the args block for re-launching a parked/failed run
  wave.mjs land [S-A …]                      Step 5.1-5.5: close-check, assemble, gate, prepare, land → the pause
  wave.mjs land --finish [--pre-existing-handled]
                                             Step 5.5-5.6: review record + outcome, finish, clean up, mark landed
  wave.mjs close [--abandon-ready]           Step 6 (mechanical part): release, remove, print the brief's inputs
  wave.mjs status                            one screen to resume a wave from a fresh session

Every subcommand takes [--wave W-<id>] (omitted: the one active wave), [--json] (the same facts as one
object) and [--dry-run] (the steps it would run, with what is already done marked; nothing is changed).
A wave is resumed from state, not from a memo: re-running a command after a partial run skips every
step that already happened. Output is at most about 30 lines.

Exit codes: 0 done · 1 a step failed (it is named, with the script's own message and the command to
resume) · 2 usage error · 3 stopped on purpose: the next step is the orchestrator's or the user's.
\`train\`: only \`open --train\` and \`status\` apply; docs/sprints/orchestration/train.md has the rest.
`;

const COMMANDS = { open, "plan-record": planRecord, start, record, relaunch, land, close, status };
const VALUE_FLAGS = new Set(["wave", "autonomy", "push", "wait", "install", "resume", "resume-file"]);
const BOOL_FLAGS = new Set(["json", "dry-run", "train", "no-push", "finish", "stale-ok", "pre-existing-handled", "abandon-ready"]);

function parseArgs(argv) {
  const flags = {};
  const args = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) args.push(a);
    else if (BOOL_FLAGS.has(a.slice(2))) flags[a.slice(2)] = true;
    else if (VALUE_FLAGS.has(a.slice(2))) {
      if (i + 1 >= argv.length) throw new Usage(`${a} needs a value`);
      flags[a.slice(2)] = argv[++i];
    } else throw new Usage(`unknown option ${a}`);
  }
  return { flags, args };
}

function main() {
  const [sub, ...argv] = process.argv.slice(2);
  if (sub === "--help" || sub === "-h") {
    console.log(USAGE.trim());
    process.exit(0);
  }
  const run = COMMANDS[sub];
  if (!run) {
    console.error(`usage: ${CLI} open|plan-record|start|record|relaunch|land|close|status … (wave.mjs --help)`);
    process.exit(sub ? 2 : 0);
  }
  try {
    const { flags, args } = parseArgs(argv);
    const { text, exit } = render(run(args, flags, argv), flags);
    console.log(text);
    process.exit(exit);
  } catch (e) {
    console.error(`wave: ${e.message}`);
    if (!(e instanceof Usage)) console.error(e.stack);
    process.exit(e instanceof Usage ? 2 : 1);
  }
}

main();
