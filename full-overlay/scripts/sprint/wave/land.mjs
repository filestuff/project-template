// `wave.mjs land` — Step 5 of the wave protocol (orchestration/landing.md): the landing batch.
//
//   land [S-A S-B …]     Step 5.1 (close-check every record), 5.3's precondition (drafts), 5.4
//                        (assemble-train.sh, worktree-link.sh setup, the bare gate once), 5.5
//                        (merge-sprint.sh prepare → [gate again when main moved] → land), and stops at
//                        land's exit-4 pause: the lock is held, main has the merge staged.
//   land --finish        the rest of 5.5 and 5.6: paste each member's saved review_record over its
//                        `### Review` pending line, set its `outcome:`, merge-sprint.sh finish
//                        --no-push, then teardown / remove the worktrees and branches, mark `landed`.
//                        Finish with the facts for Step 5.5 (what `claims.mjs ready` now admits).
//
// Never pushes: whether and when to push is the user's (the push policy, checkpoint P3).
// The pause is the orchestrator's: authoring the semantic docs from the drafts (5.3), offering
// `pre-existing` findings to the user for docs/TODOS.md, promoting plan-class learnings. `land --finish`
// refuses to start while a saved review record still holds a `pre-existing:` line, until the caller
// passes --pre-existing-handled.
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { CLI, MAIN, Usage, baseName, byId, execSteps, git, installMode, isAncestor, isTrain, ledgerDir, newOut, otherWaveLive, patchProgress, pickWave, readIf, readProgress, relPath, resumeCommand, root, script, sh, sprintById, sprintsOf, stopFor, tail, worktreeOf } from "./core.mjs";

// The gate record `gate.sh` leaves for a passing unscoped run (gate-scope/record.mjs). Absent
// (a tree without the lite scripts), every gate step simply runs.
const gateRecord = await import("../gate-scope/record.mjs").catch(() => null);
const BATCH_MAX = 6;
const PENDING = /^— pending: independent review before land.*$/m;

// ------------------------------------------------------------------ the integration branch

const gateRecorded = (branch) => {
  try {
    return Boolean(gateRecord) && gateRecord.hasRecord(root(), gateRecord.treeOf(root(), branch));
  } catch {
    return false;
  }
};

function mergedMembers(branch) {
  const subjects = git(["log", "--first-parent", "--format=%s", branch]).out.split("\n");
  return subjects.map((l) => new RegExp(`^land: merge (S-\\d+) into ${branch}$`).exec(l)?.[1]).filter(Boolean).reverse();
}

/** This wave's `land-<wave>-<n>` branches: pending (assembled), paused (landed, lock held), or leftover (landed, lock free). */
export function integrations(wave) {
  const names = git(["branch", "--list", "--format=%(refname:short)", `land-${wave}-*`]).out.split("\n").filter(Boolean);
  return names.sort().map((branch) => {
    const merged = isAncestor(branch, MAIN);
    const locked = script("lock.sh", ["continue", `land-${branch}`]).rc === 0;
    return { branch, wt: worktreeOf(branch), members: mergedMembers(branch), state: !merged ? "pending" : locked ? "paused" : "leftover" };
  });
}

// ------------------------------------------------------------------ 5.1 close-check

function sprintFileIn(wt, id) {
  const dir = join(wt, "docs/sprints/in-progress");
  const name = existsSync(dir) ? readdirSync(dir).find((n) => n.startsWith(`${id}-`) && n.endsWith(".md")) : null;
  return name ? join(dir, name) : null;
}

function checkRecord(wave, s) {
  const wt = worktreeOf(baseName(s));
  const file = wt && sprintFileIn(wt, s.sprint);
  if (!file) return { ok: false, failures: [{ rule: "worktree", text: `no in-progress file for ${s.sprint} in its worktree (${wt ?? "worktree missing"})` }] };
  const r = script("close-check.mjs", ["--json", file]);
  let j;
  try {
    j = JSON.parse(r.out);
  } catch {
    return { ok: false, failures: [{ rule: "close-check", text: tail(r.all, 3) }] };
  }
  mkdirSync(ledgerDir(wave), { recursive: true });
  writeFileSync(join(ledgerDir(wave), `${s.sprint}-close-check.json`), `${JSON.stringify({ ok: j.ok, failures: j.failures, counts: j.counts, unproven: j.unproven, evidence_levels: j.evidence_levels, deviations: j.deviations, learnings: j.learnings }, null, 2)}\n`);
  return j;
}

