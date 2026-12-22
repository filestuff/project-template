#!/usr/bin/env node
// The decider (v1.29.0): scripts/sprint/decider.mjs — the rules a model must not be trusted with —
// and its two edges, cross-review.mjs --role opinion and decisions.mjs --decider decider.
// Real scripts, fake agy/claude binaries (no real Gemini call). Covers: a reserved (or unclassified)
// question is never admitted; a critical / risk-high sprint is never admitted; the per-wave cap
// (also under parallel callers); the one-way ratchet (a reserved verdict escalates and decides
// nothing); a disagreeing or reserved-saying second opinion escalates with both positions; a
// quota-limited or failed second opinion proceeds, is recorded, and never makes a second Claude
// call; the decision is recorded in the register grammar and listable; the off switch; defaults
// when routing.json lacks the keys; an admission is single-use.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { DEFAULTS, admitVerdict, mergeConfig, validateDecision } from "../full-overlay/scripts/sprint/decider.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const DECIDER = join(REPO, "full-overlay/scripts/sprint/decider.mjs");
const CROSS = join(REPO, "lite/scripts/sprint/cross-review.mjs");
const DECISIONS = join(REPO, "lite/scripts/sprint/decisions.mjs");
const tmp = mkdtempSync(join(tmpdir(), "decider-test-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));

let failed = 0;
const check = (cond, msg) => {
  if (!cond) {
    failed++;
    console.error(`FAIL ${msg}`);
  }
};
const eq = (a, b, msg) => check(JSON.stringify(a) === JSON.stringify(b), `${msg}\n   got:      ${JSON.stringify(a)}\n   expected: ${JSON.stringify(b)}`);

// ---------------------------------------------------------------- fixtures
const ROUTING = JSON.parse(readFileSync(join(REPO, "full-overlay/scripts/sprint/routing.json"), "utf8"));
let n = 0;
function fixture(routing = ROUTING) {
  const root = join(tmp, `repo-${++n}`);
  mkdirSync(join(root, "scripts/sprint"), { recursive: true });
  mkdirSync(join(root, "docs/sprints/in-progress"), { recursive: true });
  writeFileSync(join(root, "scripts/sprint/routing.json"), JSON.stringify(routing));
  return { root, ledger: join(root, "ledger") };
}

function mockBin(name, body) {
  const p = join(tmp, name);
  writeFileSync(p, `#!/usr/bin/env node\n${body}\n`);
  chmodSync(p, 0o755);
  return p;
}
// Fake agy: answers like Gemini would, per env. FAKE_LOG gets one line per call.
const AGY = mockBin(
  "agy",
  `
const fs = require("fs");
if (process.argv[2] === "models") { process.stdout.write(["neon","hydrogen"].flatMap((c) => ["low","medium","high","xhigh"].map((e) => "gemini-4-" + c + "-" + e)).join("\\n")); process.exit(0); }
if (process.argv[2] === "usage") process.exit(1); // the runner's quota read: no reading, and not a review call
fs.appendFileSync(process.env.FAKE_LOG, "agy " + process.argv[process.argv.indexOf("--model") + 1] + "\\n");
if (process.env.FAKE_MODE === "quota") { process.stderr.write("429 resource exhausted: quota"); process.exit(1); }
if (process.env.FAKE_MODE === "boom") { process.stderr.write("auth expired"); process.exit(1); }
const structured = process.env.FAKE_MODE === "garbage"
  ? { chosen: "z", class_verdict: "taste", confidence: 5, reasons: "r", would_change_if: "w" }
  : { chosen: process.env.FAKE_CHOICE || "a", class_verdict: process.env.FAKE_CLASS || "taste", confidence: 8, reasons: "gemini reasons", would_change_if: "evidence", ...JSON.parse(process.env.FAKE_REFERRAL || '{"referral":"none","referral_reason":""}') };
process.stdout.write(JSON.stringify({ status: "SUCCESS", structured_output: structured }));
`,
);
// Claude must never be called for the second opinion on a Claude host (no second Claude call).
const CLAUDE = mockBin(
  "claude",
  `
require("fs").appendFileSync(process.env.FAKE_LOG, "claude\\n");
const structured = { chosen: process.env.FAKE_CHOICE || "a", class_verdict: "taste", confidence: 8, reasons: "claude reasons", would_change_if: "evidence", referral: "none", referral_reason: "" };
process.stdout.write(JSON.stringify({ is_error: false, structured_output: structured }));
`,
);

function cli(f, cmd, flags, { stdin, env = {} } = {}) {
  const log = join(f.root, "fake.log");
  const r = spawnSync(process.execPath, [DECIDER, cmd, "--repo-root", f.root, "--ledger-dir", f.ledger, ...flags], {
    encoding: "utf8",
    input: stdin,
    env: { ...process.env, CROSS_REVIEW: "", CROSS_REVIEW_QUOTA_WAIT: "0", CROSS_REVIEW_AGY_BIN: AGY, CROSS_REVIEW_CLAUDE_BIN: CLAUDE, DECIDER_CROSS_REVIEW_SCRIPT: CROSS, FAKE_LOG: log, ...env },
  });
  const calls = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
  let out = null;
  try {
    out = JSON.parse(r.stdout);
  } catch {
    out = null;
  }
  return { status: r.status, out, calls, stderr: r.stderr, stdout: r.stdout };
}

const admit = (f, o = {}) =>
  cli(f, "admit", ["--sprint", o.sprint ?? "S-001", "--class", o.class ?? "taste", "--tier", o.tier ?? "standard", "--risk", o.risk ?? "low", "--options", String(o.options ?? 2)]).out;

const decision = (o = {}) => ({
  class_verdict: "taste",
  question: "Which cache?",
  options: [{ id: "a", text: "lru" }, { id: "b", text: "ttl" }],
  context: "src/a.ts:1 — either works",
  chosen: "a",
  decision: "use lru",
  principle: "reversible over locked-in",
  rejected: "ttl",
  undo: "swap the import",
  reasons: "the smaller blast radius",
  confidence: 9,
  referral: "none",
  referral_reason: "",
  reversibility: "easy",
  would_change_if: "ttl becomes required by the proposal",
  ...o,
});

const settle = (f, id, d, o = {}) => cli(f, "settle", ["--admission", id, "--host", o.host ?? "claude", "--mode", "wave"], { stdin: JSON.stringify(d), env: o.env });

// ---------------------------------------------------------------- config defaults
{
  const c = mergeConfig(null);
  eq([c.enabled, c.max_per_wave, c.excluded_tiers, c.excluded_risk, c.role], [true, 5, ["critical"], ["high"], { model: "fable", effort: "xhigh" }], "no routing.json: the defaults apply");
  eq(mergeConfig({}).second_opinion, DEFAULTS.second_opinion, "an older routing.json without a decider key gets the default second opinion");
  eq(mergeConfig({ decider: { enabled: "no", max_per_wave: -1, excluded_tiers: "critical" } }).max_per_wave, 5, "a malformed value falls back to its default");
  eq(mergeConfig({ decider: { enabled: false } }).enabled, false, "enabled: false switches it off");
  eq(mergeConfig(ROUTING).role, { model: "fable", effort: "xhigh" }, "the shipped routing.json names the strongest model for the role");
  eq(JSON.parse(JSON.stringify(ROUTING.decider)), { ...DEFAULTS }, "routing.json ships exactly the code defaults");
}

// ---------------------------------------------------------------- the gate: who may be asked
{
  const cfg = mergeConfig(null);
  const ask = (o) => admitVerdict(cfg, { class: "taste", tier: "standard", risk: "low", options: 2, ...o }, { calls: 0, opinions: 0 });
  eq(ask({}).allowed, true, "a taste question on a standard sprint is admitted");
  for (const cls of ["reserved", "mechanical", "unclassified", undefined, "TASTE"]) check(ask({ class: cls }).allowed === false, `class ${cls} is never admitted (a doubtful class is reserved)`);
  eq(ask({ tier: "critical" }).reason, "excluded-tier-critical", "a critical-tier sprint is excluded");
  eq(ask({ risk: "high" }).reason, "excluded-risk-high", "a risk: high sprint is excluded");
  eq(ask({ options: 1 }).reason, "fewer-than-two-options", "a question with one option cannot be chosen among");
  eq(admitVerdict(cfg, { class: "taste", tier: "standard", risk: "low", options: 2 }, { calls: 5, opinions: 0 }).reason, "cap", "the cap denies the sixth call");
  eq(admitVerdict({ ...cfg, enabled: false }, { class: "taste", tier: "standard", risk: "low", options: 2 }, { calls: 0, opinions: 0 }).reason, "disabled", "the off switch denies everything");
  eq(admitVerdict({ ...cfg, excluded_tiers: [] }, { class: "taste", tier: "critical", risk: "low", options: 2 }, { calls: 0, opinions: 0 }).allowed, true, "the exclusion is configuration, not hard-wired (changing it is the user's, per DECISION_POLICY)");

  const f = fixture();
  eq(admit(f, { class: "reserved" }).allowed, false, "CLI: reserved is denied");
  eq(admit(f, { class: "reserved" }).admission, null, "CLI: a denial carries no admission id");
  eq(admit(f, { tier: "critical" }).allowed, false, "CLI: critical denied");
  eq(admit(f, { risk: "high" }).allowed, false, "CLI: risk high denied");
  const a = admit(f);
  check(a.allowed === true && /^S-001-[0-9a-f]{6}$/.test(a.admission) && a.model === "fable" && a.effort === "xhigh", `CLI: an admitted question gets an id and the role's model: ${JSON.stringify(a)}`);
  eq(cli(f, "admit", ["--sprint", "S-001"]).status, 2, "CLI: missing flags exit 2");
}

// ---------------------------------------------------------------- the per-wave cap, also in parallel
{
  const f = fixture({ ...ROUTING, decider: { ...ROUTING.decider, max_per_wave: 3 } });
  const seq = [1, 2, 3, 4, 5].map((i) => admit(f, { sprint: `S-00${i}` }));
  eq(seq.map((x) => x.allowed), [true, true, true, false, false], "the cap admits exactly max_per_wave calls");
  eq(seq[3].reason, "cap", "past the cap the reason is the cap");
  const g = fixture({ ...ROUTING, decider: { ...ROUTING.decider, max_per_wave: 4 } });
  const runs = await Promise.all(
    Array.from({ length: 10 }, (_, i) => new Promise((resolve) => {
      const p = spawn(process.execPath, [DECIDER, "admit", "--repo-root", g.root, "--ledger-dir", g.ledger, "--sprint", `S-0${i}`, "--class", "taste", "--tier", "standard", "--risk", "low", "--options", "2"]);
      let out = "";
      p.stdout.on("data", (d) => (out += d));
      p.on("close", () => resolve(JSON.parse(out)));
    })),
  );
  eq(runs.filter((r) => r.allowed).length, 4, "ten parallel runs share one cap: exactly four are admitted");
  eq(new Set(runs.filter((r) => r.allowed).map((r) => r.admission)).size, 4, "…each with its own admission id");
  const off = fixture({ ...ROUTING, decider: { ...ROUTING.decider, enabled: false } });
  const o = admit(off);
  eq([o.allowed, o.reason], [false, "disabled"], "CLI: enabled:false denies — the arbiter-and-user path of v1.27.0 is all that is left");
}

const SO_REFERS = (kind, why = "the second opinion wants you") => ({ FAKE_REFERRAL: JSON.stringify({ referral: kind, referral_reason: why }) });
const positionsOf = (r) => r.out?.positions.map((p) => [p.by, p.chosen, p.referral]);

// ---------------------------------------------------------------- settle: the decision, the ratchet, the second opinion
{
  // a confident, easy choice: no second opinion, decided, recorded
  const f = fixture();
  const a = admit(f);
  const r = settle(f, a.admission, decision());
  eq([r.status, r.out?.outcome, r.out?.chosen, r.out?.second_opinion, r.calls, r.out?.settled_by], [0, "decided", "a", { status: "none" }, [], "decider.mjs"], "a confident easy choice is decided with no second opinion and no external call");
  const re = /^- \d{4}-\d{2}-\d{2} \(wave, taste, decider\): use lru — principle: reversible over locked-in — rejected: ttl — undo: swap the import — by: fable\/xhigh, confidence 9\/10, second opinion none$/;
  check(re.test(r.out?.record ?? ""), `the record line is in the register grammar and names model, confidence, second opinion: ${r.out?.record}`);
  eq(settle(f, a.admission, decision()).status, 3, "an admission is single-use (a second settle exits 3)");
  eq(settle(f, "S-001-ffffff", decision()).status, 3, "an unknown admission exits 3");
  eq(settle(f, admit(f, { class: "reserved" }).admission ?? "x", decision()).status, 3, "a denied question has nothing to settle");
}

{
  // upward ratchet: reserved verdict → escalate, decides nothing, asks nobody
  const f = fixture();
  const r = settle(f, admit(f).admission, decision({ class_verdict: "reserved", chosen: undefined, decision: undefined }));
  eq([r.out?.outcome, r.out?.class, r.out?.reason, r.out?.record, r.calls], ["escalate", "reserved", "upward-reclass", undefined, []], "a reserved verdict escalates, writes no record and spends no second opinion");
  // doubt → reserved: a missing or unknown verdict
  for (const bad of [{ class_verdict: undefined }, { class_verdict: "mechanical" }]) {
    const g = fixture();
    const x = settle(g, admit(g).admission, decision(bad));
    eq([x.out?.outcome, x.out?.class], ["escalate", "reserved"], `a result with class_verdict ${bad.class_verdict} is treated as reserved`);
  }
  // a malformed choice escalates rather than guessing
  const g = fixture();
  const x = settle(g, admit(g).admission, decision({ chosen: "q" }));
  check(x.out?.outcome === "escalate" && /invalid-result/.test(x.out.reason), `an option that does not exist escalates: ${x.out?.reason}`);
  check(validateDecision(decision({ confidence: 11 }), ["a", "b"]) !== null && validateDecision(decision({ reversibility: "meh" }), ["a", "b"]) !== null, "confidence and reversibility are validated");
}

{
  // low confidence → second opinion from Gemini; agreement keeps the decider's answer
  const f = fixture();
  let r = settle(f, admit(f).admission, decision({ confidence: 5 }), { env: { FAKE_CHOICE: "a" } });
  eq([r.out?.outcome, r.out?.second_opinion], ["decided", { status: "ok", provider: "gemini", model: "gemini-4-neon-high" }], "low confidence asks Gemini; agreement decides");
  eq(r.calls, ["agy gemini-4-neon-high"], "exactly one Gemini call, no Claude call");
  check(/second opinion gemini gemini-4-neon-high agreed$/.test(r.out?.record ?? ""), `the record names the second opinion: ${r.out?.record}`);

  // disagreement → escalate to the user with both positions; nothing is picked or averaged
  const g = fixture();
  r = settle(g, admit(g).admission, decision({ confidence: 5 }), { env: { FAKE_CHOICE: "b" } });
  eq([r.out?.outcome, r.out?.class, r.out?.reason, r.out?.record], ["escalate", "taste", "disagreement", undefined], "a disagreeing second opinion escalates and records nothing");
  eq(r.out?.positions.map((p) => [p.by, p.chosen, p.option]), [["decider", "a", "lru"], ["second opinion", "b", "ttl"]], "both positions travel to the user, each with its option text");

  // the second opinion calling it reserved is also a reason to ask the user
  const h = fixture();
  r = settle(h, admit(h).admission, decision({ confidence: 5 }), { env: { FAKE_CHOICE: "a", FAKE_CLASS: "reserved" } });
  eq([r.out?.outcome, r.out?.class, r.out?.reason], ["escalate", "reserved", "second-opinion-reserved"], "a second opinion that says reserved escalates as reserved");

  // hard to reverse asks even at high confidence; easy and confident does not; the switch turns it off
  const i = fixture();
  eq(settle(i, admit(i).admission, decision({ reversibility: "hard" })).calls.length, 1, "a hard-to-reverse choice asks for a second opinion even at confidence 9");
  const j = fixture({ ...ROUTING, decider: { ...ROUTING.decider, second_opinion: { ...ROUTING.decider.second_opinion, enabled: false } } });
  const off = settle(j, admit(j).admission, decision({ confidence: 2, reversibility: "hard" }));
  eq([off.out?.outcome, off.calls.length], ["decided", 0], "second_opinion.enabled:false never asks");
  const k = fixture({ ...ROUTING, decider: { ...ROUTING.decider, second_opinion: { ...ROUTING.decider.second_opinion, below_confidence: 3 } } });
  eq(settle(k, admit(k).admission, decision({ confidence: 5 })).calls.length, 0, "the confidence threshold is configuration");
}

{
  // quota exhaustion on the second opinion: proceed without it, record that, never a second Claude call
  const f = fixture();
  const r = settle(f, admit(f).admission, decision({ confidence: 4 }), { env: { FAKE_MODE: "quota" } });
  eq([r.out?.outcome, r.out?.second_opinion], ["decided", { status: "unavailable", reason: "quota" }], "a quota-limited second opinion proceeds and is recorded as unavailable (quota)");
  check(/second opinion unavailable \(quota\)$/.test(r.out?.record ?? ""), `the record says so: ${r.out?.record}`);
  check(r.calls.every((c) => c.startsWith("agy ")) && !r.calls.includes("claude"), `no Claude call stands in for it: ${JSON.stringify(r.calls)}`);
  // any other failure, and garbage output, are also "unavailable" — never a block, never a guess
  const g = fixture();
  eq(settle(g, admit(g).admission, decision({ confidence: 4 }), { env: { FAKE_MODE: "boom" } }).out?.second_opinion, { status: "unavailable", reason: "error" }, "a failed second opinion proceeds (error)");
  const h = fixture();
  eq(settle(h, admit(h).admission, decision({ confidence: 4 }), { env: { FAKE_MODE: "garbage" } }).out?.second_opinion, { status: "unavailable", reason: "invalid-output" }, "an unusable second opinion proceeds (invalid-output)");
  const i = fixture();
  eq(settle(i, admit(i).admission, decision({ confidence: 4 }), { env: { CROSS_REVIEW: "off" } }).out?.second_opinion, { status: "unavailable", reason: "cross-review-off" }, "CROSS_REVIEW=off is honoured");
}

{
  // second-opinion budget: past max_per_wave it is skipped and recorded
  const f = fixture({ ...ROUTING, decider: { ...ROUTING.decider, second_opinion: { ...ROUTING.decider.second_opinion, max_per_wave: 1 } } });
  const first = settle(f, admit(f).admission, decision({ confidence: 4 }));
  const second = settle(f, admit(f, { sprint: "S-002" }).admission, decision({ confidence: 4 }));
  eq([first.out?.second_opinion.status, second.out?.second_opinion, second.calls.length], ["ok", { status: "skipped", reason: "cap" }, 1], "the second second opinion is skipped (cap) and the answer stands");
  check(/second opinion skipped \(cap\)$/.test(second.out?.record ?? ""), `the record says it was skipped: ${second.out?.record}`);
}

{
  // an Antigravity host asks the OTHER provider (Claude), still never the host's own
  const f = fixture();
  const r = settle(f, admit(f).admission, decision({ confidence: 4 }), { host: "gemini", env: { FAKE_CHOICE: "a" } });
  eq([r.out?.outcome, r.out?.second_opinion.provider, r.calls], ["decided", "claude", ["claude"]], "host gemini: the second opinion is Claude, through claude -p");
}

// ---------------------------------------------------------------- referrals: the user decides what is theirs
{
  for (const kind of ["preference", "review"]) {
    const f = fixture();
    const r = settle(f, admit(f).admission, decision({ referral: kind, referral_reason: `a ${kind} thing` }), { env: { FAKE_CHOICE: "a" } });
    eq([r.out?.outcome, r.out?.kind, r.out?.class, r.out?.reason, r.out?.record, r.out?.referred_by], ["escalate", kind, "taste", "referral", undefined, "decider"], `a decider ${kind} referral escalates as ${kind} and decides nothing`);
    check(r.out?.referral_reason.includes(`a ${kind} thing`), `…carrying the stated reason: ${r.out?.referral_reason}`);
    eq([r.calls.length, positionsOf(r)], [1, [["decider", "a", kind], ["second opinion", "a", "none"]]], "…and still asks the second opinion, so both positions show even when they agree");
  }
  const q = fixture();
  const quota = settle(q, admit(q).admission, decision({ referral: "preference", referral_reason: "naming" }), { env: { FAKE_MODE: "quota" } });
  eq([quota.out?.outcome, quota.out?.kind, quota.out?.positions.length], ["escalate", "preference", 1], "a referral still escalates when the second opinion is unavailable");

  // the second opinion refers although both picked the same option
  const f = fixture();
  const r = settle(f, admit(f).admission, decision({ confidence: 5 }), { env: { FAKE_CHOICE: "a", ...SO_REFERS("preference", "wording is the user's") } });
  eq([r.out?.outcome, r.out?.kind, r.out?.referred_by, r.out?.record, r.calls.length], ["escalate", "preference", "second opinion", undefined, 1], "a second-opinion referral escalates even when both picked the same option");
  eq(positionsOf(r), [["decider", "a", "none"], ["second opinion", "a", "preference"]], "…with both positions");
  check(r.out?.referral_reason.includes("wording is the user's"), `…and the second opinion's reason: ${r.out?.referral_reason}`);

  // a confident, easy answer takes no second opinion
  const g = fixture();
  const none = settle(g, admit(g).admission, decision());
  eq([none.out?.outcome, none.out?.kind, none.calls], ["decided", undefined, []], "no referral, confident and easy: decided, no call");

  // fail closed: a missing or invalid referral is a review request
  for (const bad of [{ referral: undefined }, { referral: "maybe" }, { referral: null }]) {
    const h = fixture();
    const x = settle(h, admit(h).admission, decision(bad));
    eq([x.out?.outcome, x.out?.kind, x.out?.record], ["escalate", "review", undefined], `a decider result with referral ${JSON.stringify(bad.referral)} fails closed to review`);
  }
  const o = fixture();
  const x = settle(o, admit(o).admission, decision({ confidence: 5 }), { env: { FAKE_REFERRAL: JSON.stringify({ referral: "whatever" }) } });
  eq([x.out?.outcome, x.out?.kind], ["escalate", "review"], "an invalid second-opinion referral fails closed to review");
  const m = fixture();
  const missing = settle(m, admit(m).admission, decision({ confidence: 5 }), { env: { FAKE_REFERRAL: "{}" } });
  eq([missing.out?.outcome, missing.out?.kind], ["escalate", "review"], "a missing second-opinion referral fails closed to review");

  // the kinds stay apart: reserved, disagreement
  const d = fixture();
  eq(settle(d, admit(d).admission, decision({ class_verdict: "reserved" })).out?.kind, "reserved", "a reserved verdict is kind reserved");
  const e = fixture();
  eq(settle(e, admit(e).admission, decision({ confidence: 5 }), { env: { FAKE_CHOICE: "b" } }).out?.kind, "disagreement", "a different option is kind disagreement");
}

// ---------------------------------------------------------------- recorded, summarised, listable
{
  const f = fixture({ ...ROUTING, decider: { ...ROUTING.decider, max_per_wave: 10, second_opinion: { ...ROUTING.decider.second_opinion, max_per_wave: 10 } } });
  const ok = settle(f, admit(f, { sprint: "S-001" }).admission, decision({ confidence: 5 }));
  const esc = settle(f, admit(f, { sprint: "S-002" }).admission, decision({ class_verdict: "reserved" }));
  admit(f, { sprint: "S-003", tier: "critical" });
  admit(f, { sprint: "S-004", risk: "high" });
  admit(f, { sprint: "S-005", options: 1 });
  settle(f, admit(f, { sprint: "S-006" }).admission, decision({ referral: "preference", referral_reason: "naming" }));
  settle(f, admit(f, { sprint: "S-007" }).admission, decision({ referral: "review", referral_reason: "odd" }));
  settle(f, admit(f, { sprint: "S-008" }).admission, decision({ confidence: 5 }), { env: { FAKE_CHOICE: "b" } });
  const s = cli(f, "summary", ["--json"]).out;
  eq([s.calls, s.answered.map((x) => x.sprint), s.escalated.map((x) => [x.sprint, x.kind])], [5, ["S-001"], [["S-002", "reserved"], ["S-006", "preference"], ["S-007", "review"], ["S-008", "disagreement"]]], "the summary lists what was answered and what came to the user, with its kind");
  eq(s.referred, { reserved: 1, disagreement: 1, preference: 1, review: 1 }, "the summary counts what came to the user by kind");
  eq([s.arbiter_ruled.map((x) => [x.sprint, x.reason]), s.denied.map((x) => [x.sprint, x.reason])], [[["S-003", "excluded-tier-critical"], ["S-004", "excluded-risk-high"]], [["S-005", "fewer-than-two-options"]]], "critical and risk: high are listed as ruled by the arbiter; a one-option question as went to the user");
  const text = cli(f, "summary", []).stdout;
  check(text.includes("S-001") && text.includes("use lru") && text.includes("reserved 1, disagreement 1, preference 1, review 1") && text.includes("S-002: reserved") && text.includes("Ruled by the arbiter, decider not used: S-003") && text.includes("Went to you without the decider: S-005"), `the text summary reads for the wave close:\n${text}`);
  const audit = readFileSync(join(f.ledger, "decider.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.t === "result");
  eq(audit.map((e) => e.kind ?? "decided"), ["decided", "reserved", "preference", "review", "disagreement"], "the audit log records the kind of every result");
  check(esc.out?.outcome === "escalate", "setup: the second settle escalated");

  // the record goes into a sprint file; decisions.mjs lists it by decider and shows its `by:`
  const file = join(f.root, "docs/sprints/in-progress/S-001-x.md");
  writeFileSync(file, `---\nid: S-001\n---\n## Pre-Sprint Decisions\n\n${ok.out.record}\n- 2026-12-01 (wave, taste, arbiter): another — principle: p — rejected: r — undo: u\n`);
  const ls = spawnSync(process.execPath, [DECISIONS, "--root", f.root, "--decider", "decider", "--json"], { encoding: "utf8" });
  const j = JSON.parse(ls.stdout);
  eq([j.total, j.entries[0]?.decider, j.entries[0]?.class, j.entries[0]?.decision, j.entries[0]?.undo, j.thin], [1, "decider", "taste", "use lru", "swap the import", 0], "decisions.mjs --decider decider lists exactly the decider's answers, with rejected and undo, none thin");
  check(/confidence 5\/10, second opinion gemini gemini-4-neon-high agreed/.test(j.entries[0]?.by ?? ""), `…and its by: (model, confidence, second opinion): ${j.entries[0]?.by}`);
  const plain = spawnSync(process.execPath, [DECISIONS, "--root", f.root, "--decider", "decider"], { encoding: "utf8" }).stdout;
  check(/by: fable\/xhigh, confidence 5\/10/.test(plain), `the plain listing shows by: — ${plain}`);
  eq(spawnSync(process.execPath, [DECISIONS, "--root", f.root, "--decider", "nobody"], { encoding: "utf8" }).status, 1, "an unknown --decider value is still a usage error");
}

// ---------------------------------------------------------------- the opinion role in cross-review.mjs
{
  const f = fixture();
  const dry = spawnSync(process.execPath, [CROSS, "--role", "opinion", "--host", "claude", "--effort", "high", "--repo-root", f.root, "--dry-run"], { encoding: "utf8" });
  const p = JSON.parse(dry.stdout);
  eq([p.provider, p.route, p.hostFallback.allowed, p.transports.map((t) => t.model)], ["gemini", "cross", false, ["gemini-4-neon-high"]], "opinion: always the other provider, never a host fallback");
  const bad = spawnSync(process.execPath, [CROSS, "--role", "opinion", "--host", "claude", "--repo-root", f.root], { encoding: "utf8" });
  eq(bad.status, 2, "opinion without --opinion-file/--json is a usage error");
}

if (failed) {
  console.error(`test-decider: ${failed} check(s) failed`);
  process.exit(1);
}
console.log("test-decider: all checks passed");
