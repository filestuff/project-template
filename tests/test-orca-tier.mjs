#!/usr/bin/env node
// The orca tier is lite + full-overlay + orca-overlay, resolved by upgrade.mjs from
// template.config.json — no tier name is hard-coded anywhere in the engine. This renders each
// tier from the real template tree with the real engine and checks the one property that
// matters for opt-in: a repo that never chose the add-on gets none of it, and one that did gets
// all of it with every placeholder filled.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { REPO, harness } from "./orca-fixture.mjs";

const { check, done } = harness("test-orca-tier");
const tmp = mkdtempSync(join(tmpdir(), "orca-tier-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
const engine = join(REPO, "lite/scripts/template/upgrade.mjs");
const PLACEHOLDERS = { "{{PROJECT_NAME}}": "demo", "{{PROJECT_DESCRIPTION}}": "d", "{{GATE_COMMANDS}}": "true", "{{PREPUSH_GATE_COMMANDS}}": ":", "{{WORKTREE_GATE_COMMANDS}}": "", "{{WORKTREE_PREPUSH_GATE_COMMANDS}}": "", "{{PACKAGE_MANAGER}}": "npm" };

const walk = (dir) => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
function render(tier) {
  const base = join(tmp, tier);
  mkdirSync(base, { recursive: true });
  const manifest = join(base, "manifest.json");
  writeFileSync(manifest, JSON.stringify({ tier, placeholders: PLACEHOLDERS, files: {} }));
  const out = join(base, "files");
  const res = execFileSync("node", [engine, "render", REPO, "--manifest", manifest, "--out", out], { encoding: "utf8" });
  return { out, res, files: new Set(walk(out).map((f) => relative(out, f))) };
}

const lite = render("lite");
const full = render("full");
const orca = render("orca");

check([...lite.files].every((f) => full.files.has(f)) && [...full.files].every((f) => orca.files.has(f)), "each tier is a superset of the one below it");
const extra = [...orca.files].filter((f) => !full.files.has(f)).sort();
check(extra.join() === ["docs/sprints/ORCA.md", "scripts/hooks/orca-sync.mjs", "scripts/orca/config.json", "scripts/orca/escalate.mjs", "scripts/orca/linear-sync.mjs", "scripts/orca/orca-lib.mjs", "scripts/orca/ready-check.mjs"].join(), `the orca tier adds exactly the add-on's files (got ${extra.join(", ")})`);
check([...lite.files, ...full.files].every((f) => !f.includes("orca")), "lite and full renders contain no Orca file at all");

const text = (r, rel) => readFileSync(join(r.out, rel), "utf8");
check(!text(full, ".claude/settings.json").includes("orca-sync") && !text(full, ".agents/hooks.json").includes("orca"), "a full-tier render carries no Orca hook");
check(text(orca, ".claude/settings.json").includes("scripts/hooks/orca-sync.mjs") && text(orca, ".agents/hooks.json").includes("project-template-orca-sync"), "an orca-tier render carries the hook in both harnesses");
check(text(orca, ".claude/settings.json").includes("Bash(npm run *)"), "…with {{PACKAGE_MANAGER}} filled in");
const cfg = JSON.parse(text(orca, "scripts/orca/config.json"));
check(cfg.linear.project === "demo" && cfg.linear.team === "", "config.json renders with the project name and a blank team");
check(!orca.res.includes("unresolved"), "no unresolved placeholder in the orca render");
for (const f of orca.files) {
  if (/\.(png|jpg|gif|ico|pdf)$/.test(f)) continue;
  check(!/\{\{[A-Z_]+\}\}/.test(text(orca, f)), `${f}: leftover {{TOKEN}} in the orca render`);
}
// the three files the full overlay already shadowed are unchanged by the orca overlay
for (const f of ["docs/sprints/PROTOCOL.md", "docs/sprints/ORCHESTRATION.md", ".claude/skills/sprint/SKILL.md"]) check(text(full, f) === text(orca, f), `${f} is identical in full and orca`);
// the two conditional pointers exist and are conditional
const orch = text(full, "docs/sprints/ORCHESTRATION.md").replace(/\s+/g, " ");
check((orch.match(/when `scripts\/orca\/escalate\.mjs` exists/g) ?? []).length === 2, "ORCHESTRATION.md points orchestrators at escalate.mjs only when it exists (wave table + train hard stop)");
check(existsSync(join(orca.out, "docs/sprints/ORCA.md")), "the operator doc ships with the tier");

done();
