// Where does sprint time go? Aggregates the `timings:` line of every done sprint.
import { readFileSync } from "node:fs";
import { listSprintFiles } from "../paths.mjs";
import { parseTimings } from "./fold.mjs";

const PHASES = ["execute", "close", "review_fix", "review", "land"];

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
};
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

export function collect(root) {
  const done = listSprintFiles(root).filter((s) => s.state === "done");
  const timed = done.flatMap((s) => {
    const t = parseTimings(readFileSync(s.file, "utf8"));
    return t ? [{ id: s.id, ...t }] : [];
  });
  return { done: done.length, timed };
}

function phaseRows(timed, wall) {
  return PHASES.flatMap((name) => {
    const values = timed.map((t) => t.phases[name]).filter((v) => typeof v === "number");
    if (values.length === 0) return [];
    const total = sum(values);
    return [{ phase: name, sprints: values.length, total_s: total, median_s: median(values), share: wall ? total / wall : 0 }];
  });
}

export function summarizeAll({ done, timed }) {
  const wall = sum(timed.map((t) => t.wall_s));
  const rounds = timed.map((t) => t.fix_rounds ?? 0);
  const gate = { runs: 0, s: 0, full: 0, scoped: 0, reduced: 0 };
  for (const t of timed) for (const k of Object.keys(gate)) gate[k] += t.gate?.[k] ?? 0;
  const waiting = timed.map((t) => t.waiting_s ?? 0);
  return {
    done_sprints: done,
    with_timings: timed.length,
    wall_s: wall,
    waiting: { sprints: waiting.filter((w) => w > 0).length, total_s: sum(waiting), share: wall ? sum(waiting) / wall : 0 },
    phases: phaseRows(timed, wall),
    fix_rounds: { total: sum(rounds), median: timed.length ? median(rounds) : 0, max: Math.max(0, ...rounds) },
    gate: { ...gate, share_of_wall: wall ? gate.s / wall : 0 },
  };
}

const fmt = (s) => (s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}m` : `${(s / 3600).toFixed(1)}h`);
const pct = (x) => `${Math.round(x * 100)}%`;

export function render(r) {
  if (r.with_timings === 0) return [`no done sprint carries timings yet (${r.done_sprints} done) — they appear on sprints started after v1.28.0`, "SUMMARY timings: 0 sprint(s) with timings"].join("\n");
  const lines = [`${r.with_timings} of ${r.done_sprints} done sprints carry timings; wall time ${fmt(r.wall_s)} in total`, "phase        sprints   total  median  share"];
  for (const p of r.phases) lines.push(`${p.phase.padEnd(12)} ${String(p.sprints).padStart(7)} ${fmt(p.total_s).padStart(7)} ${fmt(p.median_s).padStart(7)} ${pct(p.share).padStart(6)}`);
  if (r.waiting?.total_s > 0) lines.push(`waiting (parked, not in the phases above): ${fmt(r.waiting.total_s)} over ${r.waiting.sprints} sprint(s) = ${pct(r.waiting.share)} of wall time`);
  lines.push(`fix rounds: ${r.fix_rounds.total} in total, median ${r.fix_rounds.median}, max ${r.fix_rounds.max} per sprint`);
  lines.push(`of which gate: ${r.gate.runs} run(s) (${r.gate.full} full, ${r.gate.scoped} scoped, ${r.gate.reduced} reduced), ${fmt(r.gate.s)} = ${pct(r.gate.share_of_wall)} of wall time`);
  lines.push(`SUMMARY timings: ${r.with_timings} sprint(s) with timings, ${r.done_sprints - r.with_timings} without`);
  return lines.join("\n");
}
