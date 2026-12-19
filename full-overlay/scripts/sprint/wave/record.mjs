// `wave.mjs record <result.json>` and `wave.mjs relaunch S-NNN` — Step 4 of the wave protocol (orchestration/run-returns.md),
// "What a run returns" and the Durable progress ledger.
//
//   record    reads a finished sprint-flow run's return (shape: .claude/workflows/sprint-flow.js,
//             "Returns { sprint, status, tier, … }"), writes W-<id>/S-NNN-result.json and
//             W-<id>/S-NNN-review.md (the run's outcome line, its review_record verbatim, every
//             finding with its disposition), sets the sprint's line in wave-progress.md, and stamps
//             the `wait` mark when the run returned parked. It never acts on the status: what to do
//             about PARKED, NEEDS_CLAIM, PLAN_GAP and DIED is the orchestrator's (and the user's).
//   relaunch  prints the args block for re-launching a sprint's run (sprint.tier = the tier the
//             last run returned, assignedTier, attempt = run count + 1, resume), sets the line back
//             to running and stamps the `resume` mark.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLI, Usage, baseName, execSteps, flowArgs, ledgerDir, newOut, patchProgress, pickWave, readProgress, resumeCommand, root, script, sprintById } from "./core.mjs";

const STATUSES = ["READY_TO_LAND", "PARKED", "NEEDS_CLAIM", "PLAN_GAP", "DIED"];

/** A run's return, bare or wrapped by whatever saved it ({result}, {output}, {return}, or a JSON string). */
export function parseResult(text) {
  let v = JSON.parse(text);
  for (let i = 0; i < 4 && v && !v.status; i++) {
    const inner = v.result ?? v.output ?? v.return ?? v.value;
    v = typeof inner === "string" ? JSON.parse(inner) : (inner ?? v);
  }
  if (!(v && /^S-\d+$/.test(v.sprint ?? "") && STATUSES.includes(v.status))) {
    throw new Usage(`not a sprint-flow return: expected an object with sprint (S-NNN) and status (${STATUSES.join(" | ")})`);
  }
  return v;
}

const num = (v) => (Number.isFinite(v) ? v : 0);

export function reviewFile(r) {
  const c = r.review?.counts ?? {};
  const out = [`# ${r.sprint} — run result: ${r.status}`, "", `recorded: ${new Date().toISOString()}`, `status: ${r.status}`, `tier: ${r.tier} (assigned ${r.tier_assigned})`, `outcome: ${r.outcome ?? ""}`, ""];
  out.push("## review_record", "", ...((r.review_record ?? []).length ? r.review_record : ["— pending: independent review before land"]), "");
  out.push("## findings", "");
  for (const f of r.review?.findings ?? []) out.push(`- ${f.id} ${f.severity} (${f.lens}) ${f.location} → ${f.disposition}${f.detail ? `: ${f.detail}` : ""}`);
  if (!(r.review?.findings ?? []).length) out.push("- none");
  out.push("", `counts: raised ${num(c.raised)}, confirmed ${num(c.confirmed)}, fixed ${num(c.fixed)}, refuted ${num(c.refuted)}, overturned ${num(c.overturned)}, noted ${num(c.noted)}, open ${num(c.open)}, pre-existing ${num(c.pre_existing)}`);
  if (r.question) out.push("", "## question", "", JSON.stringify(r.question, null, 2));
  return `${out.join("\n")}\n`;
}

const runsOf = (outcome) => Number(/\bruns=(\d+)/.exec(outcome ?? "")?.[1] ?? 0);

