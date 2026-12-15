// Light source scanner for the built-in checks of quality-check.mjs. It is NOT a parser: it walks
// the text once, tracking strings, comments and (Python) docstrings, and returns one record per
// line. Strings and comments are blanked out of `code`, so a later regex over `code` never trips
// on a quote or a `#` inside a string.
//
//   scanSource(content, "py" | "js") -> [{ code, hasCode, comment, docstring }]
//     code       the line with string contents and comments replaced by spaces
//     hasCode    the line carries code (a line inside a multi-line string counts)
//     comment    the comment text on this line (marker removed), or null
//     docstring  the line belongs to a docstring (Python) or a /** */ block (JS)
//
// Limits (also stated in the quality-check header): a regex literal is recognised by what
// precedes it, not by parsing; a Python string that is the first statement after any line ending
// in ":" counts as a docstring; nested template literals deeper than one level are approximated.

const JS_REGEX_PRECEDERS = "(,=:[!&|?{};+-*%<>~^";

function blank(text) {
  return " ".repeat(text.length);
}

// ---------------------------------------------------------------- Python
function scanPython(content) {
  const lines = content.split("\n");
  const out = [];
  let open = null; // { quote, docstring } while inside a triple-quoted string
  let prevCodeEndsWithColon = true; // true at the start of a file: a leading string is the module docstring
  for (const raw of lines) {
    const rec = { code: "", hasCode: false, comment: null, docstring: false };
    const state = scanPythonLine(raw, open, prevCodeEndsWithColon, rec);
    open = state.open;
    out.push(rec);
    if (rec.hasCode && !rec.docstring) prevCodeEndsWithColon = rec.code.trimEnd().endsWith(":");
  }
  return out;
}

function closeTriple(raw, from, quote) {
  const at = raw.indexOf(quote, from);
  return at === -1 ? -1 : at + 3;
}

// Finishes a triple-quoted string that began on an earlier line. Returns false when it runs on.
function continueTriple(raw, open, rec, cursor) {
  const end = closeTriple(raw, 0, open.quote);
  rec.docstring = open.docstring;
  rec.hasCode = !open.docstring;
  if (end === -1) {
    cursor.code = blank(raw);
    cursor.open = open;
    return false;
  }
  cursor.code = blank(raw.slice(0, end));
  cursor.i = end;
  return true;
}

// Reads a string literal at cursor.i. Returns false when it is a triple quote that runs on.
function pythonString(raw, cursor, afterColon, rec) {
  const i = cursor.i;
  const c = raw[i];
  const triple = raw.startsWith(c.repeat(3), i);
  const quote = triple ? c.repeat(3) : c;
  const end = triple ? closeTriple(raw, i + 3, quote) : singleQuoteEnd(raw, i);
  const docstring = cursor.code.trim() === "" && afterColon;
  if (docstring) rec.docstring = true;
  else rec.hasCode = true;
  if (triple && end === -1) {
    cursor.code += blank(raw.slice(i));
    cursor.open = { quote, docstring };
    return false;
  }
  const stop = end === -1 ? raw.length : end;
  cursor.code += blank(raw.slice(i, stop));
  cursor.i = stop;
  return true;
}

function scanPythonLine(raw, open, afterColon, rec) {
  const cursor = { i: 0, code: "", open: null };
  let running = open ? continueTriple(raw, open, rec, cursor) : true;
  while (running && cursor.i < raw.length) {
    const c = raw[cursor.i];
    if (c === "#") {
      rec.comment = raw.slice(cursor.i + 1).trim();
      cursor.code += blank(raw.slice(cursor.i));
      running = false;
    } else if (c === '"' || c === "'") running = pythonString(raw, cursor, afterColon, rec);
    else {
      if (c.trim() !== "") rec.hasCode = true;
      cursor.code += c;
      cursor.i++;
    }
  }
  rec.code = cursor.code;
  return { open: cursor.open };
}

function singleQuoteEnd(raw, start) {
  const quote = raw[start];
  for (let i = start + 1; i < raw.length; i++) {
    if (raw[i] === "\\") i++;
    else if (raw[i] === quote) return i + 1;
  }
  return -1;
}

// ---------------------------------------------------------------- JavaScript / TypeScript
function scanJs(content) {
  const lines = content.split("\n");
  const out = [];
  const st = { block: null, templates: [] }; // block: { jsdoc } while inside /* */; templates: stack of template/expr contexts
  for (const raw of lines) {
    const rec = { code: "", hasCode: false, comment: null, docstring: false };
    scanJsLine(raw, st, rec);
    out.push(rec);
  }
  return out;
}

