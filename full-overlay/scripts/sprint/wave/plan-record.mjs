// `wave.mjs plan-record <plan-flow result.json>` — the step after a `plan-flow` run returns
// (orchestration/planning.md, Step 2b): what nothing used to enforce.
//
//   * every member in `certified_by_audit` (a brief-auditor certified it and no planner ran, so
//     nobody has written its plan_date) gets `plan_date` set, and `tier` / `tier_reason` where the
//     file's own is null — `frontmatter.mjs set` on the member's file in the planning worktree;
//   * every `uncertified` member (still insufficient after the repair round) gets
//     `plan_date null`, which is what 2b already tells the orchestrator to do for them;
//   * the verdicts, audits, routes and the CROSS_SPRINT / CONTRACT_DRIFT signals go into
//     wave-plan.md (a generated block, replaced on a re-run) and the raw return is saved beside it
//     as plan-result.json, so the decision round survives a compaction;
//   * the summary names what is the orchestrator's next: the `ask` questions in full, the
//     `uncertified` and `missing` members, and how many members skipped the planner.
//
// It decides nothing: whether a signal needs a wave-planner (2c), how the user answers a question
// (2e) and what is dropped are not its business. It copies nothing onto main (2d) and never takes
// the lock. Re-running it changes nothing it already changed.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLI, Usage, execSteps, ledgerDir, newOut, patchProgress, pickWave, planPath, readIf, relPath, reservationSha, resumeCommand, script, stopFor, worktreeOf } from "./core.mjs";
import { readSprintFile } from "../frontmatter.mjs";

const BEGIN = "<!-- plan-record:begin -->";
const END = "<!-- plan-record:end -->";

/** A plan-flow return, bare or wrapped by whatever saved it ({result}, {output}, {return}, or a JSON string). */
export function parsePlanResult(text) {
  let v = JSON.parse(text);
  for (let i = 0; i < 4 && v && !Array.isArray(v.verdicts); i++) {
    const inner = v.result ?? v.output ?? v.return ?? v.value;
    v = typeof inner === "string" ? JSON.parse(inner) : (inner ?? v);
  }
  if (!(v && Array.isArray(v.verdicts))) {
    throw new Usage("not a plan-flow return: expected an object with verdicts[] (plus routes, certified_by_audit, missing, uncertified, decided, ask)");
  }
  return {
    ...v,
    routes: v.routes ?? [],
    certified_by_audit: v.certified_by_audit ?? [],
    missing: v.missing ?? [],
    uncertified: v.uncertified ?? [],
    decided: v.decided ?? [],
    ask: v.ask ?? [],
  };
}

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const isNone = (v) => v == null || /^\s*(none\b|n\/a\b|$)/i.test(String(v));
const oneLine = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
const blank = (v) => v == null || String(v).trim() === "" || String(v) === "null";

function backlogFile(wt, id) {
  const dir = join(wt, "docs/sprints/backlog");
  const name = existsSync(dir) ? readdirSync(dir).find((n) => n.startsWith(`${id}-`) && n.endsWith(".md")) : null;
  return name ? join(dir, name) : null;
}

/** The signals Step 2c scans for, whichever agent raised them. */
export function signalsOf(verdicts) {
  const out = [];
  for (const v of verdicts) {
    if (!isNone(v.cross_sprint)) out.push({ kind: "CROSS_SPRINT", sprint: v.sprint, text: oneLine(v.cross_sprint) });
    if (!isNone(v.contract_drift)) out.push({ kind: "CONTRACT_DRIFT", sprint: v.sprint, text: oneLine(v.contract_drift) });
  }
  return out;
}

const askLines = (a, n) => {
  const lines = [`  ${n}. ${a.sprint} ${a.id}${a.class ? ` [${a.class}]` : ""}: ${oneLine(a.question)}`];
  if (a.stake) lines.push(`     stake: ${oneLine(a.stake)}`);
  for (const [i, o] of (a.options ?? []).entries()) lines.push(`     option ${i + 1}: ${oneLine(typeof o === "string" ? o : JSON.stringify(o))}`);
  if (a.recommended) lines.push(`     recommended: ${oneLine(a.recommended)}`);
  return lines;
};

