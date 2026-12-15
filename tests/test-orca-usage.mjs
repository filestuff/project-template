#!/usr/bin/env node
// scripts/orca/usage.mjs reads Orca's provider usage (`orca account list`) and turns it into one
// verdict per provider: ok | low | exhausted | unknown. Two callers act on that — ready-check
// (skips a wave) and cross-review (skips a doomed cross-provider call) — and both treat a wrong
// "exhausted" as a lost run and a wrong "ok" as a wasted one, so the thresholds, the freshness
// rule and every way a reading can be missing are pinned here, against the fake `orca`.
import { harness, makeRepo, usageLimits } from "./orca-fixture.mjs";

const { check, done } = harness("test-orca-usage");

const r = makeRepo();
const use = (limits) => r.setState({ account: limits });
const run = (args = [], extraEnv = {}) => {
  const res = r.script("scripts/orca/usage.mjs", args, { extraEnv });
  return { ...res, json: res.out.trim().startsWith("{") ? JSON.parse(res.out) : null };
};
const verdicts = (limits, args = []) => {
  use(limits);
  const res = run(["--json", ...args]);
  return { res, v: Object.fromEntries(Object.entries(res.json?.providers ?? {}).map(([k, x]) => [k, x.verdict])), p: res.json?.providers ?? {} };
};

// ---- healthy: both ok, with the headroom the operator wants to read
{
  const { res, v, p } = verdicts(usageLimits({ claude: { session: 40, weekly: 10 }, gemini: { session: 20, weekly: 31 } }));
  check(res.code === 0 && v.claude === "ok" && v.gemini === "ok", `healthy: both ok (${JSON.stringify(v)})`);
  check(p.claude.session.usedPercent === 40 && p.claude.weekly.usedPercent === 10 && p.claude.session.windowMinutes === 300 && p.claude.weekly.windowMinutes === 10080, "healthy: session and weekly used % and window length are reported");
  check(/^\d{4}-\d\d-\d\dT/.test(p.claude.session.resetsAt) && p.claude.ageMinutes === 1 && p.claude.source === "claude" && p.gemini.source === "antigravity", "healthy: reset time (ISO), freshness, and which Orca entry answered (gemini → antigravity)");
  check(res.json.thresholds.lowPercent === 80 && res.json.thresholds.exhaustedPercent === 95 && res.json.thresholds.maxAgeMinutes === 30, "the default thresholds are 80 / 95 / 30 minutes");
  const text = run().out.trim().split("\n");
  check(text.length === 2 && /^usage: claude\s+ok\s+session 40% used, resets \d{4}-\d\d-\d\dT\d\d:\d\dZ \(in 3h 0m\) · weekly 10% used/.test(text[0]) && /^usage: gemini\s+ok\s/.test(text[1]), `text mode: one line per provider (${text[0]})`);
}

// ---- thresholds: either window, inclusive
{
  const at = (claude) => verdicts(usageLimits({ claude })).v.claude;
  check(at({ session: 79, weekly: 79 }) === "ok", "79% / 79% is ok");
  check(at({ session: 80, weekly: 0 }) === "low", "session at 80% is low (inclusive)");
  check(at({ session: 0, weekly: 80 }) === "low", "weekly at 80% is low");
  check(at({ session: 94, weekly: 94 }) === "low", "94% is still low");
  check(at({ session: 95, weekly: 0 }) === "exhausted", "session at 95% is exhausted (inclusive)");
  check(at({ session: 10, weekly: 100 }) === "exhausted", "weekly at 100% is exhausted");
  const both = verdicts(usageLimits({ claude: { session: 97, weekly: 96, sessionResetMinutes: 60, weeklyResetMinutes: 4000 } })).p.claude;
  check(both.verdict === "exhausted" && both.binding.window === "weekly" && both.binding.usedPercent === 96, "two exhausted windows: the binding one is the window that resets LAST (the run cannot resume before it)");
  const lowest = verdicts(usageLimits({ claude: { session: 82, weekly: 91 } })).p.claude;
  check(lowest.verdict === "low" && lowest.binding.window === "weekly", "two low windows: the fullest is the binding one");
  check(verdicts(usageLimits({ claude: { session: 10, weekly: 10 } })).p.claude.binding === null, "ok has no binding window");
}

