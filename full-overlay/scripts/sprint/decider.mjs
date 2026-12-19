#!/usr/bin/env node
// The decider's rules, enforced in code (v1.29.0; docs/DECISION_POLICY.md, orchestration/run-returns.md "The decider").
//
// A wave or train run that meets a TASTE question may spend one strongest-model call (the
// `decider` agent) instead of the user's attention. This script is the part of that flow a
// model must not be trusted with: who may be asked, how many times, what a second opinion
// does to the answer, and what is written down.
//
//   decider.mjs admit  --ledger-dir D --sprint S-NNN --class taste --tier T --risk low|high
//                      --options N [--repo-root R]
//       The gate. Prints {allowed, reason, admission, model, effort}. Denied (allowed:false)
//       for: the decider switched off, any class but taste (reserved, mechanical and
//       unclassified questions are never shown to it), a critical tier or risk: high sprint,
//       fewer than two options, or the per-wave cap. A denial means "the user decides" —
//       except `excluded-tier-*` / `excluded-risk-*`: the decider does not handle those sprints
//       and the caller keeps the pre-1.29 path (the arbiter rules on the taste question).
//   decider.mjs settle --ledger-dir D --admission ID --host claude|gemini [--mode wave|train]
//                      [--repo-root R]            (the decider's JSON result on stdin)
//       Applies the one-way ratchet and the second opinion to the decider's result and prints
//       {outcome: "decided", record, …} or {outcome: "escalate", kind, class, reason, positions}
//       where kind is reserved | disagreement | preference | review — why it reaches the user.
//       A class verdict of reserved escalates and decides nothing. So does a referral
//       (`referral`: preference | review, or missing/invalid = review) from the decider OR the
//       second opinion — even when both picked the same option. A second opinion (the
//       OPPOSITE provider, through cross-review.mjs --role opinion) is asked when confidence
//       is low or the choice is hard to reverse; if it names another option, or calls the
//       question reserved, the user decides — nothing is averaged. A quota-limited or failed
//       second opinion never blocks and never falls back to another Claude call: the answer
//       stands and the record says so.
//   decider.mjs summary --ledger-dir D [--json]
//       What the decider answered, escalated and was denied in this wave — for the wave close.
//
// Every admit and settle is appended to <ledger-dir>/decider.jsonl, under a lock, so parallel
// runs share one cap. Config: routing.json `decider` + `roles.decider`; a missing or
// malformed key takes the defaults below, so an older routing.json behaves as documented.
// Exit 0 · 2 usage · 3 unknown or already-used admission.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const DEFAULTS = {
  enabled: true,
  max_per_wave: 5,
  excluded_tiers: ["critical"],
  excluded_risk: ["high"],
  second_opinion: { enabled: true, below_confidence: 7, on_hard_to_reverse: true, max_per_wave: 3 },
};
export const DEFAULT_ROLE = { model: "fable", effort: "xhigh" };

const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const count = (v, d) => (Number.isInteger(v) && v >= 0 ? v : d);
const list = (v, d) => (Array.isArray(v) ? v.map(String) : d);
const flag = (v, d) => (typeof v === "boolean" ? v : d);

function mergeOpinion(raw) {
  const o = isObj(raw) ? raw : {};
  const d = DEFAULTS.second_opinion;
  return {
    enabled: flag(o.enabled, d.enabled),
    below_confidence: count(o.below_confidence, d.below_confidence),
    on_hard_to_reverse: flag(o.on_hard_to_reverse, d.on_hard_to_reverse),
    max_per_wave: count(o.max_per_wave, d.max_per_wave),
  };
}

export function mergeConfig(routing) {
  const r = isObj(routing) ? routing : {};
  const c = isObj(r.decider) ? r.decider : {};
  const role = isObj(r.roles?.decider) ? r.roles.decider : {};
  return {
    enabled: flag(c.enabled, DEFAULTS.enabled),
    max_per_wave: count(c.max_per_wave, DEFAULTS.max_per_wave),
    excluded_tiers: list(c.excluded_tiers, DEFAULTS.excluded_tiers),
    excluded_risk: list(c.excluded_risk, DEFAULTS.excluded_risk),
    second_opinion: mergeOpinion(c.second_opinion),
    role: { model: role.model || DEFAULT_ROLE.model, effort: role.effort || DEFAULT_ROLE.effort },
  };
}