// ------------------------------------------------------------------ wave-plan.md

function planBlock(wave, r, file, stamped) {
  const rb = Object.fromEntries(r.routes.map((x) => [x.sprint, x]));
  const out = [BEGIN, "## Plan record (wave.mjs plan-record)", "", `recorded: ${new Date().toISOString()}`, `source: ${file} (saved whole as plan-result.json)`, `routes: ${routesLine(r)}`, ""];
  out.push("### Verdicts", "");
  for (const v of r.verdicts) {
    const route = rb[v.sprint];
    const a = v.audit;
    out.push(`- ${v.sprint}: ${v.verdict}${v.verdict_detail ? ` — ${oneLine(v.verdict_detail)}` : ""}; route ${route?.route ?? v.route ?? "?"} (${route?.outcome ?? "?"}); audit ${a ? `${a.verdict}${(a.blocking ?? []).length ? `, blocking: ${a.blocking.map(oneLine).join(" / ")}` : ""}` : "none"}; tier ${v.tier ?? "?"} (${oneLine(v.tier_reason)})${stamped.has(v.sprint) ? `; plan_date stamped ${stamped.get(v.sprint)}` : ""}`);
  }
  const sig = signalsOf(r.verdicts);
  out.push("", "### Signals (Step 2c decides)", "", ...(sig.length ? sig.map((s) => `- ${s.kind} ${s.sprint}: ${s.text}`) : ["- none"]));
  out.push("", "### Uncertified / missing", "", `- uncertified (plan_date reset to null): ${r.uncertified.join(", ") || "none"}`, `- missing (the planner died): ${r.missing.join(", ") || "none"}`);
  out.push("", "### Decided by the arbiter (go into Pre-Sprint Decisions at 2f)", "", ...(r.decided.length ? r.decided.map((d) => `- ${d.sprint} ${d.id} [${d.class}]: ${oneLine(d.record)}`) : ["- none"]));
  out.push("", "### For the user (decision round, 2e)", "", ...(r.ask.length ? r.ask.flatMap((a, i) => askLines(a, i + 1)) : ["- none"]));
  out.push(END);
  return out.join("\n");
}

