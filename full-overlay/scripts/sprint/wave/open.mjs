// `wave.mjs open` — Step 1 through the start of Step 2 of the wave protocol (orchestration/planning.md).
//
//   open                      Step 1.1: compute Wave 1 and print it. Read-only. Stops: the roster,
//                             the autonomy mode and the push policy are the user's (Step 1.2).
//   open S-A S-B … --autonomy gated|interactive --push ask|auto|hold [--train] [--no-push]
//                             Step 1.5 (reserve-wave.sh), the ledger directory with its
//                             wave-plan.md / wave-progress.md (Durable progress ledger), the
//                             plan route of each member (plan-route.mjs --json), and the
//                             planning worktree (Step 2b) when any member needs planning.
//
// It stops before the planning pass itself (2b onward is the orchestrator's: dispatching
// plan-flow, the constraints check, the locked deepen commit, the decision round).
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLI, MAIN, SD, Usage, addProgressLine, activeSprints, branchExists, byId, ensureLedgerRoot, execSteps, git, ledgerDir, newOut, openQuestions, preWaveSha, progressLine, readIf, reservationSha, resumeCommand, root, script, sh, sprintsOf, stopFor, worktreeOf } from "./core.mjs";

const AUTONOMY = ["gated", "interactive"];
const PUSH = ["ask", "auto", "hold"];

// ------------------------------------------------------------------ Step 1.1: the proposal

/** Wave 1's members from `claims.mjs waves`, with the tags the document tells the orchestrator to read. */
export function parseWaveOne(text) {
  const line = text.split("\n").find((l) => l.startsWith("Wave 1 "));
  if (!line) return [];
  return line
    .replace(/^Wave 1 \([^)]*\): /, "")
    .split(", ")
    .map((tok) => ({
      id: /^S-\d+/.exec(tok)?.[0],
      inFlight: tok.includes("(in flight)"),
      reservedBy: /\(reserved (W-[^)]+)\)/.exec(tok)?.[1] ?? null,
      noClaims: tok.includes("no claims"),
      plan: tok.includes("unplanned") ? "unplanned" : tok.includes("stale plan") ? "stale" : "planned",
    }))
    .filter((m) => m.id);
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** " (stale)" — the head of plan-route.mjs's reason: the one word that says why a member is not `skip`. */
const routeWhy = (st, id) => {
  const key = /^([a-z_-]+):/.exec(st.reasons?.[id] ?? "")?.[1];
  return key && st.routes[id] !== "skip" ? ` (${key})` : "";
};
const brief = (s) => `${s.sprint}  ${s.story_points ?? "?"}pt  ${s.risk ?? "low"}/${s.tier ?? "standard"}`;

function proposal(out) {
  const waves = script("claims.mjs", ["waves"]);
  const members = parseWaveOne(waves.out);
  const files = activeSprints();
  const skipped = members.filter((m) => m.inFlight || m.reservedBy || m.noClaims);
  const startable = members.filter((m) => !(m.inFlight || m.reservedBy || m.noClaims));
  out.lines.push(`wave 1: ${startable.length} startable member(s)${waves.rc ? ` (claims.mjs waves exited ${waves.rc}: ${clip(waves.all, 100)})` : ""}`);
  for (const m of startable) {
    const s = byId(files, m.id);
    out.lines.push(`  ${brief(s)}  ${m.plan}${s.plan_date ? `(${s.plan_date})` : ""}  open-Q ${openQuestions(s.file)}  ${clip(String(s.goal ?? ""), 60)}`);
  }
  for (const m of skipped) {
    const why = m.inFlight ? "in flight" : m.reservedBy ? `reserved ${m.reservedBy}` : "no claims — run solo with /sprint start";
    out.lines.push(`  skipped ${m.id}: ${why}`);
  }
  if (startable.length > 4) out.lines.push(`  ${startable.length} members: ask the user whether to cap the wave (2-4 is typical)`);
  out.data.proposal = { startable: startable.map((m) => m.id), skipped: skipped.map((m) => m.id) };
  if (!startable.length) return stopFor(out, "nothing is startable — the board has no free wave-1 member", null);
  const ids = startable.map((m) => m.id).join(" ");
  return stopFor(out, "confirm the roster with the user (Step 1.2), and settle autonomy (gated | interactive) and push policy (ask | auto | hold) in the same question", `${CLI} open ${ids} --autonomy gated --push ask`);
}

// ------------------------------------------------------------------ plan routes

/**
 * plan-route.mjs <ids> --json --root <repo> prints [{ sprint, route, reason }], route skip | audit | plan.
 * Absent, failing or unreadable, every member needs planning. A member the script does not name, or
 * names with another route, plans too: an unknown answer is never a reason to skip a cold read.
 */
export function parseRoutes(text, ids) {
  const routes = Object.fromEntries(ids.map((id) => [id, "plan"]));
  const reasons = {};
  const list = JSON.parse(text);
  if (!Array.isArray(list)) throw new Error("plan-route.mjs --json is not an array");
  for (const r of list) {
    if (r && r.sprint in routes && ["skip", "audit", "plan"].includes(r.route)) {
      routes[r.sprint] = r.route;
      reasons[r.sprint] = String(r.reason ?? "");
    }
  }
  return { routes, reasons };
}

