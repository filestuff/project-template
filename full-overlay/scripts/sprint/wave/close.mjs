// `wave.mjs close` — the mechanical part of Step 6 of the wave protocol (orchestration/wave-close.md; and Step 5.6's leftovers in landing.md).
//
//   1. confirm nothing is running, parked or READY_TO_LAND, no landing is half-done, and
//      `claims.mjs ready --wave` admits nothing more (or the caller passes --abandon-ready: the
//      user stopped the wave)
//   2. release the reservation still held by backlog members (reserve-wave.sh --release --no-push:
//      the ledger commit rides P3), remove the planning worktree and any land-W-* leftovers
//   3. print the inputs the close brief needs, and save them whole to W-<id>/close-inputs.md:
//      guard-blocks, timings, the decider summary, tiers flags, the taste decisions, learnings,
//      what landed, what is parked, UNPROVEN criteria, pre_wave_sha, the wave's waiting total
//      (time its sprints sat parked, from their `timings:` lines) and the pointer to usage.mjs
//      (token use by role; it reads session transcripts and can be slow, so it is never run here)
//   4. stamp `closed:` in the wave's plan file, so the wave is no longer "active"
//
// Not here, and said so in the output: the post-wave `reviewer` over `git diff <pre_wave_sha>...HEAD`
// and its adjudication, the outside-voice pass, the proposal stage check and write-back sweep,
// wave-end checks on merged main, the push (P3) and the close brief itself.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLI, MAIN, Usage, activeSprints, execSteps, git, isTrain, ledgerDir, newOut, pickWave, planPath, preWaveSha, readIf, readProgress, relPath, resumeCommand, script, sprintsOf, stopFor, waveStartIso, worktreeOf } from "./core.mjs";
import { parseTimings } from "../timings/fold.mjs";
import { integrations } from "./land.mjs";

const head = (text, n) => String(text ?? "").trim().split("\n").filter(Boolean).slice(0, n);

function unfinished(wave, out) {
  const prog = readProgress(wave);
  const open = sprintsOf(wave).filter((s) => s.state === "in-progress");
  const half = integrations(wave).filter((i) => i.state !== "leftover");
  const ready = (() => {
    try {
      return JSON.parse(script("claims.mjs", ["ready", "--wave", wave, "--json"]).out).ready ?? [];
    } catch {
      return [];
    }
  })();
  out.data.in_progress = open.map((s) => ({ sprint: s.sprint, status: prog.get(s.sprint)?.status || "unknown" }));
  return { open, half, ready, prog };
}

function steps(wave, plan) {
  const planBranch = `wave-${wave}-plan`;
  return [
    {
      name: "release reservation",
      cmd: `reserve-wave.sh --release ${wave} --no-push`,
      done: () => !activeSprints().some((s) => s.state === "backlog" && s.wave === wave),
      run: () => {
        const r = script("reserve-wave.sh", ["--release", wave, "--no-push"]);
        return r.rc === 0 ? { ok: true } : { ok: false, rc: r.rc, all: r.all };
      },
    },
    {
      name: "remove planning worktree",
      cmd: `git worktree remove --force .claude/worktrees/${planBranch} && git branch -D ${planBranch}`,
      done: () => !worktreeOf(planBranch) && git(["rev-parse", "--verify", "-q", `refs/heads/${planBranch}`]).rc !== 0,
      run: () => {
        if (worktreeOf(planBranch)) {
          const r = git(["worktree", "remove", "--force", worktreeOf(planBranch)]);
          if (r.rc !== 0) return { ok: false, rc: r.rc, all: r.all };
        }
        const b = git(["branch", "-D", planBranch]);
        return b.rc === 0 || /not found/.test(b.all) ? { ok: true } : { ok: false, rc: b.rc, all: b.all };
      },
    },
    ...plan.leftovers.map((l) => ({
      name: `remove ${l.branch}`,
      cmd: `worktree-link.sh teardown, then assemble-train.sh --cleanup ${l.branch}`,
      done: () => git(["rev-parse", "--verify", "-q", `refs/heads/${l.branch}`]).rc !== 0,
      run: () => {
        if (worktreeOf(l.branch)) {
          const t = script("worktree-link.sh", ["teardown", worktreeOf(l.branch)]);
          if (t.rc !== 0) return { ok: false, rc: t.rc, all: t.all };
        }
        const r = script("assemble-train.sh", ["--cleanup", l.branch]);
        return r.rc === 0 ? { ok: true } : { ok: false, rc: r.rc, all: r.all };
      },
    })),
  ];
}

// ------------------------------------------------------------------ the close brief's inputs

const fmtSeconds = (n) => (n < 90 ? `${n}s` : n < 5400 ? `${Math.round(n / 60)}m` : `${(n / 3600).toFixed(1)}h`);

function section(title, text, n, all) {
  const lines = String(text ?? "").trim().split("\n").filter(Boolean);
  all.push(`## ${title}`, "", ...(lines.length ? lines : ["(nothing)"]), "");
  return lines.length ? [`${title}:`, ...lines.slice(0, n).map((l) => `  ${l}`)] : [];
}

