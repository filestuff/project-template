// quality.json: defaults, loading, and the stack detection behind `quality-check.mjs --init`.
// Every key a repo omits falls back to DEFAULTS, so a later template version can add a key
// without touching a repo's seeded file.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const CODE_EXTENSIONS = "{py,js,jsx,mjs,cjs,ts,tsx,mts,cts}";
export const TEST_GLOBS = ["**/test/**", "**/tests/**", "**/__tests__/**", "**/*.test.*", "**/*.spec.*", "**/test_*.py", "**/*_test.py", "**/conftest.py"];

export const DEFAULTS = {
  version: 1,
  onMissingTool: "warn",
  code: {
    include: [`**/*.${CODE_EXTENSIONS}`],
    // Files the template itself ships and /template-upgrade rewrites are never the repo's own code.
    exclude: [
      "**/node_modules/**",
      "**/.venv/**",
      "**/venv/**",
      "**/dist/**",
      "**/build/**",
      "**/vendor/**",
      "**/*.min.js",
      "**/*.d.ts",
      ".claude/**",
      ".agents/**",
      "docs/**",
      "scripts/sprint/**",
      "scripts/hooks/**",
      "scripts/template/**",
      "scripts/orca/**",
    ],
  },
  thresholds: {
    maxFunctionLines: 50,
    maxBranches: 10,
    maxNesting: 4,
    maxParams: 5,
    maxComplexity: 10,
    maxCognitiveComplexity: 15,
  },
  overrides: [{ globs: TEST_GLOBS, exempt: ["function-length"] }],
  adapters: {
    ruff: { enabled: false, command: "ruff" },
    biome: { enabled: false, command: "./node_modules/.bin/biome" },
    eslint: { enabled: false, command: "./node_modules/.bin/eslint" },
  },
  builtin: {
    inheritance: {
      enabled: true,
      allowedBases: [
        "object",
        "Exception",
        "BaseException",
        "*Error",
        "*Exception",
        "*Warning",
        "Enum",
        "IntEnum",
        "StrEnum",
        "Flag",
        "IntFlag",
        "Protocol",
        "ABC",
        "ABCMeta",
        "NamedTuple",
        "TypedDict",
        "Generic",
        "TestCase",
        "IsolatedAsyncioTestCase",
        "HTMLElement",
        "Error",
      ],
      frameworkBases: [],
    },
    comments: { enabled: true, maxShare: 0.2, minCount: 5, countDocstrings: false },
    suppressions: { enabled: true },
  },
};

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export function deepMerge(base, extra) {
  if (!isPlainObject(base) || !isPlainObject(extra)) return extra ?? base;
  const out = { ...base };
  for (const [key, value] of Object.entries(extra)) out[key] = key in base ? deepMerge(base[key], value) : value;
  return out;
}

export class ConfigError extends Error {}

function validate(cfg) {
  if (!["warn", "fail"].includes(cfg.onMissingTool)) throw new ConfigError(`onMissingTool must be "warn" or "fail", got ${JSON.stringify(cfg.onMissingTool)}`);
  for (const [name, value] of Object.entries(cfg.thresholds)) {
    if (!Number.isInteger(value) || value < 1) throw new ConfigError(`thresholds.${name} must be a positive integer, got ${JSON.stringify(value)}`);
  }
  const { maxShare } = cfg.builtin.comments;
  if (typeof maxShare !== "number" || maxShare < 0 || maxShare > 1) throw new ConfigError("builtin.comments.maxShare must be a number between 0 and 1");
}

// Returns { config, source } — source is null when the repo has no quality.json (not opted in).
export function loadConfig(path) {
  if (!existsSync(path)) return { config: null, source: null };
  let user;
  try {
    user = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new ConfigError(`${path} is not valid JSON: ${e.message}`);
  }
  const config = deepMerge(DEFAULTS, user);
  validate(config);
  return { config, source: path };
}

// ---------------------------------------------------------------- stack detection (--init)
const readIfExists = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");

