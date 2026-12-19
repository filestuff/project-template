// `wave.mjs start` — Step 3 of the wave protocol (orchestration/start-and-launch.md; and the arguments block of Step 4).
//
// For each member that is not yet started, in the primary checkout and one at a time:
//   3.1 staleness re-check (done sprints landed since the deepen commit; held, not started, on a hit)
//   3.2 start.sh S-NNN --wave W --no-push   → git worktree add → worktree-link.sh setup
// then checkpoint P2 (`push-main.sh --expect <ids>`, ledger-only), and print the
// `sprint-flow` args block per member. Launching the runs is the orchestrator's.
//
// Not here: the dependency check (the wave was computed over dependencies at `open`, and
// `start.sh` re-checks claims against the live ledger, which is the authoritative check), and the
// wave brief the document wants shown to the user before launching (Step 4).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { CLI, MAIN, Usage, baseName, installMode, byId, execSteps, flowArgs, git, isTrain, ledgerDir, newOut, otherWaveLive, patchProgress, pickWave, planField, readIf, readProgress, relPath, reservationSha, resumeCommand, root, script, sh, sprintById, sprintsOf, stopFor, worktreeOf } from "./core.mjs";
import { findSprint } from "../paths.mjs";
import { readSprintFile } from "../frontmatter.mjs";

// ------------------------------------------------------------------ 3.1 staleness

const deepenSha = (wave) => git(["log", MAIN, "--fixed-strings", `--grep=sprint: wave-plan deepen ${wave}`, "--format=%H", "-n1"]).out.trim() || null;

/** Done sprints added since the wave's deepen commit (or its reservation, when nothing was deepened). */
export function landedSince(wave) {
  const since = deepenSha(wave) ?? reservationSha(wave);
  if (!since) return [];
  const r = git(["log", "--no-renames", "--diff-filter=A", "--name-only", "--format=", `${since}..HEAD`, "--", "docs/sprints/done/"]);
  const ids = [...new Set(r.out.split("\n").map((l) => /(S-\d+)-[^/]*\.md$/.exec(l)?.[1]).filter(Boolean))];
  return ids.map((id) => findSprint(root(), id)).filter(Boolean).map((f) => ({ id: f.id, touches: readSprintFile(f.file).touches ?? [] }));
}

/** The document's grep: does the brief mention a literal path a landed sprint claimed? */
export function staleHits(member, landed) {
  const body = readIf(member.file);
  const hits = [];
  for (const l of landed) {
    const paths = l.touches.map((t) => t.replace(/\/\*\*$/, "")).filter((t) => t.includes("/") || t.includes("."));
    if (paths.some((p) => body.includes(p))) hits.push(l.id);
  }
  return hits;
}

// ------------------------------------------------------------------ steps for one member

function memberSteps(wave, m, flags, st) {
  const name = baseName(m);
  const abs = join(root(), ".claude/worktrees", name);
  const rel = `.claude/worktrees/${name}`;
  const fresh = () => sprintById(m.sprint);
  return [
    {
      name: `start ${m.sprint}`,
      cmd: `start.sh ${m.sprint} --wave ${wave} --no-push${st.wait ? ` --wait ${st.wait}` : ""}`,
      done: () => fresh().state === "in-progress",
      run: () => {
        const r = script("start.sh", [m.sprint, "--wave", wave, "--no-push", ...(st.wait ? ["--wait", st.wait] : [])]);
        const hint = r.rc === 2 ? "\nexit 2: a claims overlap, or the sprint is gone or reserved elsewhere — stop and ask the user (Step 3.2); do not start it by hand" : "";
        return r.rc === 0 ? { ok: true } : { ok: false, rc: r.rc, all: r.all + hint };
      },
    },
    {
      name: `worktree ${m.sprint}`,
      cmd: `git worktree add ${rel} -b ${name} ${MAIN}`,
      done: () => Boolean(worktreeOf(name)),
      run: () => {
        if (existsSync(abs)) return { ok: false, rc: 1, all: `${rel} exists but is not a registered worktree — inspect it, remove it, and re-run` };
        const r = git(["worktree", "add", abs, "-b", name, MAIN]);
        return r.rc === 0 ? { ok: true } : { ok: false, rc: r.rc, all: r.all };
      },
    },
    {
      name: `link ${m.sprint}`,
      cmd: `worktree-link.sh setup ${rel}`,
      run: () => {
        const r = script("worktree-link.sh", ["setup", abs]);
        return r.rc === 0 ? { ok: true } : { ok: false, rc: r.rc, all: r.all };
      },
    },
    ...(flags.install && installMode()
      ? [
          {
            name: `install ${m.sprint}`,
            cmd: `${flags.install}   (in ${rel}; install mode)`,
            run: () => {
              const i = sh("bash", ["-c", flags.install], { cwd: abs });
              return i.rc === 0 ? { ok: true } : { ok: false, rc: i.rc, all: `--install failed in ${rel}:\n${i.all}` };
            },
          },
        ]
      : []),
    {
      name: `ledger ${m.sprint}`,
      cmd: `wave-progress.md: ${m.sprint} started, worktree=${rel}`,
      done: () => readProgress(wave).get(m.sprint)?.worktree === rel,
      run: () => {
        const cur = readProgress(wave).get(m.sprint)?.status;
        const keep = cur && cur !== "reserved" ? {} : { status: "running" };
        return patchProgress(wave, m.sprint, { phase: "started", worktree: rel, ...keep }) ? { ok: true } : { ok: false, rc: 1, all: `${m.sprint} has no line in ${relPath(join(ledgerDir(wave), "wave-progress.md"))}` };
      },
    },
  ];
}