function writePlanFile(wave, r, file, stamped) {
  const path = planPath(wave);
  let text = readFileSync(path, "utf8");
  // the Members table: Verdict and route columns, keeping the id, plan_date and touches `open` wrote
  const rb = Object.fromEntries(r.routes.map((x) => [x.sprint, x]));
  const vb = Object.fromEntries(r.verdicts.map((v) => [v.sprint, v]));
  text = text
    .split("\n")
    .map((line) => {
      const cells = /^\| (S-\d+) \| (.*) \| (.*) \| (.*) \| (.*) \|$/.exec(line);
      if (!cells) return line;
      const [, id, , planDate, touches, route] = cells;
      const v = vb[id];
      if (!v) return line;
      const date = stamped.get(id) ?? planDate;
      return `| ${id} | ${v.verdict}${v.audit ? ` (audit ${v.audit.verdict})` : ""} | ${date} | ${touches} | ${rb[id]?.route ?? route.split(" ")[0]} (${rb[id]?.outcome ?? "?"}) |`;
    })
    .join("\n");
  const block = planBlock(wave, r, file, stamped);
  const b = text.indexOf(BEGIN);
  const e = text.indexOf(END);
  if (b !== -1 && e > b) text = `${text.slice(0, b)}${block}${text.slice(e + END.length)}`;
  else {
    const at = text.search(/^## Constraint findings/m);
    text = at === -1 ? `${text.replace(/\n*$/, "\n")}\n${block}\n` : `${text.slice(0, at)}${block}\n\n${text.slice(at)}`;
  }
  writeFileSync(path, text);
}

// ------------------------------------------------------------------ the summary

function routesLine(r) {
  const count = (o) => r.routes.filter((x) => x.outcome === o).length;
  const skipped = r.routes.filter((x) => x.planner_ran === false).length;
  return `${count("audit-only")} audit-only (no planner), ${count("audit-then-planned")} audit then planner, ${count("planned")} planner first — ${skipped} of ${r.routes.length} members skipped the planner`;
}

// ------------------------------------------------------------------ the command

export function planRecord(args, flags, argv) {
  const out = newOut("plan-record");
  out.uncapped = true; // the `ask` questions are printed in full: that is the point
  const file = args.find((a) => !/^S-\d+$/.test(a));
  if (!file) throw new Usage(`usage: ${CLI} plan-record <plan-flow result.json>`);
  if (!existsSync(file)) throw new Usage(`${file}: no such file`);
  const r = parsePlanResult(readFileSync(file, "utf8"));
  const wave = flags.wave ?? r.waveId;
  if (!wave) throw new Usage("the return carries no waveId — pass --wave W-<id>");
  pickWave({ wave });
  if (!reservationSha(wave)) throw new Usage(`${wave} has no reservation on main — is this the right wave?`);
  if (!existsSync(planPath(wave))) throw new Usage(`${relPath(planPath(wave))} does not exist — \`${CLI} open\` creates it`);
  out.wave = wave;
  const wt = worktreeOf(`wave-${wave}-plan`);
  if (!wt) throw new Usage(`the planning worktree wave-${wave}-plan is gone — Step 2f already removed it; plan-record belongs between the plan-flow return and 2d`);
  const date = today();
  const stamped = new Map();
  const warnings = [];
  const steps = [];

  const setStep = (id, name, field, value, fileOf, skipWhen) => ({
    name: `${id} ${name}`,
    cmd: `frontmatter.mjs set <${id} in the planning worktree> ${field} ${JSON.stringify(value)}`,
    done: () => skipWhen(readSprintFile(fileOf())[field]),
    run: () => {
      const res = script("frontmatter.mjs", ["set", fileOf(), field, String(value)]);
      return res.rc === 0 ? { ok: true } : { ok: false, rc: res.rc, all: res.all };
    },
  });

  for (const c of r.certified_by_audit) {
    const f = backlogFile(wt, c.sprint);
    if (!f) throw new Usage(`${c.sprint}: no backlog file in the planning worktree (${relPath(wt)})`);
    const now = readSprintFile(f);
    steps.push(setStep(c.sprint, "plan_date", "plan_date", date, () => f, (v) => String(v) === date));
    if (blank(now.tier) && c.tier) steps.push(setStep(c.sprint, "tier", "tier", c.tier, () => f, (v) => !blank(v)));
    else if (c.tier && now.tier !== c.tier) warnings.push(`${c.sprint}: the file says tier ${now.tier}, the audit confirmed ${c.tier} — left as it is; 2e decides`);
    if (blank(now.tier_reason) && c.tier_reason) steps.push(setStep(c.sprint, "tier_reason", "tier_reason", c.tier_reason, () => f, (v) => !blank(v)));
    stamped.set(c.sprint, date);
  }
  for (const id of r.uncertified) {
    const f = backlogFile(wt, id);
    if (!f) throw new Usage(`${id}: no backlog file in the planning worktree (${relPath(wt)})`);
    steps.push(setStep(id, "plan_date reset", "plan_date", "null", () => f, (v) => blank(v)));
  }
  steps.push(
    {
      name: "ledger: plan-result.json",
      cmd: `copy the return to ${relPath(join(ledgerDir(wave), "plan-result.json"))}`,
      run: () => {
        mkdirSync(ledgerDir(wave), { recursive: true });
        writeFileSync(join(ledgerDir(wave), "plan-result.json"), `${JSON.stringify(r, null, 2)}\n`);
        return { ok: true };
      },
    },
    {
      name: "ledger: wave-plan.md",
      cmd: `verdicts, audits, routes and signals into ${relPath(planPath(wave))}`,
      run: () => {
        writePlanFile(wave, r, file, stamped);
        return { ok: true };
      },
    },
    {
      name: "ledger: wave-progress.md",
      cmd: "planned(<plan_date>) for each member that has one (planned(none) for an uncertified one)",
      run: () => {
        for (const v of r.verdicts) {
          if (r.uncertified.includes(v.sprint)) {
            patchProgress(wave, v.sprint, { planned: "none" });
            continue;
          }
          const f = backlogFile(wt, v.sprint);
          const pd = f ? readSprintFile(f).plan_date : null;
          if (!blank(pd)) patchProgress(wave, v.sprint, { planned: String(pd) });
        }
        return { ok: true };
      },
    },
  );

  const resume = () => resumeCommand("plan-record", argv, wave);
  if (!execSteps(out, steps, { dry: flags["dry-run"], resume })) return out;

  const notReady = r.verdicts.filter((v) => v.verdict === "NOT_READY" || v.verdict === "SPLIT_SUGGESTED");
  const signals = signalsOf(r.verdicts);
  const needs = [];
  if (r.ask.length) needs.push(`${r.ask.length} question(s) for the user`);
  if (notReady.length) needs.push(`${notReady.map((v) => `${v.sprint} ${v.verdict}`).join(", ")} (defer / split / proceed-anyway is the user's)`);
  if (r.uncertified.length) needs.push(`uncertified ${r.uncertified.join(", ")} (defer / proceed-anyway is the user's)`);
  if (r.missing.length) needs.push(`missing ${r.missing.join(", ")} (re-launch plan-flow for them, or reserve-wave.sh --drop)`);
  if (signals.length) needs.push(`${signals.length} cross-sprint signal(s) for 2c`);

  out.lines.push(`${wave}: planning recorded — ${r.verdicts.length} verdict(s); routes: ${routesLine(r)}`);
  if (stamped.size) out.lines.push(`stamped plan_date ${date} (certified by audit, no planner ran): ${[...stamped.keys()].join(", ")}`);
  for (const v of r.verdicts) out.lines.push(`  ${v.sprint}  ${v.verdict}  route ${r.routes.find((x) => x.sprint === v.sprint)?.route ?? v.route ?? "?"}${v.audit ? `  audit ${v.audit.verdict}` : ""}  tier ${v.tier ?? "?"}`);
  if (r.uncertified.length) out.lines.push(`uncertified (plan_date reset to null): ${r.uncertified.join(", ")}`);
  if (r.missing.length) out.lines.push(`missing (the planner died): ${r.missing.join(", ")}`);
  for (const s of signals) out.lines.push(`${s.kind} ${s.sprint}: ${s.text}`);
  for (const w of warnings) out.lines.push(`warning: ${w}`);
  out.lines.push(`decided by the arbiter: ${r.decided.length} (${r.decided.filter((d) => d.class === "taste").length} taste) — their record lines go into Pre-Sprint Decisions at 2f`);
  out.lines.push(r.ask.length ? `for the user (${r.ask.length}):` : "for the user: nothing");
  r.ask.forEach((a, i) => out.lines.push(...askLines(a, i + 1)));
  out.data = {
    wave,
    routes: r.routes,
    stamped: [...stamped.keys()],
    plan_date: stamped.size ? date : null,
    uncertified: r.uncertified,
    missing: r.missing,
    not_ready: notReady.map((v) => v.sprint),
    signals,
    decided: r.decided.length,
    ask: r.ask,
    warnings,
    skipped_planner: r.routes.filter((x) => x.planner_ran === false).map((x) => x.sprint),
  };
  if (flags["dry-run"]) return out;
  const next = `2c: SPRINT_ROOT=${relPath(wt)} node scripts/sprint/claims.mjs waves, then claims.mjs check --sprint S-NNN per member; then 2d (locked copy + deepen commit), 2e (decision round), 2f`;
  if (needs.length) return stopFor(out, `${needs.join("; ")}`, next);
  out.next = next;
  return out;
}