const failureText = (j) => (j.failures ?? []).map((f) => `${f.rule}${f.line ? ` L${f.line}` : ""}: ${f.text}`).join("\n");

// ------------------------------------------------------------------ the batch

function readyMembers(wave, named) {
  const prog = readProgress(wave);
  const roster = sprintsOf(wave);
  const ready = roster.filter((s) => s.state === "in-progress" && prog.get(s.sprint)?.status === "READY_TO_LAND");
  if (!named.length) return ready;
  return named.map((id) => byId(ready, id) ?? fail(`${id} is not READY_TO_LAND in ${wave} (ledger status: ${prog.get(id)?.status || "none"})`));
}
const fail = (m) => {
  throw new Usage(m);
};

function preCheck(wave, out, ready) {
  const batch = [];
  const rejected = [];
  for (const s of ready.slice(0, BATCH_MAX)) {
    const j = checkRecord(wave, s);
    if (j.ok) batch.push(s);
    else {
      const file = join(ledgerDir(wave), `${s.sprint}-close-failures.txt`);
      mkdirSync(ledgerDir(wave), { recursive: true });
      writeFileSync(file, `${failureText(j)}\n`);
      rejected.push(s.sprint);
      out.lines.push(`  ${s.sprint}: close-check failed (${(j.failures ?? []).length}) — left out; re-launch with its failure list: ${CLI} relaunch ${s.sprint} --resume-file ${relPath(file)}`);
    }
  }
  if (ready.length > BATCH_MAX) out.lines.push(`  ${ready.length - BATCH_MAX} more READY_TO_LAND member(s) wait for the next batch (max ${BATCH_MAX})`);
  return { batch, rejected };
}

const draftPath = (wave, id) => join(ledgerDir(wave), `${id}-docs-draft.md`);

// ------------------------------------------------------------------ steps

function gateStep(wave, st, name, gateFlags) {
  return {
    name,
    cmd: () => `scripts/sprint/gate.sh (bare) in ${relPath(st.wt ?? "<integration worktree>")}, log → land-gate.log`,
    done: () => Boolean(st.branch) && gateRecorded(st.branch),
    run: () => {
      mkdirSync(ledgerDir(wave), { recursive: true });
      const log = join(ledgerDir(wave), "land-gate.log");
      const fd = openSync(log, "w");
      const r = spawnSync("bash", ["scripts/sprint/gate.sh"], { cwd: st.wt, stdio: ["ignore", fd, fd] });
      closeSync(fd);
      if (r.status === 0) return { ok: true };
      const imp = script("gate-scope.mjs", ["implicate", "--base", MAIN, "--branch", st.branch, "--output", log, "--root", root()]);
      const lock = name.includes("again") ? `\nthe lock is held: merge-sprint.sh abort ${st.branch} first` : "";
      const install = installMode() && !gateFlags.install ? "\ninstall mode: the integration worktree has no dependencies unless you installed them — re-run land with --install \"<cmd>\"" : "";
      return { ok: false, rc: r.status ?? 1, all: `${tail(readIf(log), 6)}\n${imp.all}\nmain is untouched. Send an implicated member back (${CLI} relaunch S-N --resume-file ${relPath(log)}), then assemble-train.sh --cleanup ${st.branch} --force and re-run land without it.${lock}${install}` };
    },
  };
}

const landHints = {
  5: "a record is incomplete (lock kept, main untouched): fix it on the branch — re-launch that run — and re-run land (no new prepare)",
  6: "the branch changed files outside its claims (lock kept, main untouched): `merge-sprint.sh abort <branch>` → claims.mjs add S-NNN <path…> --no-push → land again. Exit 2 from claims add is a real conflict, and --allow-outside-claims is a reserved decision: the user's",
  7: "the full gate is red at land (lock kept, main untouched): hand the output to the implicated sprint's run as its resume, then `merge-sprint.sh abort <branch>`, assemble-train.sh --cleanup <branch> --force, and re-assemble without it",
  75: "the lock is busy: `lock.sh status`; a live holder under an hour old → retry with --wait 900; older → the user. Never steal silently",
};

