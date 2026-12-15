// Which gate does this change set call for? Pure decision over (config, changed files, sprint).
import { readFileSync } from "node:fs";
import { findSprint } from "../paths.mjs";
import { git, mergeBase, resolveBaseRef } from "../quality/changes.mjs";
import { compileGlobs } from "../quality/glob.mjs";
import { FLOOR } from "./config.mjs";

const MAX_FILES = 200; // a narrow run is only narrow while it stays narrow

// [{ path, status: "A" | "M" | "D" }] against the main branch: committed, uncommitted and untracked.
export function changedFiles(root) {
  const base = mergeBase(root, resolveBaseRef(root, "auto"));
  const parts = git(root, ["diff", "--name-status", "--no-renames", "-z", base]).split("\0");
  const changed = [];
  for (let i = 0; i + 1 < parts.length; i += 2) changed.push({ status: parts[i][0], path: parts[i + 1] });
  const known = new Set(changed.map((c) => c.path));
  for (const path of git(root, ["ls-files", "--others", "--exclude-standard", "-z"]).split("\0")) {
    if (path && !known.has(path)) changed.push({ status: "A", path });
  }
  return changed;
}

// { id, tier, risk } from the sprint file's frontmatter, or null when it cannot be read.
export function sprintInfo(root, id) {
  const found = id && findSprint(root, id);
  if (!found) return null;
  const head = readFileSync(found.file, "utf8").split("\n---")[0];
  const field = (name) => new RegExp(`^${name}:\\s*(\\S+)`, "m").exec(head)?.[1].replace(/["']/g, "") ?? null;
  return { id, tier: field("tier") ?? "standard", risk: field("risk") ?? "low" };
}

const full = (reason) => ({ mode: "full", reason });
const nothing = (reason) => ({ mode: "nothing", reason });

// Why the full gate is required whatever the config says, or null.
function forcedFull(cfg, sprint, changed) {
  if (!sprint) return "the sprint's tier and risk cannot be read (pass --sprint S-NNN)";
  if (sprint.tier === "critical" || sprint.risk === "high") return `${sprint.id} is ${sprint.tier === "critical" ? "tier critical" : "risk: high"}`;
  const deleted = changed.find((c) => c.status === "D");
  if (deleted) return `${deleted.path} was deleted, and a narrow run cannot see what depended on it`;
  const always = compileGlobs([...cfg.alwaysFull, ...FLOOR]);
  const hit = changed.find((c) => always(c.path));
  return hit ? `${hit.path} is on the always-full list` : null;
}

export function decide(cfg, changed, sprint) {
  if (cfg.command.trim() === "") return full("no scoped command is configured");
  const forced = forcedFull(cfg, sprint, changed);
  if (forced) return full(forced);
  if (changed.length === 0) return nothing("nothing has changed against the main branch");
  const ignored = compileGlobs(cfg.ignore);
  const relevant = changed.filter((c) => !ignored(c.path));
  if (relevant.length === 0) return nothing("only ignored paths changed (docs)");
  const include = compileGlobs(cfg.include);
  const files = relevant.filter((c) => include(c.path)).map((c) => c.path);
  if (files.length === 0) return full("no changed file matches the include globs");
  if (files.length > MAX_FILES) return full(`${files.length} files changed — too many for a narrow run`);
  return { mode: "scoped", files };
}