export function loadConfig(repoRoot) {
  try {
    return mergeConfig(JSON.parse(readFileSync(join(repoRoot, "scripts/sprint/routing.json"), "utf8")));
  } catch {
    return mergeConfig(null);
  }
}

// ---------------------------------------------------------------- the gate
export function admitVerdict(cfg, req, used) {
  const deny = (reason) => ({ allowed: false, reason });
  if (!cfg.enabled) return deny("disabled");
  if (req.class !== "taste") return deny(`class-${req.class || "unclassified"}`);
  if (cfg.excluded_tiers.includes(req.tier)) return deny(`excluded-tier-${req.tier}`);
  if (cfg.excluded_risk.includes(req.risk)) return deny(`excluded-risk-${req.risk}`);
  if (!(req.options >= 2)) return deny("fewer-than-two-options");
  if (used.calls >= cfg.max_per_wave) return deny("cap");
  return { allowed: true, reason: "ok" };
}

export const labelsFor = (n) => Array.from({ length: n }, (_, i) => String.fromCharCode(97 + i));

// ---------------------------------------------------------------- the ledger log
const logPath = (dir) => join(dir, "decider.jsonl");

export function readLog(dir) {
  if (!existsSync(logPath(dir))) return [];
  return readFileSync(logPath(dir), "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l)];
      } catch {
        return [];
      }
    });
}

