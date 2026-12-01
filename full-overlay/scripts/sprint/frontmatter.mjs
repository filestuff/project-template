#!/usr/bin/env node
// Zero-dependency parser/serializer for the flat-YAML sprint frontmatter
// (scalars, flow arrays like `depends_on: [S-006, S-007]`, and block lists
// like `touches:` with `  - item` lines). Round-trip-safe: `set` rewrites
// only the targeted field's lines.
//
// CLI:
//   frontmatter.mjs get <file> <field>            # prints JSON value (null if absent)
//   frontmatter.mjs set <file> <field> <value>    # value parsed as JSON, else raw string
//   frontmatter.mjs --self-test                   # list-parsing cases on a scratch file
//
// Importable: parseFrontmatter, setField, readSprintFile, allSprints, shortLabel
// (where sprint files live, and repoRoot, is scripts/sprint/paths.mjs's job)

import { readFileSync, writeFileSync, realpathSync, mkdtempSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { listSprintFiles } from "./paths.mjs";

function stripComment(s) {
  const i = s.search(/\s#/);
  return (i === -1 ? s : s.slice(0, i)).trim();
}

// A quoted scalar is taken whole — `summary: "Fixed it (TODOS #12)"` must not lose its
// tail to the ` #` comment rule. Double quotes use JSON escapes (what setField writes).
function parseQuoted(raw) {
  const t = raw.trim();
  if (t.startsWith('"')) {
    const m = /^"((?:[^"\\]|\\.)*)"/.exec(t);
    if (m) {
      try {
        return { value: JSON.parse(`"${m[1]}"`) };
      } catch {
        return { value: m[1] };
      }
    }
  }
  if (t.startsWith("'")) {
    const m = /^'((?:[^']|'')*)'/.exec(t);
    if (m) return { value: m[1].replace(/''/g, "'") };
  }
  return null;
}

// One list item, block (`  - "a/b.py"`) or flow (`["a/b.py", c]`): quoted → its content,
// bare → comment-stripped. Both list styles go through here, so a quoted entry never keeps
// its quotes (a kept quote made every claims check compare paths that cannot match).
function parseItem(raw) {
  const q = parseQuoted(raw);
  return q ? q.value : stripComment(raw.trim());
}

