#!/usr/bin/env node
// scripts/orca/register.mjs: one-command, idempotent registration of the repo with Orca —
// `orca repo add` when `orca repo list` lacks the PRIMARY checkout, then "show external
// worktrees" so the workflow's own sprint worktrees appear in Orca's sidebar. Driven against
// the fake `orca` (tests/fake-orca.mjs): the writes it issues, what it skips, --check and
// --dry-run writing nothing, the primary checkout resolved from a linked worktree, and the
// best-effort contract (no orca / a failed call → one line, exit 0; --strict exits 1).
import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { git, harness, makeRepo } from "./orca-fixture.mjs";

const { check, done } = harness("test-orca-register");

const fresh = () => {
  const r = makeRepo();
  r.commit("base"); // scripts/orca/* become tracked, so a linked worktree has its own copy
  r.clearLog();
  return r;
};
const reg = (r, args = [], opts = {}) => r.script("scripts/orca/register.mjs", args, opts);
const writes = (r) => r.calls().filter((c) => c.argv[0] === "repo" && c.argv[1] !== "list");
const one = (s) => s.trim().split("\n").length === 1;

// ---- first run: registers and shows external worktrees
{
  const r = fresh();
  const res = reg(r);
  check(res.code === 0 && one(res.out), `first run: exit 0, one summary line (${res.out.trim()})`);
  const w = writes(r);
  check(w.length === 2 && w[0].argv.join(" ") === `repo add --path ${r.root} --json` && w[1].argv.join(" ") === `repo set --repo path:${r.root} --external-worktree-visibility show --json`, `first run: exactly repo add (absolute primary path) then repo set … show (${w.map((c) => c.argv.join(" ")).join(" | ")})`);
  const repo = r.state().repos[0];
  check(repo.path === r.root && repo.externalWorktreeVisibility === "show", "the fake Orca now knows the repo, worktrees visible");
  check(res.out.includes(r.root) && res.out.includes(`repo id ${repo.id}`) && /registered with Orca/.test(res.out) && /now shown/.test(res.out), `it says what it did and prints the repo id (${res.out.trim()})`);

  // ---- second run: idempotent — reads, never writes
  r.clearLog();
  const again = reg(r);
  check(again.code === 0 && writes(r).length === 0 && r.calls().length === 1 && /already registered; external worktrees already shown/.test(again.out), `second run: only \`repo list\`, no writes (${again.out.trim()})`);
}

// ---- --check and --dry-run write nothing
{
  const r = fresh();
  let res = reg(r, ["--check"]);
  check(res.code === 0 && writes(r).length === 0 && !r.state().repos?.length && /not registered/.test(res.out), `--check on a new repo: reports "not registered", writes nothing (${res.out.trim()})`);
  check(reg(r, ["--check", "--strict"]).code === 1, "--check --strict: exit 1 while a change is needed");
  res = reg(r, ["--dry-run"]);
  check(res.code === 0 && writes(r).length === 0 && res.out.includes(`would run: orca repo add --path ${r.root}`) && res.out.includes("would run: orca repo set --repo path:"), `--dry-run: prints the two commands, runs neither (${res.out.trim()})`);
  const j = JSON.parse(reg(r, ["--check", "--json"]).out);
  check(j.ok === true && j.registered === false && j.changeNeeded === true && j.changed === false && j.mode === "check" && j.primary === r.root, "--check --json: structured, changed:false");

  reg(r);
  r.clearLog();
  res = reg(r, ["--check", "--strict"]);
  check(res.code === 0 && writes(r).length === 0, "--check --strict after registering: exit 0");
  check(JSON.parse(reg(r, ["--json"]).out).changed === false, "--json on a registered repo: changed:false");
}

