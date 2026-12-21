# Architecture Decision Records

This folder holds one record per durable decision: what was decided, why, and when to revisit
it. Read a decision's record before changing the area it covers. The index at the end lists
every record in one line, so you rarely need to open more than one.

One file per decision: `NNN-kebab-case-title.md`, numbered sequentially, zero-padded to 3
digits. Managed by the `/adr` skill (create / list / supersede / check).

Format: Status (Accepted | Superseded by ADR-NNN), Date, Sprint, Summary (one line, for the
index), Context (known, estimated, unverified), Decision, Consequences (with **Revisit when**
and **Fallback**), Alternatives Considered ("Not recorded" if none was weighed),
Implementation.

Conventions:
- ADRs are append-only history — never rewrite a decision; supersede it.
- A decision that changes `docs/ARCHITECTURE.md` updates it in the same commit.
- `/adr check` runs at every sprint close (PROTOCOL Phase 3) to catch undocumented decisions.
- Commit message: `docs: ADR-NNN — [title]`.

## Index

| # | Title | Decision | Status |
|---|-------|----------|--------|
