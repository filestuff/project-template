// The ratchet: a file may keep the violations it already had, and may not gain any. For each
// (file, rule) the NEW diagnostics are paired with the BASE ones; an unpaired NEW diagnostic is
// a new violation, and a paired one whose measured value grew is a worse one. Pairing prefers
// the same value (and the same symbol when both tools name one), so inserting a function above
// an old one does not blame the old one; then the same symbol; then the same rank by value.
const byValueDesc = (a, b) => (b.value ?? 0) - (a.value ?? 0) || a.line - b.line;

function pairUp(newList, baseList, matches) {
  const free = [...baseList];
  const pairs = [];
  const left = [];
  for (const n of newList) {
    const at = free.findIndex((b) => matches(n, b));
    if (at === -1) left.push(n);
    else pairs.push([n, free.splice(at, 1)[0]]);
  }
  return { pairs, left, free };
}

function pairGroup(newList, baseList) {
  const sameSymbolAndValue = (n, b) => n.value === b.value && (n.symbol === b.symbol || n.symbol === null || b.symbol === null);
  const sameSymbol = (n, b) => n.symbol !== null && n.symbol === b.symbol;
  const first = pairUp(newList, baseList, sameSymbolAndValue);
  const second = pairUp(first.left, first.free, sameSymbol);
  const rest = [...second.left].sort(byValueDesc);
  const restBase = [...second.free].sort(byValueDesc);
  const ranked = rest.slice(0, restBase.length).map((n, i) => [n, restBase[i]]);
  return { pairs: [...first.pairs, ...second.pairs, ...ranked], added: rest.slice(restBase.length) };
}

function groupBy(diagnostics) {
  const groups = new Map();
  for (const d of diagnostics) {
    const key = `${d.file}\0${d.rule}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }
  return groups;
}

export function ratchet(baseDiagnostics, newDiagnostics) {
  const base = groupBy(baseDiagnostics);
  const violations = [];
  for (const [key, newList] of groupBy(newDiagnostics)) {
    const { pairs, added } = pairGroup(newList, base.get(key) ?? []);
    for (const d of added) violations.push({ ...d, status: "new" });
    for (const [n, b] of pairs) {
      if (n.value !== null && b.value !== null && n.value > b.value) violations.push({ ...n, status: "worse", was: b.value });
    }
  }
  return violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}
