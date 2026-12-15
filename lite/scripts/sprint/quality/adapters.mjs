// Adapters: how quality-check.mjs drives each linter over a temp tree, and how it reads the
// machine-readable output back. Every adapter passes its OWN config explicitly (shipped beside
// this file), so the repo's normal lint configuration and normal lint runs are never touched.
//
// Rule ids and option names were checked against the tools' documentation and by running the
// tools; the mapping from quality.json thresholds to tool options is the table in each
// adapter's `options` function and in the shipped config files' comments.
//
//   tool    kind                 rule
//   ruff    function-length      PLR0915  too-many-statements      (nearest measure: statements)
//           branches             PLR0912  too-many-branches
//           params               PLR0913  too-many-arguments
//           nesting              PLR1702  too-many-nested-blocks   (PREVIEW rule, selected explicitly)
//           complexity           C901     complex-structure (mccabe)
//   biome   function-length      lint/complexity/noExcessiveLinesPerFunction
//           params               lint/complexity/useMaxParams
//           cognitive-complexity lint/complexity/noExcessiveCognitiveComplexity
//           (Biome has no branch-count or nesting-depth rule; cognitive complexity penalises nesting)
//   eslint  function-length      max-lines-per-function
//           params               max-params
//           nesting              max-depth
//           complexity           complexity (cyclomatic — the nearest measure to a branch count)
import { spawn } from "node:child_process";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const QUALITY_DIR = dirname(fileURLToPath(import.meta.url));
const RUN_TIMEOUT_MS = 120_000;

export const RULE_KINDS = {
  C901: "complexity",
  PLR0912: "branches",
  PLR0913: "params",
  PLR0915: "function-length",
  PLR1702: "nesting",
  "lint/complexity/noExcessiveCognitiveComplexity": "cognitive-complexity",
  "lint/complexity/noExcessiveLinesPerFunction": "function-length",
  "lint/complexity/useMaxParams": "params",
  complexity: "complexity",
  "max-depth": "nesting",
  "max-params": "params",
  "max-lines-per-function": "function-length",
};

const NUMBER_PATTERNS = [
  /\((\d+) > (\d+)\)/, // ruff: "(6 > 5)"
  /of (\d+) detected \(max: (\d+)\)/, // biome cognitive complexity
  /has (\d+) parameters, but only (\d+)/, // biome useMaxParams
  /\((\d+)\)\. Maximum allowed is (\d+)/, // eslint max-params / max-depth / max-lines-per-function
  /complexity of (\d+)\. Maximum allowed is (\d+)/, // eslint complexity
  /(\d+) lines?.*?(?:max|limit|than|allowed)\D*(\d+)/i, // biome lines per function
];

function numbersIn(message) {
  for (const pattern of NUMBER_PATTERNS) {
    const m = pattern.exec(message);
    if (m) return { value: Number(m[1]), limit: Number(m[2]) };
  }
  return { value: null, limit: null };
}

function symbolIn(message) {
  return /[`']([^`']+)[`']/.exec(message)?.[1] ?? null;
}

function diagnostic(file, rule, line, message) {
  return { file, rule, kind: RULE_KINDS[rule], line, symbol: symbolIn(message), message: message.replace(/\s+/g, " ").trim(), ...numbersIn(message) };
}

const stripTree = (tree, file) => relative(tree, file).split("\\").join("/");

// ---------------------------------------------------------------- ruff
const ruff = {
  name: "ruff",
  checks: "function length (statements), branches, parameters, nesting and complexity",
  extensions: /\.pyi?$/,
  cwd: "root",
  configFile: "ruff.toml",
  prepare({ thresholds, tree, configPath }) {
    const t = thresholds;
    const inline = [
      `lint.mccabe.max-complexity=${t.maxComplexity}`,
      `lint.pylint.max-branches=${t.maxBranches}`,
      `lint.pylint.max-args=${t.maxParams}`,
      `lint.pylint.max-statements=${t.maxFunctionLines}`,
      `lint.pylint.max-nested-blocks=${t.maxNesting}`,
    ];
    const args = ["check", "--no-cache", "--output-format", "json", "--config", configPath];
    for (const override of inline) args.push("--config", override);
    return { args: [...args, tree], env: {} };
  },
  parse(stdout, tree) {
    const found = JSON.parse(stdout);
    const diagnostics = found.filter((d) => d.code in RULE_KINDS).map((d) => diagnostic(stripTree(tree, d.filename), d.code, d.location.row, d.message));
    return { diagnostics, notes: [] };
  },
};

// ---------------------------------------------------------------- biome
function stripLineComments(text) {
  return text.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
}

