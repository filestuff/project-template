#!/usr/bin/env node
// Workflow scripts (.claude/workflows/*.js, scripts/sprint/workflows/*.mjs) run inside
// the Workflow tool's runtime, which no test can reach — so a typo in one ships silently
// and surfaces as a dead wave. This harness runs each script's real body against a stub
// runtime (agent/parallel/pipeline/phase/log/args with the documented semantics) and
// asserts the orchestration logic: which agents are dispatched in which order, and what
// the script returns for each combination of canned agent results.
//
// It also guards two things the template renderer and the runtime are strict about:
// no `{{…}}` token (upgrade.mjs render exits 3 on any unknown one), and every `phase:`
// an agent is assigned to exists in the script's `meta.phases`.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
let failed = 0;
const check = (cond, msg) => {
  if (!cond) {
    failed++;
    console.error(`FAIL ${msg}`);
  }
};
const eq = (a, b, msg) => check(JSON.stringify(a) === JSON.stringify(b), `${msg}\n   got:      ${JSON.stringify(a)}\n   expected: ${JSON.stringify(b)}`);

const WORKFLOW_DIRS = ["lite/.claude/workflows", "full-overlay/.claude/workflows"];
const scripts = WORKFLOW_DIRS.filter((d) => existsSync(join(REPO, d))).flatMap((d) =>
  readdirSync(join(REPO, d))
    .filter((f) => f.endsWith(".mjs") || f.endsWith(".js"))
    .map((f) => join(d, f)),
);
// Saved workflows (invoked by NAME from .claude/workflows/) are discovered only with a
// `.js` extension — verified against Claude Code 2.1.322: a `.mjs` file there is invisible
// to `Workflow({ name })`. Scripts invoked by scriptPath may use either.
for (const d of WORKFLOW_DIRS.filter((d) => d.endsWith(".claude/workflows") && existsSync(join(REPO, d)))) {
  for (const f of readdirSync(join(REPO, d))) check(f.endsWith(".js"), `${d}/${f}: saved workflows must end in .js or Workflow({ name }) cannot find them`);
}
check(scripts.length >= 3, `expected at least 3 workflow scripts, found ${scripts.length}`);

// Compile a workflow script the way the runtime does: `meta` is a leading export, the
// rest is an async function body (top-level await and `return` are legal there).
function compile(rel) {
  const src = readFileSync(join(REPO, rel), "utf8");
  check(/^export const meta = \{/m.test(src), `${rel}: no \`export const meta = {\``);
  const body = src.replace(/^export const meta = /m, "const meta = ") + "\n;return undefined;";
  let fn;
  try {
    fn = new AsyncFunction("agent", "parallel", "pipeline", "phase", "log", "args", "budget", "workflow", "__meta", body.replace(/\n;return undefined;$/, "\n"));
  } catch (e) {
    check(false, `${rel}: does not parse — ${e.message}`);
    return null;
  }
  // Second compile that only returns meta, to read it without running the body.
  const metaSrc = src.slice(src.indexOf("export const meta = ") + "export const meta = ".length);
  let depth = 0,
    end = -1;
  for (let i = 0; i < metaSrc.length; i++) {
    if (metaSrc[i] === "{") depth++;
    else if (metaSrc[i] === "}" && --depth === 0) {
      end = i + 1;
      break;
    }
  }
  let meta = null;
  try {
    meta = new Function(`return (${metaSrc.slice(0, end)})`)();
  } catch (e) {
    check(false, `${rel}: meta is not a pure literal — ${e.message}`);
  }
  return { src, fn, meta };
}

// Stub runtime with the documented semantics: parallel() never rejects (a throwing thunk
// → null); pipeline() runs each item through every stage independently, passing
// (prev, item, index), and a throwing stage drops that item to null.
function runtime(handler) {
  const calls = [];
  const logs = [];
  const agent = async (prompt, opts = {}) => {
    calls.push({ label: opts.label, agentType: opts.agentType, phase: opts.phase, hasSchema: !!opts.schema, model: opts.model, effort: opts.effort, prompt });
    return handler({ prompt, ...opts }, calls.length);
  };
  const parallel = (thunks) => Promise.all(thunks.map((t) => Promise.resolve().then(t).catch(() => null)));
  const pipeline = (items, ...stages) =>
    Promise.all(
      items.map(async (item, i) => {
        let prev = item;
        try {
          for (const [n, stage] of stages.entries()) prev = await stage(n === 0 ? item : prev, item, i);
          return prev;
        } catch {
          return null;
        }
      }),
    );
  return { calls, logs, agent, parallel, pipeline, phase: () => {}, log: (m) => logs.push(m) };
}
async function run(compiled, args, handler) {
  const rt = runtime(handler);
  const budget = { total: null, spent: () => 0, remaining: () => Infinity };
  let result, error;
  try {
    result = await compiled.fn(rt.agent, rt.parallel, rt.pipeline, rt.phase, rt.log, args, budget, async () => null);
  } catch (e) {
    error = e;
  }
  return { result, error, calls: rt.calls, logs: rt.logs };
}

// ---- static guards over every workflow script -------------------------------------
const compiled = {};
for (const rel of scripts) {
  const c = compile(rel);
  if (!c) continue;
  compiled[rel] = c;
  const token = c.src.match(/\{\{[^}]*\}\}/);
  check(!token, `${rel}: contains a \`${token?.[0]}\` token — the template renderer rejects it (upgrade.mjs render exit 3)`);
  check(c.meta && typeof c.meta.name === "string" && c.meta.name, `${rel}: meta.name missing`);
  check(c.meta && typeof c.meta.description === "string" && c.meta.description, `${rel}: meta.description missing`);
  const titles = new Set((c.meta?.phases ?? []).map((p) => p.title));
  for (const m of c.src.matchAll(/phase:\s*'([^']+)'/g)) check(titles.has(m[1]), `${rel}: agent assigned to phase '${m[1]}' which is not in meta.phases`);
  for (const m of c.src.matchAll(/^phase\('([^']+)'\)/gm)) check(titles.has(m[1]), `${rel}: phase('${m[1]}') is not in meta.phases`);
  for (const m of c.src.matchAll(/agentType:\s*'([^']+)'/g)) {
    const def = ["lite", "full-overlay"].some((t) => existsSync(join(REPO, t, ".claude/agents", `${m[1]}.md`)));
    check(def, `${rel}: agentType '${m[1]}' has no .claude/agents/${m[1]}.md in either tier`);
  }
}

// ---- design-review ----------------------------------------------------------------
{
  const c = compiled["lite/.claude/workflows/design-review.js"];
  check(!!c, "design-review.js not found");
  if (c) {
    const base = { kind: "proposal", artifact: "/r/docs/proposals/001-x.md", repoRoot: "/r", lenses: ["feasibility", "architecture"] };
    const review = (lens, score, findings = []) => ({ lens, score, summary: "s", findings, reviewed_by: { provider: "claude", model: "opus", via: "claude", reason: "budget" } });
    const F = (severity) => ({ severity, claim: "c", evidence: "a.js:1", fix: "f" });
    const lensOf = (o) => o.label.split(":")[1].split("#")[0];

    // clean pass: no findings → no verifier dispatched
    let r = await run(c, base, (o) => review(lensOf(o), 8));
    check(r.result?.pass === true, "design-review: clean panel should pass");
    eq(r.calls.map((x) => x.agentType), ["design-reviewer", "design-reviewer"], "design-review: one reviewer per lens, no verifiers when there are no findings");
    check(r.calls.every((x) => x.hasSchema), "design-review: every agent call carries a schema");
    check(r.calls[0].prompt.includes("/r/docs/proposals/001-x.md") && r.calls[0].prompt.includes("feasibility"), "design-review: reviewer prompt names the artifact and its lens");

    // the first lens is the cross-provider slot; each reviewer is told its panel index
    check(r.calls[0].prompt.includes("--panel-index 0") && r.calls[1].prompt.includes("--panel-index 1"), "design-review: each reviewer command carries its 0-based panel index");
    // reviewed_by is threaded to the result, so a degraded lens is never silent
    r = await run(c, base, (o) => ({ ...review(lensOf(o), 8), reviewed_by: lensOf(o) === "feasibility" ? { provider: "gemini", model: "gemini-4-neon-high", via: "agy" } : { provider: "claude", model: "opus", via: "claude", reason: "budget" } }));
    eq(r.result?.lenses.map((l) => l.reviewed_by?.reason ?? null), [null, "budget"], "design-review: reviewed_by (and its reason) reach the returned lenses");

    // low score fails that lens only
    r = await run(c, base, (o) => review(lensOf(o), lensOf(o) === "architecture" ? 6 : 9));
    check(r.result?.pass === false, "design-review: a lens below 7 fails the gate");
    eq(r.result?.failing, ["architecture"], "design-review: failing lists exactly the low lens");

    // confirmed blocker fails even at a high score; minor is never verified
    r = await run(c, base, (o) => {
      if (o.agentType === "finding-verifier") return { verdict: "confirmed", evidence: "a.js:1", note: "n" };
      return review(lensOf(o), 9, lensOf(o) === "feasibility" ? [F("blocker"), F("minor")] : []);
    });
    check(r.result?.pass === false, "design-review: a confirmed blocker fails the gate");
    eq(r.calls.filter((x) => x.agentType === "finding-verifier").length, 1, "design-review: minor findings are not sent to a verifier");
    eq(r.result?.counts, { raised: 2, confirmed: 1, refuted: 0, downgraded: 0, unverified: 0 }, "design-review: counts for confirmed blocker + minor");

    // refuted blocker is dropped → pass
    r = await run(c, base, (o) => {
      if (o.agentType === "finding-verifier") return { verdict: "refuted", evidence: "a.js:9", note: "handled" };
      return review(lensOf(o), 8, lensOf(o) === "feasibility" ? [F("blocker")] : []);
    });
    check(r.result?.pass === true, "design-review: a refuted blocker does not fail the gate");
    const feas = r.result?.lenses.find((l) => l.lens === "feasibility");
    eq([feas?.findings.length, feas?.refuted.length], [0, 1], "design-review: refuted finding moves out of findings into refuted");

    // downgrade lowers severity
    r = await run(c, base, (o) => {
      if (o.agentType === "finding-verifier") return { verdict: "downgrade-major", evidence: "e", note: "n" };
      return review(lensOf(o), 8, lensOf(o) === "feasibility" ? [F("blocker")] : []);
    });
    check(r.result?.pass === true, "design-review: a blocker downgraded to major no longer fails the gate");
    eq(r.result?.lenses[0].findings[0].severity, "major", "design-review: downgrade rewrites the severity");
    eq(r.result?.lenses[0].findings[0].raised_as, "blocker", "design-review: downgrade keeps what it was raised as");

    // a reviewer that never returns is a lens that did not run — never a pass
    r = await run(c, base, (o) => (lensOf(o) === "architecture" ? null : review(lensOf(o), 9)));
    check(r.result?.pass === false, "design-review: a dead reviewer must fail the gate");
    eq(r.result?.failing, ["architecture"], "design-review: the dead lens is the failing one");
    check(r.result?.lenses.find((l) => l.lens === "architecture")?.died === true, "design-review: dead lens is marked died");

    // a wrapper whose runner failed returns something, but no review ran — whatever score it made up (1.39.0)
    for (const [label, bad] of [["runner_error", { lens: "architecture", score: 9, summary: "s", findings: [], runner_error: { exit: 5, error: "quota", reason: "quota" } }], ["no reviewed_by", { lens: "architecture", score: 9, summary: "looks fine", findings: [F("blocker")] }]]) {
      r = await run(c, base, (o) => (lensOf(o) === "architecture" ? bad : review(lensOf(o), 9)));
      const arch = r.result?.lenses.find((l) => l.lens === "architecture");
      eq([r.result?.pass, r.result?.failing, arch?.died, arch?.findings.length], [false, ["architecture"], true, 0], `design-review: ${label} → the lens did not run and the gate fails`);
      check(r.calls.every((x) => x.agentType !== "finding-verifier"), `design-review: ${label} → nothing from it is verified`);
    }

    // a verifier that never returns leaves the finding unverified (not confirmed)
    r = await run(c, base, (o) => {
      if (o.agentType === "finding-verifier") return null;
      return review(lensOf(o), 8, lensOf(o) === "feasibility" ? [F("blocker")] : []);
    });
    eq(r.result?.counts.unverified, 1, "design-review: dead verifier → finding is unverified");
    check(r.result?.pass === true, "design-review: an unverified blocker is carried, not treated as confirmed");
    check(r.result?.lenses[0].findings.length === 1, "design-review: an unverified finding is still reported");

    // plan kind passes the sprint files to the reviewer
    r = await run(c, { ...base, kind: "plan", lenses: ["coverage"], sprintFiles: ["/r/docs/sprints/backlog/S-001-a.md"] }, (o) => review(lensOf(o), 9));
    check(r.calls[0].prompt.includes("/r/docs/sprints/backlog/S-001-a.md"), "design-review: plan kind names the sprint files in the prompt");

    // argument validation
    for (const bad of [{ ...base, kind: "code" }, { ...base, lenses: [] }, { ...base, artifact: "" }]) {
      r = await run(c, bad, () => review("x", 9));
      check(r.error instanceof Error, `design-review: bad args should throw (${JSON.stringify(bad).slice(0, 60)}…)`);
    }
  }
}

