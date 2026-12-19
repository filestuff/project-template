// Turns a sprint's stamps into the phase summary written into its sprint file.
//
// Marks (who stamps them): start (start.sh, or the lite /sprint start step) · execute, close,
// fix (the DONE gate, when it accepts an executor stage) · land (assemble-train.sh /
// merge-sprint.sh) · done (merge-sprint.sh finish, or the lite /sprint done step) · and gate
// events from gate.sh, which carry their own duration.
//
// A phase is the stretch BETWEEN two consecutive marks, named for the work that ended at the
// later one. Phases therefore tile the working time exactly; gate time is reported separately
// because it happens inside them.
//
// `wait` and `resume` are not phase marks. A sprint that is parked (a question for the user, an
// overnight pause, a quota stop) stamps `wait`, and `resume` when work picks up. The stretch
// between them is `waiting_s`, taken OUT of whichever phase it fell in, so a parked sprint no
// longer inflates its review phase. wall_s stays the whole elapsed time, so
// phases + waiting_s = wall_s. A `wait` with no `resume` ends at the next phase mark (the work
// moving on is the resume). Lines folded before v1.33.0 have no waiting_s and read as zero.
import { readFileSync, writeFileSync } from "node:fs";

const FRONTMATTER = /^---\n([\s\S]*?)\n---/;
const TIMINGS_LINE = /^timings:.*$/m;

function phaseFor(prev, mark) {
  if (mark === "execute" || mark === "close") return mark;
  if (mark === "fix") return "review_fix";
  if (prev === "start") return "execute";
  return mark === "done" && prev === "land" ? "land" : "review";
}

const PARK_MARKS = new Set(["wait", "resume"]);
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

// Marks since the last `start`, in time order (wait/resume included).
function marksOf(events) {
  const from = events.map((e) => e.mark).lastIndexOf("start");
  const marks = events
    .slice(Math.max(from, 0))
    .filter((e) => e.mark !== "gate" && !Number.isNaN(Date.parse(e.at)))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return firstOnly(marks);
}

// [startMs, endMs] spans spent parked. A second `wait` while already parked and a `resume`
// with no `wait` are ignored; a span still open at the next phase mark ends there.
function parkedSpans(marks) {
  const spans = [];
  let open = null;
  for (const m of marks) {
    const t = Date.parse(m.at);
    if (m.mark === "wait") open ??= t;
    else if (open !== null && (m.mark === "resume" || !PARK_MARKS.has(m.mark))) {
      spans.push([open, t]);
      open = null;
    }
  }
  return spans;
}

const overlapMs = (a, b, spans) => spans.reduce((sum, [from, to]) => sum + Math.max(0, Math.min(b, to) - Math.max(a, from)), 0);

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
  const all = marksOf(events);
  const marks = all.filter((e) => !PARK_MARKS.has(e.mark));
  if (marks.length < 2) return null;
  const parked = parkedSpans(all);
  const phases = {};
  let fixRounds = 0;
  let waitingMs = 0;
  for (let i = 1; i < marks.length; i++) {
    const name = phaseFor(marks[i - 1].mark, marks[i].mark);
    const from = Date.parse(marks[i - 1].at);
    const to = Date.parse(marks[i].at);
    const waited = overlapMs(from, to, parked);
    waitingMs += waited;
    phases[name] = (phases[name] ?? 0) + Math.max(0, Math.round((to - from - waited) / 1000));
    if (marks[i].mark === "fix") fixRounds++;
  }
  const first = marks[0].at;
  const last = marks.at(-1).at;
  const summary = { v: 1, start: first, end: last, wall_s: seconds(first, last), phases, fix_rounds: fixRounds, gate: gateStats(events, first) };
  if (waitingMs > 0) summary.waiting_s = Math.round(waitingMs / 1000);
  return summary;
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
