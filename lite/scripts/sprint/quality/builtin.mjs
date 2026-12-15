// Built-in checks of quality-check.mjs: no external tool, no BASE comparison. They look only at
// ADDED lines (or every line for --all), so a repo's existing code is never flagged and the
// ratchet is by construction.
//
//   inheritance   a class declaration added with a base class that is not on the allow-list
//   comments      comment lines added beyond a share of the code lines added (per file), and
//                 commented-out code (always)
//   suppression   a lint/type suppression directive added without a reason on the same line
//
// Limits, stated honestly: this is text scanning (scan.mjs), not parsing. Inheritance is read
// from the class header only (a base built at runtime, or `class X(make_base())`, is read by its
// name); a base imported under an alias is judged by the alias. "Commented-out code" is a cheap
// shape heuristic that can miss unusual code and can flag prose that looks like a statement.
// A Python string that is the first statement after a line ending in ":" counts as a docstring.
import { languageOf, scanSource } from "./scan.mjs";

const violation = (file, kind, line, message, symbol = null) => ({ file, rule: `builtin/${kind}`, kind, line, symbol, message, value: null, limit: null });

// ---------------------------------------------------------------- inheritance
function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return starts;
}

function lineOf(starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function matchingParen(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return i;
  }
  return -1;
}

function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const c of text) {
    if ("([{".includes(c)) depth++;
    if (")]}".includes(c)) depth--;
    if (c === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else current += c;
  }
  return [...parts, current].map((p) => p.trim()).filter(Boolean);
}

