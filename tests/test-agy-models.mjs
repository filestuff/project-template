#!/usr/bin/env node
// Tests v1.40.0 model naming: scripts/sprint/agy-models.mjs picks the newest listed version of a
// Gemini class, cross-review.mjs uses it, and no shipped file names a model version.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { modelClassOf, newestModel } from "../lite/scripts/sprint/agy-models.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const RUNNER = join(REPO, "lite/scripts/sprint/cross-review.mjs");
const tmp = mkdtempSync(join(tmpdir(), "agy-models-test-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));

let failed = 0;
const check = (cond, msg) => {
  if (!cond) {
    failed++;
    console.error(`FAIL ${msg}`);
  }
};
const eq = (a, b, msg) => check(JSON.stringify(a) === JSON.stringify(b), `${msg}\n   got:      ${JSON.stringify(a)}\n   expected: ${JSON.stringify(b)}`);

// ---------------------------------------------------------------- picking
eq(["neon", "gemini-4-neon", "gemini-4.5-neon", "gemini-neon", "claude-opus-5-5", "", null].map(modelClassOf), ["neon", "neon", "neon", "neon", null, null, null], "a class is read with or without a version");
const pick = (names, cls, effort) => newestModel(names, cls, effort)?.name ?? null;
eq(pick(["gemini-9-neon-high", "gemini-10-neon-high", "gemini-4-neon-high"], "neon", "high"), "gemini-10-neon-high", "versions compare as numbers, not text");
eq(pick(["gemini-4.10-neon-high", "gemini-4.9-neon-high", "gemini-4-neon-high"], "neon", "high"), "gemini-4.10-neon-high", "point releases compare as numbers");
eq(pick(["gemini-4-neon-high", "gemini-5-hydrogen-high"], "neon", "high"), "gemini-4-neon-high", "another class's newer version is not used");
eq(pick(["gemini-5-neon-preview-high", "gemini-pro-orchestrator-neon", "gemini-4-neon-high"], "neon", "high"), "gemini-4-neon-high", "previews and look-alike names are not used");
eq(newestModel(["gemini-4-neon-high", "gemini-5-neon-low", "gemini-5-neon-medium"], "neon", "high"), { name: "gemini-5-neon-medium", version: [5], effort: "medium" }, "the newest version wins, at the nearest lower effort it offers");
eq(pick(["gemini-5-neon-high"], "neon", "low"), "gemini-5-neon-high", "…or the lowest one above");
eq(pick(["gemini-5-neon-xhigh", "gemini-4-neon-high"], "neon", "high"), "gemini-4-neon-high", "an xhigh model is never picked");
eq(pick(["gemini-4-neon-high"], "carbon", "high"), null, "a class agy does not list has no model");

// ---------------------------------------------------------------- the runner
const agy = join(tmp, "agy");
writeFileSync(
  agy,
  `#!/usr/bin/env node
if (process.argv[2] !== "models" || !process.env.MOCK_MODELS) process.exit(1);
process.stdout.write("Fetching available models...\\n" + process.env.MOCK_MODELS.split(",").map((m) => m + "\\tSome Name").join("\\n") + "\\n");
`,
);
chmodSync(agy, 0o755);
const run = (models, root, extra = ["--dry-run"]) =>
  spawnSync("node", [RUNNER, "--role", "reviewer", "--host", "claude", "--tier", "standard", "--repo-root", root, "--json", ...extra], {
    encoding: "utf8",
    env: { ...process.env, CROSS_REVIEW: "", CROSS_REVIEW_AGY_BIN: agy, CROSS_REVIEW_CLAUDE_BIN: join(tmp, "none"), MOCK_MODELS: models },
  });
const FULL = join(REPO, "full-overlay");
const modelOf = (r) => JSON.parse(r.stdout).transports[0].model;
eq(modelOf(run("gemini-4-neon-high,gemini-5-neon-high", FULL)), "gemini-5-neon-high", "a new generation is used as soon as agy lists it");
const old = join(tmp, "old");
mkdirSync(join(old, "scripts/sprint"), { recursive: true });
writeFileSync(join(old, "scripts/sprint/routing.json"), JSON.stringify({ providers: { gemini: { models: { opus: { agy: "gemini-4-neon", tier: "pro" } } } } }));
eq(modelOf(run("gemini-4-neon-high,gemini-5-neon-high", old)), "gemini-5-neon-high", "a version in an older routing.json is dropped");
{
  const r = run("", FULL, ["--worktree", tmp]);
  eq([r.status, r.stdout], [1, ""], "no model list: the review fails, it is not guessed");
  check(/agy models lists no Gemini neon model/.test(r.stderr), `…and says why: ${r.stderr}`);
  const host = run("", FULL, ["--dry-run", "--lens", "security"]);
  eq([host.status, modelOf(host)], [0, "opus"], "a pass budgeted to Claude does not need the list");
}

for (const effort of ["xhigh", "max"]) {
  const both = "gemini-5-neon-high,gemini-5-neon-xhigh";
  eq(modelOf(run(both, FULL, ["--dry-run", "--effort", effort])), "gemini-5-neon-high", `agy effort is capped at high (asked for ${effort})`);
  const claude = JSON.parse(run(both, FULL, ["--dry-run", "--lens", "security", "--effort", effort]).stdout).transports[0];
  eq([claude.transport, claude.effort], ["claude", effort], `claude keeps ${effort}`);
}

// ---------------------------------------------------------------- nothing shipped names a version
{
  const files = spawnSync("git", ["-C", REPO, "ls-files", "lite", "full-overlay", "orca-overlay", "README.md"], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);
  const pinned = files.filter((f) => !f.endsWith("scripts/sprint/agy-models.mjs") && /claude-(?:opus|sonnet|haiku|fable)-\d|gemini-\d|\b(?:Gemini|Opus|Sonnet|Haiku|Fable) \d/.test(readFileSync(join(REPO, f), "utf8")));
  eq(pinned, [], "no shipped file names a model version");
}

if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log("agy-models: ok");