function precedesRegex(code) {
  const prev = code.trimEnd().slice(-1);
  return prev === "" || JS_REGEX_PRECEDERS.includes(prev) || /\b(?:return|typeof|case)$/.test(code.trimEnd());
}

function regexEnd(raw, start) {
  let inClass = false;
  for (let i = start + 1; i < raw.length; i++) {
    const c = raw[i];
    if (c === "\\") i++;
    else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) return i + 1;
  }
  return -1;
}

function stringEnd(raw, start) {
  const quote = raw[start];
  for (let i = start + 1; i < raw.length; i++) {
    if (raw[i] === "\\") i++;
    else if (raw[i] === quote) return i + 1;
  }
  return raw.length;
}

function scanJsLine(raw, st, rec) {
  let code = "";
  let i = 0;
  while (i < raw.length) {
    const step = jsStep(raw, i, st, rec, code);
    code += step.text;
    i = step.next;
    if (step.stop) break;
  }
  rec.code = code;
}

// One token at `i`; returns the code text it contributes (blanked if not code) and the next index.
function jsStep(raw, i, st, rec, code) {
  const c = raw[i];
  const top = st.templates.at(-1);
  if (st.block) return jsBlockComment(raw, i, st, rec);
  if (top && top.kind === "template") return jsTemplate(raw, i, st, rec);
  if (c === "/" && raw[i + 1] === "/") {
    rec.comment = raw.slice(i + 2).trim();
    return { text: blank(raw.slice(i)), next: raw.length, stop: true };
  }
  if (c === "/" && raw[i + 1] === "*") {
    st.block = { jsdoc: raw[i + 2] === "*" && raw[i + 3] !== "/" };
    return { text: "  ", next: i + 2 };
  }
  if (c === '"' || c === "'") {
    rec.hasCode = true;
    const end = stringEnd(raw, i);
    return { text: blank(raw.slice(i, end)), next: end };
  }
  if (c === "`") {
    rec.hasCode = true;
    st.templates.push({ kind: "template" });
    return { text: " ", next: i + 1 };
  }
  if (c === "/" && precedesRegex(code)) {
    const end = regexEnd(raw, i);
    if (end !== -1) {
      rec.hasCode = true;
      return { text: blank(raw.slice(i, end)), next: end };
    }
  }
  return jsPlain(raw, i, st, rec);
}

function jsPlain(raw, i, st, rec) {
  const c = raw[i];
  const top = st.templates.at(-1);
  if (top && top.kind === "expr") {
    if (c === "{") top.depth++;
    if (c === "}" && top.depth === 0) {
      st.templates.pop();
      return { text: " ", next: i + 1 };
    }
    if (c === "}") top.depth--;
  }
  if (c.trim() !== "") rec.hasCode = true;
  return { text: c, next: i + 1 };
}

function jsTemplate(raw, i, st, rec) {
  rec.hasCode = true;
  const c = raw[i];
  if (c === "\\") return { text: blank(raw.slice(i, i + 2)), next: i + 2 };
  if (c === "`") {
    st.templates.pop();
    return { text: " ", next: i + 1 };
  }
  if (c === "$" && raw[i + 1] === "{") {
    st.templates.push({ kind: "expr", depth: 0 });
    return { text: "  ", next: i + 2 };
  }
  return { text: " ", next: i + 1 };
}

function jsBlockComment(raw, i, st, rec) {
  const end = raw.indexOf("*/", i);
  const stop = end === -1 ? raw.length : end + 2;
  const body = raw.slice(i, end === -1 ? raw.length : end).replace(/^\s*\*+/, "").trim();
  if (st.block.jsdoc) rec.docstring = true;
  else rec.comment = rec.comment === null ? body : `${rec.comment} ${body}`;
  if (end !== -1) st.block = null;
  return { text: blank(raw.slice(i, stop)), next: stop };
}

export function scanSource(content, lang) {
  return lang === "py" ? scanPython(content) : scanJs(content);
}

export function languageOf(path) {
  if (/\.pyi?$/.test(path)) return "py";
  if (/\.(?:[cm]?[jt]s|[jt]sx)$/.test(path)) return "js";
  return null;
}