function batchSteps(wave, batch, st, flags) {
  const ids = batch.map((s) => s.sprint);
  const wait = otherWaveLive(wave) ? ["--wait", "900"] : [];
  return [
    {
      name: "assemble",
      cmd: `assemble-train.sh ${wave} ${ids.join(" ")}`,
      done: () => Boolean(st.branch),
      run: () => {
        const r = script("assemble-train.sh", [wave, ...ids]);
        if (r.rc !== 0) return { ok: false, rc: r.rc, all: `${r.all}\nno member merged: land each alone, or re-launch the conflicting runs with the conflict as resume` };
        st.branch = /^branch: (.+)$/m.exec(r.out)[1];
        st.wt = /^worktree: (.+)$/m.exec(r.out)[1];
        st.conflicts = [...r.out.matchAll(/^conflict: (.+)$/gm)].map((m) => m[1]);
        st.members = (/^merged: (.+)$/m.exec(r.out)?.[1] ?? "").split(" ").filter(Boolean);
        return { ok: true };
      },
    },
    {
      name: "link integration worktree",
      cmd: () => `worktree-link.sh setup ${relPath(st.wt ?? "<integration worktree>")}`,
      run: () => {
        const r = script("worktree-link.sh", ["setup", st.wt]);
        return r.rc === 0 ? { ok: true } : { ok: false, rc: r.rc, all: r.all };
      },
    },
    ...(flags.install && installMode()
      ? [
          {
            name: "install integration worktree",
            cmd: () => `${flags.install}   (in ${relPath(st.wt ?? "<integration worktree>")}; install mode)`,
            done: () => gateRecorded(st.branch),
            run: () => {
              const i = sh("bash", ["-c", flags.install], { cwd: st.wt });
              return i.rc === 0 ? { ok: true } : { ok: false, rc: i.rc, all: `--install failed:\n${i.all}` };
            },
          },
        ]
      : []),
    gateStep(wave, st, "gate (once, no lock)", flags),
    {
      name: "prepare",
      cmd: () => `merge-sprint.sh prepare ${st.branch ?? "<land-branch>"}${wait.length ? " --wait 900" : ""}`,
      run: () => {
        const r = script("merge-sprint.sh", ["prepare", st.branch, ...wait]);
        if (r.rc === 0 || r.rc === 3) return { ok: true };
        return { ok: false, rc: r.rc, all: `${r.all}\n${landHints[r.rc] ?? ""}` };
      },
    },
    gateStep(wave, st, "gate again (main moved at prepare)", flags),
    {
      name: "land",
      cmd: () => `merge-sprint.sh land ${st.branch ?? "<land-branch>"} --sprints ${(st.members.length ? st.members : ids).join(",")}`,
      run: () => {
        const r = script("merge-sprint.sh", ["land", st.branch, "--sprints", (st.members.length ? st.members : ids).join(",")]);
        if (r.rc === 4) return { ok: true };
        return { ok: false, rc: r.rc, all: `${r.all}\n${landHints[r.rc] ?? ""}` };
      },
    },
  ];
}

// ------------------------------------------------------------------ the pause

function pauseStop(out, wave, branch, members) {
  const lines = members.map((id) => {
    const s = sprintById(id);
    const draft = existsSync(draftPath(wave, id)) ? "draft ready" : "NO DRAFT";
    return `  ${id}: ${relPath(s.file)}  review: ${relPath(join(ledgerDir(wave), `${id}-review.md`))}  docs: ${draft}`;
  });
  out.lines.push(`landed ${members.join(", ")} onto ${MAIN} via ${branch}; paused for the semantic docs (lock held, merge staged, not committed):`, ...lines);
  out.data = { branch, members, paused: true };
  out.lines.push(
    "your part at the pause: apply each docs draft to the main-owned docs (DOC_HEALTH rows + History, INDEX's one _Last updated_ line, ROADMAP narrative);",
    "offer each `pre-existing:` finding to the user for docs/TODOS.md and write `TODOS #N` into ### Deferred; prepend plan-class learnings",
    `(<S-NNN>-close-check.json in ${relPath(ledgerDir(wave))}/) to PLANNING_LEARNINGS.md`,
  );
  return stopFor(out, "the land pause is the orchestrator's: the semantic docs are judgment", `${CLI} land --finish --wave ${wave}`);
}

// ------------------------------------------------------------------ land

