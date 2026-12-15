// Minimal glob matching for quality.json's path lists (Node 18 has no path.matchesGlob).
// Supported: `**` (any depth), `*` (within a segment), `?`, `{a,b}`. A pattern with no `/`
// matches the basename at any depth (`*.test.*`), the way .gitignore treats it.

const SPECIAL = /[.+^$()|[\]\\]/g;

// One pattern token at `i` -> [regex text, characters consumed, change in open-brace depth].
function token(pattern, i, braces) {
  const c = pattern[i];
  if (c === "*" && pattern[i + 1] === "*") return pattern[i + 2] === "/" ? ["(?:.*/)?", 3, 0] : [".*", 2, 0];
  if (c === "*") return ["[^/]*", 1, 0];
  if (c === "?") return ["[^/]", 1, 0];
  if (c === "{") return ["(?:", 1, 1];
  if (c === "}" && braces > 0) return [")", 1, -1];
  if (c === "," && braces > 0) return ["|", 1, 0];
  return [c.replace(SPECIAL, "\\$&"), 1, 0];
}

function translate(pattern) {
  let out = "";
  let braces = 0;
  for (let i = 0; i < pattern.length; ) {
    const [text, used, depth] = token(pattern, i, braces);
    out += text;
    i += used;
    braces += depth;
  }
  return out;
}

export function globToRegExp(pattern) {
  const anchored = pattern.includes("/") ? pattern.replace(/^\.\//, "") : `**/${pattern}`;
  return new RegExp(`^${translate(anchored)}$`);
}

export function compileGlobs(patterns) {
  const regexes = (patterns ?? []).map(globToRegExp);
  return (path) => regexes.some((re) => re.test(path));
}
