#!/usr/bin/env node
// The orca tier is lite + full-overlay + orca-overlay, resolved by upgrade.mjs from
// template.config.json — no tier name is hard-coded anywhere in the engine. This renders each
// tier from the real template tree with the real engine and checks the one property that
// matters for opt-in: a repo that never chose the add-on gets none of it, and one that did gets
// all of it with every placeholder filled.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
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
check(extra.join() === ["docs/sprints/ORCA.md", "orca.yaml", "scripts/hooks/orca-sync.mjs", "scripts/orca/config.json", "scripts/orca/escalate.mjs", "scripts/orca/linear-sync.mjs", "scripts/orca/now.mjs", "scripts/orca/orca-lib.mjs", "scripts/orca/ready-check.mjs", "scripts/orca/register.mjs", "scripts/orca/status.mjs", "scripts/orca/usage.mjs", "scripts/orca/worktree-setup.sh"].join(), `the orca tier adds exactly the add-on's files (got ${extra.join(", ")})`);
check([...lite.files, ...full.files].every((f) => !f.includes("orca")), "lite and full renders contain no Orca file at all");

const text = (r, rel) => readFileSync(join(r.out, rel), "utf8");
check(!text(full, ".claude/settings.json").includes("orca-sync") && !text(full, ".agents/hooks.json").includes("orca"), "a full-tier render carries no Orca hook");
check(text(orca, ".claude/settings.json").includes("scripts/hooks/orca-sync.mjs") && text(orca, ".agents/hooks.json").includes("project-template-orca-sync"), "an orca-tier render carries the hook in both harnesses");
check(text(orca, ".claude/settings.json").includes("Bash(npm run *)"), "…with {{PACKAGE_MANAGER}} filled in");
const cfg = JSON.parse(text(orca, "scripts/orca/config.json"));
check(cfg.linear.project === "demo" && cfg.linear.team === "", "config.json renders with the project name and a blank team");
check(cfg.usage?.lowPercent === 80 && cfg.usage?.exhaustedPercent === 95 && cfg.usage?.maxAgeMinutes === 30 && cfg.usage?.skipWhenLow === false, "config.json ships the usage section with the documented defaults");
check(cfg.unattended?.maxWaveSize === 3 && cfg.unattended?.maxMinutes === 180, "config.json ships the unattended limits with the documented defaults");
check(!orca.res.includes("unresolved"), "no unresolved placeholder in the orca render");
for (const f of orca.files) {
  if (/\.(png|jpg|gif|ico|pdf)$/.test(f)) continue;
  check(!/\{\{[A-Z_]+\}\}/.test(text(orca, f)), `${f}: leftover {{TOKEN}} in the orca render`);
}
// the three files the full overlay already shadowed are unchanged by the orca overlay
const orchFiles = [...full.files].filter((f) => f === "docs/sprints/ORCHESTRATION.md" || f.startsWith("docs/sprints/orchestration/"));
check(orchFiles.length >= 12, `the run card and its reference files are all in the full render (found ${orchFiles.length})`);
for (const f of ["docs/sprints/PROTOCOL.md", ".claude/skills/sprint/SKILL.md", ...orchFiles]) check(text(full, f) === text(orca, f), `${f} is identical in full and orca`);
// the two conditional pointers exist and are conditional
const orch = orchFiles.map((f) => text(full, f)).join("\n").replace(/\s+/g, " ");
check((orch.match(/when `scripts\/orca\/escalate\.mjs` exists/g) ?? []).length === 2, "the orchestration docs point orchestrators at escalate.mjs only when it exists (run-returns.md wave table + train.md hard stop)");
check((text(full, "docs/sprints/orchestration/run-returns.md").replace(/\s+/g, " ").match(/when `scripts\/orca\/escalate\.mjs` exists/g) ?? []).length === 1 && (text(full, "docs/sprints/orchestration/train.md").replace(/\s+/g, " ").match(/when\s+`scripts\/orca\/escalate\.mjs` exists/g) ?? []).length === 1, "one of them is in run-returns.md and one in train.md");
check(existsSync(join(orca.out, "docs/sprints/ORCA.md")), "the operator doc ships with the tier");