// ---- configurable thresholds, old configs, nonsense configs
{
  const original = r.read("scripts/orca/config.json");
  const cfg = JSON.parse(original);
  cfg.usage = { lowPercent: 50, exhaustedPercent: 60, maxAgeMinutes: 120, skipWhenLow: false };
  r.write("scripts/orca/config.json", JSON.stringify(cfg));
  let out = verdicts(usageLimits({ claude: { session: 55, weekly: 0, ageMinutes: 90 } }));
  check(out.v.claude === "low" && out.res.json.thresholds.lowPercent === 50, "usage.lowPercent / maxAgeMinutes come from config.json (90-minute-old data accepted at 120)");
  check(verdicts(usageLimits({ claude: { session: 60, weekly: 0 } })).v.claude === "exhausted", "usage.exhaustedPercent comes from config.json");

  cfg.usage = { lowPercent: 90, exhaustedPercent: 50 };
  r.write("scripts/orca/config.json", JSON.stringify(cfg));
  out = verdicts(usageLimits({ claude: { session: 85, weekly: 0 } }));
  check(out.res.json.thresholds.lowPercent === 80 && out.res.json.thresholds.exhaustedPercent === 95 && out.v.claude === "low", "low above exhausted is nonsense: both fall back to the defaults");

  cfg.usage = { lowPercent: "lots", maxAgeMinutes: -3 };
  r.write("scripts/orca/config.json", JSON.stringify(cfg));
  out = verdicts(usageLimits());
  check(out.res.json.thresholds.lowPercent === 80 && out.res.json.thresholds.maxAgeMinutes === 30, "non-numeric / negative values fall back to the defaults");

  delete cfg.usage; // a seeded config.json written before this section existed
  r.write("scripts/orca/config.json", JSON.stringify(cfg));
  out = verdicts(usageLimits({ claude: { session: 96, weekly: 0 } }));
  check(out.v.claude === "exhausted" && out.res.json.thresholds.exhaustedPercent === 95, "a config.json without a `usage` section gets the defaults from the code");
  r.write("scripts/orca/config.json", "not json at all");
  check(verdicts(usageLimits()).v.claude === "ok", "an unreadable config.json still works (defaults)");
  r.write("scripts/orca/config.json", original);
}

