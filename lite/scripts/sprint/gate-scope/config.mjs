// scripts/sprint/gate.json — the one place a project opts in to the scoped gate.
//
//   { "scoped": { "command": "pytest {files}", "include": [...], "ignore": [...], "alwaysFull": [...] } }
//
// Every key is optional and a missing one gets the default below, so a file written by an
// older template (or no file at all) behaves safely: a blank `command` means `gate.sh --scoped`
// runs the full gate, exactly as `gate.sh` does. Shipped as a SEEDED file — the upgrade
// engine never rewrites it, which is why the defaults live here and not only in the file.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

// Changes that can break anything anywhere — a narrow run cannot vouch for them.
export const DEFAULT_ALWAYS_FULL = [
  "package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb",
  "pyproject.toml", "uv.lock", "poetry.lock", "requirements*.txt", "setup.py", "setup.cfg", "tox.ini",
  "Cargo.toml", "Cargo.lock", "go.mod", "go.sum", "Gemfile", "Gemfile.lock",
  "tsconfig*.json", "*.config.*", ".eslintrc*", "biome.json*",
  "Dockerfile*", "docker-compose*.y*ml", ".github/**", "**/migrations/**",
];

// Not configurable: editing the gate or its config must always be gated in full.
export const FLOOR = ["scripts/sprint/gate.sh", "scripts/sprint/gate.json", "scripts/sprint/quality.json", ".github/**"];

const DEFAULTS = { command: "", include: ["**"], ignore: ["docs/**", "**/*.md"], alwaysFull: DEFAULT_ALWAYS_FULL };

const asList = (value, fallback) => (Array.isArray(value) && value.every((v) => typeof v === "string") ? value : fallback);

export function normalize(raw) {
  const scoped = raw?.scoped ?? {};
  return {
    command: typeof scoped.command === "string" ? scoped.command : DEFAULTS.command,
    include: asList(scoped.include, DEFAULTS.include),
    ignore: asList(scoped.ignore, DEFAULTS.ignore),
    alwaysFull: asList(scoped.alwaysFull, DEFAULTS.alwaysFull),
  };
}

// An absent file is the default config; an unreadable one throws (callers choose the safe side).
export function loadConfig(path) {
  if (!existsSync(path)) return normalize({});
  return normalize(JSON.parse(readFileSync(path, "utf8")));
}

export const isScoped = (cfg) => cfg.command.trim() !== "";

// Writes only the keys given, keeping everything else already in the file.
export function writeConfig(path, patch) {
  const current = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  const next = { ...current, scoped: { ...(current.scoped ?? {}), ...patch } };
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
}

// Whether the owner has already said no to the scoped-gate offer made by bootstrap or an upgrade
// (`gate-scope.mjs suggest --decline`). A top-level key, so `normalize` never sees it and `writeConfig`
// keeps it.
export function offerWasDeclined(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8")).scopedGateOffer === "declined";
  } catch {
    return false;
  }
}

export function markOfferDeclined(path) {
  const current = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  writeFileSync(path, `${JSON.stringify({ ...current, scopedGateOffer: "declined" }, null, 2)}\n`);
}
