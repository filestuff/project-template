#!/usr/bin/env node
// Provider headroom, from Orca's own usage tracking (`orca account list`): how much of each
// provider's session (5 h) and weekly window is used, when it resets, how fresh the reading
// is — and one verdict per provider:
//
//   ok         both windows below `usage.lowPercent`
//   low        a window is at or past `usage.lowPercent`
//   exhausted  a window is at or past `usage.exhaustedPercent`
//   unknown    no fresh, readable measurement (orca missing, entry unavailable/errored/stale,
//              no window) — and `unknown` never blocks anything
//
//   usage.mjs [--provider claude|gemini] [--json] [--strict] [--root <repo-root>]
//
// Thresholds and the freshness limit come from the `usage` section of scripts/orca/config.json
// (defaults 80 / 95 / 30 minutes; a config that predates the section gets them from the code).
// Gemini is reached through the Antigravity `agy` CLI, so its numbers are Orca's `antigravity`
// entry (the "Gemini Models" buckets).
//
// Used by ready-check.mjs (a scheduled wave is skipped when Claude is exhausted) and by
// scripts/sprint/cross-review.mjs (a cross-provider review is moved to the host provider
// when the other provider is exhausted). Read-only: it issues exactly one `orca account list`.
//
// Best-effort like everything in scripts/orca/: it never throws and exits 0 whatever it finds —
// unless --strict (diagnostics): exit 1 when a selected provider is exhausted, 3 when one is
// unknown and none is exhausted. Exit 2 = usage error.
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeWindow, loadConfig, parseFlags, USAGE_PROVIDERS, usageReport } from "./orca-lib.mjs";

function usage(msg) {
  if (msg) console.error(`usage: ${msg}`);
  console.error("usage: usage.mjs [--provider claude|gemini] [--json] [--strict] [--root <repo-root>]");
  process.exit(2);
}

let parsed;
try {
  parsed = parseFlags(process.argv.slice(2), { bool: ["json", "strict", "help"], value: ["provider", "root"] });
} catch (e) {
  usage(e.message);
}
const { flags } = parsed;
if (flags.help) usage();
const providers = flags.provider ? [flags.provider] : Object.keys(USAGE_PROVIDERS);
if (!providers.every((p) => USAGE_PROVIDERS[p])) usage(`--provider must be one of ${Object.keys(USAGE_PROVIDERS).join(", ")}`);

const root = resolve(flags.root ?? join(dirname(fileURLToPath(import.meta.url)), "../.."));
const now = Date.now();
const { cfg } = loadConfig(root);
const report = usageReport(cfg, { providers, now });

if (flags.json) {
  console.log(JSON.stringify({ checkedAt: new Date(now).toISOString(), thresholds: cfg.usage, providers: report }, null, 2));
} else {
  for (const p of providers) {
    const v = report[p];
    const head = `usage: ${p.padEnd(6)} ${v.verdict.padEnd(9)}`;
    if (v.verdict === "unknown") console.log(`${head} no fresh reading — ${v.reason}`);
    else console.log(`${head} ${describeWindow("session", v.session, now)} · ${describeWindow("weekly", v.weekly, now)} · updated ${v.ageMinutes}m ago (${v.source})`);
  }
}

if (flags.strict) {
  const verdicts = providers.map((p) => report[p].verdict);
  process.exit(verdicts.includes("exhausted") ? 1 : verdicts.includes("unknown") ? 3 : 0);
}
process.exit(0);