const append = (dir, event) => appendFileSync(logPath(dir), `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);

export const usedOf = (events) => ({
  calls: events.filter((e) => e.t === "admit" && e.allowed).length,
  opinions: events.filter((e) => e.t === "opinion").length,
});

function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function withLock(dir, fn) {
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, ".decider.lock");
  for (let i = 0; ; i++) {
    try {
      mkdirSync(lock);
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      if (i >= 200) rmSync(lock, { recursive: true, force: true });
      else pause(25);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

export function admit(cfg, dir, req) {
  return withLock(dir, () => {
    const verdict = admitVerdict(cfg, req, usedOf(readLog(dir)));
    const id = verdict.allowed ? `${req.sprint}-${randomBytes(3).toString("hex")}` : null;
    append(dir, { t: "admit", id, sprint: req.sprint, class: req.class, tier: req.tier, risk: req.risk, options: req.options, ...verdict });
    return { ...verdict, admission: id, model: cfg.role.model, effort: cfg.role.effort };
  });
}

// ---------------------------------------------------------------- settling a result
const CONFIDENCE = (n) => Number.isInteger(n) && n >= 1 && n <= 10;
export const REFERRALS = ["none", "preference", "review"];

// Whether the model says the user should decide. Anything but an explicit "none" refers —
// a missing or unknown value fails closed, like a missing class verdict.
export function referralOf(x) {
  if (!isObj(x) || !REFERRALS.includes(x.referral)) return { kind: "review", reason: "the referral field is missing or invalid (failing closed)" };
  if (x.referral === "none") return { kind: "none", reason: "" };
  const reason = typeof x.referral_reason === "string" && x.referral_reason.trim() ? x.referral_reason.trim() : "no reason stated";
  return { kind: x.referral, reason };
}

const TEXT_FIELDS = ["decision", "principle", "rejected", "undo", "reasons", "would_change_if", "question"];

export function validateDecision(d, labels) {
  if (!isObj(d)) return "the decider's result is not an object";
  if (!["taste", "reserved"].includes(d.class_verdict)) return "class_verdict must be taste or reserved";
  if (d.class_verdict === "reserved") return null;
  if (!labels.includes(d.chosen)) return `chosen "${d.chosen}" is not one of the options (${labels.join(", ")})`;
  const blank = TEXT_FIELDS.find((k) => typeof d[k] !== "string" || !d[k].trim());
  if (blank) return `"${blank}" is missing`;
  if (!CONFIDENCE(d.confidence)) return "confidence must be an integer 1-10";
  if (!["easy", "hard"].includes(d.reversibility)) return "reversibility must be easy or hard";
  return null;
}

export function wantsOpinion(cfg, d, ref = { kind: "none" }) {
  const so = cfg.second_opinion;
  if (!so.enabled) return null;
  if (ref.kind !== "none") return "referral";
  if (d.confidence < so.below_confidence) return "low-confidence";
  if (so.on_hard_to_reverse && d.reversibility === "hard") return "hard-to-reverse";
  return null;
}

const optionText = (d, id) => (Array.isArray(d.options) ? d.options.find((o) => o?.id === id)?.text : undefined) ?? "";

export function position(by, model, d) {
  const ref = referralOf(d);
  return { by, model, chosen: d.chosen, option: optionText(d, d.chosen), reasons: d.reasons, confidence: d.confidence, referral: ref.kind, referral_reason: ref.reason };
}

// kind: why it reaches the user — reserved | disagreement | preference | review.
const escalate = (kind, reason, positions = [], extra = {}) => ({ outcome: "escalate", kind, class: kind === "reserved" ? "reserved" : "taste", reason, positions, ...extra });

// One-line free text: the record grammar splits on " — key:", so keep it out of the values.
const oneLine = (s) => String(s).replace(/\s*[\r\n]+\s*/g, " ").replace(/\s+—\s+/g, " - ").trim();

export function opinionNote(so) {
  if (so.status === "none") return "none";
  if (so.status === "ok") return `${so.provider} ${so.model} agreed`;
  return `${so.status === "skipped" ? "skipped" : "unavailable"} (${so.reason})`;
}

export function recordLine({ date, mode, cfg, d, so }) {
  const by = `${cfg.role.model}/${cfg.role.effort}, confidence ${d.confidence}/10, second opinion ${opinionNote(so)}`;
  return `- ${date} (${mode}, taste, decider): ${oneLine(d.decision)} — principle: ${oneLine(d.principle)} — rejected: ${oneLine(d.rejected)} — undo: ${oneLine(d.undo)} — by: ${oneLine(by)}`;
}

// Neither the second opinion nor a referral ever overrides the decider; each only adds a reason to ask the user.
export function conflictOf(cfg, d, ref, op) {
  const positions = [position("decider", cfg.role.model, d), ...(op ? [position("second opinion", op.by.model, { ...op, options: d.options })] : [])];
  if (op?.class_verdict === "reserved") return escalate("reserved", "second-opinion-reserved", positions);
  const opRef = op ? referralOf(op) : { kind: "none", reason: "" };
  const referrers = [ref.kind !== "none" && "decider", opRef.kind !== "none" && "second opinion"].filter(Boolean);
  if (referrers.length) {
    const first = ref.kind !== "none" ? ref : opRef;
    const why = referrers.map((w) => `${w}: ${w === "decider" ? ref.reason : opRef.reason}`).join(" | ");
    return escalate(first.kind, "referral", positions, { referred_by: referrers.join(" + "), referral_reason: why });
  }
  if (op && op.chosen !== d.chosen) return escalate("disagreement", "disagreement", positions);
  return null;
}

export function settleResult({ cfg, date, mode, labels }, d, so, opinion, ref = referralOf(d)) {
  const invalid = validateDecision(d, labels);
  if (invalid) return escalate(d?.class_verdict === "taste" ? "review" : "reserved", `invalid-result: ${invalid}`);
  if (d.class_verdict === "reserved") return escalate("reserved", "upward-reclass", [position("decider", cfg.role.model, d)]);
  const conflict = conflictOf(cfg, d, ref, opinion);
  if (conflict) return conflict;
  const record = recordLine({ date, mode, cfg, d, so });
  return { outcome: "decided", chosen: d.chosen, decision: oneLine(d.decision), confidence: d.confidence, second_opinion: so, record, settled_by: "decider.mjs" };
}

// ---------------------------------------------------------------- the second opinion
const here = dirname(fileURLToPath(import.meta.url));

function runCrossReview(args, env) {
  const script = process.env.DECIDER_CROSS_REVIEW_SCRIPT || join(here, "cross-review.mjs");
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env, timeout: 900_000, maxBuffer: 16 * 1024 * 1024 });
}

const REASON_BY_EXIT = { 4: "cross-review-off", 5: "quota" };

function parseOpinion(stdout, labels) {
  try {
    const o = JSON.parse(stdout);
    const ok = labels.includes(o.chosen) && ["taste", "reserved"].includes(o.class_verdict) && CONFIDENCE(o.confidence);
    return ok ? o : null;
  } catch {
    return null;
  }
}

export function askOpinion(ctx, d, labels) {
  const dir = mkdtempSync(join(tmpdir(), "decider-opinion-"));
  try {
    const file = join(dir, "question.json");
    writeFileSync(file, JSON.stringify({ question: d.question, options: d.options, context: d.context ?? "", sprint_file: ctx.sprintFile ?? "", policy: "docs/DECISION_POLICY.md" }));
    const args = ["--role", "opinion", "--host", ctx.host, "--tier", ctx.tier, "--risk", ctx.risk, "--model-class", ctx.cfg.role.model, "--effort", "high", "--opinion-file", file, "--repo-root", ctx.repoRoot, "--json"];
    const res = runCrossReview(args, { ...process.env, CROSS_REVIEW: process.env.CROSS_REVIEW || "" });
    if (res.status !== 0) return { so: { status: "unavailable", reason: REASON_BY_EXIT[res.status] || "error" } };
    const o = parseOpinion(res.stdout, labels);
    if (!o) return { so: { status: "unavailable", reason: "invalid-output" } };
    const by = { provider: o.reviewed_by?.provider ?? "unknown", model: o.reviewed_by?.model ?? "unknown" };
    return { so: { status: "ok", ...by }, opinion: { ...o, by } };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Reserve the opinion slot under the lock, so two runs settling at once cannot both take the last one.
function reserveOpinion(cfg, dir, sprint, why) {
  return withLock(dir, () => {
    const used = usedOf(readLog(dir));
    if (used.opinions >= cfg.second_opinion.max_per_wave) return false;
    append(dir, { t: "opinion", sprint, why });
    return true;
  });
}

function gatherOpinion(ctx, d, labels, ref) {
  const why = wantsOpinion(ctx.cfg, d, ref);
  if (!why) return { so: { status: "none" } };
  if (!reserveOpinion(ctx.cfg, ctx.dir, ctx.sprint, why)) return { so: { status: "skipped", reason: "cap" } };
  return askOpinion(ctx, d, labels);
}

export function settle(ctx, admission, d) {
  const labels = labelsFor(admission.options);
  const early = validateDecision(d, labels) || d.class_verdict === "reserved";
  const ref = early ? { kind: "none", reason: "" } : referralOf(d);
  const { so, opinion } = early ? { so: { status: "none" } } : gatherOpinion({ ...ctx, tier: admission.tier, risk: admission.risk, sprint: admission.sprint }, d, labels, ref);
  const result = settleResult({ cfg: ctx.cfg, date: ctx.date, mode: ctx.mode, labels }, d, so, opinion, ref);
  return { ...result, admission: admission.id, sprint: admission.sprint, second_opinion: result.second_opinion ?? so };
}

export function settleAdmission(ctx, id) {
  return withLock(ctx.dir, () => {
    const events = readLog(ctx.dir);
    const admission = events.find((e) => e.t === "admit" && e.allowed && e.id === id);
    if (!admission || events.some((e) => e.t === "settle" && e.admission === id)) return null;
    append(ctx.dir, { t: "settle", admission: id, sprint: admission.sprint, pending: true });
    return admission;
  });
}

export function settleAndLog(ctx, id, d) {
  const admission = settleAdmission(ctx, id);
  if (!admission) return null;
  const result = settle(ctx, admission, d);
  append(ctx.dir, { t: "result", admission: id, ...result });
  return result;
}

// ---------------------------------------------------------------- the wave summary
const KINDS = ["reserved", "disagreement", "preference", "review"];
const keptByArbiter = (reason) => /^excluded-(tier|risk)-/.test(reason ?? "");

export function summarize(events) {
  const results = events.filter((e) => e.t === "result");
  const used = usedOf(events);
  const escalated = results.filter((r) => r.outcome === "escalate").map((r) => ({ sprint: r.sprint, kind: r.kind ?? "reserved", class: r.class, reason: r.reason, referral_reason: r.referral_reason ?? "", positions: r.positions }));
  const denials = events.filter((e) => e.t === "admit" && !e.allowed).map((e) => ({ sprint: e.sprint, reason: e.reason }));
  return {
    calls: used.calls,
    opinions: used.opinions,
    answered: results.filter((r) => r.outcome === "decided").map((r) => ({ sprint: r.sprint, record: r.record, second_opinion: r.second_opinion })),
    escalated,
    referred: Object.fromEntries(KINDS.map((k) => [k, escalated.filter((e) => e.kind === k).length])),
    arbiter_ruled: denials.filter((x) => keptByArbiter(x.reason)),
    denied: denials.filter((x) => !keptByArbiter(x.reason)),
  };
}

export function renderSummary(s, cfg) {
  const out = [`Decider: ${s.calls} of ${cfg.max_per_wave} call(s), ${s.opinions} second opinion(s) of ${cfg.second_opinion.max_per_wave}`];
  out.push("Answered by the decider (reverse any by editing its Pre-Sprint Decisions line):");
  for (const a of s.answered) out.push(`- ${a.sprint}: ${a.record.replace(/^- /, "")}`);
  if (!s.answered.length) out.push("- none");
  out.push(`Came to you from the decider, by kind: ${KINDS.map((k) => `${k} ${s.referred[k]}`).join(", ")}`);
  for (const e of s.escalated) out.push(`- ${e.sprint}: ${e.kind} (${e.reason}${e.referral_reason ? `: ${e.referral_reason}` : ""})`);
  for (const x of s.arbiter_ruled) out.push(`Ruled by the arbiter, decider not used: ${x.sprint} (${x.reason})`);
  for (const x of s.denied) out.push(`Went to you without the decider: ${x.sprint} (${x.reason})`);
  return out.join("\n");
}

// ---------------------------------------------------------------- command line
function parseFlags(argv) {
  const f = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) continue;
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) f[argv[i].slice(2)] = true;
    else {
      f[argv[i].slice(2)] = next;
      i++;
    }
  }
  return f;
}

const usage = (msg) => {
  console.error(`decider: ${msg}\nusage: decider.mjs admit|settle|summary --ledger-dir D … (see the header of this file)`);
  process.exit(2);
};

const need = (f, ...keys) => {
  for (const k of keys) if (typeof f[k] !== "string" || !f[k]) usage(`--${k} is required`);
};

function cmdAdmit(f, cfg) {
  need(f, "ledger-dir", "sprint", "class", "tier", "risk", "options");
  const options = Number(f.options);
  if (!Number.isInteger(options)) usage("--options must be an integer");
  return admit(cfg, resolve(f["ledger-dir"]), { sprint: f.sprint, class: f.class, tier: f.tier, risk: f.risk, options });
}

function cmdSettle(f, cfg) {
  need(f, "ledger-dir", "admission", "host");
  if (!["claude", "gemini"].includes(f.host)) usage("--host must be claude or gemini");
  let d;
  try {
    d = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    d = null;
  }
  const ctx = { cfg, dir: resolve(f["ledger-dir"]), host: f.host, mode: f.mode || "wave", date: new Date().toISOString().slice(0, 10), repoRoot: resolve(f["repo-root"] || process.cwd()), sprintFile: f["sprint-file"] };
  const result = settleAndLog(ctx, f.admission, d);
  if (!result) {
    console.error(`decider: admission "${f.admission}" is unknown, was denied, or was already settled`);
    process.exit(3);
  }
  return result;
}

function cmdSummary(f, cfg) {
  need(f, "ledger-dir");
  const s = summarize(readLog(resolve(f["ledger-dir"])));
  return f.json ? s : { text: renderSummary(s, cfg) };
}

function main(argv) {
  const [cmd, ...rest] = argv;
  const f = parseFlags(rest);
  const cfg = loadConfig(resolve(f["repo-root"] || process.cwd()));
  const run = { admit: cmdAdmit, settle: cmdSettle, summary: cmdSummary }[cmd];
  if (!run) usage(`unknown command "${cmd ?? ""}"`);
  const out = run(f, cfg);
  console.log(out.text ?? JSON.stringify(out));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