// ---- plan-flow --------------------------------------------------------------------
{
  const c = compiled["full-overlay/.claude/workflows/plan-flow.js"];
  check(!!c, "plan-flow.js not found");
  if (c) {
    const ROUTING = { roles: { planner: { model: "opus", effort: "high" }, "brief-auditor": { model: "sonnet", effort: "medium" }, arbiter: { model: "opus", effort: "xhigh" } } };
    const args = (ids, extra = {}) => ({ waveId: "W-1", repoRoot: "/r", rosterSummary: "roster", routing: ROUTING, members: ids.map((s) => ({ sprint: s, file: `/r/wt/${s}.md`, landedSince: "none" })), ...extra });
    const verdict = (v, questions = [], extra = {}) => ({ verdict: v, touches_delta: "unchanged", staleness: [], contract_drift: "none", proposal_drift: "none", questions, cross_sprint: "none", ...extra });
    const audit = (v, blocking = []) => ({ verdict: v, lint: "SUMMARY plan-check: ok", blocking, assumptions: [] });
    const Q = (id) => ({ id, question: `q ${id}?`, options: ["a", "b"], recommended: "a — simpler" });
    const types = (r) => r.calls.map((x) => x.label);

    // sufficient first time
    let r = await run(c, args(["S-001"]), (o) => (o.agentType === "brief-auditor" ? audit("SUFFICIENT") : verdict("READY")));
    eq(types(r), ["plan:S-001", "audit:S-001"], "plan-flow: planner then one auditor");
    eq([r.result?.verdicts[0].audit.verdict, r.result?.uncertified, r.result?.missing, r.result?.decided, r.result?.ask], ["SUFFICIENT", [], [], [], []], "plan-flow: sufficient brief is certified, nothing to decide");

    // insufficient → repair → sufficient
    let audits = 0;
    r = await run(c, args(["S-001"]), (o) => {
      if (o.agentType === "brief-auditor") return ++audits === 1 ? audit("INSUFFICIENT", ["deliverable 2 — which table?"]) : audit("SUFFICIENT");
      return verdict("READY");
    });
    eq(types(r), ["plan:S-001", "audit:S-001", "repair:S-001", "audit:S-001 (re-audit)"], "plan-flow: insufficient audit triggers exactly one repair + re-audit");
    check(r.calls[2].prompt.includes("Audit-repair mode") && r.calls[2].prompt.includes("which table?"), "plan-flow: repair prompt carries the auditor's blocking list");
    check(!r.calls[0].prompt.includes("Audit-repair mode"), "plan-flow: first planner prompt is not in repair mode");
    eq(r.result?.uncertified, [], "plan-flow: repaired brief is certified");

    // still insufficient after the repair round → uncertified
    r = await run(c, args(["S-001"]), (o) => (o.agentType === "brief-auditor" ? audit("INSUFFICIENT", ["x"]) : verdict("READY_WITH_QUESTIONS")));
    eq(r.result?.uncertified, ["S-001"], "plan-flow: a brief insufficient after repair is uncertified");
    eq(types(r).length, 4, "plan-flow: no third audit round");

    // NOT_READY is never audited
    r = await run(c, args(["S-001"]), (o) => (o.agentType === "brief-auditor" ? audit("SUFFICIENT") : verdict("NOT_READY")));
    eq(types(r), ["plan:S-001"], "plan-flow: a NOT_READY verdict is not audited");
    eq(r.result?.verdicts[0].audit, null, "plan-flow: NOT_READY carries audit null");

    // dead planner → missing; dead auditor → unaudited, which is not sufficient
    r = await run(c, args(["S-001", "S-002"]), (o) => {
      if (o.agentType === "brief-auditor") return null;
      return o.label === "plan:S-001" ? null : verdict("READY");
    });
    eq(r.result?.missing, ["S-001"], "plan-flow: a dead planner is reported missing (not as a verdict with no fields)");
    eq(r.result?.uncertified, ["S-002"], "plan-flow: a dead auditor leaves the brief uncertified");

    // routing reaches the calls
    r = await run(c, args(["S-001"]), (o) => (o.agentType === "brief-auditor" ? audit("SUFFICIENT") : verdict("READY")));
    eq(r.calls.map((x) => [x.agentType, x.model, x.effort]), [["sprint-planner", "opus", "high"], ["brief-auditor", "sonnet", "medium"]], "plan-flow: routing.json models are passed");
    r = await run(c, { ...args(["S-001"]), routing: undefined }, (o) => (o.agentType === "brief-auditor" ? audit("SUFFICIENT") : verdict("READY")));
    eq(r.calls.map((x) => x.model), [undefined, undefined], "plan-flow: without routing the agent definitions' own pins apply");

    // Decide: gated → each question gets an arbiter ruling; decided vs ask are split
    r = await run(c, args(["S-001"]), (o) => {
      if (o.agentType === "brief-auditor") return audit("SUFFICIENT");
      if (o.agentType === "arbiter") {
        if (o.label.endsWith("Q-A")) return { class: "taste", decision: "a", principle: "KISS", rejected: "b", undo: "swap", record: "- 2026-11-12 (wave, taste, arbiter): a — principle: KISS — rejected: b — undo: swap" };
        if (o.label.endsWith("Q-B")) return { class: "reserved", decision: "", principle: "security posture", record: "", ask_user: { question: "relax auth?", stake: "exposure", options: ["x", "y"], recommended: "x" } };
        return null; // Q-C: the arbiter never returned
      }
      return verdict("READY_WITH_QUESTIONS", [Q("Q-A"), Q("Q-B"), Q("Q-C")]);
    });
    eq(types(r), ["plan:S-001", "audit:S-001", "decide:S-001:Q-A", "decide:S-001:Q-B", "decide:S-001:Q-C"], "plan-flow: one arbiter per open question");
    eq(r.result?.decided.map((d) => [d.sprint, d.id, d.class]), [["S-001", "Q-A", "taste"]], "plan-flow: taste ruling comes back decided, with its record");
    check(r.result?.decided[0].record.includes("(wave, taste, arbiter)"), "plan-flow: the decided entry carries the record line");
    eq(r.result?.ask.map((a) => [a.id, a.class, a.question]), [["Q-B", "reserved", "relax auth?"], ["Q-C", "unclassified", "q Q-C?"]], "plan-flow: reserved and un-ruled questions go to the user — none is dropped");
    check(r.calls.filter((x) => x.agentType === "arbiter").every((x) => x.model === "opus" && x.effort === "xhigh"), "plan-flow: arbiter runs on its routed model");

    // Decide: interactive → no arbiter; every question is the user's
    r = await run(c, args(["S-001"], { autonomy: "interactive" }), (o) => (o.agentType === "brief-auditor" ? audit("SUFFICIENT") : verdict("READY_WITH_QUESTIONS", [Q("Q-A")])));
    check(!r.calls.some((x) => x.agentType === "arbiter"), "plan-flow: interactive runs do not consult the arbiter");
    eq([r.result?.decided.length, r.result?.ask.length], [0, 1], "plan-flow: interactive → all questions asked");

    // proposal drift: reserved in every mode, asked first, never sent to the arbiter
    for (const autonomy of ["gated", "interactive"]) {
      r = await run(c, args(["S-001", "S-002"], { autonomy }), (o) => {
        if (o.agentType === "brief-auditor") return audit("SUFFICIENT");
        if (o.agentType === "arbiter") return { class: "taste", decision: "a", principle: "KISS", rejected: "b", undo: "swap", record: "- 2026-11-12 (wave, taste, arbiter): a — principle: KISS — rejected: b — undo: swap" };
        return o.label === "plan:S-001" ? verdict("READY_WITH_QUESTIONS", [Q("Q-A")], { proposal_drift: "deliverable 2 builds per-tenant caches — Non-Goal 2 of proposal 041" }) : verdict("READY", [], { proposal_drift: "none" });
      });
      const pd = r.result?.ask.filter((a) => a.id === "PROPOSAL") ?? [];
      eq(pd.map((a) => [a.sprint, a.class]), [["S-001", "reserved"]], `plan-flow (${autonomy}): proposal drift is one reserved ask, only for the drifting sprint`);
      check(r.result?.ask[0]?.id === "PROPOSAL" && /Non-Goal 2 of proposal 041/.test(pd[0]?.question ?? ""), `plan-flow (${autonomy}): the drift is asked first and names what it contradicts`);
      check(!r.calls.some((x) => x.label.includes("PROPOSAL")), `plan-flow (${autonomy}): no arbiter rules on proposal drift`);
    }
    check(/required: \[[^\]]*'proposal_drift'/.test(c.src), "plan-flow: the verdict schema requires proposal_drift");

    // ---- routes (plan-route.mjs): `audit` reads cold first, the planner only if it fails ----
    const withRoute = (ids, route, extra = {}) => ({ ...args(ids, extra), members: ids.map((x) => ({ sprint: x, file: `/r/wt/${x}.md`, landedSince: "none", ...(route ? { route } : {}) })) });
    const aud = (v, blocking = [], extra = {}) => ({ verdict: v, lint: "SUMMARY plan-check: ok", blocking, assumptions: [], tier: "standard", tier_reason: "follows src/a.js:3 — same shape", questions: [], ...extra });

    // sufficient on the audit route: no planner at all
    r = await run(c, withRoute(["S-001"], "audit"), (o) => (o.agentType === "brief-auditor" ? aud("SUFFICIENT") : verdict("READY")));
    eq(types(r), ["audit:S-001"], "plan-flow audit route: a SUFFICIENT audit certifies with no planner run");
    check(r.calls[0].prompt.includes("Route: audit") && r.calls[0].prompt.includes("Audit route"), "plan-flow audit route: the auditor is told it stands in for the planner");
    eq(r.calls.map((x) => [x.agentType, x.model, x.effort]), [["brief-auditor", "sonnet", "high"]], "plan-flow audit route: the first read keeps the routed model and runs at high effort (default when routing.json has no brief-auditor-first)");
    r = await run(c, { ...withRoute(["S-001"], "audit"), routing: { roles: { ...ROUTING.roles, "brief-auditor-first": { model: "opus", effort: "xhigh" } } } }, () => aud("SUFFICIENT"));
    eq(r.calls.map((x) => [x.model, x.effort]), [["opus", "xhigh"]], "plan-flow audit route: routing.json's brief-auditor-first overrides the default");
    r = await run(c, { ...withRoute(["S-001"], "audit"), routing: undefined }, () => aud("SUFFICIENT"));
    eq(r.calls.map((x) => [x.model, x.effort]), [[undefined, "high"]], "plan-flow audit route: without routing the effort is still high and the model is the definition's");
    {
      const shipped = JSON.parse(readFileSync(join(REPO, "full-overlay/scripts/sprint/routing.json"), "utf8")).roles;
      eq([shipped["brief-auditor-first"]?.model === shipped["brief-auditor"].model, shipped["brief-auditor-first"]?.effort, shipped["brief-auditor"].effort], [true, "high", "medium"], "routing.json: brief-auditor-first is the auditor's model at high, the ordinary audit stays medium");
    }
    eq(r.result?.verdicts.map((v) => [v.sprint, v.verdict, v.tier, v.route, v.planner_ran, v.audit.verdict]), [["S-001", "READY", "standard", "audit", false, "SUFFICIENT"]], "plan-flow audit route: the verdict is shaped like a planner's, with route and planner_ran");
    eq(r.result?.routes, [{ sprint: "S-001", route: "audit", planner_ran: false, outcome: "audit-only" }], "plan-flow audit route: the return says which route and that no planner ran");
    eq([r.result?.certified_by_audit, r.result?.uncertified, r.result?.missing], [[{ sprint: "S-001", tier: "standard", tier_reason: "follows src/a.js:3 — same shape" }], [], []], "plan-flow audit route: the orchestrator is told to stamp plan_date for it");
    check(/required: \[[^\]]*'tier', 'tier_reason', 'questions'\]/.test(c.src) || /AUDIT_ROUTE_SCHEMA = \{[\s\S]*'tier', 'tier_reason', 'questions'/.test(c.src), "plan-flow: the audit-route schema requires tier, tier_reason and questions");
    let seenSchema;
    r = await run(c, withRoute(["S-001"], "audit"), (o) => ((seenSchema = o.schema), aud("SUFFICIENT")));
    eq(seenSchema?.required.includes("tier") && seenSchema?.required.includes("questions"), true, "plan-flow audit route: the auditor is dispatched with the audit-route schema");
    r = await run(c, withRoute(["S-001"], "plan"), (o) => ((seenSchema = o.agentType === "brief-auditor" ? o.schema : seenSchema), o.agentType === "brief-auditor" ? audit("SUFFICIENT") : verdict("READY")));
    eq(seenSchema?.required.includes("tier"), false, "plan-flow plan route: the plain audit schema, as before");
    eq(r.calls.filter((x) => x.agentType === "brief-auditor").map((x) => [x.model, x.effort]), [["sonnet", "medium"]], "plan-flow plan route: the audit stays at the routed medium effort");

    // cross-sprint signals raised by an audit-only member reach the run's return, in the planner's shape
    r = await run(c, withRoute(["S-001"], "audit"), (o) => aud("SUFFICIENT", [], { cross_sprint: "needs edits to src/shared.js claimed by S-002", contract_drift: "S-002: brief expects build(opts) but S-002 Produces build(opts, ctx)" }));
    eq(types(r), ["audit:S-001"], "plan-flow audit route: a signal alone does not send the member to the planner");
    eq([r.result?.verdicts[0].cross_sprint, r.result?.verdicts[0].contract_drift, r.result?.verdicts[0].audit.verdict, r.result?.certified_by_audit.length], ["needs edits to src/shared.js claimed by S-002", "S-002: brief expects build(opts) but S-002 Produces build(opts, ctx)", "SUFFICIENT", 1], "plan-flow audit route: CROSS_SPRINT and CONTRACT_DRIFT from the auditor land on the verdict Step 2c reads");
    check(r.calls[0].prompt.includes("Wave roster: roster"), "plan-flow audit route: the auditor is handed the wave roster");
    check(/required: \[[^\]]*'contract_drift', 'cross_sprint'\]/.test(c.src), "plan-flow audit route: the audit-route schema requires contract_drift and cross_sprint");
    r = await run(c, withRoute(["S-001"], "audit"), () => aud("SUFFICIENT"));
    eq([r.result?.verdicts[0].cross_sprint, r.result?.verdicts[0].contract_drift], ["none", "none"], "plan-flow audit route: no signal reads as none");
    // a signal that makes the brief unexecutable is the auditor's blocking item, and the planner then sees it
    r = await run(c, withRoute(["S-001"], "audit"), (o) => (o.agentType === "brief-auditor" ? aud("INSUFFICIENT", ["cannot run: S-002 deletes the file this brief edits"], { cross_sprint: "S-002 deletes src/a.js" }) : verdict("READY", [], { cross_sprint: "S-002 deletes src/a.js" })));
    check(r.calls[1].prompt.includes("S-002 deletes the file") && r.result?.verdicts[0].cross_sprint === "S-002 deletes src/a.js", "plan-flow audit route: a blocking signal goes to the planner, whose own report then carries it");

    // the auditor's open questions reach the arbiter, with no planner in between
    r = await run(c, withRoute(["S-001"], "audit"), (o) => {
      if (o.agentType === "brief-auditor") return aud("SUFFICIENT", [], { questions: [Q("Q-A")] });
      if (o.agentType === "arbiter") return { class: "taste", decision: "a", principle: "KISS", rejected: "b", undo: "swap", record: "- 2026-12-15 (wave, taste, arbiter): a" };
      return verdict("READY");
    });
    eq(types(r), ["audit:S-001", "decide:S-001:Q-A"], "plan-flow audit route: open questions go to the arbiter without a planner");
    eq([r.result?.verdicts[0].verdict, r.result?.decided.length, r.result?.certified_by_audit.length], ["READY_WITH_QUESTIONS", 1, 1], "plan-flow audit route: a brief with decision-ready questions is READY_WITH_QUESTIONS");
    check(r.calls[1].prompt.includes("A brief-auditor found this question open"), "plan-flow audit route: the arbiter is told who raised the question");

    // insufficient → the planner, given the auditor's list, then exactly one re-audit
    audits = 0;
    r = await run(c, withRoute(["S-001"], "audit"), (o) => {
      if (o.agentType === "brief-auditor") return ++audits === 1 ? aud("INSUFFICIENT", ["deliverable 2 — which table?"]) : audit("SUFFICIENT");
      return verdict("READY");
    });
    eq(types(r), ["audit:S-001", "plan:S-001", "audit:S-001 (re-audit)"], "plan-flow audit route: insufficient → one planner pass → one re-audit");
    check(r.calls[1].prompt.includes("A cold-read audit came first") && r.calls[1].prompt.includes("which table?") && !r.calls[1].prompt.includes("Audit-repair mode"), "plan-flow audit route: the planner runs its full pass and is handed the blocking list");
    check(r.calls[0].prompt.includes("Route: audit") && !r.calls[2].prompt.includes("Route: audit"), "plan-flow audit route: only the first read is on the audit route");
    eq(r.calls.filter((x) => x.agentType === "brief-auditor").map((x) => x.effort), ["high", "medium"], "plan-flow audit route: the re-audit after the planner is back at the routed medium effort");
    eq(r.result?.routes, [{ sprint: "S-001", route: "audit", planner_ran: true, outcome: "audit-then-planned" }], "plan-flow audit route: the return says the planner ran");
    eq([r.result?.certified_by_audit, r.result?.uncertified], [[], []], "plan-flow audit route: a planned-then-audited brief is not stamped by the orchestrator (the planner set plan_date)");

    // still insufficient after the planner → uncertified, no third read
    r = await run(c, withRoute(["S-001"], "audit"), (o) => (o.agentType === "brief-auditor" ? aud("INSUFFICIENT", ["x"]) : verdict("READY")));
    eq([types(r), r.result?.uncertified], [["audit:S-001", "plan:S-001", "audit:S-001 (re-audit)"], ["S-001"]], "plan-flow audit route: insufficient twice is uncertified, with no further round");

    // the planner says NOT_READY after a failed audit: not audited again
    audits = 0;
    r = await run(c, withRoute(["S-001"], "audit"), (o) => (o.agentType === "brief-auditor" ? aud("INSUFFICIENT", ["x"]) : verdict("NOT_READY")));
    eq([types(r), r.result?.verdicts[0].audit], [["audit:S-001", "plan:S-001"], null], "plan-flow audit route: NOT_READY from the planner is not re-audited");

    // a dead auditor on the audit route falls back to the planner, then the usual audit
    audits = 0;
    r = await run(c, withRoute(["S-001"], "audit"), (o) => {
      if (o.agentType === "brief-auditor") return ++audits === 1 ? null : audit("SUFFICIENT");
      return verdict("READY");
    });
    eq(types(r), ["audit:S-001", "plan:S-001", "audit:S-001"], "plan-flow audit route: an auditor that never returns is not a certificate — the planner runs, then a normal audit");
    check(!r.calls[1].prompt.includes("A cold-read audit came first"), "plan-flow audit route: no auditor list to hand the planner when the auditor died");
    eq(r.result?.routes[0].outcome, "audit-then-planned", "plan-flow audit route: that member is reported as having needed the planner");

    // a dead planner after a failed audit is `missing`, as before
    r = await run(c, withRoute(["S-001"], "audit"), (o) => (o.agentType === "brief-auditor" ? aud("INSUFFICIENT", ["x"]) : null));
    eq([r.result?.missing, r.result?.verdicts.length], [["S-001"], 0], "plan-flow audit route: a dead planner is reported missing");

    // no route / route "plan" / any other value = today's behaviour exactly
    for (const route of [undefined, "plan", "skip", "bogus"]) {
      r = await run(c, withRoute(["S-001"], route), (o) => (o.agentType === "brief-auditor" ? audit("SUFFICIENT") : verdict("READY")));
      eq(types(r), ["plan:S-001", "audit:S-001"], `plan-flow: route ${JSON.stringify(route)} runs the planner first, as before routes existed`);
      check(!r.calls[1].prompt.includes("Route: audit"), `plan-flow: route ${JSON.stringify(route)} does not tell the auditor it is on the audit route`);
      eq(r.result?.routes, [{ sprint: "S-001", route: "plan", planner_ran: true, outcome: "planned" }], `plan-flow: route ${JSON.stringify(route)} is reported as planned`);
    }

    // members are independent: one audit-only, one planned, one audit-then-planned
    const seen = {};
    r = await run(c, { ...args(["S-001", "S-002", "S-003"]), members: [{ sprint: "S-001", file: "/r/wt/S-001.md", route: "audit" }, { sprint: "S-002", file: "/r/wt/S-002.md", route: "plan" }, { sprint: "S-003", file: "/r/wt/S-003.md", route: "audit" }] }, (o) => {
      const sp = o.label.split(":")[1].split(" ")[0];
      if (o.agentType === "brief-auditor") {
        seen[sp] = (seen[sp] || 0) + 1;
        return sp === "S-003" && seen[sp] === 1 ? aud("INSUFFICIENT", ["gap"]) : sp === "S-001" ? aud("SUFFICIENT") : audit("SUFFICIENT");
      }
      return verdict("READY");
    });
    eq(r.result?.routes.map((x) => [x.sprint, x.outcome]), [["S-001", "audit-only"], ["S-002", "planned"], ["S-003", "audit-then-planned"]], "plan-flow: each member takes its own route in one run");
    eq(r.calls.filter((x) => x.agentType === "sprint-planner").length, 2, "plan-flow: the planner ran for two of three members");
    eq(r.result?.certified_by_audit.map((x) => x.sprint), ["S-001"], "plan-flow: only the audit-only member is for the orchestrator to stamp");

    r = await run(c, { ...args([]), members: [] }, () => null);
    check(r.error instanceof Error, "plan-flow: empty roster throws");
    // the planner must return the tier it assigned and why — the schema enforces it
    check(/required: \[[^\]]*'tier', 'tier_reason'/.test(c.src) && /enum: \['routine', 'standard', 'complex', 'critical'\]/.test(c.src), "plan-flow: the verdict schema requires tier (one of four) and tier_reason");
  }
}

