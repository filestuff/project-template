#!/usr/bin/env node
// PreToolUse guard — the rules that used to be prose in agent definitions, enforced by the
// harness. Wired in .claude/settings.json (Claude Code) and .agents/hooks.json
// (Antigravity) for shell commands, file-editing tools, and structured completion
// (StructuredOutput / finish); it fires for the main session AND for every subagent
// (including agents spawned by workflow scripts). Zero-dependency.
//
//   main-guard       (both tiers)  Bash: force-pushing or deleting the main branch.
//   quality-guard    (both tiers)  Subagents only: `git commit --no-verify` (it skips the git
//                                  pre-commit shape-limit check), `install-git-hooks.sh
//                                  --uninstall`, and edits to scripts/sprint/quality.json,
//                                  scripts/sprint/quality/ or scripts/sprint/gate.json (what the
//                                  scoped gate may skip) — loosening a limit is the user's
//                                  decision (docs/DECISION_POLICY.md, "weakening a check").
//   claim-guard      (full tier)   Edit/Write/NotebookEdit/MultiEdit inside a sprint
//                                  worktree: only paths the sprint's `touches:` claims
//                                  (plus its own sprint file and evidence directory, and
//                                  docs/sprints/VERIFY.md, the run-and-check recipe).
//   lifecycle-guard  (full tier)   Bash, subagents only: the lifecycle scripts, `claims.mjs add`,
//                                  the mutating subcommands of the wave driver (`wave.mjs`; only
//                                  `status`, `--help` and anything with `--dry-run` are free) and
//                                  any `git push` belong to the orchestrator.
//   done-gate        (full tier)   StructuredOutput from a `sprint-executor` claiming DONE:
//                                  its Completion Log must pass close-check.mjs and its
//                                  worktree must be committed. The gate HOLDS: a failing DONE
//                                  is refused every time, never let through after N tries.
//                                  After 3 refusals the reason changes to "return BLOCKED
//                                  with the failures as the question" — the way out of the
//                                  loop is a different status, not a weaker gate. A `stage:
//                                  "execute"` DONE is linted with --awaiting-doc-sync (the
//                                  run's doc-sync pass has not happened yet); every other
//                                  DONE with the full lint. `manual-unconfirmed` is the one
//                                  failure not held: Manual criteria are the user's to
//                                  confirm at close, and `land` still refuses until they are.
//
// "Full tier" means scripts/sprint/claims.mjs exists in the repo; without it claim-guard,
// lifecycle-guard and done-gate have no opinion, so one settings.json serves both tiers.
//
// A guard is EARLY FEEDBACK, not the guarantee: a shell redirect can write a file no
// Edit hook sees, and command parsing is best-effort. The guarantee for claims is the
// diff-versus-claims check in `merge-sprint.sh land`. For the same reason this script
// FAILS OPEN — any internal error allows the action and prints a warning; it must never
// be the reason work stops.
//
// Input: the hook JSON on stdin. Output: a `permissionDecision: "deny"` JSON on stdout
// (exit 0), or exit 2 with the reason on stderr for the done-gate; silence = no opinion.
// Emergency off-switch: SPRINT_GUARD=off in the environment.
//
// Every deny is also recorded, one JSON line, in .claude/sprint-orchestration/guard-blocks.jsonl
// (gitignored runtime scratch, beside events.jsonl): when, which rule, which tool, a short
// target, and the agent / sprint / wave when the input says. An unattended executor that keeps
// hitting a rule would otherwise leave no trace. `scripts/sprint/guard-blocks.mjs` reads it.
// Recording never changes a decision: any error in it is swallowed.
import { readFileSync, existsSync, readdirSync, mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { join, basename, relative, isAbsolute } from "node:path";
import { execFileSync } from "node:child_process";

const MAIN = process.env.SPRINT_MAIN_BRANCH || "main";
const DONE_GATE_FIX_REFUSALS = 3; // refusals that say "fix the record"; later ones say "return BLOCKED"
// close-check failures an executor cannot clear itself (the user confirms Manual criteria at close).
const DONE_GATE_NOT_HELD = new Set(["manual-unconfirmed"]);

let isAntigravity = false;
let current = null; // { input, projectDir } of the call being judged, for the block log

// ---------------------------------------------------------------- block log
const TARGET_MAX = 100;
function logTarget(input, projectDir) {
  const ti = input.tool_input ?? {};
  const command = ti.command ?? ti.CommandLine;
  if (typeof command === "string") {
    // The head only, and never a leading `VAR=value` (it may be a credential).
    return command.trim().replace(/^(?:[A-Za-z_]\w*=\S*\s+)+/, "").replace(/\s+/g, " ").slice(0, TARGET_MAX);
  }
  const path = ti.file_path ?? ti.notebook_path ?? ti.Path ?? ti.path;
  if (typeof path !== "string") return "";
  const p = norm(path);
  const wt = p.match(/\/\.claude\/worktrees\/[^/]+\/(.+)$/); // inside a worktree: the repo-relative part
  const rel = wt ? wt[1] : isAbsolute(p) ? norm(relative(projectDir, p)) : p;
  return rel.slice(0, TARGET_MAX);
}
function recordBlock(reason) {
  try {
    if (!current) return;
    const { input, projectDir } = current;
    const dir = join(projectDir, ".claude/sprint-orchestration");
    mkdirSync(dir, { recursive: true });
    const ignore = join(dir, ".gitignore");
    if (!existsSync(ignore)) writeFileSync(ignore, "*\n");
    const where = `${norm(input.cwd ?? "")} ${norm(input.tool_input?.file_path ?? input.tool_input?.Path ?? "")}`;
    const wt = where.match(/\/\.claude\/worktrees\/([^/\s]+)/)?.[1] ?? "";
    const line = {
      ts: new Date().toISOString(),
      rule: (String(reason).match(/^([A-Z]+-GUARD)/) ?? [])[1] ?? "UNKNOWN-GUARD",
      tool: String(input.tool_name ?? ""),
      target: logTarget(input, projectDir),
      agent_id: input.agent_id ?? null,
      agent_type: input.agent_type ?? null,
      sprint: wt.match(/^(S-\d+)(?:-|$)/)?.[1] ?? null,
      wave: wt.match(/^train-(W-.+)$/)?.[1] ?? wt.match(/^wave-(W-.+)-plan$/)?.[1] ?? null,
    };
    appendFileSync(join(dir, "guard-blocks.jsonl"), `${JSON.stringify(line)}\n`);
  } catch {
    /* a missing log line is never a reason to change what the guard decided */
  }
}

function deny(reason) {
  recordBlock(reason);
  if (isAntigravity) {
    process.stdout.write(JSON.stringify({ decision: "deny", reason }));
  } else {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }));
  }
  process.exit(0);
}
const norm = (p) => String(p).replace(/\\/g, "/");

