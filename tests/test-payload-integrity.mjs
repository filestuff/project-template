#!/usr/bin/env node
// Whole-payload guards — the failures here never show up in a single file's own test:
//   1. Leftover tokens. `upgrade.mjs render` exits 3 on any `{{…}}` that is not a declared
//      placeholder, in ANY text file (a JS object literal or a shell `${{…}}` counts), so
//      one stray token makes every downstream install and upgrade fail.
//   2. Dangling references. A skill, agent or doc that tells Claude to run
//      `scripts/sprint/<x>` or to dispatch `.claude/agents/<x>.md` that the payload does
//      not ship fails silently at run time, in someone else's repo.
//   3. Tier parity of the three files full-overlay shadows: a rule added to the lite copy
//      and forgotten in the overlay never reaches a full install.
//   4. Exec bits: every shell script in the payload is committed executable.
//   5. The orca tier (lite + full-overlay + orca-overlay): its copy-set is full's plus the
//      overlay, the overlay collides with an earlier layer in exactly the two files it is
//      allowed to carry its own copy of, and those two copies are lite's plus the Orca hook
//      and nothing else — so a lite settings/hooks change can never silently skip the tier.
//   6. Skills: every shipped skill is allowed in settings.json, has an Antigravity twin, and
//      its frontmatter name equals its directory.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
let failed = 0;
const check = (c, m) => { if (!c) { failed++; console.error(`FAIL ${m}`); } };
const eqList = (a, b, m) => check(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)})`);

const walk = (dir) =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
const TIERS = ["lite", "full-overlay", "orca-overlay"];
const files = TIERS.flatMap((t) => walk(join(REPO, t)));
const isText = (p) => !/\.(png|jpg|jpeg|gif|ico|pdf|zip|gz|woff2?)$/i.test(p);
const config = JSON.parse(readFileSync(join(REPO, "template.config.json"), "utf8"));
const known = new Set(Object.keys(config.placeholders));

// 1. leftover tokens
for (const f of files.filter(isText)) {
  const text = readFileSync(f, "utf8");
  for (const m of text.matchAll(/\{\{[^}]*\}\}/g)) {
    if (!known.has(m[0])) {
      const line = text.slice(0, m.index).split("\n").length;
      check(false, `${relative(REPO, f)}:${line}: undeclared token ${m[0]} — render would exit 3`);
    }
  }
}

// 2. dangling references (resolved against the union of both tiers = a full install)
const shipped = (rel) => TIERS.some((t) => existsSync(join(REPO, t, rel)));
const docs = files.filter((f) => /\.(md|mjs|sh|json)$/.test(f));
for (const f of docs) {
  const text = readFileSync(f, "utf8");
  const rel = relative(REPO, f);
  for (const m of text.matchAll(/(?<![\w/.-])(scripts\/(?:sprint|template|hooks|orca)\/[\w./-]+\.(?:mjs|sh|json))/g)) {
    // `scripts/sprint/*.sh` style globs and <placeholder> paths are not references.
    if (/[*<>]/.test(m[1])) continue;
    check(shipped(m[1]), `${rel}: references ${m[1]}, which neither tier ships`);
  }
  for (const m of text.matchAll(/\.claude\/agents\/([\w-]+)\.md/g)) check(shipped(`.claude/agents/${m[1]}.md`), `${rel}: references .claude/agents/${m[1]}.md, which neither tier ships`);
  for (const m of text.matchAll(/\.agents\/agents\/([\w-]+)\.md/g)) check(shipped(`.agents/agents/${m[1]}.md`), `${rel}: references .agents/agents/${m[1]}.md, which neither tier ships`);
  for (const m of text.matchAll(/\.claude\/workflows\/([\w-]+)\.(m?js)/g)) check(shipped(`.claude/workflows/${m[1]}.${m[2]}`), `${rel}: references .claude/workflows/${m[1]}.${m[2]}, which neither tier ships`);
  for (const m of text.matchAll(/\.agents\/workflows\/([\w-]+)\.py/g)) check(shipped(`.agents/workflows/${m[1]}.py`), `${rel}: references .agents/workflows/${m[1]}.py, which neither tier ships`);
  // Saved workflows are found by name only as `.js` (a `.mjs` there is invisible).
  for (const m of text.matchAll(/Workflow\(\{\s*name:\s*"([\w-]+)"/g)) check(shipped(`.claude/workflows/${m[1]}.js`), `${rel}: invokes saved workflow "${m[1]}", but neither tier ships .claude/workflows/${m[1]}.js`);
  for (const m of text.matchAll(/"Workflow\(([\w-]+)\)"/g)) check(shipped(`.claude/workflows/${m[1]}.js`), `${rel}: allows Workflow(${m[1]}), but neither tier ships .claude/workflows/${m[1]}.js`);
}
// A lite-only install must not be told to run something only the overlay ships, unless
// the sentence is explicitly full-tier. Checked for the lite skills and agents.
for (const f of files.filter((f) => (f.includes(`${join("lite", ".claude")}`) || f.includes(`${join("lite", ".agents")}`)) && f.endsWith(".md"))) {
  const lines = readFileSync(f, "utf8").split("\n");
  lines.forEach((line, i) => {
    for (const m of line.matchAll(/`[^`]*?(scripts\/sprint\/[\w.-]+\.(?:mjs|sh))[^`]*`/g)) {
      if (existsSync(join(REPO, "lite", m[1]))) continue;
      const context = lines.slice(Math.max(0, i - 6), i + 1).join(" ");
      check(/full tier|full-tier|if .{0,40}exists|only if/i.test(context), `${relative(REPO, f)}:${i + 1}: lite file runs ${m[1]} (full-tier only) without a full-tier guard nearby`);
    }
  });
}

// 3. tier parity for shadowed files — each must mention the same mechanisms.
const SHADOWED = {
  ".claude/skills/sprint/SKILL.md": ["plan-check.mjs", "brief-auditor", "close-check.mjs"],
  ".agents/skills/sprint/SKILL.md": ["plan-check.mjs", "brief-auditor", "close-check.mjs", "cross-review.mjs"],
  "docs/sprints/PROTOCOL.md": ["learnings.mjs", "close-check.mjs", "PLANNING_LEARNINGS.md", "`## Status` table (State column)", "cross-review.mjs"],
};
for (const [rel, needles] of Object.entries(SHADOWED)) {
  for (const t of ["lite", "full-overlay"]) {
    const p = join(REPO, t, rel);
    check(existsSync(p), `${t}/${rel} is missing (expected in both tiers)`);
    if (!existsSync(p)) continue;
    const text = readFileSync(p, "utf8");
    for (const n of needles) check(text.includes(n), `${t}/${rel}: does not mention ${n} (the other tier's copy does — shadowed files must stay in step)`);
  }
}

// 3b. routing.json and the agent definitions state the same model/effort — the table is
// what the orchestrator passes, the frontmatter is what a by-name dispatch gets; if they
// drift, "which model ran this sprint?" has two answers.
{
  const routing = JSON.parse(readFileSync(join(REPO, "full-overlay/scripts/sprint/routing.json"), "utf8"));
  const ROLE_AGENT = { planner: "sprint-planner", "wave-planner": "wave-planner", "brief-auditor": "brief-auditor", "finding-verifier": "finding-verifier", arbiter: "arbiter", decider: "decider", "doc-sync": "doc-sync" };
  const front = (name) => {
    const p = TIERS.map((t) => join(REPO, t, ".claude/agents", `${name}.md`)).find(existsSync);
    check(!!p, `routing.json names role agent ${name}, which has no definition`);
    if (!p) return {};
    const head = readFileSync(p, "utf8").split("\n---")[0];
    return { model: (head.match(/^model:\s*(\S+)/m) ?? [])[1], effort: (head.match(/^effort:\s*(\S+)/m) ?? [])[1], maxTurns: (head.match(/^maxTurns:\s*(\S+)/m) ?? [])[1] };
  };
  for (const [role, agent] of Object.entries(ROLE_AGENT)) {
    const want = routing.roles[role];
    check(!!want, `routing.json has no role "${role}"`);
    if (!want) continue;
    const got = front(agent);
    check(got.model === want.model && got.effort === want.effort, `.claude/agents/${agent}.md pins ${got.model}/${got.effort} but routing.json says ${want.model}/${want.effort} for "${role}"`);
  }
  // Per-tier roles: the agent definition pins the `standard` tier (what a by-name dispatch
  // gets); every tier is present for both roles; a tier never routes a reviewer weaker
  // than its executor; and effort never falls as the tier rises.
  const TIER_NAMES = ["routine", "standard", "complex", "critical"];
  const MODEL_RANK = { haiku: 0, sonnet: 1, opus: 2, fable: 3 };
  const EFFORT_RANK = { low: 0, medium: 1, high: 2, xhigh: 3, max: 4 };
  const strength = (r) => [MODEL_RANK[r?.model] ?? -1, EFFORT_RANK[r?.effort] ?? -1];
  const geq = (a, b) => a[0] > b[0] || (a[0] === b[0] && a[1] >= b[1]);
  for (const [role, agent] of [["executor", "sprint-executor"], ["reviewer", "reviewer"]]) {
    const got = front(agent);
    const std = routing.roles[role]?.standard;
    check(std && got.model === std.model && got.effort === std.effort, `.claude/agents/${agent}.md must pin routing.json's ${role}.standard (other tiers are passed at dispatch)`);
    let prev = null;
    for (const t of TIER_NAMES) {
      const r = routing.roles[role]?.[t];
      check(r && r.model in MODEL_RANK && r.effort in EFFORT_RANK, `routing.json: ${role}.${t} must set a known model alias and effort (has ${JSON.stringify(r)})`);
      if (r && prev) check(geq(strength(r), strength(prev)), `routing.json: ${role}.${t} is weaker than the tier below it`);
      prev = r ?? prev;
    }
  }
  for (const t of TIER_NAMES) check(geq(strength(routing.roles.reviewer?.[t]), strength(routing.roles.executor?.[t])), `routing.json: at tier ${t} the reviewer is weaker than the executor it reviews`);
  // reviewer_lens: the one routed exception to "reviewer ≥ executor" — a named lens of the
  // three-lens review may run cheaper, but never on the top tier.
  for (const [lens, r] of Object.entries(routing.roles.reviewer_lens ?? {})) {
    check(["correctness", "security", "tests"].includes(lens), `routing.json: reviewer_lens.${lens} is not a lens sprint-flow runs`);
    check(r.model in MODEL_RANK && r.effort in EFFORT_RANK, `routing.json: reviewer_lens.${lens} must set a known model alias and effort (has ${JSON.stringify(r)})`);
    check(Array.isArray(r.except) && r.except.includes("critical") && r.except.every((t) => TIER_NAMES.includes(t)), `routing.json: reviewer_lens.${lens}.except must list tiers and include "critical" — the top tier is reviewed in full on its own reviewer`);
  }
  check(geq(strength(routing.roles.arbiter), strength(routing.roles.executor?.critical)), "routing.json: the arbiter must be at least as strong as the strongest executor — it settles their disputes");
  check(routing.roles.decider?.model === "fable" && geq(strength(routing.roles.decider), strength(routing.roles.arbiter)), "routing.json: the decider is the strongest model (fable) and at least as strong as the arbiter it takes taste questions from");
  eqList(routing.escalation, TIER_NAMES.map((t) => `executor.${t}`), "routing.json: escalation must climb the four tiers in order");
  // the rubric, the sprint-file guide and the lint must name the same four tiers
  for (const rel of ["lite/docs/sprints/tier-rubric.md", "lite/docs/sprints/sprint-file-guide.md", "lite/scripts/sprint/plan-check.mjs", "full-overlay/docs/sprints/orchestration/roles-and-models.md"]) {
    const text = readFileSync(join(REPO, rel), "utf8");
    for (const t of TIER_NAMES) check(text.includes(t), `${rel}: does not mention tier "${t}"`);
  }
  for (const step of routing.escalation) check(step.split(".").reduce((o, k) => o?.[k], routing.roles)?.model, `routing.json escalation step "${step}" does not resolve to a role`);
  // every agent definition states model, effort and a turn cap — an unset model silently
  // inherits the session's (most expensive) one.
  for (const f of files.filter((f) => /\.claude\/agents\/[\w-]+\.md$/.test(f))) {
    const name = f.match(/([\w-]+)\.md$/)[1];
    const got = front(name);
    check(got.model && got.effort && got.maxTurns, `${relative(REPO, f)}: must set model, effort and maxTurns (has ${JSON.stringify(got)})`);
    check(!/^(claude-|.*-\d{8})/.test(got.model ?? ""), `${relative(REPO, f)}: use a tier alias (sonnet/opus/fable/haiku), not a dated model id`);
    // Every Claude agent must have a matching Antigravity agent peer.
    check(shipped(`.agents/agents/${name}.md`), `.claude/agents/${name}.md has no Antigravity peer at .agents/agents/${name}.md`);
  }

  // 3c. Antigravity custom agent validation: valid native tool names & model tiers only
  // (unknown tool names cause Antigravity subagents to hang).
  const VALID_AGY_TOOLS = new Set(["read_file", "edit_file", "write_file", "run_command", "manage_task", "search_web", "invoke_subagent", "send_message"]);
  const VALID_AGY_MODELS = new Set(["inherit", "flash_lite", "flash", "pro"]);
  for (const f of files.filter((f) => /\.agents\/agents\/[\w-]+\.md$/.test(f))) {
    const head = readFileSync(f, "utf8").split("\n---")[0];
    const agyModel = (head.match(/^model:\s*(\S+)/m) ?? [])[1];
    check(VALID_AGY_MODELS.has(agyModel), `${relative(REPO, f)}: model must be a valid Antigravity tier (${[...VALID_AGY_MODELS].join("|")}), got ${agyModel}`);
    check(/^subagent:\s*true$/m.test(head), `${relative(REPO, f)}: must set subagent: true`);
    const toolsBlock = head.match(/^tools:\n((?:\s+-\s+\S+\n?)+)/m);
    check(Boolean(toolsBlock), `${relative(REPO, f)}: must declare explicit tools list`);
    if (toolsBlock) {
      for (const line of toolsBlock[1].trim().split("\n")) {
        const tool = line.replace(/^\s*-\s+/, "").trim();
        check(VALID_AGY_TOOLS.has(tool), `${relative(REPO, f)}: unknown Antigravity tool "${tool}"`);
      }
    }
  }

  // 3d. routing.json providers table covers every Claude model alias and maps cross-provider reviews.
  check(routing.providers?.claude?.review_provider === "gemini", "routing.json: providers.claude.review_provider must be gemini");
  check(routing.providers?.gemini?.review_provider === "claude", "routing.json: providers.gemini.review_provider must be claude");
  for (const alias of Object.keys(MODEL_RANK)) {
    check(Boolean(routing.providers?.claude?.models?.[alias]?.cli), `routing.json: providers.claude.models.${alias} missing cli mapping`);
    check(Boolean(routing.providers?.gemini?.models?.[alias]?.agy && routing.providers?.gemini?.models?.[alias]?.tier), `routing.json: providers.gemini.models.${alias} missing agy/tier mapping`);
  }
}

// 4. exec bits (git mode, since that is what reaches a clone)
const modes = execFileSync("git", ["-C", REPO, "ls-files", "-s", "--", ...TIERS], { encoding: "utf8" }).trim().split("\n");
for (const l of modes) {
  const [mode, , , path] = l.split(/\s+/);
  if (path.endsWith(".sh") || /scripts\/hooks\/[^/]+\.mjs$/.test(path)) check(mode === "100755", `${path}: committed with mode ${mode}, expected 100755`);
}

// 5. the orca tier
{
  const fullCopy = config.tiers?.full?.copy ?? [];
  eqList(config.tiers?.orca?.copy, [...fullCopy, "orca-overlay/"], "template.config.json: tiers.orca.copy must be full's copy-set plus orca-overlay/");
  check((config.fileClasses?.seeded ?? []).includes("scripts/orca/config.json"), "template.config.json: scripts/orca/config.json (per-repo settings) must be a seeded file");
  check(config.placeholders["{{PROJECT_NAME}}"].files.includes("scripts/orca/config.json"), "template.config.json: {{PROJECT_NAME}} must list scripts/orca/config.json");
  // The only files orca-overlay may ship that an earlier layer also ships.
  const MAY_OVERRIDE = new Set([".claude/settings.json", ".agents/hooks.json"]);
  const under = (t) => new Set(walk(join(REPO, t)).map((f) => relative(join(REPO, t), f)));
  const earlier = new Set([...under("lite"), ...under("full-overlay")]);
  for (const rel of under("orca-overlay")) {
    check(!earlier.has(rel) || MAY_OVERRIDE.has(rel), `orca-overlay/${rel} shadows a lite/full file it is not allowed to override`);
  }
  const json = (rel) => JSON.parse(readFileSync(join(REPO, rel), "utf8"));
  // settings.json = lite's, plus the PostToolUse group and the permission for scripts/orca/*.
  const lite = json("lite/.claude/settings.json");
  const orca = json("orca-overlay/.claude/settings.json");
  const post = orca.hooks?.PostToolUse ?? [];
  check(post.length === 1 && post[0].matcher === "^Bash$" && post[0].hooks?.length === 1 && /scripts\/hooks\/orca-sync\.mjs/.test(post[0].hooks[0].command ?? ""), "orca-overlay settings.json: expected exactly one PostToolUse group running scripts/hooks/orca-sync.mjs");
  const stripped = structuredClone(orca);
  delete stripped.hooks.PostToolUse;
  stripped.permissions.allow = stripped.permissions.allow.filter((a) => a !== "Bash(node scripts/orca/*)");
  check(orca.permissions.allow.includes("Bash(node scripts/orca/*)"), "orca-overlay settings.json: must allow Bash(node scripts/orca/*)");
  for (const k of [stripped, lite]) k.$comment = "";
  check(JSON.stringify(stripped) === JSON.stringify(lite), "orca-overlay/.claude/settings.json has drifted from lite/.claude/settings.json (it must equal lite's plus the Orca hook group and its permission) — re-copy lite's file and re-apply the two additions");
  // .agents/hooks.json = lite's, plus the project-template-orca-sync entry.
  const liteHooks = json("lite/.agents/hooks.json");
  const orcaHooks = json("orca-overlay/.agents/hooks.json");
  const extra = orcaHooks["project-template-orca-sync"];
  check(extra?.PostToolUse?.[0]?.matcher === "run_command" && /scripts\/hooks\/orca-sync\.mjs/.test(extra.PostToolUse[0].hooks?.[0]?.command ?? ""), "orca-overlay hooks.json: project-template-orca-sync must run scripts/hooks/orca-sync.mjs on run_command");
  const hooksStripped = { ...orcaHooks };
  delete hooksStripped["project-template-orca-sync"];
  check(JSON.stringify(hooksStripped) === JSON.stringify(liteHooks), "orca-overlay/.agents/hooks.json has drifted from lite/.agents/hooks.json (it must equal lite's plus project-template-orca-sync)");
  // The shipped default config leaves the mirror off and names no team.
  const cfg = json("orca-overlay/scripts/orca/config.json");
  check(cfg.linear?.team === "" && cfg.linear?.project === "{{PROJECT_NAME}}", "orca-overlay config.json: linear.team must ship blank and linear.project must be {{PROJECT_NAME}}");
  // v1.27.0: orca.yaml is a SEEDED file (a repo may already have one — never overwritten) whose setup
  // command comes from the package manager; the usage thresholds ship in config.json's `usage`.
  check((config.fileClasses?.seeded ?? []).includes("orca.yaml") && config.placeholders["{{PACKAGE_MANAGER}}"].files.includes("orca.yaml"), "template.config.json: orca.yaml must be seeded and listed under {{PACKAGE_MANAGER}}");
  const yaml = readFileSync(join(REPO, "orca-overlay/orca.yaml"), "utf8");
  check(/^scripts:\n {2}setup: bash scripts\/orca\/worktree-setup\.sh \{\{PACKAGE_MANAGER\}\} install$/m.test(yaml), "orca-overlay/orca.yaml: scripts.setup must run worktree-setup.sh with {{PACKAGE_MANAGER}} install");
  check(cfg.usage && typeof cfg.usage.lowPercent === "number" && typeof cfg.usage.exhaustedPercent === "number" && typeof cfg.usage.maxAgeMinutes === "number" && cfg.usage.skipWhenLow === false, "orca-overlay config.json: the `usage` section (low/exhausted %, maxAgeMinutes, skipWhenLow:false) must ship");
  // Setup instructions: register.mjs wherever a repo becomes an orca-tier repo — the bootstrap
  // (fresh install and full → orca) and the operator guide — with the remaining first-run steps.
  const boot = readFileSync(join(REPO, "bootstrap/SKILL.md"), "utf8");
  const fresh = boot.slice(boot.indexOf("## Step 11:"), boot.indexOf("## Upgrade (lite → full)"));
  const upgrade = boot.slice(boot.indexOf("## Upgrade (full → orca)"), boot.indexOf("## Adopt"));
  for (const [label, part] of [["Step 11 (fresh orca install)", fresh], ["Upgrade (full → orca)", upgrade]]) {
    check(part.includes("node scripts/orca/register.mjs") && /linear\.team/.test(part) && /sync --dry-run/.test(part) && /usage\.mjs/.test(part) && /disabled/.test(part), `bootstrap/SKILL.md ${label}: must run register.mjs and list the first-run steps (linear.team, sync --dry-run, usage.mjs, automation created disabled)`);
  }
  check(/^7\. \*\*Register the repo with Orca/m.test(upgrade), "bootstrap/SKILL.md Upgrade (full → orca): registration is an explicit numbered step");
  const guide = readFileSync(join(REPO, "orca-overlay/docs/sprints/ORCA.md"), "utf8");
  check(guide.includes("node scripts/orca/register.mjs") && !/^orca repo add /m.test(guide) && /primary branch/.test(guide) && /Browser evidence/.test(guide), "ORCA.md: setup uses register.mjs (no hand-written `orca repo add`), notes orca.yaml is read from the primary branch, and has the browser-evidence recipe");
}

// 5b. browser evidence (v1.27.0) reaches every tier and both harnesses: the brief mark, the executor
// duty, the auditor check — in the shared docs, in neutral terms (no tool is hard-wired).
{
  const read = (rel) => readFileSync(join(REPO, rel), "utf8");
  for (const t of ["lite", "full-overlay"]) check(/Browser-visible/.test(read(`${t}/docs/sprints/PROTOCOL.md`)) && /sprint-file-guide §Browser evidence/.test(read(`${t}/docs/sprints/PROTOCOL.md`)), `${t}/docs/sprints/PROTOCOL.md: must point the evidence step at the Browser-visible rule`);
  const guide = read("lite/docs/sprints/sprint-file-guide.md");
  check(/### Browser evidence/.test(guide) && /Browser-visible:/.test(guide) && /docs\/sprints\/evidence\//.test(guide) && /never a `\[reproduced\]` it did not perform/.test(guide), "sprint-file-guide.md: §Browser evidence must define the mark, the artifact location and the honesty rule");
  check(/browser tool this project or the user's own instructions name \(none named: the harness's default\)/.test(guide.replace(/\s+/g, " ")), "sprint-file-guide.md: the browser tool is the project's/user's named one, else the harness default");
  check(!/orca (tab|snapshot|screenshot|goto)/.test(guide), "the shared guide names no Orca browser command (the recipe lives in ORCA.md only)");
  for (const [rel, re] of [["full-overlay/.claude/agents/sprint-planner.md", /Browser-visible/], ["full-overlay/.agents/agents/sprint-planner.md", /Browser-visible/], ["full-overlay/.claude/agents/sprint-executor.md", /Browser-visible[\s\S]*\[reproduced\][\s\S]*never a `\[reproduced\]` you did not perform/], ["full-overlay/.agents/agents/sprint-executor.md", /Browser-visible[\s\S]*\[reproduced\][\s\S]*never a `\[reproduced\]` you did not perform/], ["lite/.claude/agents/brief-auditor.md", /Browser-visible/], ["lite/.agents/agents/brief-auditor.md", /Browser-visible/]]) {
    check(re.test(read(rel)), `${rel}: must carry the Browser-visible duty`);
    check(!/orca (tab|snapshot|screenshot|goto)/.test(read(rel)), `${rel}: must not hard-wire Orca's browser`);
  }
  // the one new reason, everywhere reasons are enumerated
  for (const rel of ["lite/scripts/sprint/cross-review.mjs", "lite/.claude/workflows/design-review.js", "full-overlay/.claude/workflows/sprint-flow.js", "full-overlay/docs/sprints/orchestration/roles-and-models.md", "full-overlay/scripts/sprint/routing.json"]) check(/quota-preempt/.test(read(rel)) && /quota-reserve/.test(read(rel)), `${rel}: must list the quota-preempt and quota-reserve reasons`);
  check(JSON.parse(read("full-overlay/scripts/sprint/routing.json")).cross_review.quota.preflight === true, "routing.json: cross_review.quota.preflight must default to true");
  const cr = JSON.parse(read("full-overlay/scripts/sprint/routing.json")).cross_review;
  check(cr.gemini_reviews === "budgeted", "routing.json: gemini_reviews ships as budgeted — sending more to Gemini is each repo's choice");
  check(cr.packet === true && cr.quota.reserve_weekly_percent?.gemini === 35, "routing.json: the packet and the 35% weekly Gemini reserve are on, as in cross-review.mjs's own defaults");
}

// 5b2. the run-and-check recipe (v1.32.0): docs/sprints/VERIFY.md ships in lite as a SEEDED, project-owned
// template (never overwritten on upgrade), marked unfilled, ending on the honesty rule, and every place that
// produces evidence points at it instead of copying it.
{
  const read = (rel) => readFileSync(join(REPO, rel), "utf8");
  check((config.fileClasses?.seeded ?? []).includes("docs/sprints/VERIFY.md"), "template.config.json: docs/sprints/VERIFY.md must be a seeded file");
  const v = read("lite/docs/sprints/VERIFY.md");
  check(/Not yet filled in/.test(v), "VERIFY.md: the shipped file must say it is not yet filled in");
  check(v.trimEnd().endsWith("Do not report that something works without the steps you ran and what you saw."), "VERIFY.md: the last line must be the rule about steps and observations");
  for (const h of ["## Install and start", "## Exercise a change", "## Healthy", "## Known-flaky checks", "## Stop"]) check(v.includes(h), `VERIFY.md: missing the "${h}" section`);
  check(!/\{\{/.test(v), "VERIFY.md: a seeded file with no placeholder entry must not contain {{…}}");
  for (const rel of ["full-overlay/.claude/agents/sprint-executor.md", "full-overlay/.agents/agents/sprint-executor.md", "lite/docs/sprints/sprint-file-guide.md", "lite/docs/sprints/PROTOCOL.md", "full-overlay/docs/sprints/PROTOCOL.md"]) check(read(rel).includes("docs/sprints/VERIFY.md"), `${rel}: must point at docs/sprints/VERIFY.md where it describes running the app`);
  check(read("lite/docs/DOC_HEALTH.md").includes("docs/sprints/VERIFY.md"), "lite/docs/DOC_HEALTH.md: must list VERIFY.md");
}

// 5c. the decider (v1.29.0): one agent definition per harness tree, the same duties in both; both workflows
// drive it the same way; the policy, the orchestration doc and the arbiter all describe the same flow.
{
  const read = (rel) => readFileSync(join(REPO, rel), "utf8");
  const claude = read("full-overlay/.claude/agents/decider.md");
  const agy = read("full-overlay/.agents/agents/decider.md");
  const resultBlock = (t) => (t.match(/```\n(\{ "class_verdict"[\s\S]*?)```/) ?? [])[1];
  check(resultBlock(claude) && resultBlock(claude) === resultBlock(agy), "decider: both harness trees specify the same result JSON for settle");
  for (const [name, text] of [["claude", claude], ["agy", agy]]) {
    for (const needle of ["decider.mjs", "settle", "upward only", "never downgrade", "single-use", "class_verdict", "confidence", "reversibility", "would_change_if", "referral", "referral_reason", "preference", "review", "When unsure whether the user would want to see it, refer it"]) check(text.replace(/\s+/g, " ").includes(needle), `decider (${name} tree): must say "${needle}"`);
    check(/never edit files, never commit/.test(text), `decider (${name} tree): is read-only`);
  }
  check(/^model: fable$/m.test(claude) && /^model: pro$/m.test(agy), "decider: strongest model in each tree (fable on Claude Code, pro on Antigravity)");
  for (const rel of ["lite/.claude/agents/arbiter.md", "lite/.agents/agents/arbiter.md"]) {
    const text = read(rel).replace(/\s+/g, " ");
    check(/Decider mode/.test(text) && /ADMISSION:/.test(text) && /Never run `admit` for a question you class Reserved/.test(text) && /unsure whether the user would want to see it, refer it/.test(text), `${rel}: classify-only decider mode, never admit a reserved question, and refer when unsure`);
  }
  const js = read("full-overlay/.claude/workflows/sprint-flow.js");
  const py = read("full-overlay/.agents/workflows/sprint_flow.py");
  for (const needle of ["DECIDER MODE: classify only", "decider.mjs", "--class taste", "--options"]) check(js.includes(needle) && py.includes(needle), `sprint-flow.js and sprint_flow.py must both carry "${needle}"`);
  for (const key of ["outcome", "settled_by", "admission", "positions", "kind", "referral_reason"]) check(new RegExp(`\\b${key}:`).test(js) && py.includes(`"${key}":`), `both workflows' decider result schemas carry "${key}"`);
  check(js.includes("excluded-(tier|risk)-") && py.includes("excluded-(tier|risk)-"), "both workflows send a tier/risk-excluded taste question back to the arbiter, not to the user");
  check(js.includes("--host claude") && py.includes("--host gemini"), "the second opinion host is each harness's own (claude / gemini)");
  const policy = read("lite/docs/DECISION_POLICY.md");
  check(/## The decider/.test(policy) && /excluded_tiers/.test(policy) && /only yours/.test(policy) && /\| arbiter \| decider \|/.test(policy.replace(/`/g, "").replace(/\s+/g, " ")), "DECISION_POLICY: the decider section, its limits as the user's call, and the `decider` decider tag");
  const orch = read("full-overlay/docs/sprints/orchestration/run-returns.md");
  check(/### The decider/.test(orch) && /decider\.mjs summary/.test(orch) && /decider\.mjs admit/.test(orch), "orchestration/run-returns.md: the decider flow and the wave-close summary");
  check(shipped("scripts/sprint/decider.mjs") && existsSync(join(REPO, "full-overlay/scripts/sprint/decider.mjs")), "decider.mjs ships in the full overlay (lite has no waves)");
}

// 6. skills: every lite skill is allowed in settings.json, has an Antigravity twin, and its
// frontmatter `name` matches its directory (Antigravity requires that). The permission
// list is what lets a skill run without a prompt; a skill added without it prompts forever.
{
  const allow = JSON.parse(readFileSync(join(REPO, "lite/.claude/settings.json"), "utf8")).permissions?.allow ?? [];
  const skillDirs = (root) => (existsSync(join(REPO, root)) ? readdirSync(join(REPO, root)).filter((n) => statSync(join(REPO, root, n)).isDirectory()) : []);
  const claudeSkills = TIERS.flatMap((t) => skillDirs(`${t}/.claude/skills`)).filter((n, i, a) => a.indexOf(n) === i);
  for (const n of claudeSkills) {
    check(allow.includes(`Skill(${n})`), `lite/.claude/settings.json: skill ${n} ships but Skill(${n}) is not in permissions.allow`);
    check(shipped(`.agents/skills/${n}/SKILL.md`), `.claude/skills/${n} has no Antigravity twin at .agents/skills/${n}/SKILL.md`);
  }
  for (const rel of [".claude/skills", ".agents/skills"]) {
    for (const n of TIERS.flatMap((t) => skillDirs(`${t}/${rel}`))) {
      const p = TIERS.map((t) => join(REPO, t, rel, n, "SKILL.md")).find(existsSync);
      const name = (readFileSync(p, "utf8").split("\n---")[0].match(/^name:\s*(\S+)/m) ?? [])[1];
      check(name === n, `${relative(REPO, p)}: frontmatter name "${name}" must equal its directory "${n}"`);
    }
  }
}

if (failed) { console.error(`test-payload-integrity:${failed} check(s) failed`); process.exit(1); }
console.log(`test-payload-integrity: all checks passed (${files.length} files)`);