export function planRoutes(ids) {
  const file = join(SD, "plan-route.mjs");
  const plan = Object.fromEntries(ids.map((id) => [id, "plan"]));
  if (!existsSync(file)) return { source: "none (plan-route.mjs not shipped: every member needs planning)", routes: plan, reasons: {} };
  const r = sh("node", [file, ...ids, "--json", "--root", root()]);
  if (r.rc !== 0) return { source: `plan-route.mjs exited ${r.rc}: every member needs planning`, routes: plan, reasons: {} };
  try {
    return { source: "plan-route.mjs", ...parseRoutes(r.out, ids) };
  } catch (e) {
    return { source: `plan-route.mjs output unreadable (${e.message}): every member needs planning`, routes: plan, reasons: {} };
  }
}

// ------------------------------------------------------------------ the reservation

/** The wave a roster already holds (a re-run after a partial run), or null for a fresh reservation. */
export function existingReservation(ids) {
  const files = activeSprints();
  const members = ids.map((id) => {
    const s = byId(files, id);
    if (!s) throw new Usage(`${id}: no sprint file found`);
    return s;
  });
  const held = [...new Set(members.map((s) => s.wave ?? null))];
  if (held.length === 1 && held[0] === null) {
    const bad = members.find((s) => s.state !== "backlog");
    if (bad) throw new Usage(`${bad.sprint} is ${bad.state}, not in backlog — it cannot join a new wave`);
    return null;
  }
  const wave = held[0];
  if (held.length !== 1 || !wave || !reservationSha(wave) || sprintsOf(wave).length !== ids.length) {
    throw new Usage(`these members are not one whole reservation (${held.map((h) => h ?? "unreserved").join(", ")}) — release or drop the odd ones with reserve-wave.sh, or pass exactly the wave's roster`);
  }
  return wave;
}

function reserveStep(ids, flags, st) {
  return {
    name: "reserve",
    cmd: () => `reserve-wave.sh ${flags.train ? "--train " : ""}${flags["no-push"] ? "--no-push " : ""}${ids.join(" ")}`,
    done: () => {
      st.wave = existingReservation(ids);
      if (st.wave) st.pre = preWaveSha(st.wave);
      return Boolean(st.wave);
    },
    run: () => {
      const args = [...(flags.train ? ["--train"] : []), ...(flags["no-push"] ? ["--no-push"] : []), ...(flags.wait ? ["--wait", flags.wait] : []), ...ids];
      const r = script("reserve-wave.sh", args);
      if (r.rc !== 0 && r.rc !== 3) {
        const hint = r.rc === 2 ? `\nanother session moved first (or a claims overlap): recompute the roster with: ${CLI} open` : "";
        return { ok: false, rc: r.rc, all: r.all + hint };
      }
      st.wave = /^wave id: (W-\S+)/m.exec(r.out)?.[1];
      st.pre = /^pre_wave_sha: (\S+)/m.exec(r.out)?.[1];
      st.pushNote = r.rc === 3 ? "push withheld (local main carries another session's code); the reservation stands" : "";
      return st.wave ? { ok: true } : { ok: false, rc: 1, all: `could not read the wave id from reserve-wave.sh output:\n${r.all}` };
    },
  };
}

// ------------------------------------------------------------------ the ledger

function planSkeleton(wave, st, flags, ids, routes) {
  const files = activeSprints();
  const rows = ids.map((id) => {
    const s = byId(files, id);
    return `| ${id} | — | ${s.plan_date ?? "unplanned"} | ${(s.touches ?? []).join(", ")} | ${routes[id]} |`;
  });
  return [
    `# Wave ${wave} — ${flags.train ? "train plan" : "plan"}`,
    "",
    `wave: ${wave}`,
    `pre_wave_sha: ${st.pre}`,
    `autonomy: ${flags.autonomy}`,
    `push_policy: ${flags.push}`,
    `opened: ${new Date().toISOString()}`,
    `planning_worktree: .claude/worktrees/wave-${wave}-plan`,
    "",
    "## Members",
    "",
    "| ID | Verdict | plan_date | touches | route |",
    "|---|---|---|---|---|",
    ...rows,
    "",
    "## Constraint findings",
    "",
    "## Contract edges checked",
    "",
    "## Pending decisions",
    "",
    "## Dispatch checklist",
    "",
    "## Review dispositions",
    "",
  ].join("\n");
}