// ---------------------------------------------------------------- frontmatter (touches, wave)
function frontmatter(file) {
  const lines = readFileSync(file, "utf8").split("\n");
  if (lines[0] !== "---") return {};
  const out = {};
  for (let i = 1; i < lines.length && lines[i] !== "---"; i++) {
    const m = lines[i].match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!m) continue;
    const [, key, raw] = m;
    const v = raw.replace(/\s#.*$/, "").trim();
    if (v.startsWith("[")) {
      out[key] = v.replace(/^\[|\]$/g, "").split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
    } else if (v === "") {
      const items = [];
      while (i + 1 < lines.length && /^\s+-\s+/.test(lines[i + 1])) items.push(lines[++i].replace(/^\s+-\s+/, "").replace(/\s#.*$/, "").trim().replace(/^["']|["']$/g, ""));
      out[key] = items;
    } else out[key] = v.replace(/^["']|["']$/g, "");
  }
  return out;
}
const sprintFilesIn = (dir, id) => (existsSync(dir) ? readdirSync(dir).filter((f) => (id ? f.startsWith(`${id}-`) : /^S-\d+-/.test(f)) && f.endsWith(".md")).map((f) => join(dir, f)) : []);

// ---------------------------------------------------------------- claim matching
function loadTokens(root) {
  try {
    return JSON.parse(readFileSync(join(root, "scripts/sprint/claims-tokens.json"), "utf8")).tokens ?? {};
  } catch {
    return {};
  }
}
// Same grammar as claims.mjs: exact path | `dir/**` prefix | token expanding to those.
function covered(rel, claims, tokens) {
  for (const claim of claims) {
    for (const pattern of tokens[claim] ?? [claim]) {
      if (pattern.endsWith("/**") ? rel.startsWith(pattern.slice(0, -2)) : rel === pattern) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------- claim-guard
function claimGuard(input) {
  const target = input.tool_input?.file_path ?? input.tool_input?.notebook_path ?? input.tool_input?.Path ?? input.tool_input?.path;
  if (typeof target !== "string") return;
  const m = norm(target).match(/^(.*)\/\.claude\/worktrees\/([^/]+)\/(.+)$/);
  if (!m) return; // not inside a worktree — no opinion
  const [, root, wt, rel] = m;
  if (!existsSync(join(root, "scripts/sprint/claims.mjs"))) return; // lite tier
  const isSubagent = Boolean(input.agent_id);

  // The wave's planning worktree: planners edit sprint files there and nothing else.
  if (/^wave-W-.+-plan$/.test(wt)) {
    if (/^docs\/sprints\/backlog\/S-\d+-[^/]+\.md$/.test(rel)) return;
    deny(`CLAIM-GUARD: ${rel} — the wave planning worktree holds sprint files only (docs/sprints/backlog/S-NNN-*.md). Planners never edit code or generated docs; record what you found in your sprint file's PLAN NOTES instead.`);
  }

  let ids;
  const single = wt.match(/^(S-\d+)(-|$)/);
  const train = wt.match(/^train-(W-.+)$/);
  if (single) ids = [single[1]];
  else if (train) {
    // A train worktree carries every started member of the wave; main's ledger says which.
    ids = sprintFilesIn(join(root, "docs/sprints/in-progress")).filter((f) => frontmatter(f).wave === train[1]).map((f) => basename(f).match(/^S-\d+/)[0]);
  } else return; // a worktree this workflow does not manage — no opinion
  if (ids.length === 0) return;

  // Always exempt: the project's run-and-check recipe, which any sprint that runs the app may correct.
  if (rel === "docs/sprints/VERIFY.md") return;
  // Always the sprint's own: its file and its evidence directory.
  for (const id of ids) {
    if (new RegExp(`^docs/sprints/in-progress/${id}-[^/]+\\.md$`).test(rel)) return;
    if (rel.startsWith(`docs/sprints/evidence/${id}/`)) return;
  }

  // Claims: main's copy is the ledger (`claims.mjs add` writes it first); the branch copy
  // may be newer or older by one mirror step, so honour the union of both.
  const claims = new Set();
  let found = false;
  for (const id of ids) {
    for (const base of [root, join(root, ".claude/worktrees", wt)]) {
      for (const f of sprintFilesIn(join(base, "docs/sprints/in-progress"), id)) {
        found = true;
        for (const t of frontmatter(f).touches ?? []) claims.add(t);
      }
    }
  }
  if (!found || claims.size === 0) return; // no manifest to enforce — the sprint runs unclaimed
  if (covered(rel, [...claims], loadTokens(root))) return;

  const who = ids.length === 1 ? `${ids[0]}'s` : `this train's (${ids.join(", ")})`;
  deny(
    isSubagent
      ? `CLAIM-GUARD: ${rel} is outside ${who} touches:. Do not edit it, and do not work around this with a shell command — another sprint may hold that file. Stop and return NEEDS_CLAIM naming this path; the orchestrator grants claims.`
      : `CLAIM-GUARD: ${rel} is outside ${who} touches:. Claim it first — \`node scripts/sprint/claims.mjs add ${ids[0]} ${rel}\` checks that no other in-flight sprint holds it — then mirror the addition in the branch copy of the sprint file and retry.`,
  );
}

// ---------------------------------------------------------------- shell parsing (best-effort)
// Split a command line into simple commands on && || ; | & and newlines, outside quotes.
// Command substitutions are returned as extra commands so a guard sees inside them.
function simpleCommands(cmd, depth = 0) {
  const out = [];
  let cur = "";
  let quote = null;
  const push = () => {
    if (cur.trim()) out.push(cur.trim());
    cur = "";
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote) {
      if (c === "\\" && quote === '"' && i + 1 < cmd.length) cur += c + cmd[++i];
      else {
        if (c === quote) quote = null;
        cur += c;
      }
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      cur += c;
    } else if (c === "\\" && i + 1 < cmd.length) cur += c + cmd[++i];
    else if (c === "\n" || c === ";" || c === "|" || c === "&") {
      push();
      if ((c === "|" || c === "&") && cmd[i + 1] === c) i++;
    } else cur += c;
  }
  push();
  if (depth < 3) {
    for (const m of cmd.matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)) out.push(...simpleCommands(m[1] ?? m[2], depth + 1));
  }
  return out;
}
function words(simple) {
  const out = [];
  let cur = "";
  let has = false;
  let quote = null;
  for (let i = 0; i < simple.length; i++) {
    const c = simple[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < simple.length) cur += simple[++i];
      else cur += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      has = true;
    } else if (c === "\\" && i + 1 < simple.length) {
      cur += simple[++i];
      has = true;
    } else if (/\s/.test(c)) {
      if (has || cur) out.push(cur);
      cur = "";
      has = false;
    } else cur += c;
  }
  if (has || cur) out.push(cur);
  return out;
}
// Drop leading env assignments and transparent wrappers; unwrap `bash -c '<script>'`.
function effective(simple, depth = 0) {
  let w = words(simple);
  for (;;) {
    while (w.length && /^[A-Za-z_]\w*=/.test(w[0])) w = w.slice(1);
    const head = basename(w[0] ?? "");
    if (["sudo", "command", "builtin", "nohup", "time", "nice", "exec", "env"].includes(head)) w = w.slice(1);
    else if (head === "timeout") w = w.slice(2);
    else break;
  }
  const head = basename(w[0] ?? "");
  if (["bash", "sh", "zsh", "dash"].includes(head) && depth < 3) {
    const c = w.indexOf("-c");
    if (c !== -1 && w[c + 1]) return simpleCommands(w[c + 1]).flatMap((s) => effective(s, depth + 1));
    if (w[1] && !w[1].startsWith("-")) return [w.slice(1)]; // `bash scripts/x.sh args`
  }
  return w.length ? [w] : [];
}
// For a `git …` word list: { sub, args, dir } with global options peeled off.
function gitCall(w) {
  if (basename(w[0] ?? "") !== "git") return null;
  let i = 1;
  let dir = null;
  while (i < w.length && w[i].startsWith("-")) {
    if (w[i] === "-C") {
      dir = w[i + 1];
      i += 2;
    } else if (w[i] === "-c" || w[i] === "--git-dir" || w[i] === "--work-tree" || w[i] === "--namespace") i += 2;
    else i++;
  }
  return { sub: w[i], args: w.slice(i + 1), dir };
}
function currentBranch(dir) {
  try {
    return execFileSync("git", [...(dir ? ["-C", dir] : []), "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- quality-guard
const QUALITY_FILES = /(^|\/)scripts\/sprint\/(quality(\.json|\/)|gate\.json$)/;

function qualityBashGuard(w, git) {
  if (git && git.sub === "commit" && git.args.some((a) => a === "--no-verify" || (/^-[a-zA-Z]+$/.test(a) && a.includes("n")))) {
    deny("QUALITY-GUARD: `git commit --no-verify` skips the pre-commit shape-limit check (scripts/sprint/quality-check.mjs) and the commit gate. Fix what the check reports — the shape of the code, never the thresholds — and commit normally. If the check itself is wrong, return BLOCKED with that as the question.");
  }
  const at = ["bash", "sh"].includes(basename(w[0] ?? "")) ? 1 : 0;
  if (/(^|\/)install-git-hooks\.sh$/.test(norm(w[at] ?? "")) && w.includes("--uninstall")) {
    deny("QUALITY-GUARD: removing the git pre-commit hook weakens a check, which is the user's decision (docs/DECISION_POLICY.md). Leave it installed; if the hook is wrong, return BLOCKED with that as the question.");
  }
}

function qualityEditGuard(input) {
  if (!input.agent_id) return; // the main session is the user's own
  const target = input.tool_input?.file_path ?? input.tool_input?.notebook_path ?? input.tool_input?.Path ?? input.tool_input?.path;
  if (typeof target !== "string" || !QUALITY_FILES.test(norm(target))) return;
  deny("QUALITY-GUARD: scripts/sprint/quality.json and scripts/sprint/quality/ set the shape limits, and scripts/sprint/gate.json sets what the scoped gate may skip. Loosening either is the user's decision (docs/DECISION_POLICY.md, weakening a check) — fix the code instead, or return BLOCKED with the question.");
}

// ---------------------------------------------------------------- Bash guards
const LIFECYCLE = /(^|\/)scripts\/sprint\/(start|unstart|merge-sprint|lock|reserve-wave|push-main|assemble-train|ledger-push)\.sh$/;

function bashGuard(input, projectDir) {
  const command = input.tool_input?.command ?? input.tool_input?.CommandLine;
  if (typeof command !== "string" || !command.trim()) return;
  const isSubagent = Boolean(input.agent_id) || process.env.SPRINT_SUBAGENT === "1";
  const fullTier = existsSync(join(projectDir, "scripts/sprint/claims.mjs"));

  for (const simple of simpleCommands(command)) {
    for (const w of effective(simple)) {
      const git = gitCall(w);

      // main-guard — force-pushing or deleting the main branch, from anyone.
      if (git && git.sub === "push") {
        const flags = [];
        const positional = [];
        for (let k = 0; k < git.args.length; k++) {
          const a = git.args[k];
          if (!a.startsWith("-")) positional.push(a);
          else {
            flags.push(a);
            if (["-o", "--push-option", "--repo", "--receive-pack", "--exec"].includes(a)) k++; // takes a value
          }
        }
        const refspecs = positional.slice(1); // [remote, refspec…]
        const dst = (r) => r.replace(/^\+/, "").split(":").pop().replace(/^refs\/heads\//, "");
        const force = flags.some((f) => f === "--force" || f.startsWith("--force-with-lease") || f === "--force-if-includes" || (/^-[a-zA-Z]+$/.test(f) && f.includes("f"))) || refspecs.some((r) => r.startsWith("+"));
        const everything = flags.includes("--all") || flags.includes("--mirror");
        const deletesMain = (flags.includes("--delete") || flags.includes("-d")) ? refspecs.some((r) => dst(r) === MAIN) : refspecs.some((r) => r.startsWith(":") && dst(r) === MAIN);
        const targetsMain = refspecs.length ? refspecs.some((r) => dst(r) === MAIN) : currentBranch(git.dir) === MAIN;
        if (deletesMain) deny(`MAIN-GUARD: this deletes the remote ${MAIN} branch. Not allowed from a session — if it is truly intended, the user must run it themselves.`);
        if (force && (targetsMain || everything)) {
          deny(`MAIN-GUARD: force-pushing ${MAIN} rewrites shared history — every clone, the sprint ledger and (for a template repo) every downstream manifest pin its commits. Not allowed from a session. Fix forward with a new commit; if a rewrite is truly intended, the user must run it themselves.`);
        }
      }

      // quality-guard — a subagent may not bypass or remove the shape-limit hook.
      if (isSubagent) qualityBashGuard(w, git);

      // lifecycle-guard — the orchestrator owns every mutation of main.
      if (isSubagent && fullTier) {
        // Only when the script is what RUNS — `cat scripts/sprint/start.sh` is just reading.
        const at = ["source", "."].includes(w[0]) ? 1 : 0;
        const script = LIFECYCLE.test(norm(w[at] ?? "")) ? w[at] : null;
        if (script) {
          const name = basename(script);
          const readOnly = name === "lock.sh" && w[at + 1] === "status";
          if (!readOnly) deny(`LIFECYCLE-GUARD: ${name} mutates main and belongs to the orchestrator. Do not run it. Return your status instead (DONE / BLOCKED / NEEDS_CLAIM / PLAN_GAP) and let the orchestrator act.`);
        }
        const claims = [0, 1].find((k) => /(^|\/)scripts\/sprint\/claims\.mjs$/.test(norm(w[k] ?? "")) && (k === 0 || basename(w[0]) === "node"));
        if (claims !== undefined && w[claims + 1] === "add") deny("LIFECYCLE-GUARD: `claims.mjs add` is a locked commit on main and belongs to the orchestrator. Return NEEDS_CLAIM with the path instead.");
        // The wave driver sequences those scripts, so it is as much the orchestrator's as they are.
        // Free: `status` (read-only), `--help`, and any subcommand with `--dry-run` (changes nothing).
        // Anything else — including a subcommand this guard has never heard of — is refused.
        const wave = w.findIndex((x, k) => k <= 3 && /(^|\/)scripts\/sprint\/wave\.mjs$/.test(norm(x ?? "")) && (k === 0 || basename(w[0]) === "node"));
        if (wave !== -1) {
          const sub = w[wave + 1];
          const free = sub === undefined || sub === "status" || sub === "--help" || sub === "-h" || w.slice(wave + 1).includes("--dry-run");
          if (!free) deny(`LIFECYCLE-GUARD: \`wave.mjs ${sub}\` runs the lifecycle scripts, which mutate main, and belongs to the orchestrator. Do not run it. Return your status instead (DONE / BLOCKED / NEEDS_CLAIM / PLAN_GAP) and let the orchestrator act. (\`wave.mjs status\` and \`--dry-run\` are free.)`);
        }
        if (git && git.sub === "push") deny("LIFECYCLE-GUARD: subagents never push — pushes are settled by the orchestrator at the wave's checkpoints (push-main.sh). Commit on your branch and return your status.");
      }
    }
  }
}

// ---------------------------------------------------------------- done-gate
function refuseDone(id, why, input, projectDir) {
  // The count only chooses the wording; it never lets a failing DONE through. If it cannot
  // be kept, the refusal still stands.
  const stateDir = join(projectDir, ".claude/sprint-orchestration/.done-gate");
  const stateFile = join(stateDir, String(input.agent_id ?? input.conversationId ?? "main").replace(/[^\w-]/g, "_"));
  let refusals = 0;
  try {
    refusals = Number(readFileSync(stateFile, "utf8")) || 0;
  } catch {
    /* first refusal */
  }
  refusals++;
  try {
    mkdirSync(stateDir, { recursive: true });
    const ignore = join(projectDir, ".claude/sprint-orchestration/.gitignore");
    if (!existsSync(ignore)) writeFileSync(ignore, "*\n");
    writeFileSync(stateFile, String(refusals));
  } catch {
    /* uncounted — refuse anyway */
  }
  const next =
    refusals <= DONE_GATE_FIX_REFUSALS
      ? "then return DONE again. If a row or criterion genuinely cannot be settled by you, do not return DONE: return BLOCKED with that as the question."
      : `You have been refused ${refusals} times. Do NOT return DONE again — it will be refused every time while the record fails. ` +
        "Return BLOCKED now, with the failing rules above as the question (or ESCALATE if the fix is beyond you); the run's arbiter or the orchestrator takes it from there.";
  const message = `DONE-GATE (refusal ${refusals}): ${id} is not DONE — ${why}\n${next}`;
  if (isAntigravity) {
    process.stdout.write(JSON.stringify({ decision: "deny", reason: message }));
    process.exit(0);
  }
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

// Phase timing (scripts/sprint/timings.mjs): an accepted DONE is the end of an executor stage,
// the one moment a script — not the agent — can truthfully stamp it. Never refuses or delays a DONE.
const STAGE_MARKS = new Set(["execute", "close", "fix"]);
function stampStage(projectDir, id, stage, cwd) {
  const script = join(projectDir, "scripts/sprint/timings.mjs");
  if (!(STAGE_MARKS.has(stage) && existsSync(script))) return;
  try {
    execFileSync("node", [script, "stamp", id, stage], { cwd, timeout: 5000, stdio: "ignore" });
  } catch {
    /* a missing stamp is a missing number, never a failed sprint */
  }
}

function doneGate(input, projectDir) {
  const rawOut = input.tool_input ?? {};
  const out = rawOut.status ? rawOut : rawOut.result && typeof rawOut.result === "object" ? rawOut.result : rawOut;
  if (!isAntigravity && input.agent_type !== "sprint-executor") return;
  if (isAntigravity && !("worktree" in out) && !("sprint" in out) && input.agent_type !== "sprint-executor") return;
  if (out.status !== "DONE") return;
  if (!existsSync(join(projectDir, "scripts/sprint/claims.mjs"))) return;
  if (typeof out.worktree !== "string" || !out.worktree) refuseDone(out.sprint ?? "this sprint", "the structured output has no `worktree` path.", input, projectDir);
  const wt = out.worktree;
  const id = typeof out.sprint === "string" && /^S-\d+$/.test(out.sprint) ? out.sprint : (basename(norm(wt)).match(/^S-\d+/) ?? [])[0];
  if (!id) refuseDone("this sprint", "the structured output has no S-NNN `sprint` id.", input, projectDir);
  const files = sprintFilesIn(join(wt, "docs/sprints/in-progress"), id);
  // A record the gate cannot find is not a record it can wave through.
  if (files.length !== 1) refuseDone(id, `found ${files.length} files matching ${join(wt, "docs/sprints/in-progress", `${id}-*.md`)} — report the worktree you actually worked in, with exactly one sprint file.`, input, projectDir);

  const awaiting = out.stage === "execute";
  const problems = [];
  let report = null;
  try {
    const stdout = execFileSync("node", [join(projectDir, "scripts/sprint/close-check.mjs"), files[0], "--json", ...(awaiting ? ["--awaiting-doc-sync"] : [])], { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] });
    report = JSON.parse(stdout);
  } catch (e) {
    if (e.status === 5) {
      try {
        report = JSON.parse(String(e.stdout ?? ""));
      } catch {
        report = null;
      }
      if (!report) problems.push("close-check failed and its report could not be read — run it yourself and fix what it lists.");
    } else if (e.status === 1) problems.push(`close-check cannot read the record: ${String(e.stderr ?? "").trim().slice(0, 300)}`);
    else return; // the lint itself broke (timeout, crash) — not the executor's problem; land's lint still runs
  }
  for (const f of report?.failures ?? []) if (!DONE_GATE_NOT_HELD.has(f.rule)) problems.push(`FAIL ${f.rule} L${f.line}: ${f.text}`);
  try {
    const dirty = execFileSync("git", ["-C", wt, "status", "--porcelain", "--untracked-files=no"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (dirty) problems.push(`uncommitted changes in the worktree:\n${dirty.split("\n").slice(0, 10).join("\n")}`);
  } catch {
    /* not a git worktree we can read — skip this half */
  }
  if (problems.length === 0) return stampStage(projectDir, id, out.stage, wt);
  refuseDone(
    id,
    `its record would be refused at land${awaiting ? " (linted with --awaiting-doc-sync: the doc-sync rows may stay unchecked until the run hands you their outcomes)" : ""}:\n` +
      `${problems.slice(0, 15).join("\n")}\n` +
      `Fix the Completion Log in ${files[0]} per docs/sprints/SPRINT_TEMPLATE.md, commit (\`${id}: completion log\`),`,
    input,
    projectDir,
  );
}

// ---------------------------------------------------------------- main
if (process.env.SPRINT_GUARD === "off") process.exit(0);
try {
  const raw = JSON.parse(readFileSync(0, "utf8"));
  isAntigravity = Boolean(raw.toolCall);
  const input = isAntigravity
    ? {
        ...raw,
        tool_name: raw.toolCall.name,
        tool_input: raw.toolCall.args ?? {},
      }
    : raw;
  const projectDir = process.env.CLAUDE_PROJECT_DIR || (Array.isArray(raw.workspacePaths) && raw.workspacePaths[0]) || input.cwd || process.cwd();
  const tool = input.tool_name;
  current = { input, projectDir };
  if (tool === "Bash" || tool === "run_command") bashGuard(input, projectDir);
  else if (tool === "StructuredOutput" || tool === "finish") doneGate(input, projectDir);
  else if (["Edit", "Write", "NotebookEdit", "MultiEdit", "edit_file", "write_file"].includes(tool)) {
    qualityEditGuard(input);
    claimGuard(input);
  }
} catch (e) {
  process.stderr.write(`guard.mjs: internal error, allowing the action (${e.message})\n`);
}
process.exit(0);
