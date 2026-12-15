// What a failed quality-check says. The output is the product: each violation names the file,
// the line and what is over the limit, and each kind of violation names the direction of the fix
// and the principle doc to open. Every kind's wording lives in KINDS, in one place.
const READER_LOAD = "docs/principles/minimize-reader-load.md";
const MODEL_DOMAIN = "docs/principles/model-the-domain.md";
const BRANCHY = "split it, or replace the branching with a table or state machine";

export const KINDS = {
  "function-length": { fix: "split it into smaller functions that each do one thing", docs: [READER_LOAD] },
  branches: { fix: BRANCHY, docs: [MODEL_DOMAIN, READER_LOAD] },
  complexity: { fix: BRANCHY, docs: [MODEL_DOMAIN, READER_LOAD] },
  "cognitive-complexity": { fix: BRANCHY, docs: [MODEL_DOMAIN, READER_LOAD] },
  nesting: { fix: "flatten it with early returns, or move the inner block into its own function", docs: [READER_LOAD] },
  params: { fix: "group related parameters into one object, or split the function so each takes fewer", docs: [MODEL_DOMAIN, READER_LOAD] },
  inheritance: { fix: "compose: hold the collaborator as a field and delegate to it (a framework base the repo must extend goes in quality.json builtin.inheritance.frameworkBases — the user's call)", docs: ["docs/ENGINEERING_PRINCIPLES.md (SOLID, smell table)"] },
  comments: { fix: "keep a comment only when it explains something outside the code's control (an external constraint, a non-obvious why); a comment that explains confusing code is a reason to fix the code — rename, extract, simplify, then delete the comment", docs: [READER_LOAD] },
  "commented-out-code": { fix: "delete it; version control keeps the history", docs: [READER_LOAD] },
  suppression: { fix: "fix the code instead of silencing the tool; if the suppression is truly needed, say why on the same line", docs: ["docs/ENGINEERING_PRINCIPLES.md (Shape limits)"] },
};

function describe(v) {
  const stated = v.value !== null && v.message.includes(String(v.value)) && v.message.includes(String(v.limit));
  const over = v.value !== null && v.limit !== null && !stated ? ` (${v.value} vs limit ${v.limit})` : "";
  const grew = v.status === "worse" ? ` — it was ${v.was} and you made it worse` : "";
  return `${v.file}:${v.line}  ${v.rule} — ${v.message}${over}${grew}`;
}

export function formatFailure(violations, label) {
  const lines = [`quality-check: ${violations.length} new shape violation(s) ${label}`];
  for (const v of violations) lines.push(`  ${describe(v)}`);
  const kinds = [...new Set(violations.map((v) => v.kind))];
  lines.push("How to fix (the limits are the user's to change, not yours):");
  for (const kind of kinds) {
    const k = KINDS[kind];
    lines.push(`  ${kind}: ${k.fix} — open ${k.docs.join(", ")}`);
  }
  return lines.join("\n");
}
