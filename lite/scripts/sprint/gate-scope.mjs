#!/usr/bin/env node
// The scoped gate. Zero-dep; ships in both tiers. gate.sh calls it; you rarely do.
//
//   gate-scope.mjs run [--sprint S-NNN]      what `gate.sh --scoped` does. Exit 0 = the scoped
//                                            checks passed, or there is nothing to run · 1 = the
//                                            scoped command failed · 3 = run the FULL gate instead
//   gate-scope.mjs record --kind full|scoped|reduced --rc N --seconds N [--sprint S-NNN]
//                                            gate.sh's exit hook: stamp the run's duration, and
//                                            remember a passing unscoped run (see gate-scope/record.mjs)
//   gate-scope.mjs mark --kind full --root <worktree>
//                                            record a passing unscoped gate for a CLEAN worktree's tree
//                                            (merge-sprint.sh land, after running the gate itself)
//   gate-scope.mjs landing-check --rev <rev> exit 0 and print `not-required` (no scoped command is
//                                            configured) or `recorded`; exit 4 and print `missing`
//   gate-scope.mjs implicate --base <ref> --branch <ref> --output <file>
//                                            which sprints' files a gate failure names
//   gate-scope.mjs configure --command "<cmd with {files}>" [--include g,g] [--ignore g,g] [--always-full g,g]
//   gate-scope.mjs suggest [--root <repo>] [--json] [--apply [--runner <name>] | --decline]
//                                            look at the repo's test runner (pytest, vitest, jest, go test,
//                                            cargo test) and print the scoped command it would use; --apply
//                                            writes it (what `configure` does), --decline records that the
//                                            owner said no, so an upgrade does not ask again. With more than
//                                            one runner found, --apply needs --runner <name> to pick one.
//                                            Exit 0 for a read; 1 when --apply has nothing to apply
//
// Config: scripts/sprint/gate.json (next to this script; --config overrides). Without a scoped
// `command`, `run` always exits 3 — `gate.sh --scoped` is then exactly `gate.sh`. A broken
// config also exits 3 (full gate) and, at landing, requires the record: never the loose side.
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isScoped, loadConfig, markOfferDeclined, offerWasDeclined, writeConfig } from "./gate-scope/config.mjs";
import { hasRecord, implicate, treeOf, workingTreeId, writeRecord } from "./gate-scope/record.mjs";
import { changedFiles, decide, sprintInfo } from "./gate-scope/select.mjs";
import { suggest } from "./gate-scope/suggest.mjs";
import { git } from "./quality/changes.mjs";
import { currentSprintId } from "./timings/store.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FALL_THROUGH = 3;

const SWITCHES = new Set(["json", "apply", "decline"]); // flags that take no value

function parse(argv) {
  const flags = {};
  const args = [...argv];
  while (args.length) {
    const a = args.shift();
    if (!a.startsWith("--")) continue;
    const name = a.slice(2);
    flags[name] = SWITCHES.has(name) ? true : args.shift();
  }
  return flags;
}

const toplevel = () => git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim();
const configPath = (flags) => flags.config ?? join(HERE, "gate.json");
const quote = (path) => `'${path.replaceAll("'", "'\\''")}'`;
const list = (csv) => csv.split(",").map((s) => s.trim()).filter(Boolean);

function load(flags) {
  try {
    return loadConfig(configPath(flags));
  } catch (e) {
    console.log(`gate: scoped — gate.json is unreadable (${e.message}); running the full gate`);
    return null;
  }
}

function runCommand(cfg, files, root) {
  const command = cfg.command.replaceAll("{files}", files.map(quote).join(" "));
  console.log(`gate: scoped — ${files.length} changed file(s): ${cfg.command}`);
  const result = spawnSync("bash", ["-c", command], { cwd: root, stdio: "inherit" });
  if (result.status === 0) {
    console.log(`gate: scoped checks passed (${files.length} file(s)) — NOT a full gate pass; the full gate runs at landing`);
    return 0;
  }
  console.log(`gate: scoped command failed (exit ${result.status ?? "signal"})`);
  return 1;
}

function run(flags) {
  const cfg = load(flags);
  if (!cfg) return FALL_THROUGH;
  const root = toplevel();
  const sprint = isScoped(cfg) ? sprintInfo(root, flags.sprint ?? currentSprintId(root)) : null;
  const decision = decide(cfg, isScoped(cfg) ? changedFiles(root) : [], sprint);
  if (decision.mode === "full") {
    if (isScoped(cfg)) console.log(`gate: scoped — ${decision.reason}; running the full gate`);
    return FALL_THROUGH;
  }
  if (decision.mode === "nothing") {
    console.log(`gate: scoped — ${decision.reason}; nothing to run`);
    return 0;
  }
  return runCommand(cfg, decision.files, root);
}

