// `wave.mjs status` — one screen a fresh session can read to resume a wave cold. Read-only.
// It reads what the protocol says is authoritative after a compaction: the sprint files'
// `wave:` fields and folders on main, git (worktrees, land-* branches, the lock), and the wave's
// ledger directory. It does not trust recollection, and writes nothing.
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { CLI, isTrain, ledgerDir, liveWaves, newOut, pickWave, planField, preWaveSha, readProgress, root, script, sprintsOf, worktreeOf, baseName } from "./core.mjs";
import { integrations } from "./land.mjs";

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function runResult(wave, id) {
  const f = join(ledgerDir(wave), `${id}-result.json`);
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;
}

/** One member's state: what the ledger says, checked against what git and the folders say. */
export function memberState(s, prog) {
  if (s.state === "done") return "landed";
  if (s.state === "backlog") return "reserved (not started)";
  const status = prog.get(s.sprint)?.status || "running?";
  return worktreeOf(baseName(s)) ? status : `${status} (worktree missing)`;
}

function nextCommand(wave, ctx) {
  if (ctx.ints.some((i) => i.state === "paused")) return `${CLI} land --finish --wave ${wave}   (the land pause is open: apply the semantic docs first)`;
  if (ctx.ints.some((i) => i.state === "pending")) return `${CLI} land --wave ${wave}   (a batch is assembled; this resumes it)`;
  if (ctx.planWt) return `Step 2 (planning) is in flight in ${ctx.planWt}: plan-flow, then ${CLI} plan-record <result.json>, then 2c-2f, then ${CLI} start --wave ${wave}`;
  if (ctx.states.some((x) => x.state === "reserved (not started)")) return `${CLI} start --wave ${wave}`;
  const ready = ctx.states.filter((x) => x.state === "READY_TO_LAND");
  if (ready.length) return `${CLI} land --wave ${wave}   (${ready.map((x) => x.id).join(", ")})`;
  const parked = ctx.states.filter((x) => x.state.startsWith("PARKED"));
  if (parked.length) return `put the question${parked.length > 1 ? "s" : ""} below to the user, then ${CLI} relaunch ${parked[0].id} --resume "<answer>"`;
  const stuck = ctx.states.filter((x) => /^(NEEDS_CLAIM|PLAN_GAP|DIED)/.test(x.state));
  if (stuck.length) return `${stuck.map((x) => `${x.id} ${x.state}`).join(", ")}: see its ${CLI} record output / ${ledgerDir(wave)}/<S-NNN>-result.json`;
  if (ctx.states.some((x) => x.state.startsWith("running"))) return `wait for the sprint-flow runs; as each returns: ${CLI} record <result.json>`;
  return `${CLI} close --wave ${wave}`;
}

function waveStatus(out, wave) {
  const train = isTrain(wave);
  const prog = readProgress(wave);
  const roster = sprintsOf(wave);
  const ints = integrations(wave);
  const planWt = worktreeOf(`wave-${wave}-plan`);
  const states = roster.map((s) => ({ id: s.sprint, state: memberState(s, prog), tier: s.tier ?? "standard" }));
  out.lines.push(`${wave}${train ? " (train)" : ""}  autonomy ${planField(wave, "autonomy") ?? "?"}  push ${planField(wave, "push_policy") ?? "?"}  pre_wave_sha ${(preWaveSha(wave) ?? "?").slice(0, 10)}`);
  for (const x of states) out.lines.push(`  ${x.id}  ${x.state}  tier ${x.tier}${prog.get(x.id)?.runs ? `  runs ${prog.get(x.id).runs}` : ""}`);
  for (const i of ints) out.lines.push(`  ${i.branch}: ${i.state} (${i.members.join(", ") || "no members"})`);
  const lock = script("lock.sh", ["status"]).out.split("\n").find((l) => l.startsWith("LABEL="));
  if (lock) out.lines.push(`  lock held: ${lock.slice(6)}`);
  const waiting = states.filter((x) => x.state.startsWith("PARKED"));
  out.lines.push(waiting.length ? "waiting on the user:" : "waiting on the user: nothing");
  for (const x of waiting) {
    const q = runResult(wave, x.id)?.question;
    out.lines.push(`  ${x.id}${q?.from ? ` [${q.from}${q.kind ? `/${q.kind}` : ""}]` : ""}: ${clip(q?.question ?? "(no question saved — record the run's return)", 160)}`);
  }
  out.data = { wave, train, members: states, integrations: ints.map((i) => ({ branch: i.branch, state: i.state, members: i.members })), planning_worktree: planWt, waiting: waiting.map((x) => x.id) };
  out.next = train ? "a train: follow docs/sprints/orchestration/train.md from the ledger's train-progress.md" : nextCommand(wave, { ints, planWt, states });
  return out;
}

export function status(_args, flags) {
  const out = newOut("status");
  const live = flags.wave ? [pickWave(flags)] : liveWaves();
  if (!live.length) {
    out.lines.push(`no active wave in ${root()}`);
    out.next = `${CLI} open   (proposes the roster)`;
    return out;
  }
  if (live.length > 1) {
    out.lines.push(`${live.length} waves are active: ${live.join(", ")}`);
    out.next = `${CLI} status --wave <one of them>`;
    return out;
  }
  out.wave = live[0];
  return waveStatus(out, live[0]);
}
