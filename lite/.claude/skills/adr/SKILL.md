---
name: adr
description: >
  Architecture Decision Record management — create, list, supersede, and check ADRs.
  Use when asked to "create an ADR", "document this decision", "list ADRs",
  "supersede an ADR", or when a significant architectural decision is made during
  sprint planning or implementation. /adr check runs mandatorily at sprint close.
argument-hint: "[command] [title-or-number]"
allowed-tools: "Read Edit Write Glob Grep Bash AskUserQuestion"
---

# ADR Management Skill

Architecture Decision Records live in `docs/decisions/` named `NNN-kebab-case-title.md`.

## Boundaries

In scope: durable architectural decisions. Out of scope: sprint-scoped choices (record those
as Pre-Sprint Decisions in the sprint file) and not-yet-decided designs (`docs/proposals/`
RFCs). `/adr check`'s "none — [reason]" is the required null output — no padding.

## Commands

### `/adr create [title]`

1. Glob `docs/decisions/*.md` to find the highest NNN (ignore `.gitkeep` and `README.md`).
2. Assign the next number, zero-padded to 3 digits.
3. Ask via AskUserQuestion: the context/problem; the alternatives considered (offer 2–4 if known).
4. Create `docs/decisions/{NNN}-{kebab-title}.md`:

```markdown
# ADR-{NNN}: {Title}

**Status**: Accepted
**Date**: {today}
**Sprint**: {current in-progress sprint, if any, else —}
**Summary**: {the decision in one line; it becomes the index row}

## Context
{The problem and the constraints as they stand now. Say which facts are known, which are
estimated and which are still unverified.}

## Decision
{What was chosen, stated precisely: name the components, paths and versions it applies to.}

## Consequences
- {Costs, limits and known risks}
- {New constraints or capabilities; impact on other systems or sprints}
- **Revisit when**: {the test result, threshold or event that would reopen this decision}
- **Fallback**: {what we switch to if it fails, named now — or "none"}

## Alternatives Considered
### {Alternative 1}
{Description and why not chosen.}
### {Alternative 2}
{Description and why not chosen.}
{Write "Not recorded" in place of these if no alternative was weighed.}

## Implementation
{Which sprints implement this, or "N/A" if already implemented.}
```

5. Add the record's row to the `## Index` table at the end of `docs/decisions/README.md`:
   `| [{NNN}]({NNN}-{kebab-title}.md) | {Title} | {Summary} | Accepted |`. Agents read the index
   instead of opening every record.
6. If the decision changes a component, store, flow or dependency rule in
   `docs/ARCHITECTURE.md` (or a root `ARCHITECTURE.md`), update that file too.
7. Commit all of it together: `docs: ADR-{NNN} — {title}`.

### `/adr list`

Read the `## Index` table at the end of `docs/decisions/README.md`, then check it against
`docs/decisions/*.md`: add a row for any record that has none (its `**Summary**` line, or the
first sentence of its Decision for an older record without one) and correct any stale Status.
Print the table. If it changed, commit: `docs: refresh ADR index`.

If no records exist, say "No ADRs yet."

### `/adr supersede [NNN] [new-title]`

1. Find `docs/decisions/{NNN}-*.md`; read it fully.
2. Set its Status, and its row's Status in the README index, to `Superseded by ADR-{new}`.
3. Create the replacement via the `/adr create` flow, adding:

```markdown
## Supersedes
This ADR supersedes [ADR-{NNN}: {original title}](./{NNN}-original-title.md).

**Reason for change**: {ask via AskUserQuestion}
```

4. Commit both: `docs: ADR-{new} supersedes ADR-{NNN} — {new title}`.

### `/adr check`

**Run mandatorily at every sprint close (PROTOCOL Phase 3), and on demand.**

1. Determine the commit range: at sprint close, the sprint's first commit to HEAD; on demand,
   `git log --oneline -20`.
2. Look for undocumented decisions: new external services/deps, schema changes, new packages
   or significant restructuring, changed infra/deploy config, a chosen-over-alternatives
   approach visible in the diff.
3. Cross-reference existing ADRs.
4. If any are undocumented, list them and draft the ADRs — recording a decision that was
   already made is mechanical (`docs/DECISION_POLICY.md`), not a question. Ask only when
   it is unclear *whether a decision was made at all* (two readings of the diff), or when
   the ADR would supersede an accepted one — superseding is the user's call.
5. **Report the outcome explicitly** — "ADR-NNN drafted" or "none — [reason]" — so the sprint
   file's Close checklist `ADR check` row can record it (`— ADR-NNN` / `— none: reason`).

## No Arguments

If invoked as just `/adr`, run `/adr list`.