// ---- orca.yaml (v1.27.0): seeded, rendered from the package manager, and never overwritten
{
  const yaml = text(orca, "orca.yaml");
  check(/^scripts:\n {2}setup: bash scripts\/orca\/worktree-setup\.sh npm install$/m.test(yaml), `orca.yaml renders {{PACKAGE_MANAGER}} into scripts.setup (got ${yaml.split("\n").filter((l) => l.includes("setup:")).join("")})`);
  check(!lite.files.has("orca.yaml") && !full.files.has("orca.yaml"), "orca.yaml is not in the lite or full render");
  const m2 = join(tmp, "orca-pnpm");
  mkdirSync(m2, { recursive: true });
  writeFileSync(join(m2, "manifest.json"), JSON.stringify({ tier: "orca", placeholders: { ...PLACEHOLDERS, "{{PACKAGE_MANAGER}}": "pnpm" }, files: {} }));
  execFileSync("node", [engine, "render", REPO, "--manifest", join(m2, "manifest.json"), "--out", join(m2, "files")], { encoding: "utf8" });
  check(/setup: bash scripts\/orca\/worktree-setup\.sh pnpm install/.test(readFileSync(join(m2, "files/orca.yaml"), "utf8")), "…with the project's own package manager");

  const config = JSON.parse(readFileSync(join(REPO, "template.config.json"), "utf8"));
  check(config.fileClasses.seeded.includes("orca.yaml") && config.placeholders["{{PACKAGE_MANAGER}}"].files.includes("orca.yaml"), "template.config.json: orca.yaml is seeded and listed under {{PACKAGE_MANAGER}}");
  check(config.postCopy["chmod+x"].includes("scripts/orca/*.sh"), "template.config.json: scripts/orca/*.sh is chmod +x'd after copy");

  // How a LATER release reaches an install made before it (the reason no migration is needed):
  // seeded files are skipped by `plan`; the add-on's new managed scripts are planned as `added`.
  const oldFiles = join(tmp, "old/files");
  for (const f of orca.files) {
    if (f === "orca.yaml" || /scripts\/orca\/(usage|register|worktree-setup)/.test(f)) continue;
    mkdirSync(join(oldFiles, f, ".."), { recursive: true });
    copyFileSync(join(orca.out, f), join(oldFiles, f));
  }
  copyFileSync(join(tmp, "orca/template.config.json"), join(tmp, "old/template.config.json"));
  const repoDir = join(tmp, "downstream");
  mkdirSync(repoDir, { recursive: true });
  execFileSync("git", ["init", "-q", repoDir]);
  const planManifest = join(tmp, "plan-manifest.json");
  writeFileSync(planManifest, JSON.stringify({ configVersion: 2, template: { version: "1.26.0" }, tier: "orca", placeholders: PLACEHOLDERS, files: { "scripts/orca/config.json": { class: "seeded", renderHash: "x" } } }));
  const plan = JSON.parse(execFileSync("node", [engine, "plan", "--old", oldFiles, "--new", orca.out, "--manifest", planManifest, "--repo-root", repoDir], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  const dests = plan.entries.filter((e) => e.dest.startsWith("scripts/orca/") || e.dest === "orca.yaml");
  check(dests.some((e) => e.dest === "scripts/orca/usage.mjs" && e.state === "added") && dests.some((e) => e.dest === "scripts/orca/register.mjs" && e.state === "added") && dests.some((e) => e.dest === "scripts/orca/worktree-setup.sh" && e.state === "added"), "an upgrade ADDS the new managed add-on scripts to an existing orca install");
  check(!plan.entries.some((e) => e.dest === "orca.yaml" || e.dest === "scripts/orca/config.json"), "…and never plans the seeded orca.yaml or config.json (so a repo's own copies are never overwritten)");
}

// ---- scripts/orca/worktree-setup.sh does the workflow's own worktree setup, no second mechanism
{
  const run = (cmd, args, cwd, env = {}) => {
    try {
      return { code: 0, out: execFileSync(cmd, args, { cwd, encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] }) };
    } catch (e) {
      return { code: e.status, out: `${e.stdout}${e.stderr}` };
    }
  };
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "orca-setup-")));
  process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
  const primary = join(scratch, "primary");
  mkdirSync(join(primary, "scripts/sprint"), { recursive: true });
  mkdirSync(join(primary, "scripts/orca"));
  for (const f of ["worktree-link.sh", "worktree-guard.sh"]) copyFileSync(join(REPO, "full-overlay/scripts/sprint", f), join(primary, "scripts/sprint", f));
  copyFileSync(join(REPO, "orca-overlay/scripts/orca/worktree-setup.sh"), join(primary, "scripts/orca/worktree-setup.sh"));
  const bin = join(scratch, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "fakepm"), `#!/bin/sh\necho "$PWD :: $*" >> "${join(scratch, "pm.log")}"\n`, { mode: 0o755 });
  const links = (cfg) => writeFileSync(join(primary, "scripts/sprint/worktree-links.json"), JSON.stringify(cfg));
  links({ links: [], envFiles: [".env"] });
  writeFileSync(join(primary, ".env"), "SECRET=1\n");
  writeFileSync(join(primary, ".gitignore"), ".env\nnode_modules\n");
  execFileSync("git", ["init", "-q", "-b", "main", primary]);
  for (const a of [["config", "user.email", "t@e.x"], ["config", "user.name", "t"], ["add", "-A"], ["commit", "-q", "-m", "base"]]) execFileSync("git", ["-C", primary, ...a]);
  const env = { PATH: `${bin}:${process.env.PATH}` };
  const wt = (name) => {
    const dir = join(scratch, name);
    execFileSync("git", ["-C", primary, "worktree", "add", "-q", "-b", name, dir]);
    return dir;
  };
  const pmCalls = () => (existsSync(join(scratch, "pm.log")) ? readFileSync(join(scratch, "pm.log"), "utf8").split("\n").filter(Boolean) : []);

  // install mode: env file copied by worktree-link.sh, then the install command runs in the worktree
  const a = wt("wt-install");
  let res = run("bash", ["scripts/orca/worktree-setup.sh", "fakepm", "install"], a, env);
  check(res.code === 0 && readFileSync(join(a, ".env"), "utf8") === "SECRET=1\n", `install mode: the env file is copied from the primary (${res.out.trim()})`);
  check(pmCalls().length === 1 && pmCalls()[0].endsWith(":: install") && pmCalls()[0].startsWith(a), `install mode: the install command ran once, in the worktree (${pmCalls()})`);
  // idempotent
  res = run("bash", ["scripts/orca/worktree-setup.sh", "fakepm", "install"], a, env);
  check(res.code === 0 && pmCalls().length === 2, "install mode: re-running is fine");
  // no command given: env files only
  res = run("bash", ["scripts/orca/worktree-setup.sh"], wt("wt-bare"), env);
  check(res.code === 0 && /no install command given/.test(res.out) && pmCalls().length === 2, "no install command: link setup only");
  // a failing install fails the setup
  writeFileSync(join(bin, "failpm"), "#!/bin/sh\nexit 7\n", { mode: 0o755 });
  res = run("bash", ["scripts/orca/worktree-setup.sh", "failpm", "install"], wt("wt-fail"), env);
  check(res.code !== 0, "a failing install command fails the setup (Orca reports it)");

  // link mode: dependencies are linked to the primary's install, and the package manager NEVER runs
  mkdirSync(join(primary, "node_modules/.bin"), { recursive: true });
  links({ links: ["node_modules"], envFiles: [".env"] });
  execFileSync("git", ["-C", primary, "add", "-A"]);
  execFileSync("git", ["-C", primary, "commit", "-q", "-m", "link mode"]);
  const b = wt("wt-link");
  const before = pmCalls().length;
  res = run("bash", ["scripts/orca/worktree-setup.sh", "fakepm", "install"], b, env);
  check(res.code === 0 && pmCalls().length === before && /link mode/.test(res.out), `link mode: no package manager runs in a linked worktree (${res.out.trim()})`);
  check(existsSync(join(b, "node_modules")) && statSync(join(b, "node_modules")).isDirectory(), "link mode: node_modules resolves to the primary's install (via worktree-link.sh)");
  check(execFileSync("node", ["-e", 'console.log(require("fs").lstatSync(process.argv[1]).isSymbolicLink())', join(b, "node_modules")], { encoding: "utf8" }).trim() === "true", "…as a symlink");

  // the primary checkout itself: nothing to link, just the install command (what `orca vm env doctor --run-setup` there would do)
  res = run("bash", ["scripts/orca/worktree-setup.sh", "fakepm", "install"], primary, env);
  check(res.code === 0 && pmCalls().length === before + 1, "the primary checkout: no link setup, the install command runs");
}

done();
