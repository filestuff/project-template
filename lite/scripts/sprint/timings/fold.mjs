// Turns a sprint's stamps into the phase summary written into its sprint file.
//
// Marks (who stamps them): start (start.sh, or the lite /sprint start step) · execute, close,
// fix (the DONE gate, when it accepts an executor stage) · land (assemble-train.sh /
// merge-sprint.sh) · done (merge-sprint.sh finish, or the lite /sprint done step) · and gate
// events from gate.sh, which carry their own duration.
//
// A phase is the stretch BETWEEN two consecutive marks, named for the work that ended at the
// later one. Phases therefore tile the wall time exactly; gate time is reported separately
// because it happens inside them.
import { readFileSync, writeFileSync } from "node:fs";

const FRONTMATTER = /^---\n([\s\S]*?)\n---/;
const TIMINGS_LINE = /^timings:.*$/m;

function phaseFor(prev, mark) {
  if (mark === "execute" || mark === "close") return mark;
  if (mark === "fix") return "review_fix";
  if (prev === "start") return "execute";
  return mark === "done" && prev === "land" ? "land" : "review";
}

const seconds = (a, b) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 1000));

// `land` and `done` count once: a re-run prepare or finish must not start a second phase.
function firstOnly(events) {
  const seen = new Set();
  return events.filter((e) => {
    if (e.mark !== "land" && e.mark !== "done") return true;
    if (seen.has(e.mark)) return false;
    seen.add(e.mark);
    return true;
  });
}

// Marks since the last `start`, in time order.
function marksOf(events) {
  const from = events.map((e) => e.mark).lastIndexOf("start");
  const marks = events
    .slice(Math.max(from, 0))
    .filter((e) => e.mark !== "gate" && !Number.isNaN(Date.parse(e.at)))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return firstOnly(marks);
}

function gateStats(events, since) {
  const runs = events.filter((e) => e.mark === "gate" && e.at >= since);
  const stats = { runs: runs.length, s: 0, full: 0, scoped: 0, reduced: 0 };
  for (const g of runs) {
    stats.s += Number(g.s) || 0;
    if (g.kind in stats) stats[g.kind]++;
  }
  return stats;
}

// null when fewer than two marks exist — one point in time is not a duration.
export function summarize(events) {
  const marks = marksOf(events);
  if (marks.length < 2) return null;
  const phases = {};
  let fixRounds = 0;
  for (let i = 1; i < marks.length; i++) {
    const name = phaseFor(marks[i - 1].mark, marks[i].mark);
    phases[name] = (phases[name] ?? 0) + seconds(marks[i - 1].at, marks[i].at);
    if (marks[i].mark === "fix") fixRounds++;
  }
  const first = marks[0].at;
  const last = marks.at(-1).at;
  return { v: 1, start: first, end: last, wall_s: seconds(first, last), phases, fix_rounds: fixRounds, gate: gateStats(events, first) };
}

export function parseTimings(text) {
  const block = FRONTMATTER.exec(text);
  const line = block && TIMINGS_LINE.exec(block[1]);
  if (!line) return null;
  try {
    const value = JSON.parse(line[0].slice("timings:".length).trim());
    return value && typeof value === "object" && value.phases ? value : null;
  } catch {
    return null; // a hand-edited or foreign value is "no timings", never an error
  }
}

// One frontmatter line, replaced in place or added before the closing `---`.
export function writeTimings(file, summary) {
  const text = readFileSync(file, "utf8");
  const block = FRONTMATTER.exec(text);
  if (!block) return false;
  const line = `timings: ${JSON.stringify(summary)}`;
  const body = TIMINGS_LINE.test(block[1]) ? block[1].replace(TIMINGS_LINE, () => line) : `${block[1]}\n${line}`;
  writeFileSync(file, text.replace(FRONTMATTER, () => `---\n${body}\n---`));
  return true;
}