export function land(args, flags, argv) {
  const out = newOut("land");
  const wave = pickWave(flags);
  out.wave = wave;
  if (isTrain(wave)) throw new Usage("this is a train: wave.mjs does not land trains — follow docs/sprints/orchestration/train.md (T6)");
  if (flags.finish) return finish(out, wave, flags, argv);
  const named = args.filter((a) => /^S-\d+$/.test(a));
  const ints = integrations(wave);
  const paused = ints.find((i) => i.state === "paused");
  if (paused) return pauseStop(out, wave, paused.branch, paused.members);
  const pending = ints.find((i) => i.state === "pending");
  const st = { branch: pending?.branch ?? null, wt: pending?.wt ?? null, members: pending?.members ?? [], conflicts: [] };
  let batch;
  if (pending) {
    batch = pending.members.map((id) => sprintById(id));
    out.lines.push(`resuming the assembled batch ${pending.branch} (${pending.members.join(", ")})`);
  } else {
    const ready = readyMembers(wave, named);
    if (!ready.length) {
      out.lines.push(`${wave}: nothing is READY_TO_LAND — see ${CLI} status --wave ${wave}`);
      return out;
    }
    const pre = preCheck(wave, out, ready);
    batch = pre.batch;
    if (!batch.length) return stopFor(out, "no record passes close-check; re-launch the runs named above with their failure lists", null);
  }
  const missing = batch.filter((s) => !existsSync(draftPath(wave, s.sprint))).map((s) => s.sprint);
  if (missing.length && otherWaveLive(wave)) {
    return stopFor(out, `another wave is live, so the docs drafts are mandatory (Step 5.3): write ${ledgerDir(wave)}/<S-NNN>-docs-draft.md for ${missing.join(", ")} (DOC_HEALTH rows/History, the INDEX _Last updated_ line, ROADMAP narrative)`, resumeCommand("land", argv, wave));
  }
  if (missing.length) out.lines.push(`note: no docs draft for ${missing.join(", ")} — the pause will have to author them under the lock`);
  const resume = () => resumeCommand("land", argv, wave);
  if (!execSteps(out, batchSteps(wave, batch, st, flags), { dry: flags["dry-run"], resume })) return out;
  if (flags["dry-run"]) return out;
  for (const c of st.conflicts) out.lines.push(`conflict, left out of this batch: ${c} — land it alone afterwards, or re-launch its run with the conflict as resume`);
  return pauseStop(out, wave, st.branch, st.members);
}

// ------------------------------------------------------------------ land --finish

const reviewParts = (wave, id) => {
  const text = readIf(join(ledgerDir(wave), `${id}-review.md`));
  if (!text) return null;
  const outcome = /^outcome: (.*)$/m.exec(text)?.[1] ?? "";
  const rec = /^## review_record\n\n([\s\S]*?)\n\n## findings/m.exec(text)?.[1] ?? "";
  return { outcome, record: rec.trim() };
};

const unquote = (s) => s.trim().replace(/^"(.*)"$/, "$1");

function memberFinishSteps(wave, id) {
  const s = () => sprintById(id);
  const parts = reviewParts(wave, id);
  return [
    {
      name: `review record ${id}`,
      cmd: `paste ${id}-review.md's review_record over the Review pending line of ${id}'s done file`,
      done: () => !PENDING.test(readFileSync(s().file, "utf8")),
      run: () => {
        const text = readFileSync(s().file, "utf8");
        writeFileSync(s().file, text.replace(PENDING, () => parts.record));
        return { ok: true };
      },
    },
    {
      name: `outcome ${id}`,
      cmd: `frontmatter.mjs set <${id} done file> outcome "${parts.outcome}"`,
      done: () => unquote(script("frontmatter.mjs", ["get", s().file, "outcome"]).out) === parts.outcome,
      run: () => {
        const r = script("frontmatter.mjs", ["set", s().file, "outcome", parts.outcome]);
        return r.rc === 0 ? { ok: true } : { ok: false, rc: r.rc, all: r.all };
      },
    },
  ];
}

function cleanupSteps(wave, id, st) {
  const name = baseName(sprintById(id));
  const rel = `.claude/worktrees/${name}`;
  return [
    {
      name: `teardown ${id}`,
      cmd: `worktree-link.sh teardown ${rel}`,
      done: () => !worktreeOf(name),
      run: () => {
        const r = script("worktree-link.sh", ["teardown", worktreeOf(name)]);
        return r.rc === 0 ? { ok: true } : { ok: false, rc: r.rc, all: `${r.all}\nnever remove a worktree whose links are still in place` };
      },
    },
    {
      name: `remove worktree ${id}`,
      cmd: `git worktree remove ${rel}`,
      done: () => !worktreeOf(name),
      run: () => {
        const r = git(["worktree", "remove", worktreeOf(name)]);
        return r.rc === 0 ? { ok: true } : { ok: false, rc: r.rc, all: r.all };
      },
    },
    {
      name: `delete branch ${id}`,
      cmd: `git branch -d ${name}`,
      done: () => git(["rev-parse", "--verify", "-q", `refs/heads/${name}`]).rc !== 0,
      run: () => {
        const r = git(["branch", "-d", name]);
        return r.rc === 0 ? { ok: true } : { ok: false, rc: r.rc, all: r.all };
      },
    },
    {
      name: `mark ${id} landed`,
      cmd: `wave-progress.md: ${id} status=landed@${st.branch}`,
      done: () => (readProgress(wave).get(id)?.status ?? "").startsWith("landed@"),
      run: () => (patchProgress(wave, id, { status: `landed@${st.branch}` }) ? { ok: true } : { ok: false, rc: 1, all: `${id} has no line in wave-progress.md` }),
    },
  ];
}