// ---- sprint-flow ------------------------------------------------------------------
{
  const c = compiled["full-overlay/.claude/workflows/sprint-flow.js"];
  check(!!c, "sprint-flow.js not found");
  if (c) {
    const SHIPPED = JSON.parse(readFileSync(join(REPO, "full-overlay/scripts/sprint/routing.json"), "utf8"));
    // decider off = the v1.27.0 arbiter path that the older assertions pin
    const ROUTING = { ...SHIPPED, decider: { ...SHIPPED.decider, enabled: false } };
    const A = (extra = {}, sprint = {}) => ({ waveId: "W-1", repoRoot: "/r", ledgerDir: "/r/l/", routing: ROUTING, sprint: { id: "S-001", worktree: "/r/wt/S-001-x", risk: "low", tier: "standard", ...sprint }, ...extra });
    const st = (status, extra = {}) => ({ status, sprint: "S-001", worktree: "/r/wt/S-001-x", commits: ["abc S-001: thing"], gate: "gate ok", close_check: "SUMMARY ok", concerns: "", ...extra });
    // cross-review.mjs writes reviewed_by on exit 0 and only then: a canned review that ran carries it
    const BY = { provider: "gemini", model: "gemini-4-neon-high", via: "agy" };
    const clean = { findings: [], summary: "no material issues found", reviewed_by: BY };
    const F = (sev, loc = "src/a.ts:3", desc = "null path") => ({ severity: sev, confidence: 8, location: loc, quote: "x = y.z", description: desc, fix: "guard it" });
    const labels = (r) => r.calls.map((x) => x.label);
    const kind = (o) => o.label.split(":")[0];
    // script: a function per call kind; exec results consumed in order
    // The Doc-sync phase (doc-sync agent + the executor's close stage) runs on every path that
    // reaches review; unless a test scripts them, they answer "nothing to sync" and DONE.
    const SYNC = { docs_synced: "none: no doc references the change", new_docs_registered: "none: no new docs", adr_check: "none: no new decision", doc_edits: [], adr_needed: "no", evidence: "ok" };
    const STAGE = { exec: "execute", close: "close", fix: "fix" };
    const play = (script) => {
      const n = {};
      const all = { "doc-sync": SYNC, close: st("DONE"), ...script };
      return (o) => {
        const k = kind(o);
        n[k] = (n[k] ?? 0) + 1;
        const h = all[k];
        if (h === undefined) throw new Error(`unexpected agent call ${o.label}`);
        const v = typeof h === "function" ? h(o, n[k]) : Array.isArray(h) ? h[Math.min(n[k], h.length) - 1] : h;
        // a verifier returns one entry per finding id its prompt names: a script that scripts one flat
        // verdict / result answers every id in the prompt with it (a script giving `verdicts` / `results`
        // itself is passed through untouched)
        if (v && (k === "verify" || k === "recheck") && !v.verdicts && !v.results) {
          const ids = [...o.prompt.matchAll(/^(F\d+)$/gm)].map((m) => m[1]);
          return k === "verify" ? { verdicts: ids.map((fid) => ({ id: fid, ...v })) } : { results: ids.map((fid) => ({ id: fid, ...v })) };
        }
        // an executor echoes the stage its prompt names (the schema requires it)
        return v && STAGE[k] && v.status && v.stage === undefined ? { ...v, stage: STAGE[k] } : v;
      };
    };
    // The exec / review / fix assertions below index r.calls; the Doc-sync phase's two calls
    // are kept in r.allCalls and asserted on their own (test 0).
    const runSF = async (...a) => {
      const r = await run(...a);
      r.allCalls = r.calls;
      r.calls = r.calls.filter((x) => !/^(doc-sync|close):/.test(x.label));
      return r;
    };
    const BLOCKED = st("BLOCKED", { question: { question: "which cache?", context: "src/a.ts:1", options: ["lru", "ttl"], default: "lru" } });
    const taste = { class: "taste", decision: "use lru", principle: "ladder rung 2", rejected: "ttl", undo: "swap the import", needs: "none", needs_detail: "", record: "- 2026-11-12 (wave, taste, arbiter): use lru — principle: ladder rung 2 — rejected: ttl — undo: swap the import" };

    // 0. Doc-sync runs inside the run: after execute, before review; the executor ticks the rows.
    {
      const SYNC2 = { ...SYNC, docs_synced: "README.md (deploy section)", doc_edits: [{ path: "README.md", change: "add the watchdog row" }], adr_needed: "a new queue boundary", evidence: "gap: c2 — cites a missing test" };
      const r0 = await runSF(c, A(), play({ exec: st("DONE"), "doc-sync": SYNC2, review: clean }));
      eq(r0.allCalls.map((x) => x.label), ["exec:S-001", "doc-sync:S-001", "close:S-001", "review:S-001:review"], "sprint-flow: execute → doc-sync → close → review");
      eq(r0.result?.status, "READY_TO_LAND", "sprint-flow: a run with a doc-sync pass still lands");
      eq(r0.result?.doc_sync, SYNC2, "sprint-flow: the doc-sync return is handed back for the semantic docs");
      const [ex, ds, cl] = r0.allCalls;
      check(/stage: "execute"/.test(ex.prompt) && /--awaiting-doc-sync/.test(ex.prompt) && /UNCHECKED/.test(ex.prompt), "sprint-flow: the execute stage leaves the doc-sync rows open");
      eq([ds.agentType, ds.model, ds.effort], ["doc-sync", "sonnet", "low"], "sprint-flow: doc-sync runs on its routed model");
      check(ds.prompt.includes('diff main...HEAD'), "sprint-flow: doc-sync is handed the branch diff");
      check(/stage: "close"/.test(cl.prompt) && cl.prompt.includes("README.md: add the watchdog row") && cl.prompt.includes("[x] Docs synced — README.md (deploy section)") && /a new queue boundary/.test(cl.prompt) && /gap: c2/.test(cl.prompt), "sprint-flow: the close stage gets the edits, ADR, evidence gap and annotations");
      check(/never "pending"/.test(cl.prompt) && /IS a finding/.test(r0.allCalls[3].prompt) && !/pending by design/.test(r0.allCalls[3].prompt), "sprint-flow: rows are never ticked pending, and reviewers flag a pending row");
      check(c.src.includes("required: ['status', 'stage',"), "sprint-flow: the executor's status schema requires the stage");
      // doc-sync died → parked, never reviewed
      let r1 = await runSF(c, A(), play({ exec: st("DONE"), "doc-sync": null }));
      eq([r1.result?.status, r1.allCalls.some((x) => x.agentType === "reviewer")], ["PARKED", false], "sprint-flow: a dead doc-sync parks the run before review");
      // a doc outside touches during close → NEEDS_CLAIM
      r1 = await runSF(c, A(), play({ exec: st("DONE"), close: st("NEEDS_CLAIM", { needs_claim_paths: ["README.md"] }) }));
      eq([r1.result?.status, r1.result?.needs_claim_paths], ["NEEDS_CLAIM", ["README.md"]], "sprint-flow: the close stage can return NEEDS_CLAIM");
      // a close-stage DONE that claims another stage was linted leniently → not trusted
      r1 = await runSF(c, A(), play({ exec: st("DONE"), close: st("DONE", { stage: "execute" }) }));
      eq([r1.result?.status, r1.allCalls.some((x) => x.agentType === "reviewer")], ["PARKED", false], "sprint-flow: a stage mismatch parks the run");
      // BLOCKED in the close stage goes to the arbiter and continues the close stage
      r1 = await runSF(c, A(), play({ exec: st("DONE"), close: [BLOCKED, st("DONE")], arbiter: taste, review: clean }));
      eq(r1.allCalls.map((x) => x.label), ["exec:S-001", "doc-sync:S-001", "close:S-001", "arbiter:S-001", "close:S-001", "review:S-001:review"], "sprint-flow: a blocked close stage is arbitrated");
      check(/Close stage/.test(r1.allCalls[4].prompt) && /ANSWER: use lru/.test(r1.allCalls[4].prompt), "sprint-flow: the continued close stage keeps its task and the answer");
    }

    // 1. happy path, low risk
    let r = await runSF(c, A(), play({ exec: st("DONE"), review: clean }));
    eq(labels(r), ["exec:S-001", "review:S-001:review"], "sprint-flow: low-risk happy path is one executor and one reviewer");
    eq([r.result?.status, r.result?.tier, r.result?.tier_assigned, r.result?.review.counts.raised], ["READY_TO_LAND", "standard", "standard", 0], "sprint-flow: clean review → READY_TO_LAND");
    eq(r.result?.outcome, "assigned=standard final=standard runs=1 escalations=0 arbiter=0 fix_rounds=0 findings=0/0", "sprint-flow: the outcome line for a clean run");
    check(r.result?.review_record.length === 2 && r.result.review_record[1] === "- Reviewed by: review — gemini-4-neon-high (gemini via agy)" && /no material issues found/.test(r.result.review_record[0]) && /independent review/.test(r.result.review_record[0]), `sprint-flow: a clean review still yields a record line: ${r.result?.review_record}`);
    eq([r.calls[0].model, r.calls[0].effort, r.calls[1].agentType, r.calls[1].model], ["sonnet", "high", "reviewer", "opus"], "sprint-flow: executor.standard and reviewer run on their routed models");
    check(r.calls[1].prompt.includes('git -C "/r/wt/S-001-x" diff main...HEAD') && !/Execute the sprint/.test(r.calls[1].prompt), "sprint-flow: the reviewer is handed the diff, not the author's reasoning");
    check(r.calls.every((x) => x.hasSchema), "sprint-flow: every agent call is schema-validated");

    // 2. tier: complex starts on the stronger executor
    r = await runSF(c, A({}, { tier: "complex" }), play({ exec: st("DONE"), review: clean }));
    eq([r.calls[0].model, r.calls[0].effort, r.calls[1].model, r.calls[1].effort, r.result?.tier], ["opus", "high", "opus", "high", "complex"], "sprint-flow: a complex sprint starts on executor.complex and is reviewed on the complex reviewer's setting");
    // 2b. every tier fixes model AND effort for executor and reviewer
    for (const [t, ex, rv] of [["routine", ["sonnet", "medium"], ["sonnet", "high"]], ["standard", ["sonnet", "high"], ["opus", "high"]], ["complex", ["opus", "high"], ["opus", "high"]], ["critical", ["opus", "xhigh"], ["opus", "xhigh"]]]) {
      r = await runSF(c, A({}, { tier: t }), play({ exec: st("DONE"), review: clean }));
      eq([[r.calls[0].model, r.calls[0].effort], [r.calls[1].model, r.calls[1].effort], r.result?.tier], [ex, rv, t], `sprint-flow: tier ${t} routes executor and reviewer`);
    }
    // 2c. an unknown or missing tier never starts at the bottom; an unknown HIGH tier starts at the top
    r = await runSF(c, A({}, { tier: "trivial" }), play({ exec: st("DONE"), review: clean }));
    eq([r.result?.tier, r.calls[0].effort], ["standard", "high"], "sprint-flow: an unknown tier runs as standard, not routine");
    r = await runSF(c, A({}, { tier: undefined }), play({ exec: st("DONE"), review: clean }));
    eq(r.result?.tier, "standard", "sprint-flow: a sprint with no tier runs as standard");
    const OLD_ROUTING = { roles: { executor: { standard: { model: "sonnet", effort: "high" }, complex: { model: "opus", effort: "high" } }, reviewer: { model: "opus", effort: "high" }, arbiter: { model: "opus", effort: "xhigh" } }, escalation: ["executor.standard", "executor.complex"] };
    r = await runSF(c, A({ routing: OLD_ROUTING }, { tier: "critical" }), play({ exec: st("DONE"), review: clean }));
    eq([r.result?.tier, r.calls[0].model, r.calls[1].model, r.calls[1].effort], ["complex", "opus", "opus", "high"], "sprint-flow: with a pre-1.14 routing.json a critical sprint starts at the top of the old ladder, and the single reviewer entry still applies");
    r = await runSF(c, A({ routing: OLD_ROUTING }, { tier: "routine" }), play({ exec: st("DONE"), review: clean }));
    eq(r.result?.tier, "standard", "sprint-flow: with a pre-1.14 routing.json a routine sprint runs as standard");

    // 3. BLOCKED → arbiter decides (taste) → a fresh executor continues with the answer
    r = await runSF(c, A(), play({ exec: [BLOCKED, st("DONE")], arbiter: taste, review: clean }));
    eq(labels(r), ["exec:S-001", "arbiter:S-001", "exec:S-001", "review:S-001:review"], "sprint-flow: BLOCKED goes to the arbiter, then the executor continues");
    check(r.calls[2].prompt.includes("ANSWER: use lru") && r.calls[2].prompt.includes(taste.record) && r.calls[2].prompt.includes("You are continuing this sprint"), "sprint-flow: the continuation carries the answer, the record line, and 'read git log first'");
    eq([r.result?.status, r.result?.decisions], ["READY_TO_LAND", [taste.record]], "sprint-flow: arbiter decisions are returned for the record");
    eq([r.calls[1].agentType, r.calls[1].model, r.calls[1].effort], ["arbiter", "opus", "xhigh"], "sprint-flow: the arbiter runs on its routed model");

    // 4. reserved decision → parked for the user; nothing is reviewed or decided for them
    r = await runSF(c, A(), play({ exec: BLOCKED, arbiter: { class: "reserved", decision: "", principle: "security posture", needs: "none", needs_detail: "", record: "", ask_user: { question: "relax auth?", stake: "exposure", options: ["no", "yes"], recommended: "no" } } }));
    eq([r.result?.status, r.result?.question.question, r.result?.question.class, r.result?.decisions], ["PARKED", "relax auth?", "reserved", []], "sprint-flow: a reserved decision parks the sprint with the arbiter's brief");
    check(!labels(r).some((l) => l.startsWith("review")), "sprint-flow: a parked sprint is not reviewed");

    // 5. interactive mode → BLOCKED is the user's, no arbiter
    r = await runSF(c, A({ autonomy: "interactive" }), play({ exec: BLOCKED }));
    eq([labels(r), r.result?.status, r.result?.question.question], [["exec:S-001"], "PARKED", "which cache?"], "sprint-flow: interactive mode never auto-answers");

    // 6. blocked again and again → bounded
    r = await runSF(c, A(), play({ exec: BLOCKED, arbiter: taste }));
    eq([r.result?.status, labels(r).filter((l) => l.startsWith("arbiter")).length], ["PARKED", 2], "sprint-flow: at most two arbiter rounds, then parked");

    // 7. the arbiter's answer needs a claim → back to the orchestrator (only it may touch main)
    r = await runSF(c, A(), play({ exec: BLOCKED, arbiter: { ...taste, needs: "claim", needs_detail: "src/shared.ts" } }));
    eq([r.result?.status, r.result?.needs_claim_paths, r.result?.decisions.length], ["NEEDS_CLAIM", ["src/shared.ts"], 1], "sprint-flow: a decision that needs a claim returns NEEDS_CLAIM with the decision recorded");
    r = await runSF(c, A(), play({ exec: BLOCKED, arbiter: { ...taste, needs: "scope", needs_detail: "adds an endpoint" } }));
    eq([r.result?.status, r.result?.question.class], ["PARKED", "reserved"], "sprint-flow: a decision that changes scope is the user's");

    {
      const ON = (extra = {}, sprint = {}) => A({ routing: SHIPPED, ...extra }, sprint);
      const adm = { allowed: true, reason: "ok", admission: "S-001-abc123", model: "fable", effort: "xhigh" };
      const classed = (o = {}) => ({ ...taste, decision: "", record: "", admission: adm, ...o });
      const rec = "- 2026-12-15 (wave, taste, decider): use lru — principle: p — rejected: ttl — undo: swap the import — by: fable/xhigh, confidence 9/10, second opinion none";
      const settled = (o = {}) => ({ outcome: "decided", settled_by: "decider.mjs", admission: "S-001-abc123", sprint: "S-001", chosen: "a", decision: "use lru", confidence: 9, second_opinion: { status: "none" }, record: rec, ...o });
      const flow = (script, extra, sprint) => runSF(c, ON(extra, sprint), play({ exec: [BLOCKED, st("DONE")], review: clean, ...script }));
      const parked = (r) => [r.result?.status, r.result?.question?.from, r.result?.question?.class, r.result?.decisions];

      let r = await flow({ arbiter: classed(), decider: settled() });
      eq(labels(r), ["exec:S-001", "arbiter:S-001", "decider:S-001", "exec:S-001", "review:S-001:review"], "decider: BLOCKED → arbiter classifies → one decider call → the executor continues");
      eq([r.calls[2].agentType, r.calls[2].model, r.calls[2].effort], ["decider", "fable", "xhigh"], "decider: runs on routing.json's decider role (fable / xhigh)");
      check(/DECIDER MODE: classify only/.test(r.calls[1].prompt) && r.calls[1].prompt.includes('decider.mjs" admit') && /--class taste --tier standard --risk low --options 2/.test(r.calls[1].prompt), "decider: the arbiter is told to classify only and to run admit with the sprint's tier, risk and option count");
      check(r.calls[2].prompt.includes("a) lru") && r.calls[2].prompt.includes("b) ttl") && r.calls[2].prompt.includes("--admission S-001-abc123") && r.calls[2].prompt.includes("--host claude") && /decider\.mjs" settle/.test(r.calls[2].prompt), "decider: its prompt has the labelled options, the admission id and the settle command");
      check(r.calls[3].prompt.includes("ANSWER: use lru") && r.calls[3].prompt.includes(rec), "decider: the continuation carries the answer and the record line verbatim");
      eq([r.result?.status, r.result?.decisions, r.result?.decider.map((d) => d.outcome)], ["READY_TO_LAND", [rec], ["decided"]], "decider: the record is returned for Pre-Sprint Decisions, and the run lists what the decider did");

      r = await flow({ arbiter: { class: "reserved", decision: "", principle: "security posture", needs: "none", needs_detail: "", record: "", ask_user: { question: "relax auth?", stake: "exposure", options: ["no", "yes"], recommended: "no" } } });
      eq([parked(r), r.calls.some((x) => x.agentType === "decider")], [["PARKED", "arbiter", "reserved", []], false], "decider: a reserved question parks for the user with no decider call");
      r = await flow({ arbiter: { ...taste, class: "mechanical" } });
      eq([r.result?.status, r.calls.some((x) => x.agentType === "decider")], ["READY_TO_LAND", false], "decider: a mechanical question is settled by the arbiter, as before");
      r = await flow({ arbiter: { class: "reserved", decision: "", principle: "p", needs: "none", needs_detail: "", record: "", admission: adm, ask_user: { question: "q", stake: "s", options: ["a", "b"], recommended: "a" } } });
      eq(r.calls.some((x) => x.agentType === "decider"), false, "decider: an admission attached to a reserved question is ignored");

      for (const [why, admission] of [["cap", { allowed: false, reason: "cap", admission: null }], ["fewer-than-two-options", { allowed: false, reason: "fewer-than-two-options", admission: null }], ["no admission", undefined]]) {
        r = await flow({ arbiter: classed({ admission }) });
        check(r.result?.status === "PARKED" && r.result.question.from === "decider" && r.result.question.class === "taste" && r.result.question.reason.includes(why) && !r.calls.some((x) => x.agentType === "decider") && r.result.question.question === "which cache?", `decider: not admitted (${why}) parks the question for the user, and no decider call is made`);
      }
      for (const reason of ["excluded-tier-critical", "excluded-risk-high"]) {
        const denied = classed({ admission: { allowed: false, reason, admission: null } });
        r = await flow({ arbiter: [denied, taste] });
        eq([r.result?.status, labels(r)], ["READY_TO_LAND", ["exec:S-001", "arbiter:S-001", "arbiter:S-001", "exec:S-001", "review:S-001:review"]], `decider: ${reason} is not parked — the arbiter is asked again`);
        check(!/DECIDER MODE/.test(r.calls[2].prompt) && !r.calls.some((x) => x.agentType === "decider"), `decider: ${reason}: the second arbiter call is the plain pre-1.29 one, and no decider is called`);
        eq([r.result?.decisions, r.result?.decider.map((d) => [d.outcome, d.reason])], [[taste.record], [["arbiter-ruled", reason]]], `decider: ${reason}: the arbiter's own taste record is kept, exactly as v1.27.0, and the run lists it`);
        check(r.calls[3].prompt.includes("the arbiter has decided (taste)") && r.calls[3].prompt.includes(taste.record), "decider: …and the executor continues with the arbiter's answer");
      }
      r = await flow({ arbiter: [classed({ admission: { allowed: false, reason: "excluded-tier-critical", admission: null } }), { ...taste, class: "reserved", ask_user: { question: "which cache?", options: ["lru", "ttl"] } }] });
      eq(parked(r), ["PARKED", "arbiter", "reserved", []], "decider: an excluded question the plain arbiter then calls reserved parks as reserved");
      r = await flow({ arbiter: [classed({ admission: { allowed: false, reason: "excluded-risk-high", admission: null } }), undefined] });
      eq([r.result?.status, r.result?.question?.reason], ["PARKED", "arbiter did not return"], "decider: an excluded question whose second arbiter call returns nothing parks");
      r = await flow({ arbiter: [classed({ admission: { allowed: false, reason: "excluded-tier-critical", admission: null } }), { ...taste, needs: "claim", needs_detail: "src/shared.ts" }] });
      eq([r.result?.status, r.result?.needs_claim_paths], ["NEEDS_CLAIM", ["src/shared.ts"]], "decider: an excluded question's arbiter ruling goes through the usual claim handling");
      r = await flow({ arbiter: classed() }, {}, { tier: "critical" });
      check(/--tier critical/.test(r.calls[1].prompt), "decider: the admit command carries the sprint's real tier (the script refuses critical)");
      r = await flow({ arbiter: classed() }, {}, { risk: "high" });
      check(/--risk high/.test(r.calls[1].prompt), "decider: …and its real risk (the script refuses high)");

      r = await flow({ arbiter: classed(), decider: { outcome: "escalate", settled_by: "decider.mjs", admission: "S-001-abc123", class: "reserved", kind: "reserved", reason: "upward-reclass", positions: [{ by: "decider", chosen: "" }] } });
      eq(parked(r), ["PARKED", "decider", "reserved", []], "decider: a reserved verdict parks the sprint as reserved and records nothing");
      for (const kind of ["preference", "review"]) {
        const refer = { outcome: "escalate", settled_by: "decider.mjs", admission: "S-001-abc123", class: "taste", kind, reason: "referral", referral_reason: `${kind} because`, referred_by: "decider", positions: [{ by: "decider", chosen: "a" }] };
        r = await flow({ arbiter: classed(), decider: refer });
        eq([parked(r), r.result?.question.kind, r.result?.question.referral_reason, r.result?.question.positions.length, r.result?.decisions], [["PARKED", "decider", "taste", []], kind, `${kind} because`, 1, []], `decider: a ${kind} referral parks with its kind, reason and positions, and records nothing`);
        check(r.result?.question.reason.startsWith(`${kind}:`) && !labels(r).slice(3).some((l) => l.startsWith("exec")) && r.result?.decider[0].kind === kind, `decider: the ${kind} parks without continuing the executor; the reason leads with the kind`);
      }
      const two = [{ by: "decider", chosen: "a" }, { by: "second opinion", chosen: "b" }];
      r = await flow({ arbiter: classed(), decider: { outcome: "escalate", settled_by: "decider.mjs", admission: "S-001-abc123", class: "taste", kind: "disagreement", reason: "disagreement", positions: two } });
      eq([parked(r), r.result?.question.positions, r.result?.question.reason], [["PARKED", "decider", "taste", []], two, "disagreement: the decider escalated (disagreement)"], "decider: a disagreement parks with both positions, nothing averaged");
      check(!labels(r).slice(3).some((l) => l.startsWith("exec")), "decider: the executor is not continued past an escalation");
      eq(r.result?.decider.map((d) => d.outcome), ["escalate"], "decider: the run lists the escalation");

      for (const [what, d] of [["no settled_by", settled({ settled_by: "me" })], ["wrong admission", settled({ admission: "S-001-zzzzzz" })], ["no record", settled({ record: "" })], ["no return", null]]) {
        r = await flow({ arbiter: classed(), decider: d });
        eq([r.result?.status, r.result?.decisions, r.result?.question?.from], ["PARKED", [], "decider"], `decider: ${what} → parked, nothing recorded`);
      }

      r = await runSF(c, ON({ autonomy: "interactive" }), play({ exec: BLOCKED }));
      eq([labels(r), r.result?.status], [["exec:S-001"], "PARKED"], "decider: interactive mode calls neither the arbiter nor the decider");

      r = await runSF(c, A({ routing: { ...SHIPPED, decider: { ...SHIPPED.decider, enabled: false } } }), play({ exec: [BLOCKED, st("DONE")], arbiter: taste, review: clean }));
      check(!/DECIDER MODE|decider\.mjs/.test(r.calls[1].prompt) && labels(r).join() === "exec:S-001,arbiter:S-001,exec:S-001,review:S-001:review" && r.result?.decisions[0] === taste.record, "decider: enabled:false → no decider mode, no decider call, the arbiter's own record");
      const { decider: _d, ...older } = SHIPPED;
      const { decider: _r, ...olderRoles } = SHIPPED.roles;
      r = await runSF(c, A({ routing: { ...older, roles: olderRoles } }), play({ exec: [BLOCKED, st("DONE")], arbiter: classed(), decider: settled(), review: clean }));
      eq([r.calls[2]?.agentType, r.calls[2]?.model, r.calls[2]?.effort, r.result?.status], ["decider", "fable", "xhigh", "READY_TO_LAND"], "decider: a routing.json without the key or the role gets the default (on, fable / xhigh)");
      check(c.src.includes("{ model: 'fable', effort: 'xhigh' }"), "decider: the workflow default model is the one decider.mjs defaults to");

      const ESCQ = st("ESCALATE", { escalation: { reason: "carve-out-uncertainty", tried: "t", state: "s", next: "is it safe?" } });
      r = await runSF(c, ON(), play({ exec: [ESCQ, st("DONE")], arbiter: taste, review: clean }));
      check(!/DECIDER MODE/.test(r.calls[1].prompt) && !r.calls.some((x) => x.agentType === "decider"), "decider: a carve-out doubt is the arbiter's alone (it is a trust-boundary question)");
    }

    // 8. ESCALATE → the next routing tier continues from the branch
    const ESC = (reason) => st("ESCALATE", { escalation: { reason, tried: "two attempts at the race", state: "wip committed", next: "needs a lock redesign" } });
    r = await runSF(c, A(), play({ exec: [ESC("repeated-failure"), st("DONE")], review: clean }));
    eq([r.calls[0].model, r.calls[1].model, r.result?.tier, r.result?.tier_assigned, r.result?.escalations], ["sonnet", "opus", "complex", "standard", [{ from: "standard", to: "complex", reason: "repeated-failure" }]], "sprint-flow: ESCALATE re-dispatches on the next tier and records it");
    check(r.calls[1].prompt.includes("TRIED: two attempts at the race") && r.calls[1].prompt.includes("Leave the sprint file's `tier:` as the planner assigned it"), "sprint-flow: the stronger executor gets the handover and leaves the assigned tier alone");
    eq([r.calls[2].agentType, r.calls[2].model, r.calls[2].effort, r.result?.outcome], ["reviewer", "opus", "high", "assigned=standard final=complex runs=1 escalations=1 arbiter=0 fix_rounds=0 findings=0/0"], "sprint-flow: an escalated sprint is reviewed at the tier it finished on, and the outcome records both tiers");
    // a routine sprint escalates one rung at a time: routine → standard
    r = await runSF(c, A({}, { tier: "routine" }), play({ exec: [ESC("beyond-capability"), st("DONE")], review: clean }));
    eq([r.calls[0].effort, r.calls[1].effort, r.result?.escalations[0].to], ["medium", "high", "standard"], "sprint-flow: routine escalates to standard, not straight to the top");
    check(!labels(r).some((l) => l.startsWith("arbiter")), "sprint-flow: a plain capability escalation does not consult the arbiter");

    // 9. escalation past the top of the ladder → parked
    r = await runSF(c, A({}, { tier: "critical" }), play({ exec: ESC("beyond-capability") }));
    eq([r.result?.status, /escalation exhausted/.test(r.result?.question.reason)], ["PARKED", true], "sprint-flow: nowhere left to escalate → parked for the user");
    r = await runSF(c, A({}, { tier: "complex" }), play({ exec: [ESC("beyond-capability"), st("DONE")], review: clean }));
    eq([r.result?.status, r.result?.tier, r.calls[1].effort], ["READY_TO_LAND", "critical", "xhigh"], "sprint-flow: complex still has one rung above it");

    // 10. carve-out uncertainty → the arbiter's read first
    r = await runSF(c, A(), play({ exec: [ESC("carve-out-uncertainty"), st("DONE")], arbiter: taste, review: clean }));
    eq(labels(r).slice(0, 3), ["exec:S-001", "arbiter:S-001", "exec:S-001"], "sprint-flow: carve-out uncertainty is put to the arbiter before any re-dispatch");
    check(r.calls[2].prompt.includes("The arbiter has ruled"), "sprint-flow: the ruling travels with the handover");
    r = await runSF(c, A(), play({ exec: ESC("carve-out-uncertainty"), arbiter: { class: "reserved", decision: "", principle: "auth", needs: "none", needs_detail: "", record: "", ask_user: { question: "allow anonymous reads?", stake: "data exposure", options: ["no", "yes"], recommended: "no" } } }));
    eq([r.result?.status, r.result?.question.question], ["PARKED", "allow anonymous reads?"], "sprint-flow: a reserved carve-out decision parks the sprint");

    // 11. NEEDS_CLAIM / PLAN_GAP go straight back
    r = await runSF(c, A(), play({ exec: st("NEEDS_CLAIM", { needs_claim_paths: ["src/b.ts"] }) }));
    eq([r.result?.status, r.result?.needs_claim_paths, labels(r)], ["NEEDS_CLAIM", ["src/b.ts"], ["exec:S-001"]], "sprint-flow: NEEDS_CLAIM returns to the orchestrator");
    r = await runSF(c, A(), play({ exec: st("PLAN_GAP", { plan_gap: "cited file is gone" }) }));
    eq([r.result?.status, r.result?.plan_gap], ["PLAN_GAP", "cited file is gone"], "sprint-flow: PLAN_GAP returns to the orchestrator");

    // 12. a dead executor is re-dispatched once, then reported
    r = await runSF(c, A(), play({ exec: [null, st("DONE")], review: clean }));
    eq([r.result?.status, labels(r).filter((l) => l === "exec:S-001").length], ["READY_TO_LAND", 2], "sprint-flow: one re-dispatch after a death");
    check(r.calls[1].prompt.includes("died mid-run"), "sprint-flow: the re-dispatch is told to continue from the branch");
    r = await runSF(c, A(), play({ exec: null }));
    eq([r.result?.status, r.result?.sprint], ["DIED", "S-001"], "sprint-flow: two deaths → DIED (with the sprint id, not an empty object)");

    // 13. high risk → three independent lenses, in parallel
    r = await runSF(c, A({}, { risk: "high" }), play({ exec: st("DONE"), review: clean }));
    eq(labels(r).slice(1), ["review:S-001:correctness", "review:S-001:security", "review:S-001:tests"], "sprint-flow: a high-risk sprint gets three review lenses");
    check(/correctness, security, tests/.test(r.result?.review_record[0]) && /high-risk deep pass/.test(r.result.review_record[0]), "sprint-flow: the record names the lenses that ran");
    // 13b. the tests lens is routed apart (reviewer_lens.tests) on every tier but those in its `except`
    const lensRouting = (r) => r.calls.slice(1).map((x) => [x.model, x.effort]);
    eq(lensRouting(r), [["opus", "high"], ["opus", "high"], ["sonnet", "high"]], "sprint-flow: on a standard high-risk sprint the tests lens runs on reviewer_lens.tests");
    r = await runSF(c, A({}, { risk: "high", tier: "complex" }), play({ exec: st("DONE"), review: clean }));
    eq(lensRouting(r), [["opus", "high"], ["opus", "high"], ["sonnet", "high"]], "sprint-flow: on a complex high-risk sprint correctness and security stay on the tier's reviewer");
    r = await runSF(c, A({}, { risk: "high", tier: "critical" }), play({ exec: st("DONE"), review: clean }));
    eq(lensRouting(r), [["opus", "xhigh"], ["opus", "xhigh"], ["opus", "xhigh"]], "sprint-flow: a critical sprint keeps every lens on the tier's reviewer");
    {
      const { reviewer_lens: _drop, ...roles } = ROUTING.roles;
      r = await runSF(c, A({ routing: { ...ROUTING, roles } }, { risk: "high" }), play({ exec: st("DONE"), review: clean }));
      eq(lensRouting(r), [["opus", "high"], ["opus", "high"], ["opus", "high"]], "sprint-flow: without reviewer_lens (an older routing.json) every lens runs on the tier's reviewer");
    }

    // 13c. the reviewer command carries the sprint's risk, and who reviewed reaches the record
    r = await runSF(c, A(), play({ exec: st("DONE"), review: clean }));
    check(/--risk low /.test(r.calls[1].prompt), "sprint-flow: a low-risk sprint passes --risk low to cross-review");
    r = await runSF(c, A({}, { risk: "high" }), play({
      exec: st("DONE"),
      review: (o) => ({ findings: [], summary: "clean", reviewed_by: o.label.endsWith(":security") ? { provider: "claude", model: "opus", via: "claude", reason: "budget" } : { provider: "gemini", model: "gemini-4-neon-high", via: "agy" } }),
    }));
    check(r.calls.slice(1).every((x) => /--risk high /.test(x.prompt)), "sprint-flow: a high-risk sprint passes --risk high to every lens");
    const by = r.result?.review_record.find((l) => l.startsWith("- Reviewed by:")) ?? "";
    check(by.includes("correctness — gemini-4-neon-high (gemini via agy)") && by.includes("security — opus (claude via claude; budget)"), `sprint-flow: the review record names who reviewed each lens and why: ${by}`);
    check(r.result?.review.lenses.find((l) => l.lens === "security")?.reviewed_by?.reason === "budget", "sprint-flow: the returned review summary carries reviewed_by");

    // 14. a confirmed finding is fixed, re-checked, and recorded with its commit
    r = await runSF(c, A(), play({ exec: st("DONE"), review: { findings: [F("Critical"), F("Minor", "src/a.ts:9", "naming")], summary: "one bug", reviewed_by: BY }, verify: { verdict: "confirmed", evidence: "src/a.ts:3", note: "real" }, fix: st("DONE", { commits: ["abc S-001: thing", "def S-001: address review — null path"], fixes: [{ id: "F1", disposition: "fixed", detail: "def" }] }), recheck: { resolved: true, evidence: "src/a.ts:3 guarded" } }));
    eq(labels(r), ["exec:S-001", "review:S-001:review", "verify:S-001#1", "fix:S-001 r1", "recheck:S-001:F1"], "sprint-flow: review → verify (not the Minor) → fix → re-check");
    eq([r.result?.status, r.result?.review.rounds, r.result?.review.counts], ["READY_TO_LAND", 1, { raised: 2, confirmed: 1, fixed: 1, refuted: 0, overturned: 0, noted: 1, open: 0 }], "sprint-flow: fixed finding → READY_TO_LAND");
    eq(r.result?.outcome, "assigned=standard final=standard runs=1 escalations=0 arbiter=0 fix_rounds=1 findings=1/2", "sprint-flow: the outcome counts fix rounds and confirmed findings");
    check(/^- Critical \(review\) src\/a\.ts:3 — null path — fixed def$/.test(r.result?.review_record[0]) && /Minor.*declined: minor, noted/.test(r.result.review_record[1]), `sprint-flow: record lines carry severity, location and disposition: ${JSON.stringify(r.result?.review_record)}`);
    check(r.calls[3].prompt.includes("F1 [Critical] src/a.ts:3") && r.calls[3].prompt.includes("Do not touch the sprint file's `### Review` section"), "sprint-flow: the fix round names each finding and leaves the Review section to the orchestrator");
    eq(r.result?.commits, ["abc S-001: thing", "def S-001: address review — null path"], "sprint-flow: commits include the fix");

    // 15. a refuted finding costs no fix round
    r = await runSF(c, A(), play({ exec: st("DONE"), review: { findings: [F("Important")], summary: "s", reviewed_by: BY }, verify: { verdict: "refuted", evidence: "src/a.ts:1 handles it", note: "handled upstream" } }));
    eq([r.result?.status, labels(r).some((l) => l.startsWith("fix")), /refuted on verification: handled upstream/.test(r.result?.review_record[0])], ["READY_TO_LAND", false, true], "sprint-flow: refuted finding → no fix round, recorded as refuted");
    // … and a downgrade to Minor likewise
    r = await runSF(c, A(), play({ exec: st("DONE"), review: { findings: [F("Critical")], summary: "s", reviewed_by: BY }, verify: { verdict: "downgrade-minor", evidence: "e", note: "n" } }));
    eq([r.result?.status, r.result?.review.findings[0].severity, r.result?.review.findings[0].disposition], ["READY_TO_LAND", "Minor", "noted"], "sprint-flow: a finding downgraded to Minor is noted, not fixed");

    // 16. a finding that survives two fix rounds parks the sprint — never landed over
    r = await runSF(c, A(), play({ exec: st("DONE"), review: { findings: [F("Critical")], summary: "s", reviewed_by: BY }, verify: { verdict: "confirmed", evidence: "e", note: "n" }, fix: st("DONE", { fixes: [{ id: "F1", disposition: "fixed", detail: "def" }] }), recheck: { resolved: false, evidence: "src/a.ts:3 still unguarded" } }));
    eq([r.result?.status, r.result?.review.rounds, r.result?.review.counts.open, r.result?.question.class], ["PARKED", 2, 1, "reserved"], "sprint-flow: an unresolved Critical after two rounds is the user's decision");
    check(/OPEN: src\/a\.ts:3 still unguarded/.test(r.result?.review_record[0]), "sprint-flow: the open finding is recorded as OPEN with the re-check evidence");

    // 17. a disputed finding is the arbiter's call, on evidence
    const dispute = { exec: st("DONE"), review: { findings: [F("Critical")], summary: "s", reviewed_by: BY }, verify: { verdict: "confirmed", evidence: "e", note: "n" }, fix: st("DONE", { fixes: [{ id: "F1", disposition: "disputed", detail: "src/a.ts:1 guards it" }] }) };
    r = await runSF(c, A(), play({ ...dispute, arbiter: { ...taste, class: "mechanical", decision: "OVERTURNED — the guard at src/a.ts:1 covers it", principle: "src/a.ts:1" } }));
    eq([r.result?.status, r.result?.review.counts.overturned, /overturned by arbiter/.test(r.result?.review_record[0])], ["READY_TO_LAND", 1, true], "sprint-flow: a finding the arbiter overturns is closed");
    r = await runSF(c, A(), play({ ...dispute, arbiter: { ...taste, class: "mechanical", decision: "STANDS — the guard is on another path", principle: "src/a.ts:3" } }));
    eq([r.result?.status, r.result?.review.counts.open], ["PARKED", 1], "sprint-flow: a finding the arbiter upholds stays open");

    // 18. a reviewer that never returned is not a clean review
    r = await runSF(c, A(), play({ exec: st("DONE"), review: null }));
    eq([r.result?.status, /did not complete/.test(r.result?.question.question), /REVIEW INCOMPLETE/.test(r.result?.review_record.join("\n"))], ["PARKED", true, true], "sprint-flow: a dead reviewer parks the sprint — never READY_TO_LAND");

    // 18b. a lens the runner did not run is not reviewed, whatever the reviewer returned. The
    // pre-1.39.0 failure: cross-review.mjs exits 5 (quota, no fallback on critical / risk: high),
    // each reviewer returns a "REVIEW INCOMPLETE" pseudo-finding and no reviewed_by, a verifier
    // refutes it as "not a code defect", and the run lands unreviewed.
    {
      const QUOTA = "review failed on quota (claude -> gemini); no host fallback: tier critical, risk high";
      const PSEUDO = { findings: [F("Critical", "scripts/sprint/cross-review.mjs:1", "independent review did not run: quota exhausted")], summary: `REVIEW INCOMPLETE — ${QUOTA}` };
      const FAILED = { findings: [], summary: QUOTA, runner_error: { exit: 5, error: QUOTA, reason: "quota" } };
      const HI = A({}, { risk: "high", tier: "critical" });
      const verifies = (x) => x.calls.filter((k) => k.agentType === "finding-verifier").length;
      const parkedOn = (x, lenses) =>
        x.result?.status === "PARKED" &&
        x.result.question.question === `S-001: the independent review did not complete (${lenses}) — land unreviewed, or re-run the review?` &&
        x.result.question.class === "reserved" &&
        x.result.review_record.includes(`- REVIEW INCOMPLETE — lens(es) that did not run: ${lenses}`);
      r = await runSF(c, HI, play({ exec: st("DONE"), review: PSEUDO, verify: { verdict: "refuted", evidence: "-", note: "not a code defect" } }));
      check(parkedOn(r, "correctness, security, tests"), `sprint-flow: a review without reviewed_by is a lens that did not run — PARKED, never READY_TO_LAND: ${r.result?.status}`);
      eq([verifies(r), r.result?.review.counts.raised, r.result?.review_record[0]], [0, 0, "— no independent review ran"], "sprint-flow: an unreviewed lens's findings never reach a verifier, and the record does not call it clean");
      r = await runSF(c, HI, play({ exec: st("DONE"), review: FAILED }));
      check(parkedOn(r, "correctness, security, tests"), "sprint-flow: a reported runner failure parks the run");
      check(/correctness not reviewed: runner failed \(exit 5, quota\)/.test(r.result?.question?.context), `sprint-flow: the question names each lens's runner failure: ${r.result?.question?.context}`);
      r = await runSF(c, HI, play({ exec: st("DONE"), review: (o) => (o.label.endsWith(":correctness") ? clean : o.label.endsWith(":security") ? FAILED : PSEUDO) }));
      check(parkedOn(r, "security, tests") && verifies(r) === 0, "sprint-flow: one reviewed lens does not carry the ones that failed");
      check(r.result?.review_record[0] === "— no material issues found (correctness; independent review, high-risk deep pass)", `sprint-flow: the clean line names only the lenses that ran: ${r.result?.review_record[0]}`);
      r = await runSF(c, HI, play({ exec: st("DONE"), review: (o) => (o.label.endsWith(":correctness") ? { ...PSEUDO, ...FAILED, reviewed_by: BY } : clean) }));
      check(parkedOn(r, "correctness") && verifies(r) === 0, "sprint-flow: a runner_error outweighs a reviewed_by on the same return");
      r = await runSF(c, A(), play({ exec: st("DONE"), review: FAILED }));
      check(parkedOn(r, "review"), "sprint-flow: the single-pass review parks on a runner failure too");
      check(/runner_error: \{\s*type: 'object'/.test(c.src) && /required: \['exit', 'error'\]/.test(c.src) && /required: \['findings', 'summary'\]/.test(c.src), "sprint-flow: REVIEW_SCHEMA accepts an optional runner_error {exit, error, reason?}");
      check(/do NOT report the failure as a finding/.test(r.calls[1].prompt) && /`runner_error`/.test(r.calls[1].prompt), "sprint-flow: the reviewer is told to report a runner failure as runner_error, never as a finding");
    }

    // 19. two lenses raising the same line is one finding
    r = await runSF(c, A({}, { risk: "high" }), play({ exec: st("DONE"), review: { findings: [F("Important")], summary: "s", reviewed_by: BY }, verify: { verdict: "refuted", evidence: "e", note: "n" } }));
    eq(r.result?.review.counts.raised, 1, "sprint-flow: duplicate findings across lenses are de-duplicated");

    // 20. resume and train mode
    r = await runSF(c, A({ resume: "answer: yes" }, { tier: "complex", assignedTier: "standard", attempt: 3 }), play({ exec: st("DONE"), review: clean }));
    eq([r.result?.tier, r.result?.tier_assigned, /assigned=standard final=complex runs=3 /.test(r.result?.outcome)], ["complex", "standard", true], "sprint-flow: a re-launch keeps the escalated tier, the assigned tier and the run count");
    r = await runSF(c, A({ resume: "claim granted for src/b.ts" }), play({ exec: st("DONE"), review: clean }));
    check(r.calls[0].prompt.includes("claim granted for src/b.ts") && r.calls[0].prompt.includes("You are continuing this sprint"), "sprint-flow: a resumed run tells the executor what was resolved");
    r = await runSF(c, A({ mode: "train" }, { diffBase: "abc123" }), play({ exec: st("DONE"), review: clean }));
    check(r.calls[1].prompt.includes('diff abc123..HEAD') && r.calls[0].prompt.includes("never rewrite commits before it"), "sprint-flow: train mode reviews from the predecessor's boundary");

    // 22. v1.25.0 — reproduce-or-drop: `repro` flows to the verifier, `method` flows into the record and summary
    {
      const REPRO = { command: "node -e 'require(\"./src/a.js\").f(null)'", expected: "TypeError: Cannot read properties of null" };
      const FR = { ...F("Critical"), repro: REPRO };
      // schemas (JS source): repro is optional on a review finding; method/command/output on a verdict
      check(/repro: \{\s*type: 'object'/.test(c.src) && /required: \['command', 'expected'\]/.test(c.src), "sprint-flow: REVIEW_SCHEMA findings may carry repro {command, expected}");
      check(/required: \['severity', 'confidence', 'location', 'quote', 'description', 'fix'\]/.test(c.src), "sprint-flow: repro is not required (old findings stay valid)");
      check(/method: \{ enum: \['ran', 'read'\]/.test(c.src) && /required: \['id', 'verdict', 'evidence', 'note'\]/.test(c.src), "sprint-flow: a verdict has an optional method (ran | read); id, verdict, evidence and note are required");
      // the verifier is handed the repro, and told to run it
      r = await runSF(c, A(), play({ exec: st("DONE"), review: { findings: [FR], summary: "s", reviewed_by: BY }, verify: { verdict: "confirmed", evidence: "src/a.ts:3", note: "reproduced", method: "ran", command: REPRO.command, output: "TypeError: Cannot read properties of null" }, fix: st("DONE", { fixes: [{ id: "F1", disposition: "fixed", detail: "def" }] }), recheck: { resolved: true, evidence: "src/a.ts:3 guarded" } }));
      const vcall = r.calls.find((x) => x.label.startsWith("verify:"));
      check(vcall.prompt.includes(REPRO.command) && /Reviewer's repro/.test(vcall.prompt) && /refutes the finding/.test(vcall.prompt) && /`method` \(ran \| read\)/.test(vcall.prompt), "sprint-flow: the verifier prompt carries the reviewer's repro and asks for method");
      check(r.calls.find((x) => x.label.startsWith("recheck:")).prompt.includes(REPRO.command), "sprint-flow: the re-check after a fix re-runs the same repro");
      check(/\[method: ran `node -e [^\]]*→ TypeError: Cannot read properties of null\]/.test(r.result?.review_record[0]) && /— fixed def$/.test(r.result.review_record[0]), `sprint-flow: a run-verified finding's record line shows method, command and output: ${r.result?.review_record[0]}`);
      eq([r.result?.review.verified, r.result?.review.findings[0].method], [{ ran: 1, read: 0 }, "ran"], "sprint-flow: the review summary counts findings proven by execution");
      // a repro that does not show the failure → refuted on verification, with the method recorded
      r = await runSF(c, A(), play({ exec: st("DONE"), review: { findings: [FR], summary: "s", reviewed_by: BY }, verify: { verdict: "refuted", evidence: "ran", note: "the repro printed ok", method: "ran", command: REPRO.command, output: "ok" } }));
      eq([r.result?.status, labels(r).some((l) => l.startsWith("fix")), /refuted on verification: the repro printed ok/.test(r.result?.review_record[0]), /\[method: ran /.test(r.result?.review_record[0])], ["READY_TO_LAND", false, true, true], "sprint-flow: a refuted repro costs no fix round and is recorded as run");
      // read-only verification is labelled too
      r = await runSF(c, A(), play({ exec: st("DONE"), review: { findings: [F("Important")], summary: "s", reviewed_by: BY }, verify: { verdict: "refuted", evidence: "src/a.ts:1", note: "handled", method: "read" } }));
      check(/\[method: read\] — refuted on verification/.test(r.result?.review_record[0]) && r.result.review.verified.read === 1, `sprint-flow: a read-verified finding says method: read: ${r.result?.review_record[0]}`);
      // an older verifier return with no method → record line and counts exactly as before
      r = await runSF(c, A(), play({ exec: st("DONE"), review: { findings: [F("Important")], summary: "s", reviewed_by: BY }, verify: { verdict: "refuted", evidence: "e", note: "n" } }));
      check(r.result?.review_record[0] === "- Important (review) src/a.ts:3 — null path — refuted on verification: n" && !("method" in r.result.review.findings[0]) && r.result.review.verified.ran === 0, `sprint-flow: no method → no tag: ${r.result?.review_record[0]}`);
      // lens focus: sharper lenses, kept short
      const hi = await runSF(c, A({}, { risk: "high" }), play({ exec: st("DONE"), review: clean }));
      const [corr, , tst] = hi.calls.slice(1).map((x) => x.prompt);
      check(/bug-hider/.test(corr) && corr.includes("docs/principles/fix-root-causes.md") && corr.includes("docs/principles/migrate-callers-then-delete-legacy-apis.md") && /parallel old\+new API/.test(corr), "sprint-flow: the correctness lens names bug-hiders and leftover old+new APIs");
      check(/two-edit test/.test(tst) && tst.includes("docs/principles/test-behavior-not-implementation.md") && /computed by the code under test/.test(tst) && /data the test built itself/.test(tst), "sprint-flow: the tests lens applies the two-edit test");
      // the workflow's lens focus text and cross-review.mjs's CODE_LENS_FOCUS must not drift apart
      const xr = readFileSync(join(REPO, "lite/scripts/sprint/cross-review.mjs"), "utf8");
      for (const lens of ["correctness", "tests", "review"]) {
        const inJs = new RegExp(`key: '${lens}', focus: '([^']*)'`).exec(c.src)?.[1];
        const inXr = new RegExp(`\\n  ${lens}:\\s*\\n?\\s*"([^"]*)"`).exec(xr)?.[1];
        check(inJs && inJs === inXr, `sprint-flow: lens focus '${lens}' is identical in sprint-flow.js and cross-review.mjs`);
      }
      const lo = await runSF(c, A(), play({ exec: st("DONE"), review: clean }));
      check(["test-behavior-not-implementation.md", "fix-root-causes.md", "migrate-callers-then-delete-legacy-apis.md"].every((p) => lo.calls[1].prompt.includes(p)), "sprint-flow: the single-pass review lens carries both additions in brief");
    }

    // 23. v1.31.0 — bounded re-review: pre-existing findings, class findings, the fix-only re-check
    {
      const RB = { provider: "gemini", model: "gemini-4-neon-high", via: "agy" };
      const HEAD = "0123abcd4567ef89";
      const rv = (findings, extra = {}) => ({ findings, summary: "s", reviewed_by: RB, reviewed_head: HEAD, ...extra });
      const PRE = { ...F("Important", "src/old.ts:40", "unchecked cast"), pre_existing: true };
      // schema: the new finding fields and the stamp are optional, so an old return stays valid
      check(/also_at: \{ type: 'array', items: \{ type: 'string' \}/.test(c.src) && /pre_existing: \{ type: 'boolean'/.test(c.src) && /reviewed_head: \{ type: 'string'/.test(c.src), "sprint-flow: REVIEW_SCHEMA carries also_at, pre_existing and reviewed_head");
      check(/required: \['severity', 'confidence', 'location', 'quote', 'description', 'fix'\]/.test(c.src) && /required: \['findings', 'summary'\]/.test(c.src), "sprint-flow: none of them is required");

      // a pre-existing finding is information: no verifier, no fix round, never blocks
      r = await runSF(c, A(), play({ exec: st("DONE"), review: rv([PRE]) }));
      eq(labels(r), ["exec:S-001", "review:S-001:review"], "sprint-flow: a pre-existing finding costs no verifier and no fix round");
      eq([r.result?.status, r.result?.review.findings[0].disposition, r.result?.review.counts.raised, r.result?.review.counts.pre_existing, r.result?.review.counts.open], ["READY_TO_LAND", "pre-existing", 0, 1, 0], "sprint-flow: it lands, and is counted apart from the findings about this diff");
      eq(r.result?.outcome, "assigned=standard final=standard runs=1 escalations=0 arbiter=0 fix_rounds=0 findings=0/0", "sprint-flow: pre-existing findings stay out of the outcome line's findings=confirmed/raised");
      check(/^— no material issues found in this change/.test(r.result?.review_record[0]) && /^- Important \(review\) src\/old\.ts:40 — unchecked cast — pre-existing: .*docs\/TODOS\.md$/.test(r.result?.review_record[1]), `sprint-flow: the record says the change is clean, then lists the pre-existing finding for TODOS: ${JSON.stringify(r.result?.review_record)}`);
      // a Critical that is pre-existing still never blocks (severity says how bad, the tag says whose)
      r = await runSF(c, A(), play({ exec: st("DONE"), review: rv([{ ...PRE, severity: "Critical" }]) }));
      eq([r.result?.status, r.result?.review.counts.open], ["READY_TO_LAND", 0], "sprint-flow: a pre-existing Critical does not park the sprint");
      // mixed: only the finding about this diff goes through verify and fix
      r = await runSF(c, A(), play({ exec: st("DONE"), review: rv([PRE, F("Critical")]), verify: { verdict: "confirmed", evidence: "src/a.ts:3", note: "real" }, fix: st("DONE", { fixes: [{ id: "F2", disposition: "fixed", detail: "def" }] }), recheck: { resolved: true, evidence: "src/a.ts:3 guarded" } }));
      eq([labels(r).filter((l) => l.startsWith("verify")).length, r.result?.status, r.result?.review.counts.raised, r.result?.review.counts.pre_existing, r.result?.review.counts.fixed], [1, "READY_TO_LAND", 1, 1, 1], "sprint-flow: a mixed review verifies and fixes only the finding about this diff");
      check(!/^— no material issues/.test(r.result?.review_record[0]), "sprint-flow: a review with a real finding does not claim the change is clean");

      // a class finding names every place, in the fix prompt and in the record
      const CLASS = { ...F("Important", "src/a.ts:3", "unguarded null"), also_at: ["src/b.ts:7", "src/c.ts:12"] };
      r = await runSF(c, A(), play({ exec: st("DONE"), review: rv([CLASS]), verify: { verdict: "confirmed", evidence: "src/a.ts:3", note: "real" }, fix: st("DONE", { fixes: [{ id: "F1", disposition: "fixed", detail: "def" }] }), recheck: { resolved: true, evidence: "e" } }));
      const fixCall = r.calls.find((x) => x.label.startsWith("fix:"));
      check(fixCall.prompt.includes("src/a.ts:3 (also at src/b.ts:7, src/c.ts:12) — unguarded null"), "sprint-flow: the fix prompt lists every place of a class finding");
      check(["verify:", "recheck:"].every((l) => r.calls.find((x) => x.label.startsWith(l)).prompt.includes("src/a.ts:3 (also at src/b.ts:7, src/c.ts:12)")), "sprint-flow: the verifier and the re-check are told every place of a class finding");
      check(r.result?.review_record[0].includes("src/a.ts:3 (also at src/b.ts:7, src/c.ts:12)") && r.result.review.findings[0].also_at.length === 2 && r.result.review.counts.raised === 1, `sprint-flow: a class finding is one finding in the record and the counts: ${r.result?.review_record[0]}`);

      // the re-check looks at the fix commits only — from the commit the review read
      const withFix = { exec: st("DONE"), verify: { verdict: "confirmed", evidence: "e", note: "n" }, fix: st("DONE", { fixes: [{ id: "F1", disposition: "fixed", detail: "def" }] }), recheck: { resolved: true, evidence: "e" } };
      r = await runSF(c, A(), play({ ...withFix, review: rv([F("Critical")]) }));
      const rc = r.calls.find((x) => x.label.startsWith("recheck:")).prompt;
      check(rc.includes(`git -C "/r/wt/S-001-x" diff ${HEAD}..HEAD`) && !rc.includes("main...HEAD") && /not re-opened/.test(rc) && /broke something it touched/.test(rc), `sprint-flow: the re-check is scoped to <reviewed_head>..HEAD and told what is out of scope: ${rc}`);
      check(r.calls.find((x) => x.label.startsWith("verify:")).prompt.includes("diff main...HEAD"), "sprint-flow: the first verification still sees the sprint diff");
      // no stamp (an older runner), or one that is not a commit id → the sprint diff, as before
      for (const head of [undefined, "HEAD; rm -rf /"]) {
        r = await runSF(c, A(), play({ ...withFix, review: { ...rv([F("Critical")]), reviewed_head: head } }));
        const rc2 = r.calls.find((x) => x.label.startsWith("recheck:")).prompt;
        check(rc2.includes("diff main...HEAD") && !rc2.includes("rm -rf"), `sprint-flow: reviewed_head ${JSON.stringify(head)} falls back to the sprint diff`);
      }
    }

    // 24. v1.33.0 — one verifier per round, not per finding: each Critical alone, the Important findings
    //     together (at most 6 to a verifier), one verdict per finding, a missing verdict is `unverified`
    {
      const idsIn = (o) => [...o.prompt.matchAll(/^(F\d+)$/gm)].map((m) => m[1]);
      const imp = (n) => F("Important", `src/i${n}.ts:1`, `issue ${n}`);
      // F1 Critical, F2..F8 Important (7), F9 Critical, F10 Minor
      const found = [F("Critical", "src/c1.ts:1", "crit one"), ...[1, 2, 3, 4, 5, 6, 7].map(imp), F("Critical", "src/c2.ts:1", "crit two"), F("Minor", "src/m.ts:1", "nit")];
      const verdicts = (o) => {
        const ids = idsIn(o);
        if (!o.label.includes("batch")) return { verdicts: ids.map((id) => ({ id, verdict: "confirmed", evidence: "e", note: "real", method: "read" })) };
        const out = ids
          .filter((id) => id !== "F5") // the batch verifier returns nothing for F5
          .map((id) => (id === "F3" ? { id, verdict: "refuted", evidence: "src/i2.ts:1", note: "handled", method: "ran", command: "node t.js", output: "ok" } : id === "F4" ? { id, verdict: "downgrade-minor", evidence: "e", note: "cosmetic" } : { id, verdict: "confirmed", evidence: "e", note: "real" }));
        // a verdict for an id nobody asked about is ignored; the first verdict for an id wins
        return { verdicts: [{ id: "F99", verdict: "refuted", evidence: "e", note: "n" }, { id: "F2", verdict: "confirmed", evidence: "e", note: "first" }, { id: "F2", verdict: "refuted", evidence: "e", note: "second" }, ...out] };
      };
      const fixAll = (o) => st("DONE", { fixes: [...o.prompt.matchAll(/^(F\d+) \[/gm)].map((m) => ({ id: m[1], disposition: "fixed", detail: "def" })) });
      const results = (o) => ({ results: idsIn(o).map((id) => ({ id, resolved: true, evidence: "guarded" })) });
      r = await runSF(c, A(), play({ exec: st("DONE"), review: { findings: found, summary: "many", reviewed_by: BY }, verify: verdicts, fix: fixAll, recheck: results }));
      const vcalls = r.calls.filter((x) => x.label.startsWith("verify:"));
      eq(vcalls.map((x) => x.label), ["verify:S-001#1", "verify:S-001#9", "verify:S-001#batch1", "verify:S-001#batch2"], "sprint-flow: each Critical gets its own verifier; the Important findings share one, six to a verifier");
      eq(vcalls.map((x) => idsIn(x)), [["F1"], ["F9"], ["F2", "F3", "F4", "F5", "F6", "F7"], ["F8"]], "sprint-flow: the verifier prompts name exactly their own findings (the Minor goes to none)");
      check(vcalls.every((x) => x.agentType === "finding-verifier" && x.hasSchema && x.model === "sonnet"), "sprint-flow: batch verifiers are finding-verifiers on the routed model");
      check(/Judge each finding on its own evidence/.test(vcalls[2].prompt) && /exactly one verdict per finding id/.test(vcalls[2].prompt) && /treated as unverified/.test(vcalls[2].prompt), "sprint-flow: a batch prompt says to refute each finding on its own evidence and what a missing verdict means");
      check(!/Judge each finding/.test(vcalls[0].prompt) && vcalls[0].prompt.includes("crit one") && !vcalls[0].prompt.includes("issue 1"), "sprint-flow: a Critical's prompt is its own finding only");
      const byId = Object.fromEntries(r.result.review.findings.map((f) => [f.id, f]));
      eq([byId.F3.disposition, byId.F3.method, byId.F4.severity, byId.F4.disposition], ["refuted", "ran", "Minor", "noted"], "sprint-flow: each finding takes its own verdict from the batch (refuted, downgraded)");
      eq([byId.F2.disposition, byId.F10.disposition], ["fixed", "noted"], "sprint-flow: the first verdict for an id wins, an unknown id is ignored, and the Minor is never verified");
      check(r.calls.find((x) => x.label.startsWith("fix:")).prompt.includes("F5 [Important, unverified]"), "sprint-flow: a finding the batch returned no verdict for is unverified, and goes to the executor flagged as such");
      eq(r.result?.review.counts.refuted, 1, "sprint-flow: only the finding the verifier refuted is refuted");
      // the re-check batches the same way: F1 and F9 alone, the five open Important findings together
      const rcalls = r.calls.filter((x) => x.label.startsWith("recheck:"));
      eq(rcalls.map((x) => x.label), ["recheck:S-001:F1", "recheck:S-001:F9", "recheck:S-001:batch1"], "sprint-flow: the re-check gives a Critical its own verifier and batches the Important findings");
      eq(idsIn(rcalls[2]), ["F2", "F5", "F6", "F7", "F8"], "sprint-flow: the re-check batch holds the open Important findings only");
      eq([r.result?.status, r.result?.review.counts.fixed, r.result?.review.counts.open], ["READY_TO_LAND", 7, 0], "sprint-flow: every confirmed finding lands fixed via the batched re-check");
      check(c.src.includes("const VERIFY_BATCH_MAX = 6"), "sprint-flow: the batch ceiling is 6");

      // a re-check batch that returns nothing for a finding leaves it open
      r = await runSF(c, A(), play({ exec: st("DONE"), review: { findings: [imp(1), imp(2)], summary: "s", reviewed_by: BY }, verify: verdicts, fix: fixAll, recheck: (o) => ({ results: idsIn(o).filter((x) => x === "F1").map((id) => ({ id, resolved: true, evidence: "guarded" })) }) }));
      eq([r.result?.status, r.result?.review.findings.map((f) => f.disposition)], ["PARKED", ["fixed", "open"]], "sprint-flow: a re-check with no result for a finding leaves that finding open");
      check(/F2.*re-check did not return/.test(r.result?.question.context + r.result?.review_record.join("\n")) || /OPEN: re-check did not return/.test(r.result?.review_record.join("\n")), "sprint-flow: …and the record says the re-check did not return");

      // a verifier that dies leaves its whole batch unverified, never refuted
      r = await runSF(c, A(), play({ exec: st("DONE"), review: { findings: [imp(1), imp(2)], summary: "s", reviewed_by: BY }, verify: null, fix: fixAll, recheck: results }));
      eq([r.result?.status, r.calls.filter((x) => x.label.startsWith("verify:")).length, r.result?.review.counts.refuted], ["READY_TO_LAND", 1, 0], "sprint-flow: two Important findings cost one verifier; a dead verifier refutes nothing");
      check(r.calls.find((x) => x.label.startsWith("fix:")).prompt.includes("F1 [Important, unverified]") && r.calls.find((x) => x.label.startsWith("fix:")).prompt.includes("F2 [Important, unverified]"), "sprint-flow: a dead verifier leaves both findings unverified");

      // exactly 6 Important findings are one batch; 7 are two
      r = await runSF(c, A(), play({ exec: st("DONE"), review: { findings: [1, 2, 3, 4, 5, 6].map(imp), summary: "s", reviewed_by: BY }, verify: verdicts, fix: fixAll, recheck: results }));
      eq(r.calls.filter((x) => x.label.startsWith("verify:")).length, 1, "sprint-flow: six Important findings are a single verifier");
    }

    // 25. v1.33.0 — kind: spike gets one review lens whatever its risk
    {
      for (const risk of ["low", "high"]) {
        r = await runSF(c, A({}, { risk, kind: "spike" }), play({ exec: st("DONE"), review: clean }));
        eq(labels(r), ["exec:S-001", "review:S-001:spike"], `sprint-flow: a ${risk}-risk spike is reviewed by the one spike lens`);
        const sp = r.calls[1].prompt;
        check(/--lens spike /.test(sp) && new RegExp(`--risk ${risk} `).test(sp), `sprint-flow: the spike review passes --lens spike and keeps --risk ${risk}`);
        check(/is the question answered/.test(sp) && /reproduced from a committed command/.test(sp) && /production behaviour unchanged/.test(sp) && /Critical finding/.test(sp) && /not a spike/.test(sp), "sprint-flow: the spike lens asks the four questions and makes a changed production path Critical");
        check(/spike review/.test(r.result?.review_record[0]) && !/high-risk deep pass/.test(r.result?.review_record[0]), "sprint-flow: a clean spike record names the spike review");
      }
      // args.kind at the top level is read too; any other kind is an ordinary sprint
      r = await runSF(c, A({ kind: "spike" }), play({ exec: st("DONE"), review: clean }));
      eq(labels(r), ["exec:S-001", "review:S-001:spike"], "sprint-flow: a top-level args.kind: spike is accepted");
      r = await runSF(c, A({}, { risk: "high", kind: "feature" }), play({ exec: st("DONE"), review: clean }));
      eq(labels(r).slice(1), ["review:S-001:correctness", "review:S-001:security", "review:S-001:tests"], "sprint-flow: a kind other than spike is an ordinary sprint (three lenses at risk high)");
      r = await runSF(c, A({}, { risk: "high" }), play({ exec: st("DONE"), review: clean }));
      eq(labels(r).length, 4, "sprint-flow: no kind is an ordinary sprint");
      // a Critical the spike lens raises (production path changed) goes through verify and fix like any finding
      r = await runSF(c, A({}, { kind: "spike" }), play({ exec: st("DONE"), review: { findings: [F("Critical", "src/prod.ts:9", "spike switches a production path on")], summary: "not a spike", reviewed_by: BY }, verify: { verdict: "confirmed", evidence: "src/prod.ts:9", note: "real" }, fix: st("DONE", { fixes: [{ id: "F1", disposition: "fixed", detail: "def" }] }), recheck: { resolved: true, evidence: "reverted" } }));
      eq([r.result?.status, labels(r).filter((l) => l.startsWith("verify:")).length], ["READY_TO_LAND", 1], "sprint-flow: a Critical from the spike lens is verified and fixed like any other");
      // the lens text must match the one cross-review.mjs prompts with
      const xr2 = readFileSync(join(REPO, "lite/scripts/sprint/cross-review.mjs"), "utf8");
      const spikeJs = /const SPIKE_FOCUS = '([^']*)'/.exec(c.src)?.[1];
      const spikeXr = /\n  spike:\s*\n?\s*"([^"]*)"/.exec(xr2)?.[1];
      check(spikeJs && spikeJs === spikeXr, "sprint-flow: the spike lens focus is identical in sprint-flow.js and cross-review.mjs");
    }

    // 21. bad arguments
    for (const bad of [{ ...A(), sprint: { id: "nope", worktree: "/w" } }, { ...A(), routing: undefined }, { ...A(), sprint: { id: "S-001" } }]) {
      r = await runSF(c, bad, () => null);
      check(r.error instanceof Error, "sprint-flow: bad args should throw");
    }
  }
}

if (failed) {
  console.error(`test-workflows: ${failed} check(s) failed`);
  process.exit(1);
}
console.log(`test-workflows: all checks passed (${scripts.length} scripts)`);
