// Which Gemini model a class name means today (1.40.0). routing.json names a class (`neon`,
// `hydrogen`), never a version; the newest version agy lists is used, so a new Gemini generation
// needs no template change. Listing spends no quota.
//
//   modelClassOf("neon" | "gemini-4-neon")     → "neon"   (a version, from an older routing.json, is dropped)
//   newestModel(names, "neon", "high")         → { name, effort }, or null when agy lists none
import { spawnSync } from "node:child_process";

// `high` is the most any agy call uses; a listed xhigh model is never picked.
const EFFORTS = ["low", "medium", "high"];

export function modelClassOf(name) {
  return /^(?:gemini-(?:\d+(?:\.\d+)*-)?)?([a-z_]+)$/.exec(String(name ?? "").trim())?.[1] ?? null;
}

// A name without a version ("gemini-helium-high") is agy's own moving name for the class: newest.
const versionOf = (v) => (v === undefined ? [Number.POSITIVE_INFINITY] : v.split(".").map(Number));

function compareVersions(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const [x, y] = [a[i] ?? 0, b[i] ?? 0];
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

// The newest version first, then the effort asked for; where that version does not offer it, the
// next lower effort, else the lowest one above.
export function newestModel(names, cls, effort) {
  const own = names
    .map((name) => ({ name, m: /^gemini-(?:(\d+(?:\.\d+)*)-)?([a-z_]+)-(low|medium|high)$/.exec(name) }))
    .filter(({ m }) => m?.[2] === cls)
    .map(({ name, m }) => ({ name, version: versionOf(m[1]), effort: m[3] }));
  if (!own.length) return null;
  const top = own.map((x) => x.version).sort(compareVersions).at(-1);
  const newest = own.filter((x) => compareVersions(x.version, top) === 0);
  const want = EFFORTS.indexOf(effort);
  const order = [...EFFORTS.slice(0, want + 1).reverse(), ...EFFORTS.slice(want + 1)];
  const pick = order.find((e) => newest.some((x) => x.effort === e));
  return newest.find((x) => x.effort === pick);
}

// Every model name `agy models` lists; [] when it cannot be read. Asked twice, because a review
// cannot run without it.
export function agyModels(bin, timeoutMs) {
  for (let i = 0; i < 2; i++) {
    const r = spawnSync(bin, ["models"], { encoding: "utf8", timeout: timeoutMs, stdio: ["ignore", "pipe", "ignore"] });
    const names = r.error || r.status !== 0 ? [] : r.stdout.split("\n").map((l) => l.trim().split(/\s+/)[0]).filter((n) => n.startsWith("gemini-"));
    if (names.length) return names;
  }
  return [];
}