const biome = {
  name: "biome",
  checks: "function length, parameters and cognitive complexity",
  extensions: /\.(?:[cm]?[jt]s|[jt]sx)$/,
  cwd: "root",
  configFile: "biome.template.jsonc",
  prepare({ thresholds, tree, configPath, cfgDir }) {
    const config = JSON.parse(stripLineComments(readFileSync(configPath, "utf8")));
    const complexity = config.linter.rules.complexity;
    complexity.noExcessiveCognitiveComplexity.options.maxAllowedComplexity = thresholds.maxCognitiveComplexity;
    complexity.noExcessiveLinesPerFunction.options.maxLines = thresholds.maxFunctionLines;
    complexity.useMaxParams.options.max = thresholds.maxParams;
    writeFileSync(join(cfgDir, "biome.json"), JSON.stringify(config, null, 2));
    return { args: ["lint", `--config-path=${cfgDir}`, "--reporter=json", "--colors=off", "--max-diagnostics=none", tree], env: {} };
  },
  parse(stdout, tree) {
    const found = JSON.parse(stdout).diagnostics;
    const diagnostics = found.filter((d) => d.category in RULE_KINDS).map((d) => diagnostic(stripTree(tree, d.location.path), d.category, d.location.start.line, d.message));
    return { diagnostics, notes: [] };
  },
};

// ---------------------------------------------------------------- eslint
const eslint = {
  name: "eslint",
  checks: "function length, parameters, nesting and complexity",
  extensions: /\.(?:[cm]?[jt]s|[jt]sx)$/,
  cwd: "tree",
  configFile: "eslint.quality.config.mjs",
  prepare({ thresholds, root, configPath, cfgDir }) {
    const target = join(cfgDir, "eslint.quality.config.mjs");
    copyFileSync(configPath, target);
    writeFileSync(join(cfgDir, "thresholds.json"), JSON.stringify(thresholds));
    return { args: ["--no-config-lookup", "-c", target, "-f", "json", "."], env: { QUALITY_REPO_ROOT: root } };
  },
  parse(stdout, tree) {
    const diagnostics = [];
    const unparsed = [];
    for (const file of JSON.parse(stdout)) {
      for (const m of file.messages) {
        if (m.fatal) unparsed.push(stripTree(tree, file.filePath));
        else if (m.ruleId in RULE_KINDS) diagnostics.push(diagnostic(stripTree(tree, file.filePath), m.ruleId, m.line, m.message));
      }
    }
    const notes = unparsed.length ? [`eslint could not parse ${unparsed.length} file(s), e.g. ${unparsed[0]} — for TypeScript install typescript-eslint; those files were not checked`] : [];
    return { diagnostics, notes };
  },
};

export const ADAPTERS = { ruff, biome, eslint };

// ---------------------------------------------------------------- running
function splitCommand(command) {
  return (command.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^(["'])(.*)\1$/, "$2"));
}

function execute(exe, args, { cwd, env }) {
  return new Promise((done) => {
    let stdout = "";
    let stderr = "";
    const child = spawn(exe, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"], timeout: RUN_TIMEOUT_MS });
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (e) => done({ error: e.code === "ENOENT" ? `${exe} not found` : e.message }));
    child.on("close", (status) => done({ status, stdout, stderr }));
  });
}

const firstLine = (text) => text.split("\n").find((l) => l.trim()) ?? "";

// Runs one adapter over one tree. Resolves { diagnostics, notes } or { unavailable: reason }.
export async function runAdapter(adapter, { settings, thresholds, root, tree, cfgDir }) {
  const [exe, ...prefix] = splitCommand(settings.command);
  if (!exe) return { unavailable: "no command configured" };
  const configPath = settings.configFile ? resolve(root, settings.configFile) : join(QUALITY_DIR, adapter.configFile);
  const { args, env } = adapter.prepare({ thresholds, root, tree, configPath, cfgDir });
  const exePath = exe.startsWith("./") || exe.startsWith("../") ? resolve(root, exe) : exe;
  const cwd = adapter.cwd === "tree" ? tree : root;
  const ran = await execute(exePath, [...prefix, ...args], { cwd, env });
  if (ran.error) return { unavailable: ran.error };
  if (ran.status !== 0 && ran.status !== 1) return { unavailable: `exited ${ran.status}: ${firstLine(ran.stderr) || firstLine(ran.stdout)}` };
  try {
    return adapter.parse(ran.stdout, tree);
  } catch (e) {
    return { unavailable: `unreadable output (${e.message}): ${firstLine(ran.stderr)}` };
  }
}