// ---- registered but worktrees hidden (Orca's default): only `repo set`
{
  const r = fresh();
  r.setState({ repos: [{ id: "repo-9", path: r.root, displayName: "x", kind: "git", externalWorktreeVisibility: "hide" }] });
  const res = reg(r);
  const w = writes(r);
  check(w.length === 1 && w[0].argv[1] === "set" && /already registered/.test(res.out) && /now shown/.test(res.out) && /repo id repo-9/.test(res.out), `registered + hidden: only repo set (${res.out.trim()})`);
  check(r.state().repos[0].externalWorktreeVisibility === "show", "…and it took effect");
  const r2 = fresh();
  r2.setState({ repos: [{ id: "repo-8", path: r2.root, kind: "git" }] }); // an Orca that does not report the field
  reg(r2);
  check(writes(r2).length === 1 && writes(r2)[0].argv[1] === "set", "no visibility field reported: the (idempotent) set still runs");
  const r3 = fresh();
  r3.setState({ repos: [{ id: "other", path: "/somewhere/else", kind: "git", externalWorktreeVisibility: "show" }] });
  reg(r3);
  check(writes(r3).length === 2 && r3.state().repos.length === 2, "a different repo already registered does not count: this one is added");
}

// ---- the PRIMARY checkout, also from a linked worktree and through a symlink
{
  const r = fresh();
  const wt = join(dirname(r.root), `${r.root.split("/").pop()}-wt`);
  git(r.root, "worktree", "add", "-q", "-b", "side", wt);
  const res = spawnSync(process.execPath, [join(wt, "scripts/orca/register.mjs")], { cwd: wt, env: r.env(), encoding: "utf8" });
  const w = writes(r);
  check(res.status === 0 && w[0].argv[3] === r.root && w[1].argv[3] === `path:${r.root}`, `run from a linked worktree: registers the primary checkout, not the worktree (${w[0]?.argv.join(" ")})`);
  check(!r.calls().some((c) => c.argv.some((a) => a.includes(`${wt}`))), "…and never mentions the worktree path to orca");
  git(r.root, "worktree", "remove", "--force", wt);

  const r2 = fresh();
  const link = `${r2.root}-link`;
  symlinkSync(r2.root, link);
  r2.setState({ repos: [{ id: "via-link", path: link, kind: "git", externalWorktreeVisibility: "show" }] });
  reg(r2);
  check(writes(r2).length === 0, "a repo Orca registered under a symlinked path is recognised as the same checkout");
  mkdirSync(join(r2.root, "x"), { recursive: true });
  const fromSub = spawnSync(process.execPath, [join(r2.root, "scripts/orca/register.mjs"), "--check"], { cwd: join(r2.root, "x"), env: r2.env(), encoding: "utf8" });
  check(fromSub.status === 0 && /already registered/.test(fromSub.stdout), "the cwd does not matter: the root comes from where the script lives");
}

// ---- best effort
{
  let r = fresh();
  let res = reg(r, [], { extraEnv: { ORCA_BIN: "/nonexistent/orca" } });
  check(res.code === 0 && res.out === "" && one(res.err) && /not on PATH/.test(res.err), `no orca: one line on stderr, exit 0 (${res.err.trim()})`);
  res = reg(r, ["--strict"], { extraEnv: { ORCA_BIN: "/nonexistent/orca" } });
  check(res.code === 1, "--strict: exit 1 without orca");

  r = fresh();
  r.setState({ faults: [{ when: "repo list", times: 1, kind: "error", code: "runtime_unavailable" }] });
  res = reg(r);
  check(res.code === 0 && one(res.err) && /the Orca app is not running/.test(res.err) && writes(r).length === 0, `Orca not running: one line, exit 0, nothing written (${res.err.trim()})`);

  r = fresh();
  r.setState({ faults: [{ when: "repo add", times: 1, kind: "error", code: "boom" }] });
  res = reg(r);
  check(res.code === 0 && one(res.err) && /repo add: orca failed: boom/.test(res.err), `repo add failing: one line, exit 0 (${res.err.trim()})`);
  check(reg(fresh(), ["--strict"]).code === 0, "--strict on a healthy run: exit 0");
  r = fresh();
  r.setState({ faults: [{ when: "repo set", times: 1, kind: "error", code: "boom" }] });
  check(reg(r, ["--strict"]).code === 1 && r.state().repos.length === 1, "repo set failing under --strict: exit 1 (and the add already happened — a re-run only sets)");
  check(reg(fresh(), ["--bogus"]).code === 2, "an unknown flag is a usage error (exit 2)");
}

done();