function ledgerStep(ids, flags, st) {
  const files = () => {
    const train = flags.train ? "train" : "wave";
    return { plan: join(ledgerDir(st.wave), `${train}-plan.md`), prog: join(ledgerDir(st.wave), `${train}-progress.md`) };
  };
  return {
    name: "ledger",
    cmd: () => `create .claude/sprint-orchestration/${st.wave ?? "W-<id>"}/ with wave-plan.md and wave-progress.md`,
    done: () => {
      if (!st.wave) return false;
      const f = files();
      return existsSync(f.plan) && existsSync(f.prog) && ids.every((id) => readIf(f.prog).includes(id));
    },
    run: () => {
      ensureLedgerRoot();
      mkdirSync(ledgerDir(st.wave), { recursive: true });
      const f = files();
      if (!existsSync(f.plan)) writeFileSync(f.plan, planSkeleton(st.wave, st, flags, ids, st.routes));
      if (!existsSync(f.prog)) writeFileSync(f.prog, "");
      const all = activeSprints();
      for (const id of ids) addProgressLine(st.wave, progressLine(id, { planned: byId(all, id).plan_date ?? "none" }));
      return { ok: true };
    },
  };
}

// ------------------------------------------------------------------ the planning worktree (Step 2b)

function planningStep(st) {
  const branch = () => `wave-${st.wave ?? "<W-id>"}-plan`;
  const path = () => `.claude/worktrees/${branch()}`;
  return {
    name: "planning worktree",
    cmd: () => `git worktree add ${path()} -b ${branch()} ${MAIN}`,
    done: () => Boolean(st.wave) && (!needsPlanning(st) || Boolean(worktreeOf(branch()))),
    run: () => {
      const abs = join(root(), path());
      const args = branchExists(branch()) ? ["worktree", "add", abs, branch()] : ["worktree", "add", abs, "-b", branch(), MAIN];
      const r = git(args);
      return r.rc === 0 ? { ok: true } : { ok: false, rc: r.rc, all: r.all };
    },
  };
}
const needsPlanning = (st) => !st.routes || Object.values(st.routes).some((r) => r !== "skip");

// ------------------------------------------------------------------ the command

function summary(out, wave, st, ids, flags) {
  const files = activeSprints();
  out.lines.push(`wave ${wave}${flags.train ? " (train)" : ""}: ${ids.length} member(s) reserved on ${MAIN}; autonomy ${flags.autonomy}, push ${flags.push}`);
  out.lines.push(`pre_wave_sha: ${st.pre}   ledger: .claude/sprint-orchestration/${wave}/`);
  if (st.pushNote) out.lines.push(`note: ${st.pushNote}`);
  for (const id of ids) {
    const s = byId(files, id);
    out.lines.push(`  ${brief(s)}  touches: ${clip((s.touches ?? []).join(", "), 70)}  route: ${st.routes[id]}${routeWhy(st, id)}`);
  }
  out.lines.push(`routes from: ${st.routeSource}`);
  const planning = needsPlanning(st);
  out.lines.push(planning ? `planning worktree: .claude/worktrees/wave-${wave}-plan (member files under docs/sprints/backlog/ inside it)` : "planning worktree: none needed — every member skips planning");
  out.data = { wave, pre_wave_sha: st.pre, autonomy: flags.autonomy, push: flags.push, members: ids, routes: st.routes, planning_worktree: planning ? `.claude/worktrees/wave-${wave}-plan` : null };
  if (planning) {
    return stopFor(out, `Step 2 is the orchestrator's: dispatch plan-flow over the members whose route is not skip (2b), record its return with \`${CLI} plan-record <result.json>\`, run the constraints check (2c), the locked deepen commit (2d), the decision round (2e) and the decisions commit (2f, which removes the planning worktree)`, `${CLI} start --wave ${wave}`);
  }
  out.next = `${CLI} start --wave ${wave}`;
  return out;
}

export function open(args, flags, argv) {
  const out = newOut("open");
  const ids = args.filter((a) => /^S-\d+$/.test(a));
  if (!ids.length) return proposal(out);
  if (!AUTONOMY.includes(flags.autonomy) || !PUSH.includes(flags.push)) {
    throw new Usage(`open needs --autonomy ${AUTONOMY.join("|")} and --push ${PUSH.join("|")}: both are the user's answer to Step 1.2 — run \`${CLI} open\` with no members for the proposal to confirm`);
  }
  if (new Set(ids).size !== ids.length) throw new Usage("a sprint is listed twice");
  const st = { wave: null, pre: null, routes: null, reasons: {}, routeSource: "", pushNote: "" };
  const routeStep = {
    name: "plan routes",
    cmd: "plan-route.mjs <members> (read-only; every member plans when it is absent)",
    run: () => {
      const r = planRoutes(ids);
      st.routes = r.routes;
      st.reasons = r.reasons;
      st.routeSource = r.source;
      return { ok: true };
    },
  };
  const steps = [reserveStep(ids, flags, st), routeStep, ledgerStep(ids, flags, st), planningStep(st)];
  const resume = () => resumeCommand("open", argv, st.wave);
  out.wave = st.wave;
  if (!execSteps(out, steps, { dry: flags["dry-run"], resume })) return out;
  out.wave = st.wave;
  if (flags["dry-run"]) return out;
  return summary(out, st.wave, st, ids, flags);
}