function inputs(wave, out) {
  const all = [`# ${wave} — close inputs`, ""];
  const since = waveStartIso(wave);
  const pre = preWaveSha(wave);
  const roster = sprintsOf(wave);
  const prog = readProgress(wave);
  const landed = roster.filter((s) => s.state === "done").map((s) => `${s.sprint}  ${s.summary ?? ""}  [${s.outcome ?? "no outcome line"}]`);
  const deferred = roster.map((s) => `${s.sprint} ${s.state === "done" ? "landed" : s.state === "backlog" ? "deferred (back in backlog)" : `${s.state} (${prog.get(s.sprint)?.status})`}`).filter((l) => !l.includes("landed"));
  const unproven = [];
  const parked = [];
  for (const s of roster) {
    const cc = readIf(join(ledgerDir(wave), `${s.sprint}-close-check.json`));
    if (cc) for (const u of JSON.parse(cc).unproven ?? []) unproven.push(`${s.sprint}: ${u.text ?? u.criterion ?? JSON.stringify(u)}`);
    const rf = join(ledgerDir(wave), `${s.sprint}-result.json`);
    if (existsSync(rf) && s.state !== "done") parked.push(`${s.sprint}: ${JSON.parse(readFileSync(rf, "utf8")).status}`);
  }
  const lines = [`pre_wave_sha ${pre} (diff base for the post-wave reviewer: git diff ${pre}...HEAD on ${MAIN})`];
  lines.push(...section("Built (landed)", landed.join("\n"), 6, all));
  const d = [...deferred, ...parked].join("\n");
  if (d) lines.push(...section("Deferred / parked", d, 4, all));
  lines.push(...section("Guard blocks", script("guard-blocks.mjs", [...(since ? ["--since", since] : []), "--wave", wave]).all, 3, all));
  lines.push(...section("Decider summary", script("decider.mjs", ["summary", "--ledger-dir", ledgerDir(wave)]).all, 2, all));
  const tiers = script("tiers.mjs", []).all;
  const flagged = tiers.split("\n").filter((l) => /UNDER|STRAINED|OVER\?/.test(l)).join("\n");
  lines.push(...section("Tier flags (tiers.mjs)", flagged || tiers, 2, all));
  lines.push(...section("Taste decisions made on the user's behalf", script("decisions.mjs", ["--class", "taste", "--since", (since ?? "").slice(0, 10)]).all, 2, all));
  lines.push(...section("Timings (all done sprints)", script("timings.mjs", ["report"]).all, 1, all));
  const waiting = roster.filter((s) => s.state === "done").flatMap((s) => {
    const w = parseTimings(readIf(s.file))?.waiting_s ?? 0;
    return w > 0 ? [{ id: s.sprint, w }] : [];
  });
  const waitTotal = waiting.reduce((a, x) => a + x.w, 0);
  lines.push(...section("Waiting (parked, not in the phases above)", waiting.length ? `${fmtSeconds(waitTotal)} over ${waiting.length} sprint(s): ${waiting.map((x) => `${x.id} ${fmtSeconds(x.w)}`).join(", ")}` : "", 1, all));
  const usageCmd = `node scripts/sprint/usage.mjs --since ${(since ?? "<wave start date>").slice(0, 10)}`;
  lines.push(...section("Token use by role (not run here — it reads session transcripts and can be slow)", usageCmd, 1, all));
  lines.push(...section("Learnings", script("learnings.mjs", []).all, 1, all));
  lines.push(...section("UNPROVEN criteria carried from the records", unproven.join("\n"), 3, all));
  writeFileSync(join(ledgerDir(wave), "close-inputs.md"), `${all.join("\n")}\n`);
  out.data.inputs = relPath(join(ledgerDir(wave), "close-inputs.md"));
  out.data.pre_wave_sha = pre;
  return lines;
}

export function close(_args, flags, argv) {
  const out = newOut("close");
  const wave = pickWave(flags);
  out.wave = wave;
  if (isTrain(wave)) throw new Usage("this is a train: wave.mjs does not close trains — follow docs/sprints/orchestration/train.md (T7)");
  const u = unfinished(wave, out);
  if (u.half.length || u.open.length) {
    const why = [...u.half.map((h) => `landing ${h.branch} is ${h.state}`), ...u.open.map((s) => `${s.sprint} is ${u.prog.get(s.sprint)?.status || "in progress"}`)];
    out.lines.push(...why.map((w) => `  ${w}`));
    return stopFor(out, "the wave is not over: runs are still executing, parked or ready to land, or a landing is half-done", `${CLI} status --wave ${wave}`);
  }
  if (u.ready.length && !flags["abandon-ready"]) {
    out.lines.push(`  claims.mjs ready --wave still admits ${u.ready.map((s) => s.sprint).join(", ")}`);
    return stopFor(out, "more sprints are startable (Step 5.5) — admit them, or the user stops the wave", `${CLI} close --abandon-ready --wave ${wave}`);
  }
  const plan = { leftovers: integrations(wave).filter((i) => i.state === "leftover") };
  const all = steps(wave, plan);
  all.push({
    name: "mark closed",
    cmd: `append "closed: <time>" to ${relPath(planPath(wave))}`,
    done: () => /^closed: /m.test(readIf(planPath(wave))),
    run: () => {
      appendFileSync(planPath(wave), `\nclosed: ${new Date().toISOString()}\n`);
      return { ok: true };
    },
  });
  if (!execSteps(out, all, { dry: flags["dry-run"], resume: () => resumeCommand("close", argv, wave) })) return out;
  if (flags["dry-run"]) return out;
  out.lines.unshift(`${wave}: closed — reservation released, planning worktree and land-* leftovers removed`);
  out.lines.push(...inputs(wave, out));
  const next = head(script("claims.mjs", ["waves"]).out, 1)[0];
  if (next) out.lines.push(`next wave: ${next}`);
  out.next = `yours (judgment): post-wave reviewer over git diff ${out.data.pre_wave_sha}...HEAD, proposal stage check + write-back sweep, wave-end checks on main, the push per the push policy (push-main.sh --expect <ids>), the close brief. Full inputs: ${out.data.inputs}`;
  return out;
}
