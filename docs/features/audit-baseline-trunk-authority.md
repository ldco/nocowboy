# Baseline: trunk authority, union by default

> Closes the 1.23.0 regression class where a baseline was regenerated inside a
> clean linked worktree, which does not check out ignored sources such as
> `packaging/mcp-servers/**`.

## Problem

Three baselines guard the audit: `scripts/audit-baseline.json` (graph rules),
`scripts/audit-workflow-baseline.json` (graph + language packs) and
`scripts/audit-boundary-baseline.json` (trust boundaries). Each was regenerated
by a separate entry point. A linked worktree contains only tracked files, so a
scan there has 7 fewer findings than the trunk. Rewriting the baseline from that
scan dropped the packaging entries; after the merge the trunk reported them as
new. The same run reported 17 graph entries as *fixed*: 7 were only invisible
(the packaging files) and 10 were genuinely stale duplicates.

## One command

```
nocowboy audit baseline [--graph] [--boundary] [--workflow] [mode]
```

- no family flag: all three baselines;
- `--check` (default): compare, exit 1 on a new id;
- `--update`: **union** — add new ids and keep every existing entry;
- `--prune`: the only removal path, with an explicit report;
- `--id <af_…>` (repeatable, `--prune` only): remove exactly the named ids; a
  live id (still reported by the scan) and an unknown id are rejected;
- `--root <dir>`: tree to scan (must resolve to the trunk when it is a git
  checkout);
- `--output-root <dir>`: where baseline files live, defaults to `--root`.

`--update` followed by `--prune` is a release regeneration: it adds what the
trunk scan finds and removes only entries that are genuinely gone.

## Why `--update` cannot destroy entries

`mergeBaseline` keeps every existing entry and replaces metadata only for ids the
scan still reports. Nothing is removed by an update, even when the scan root
cannot see a file. A partial tree therefore produces a superset, never a
smaller baseline.

An entry missing from a scan is classified by file presence:

- **fixed** — id absent and the file is present → a real fix; eligible for
  `--prune`;
- **unseen** — id absent because the file is absent (ignored source that a
  worktree never checks out) → never removed implicitly.

`compareFindings(..., { present })` performs that split; without a `present`
predicate the old behaviour (everything missing is `fixed`) is preserved.

## Trunk authority

`resolveRepositoryAuthority(root)` compares `git rev-parse --show-toplevel`
with the trunk derived from `--git-common-dir` (`<trunk>/.git`). A linked
worktree has a different toplevel, so the command refuses **before scanning**:

```
audit baseline: refusing to build an audit baseline in a linked worktree
  worktree: /…/.nocowboy/worktrees/<id>
  trunk:    /…/app
  run the command in the trunk, or pass --root <trunk>
  source roots not visible here: packaging/mcp-servers
```

The invisible roots come from `git ls-files --others [--ignored]
--exclude-standard` over source extensions, filtered to files absent from the
scan root. A plain directory that is not a git checkout (temporary test root,
exported archive) has no trunk to be confused with and is allowed.

To regenerate a branch's baseline without writing to the trunk, scan an
explicit root and write to the branch:

```
# authoritative trunk-only pass (read-only scan, writes the current worktree)
nocowboy audit baseline --graph --workflow --boundary --update --prune \
  --root /path/to/trunk --output-root /path/to/worktree

# branch tree that also carries the trunk's ignored sources: exactly the
# post-merge state, so the files are correct before the merge
nocowboy audit baseline --graph --workflow --boundary --update --prune \
  --root /path/to/merged-tree --output-root /path/to/worktree
```

The second pass is what this branch used: a copy of the branch plus the trunk's
`packaging/` sources. Resulting state:

| baseline | before | after | packaging entries |
|---|---|---|---|
| graph | 1667 | 1658 | 7 |
| workflow | 1799 | 1807 | 7 |
| boundary | 4 | 4 | 3 |

The 7 workflow packaging findings are now accepted; the 10 stale graph entries
are pruned. A worktree scan against the new graph baseline reports
`new 0, fixed 0, unseen 7` — the seven invisible entries are preserved, not
"fixed".

## Pre-commit / CI guard

`scripts/audit-baseline-guard.ts` compares the committed (`HEAD`) baseline with
the incoming one (`--staged` reads the index). It fails when an entry was
removed although its file exists in the trunk but not in the current tree —
the signature of a worktree-assembled baseline. `detectAbsentPrunes` is pure and
unit-tested; the hook runs it before the localization/roadmap gates, and
`bun run check:audit-baseline` exposes the same check for CI.

## Acceptance evidence

| criterion | proof |
|---|---|
| `audit full` on the post-merge tree exits 0 with 0 new | `audit full --root /tmp/nocowboy-audit-merged --baseline <branch>/scripts/audit-workflow-baseline.json` → `ratchet: 0 new, 1807 legacy, 0 fixed` |
| `--update` keeps entries for files absent from the tree | `baseline-control.test.ts` union test; `workflow.test.ts` union test |
| `--prune` removes only listed ids and reports them | `baseline-control.test.ts` explicit-id test; `graph/baseline.test.ts` prune tests |
| three baselines agree; 17 fixed and 7 packaging closed | the table above + worktree probe `new 0, fixed 0, unseen 7` |
| linked worktree refuses with a clear error | `baseline-control.test.ts` real git worktree; error names the trunk and `packaging/mcp-servers` |

## Files

- `packages/opencode/src/nocowboy/audit/baseline.ts` — union merge, prune,
  `unseen` classification, `AUDIT_BASELINES`.
- `packages/opencode/src/nocowboy/audit/baseline-command.ts` — the command.
- `packages/opencode/src/nocowboy/audit/repository.ts` — trunk topology and
  invisible source roots.
- `packages/opencode/src/nocowboy/audit/baseline-guard.ts` +
  `scripts/audit-baseline-guard.ts` — the pre-commit/CI gate.
- `packages/opencode/src/nocowboy/audit/workflow.ts` — `--update-baseline` now
  unions instead of rewriting.
- `packages/opencode/src/cli/cmd/audit.ts` — `audit baseline` wiring.
- `scripts/graph-audit.ts` — union update and `unseen` reporting.
- `.husky/pre-commit`, `package.json` — guard invocation.
