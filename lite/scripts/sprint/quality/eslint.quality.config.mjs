// Shape-limit rules for scripts/sprint/quality-check.mjs — ONLY these rules, nothing from the
// repo's own ESLint configuration. quality-check copies this file next to a thresholds.json
// (written from scripts/sprint/quality.json) in a temp directory and runs ESLint 9+ with
// `--no-config-lookup -c <that copy>`; tune the numbers in quality.json.
//
// threshold in quality.json  ->  ESLint rule
//   maxFunctionLines            max-lines-per-function (blank lines and comments not counted)
//   maxParams                   max-params
//   maxNesting                  max-depth
//   maxComplexity               complexity (cyclomatic — ESLint has no branch-count rule)
//
// TypeScript: when typescript-eslint is installed in the repo, it is loaded from the repo
// root (QUALITY_REPO_ROOT) as the parser for .ts/.tsx; without it, .ts files fail to parse and
// quality-check says so instead of passing them silently.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const thresholds = JSON.parse(readFileSync(new URL("./thresholds.json", import.meta.url), "utf8"));

function typescriptParser() {
  const root = process.env.QUALITY_REPO_ROOT;
  if (!root) return null;
  try {
    return createRequire(join(root, "package.json"))("typescript-eslint").parser;
  } catch {
    return null;
  }
}

const parser = typescriptParser();
const codeFiles = ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"];

export default [
  { ignores: ["eslint.quality.config.mjs", "thresholds.json"] },
  ...(parser ? [{ files: ["**/*.{ts,tsx,mts,cts}"], languageOptions: { parser } }] : []),
  {
    files: codeFiles,
    rules: {
      complexity: ["error", { max: thresholds.maxComplexity }],
      "max-depth": ["error", { max: thresholds.maxNesting }],
      "max-params": ["error", { max: thresholds.maxParams }],
      "max-lines-per-function": ["error", { max: thresholds.maxFunctionLines, skipBlankLines: true, skipComments: true }],
    },
  },
];