function pushStep(ids, st) {
  return {
    name: "checkpoint P2 push",
    cmd: `push-main.sh --expect ${ids.join(",")}`,
    run: () => {
      const r = script("push-main.sh", ["--expect", ids.join(",")]);
      if (r.rc === 0) st.p2 = "pushed (or nothing to push)";
      else if (r.rc === 2) st.p2 = "refused: another session's code sits on local main — left for its owner; this ledger rides P3";
      else return { ok: false, rc: r.rc, all: r.all };
      return { ok: true };
    },
  };
}

// ------------------------------------------------------------------ the command

export function start(args, flags, argv) {
  const out = newOut("start");
  const wave = pickWave(flags);
  out.wave = wave;
  if (isTrain(wave)) throw new Usage("this is a train: wave.mjs does not drive trains past `open` — follow docs/sprints/orchestration/train.md (T4 onward)");
  const roster = sprintsOf(wave).filter((s) => s.state !== "done");
  const named = args.filter((a) => /^S-\d+$/.test(a));
  const members = named.length ? named.map((id) => byId(roster, id) ?? fail(`${id} is not in ${wave} (or already landed)`)) : roster;
  if (!members.length) throw new Usage(`${wave} has no member left to start`);
  const planWt = worktreeOf(`wave-${wave}-plan`);
  if (planWt) return stopFor(out, `the planning worktree ${relPath(planWt)} still exists — Step 2 is not finished (2f removes it)`, `${CLI} start --wave ${wave}`);

  const landed = members.some((m) => m.state === "backlog") ? landedSince(wave) : [];
  const held = [];
  const go = [];
  for (const m of members) {
    const hits = m.state === "backlog" && !flags["stale-ok"] ? staleHits(m, landed) : [];
    if (hits.length) held.push({ id: m.sprint, hits });
    else go.push(m);
  }
  const st = { wait: otherWaveLive(wave) ? "900" : "", p2: "" };
  const steps = go.flatMap((m) => memberSteps(wave, m, flags, st));
  if (!flags["no-push"]) steps.push(pushStep(roster.map((s) => s.sprint), st));
  const resume = () => resumeCommand("start", argv, wave);
  if (!execSteps(out, steps, { dry: flags["dry-run"], resume })) return out;
  if (flags["dry-run"]) {
    for (const h of held) out.lines.push(`held ${h.id}: stale premises (brief cites paths of ${h.hits.join(", ")})`);
    return out;
  }
  return summary(out, wave, go, held, st, flags);
}

const fail = (msg) => {
  throw new Usage(msg);
};

function summary(out, wave, go, held, st, flags) {
  const main = git(["rev-parse", "--short", MAIN]).out.trim();
  out.lines.push(`wave ${wave}: ${go.length} started on ${MAIN} at ${main}${st.p2 ? `; P2 push ${st.p2}` : ""}`);
  const runs = go.map((m) => {
    const s = sprintById(m.sprint);
    const wt = `.claude/worktrees/${baseName(s)}`;
    out.lines.push(`  ${s.sprint}  ${wt}  tier=${s.tier ?? "standard"} risk=${s.risk ?? "low"}`);
    return flowArgs(wave, s, join(root(), wt));
  });
  for (const h of held) out.lines.push(`  held ${h.id}: its brief cites paths that ${h.hits.join(", ")} claimed and landed since planning`);
  if (installMode() && !flags.install) out.lines.push('install mode (worktree-links.json has no links): install dependencies in each worktree above (PROTOCOL "Worktree toolchain"), or pass --install "<cmd>" to run it for you');
  if (runs.length) {
    out.lines.push("sprint-flow args (one run per line, all in one message; add routing = the parsed scripts/sprint/routing.json; mode wave):");
    for (const r of runs) out.lines.push(`  ${JSON.stringify(r)}`);
  }
  out.data = { started: go.map((m) => m.sprint), held, args: runs, autonomy: planField(wave, "autonomy"), p2: st.p2 };
  if (held.length) return stopFor(out, `${held.map((h) => h.id).join(", ")} held: re-dispatch a verify-only sprint-planner for it (Step 3.1), then start it`, `${CLI} start ${held.map((h) => h.id).join(" ")} --stale-ok --wave ${wave}`);
  out.next = `show the user the wave brief, launch the sprint-flow runs above; as each returns: ${CLI} record <result.json>`;
  return out;
}