// Split a flow list's inner text on commas outside quotes.
function splitFlow(inner) {
  const out = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (quote) {
      if (c === "\\" && quote === '"' && i + 1 < inner.length) cur += c + inner[++i];
      else {
        if (c === quote) quote = null;
        cur += c;
      }
    } else if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if (c === ",") {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out;
}

function parseScalar(raw) {
  const q = parseQuoted(raw);
  if (q) return q.value;
  const v = stripComment(raw);
  if (v === "" || v === "null" || v === "~") return null;
  if (v.startsWith("[")) {
    const inner = v.replace(/^\[/, "").replace(/\]$/, "").trim();
    if (inner === "") return [];
    return splitFlow(inner).map(parseItem);
  }
  if (/^-?\d+$/.test(v)) return Number(v);
  return v.replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
}

// Returns { fields: { name: value }, spans: { name: [startLine, endLine] }, lines, bodyStart }
// Line indices refer to the full file's line array; frontmatter is lines 1..bodyStart-2.
export function parseFrontmatter(text) {
  const lines = text.split("\n");
  if (lines[0] !== "---") throw new Error("no frontmatter: file does not start with ---");
  const fields = {};
  const spans = {};
  let i = 1;
  while (i < lines.length && lines[i] !== "---") {
    const m = lines[i].match(/^([A-Za-z_][\w-]*):(.*)$/);
    if (!m) {
      i++;
      continue;
    }
    const [, key, rest] = m;
    const start = i;
    if (rest.trim() === "" || stripComment(rest) === "") {
      // possible block list
      const items = [];
      let j = i + 1;
      while (j < lines.length && /^\s+-\s/.test(lines[j])) {
        items.push(parseItem(lines[j].replace(/^\s+-\s+/, "")));
        j++;
      }
      fields[key] = items.length > 0 ? items : null;
      spans[key] = [start, j - 1];
      i = j;
    } else {
      fields[key] = parseScalar(rest);
      spans[key] = [start, start];
      i++;
    }
  }
  if (lines[i] !== "---") throw new Error("unterminated frontmatter");
  return { fields, spans, lines, bodyStart: i + 1 };
}

const QUOTED_KEYS = new Set(["summary"]);

function serializeField(key, value) {
  if (value === null) return [`${key}: null`];
  if (Array.isArray(value)) {
    // touches reads best as a block list; other arrays keep the existing flow style
    if (key === "touches") {
      if (value.length === 0) return [`${key}: []`];
      return [`${key}:`, ...value.map((v) => `  - ${v}`)];
    }
    return [`${key}: [${value.join(", ")}]`];
  }
  // Free text is always quoted, so a ` #` or a leading `[` survives the round trip.
  if (QUOTED_KEYS.has(key) || (typeof value === "string" && /\s#|^[["'{]/.test(value)))
    return [`${key}: ${JSON.stringify(String(value))}`];
  return [`${key}: ${value}`];
}

export function setField(file, key, value) {
  const text = readFileSync(file, "utf8");
  const { spans, lines, bodyStart } = parseFrontmatter(text);
  const newLines = serializeField(key, value);
  if (spans[key]) {
    lines.splice(spans[key][0], spans[key][1] - spans[key][0] + 1, ...newLines);
  } else {
    lines.splice(bodyStart - 1, 0, ...newLines); // before closing ---
  }
  writeFileSync(file, lines.join("\n"));
}

export function readSprintFile(file) {
  const { fields } = parseFrontmatter(readFileSync(file, "utf8"));
  return { file, name: basename(file), ...fields };
}

// All sprint files, each annotated with `state` (backlog | in-progress | done |
// rejected) and `dir` (its folder under docs/sprints/, e.g. done/1300-1399).
export function allSprints(root) {
  return listSprintFiles(root).map(({ file, dir, state }) => ({ dir, state, ...readSprintFile(file) }));
}

// Short human label: explicit `short:` frontmatter, else derived from the filename.
export function shortLabel(s) {
  if (s.short) return s.short;
  return s.name
    .replace(/^S-\d+-/, "")
    .replace(/\.md$/, "")
    .replace(/-/g, " ");
}

// Quoted list items (block or flow, either quote style) must come back unquoted — the
// claims checks compare these strings with real paths. Runs on a scratch file only.
function selfTest() {
  const dir = mkdtempSync(join(tmpdir(), "frontmatter-selftest-"));
  const fail = (msg) => {
    rmSync(dir, { recursive: true, force: true });
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  };
  try {
    const file = join(dir, "S-999-scratch.md");
    writeFileSync(
      file,
      [
        "---",
        "sprint: S-999",
        'summary: "Fixed it (TODOS #12)"',
        "touches:",
        '  - "score/scorer.py"',
        "  - 'tests/test_scorer.py'",
        "  - schema   # a token",
        '  - "docs/a, b.md"',
        'flow: ["score/x.py", \'y/z.py\', bare, "c,d"]  # trailing comment',
        "depends_on: [S-001, S-002]",
        "empty: []",
        "---",
        "",
        "# S-999: scratch",
        "",
      ].join("\n"),
    );
    const eq = (field, want) => {
      const got = parseFrontmatter(readFileSync(file, "utf8")).fields[field];
      if (JSON.stringify(got) !== JSON.stringify(want)) fail(`${field}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
    };
    eq("touches", ["score/scorer.py", "tests/test_scorer.py", "schema", "docs/a, b.md"]);
    eq("flow", ["score/x.py", "y/z.py", "bare", "c,d"]);
    eq("depends_on", ["S-001", "S-002"]);
    eq("empty", []);
    eq("summary", "Fixed it (TODOS #12)");
    // Round trip: set rewrites the block list unquoted, and it reads back the same.
    setField(file, "touches", ["score/scorer.py", "migrations/**"]);
    eq("touches", ["score/scorer.py", "migrations/**"]);
    if (/"score\/scorer\.py"/.test(readFileSync(file, "utf8"))) fail("set wrote a quoted touches entry");
    eq("summary", "Fixed it (TODOS #12)");
  } catch (e) {
    fail(e.message);
  }
  rmSync(dir, { recursive: true, force: true });
  console.log("self-test OK");
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [, , cmd, file, field, rawValue] = process.argv;
  if (cmd === "--self-test") {
    selfTest();
  } else if (cmd === "get") {
    const { fields } = parseFrontmatter(readFileSync(file, "utf8"));
    console.log(JSON.stringify(fields[field] ?? null));
  } else if (cmd === "set") {
    let value;
    try {
      value = JSON.parse(rawValue);
    } catch {
      value = rawValue;
    }
    setField(file, field, value);
  } else {
    console.error("usage: frontmatter.mjs get|set <file> <field> [value]");
    process.exit(1);
  }
}