function finishSteps(wave, target) {
  const st = { branch: target.branch };
  const ids = target.members;
  const csv = ids.join(",");
  const paused = target.state === "paused";
  const steps = [];
  if (paused) {
    for (const id of ids) steps.push(...memberFinishSteps(wave, id));
    steps.push({
      name: "finish",
      cmd: `merge-sprint.sh finish ${target.branch} --sprints ${csv} --no-push`,
      run: () => {
        const r = script("merge-sprint.sh", ["finish", target.branch, "--sprints", csv, "--no-push"]);
        return r.rc === 0 ? { ok: true } : { ok: false, rc: r.rc, all: r.all };
      },
    });
  }
  steps.push({
    name: "teardown integration worktree",
    cmd: "worktree-link.sh teardown <integration worktree>",
    done: () => !worktreeOf(target.branch),
    run: () => {
      const r = script("worktree-link.sh", ["teardown", worktreeOf(target.branch)]);
      return r.rc === 0 ? { ok: true } : { ok: false, rc: r.rc, all: r.all };
    },
  });
  steps.push({
    name: "remove integration branch",
    cmd: `assemble-train.sh --cleanup ${target.branch}`,
    done: () => git(["rev-parse", "--verify", "-q", `refs/heads/${target.branch}`]).rc !== 0,
    run: () => {
      const r = script("assemble-train.sh", ["--cleanup", target.branch]);
      return r.rc === 0 ? { ok: true } : { ok: false, rc: r.rc, all: r.all };
    },
  });
  for (const id of ids) steps.push(...cleanupSteps(wave, id, st));
  return steps;
}

function admissionFacts(out, wave) {
  const r = script("claims.mjs", ["ready", "--wave", wave, "--json"]);
  try {
    const j = JSON.parse(r.out);
    out.data.ready = (j.ready ?? []).map((s) => s.sprint);
    out.lines.push(j.ready?.length ? `Step 5.5: claims.mjs ready admits ${out.data.ready.join(", ")} — plan them (Step 2), then reserve-wave.sh --add and start` : "Step 5.5: nothing is newly startable");
  } catch {
    out.lines.push("Step 5.5: could not read claims.mjs ready — run it by hand");
  }
}

function finish(out, wave, flags, argv) {
  const ints = integrations(wave);
  const target = ints.find((i) => i.state === "paused") ?? ints.find((i) => i.state === "leftover");
  if (!target) throw new Usage(`no paused landing in ${wave} — \`${CLI} land\` comes first (and ends at the pause)`);
  const ids = target.members;
  if (target.state === "paused") {
    const bad = ids.filter((id) => !reviewParts(wave, id));
    if (bad.length) throw new Usage(`no saved review for ${bad.join(", ")} — ${CLI} record <result.json> first`);
    const pre = ids.filter((id) => /pre-existing:/.test(readIf(join(ledgerDir(wave), `${id}-review.md`))));
    if (pre.length && !flags["pre-existing-handled"]) {
      return stopFor(out, `${pre.join(", ")} carry pre-existing findings: offer each to the user for docs/TODOS.md (backlink to the sprint), write \`TODOS #N\` into its ### Deferred`, `${CLI} land --finish --pre-existing-handled --wave ${wave}`);
    }
  }
  const steps = finishSteps(wave, target);
  const resume = () => resumeCommand("land", argv, wave);
  if (!execSteps(out, steps, { dry: flags["dry-run"], resume })) return out;
  if (flags["dry-run"]) return out;
  out.lines.push(`${wave}: landed ${ids.join(", ")} on ${MAIN} at ${git(["rev-parse", "--short", MAIN]).out.trim()}; worktrees, branches and ${target.branch} removed; not pushed`);
  out.data = { landed: ids, branch: target.branch };
  admissionFacts(out, wave);
  out.next = `${CLI} status --wave ${wave}  (more runs to land → ${CLI} land; all landed → ${CLI} close)`;
  return out;
}
