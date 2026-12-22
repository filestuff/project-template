// Gemini headroom straight from the Antigravity CLI (`agy usage --json`), for every tier (1.39.0).
// It spends no quota and takes a few seconds. The orca tier's usage.mjs is asked first where it
// exists; this answers when there is no add-on, or the add-on's reading is unknown.
//
//   agyUsage() → { verdict: ok|low|exhausted|unknown, session, weekly }   (percent USED, or null)
//
// Never throws: anything but a clean reading is `unknown`, and `unknown` changes nothing.
import { spawnSync } from "node:child_process";

export const LOW_PERCENT = 80;
export const EXHAUSTED_PERCENT = 95;

export function readAgyUsage(json) {
  const groups = json?.command?.data?.groups;
  const buckets = (Array.isArray(groups) ? groups : []).flatMap((g) => (Array.isArray(g?.buckets) ? g.buckets : []));
  const used = (window) => {
    const b = buckets.find((x) => String(x?.id ?? "").startsWith("gemini") && x.window === window);
    return typeof b?.remaining_fraction === "number" ? Math.round((1 - b.remaining_fraction) * 1000) / 10 : null;
  };
  const session = used("5h");
  const weekly = used("weekly");
  const top = Math.max(session ?? -1, weekly ?? -1);
  return { verdict: top < 0 ? "unknown" : top >= EXHAUSTED_PERCENT ? "exhausted" : top >= LOW_PERCENT ? "low" : "ok", session, weekly };
}

export function agyUsage(bin, timeoutMs) {
  try {
    const r = spawnSync(bin, ["usage", "--json"], { encoding: "utf8", timeout: timeoutMs, stdio: ["ignore", "pipe", "ignore"] });
    if (!r.error && r.status === 0) return readAgyUsage(JSON.parse(r.stdout));
  } catch {
    // unknown
  }
  return { verdict: "unknown", session: null, weekly: null };
}