function baseName(entry) {
  const full = entry.replace(/\[.*$/s, "").replace(/\(.*$/s, "").trim();
  return { full, last: full.split(".").pop() };
}

function pythonClasses(text) {
  const starts = lineStarts(text);
  const found = [];
  for (const m of text.matchAll(/^[ \t]*(?:async\s+)?class\s+(\w+)\s*\(/gm)) {
    const open = m.index + m[0].length - 1;
    const close = matchingParen(text, open);
    if (close === -1) continue;
    const keywordAt = m.index + m[0].search(/\S/);
    const bases = splitTopLevel(text.slice(open + 1, close)).filter((b) => !/^\*{0,2}\w*\s*=(?!=)/.test(b) && !b.startsWith("*"));
    found.push({ name: m[1], line: lineOf(starts, keywordAt), bases: bases.map(baseName) });
  }
  return found;
}

function jsClasses(text) {
  const starts = lineStarts(text);
  const pattern = /\bclass\b\s*([\w$]+)?\s*(?:<[^>{]*>)?\s*extends\s+([\w$.]+)/g;
  return [...text.matchAll(pattern)].map((m) => ({ name: m[1] ?? "(anonymous)", line: lineOf(starts, m.index), bases: [baseName(m[2])] }));
}

function wildcard(pattern) {
  return new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
}

function checkInheritance(file, lang, lines, isAdded, settings) {
  const text = lines.map((l) => l.code).join("\n");
  const allowed = [...settings.allowedBases, ...settings.frameworkBases].map(wildcard);
  const permitted = (base) => allowed.some((re) => re.test(base.full) || re.test(base.last));
  const classes = lang === "py" ? pythonClasses(text) : jsClasses(text);
  const out = [];
  for (const c of classes) {
    if (!isAdded(c.line)) continue;
    const offending = c.bases.filter((b) => !permitted(b));
    if (offending.length === 0) continue;
    const names = offending.map((b) => b.full).join(", ");
    out.push(violation(file, "inheritance", c.line, `class ${c.name} inherits from ${names}`, c.name));
  }
  return out;
}

// ---------------------------------------------------------------- comments
const DIRECTIVE = /^(?:noqa\b|type:|pyright:|mypy:|pylint:|fmt:|isort:|ruff:|pragma\b|nosec\b|coding[:=]|-\*-|eslint|biome-ignore|@ts-|prettier-ignore|istanbul\b|c8\b|v8\b|jshint|global\b|\/\s*<reference|!|vim:)/i;
const LICENCE = /copyright|licen[cs]e|spdx|all rights reserved/i;

const CODE_LIKE = [
  /^(?:import|from)\s+[\w.*{}, ]+\s+(?:import|from)\b/,
  /^import\s+(?:[\w.]+|["'{*].*?)\s*;?$/,
  /^(?:else|try|finally|do)\s*[:{]?$/,
  /^(?:return|raise|throw|yield|await|del|assert|print|console\.\w+)\b.*[([=.].*/,
  /^(?:if|elif|while|for|with|except|switch|catch|def|class|function|async def|const|let|var)\b.*[({=[:]$/,
  /^(?:if|elif|while|for|with|except|switch|catch|def|class|function|const|let|var)\b.*[(=].*[)\];}]$/,
  /^[\w.$]+(?:\[[^\]]*\])?\s*(?:[-+*/|&]?=)\s*[^=\s].*$/,
  /^[\w.$]+\([^)]*\)\s*;?$/,
  /^[}\])]+[;,]?$|^\{$/,
  /.[;{}]$/,
];

const PROSE_RUN = /(?:\b[a-z]{2,}\b\s+){4}[a-z]{2,}\b/;

function looksLikeCode(text) {
  if (/[.?!]$/.test(text) || PROSE_RUN.test(text)) return false;
  return CODE_LIKE.some((re) => re.test(text));
}

function licenceHeaderLines(lines) {
  const header = [];
  for (let i = 0; i < lines.length && !lines[i].hasCode; i++) header.push(i);
  const text = header.map((i) => lines[i].comment ?? "").join("\n");
  return LICENCE.test(text) ? new Set(header.map((i) => i + 1)) : new Set();
}

function tallyLine(tally, rec, raw, settings, n) {
  if (rec.hasCode && !rec.docstring) tally.code++;
  if (rec.docstring && settings.countDocstrings && raw.trim() !== "") tally.comments++;
  if (!rec.comment || DIRECTIVE.test(rec.comment)) return;
  if (!rec.hasCode && looksLikeCode(rec.comment)) {
    tally.commentedOut.push(n);
    return;
  }
  tally.comments++;
  tally.firstComment ??= n;
}

function countAddedLines(lines, rawLines, isAdded, settings) {
  const exempt = licenceHeaderLines(lines);
  const tally = { code: 0, comments: 0, firstComment: null, commentedOut: [] };
  lines.forEach((rec, i) => {
    if (isAdded(i + 1) && !exempt.has(i + 1)) tallyLine(tally, rec, rawLines[i], settings, i + 1);
  });
  return tally;
}

function checkComments(file, lines, rawLines, isAdded, settings) {
  const t = countAddedLines(lines, rawLines, isAdded, settings);
  const out = t.commentedOut.map((n) => violation(file, "commented-out-code", n, "commented-out code added"));
  const share = t.code === 0 ? Number.POSITIVE_INFINITY : t.comments / t.code;
  if (t.comments >= settings.minCount && share > settings.maxShare) {
    const pct = t.code === 0 ? "no code" : `${Math.round(share * 100)}% of ${t.code} code lines`;
    out.push(violation(file, "comments", t.firstComment, `${t.comments} comment lines added (${pct}; limit ${Math.round(settings.maxShare * 100)}%, from ${settings.minCount})`));
  }
  return out;
}

// ---------------------------------------------------------------- suppressions
const SUPPRESSIONS = [
  /noqa(?::\s*[A-Z]+\d+(?:\s*,\s*[A-Z]+\d+)*)?/i,
  /type:\s*ignore(?:\[[^\]]*\])?/,
  /pyright:\s*ignore(?:\[[^\]]*\])?/,
  /pylint:\s*disable(?:-next)?=[\w, -]+/,
  /eslint-disable(?:-next-line|-line)?(?:\s+[@\w/-]+(?:\s*,\s*[@\w/-]+)*)?/,
  /biome-ignore(?:-all|-start|-end)?\s+[\w/]+(?:\([^)]*\))?:?/,
  /@ts-(?:ignore|expect-error|nocheck)/,
];
const HAS_REASON = /[A-Za-z]{2,}\s+[A-Za-z]{2,}/;

function checkSuppressions(file, lines, isAdded) {
  const out = [];
  lines.forEach((rec, i) => {
    if (!rec.comment || !isAdded(i + 1)) return;
    for (const re of SUPPRESSIONS) {
      const m = re.exec(rec.comment);
      if (!m) continue;
      const tail = rec.comment.slice(m.index + m[0].length);
      if (!HAS_REASON.test(tail)) out.push(violation(file, "suppression", i + 1, `\`${m[0].trim()}\` added without a reason on the same line`));
      break;
    }
  });
  return out;
}

// ---------------------------------------------------------------- entry
export function runBuiltins({ file, content, added, settings }) {
  const lang = languageOf(file);
  if (!lang || content === null) return [];
  const lines = scanSource(content, lang);
  const rawLines = content.split("\n");
  const isAdded = (n) => added === null || added.has(n);
  const out = [];
  if (settings.inheritance.enabled) out.push(...checkInheritance(file, lang, lines, isAdded, settings.inheritance));
  if (settings.comments.enabled) out.push(...checkComments(file, lines, rawLines, isAdded, settings.comments));
  if (settings.suppressions.enabled) out.push(...checkSuppressions(file, lines, isAdded));
  return out;
}
