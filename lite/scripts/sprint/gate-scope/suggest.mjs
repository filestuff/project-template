// Which scoped command fits this repo? Reads the repo root only (no network, no runs) and proposes
// one command for the test runner it finds, or says why it cannot. `gate-scope.mjs suggest` prints
// it; `suggest --apply` writes it with the same code `configure` uses.
//
// Each command below takes `{files}` — the changed files that match `include`, shell-quoted — and
// narrows the run to what those files touch. Flags were checked against each tool's own docs:
//   vitest   `vitest related --run --passWithNoTests <files>`  (related = tests that import the files)
//   jest     `jest --passWithNoTests --findRelatedTests <files>`
//   pytest   `pytest <files>`   (positional test paths; exit 5 when nothing is collected, so include
//            selects test files only — a source-only change then runs the full gate, by design)
//   go       `go test <package dirs>`   (a package, not a file, is go's unit; the dirs come from the files)
//   cargo    `cargo test --manifest-path <nearest Cargo.toml>`   (the changed crate, not the workspace)
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const JS_SOURCE = ["**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}"];

const read = (root, rel) => {
  try {
    return readFileSync(join(root, rel), "utf8");
  } catch {
    return "";
  }
};
const has = (root, rel) => existsSync(join(root, rel));
const topLevel = (root) => {
  try {
    return readdirSync(root);
  } catch {
    return [];
  }
};

function packageJson(root) {
  try {
    return JSON.parse(read(root, "package.json") || "{}");
  } catch {
    return {};
  }
}

function detectJs(root, names) {
  const pkg = packageJson(root);
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const vitest = deps.vitest ? "vitest in package.json" : names.find((n) => /^vitest\.(config|workspace)\./.test(n));
  const jest = deps.jest ? "jest in package.json" : pkg.jest ? "a jest key in package.json" : names.find((n) => /^jest\.config\./.test(n));
  if (vitest) {
    return {
      runner: "vitest",
      evidence: String(vitest),
      command: "./node_modules/.bin/vitest related --run --passWithNoTests {files}",
      include: JS_SOURCE,
      note: "`related` runs the tests that import the changed files; `--run` keeps it out of watch mode, `--passWithNoTests` lets a changed file with no related test pass. It calls the binary in node_modules directly, so it needs the dependencies installed.",
      alsoFound: jest ? ["jest"] : [],
    };
  }
  if (jest) {
    return {
      runner: "jest",
      evidence: String(jest),
      command: "./node_modules/.bin/jest --passWithNoTests --findRelatedTests {files}",
      include: JS_SOURCE,
      note: "`--findRelatedTests` runs the tests that cover the changed files; `--passWithNoTests` lets a changed file with no related test pass. It calls the binary in node_modules directly, so it needs the dependencies installed.",
      alsoFound: [],
    };
  }
  return null;
}

function detectPython(root, names) {
  const reqs = names.filter((n) => /^requirements.*\.txt$/.test(n)).map((n) => read(root, n));
  const evidence = has(root, "pytest.ini")
    ? "pytest.ini"
    : /pytest/.test(read(root, "pyproject.toml"))
      ? "pytest in pyproject.toml"
      : /pytest/.test(read(root, "setup.cfg"))
        ? "pytest in setup.cfg"
        : /pytest/.test(read(root, "tox.ini"))
          ? "pytest in tox.ini"
          : reqs.some((r) => /^\s*pytest\b/m.test(r))
            ? "pytest in a requirements file"
            : /pytest/.test(read(root, "Pipfile"))
              ? "pytest in Pipfile"
              : ["conftest.py", "tests/conftest.py", "test/conftest.py"].find((f) => has(root, f));
  if (!evidence) return null;
  return {
    runner: "pytest",
    evidence,
    command: "pytest {files}",
    include: ["tests/**", "test/**", "**/test_*.py", "**/*_test.py", "**/conftest.py"],
    note: "Test paths are positional arguments, and pytest exits 5 when it collects nothing, so `include` selects test files only: a change to source alone matches no include glob and runs the full gate. That is the safe side, and it means the scoped gate speeds up sprints that touch tests, not source-only ones.",
    alsoFound: [],
  };
}

function detectGo(root) {
  if (!has(root, "go.mod")) return null;
  return {
    runner: "go test",
    evidence: "go.mod",
    command: "go test $(for f in {files}; do dirname \"$f\"; done | sort -u | sed 's|^|./|')",
    include: ["**/*.go"],
    note: "Go tests packages, not files, so the command turns the changed files into their package directories and tests those.",
    alsoFound: [],
  };
}

function detectRust(root) {
  if (!has(root, "Cargo.toml")) return null;
  return {
    runner: "cargo test",
    evidence: "Cargo.toml",
    command:
      'for m in $(for f in {files}; do d=$(dirname "$f"); while [ "$d" != . ] && [ ! -f "$d/Cargo.toml" ]; do d=$(dirname "$d"); done; echo "$d/Cargo.toml"; done | sort -u); do cargo test --manifest-path "$m" || exit 1; done',
    include: ["**/*.rs"],
    note: "Cargo tests packages, so the command finds the nearest Cargo.toml above each changed file and tests that crate. In a single-crate repo that is the whole crate: the saving is in a workspace, where only the changed members run.",
    alsoFound: [],
  };
}

// { status, ... }:
//   proposal  — one runner found: { runner, evidence, command, include, note }
//   multiple  — more than one language's runner found: { candidates: [{ runner, command, include, … }] }
//               (one scoped command covers one runner, so a changed file of the other language would
//               not be tested — ask which one; `suggest --apply --runner <name>` writes that candidate)
//   none      — nothing recognised at the repo root
export function suggest(root) {
  const names = topLevel(root);
  const found = [detectJs(root, names), detectPython(root, names), detectGo(root), detectRust(root)].filter(Boolean);
  if (found.length === 0) return { status: "none", note: "no pytest, vitest, jest, go test or cargo test setup at the repo root — ask for the command" };
  if (found.length > 1) return { status: "multiple", candidates: found.map(({ alsoFound, ...c }) => c), note: "more than one language's tests found; one scoped command covers one runner, so a change in another language would go untested until landing — ask which to scope, or leave it off" };
  const { alsoFound, ...proposal } = found[0];
  return { status: "proposal", ...proposal, ...(alsoFound.length ? { alsoFound } : {}) };
}
