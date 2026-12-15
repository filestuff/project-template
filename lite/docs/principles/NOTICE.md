# Notice: third-party files in this folder and in three skills

Thirteen paths in this template (ten distinct files) are copied **unmodified** from pstack,
an MIT-licensed collection of agent skills by Lauren Tan.

- Upstream: https://github.com/cursor/plugins, directory `pstack`
- Commit: `f99500fad55ea7f3fd1e54fc392364c0762321bc` (short: `f99500f`)
- Licence: MIT, reproduced in full below

This notice covers two places: the seven principle files in `docs/principles/`, and the three
skills `correct`, `blast-radius` and `benchmark-checklist`, which live outside this folder, in
`.claude/skills/` and `.agents/skills/` (each skill has the same file in both). Everything
else in `docs/principles/` (this notice and `README.md`) is this template's own, not
upstream's.

## Copied files

Each copy is byte-identical to its upstream source: same frontmatter, same wording, same
cross-references. The sha256 is of the copy as shipped; `tests/test-principles-notice.mjs`
(in the template repo) fails if a copy no longer matches it.

| Path in an install | Upstream path (under `pstack/`) | sha256 |
|---|---|---|
| `docs/principles/test-behavior-not-implementation.md` | `skills/principle-test-behavior-not-implementation/SKILL.md` | `42afc1a2c7176363b6410cfde06a9fd3e96f5022ba86bdb8de4838ad65c2442d` |
| `docs/principles/minimize-reader-load.md` | `skills/principle-minimize-reader-load/SKILL.md` | `22d27deffb0a3726858d0d4b02d71acd4a3eb4d44e218bc89b66e49dc9823937` |
| `docs/principles/model-the-domain.md` | `skills/principle-model-the-domain/SKILL.md` | `97c6214dc6a18b93177dda6429185a8640878b36ddee6ec9400c23a0eb9be2d8` |
| `docs/principles/fix-root-causes.md` | `skills/principle-fix-root-causes/SKILL.md` | `79afd7e67d8951203231f6f1ccfc7b4a1f30d8d6cdb68e92755c80012414dbeb` |
| `docs/principles/boundary-discipline.md` | `skills/principle-boundary-discipline/SKILL.md` | `c02c26cca3906bfd57829535f8fa7ee9e00df037b4dbb24e5f85ec9e12710b48` |
| `docs/principles/migrate-callers-then-delete-legacy-apis.md` | `skills/principle-migrate-callers-then-delete-legacy-apis/SKILL.md` | `580ad9bb1a0994ecb924321ba49efc38a2f85c64e22c76fb133f57a78272a2e6` |
| `docs/principles/make-operations-idempotent.md` | `skills/principle-make-operations-idempotent/SKILL.md` | `76ad0a99b6ff2a05a159accfeee48412d62f62774eb8d05bbff26a1f3aa3eab5` |
| `.claude/skills/correct/SKILL.md` | `skills/correct/SKILL.md` | `e347045d00c967a0b831ef883cc6ac79d21329aa10b5968637df95de7febf0ba` |
| `.agents/skills/correct/SKILL.md` | `skills/correct/SKILL.md` | `e347045d00c967a0b831ef883cc6ac79d21329aa10b5968637df95de7febf0ba` |
| `.claude/skills/blast-radius/SKILL.md` | `skills/blast-radius/SKILL.md` | `4248d03e22365207d2e5f90c9542720f80a88a6b42fd542ef88dde3cf9f9223f` |
| `.agents/skills/blast-radius/SKILL.md` | `skills/blast-radius/SKILL.md` | `4248d03e22365207d2e5f90c9542720f80a88a6b42fd542ef88dde3cf9f9223f` |
| `.claude/skills/benchmark-checklist/SKILL.md` | `skills/benchmark-checklist/SKILL.md` | `5efd79495e3eebf3b53814861330fe812458212958f8f009492e866c329161f6` |
| `.agents/skills/benchmark-checklist/SKILL.md` | `skills/benchmark-checklist/SKILL.md` | `5efd79495e3eebf3b53814861330fe812458212958f8f009492e866c329161f6` |

The copies mention a few upstream skills this template does not ship: `blast-radius` refers
to `how`, `why`, `arena` and `unslop`. The principle files refer to no upstream skill besides
their own `principle-...` frontmatter names. These dangling names are left as upstream wrote
them.

## How to refresh from upstream

1. Check out https://github.com/cursor/plugins at the new commit.
2. Re-copy each upstream path above over its destination with `cp`. Never hand-edit a copy,
   reformat it, or fix a typo in it; make adaptations in this template's own files.
3. Recompute the sha256 of every copy, then update the hashes in the table above and the
   commit in the header. Run `bash tests/run.sh` in the template repo.
4. If upstream added, renamed or removed a file, update the table and `README.md` in this
   folder, and bump `VERSION` with a `CHANGELOG.md` entry (see the template README, Releasing).

## Licence

MIT License

Copyright (c) 2026 Lauren Tan

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
