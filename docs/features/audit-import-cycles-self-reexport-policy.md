# Audit import cycles: self-reexport policy (1.25.0)

`graph/import-cycles` reported **207** findings in the 1.25.0 window. The release
report printed them as confirmed `self-import: <path> imports itself` errors, so
193 of the 278 confirmed findings were one policy artifact, not a cycle between
modules. This feature separates the two concepts and removes the noise without
weakening the cycle rule.

## Policy

A file whose specifier resolves to itself is a **self reference**, not an
inter-module cycle. The deliberate namespace pattern

```ts
// packages/opencode/src/bus/index.ts
export * as Bus from "."
```

is a module convention: it creates no dependency between two files, so it cannot
deadlock an import graph and must not block a merge. It is reported as coverage
by a dedicated rule:

| rule | meaning | severity / confidence | gated |
| --- | --- | --- | --- |
| `graph/import-cycles` | an SCC of **two or more files** over exact import edges (`A → B → A`) | `error` / `confirmed` | yes |
| `graph/self-reexport` | a file whose specifier resolves to itself | `info` / `hypothesis` for the namespace convention | no |
| `graph/self-reexport` | a plain self `import` that is **not** a re-export | `error` / `confirmed` | yes |

`graph/import-cycles` now drops self edges from its adjacency before the SCC
pass, so a single file can never become a cycle. `findImportCycles` returns only
components of size ≥ 2, and the cycle evidence is a real path through the
component instead of the old `start -> start` shortcut (four multi-file
components used to print a self path because one member also had a self edge).

## Confidence and baseline model

The accepted-debt baseline holds **defects**. An `info` + `hypothesis` finding
is a coverage observation, so `createBaseline` and `compareFindings`
(`audit/baseline.ts`) exclude it. Consequences:

- the 200 namespace self re-exports are visible in the report's
  `## Self re-exports (namespace convention)` section and in the `graph`
  coverage count;
- they never enter `scripts/audit-baseline.json`, so the baseline cannot turn
  the convention into permanent debt;
- `audit baseline --check` does not report the convention as new work on every
  run;
- a plain self-import is `confirmed`, is not excluded, and remains a defect.

## Baseline prune — the honest count

The ticket said "207 self-loop ids". The scan shows that number was the union of
two different populations:

| population | records before | after | why |
| --- | ---: | ---: | --- |
| single-file self re-exports | 193 | 0 in `graph/import-cycles` | moved to `graph/self-reexport` coverage |
| real inter-module cycles | 14 | **14** | still `graph/import-cycles`, still baselined |
| **total `graph/import-cycles`** | **207** | **14** | |

Pruning all 207 would have deleted the 14 real cycles from the accepted set and
made `audit baseline --check` report 14 new findings right after the merge.
Exactly the 193 ids that disappeared were pruned, with the reason recorded in
`scripts/audit-baseline-notes.json` (two prune records, one per detector):

```
audit baseline graph:    1074 -> 881 entries  (new 0, fixed 193, unseen 7)
audit baseline workflow: 1142 -> 949 entries  (new 0, fixed 193, unseen 7)
```

`unseen 7` is a linked-worktree artifact: seven baseline entries point at
ignored sources that a worktree does not check out. They are preserved, not
pruned, and stay accepted in the trunk.

The 200 coverage statements are not the same population as the 193 removed ids:

- 192 pruned ids were namespace re-exports in single-file self loops;
- one pruned id (`packages/opencode/src/nocowboy/encoding.ts`) was a specifier
  inside a JSDoc comment (`import * as Encoding from "../nocowboy/encoding"`).
  The importer reads comments too, so this was an importer false positive, not a
  namespace convention. It is **not** claimed as a re-export: the rule reports
  it as `self reference could not be classified (coverage only)`;
- eight self re-exports belong to files that also participate in a real
  multi-file cycle; their self reference was previously hidden inside the cycle
  finding and is now counted as coverage.

That is 192 + 8 = 200 re-export statements, plus one unclassified self reference.

## Release report

`renderAuditReport` no longer contains the phrase `imports itself`. A real
self-application run (`audit release-report --version 1.25.0 --date 2026-11-07`,
written to a temp file) reports:

```
Findings: 1143 (confirmed 85, hypothesis 1058, confirmed share 7.4%)
Graph: 2713 source file(s), 2709 with structured AST, 1075 finding(s)
Self re-exports: 200 statement(s) in 200 file(s) — namespace convention, non-blocking coverage

| graph/import-cycles | 14 | 14 |
| graph/self-reexport | 201 | 0 |

imports itself lines: 0
```

Confirmed findings fell from **278** to **85**: the 193 single-file records are
gone from the confirmed set (192 re-exports and one comment false positive), and
the 14 real cycles, 58 hardcoded test-fixture literals, 7 unsafe HTML sinks,
3 layer violations, 2 type-checking suppressions and 1 dynamic eval remain. The
worktree run scans 1143 findings instead of the trunk's 1150 because seven
ignored-source dead exports are `unseen` here; they are still baselined.

## Release budget

```
graph       881 / 1224 (start 1359, -10%) OK
workflow    949 / 1285 (start 1427, -10%) OK
boundary      4 /    4 (start 4, -0%) OK
structure  1325 / 1325 (start 1325, -0%) OK
release budget: OK
```

The budget plan line for `graph/import-cycles` now names the policy change
instead of claiming the 207 records were cycles to split.

## Verification

```
bun run --cwd packages/opencode test nocowboy/audit      # 43 files, 43 passed
bun run --cwd packages/opencode typecheck                # tsgo --noEmit, clean
bunx tsgo --noEmit                                       # exit 0
bun run --cwd packages/opencode --conditions=browser src/index.ts audit baseline --check
                                                          # new 0, fixed 0, removed 0; exit 0
bun run audit:budget -- --release-version 1.25.0          # release budget: OK; exit 0
```

Tests added or updated:

- `test/nocowboy/audit/graph/graph.test.ts`
  - `export * as X from "./stem"` is coverage, never `graph/import-cycles`;
  - `export * as X from "."` in an index file is coverage too;
  - a plain self-import is a confirmed `graph/self-reexport` defect and its
    message never claims an import cycle;
  - a genuine `A → B → A` yields exactly one `graph/import-cycles` finding.
- `test/nocowboy/audit/graph/baseline.test.ts`
  - `info`/`hypothesis` coverage findings are reported but never baselined.
- `test/nocowboy/audit/release-report.test.ts`
  - the release report renders the self-reexport section and contains no
    `imports itself` line.

## Files changed

- `packages/opencode/src/nocowboy/audit/rules/graph.ts` — rule id `graph/self-reexport`, registry entry, self-reference detector, multi-file-only `findImportCycles`, coverage section in `renderGraphAuditText`.
- `packages/opencode/src/nocowboy/audit/baseline.ts` — `info`/`hypothesis` coverage findings excluded from baseline creation and comparison.
- `packages/opencode/src/nocowboy/audit/workflow.ts` — self-reexport coverage carried in the graph summary.
- `packages/opencode/src/nocowboy/audit/release-report.ts` — run-summary line and dedicated section; no self-import wording.
- `scripts/audit-baseline.json`, `scripts/audit-workflow-baseline.json` — 193 self-loop ids pruned per detector.
- `scripts/audit-baseline-notes.json` — prune records with reason; budget plan numbers refreshed.
- tests listed above.