function record(flags) {
  const root = toplevel();
  const id = flags.sprint ?? currentSprintId(root);
  if (id) spawnSync("node", [join(HERE, "timings.mjs"), "gate", id, "--kind", flags.kind, "--seconds", flags.seconds, "--rc", flags.rc], { cwd: root, stdio: "ignore" });
  const cfg = load(flags);
  const optedIn = !cfg || isScoped(cfg); // an unreadable config counts as opted in, as at landing
  const unscoped = ["full", "reduced"].includes(flags.kind);
  if (unscoped && Number(flags.rc) === 0 && optedIn) writeRecord(root, workingTreeId(root), flags.kind);
  return 0;
}

function recorded(flags) {
  const root = flags.root ?? toplevel();
  return hasRecord(root, treeOf(root, flags.rev));
}

// Only a project that opted in is held to the record; a broken config counts as opted in.
function landingCheck(flags) {
  let cfg = null;
  try {
    cfg = loadConfig(configPath(flags));
  } catch {
    cfg = { command: "unreadable" };
  }
  const status = !isScoped(cfg) ? "not-required" : recorded(flags) ? "recorded" : "missing";
  console.log(status);
  return status === "missing" ? 4 : 0;
}

function mark(flags) {
  const root = flags.root ?? toplevel();
  writeRecord(root, workingTreeId(root), flags.kind ?? "full");
  return 0;
}

function implicateCommand(flags) {
  const root = flags.root ?? toplevel();
  const hits = implicate(root, flags.base, flags.branch, readFileSync(flags.output, "utf8"));
  for (const h of hits) console.log(`implicated: ${h.id} (${h.files.slice(0, 5).join(", ")}${h.files.length > 5 ? ", …" : ""})`);
  if (hits.length === 0) console.log("implicated: cannot tell — no sprint's files appear in the failure output; split the roster to find it");
  return 0;
}

function configure(flags) {
  if (!flags.command) throw new Error("configure needs --command");
  if (!flags.command.includes("{files}")) console.error("note: the command has no {files} placeholder — it will run unchanged against the whole project whenever the changed set is runnable");
  const patch = { command: flags.command };
  if (flags.include) patch.include = list(flags.include);
  if (flags.ignore) patch.ignore = list(flags.ignore);
  if (flags["always-full"]) patch.alwaysFull = list(flags["always-full"]);
  writeConfig(configPath(flags), patch);
  console.log(`gate: scoped command set in ${configPath(flags)}`);
  return 0;
}

// What the scoped gate would be for this repo, and whether to offer it at all.
//   already-set  a command is configured          declined  the owner said no once
//   proposal     one runner found (command, include, note)    multiple / none  nothing to apply
function suggestCommand(flags) {
  const root = flags.root ?? toplevel();
  const path = configPath(flags);
  let offer;
  if (loadConfig(path).command.trim() !== "") offer = { status: "already-set" };
  else if (offerWasDeclined(path) && !flags.apply) offer = { status: "declined", note: "the owner declined this once; do not offer it again unless asked" };
  else offer = suggest(root);

  if (flags.decline) {
    markOfferDeclined(path);
    console.log("gate: scoped gate offer recorded as declined — it will not be offered again");
    return 0;
  }
  if (flags.apply) {
    const pick = offer.status === "proposal" ? offer : offer.status === "multiple" ? offer.candidates.find((c) => c.runner === flags.runner) : null;
    if (!pick) {
      console.error(`gate: nothing to apply (${offer.status}${offer.status === "multiple" ? ` — pass --runner <${offer.candidates.map((c) => c.runner).join(" | ")}>` : offer.note ? ` — ${offer.note}` : ""})`);
      return 1;
    }
    writeConfig(path, { command: pick.command, include: pick.include });
    console.log(`gate: scoped command set in ${path} — ${pick.runner}: ${pick.command}`);
    return 0;
  }
  if (flags.json) console.log(JSON.stringify(offer, null, 2));
  else if (offer.status === "proposal") {
    console.log(`scoped gate for ${offer.runner} (${offer.evidence}):\n  command: ${offer.command}\n  include: ${offer.include.join(", ")}\n  ${offer.note}\napply with: node scripts/sprint/gate-scope.mjs suggest --apply`);
  } else console.log(`scoped gate: ${offer.status}${offer.candidates ? ` (${offer.candidates.map((c) => c.runner).join(", ")})` : ""}${offer.note ? ` — ${offer.note}` : ""}`);
  return 0;
}

const COMMANDS = { run, record, mark, "landing-check": landingCheck, implicate: implicateCommand, configure, suggest: suggestCommand };

function main() {
  const [cmd, ...argv] = process.argv.slice(2);
  const handler = COMMANDS[cmd];
  if (!handler) {
    console.error("usage: gate-scope.mjs run|record|mark|landing-check|implicate|configure … (see the header)");
    process.exit(1);
  }
  try {
    process.exit(handler(parse(argv)));
  } catch (e) {
    // run: a crash must never make the gate cheaper — fall back to the full gate.
    // landing-check: an unanswerable question is "missing". The rest fail open.
    console.error(`gate-scope: ${cmd} — ${e.message}`);
    process.exit({ run: FALL_THROUGH, "landing-check": 4, configure: 1 }[cmd] ?? 0);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main();
