# Documentation for agents

This file says which documents coding agents read, what each holds, and the rules that keep
them short and true.

## Principle

Instruction files state only what an agent cannot work out from the code: commands, hard rules
and pointers to the doc to read for a task. Everything else lives in `docs/` and is read when
needed. A repo overview or directory listing in an instruction file costs tokens in every
session and goes stale; the code already shows its own layout.

## Documents

| Document | Holds | Rule |
|---|---|---|
| Root instruction file (`CLAUDE.md`, or `AGENTS.md`) | The template block, then the project's `## Hard rules` and `## Read this when working on` sections | Short. No directory listing. The block is replaced on every upgrade; the sections after it are the project's |
| A folder's own `AGENTS.md` or `CLAUDE.md` | Only what is unusual in that folder: its invariants, forbidden imports, data it must not touch | Under 50 lines. Written only where something is unusual |
| `.claude/rules/*.md` | One-line pointer rules, scoped with `paths:` | Loaded only when Claude works on matching files. Point at a doc; don't copy it |
| `docs/ARCHITECTURE.md` | Components, where data is stored, main flows, dependency rules | One page, from the code as it is. Changed only together with an ADR |
| `docs/glossary.md` | One name per concept | Agents name things from it; a new concept gets an entry in the same commit |
| `docs/decisions/` | Why each decision was made | Never edited after acceptance, only superseded. The README's index gives each one line |
| `docs/proposals/` | A feature's goal, options and decisions before it is built | See `docs/proposals/README.md` |
| `docs/sprints/` | The work: board, protocol, sprint files | See `docs/sprints/PROTOCOL.md` |
| `.claude/skills/` | Procedures done often | One per procedure; loaded only when relevant |

## Which file Claude Code reads

- **`CLAUDE.md` switches `AGENTS.md` off.** Claude Code reads a repo's `AGENTS.md` only when no
  `CLAUDE.md`, `CLAUDE.local.md` or `.claude/CLAUDE.md` exists in the repo or any folder above
  it. The user-level `~/.claude/CLAUDE.md` does not count. A repo that uses `AGENTS.md` keeps
  the template block there and has no `CLAUDE.md`. The setting that reads both files is per
  user and cannot be committed, so a repo must not rely on it.
- **Folders above the repo count.** An instruction file in a parent folder loads into every
  session in every repo below it, and a CLAUDE file there switches `AGENTS.md` off.
- **A folder's own file loads when Claude touches that folder.** A nested `AGENTS.md` loads only
  where no CLAUDE file is in force. Give each one a pointer rule in `.claude/rules/`, scoped to
  its folder, saying "read this folder's `AGENTS.md` before editing". Path-scoped rules are
  documented to load in cloud sessions and custom subagents; nested `AGENTS.md` loading there is
  not.
- **Check, don't assume.** `node scripts/template/instruction-files.mjs check` reports where the
  block is, instruction files above the repo, and nested `AGENTS.md` files with no pointer rule;
  `fix` writes the missing rules. In a session, `/memory` lists the files that actually loaded.
- **The built-in Explore and Plan subagents start without it.** They skip the root instruction
  file, `AGENTS.md` and unscoped rules; only a subfolder's `CLAUDE.md` and matching path-scoped
  rules still load when they work there. Use them to find things. Custom agents in
  `.claude/agents/` receive the project's instructions unless their frontmatter sets
  `omitClaudeMd: true`. Either way, put the rules and names a subagent must follow in its brief.

Sources: [Claude Code memory](https://code.claude.com/docs/en/memory),
[subagents](https://code.claude.com/docs/en/sub-agents).

## Rules

- **Rules that must hold are enforced, not written.** Each row of `## Hard rules` names what
  enforces it: a lint whose error says how to fix it, a hook, a permission deny rule, a test.
  "Not yet" is allowed and is a job for `/correct`, which fixes a mistake at the highest level
  that works and writes prose last.
- **Instructions grow from failures.** Add a rule after an agent gets something wrong, not in
  advance. Drop a rule once its mistake can no longer happen. Re-read the instruction files
  after each major model release and remove what the new model no longer needs.
- **Route by task, not by file list.** `## Read this when working on` pairs a kind of work with
  the doc to read for it. An agent should not have to open a doc to learn whether it needed it.
- **Every doc opens with what it is for.** The first line after the title says what the file
  holds, so an agent can stop reading early.
- **Docs change in the same commit as the code.** `docs/DOC_HEALTH.md` tracks which docs were
  checked against the code and when.