function fmtQuestion(q) {
  const lines = [`question (${[q.from && `from ${q.from}`, q.class && `class ${q.class}`, q.kind && `kind ${q.kind}`].filter(Boolean).join(", ") || "from the run"}): ${q.question}`];
  if (q.reason) lines.push(`  why it is the user's: ${q.reason}`);
  if (q.context) lines.push(`  context: ${q.context}`);
  if (q.stake) lines.push(`  stake: ${q.stake}`);
  for (const [i, o] of (q.options ?? []).entries()) lines.push(`  option ${i + 1}: ${typeof o === "string" ? o : JSON.stringify(o)}`);
  for (const k of ["recommended", "default", "referral_reason"]) if (q[k]) lines.push(`  ${k}: ${q[k]}`);
  if (q.positions) lines.push(`  positions: ${JSON.stringify(q.positions)}`);
  return lines;
}

function nextFor(r) {
  const id = r.sprint;
  switch (r.status) {
    case "READY_TO_LAND":
      return `ready to land: ${CLI} land (batches every READY_TO_LAND sprint)`;
    case "PARKED":
      return `put the question to the user (reserved: never auto-answer; run scripts/orca/escalate.mjs first when it exists), then: ${CLI} relaunch ${id} --resume "<answer>"`;
    case "NEEDS_CLAIM": {
      const paths = (r.needs_claim_paths ?? []).join(" ");
      return `claims.mjs add ${id} ${paths} --no-push (exit 2 = a real conflict: the user's call), then: ${CLI} relaunch ${id} --resume "claim granted for ${paths} — mirror the touches: addition in your branch copy and proceed"`;
    }
    case "PLAN_GAP":
      return `Failure handling → PLAN_GAP: ${r.plan_gap ?? ""}`.slice(0, 300);
    default:
      return `read git -C <worktree> log; ${CLI} relaunch ${id} once, or surface it to the user`;
  }
}

function stamp(id, mark) {
  try {
    script("timings.mjs", ["stamp", id, mark]); // best effort: an unknown mark or a missing script is not an error
  } catch {
    /* never fatal */
  }
}

function summaryLines(r, runs) {
  const c = r.review?.counts ?? {};
  const v = r.review?.verified ?? {};
  const rounds = r.review?.rounds ?? Number(/fix_rounds=(\d+)/.exec(r.outcome ?? "")?.[1] ?? 0);
  const lines = [
    `${r.sprint}  status ${r.status}  tier ${r.tier} (assigned ${r.tier_assigned})  run ${runs || "?"}`,
    `fix rounds ${rounds}; escalations ${(r.escalations ?? []).length}; arbiter decisions ${(r.decisions ?? []).length}; decider ${(r.decider ?? []).length}`,
    r.review ? `findings confirmed/raised ${num(c.confirmed)}/${num(c.raised)} (fixed ${num(c.fixed)}, refuted ${num(c.refuted)}, noted ${num(c.noted)}, open ${num(c.open)}${c.pre_existing ? `, pre-existing ${c.pre_existing}` : ""}); proven by running ${num(v.ran)}, by reading ${num(v.read)}` : "no review in this return",
    `gate: ${r.gate || "—"}   close-check: ${r.close_check || "—"}`,
  ];
  if (r.concerns) lines.push(`concerns: ${r.concerns}`);
  if (r.question) lines.push(...fmtQuestion(r.question));
  return lines;
}