function detectPython(root) {
  const pyproject = readIfExists(join(root, "pyproject.toml"));
  const found = pyproject !== "" || existsSync(join(root, "requirements.txt")) || existsSync(join(root, "setup.py"));
  if (!found) return null;
  const usesUv = existsSync(join(root, "uv.lock")) || /\[tool\.uv\]/.test(pyproject);
  const usesPoetry = existsSync(join(root, "poetry.lock"));
  let command = "ruff";
  if (usesUv) command = "uv run --no-sync ruff";
  else if (usesPoetry) command = "poetry run ruff";
  return { command, manifest: `${pyproject}\n${readIfExists(join(root, "requirements.txt"))}` };
}

function detectJs(root) {
  const pkgText = readIfExists(join(root, "package.json"));
  if (pkgText === "") return null;
  const hasBiome = existsSync(join(root, "biome.json")) || existsSync(join(root, "biome.jsonc")) || pkgText.includes("@biomejs/biome");
  const hasEslint = /"eslint"/.test(pkgText) || ["eslint.config.js", "eslint.config.mjs", "eslint.config.cjs", "eslint.config.ts"].some((f) => existsSync(join(root, f)));
  return { tool: hasBiome ? "biome" : hasEslint ? "eslint" : null, manifest: pkgText };
}

const FRAMEWORK_BASES = [
  [/pydantic/i, ["BaseModel", "BaseSettings", "RootModel"]],
  [/django/i, ["Model", "Form", "ModelForm", "View", "AppConfig"]],
  [/sqlalchemy/i, ["Base", "DeclarativeBase"]],
  [/\btorch\b/i, ["nn.Module", "Module"]],
  [/"react"/, ["Component", "PureComponent", "React.Component"]],
];

function frameworkBasesFor(manifestText) {
  return FRAMEWORK_BASES.filter(([pattern]) => pattern.test(manifestText)).flatMap(([, bases]) => bases);
}

export function detectStack(root) {
  const python = detectPython(root);
  const js = detectJs(root);
  const adapters = {};
  if (python) adapters.ruff = { enabled: true, command: python.command };
  if (js?.tool) adapters[js.tool] = { enabled: true, command: `./node_modules/.bin/${js.tool}` };
  const manifests = `${python?.manifest ?? ""}\n${js?.manifest ?? ""}`;
  return { adapters, frameworkBases: [...new Set(frameworkBasesFor(manifests))], notes: stackNotes(python, js) };
}

function stackNotes(python, js) {
  const notes = [];
  if (python) notes.push("Python: ruff adapter on");
  if (js && !js.tool) notes.push("package.json found but no Biome or ESLint — install one and set its adapter to enabled in scripts/sprint/quality.json");
  if (js?.tool) notes.push(`JavaScript/TypeScript: ${js.tool} adapter on`);
  if (!python && !js) notes.push("no Python or JavaScript manifest found — only the built-in checks run");
  return notes;
}

export function seedConfig(detected) {
  return {
    $comment: "Shape limits. Read by scripts/sprint/quality-check.mjs (the git pre-commit hook and gate.sh). One place to tune: edit the thresholds here. Loosening one is the user's decision (docs/DECISION_POLICY.md). Omitted keys use the template defaults.",
    version: 1,
    onMissingTool: "warn",
    thresholds: { ...DEFAULTS.thresholds },
    adapters: { ...DEFAULTS.adapters, ...detected.adapters },
    builtin: { inheritance: { frameworkBases: detected.frameworkBases } },
  };
}

// Writes scripts/sprint/quality.json from the detected stack. Without `force` it never
// overwrites (returns null); bootstrap forces over the pristine skeleton the template ships.
export function initConfig(root, path, { force = false } = {}) {
  if (existsSync(path) && !force) return null;
  const detected = detectStack(root);
  writeFileSync(path, `${JSON.stringify(seedConfig(detected), null, 2)}\n`);
  return detected;
}