// ---- freshness
{
  check(verdicts(usageLimits({ claude: { session: 10, weekly: 10, ageMinutes: 29 } })).v.claude === "ok", "a 29-minute-old reading is fresh");
  const stale = verdicts(usageLimits({ claude: { session: 99, weekly: 99, ageMinutes: 31 } })).p.claude;
  check(stale.verdict === "unknown" && /stale \(updated 31m ago/.test(stale.reason), `a 31-minute-old reading is unknown, even at 99% (${stale.reason})`);
  const noStamp = usageLimits();
  delete noStamp.claude.updatedAt;
  check(verdicts(noStamp).v.claude === "unknown", "no updatedAt: freshness cannot be judged, so unknown");
  const future = usageLimits();
  future.claude.updatedAt = Date.now() + 60_000;
  check(verdicts(future).v.claude === "ok", "a timestamp slightly in the future (clock skew) is treated as fresh");
}

// ---- missing, null, errored — all unknown, never a throw
{
  const reason = (limits, p = "claude") => verdicts(limits).p[p];
  let x = reason(usageLimits({ claude: false }));
  check(x.verdict === "unknown" && /no entry/.test(x.reason), `missing provider: unknown (${x.reason})`);
  x = reason(usageLimits({ gemini: false }), "gemini");
  check(x.verdict === "unknown", "missing gemini (no antigravity, gemini entry unavailable): unknown");
  x = reason(usageLimits({ claude: { session: 99, weekly: 99, status: "unavailable" } }));
  check(x.verdict === "unknown" && /status unavailable/.test(x.reason), "status unavailable: unknown, whatever the percentages say");
  x = reason(usageLimits({ claude: { session: 99, weekly: 99, status: "error", error: "token expired" } }));
  check(x.verdict === "unknown" && /status error/.test(x.reason), "status error: unknown");
  x = reason(usageLimits({ claude: { session: 99, weekly: 99, error: "boom" } }));
  check(x.verdict === "unknown" && /error boom/.test(x.reason), "an error on an otherwise ok entry: unknown");
  x = reason(usageLimits({ claude: { session: null, weekly: null } }));
  check(x.verdict === "unknown" && /no usable window/.test(x.reason), "both windows null: unknown");
  check(reason(usageLimits({ claude: { session: null, weekly: 50 } })).verdict === "ok", "one window null: the other decides");
  check(reason(usageLimits({ claude: { session: null, weekly: 97 } })).verdict === "exhausted", "…also when it is exhausted");
  x = reason(usageLimits({ claude: { session: 99, weekly: 10, sessionResetMinutes: -5 } }));
  check(x.verdict === "ok" && x.session.expired === true, "a window whose reset time has passed is ignored (its percentage is from before the rollover)");
  check(reason(usageLimits({ claude: { session: 99, weekly: null, sessionResetMinutes: -5 } })).verdict === "unknown", "…and when it is the only window, unknown");
  const junk = usageLimits();
  junk.claude.session = { usedPercent: "lots" };
  junk.claude.weekly = { usedPercent: -4 };
  check(reason(junk).verdict === "unknown", "malformed windows (non-number, negative): unknown");
  const secs = usageLimits({ claude: { session: 97, weekly: 0 } });
  secs.claude.session.resetsAt = Math.floor(secs.claude.session.resetsAt / 1000);
  secs.claude.updatedAt = Math.floor(secs.claude.updatedAt / 1000);
  check(reason(secs).verdict === "exhausted" && reason(secs).ageMinutes === 1, "epoch seconds are read like epoch milliseconds");

  use({ $fail: "runtime_unavailable" });
  let res = run(["--json"]);
  check(res.code === 0 && res.json.providers.claude.verdict === "unknown" && /orca account list failed: runtime_unavailable/.test(res.json.providers.claude.reason), "`orca account list` failing: both unknown, exit 0");
  r.setState({ account: undefined });
  res = run();
  check(res.code === 0 && /unknown/.test(res.out), "an Orca without the command (error): unknown, exit 0");
  use("not an object");
  check(run(["--json"]).json.providers.claude.verdict === "unknown", "rateLimits that is not an object: unknown");
  res = run(["--json"], { ORCA_BIN: "/nonexistent/orca" });
  check(res.code === 0 && /not on PATH/.test(res.json.providers.claude.reason), "no orca binary: unknown, exit 0");
}

// ---- gemini is the antigravity entry
{
  const limits = usageLimits({ gemini: { session: 10, weekly: 10 } });
  limits.antigravity.buckets = [
    { id: "gemini-5h", name: "Gemini Models · Five Hour", usedPercent: 97, windowMinutes: 300, resetsAt: Date.now() + 3_600_000 },
    { id: "gemini-weekly", name: "Gemini Models · Weekly", usedPercent: 40, windowMinutes: 10080, resetsAt: Date.now() + 86_400_000 },
    { id: "3p-5h", name: "Claude and GPT models · Five Hour", usedPercent: 0, windowMinutes: 300, resetsAt: null },
    { id: "3p-weekly", name: "Claude and GPT models · Weekly", usedPercent: 0, windowMinutes: 10080, resetsAt: null },
  ];
  const g = verdicts(limits).p.gemini;
  check(g.verdict === "exhausted" && g.session.usedPercent === 97 && g.weekly.usedPercent === 40 && g.binding.window === "session", "gemini: the antigravity \"Gemini Models\" buckets are the budget (the entry's own top-level numbers do not mask them)");
  limits.antigravity.buckets = limits.antigravity.buckets.filter((b) => b.id.startsWith("3p"));
  check(verdicts(limits).p.gemini.verdict === "ok", "gemini: with only non-Gemini buckets the entry's own session/weekly stand");
  const fb = usageLimits({ gemini: { session: 10, weekly: 10, status: "unavailable" } });
  fb.gemini = { provider: "gemini", status: "ok", error: null, updatedAt: Date.now(), session: { usedPercent: 96, windowMinutes: 300, resetsAt: Date.now() + 600_000 }, weekly: null };
  const f = verdicts(fb).p.gemini;
  check(f.verdict === "exhausted" && f.source === "gemini", "gemini: when antigravity is unusable the plain `gemini` entry answers");
}

// ---- CLI
{
  use(usageLimits({ claude: { session: 99, weekly: 10 }, gemini: { session: 10, weekly: 10 } }));
  check(run(["--provider", "gemini", "--json"]).json.providers.claude === undefined && run(["--provider", "gemini", "--json"]).json.providers.gemini.verdict === "ok", "--provider selects one provider");
  check(run().code === 0 && run(["--json"]).code === 0, "exit 0 whatever the verdict (exhausted included)");
  check(run(["--strict"]).code === 1, "--strict: exit 1 when a selected provider is exhausted");
  check(run(["--strict", "--provider", "gemini"]).code === 0, "--strict: exit 0 when the selected provider is ok");
  use(usageLimits({ claude: { session: 85, weekly: 10 } }));
  check(run(["--strict"]).code === 0, "--strict: low is not a failure");
  use(usageLimits({ claude: false }));
  check(run(["--strict"]).code === 3, "--strict: exit 3 when a provider is unknown and none is exhausted");
  check(run(["--provider", "codex"]).code === 2 && run(["--bogus"]).code === 2, "a bad provider or flag is a usage error (exit 2)");
  const calls = r.called("account", "list").length;
  run();
  check(r.called("account", "list").length === calls + 1 && r.calls().every((c) => c.argv[0] === "account" || c.argv[0] === "linear"), "one `orca account list` per run, and nothing else (read-only)");
}

done();