export function record(args, flags, argv) {
  const out = newOut("record");
  const file = args.find((a) => !/^S-\d+$/.test(a));
  if (!file) throw new Usage(`usage: ${CLI} record <result.json>`);
  if (!existsSync(file)) throw new Usage(`${file}: no such file`);
  const r = parseResult(readFileSync(file, "utf8"));
  const s = sprintById(r.sprint);
  const wave = flags.wave ?? s?.wave ?? null;
  if (!wave) throw new Usage(`${r.sprint} carries no wave reservation — pass --wave W-<id>`);
  pickWave({ wave });
  out.wave = wave;
  const dir = ledgerDir(wave);
  const runs = Math.max(runsOf(r.outcome), (readProgress(wave).get(r.sprint)?.runs ?? 0) + 0);
  const steps = [
    {
      name: `ledger files ${r.sprint}`,
      cmd: `write ${r.sprint}-result.json, ${r.sprint}-review.md in ${dir}`,
      run: () => {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, `${r.sprint}-result.json`), `${JSON.stringify(r, null, 2)}\n`);
        writeFileSync(join(dir, `${r.sprint}-review.md`), reviewFile(r));
        return { ok: true };
      },
    },
    {
      name: `progress ${r.sprint}`,
      cmd: `wave-progress.md: ${r.sprint} status=${r.status}`,
      run: () => (patchProgress(wave, r.sprint, { status: r.status, runs: runsOf(r.outcome) || runs, tier: r.tier }) ? { ok: true } : { ok: false, rc: 1, all: `${r.sprint} has no line in ${wave}'s wave-progress.md` }),
    },
  ];
  if (!execSteps(out, steps, { dry: flags["dry-run"], resume: () => resumeCommand("record", argv, wave) })) return out;
  if (r.status === "PARKED" && !flags["dry-run"]) stamp(r.sprint, "wait");
  out.lines.push(...summaryLines(r, runsOf(r.outcome)));
  out.data = { sprint: r.sprint, status: r.status, tier: r.tier, outcome: r.outcome, question: r.question ?? null, review_counts: r.review?.counts ?? null };
  out.next = nextFor(r);
  return out;
}

// ------------------------------------------------------------------ relaunch

export function relaunch(args, flags, argv) {
  const out = newOut("relaunch");
  const id = args.find((a) => /^S-\d+$/.test(a));
  if (!id) throw new Usage(`usage: ${CLI} relaunch S-NNN [--resume "<answer>" | --resume-file <path>]`);
  const s = sprintById(id);
  const wave = flags.wave ?? s?.wave;
  if (!wave) throw new Usage(`${id} carries no wave reservation — pass --wave W-<id>`);
  out.wave = wave;
  const resultFile = join(ledgerDir(wave), `${id}-result.json`);
  if (!existsSync(resultFile)) throw new Usage(`no recorded run for ${id} in ${wave} — nothing to re-launch; record its return first`);
  if (s.state !== "in-progress") throw new Usage(`${id} is ${s.state}, not in progress`);
  const prior = JSON.parse(readFileSync(resultFile, "utf8"));
  const resume = flags["resume-file"] ? readFileSync(flags["resume-file"], "utf8").trim() : flags.resume;
  if (!resume) throw new Usage('relaunch needs --resume "<the answer or failure list>" (or --resume-file <path>)');
  const prog = readProgress(wave).get(id);
  const wasRunning = prog?.status === "running";
  const attempt = Math.max(runsOf(prior.outcome), prog?.runs ?? 0) + 1;
  const wt = join(root(), ".claude/worktrees", baseName(s));
  const args2 = { ...flowArgs(wave, s, wt), resume };
  args2.sprint = { ...args2.sprint, tier: prior.tier, assignedTier: prior.tier_assigned ?? s.tier ?? "standard", attempt };
  const steps = [
    {
      name: `progress ${id}`,
      cmd: `wave-progress.md: ${id} status=running`,
      done: () => wasRunning,
      run: () => (patchProgress(wave, id, { status: "running" }) ? { ok: true } : { ok: false, rc: 1, all: `${id} has no line in wave-progress.md` }),
    },
  ];
  if (!execSteps(out, steps, { dry: flags["dry-run"], resume: () => resumeCommand("relaunch", argv, wave) })) return out;
  if (!(wasRunning || flags["dry-run"])) stamp(id, "resume");
  out.lines.push(`${id}: re-launch #${attempt} (last run returned ${prior.status} at tier ${prior.tier}; assigned ${prior.tier_assigned})`, "sprint-flow args (add routing = the parsed scripts/sprint/routing.json):", `  ${JSON.stringify(args2)}`);
  out.data = { sprint: id, attempt, args: args2 };
  out.next = `launch that run; when it returns: ${CLI} record <result.json>`;
  return out;
}
