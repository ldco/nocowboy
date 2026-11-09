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

- the 201 namespace self re-exports (200 in the 1.25.0 artifact; one more file
  adopted the convention since) are visible in the report's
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

The coverage statements are not the same population as the 193 removed ids:

- 192 pruned ids were namespace re-exports in single-file self loops;
- one pruned id (`packages/opencode/src/nocowboy/encoding.ts`) was a specifier
  inside a JSDoc comment (`import * as Encoding from "../nocowboy/encoding"`).
  The importer reads comments too, so this was an importer false positive, not a
  namespace convention. It is **not** claimed as a re-export: the rule reports
  it as `self reference could not be classified (coverage only)`;
- eight self re-exports belong to files that also participate in a real
  multi-file cycle; their self reference was previously hidden inside the cycle
  finding and is now counted as coverage.

That is 192 + 8 = 200 re-export statements at the 1.25.0 scan, plus one
unclassified self reference. The current tree carries **201** statements in 201
files: `packages/opencode/src/session/system-messages.ts` adopted
`export * as SystemMessages from "./system-messages"` after that artifact was
generated.

## Release report

`renderAuditReport` no longer contains the phrase `imports itself`
(`grep -rn "imports itself" packages/opencode/src/nocowboy/audit` → no matches).
The committed self-application artifact of this release
(`docs/releases/1.25.0-audit.md`, generated 2026-11-08 from commit `ad7bb4dcf534`)
reports:

```
Findings: 1997 (confirmed 85, hypothesis 1912, confirmed share 4.3%)
Graph: 2756 source file(s), 2752 with structured AST, 1074 finding(s)
Self re-exports: 200 statement(s) in 200 file(s) — namespace convention, non-blocking coverage

| graph/import-cycles | 14 | 14 |
| graph/self-reexport | 201 | 0 |

imports itself lines: 0
```

Confirmed findings fell from **278** (1.24.0) to **85**: the 193 single-file
records are gone from the confirmed set (192 re-exports and one comment false
positive), and the 14 real cycles, 58 hardcoded test-fixture literals, 7 unsafe
HTML sinks, 3 layer violations, 2 type-checking suppressions and 1 dynamic eval
remain. Seven baseline entries point at ignored sources that the worktree does
not check out; they are `unseen`, not `fixed`, and stay baselined.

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

## Audit #2 re-verification (2026-11-09)

The item was re-opened by a failing audit #2 whose real cause was a harness bug:
the merge queue compiled `{ "type": "test" }` verify directives to a root-cwd
`bun test`, which the root `bunfig.toml` forbids. The roadmap fixed the
directive compilation; the trunk is green. This pass re-proves every acceptance
criterion on the rebased branch (`74749ead76` + trunk `84a835180c`) instead of
taking the earlier report on trust.

### Rule model on current trunk code

`GRAPH_RULE_IDS` (`packages/opencode/src/nocowboy/audit/rules/graph.ts:59-65`)
holds five ids; the policy is carried by two of them:

| rule id | meaning | severity / confidence | gated |
| --- | --- | --- | --- |
| `graph/import-cycles` = `"graph/import-cycles"` (`:60`) | an SCC of **two or more files** over exact import edges | `error` / `confirmed` (`:944-945`) | yes |
| `graph/self-reexport` = `"graph/self-reexport"` (`:61`) | namespace self re-export (`export * as X from "." / "./stem"`) | `info` / `hypothesis` (`:1119-1120`) | no |
| `graph/self-reexport` | plain self `import` that is not a re-export | `error` / `confirmed` (`:1140-1141`) | yes |
| `graph/self-reexport` | self edge the source cannot classify / cannot be read | `info` / `hypothesis` (coverage only) | no |

The separation is code, not wording:

- `findImportCycles` skips a self edge before the SCC pass —
  `if (edge.from === edge.to) continue` (`graph.ts:913`) — so a single file can
  never enter `graph/import-cycles`;
- it then returns only components of size ≥ 2 —
  `if (component.length < 2) continue` (`graph.ts:925`);
- the cycle evidence is a real path through the component, not a `start -> start`
  shortcut, so four older multi-file cycles no longer print a self path when one
  member also had a self edge;
- `detectSelfReexports` (`graph.ts:1161-1185`) owns the self reference: it
  reports the convention as `info` / `hypothesis`, and the coverage count
  `stats.selfReexports` / `selfReexports.files` feeds the dedicated report
  section, never the blocking sections.

### Verify directives

All four run from the worktree root and exit 0:

```
file docs/features/audit-import-cycles-self-reexport-policy.md          # present
cd packages/opencode && bun test test/nocowboy/audit/graph/graph.test.ts
 26 pass, 0 fail, 121 expect() calls, 41.58s
cd packages/opencode && bun test test/nocowboy/audit/graph/baseline.test.ts
 11 pass, 0 fail, 34 expect() calls, 1.76s
cd packages/opencode && bun test test/nocowboy/audit/release-report.test.ts
 13 pass, 0 fail, 62 expect() calls, 1.91s
```

The two halves are enforced by named tests, not by the aggregate suite:

- `import-cycles > A -> B -> A yields exactly one cycle finding` — one
  `graph/import-cycles` finding for the `a/a.ts <-> b/b.ts` fixture, `error` /
  `confirmed`, and no `graph/self-reexport` finding in the same tree;
- `self re-exports > export * as X from "./stem" is namespace coverage, not an
  import cycle` — zero `graph/import-cycles` findings, one `info` /
  `hypothesis` convention finding, `statements: 1`, and it does not enter a
  created baseline;
- `self re-exports > export * as X from "." in an index file is coverage too`;
- `self re-exports > a plain self-import is a confirmed defect, not a namespace
  re-export` — `error` / `confirmed`, message never contains `imports itself`.
- `repository run > full scan stays within the 60s budget, scans no .nocowboy
  worktree, and adds no finding above baseline` — additionally asserts that
  every `graph/import-cycles` finding in the real tree has at least two
  distinct member files, so a self record cannot reappear silently.

### Repository scan

```
$ bun scripts/graph-audit.ts
graph audit: 3068 source file(s), 3064 with structured AST
duration: 29834ms
findings: 1072
self re-exports (namespace convention, non-blocking): 201 statement(s) in 201 file(s)
  packages/core/src/aisdk.ts
  packages/core/src/auth.ts
  packages/core/src/catalog.ts
  … (201 files, first 40 printed by the rule)
new findings: 0
legacy findings (baseline): 870
fixed baseline entries: 19
baseline entries whose files are absent from this tree (kept, not fixed): 7
✅ graph audit passed: no new findings
```

The 19 `fixed baseline entries` are unrelated post-1.25.0 fixes awaiting their
own prune; they are not part of this item and the baseline was not touched.

### The 14 baselined cycles are real inter-module cycles

Each current `graph/import-cycles` finding id is present in
`scripts/audit-baseline.json` (14 findings, 14 baseline entries, ids match), and
every one is a strongly connected component of **two or more distinct files**:

| # | files | cycle members |
| ---: | ---: | --- |
| 1 | 3 | `packages/llm/src/route/transport/http.ts` ↔ `index.ts` ↔ `websocket.ts` |
| 2 | 2 | `packages/nocowboy-indexing/src/indexing/interfaces/manager.ts` ↔ `telemetry.ts` |
| 3 | 2 | `packages/nutausik/src/mcp/index.ts` ↔ `tools.ts` |
| 4 | 8 | `packages/opencode/src/config/{agent,command,config}.ts` ↔ `nocowboy/config/config.ts` ↔ `nocowboy/{ignore,mcp,modes,workflows}-migrator.ts` |
| 5 | 3 | `packages/opencode/src/nocowboy/audit/registry.ts` ↔ `rules/duplication.ts` ↔ `rules/graph.ts` |
| 6 | 2 | `packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-model.tsx` ↔ `dialog-provider.tsx` |
| 7 | 3 | `packages/opencode/src/nocowboy/commands.ts` ↔ `help-command.ts` ↔ `help.ts` |
| 8 | 3 | `packages/opencode/src/nocowboy/knowledge-graph/index.ts` ↔ `layers.ts` ↔ `summary.ts` |
| 9 | 2 | `packages/opencode/src/provider/provider.ts` ↔ `transform.ts` |
| 10 | 2 | `packages/opencode/src/session/message-v2.ts` ↔ `session.sql.ts` |
| 11 | 2 | `packages/opencode/src/session/run-state.ts` ↔ `session.ts` |
| 12 | 2 | `packages/plugin/src/facade.ts` ↔ `index.ts` |
| 13 | 2 | `packages/ui/src/components/markdown-stream.ts` ↔ `nocowboy/markdown-stable-blocks.ts` |
| 14 | 2 | `packages/ui/src/nocowboy/markdown-mermaid-actions.tsx` ↔ `markdown-mermaid.ts` |

No entry is a single file, and none is a namespace re-export: the cycle
detector drops self edges before the SCC pass, so a file cannot appear in this
rule on its own.

### Baseline before/after

Measured from the prune commit `57e445699f` and its parent:

| population | before | after |
| --- | ---: | ---: |
| `graph/import-cycles` entries | 207 | **14** |
| graph baseline entries (all rules) | 1074 | **881** |
| workflow baseline entries | 1142 | **949** |
| pruned ids per detector | — | **193** (`graph` and `workflow` prune records) |

The two prune records in `scripts/audit-baseline-notes.json` (13:28:20 and
13:29:17 UTC on 2026-11-07) each carry 193 ids with the reason "193
graph/import-cycles ids were single-file namespace re-exports … the 14 real
inter-module cycles stay baselined". Of those 193, 192 were namespace
re-exports; one (`packages/opencode/src/nocowboy/encoding.ts`) was a specifier
inside a JSDoc comment that the importer read as an edge. The 14 real cycles
stayed baselined; pruning all 207 would have re-opened them as new findings.

Today's numbers differ from the 1.25.0 artifact only by tree drift: the graph
baseline is 896 entries (14 import-cycles + 710 dead-exports + 169
unreachable-symbols + 3 layer-violations), and coverage is 201 statements in 201
files (the `session/system-messages.ts` convention added after the artifact),
plus the one unclassified `encoding.ts` self reference. All 202
`graph/self-reexport` findings are `info` / `hypothesis`, none is baselined, and
none blocks.

### `imports itself` in release artifacts

```
$ for f in docs/releases/*-audit.md; do echo -n "$f: "; grep -c "imports itself" "$f"; done
docs/releases/1.24.0-audit.md: 57
docs/releases/1.25.0-audit.md: 0
docs/releases/1.26.5-audit.md: 0
$ grep -rn "imports itself" packages/opencode/src/nocowboy/audit/
(no matches — the renderer cannot emit the phrase)
```

Every artifact generated after the policy is clean. `1.24.0-audit.md` is the
pre-policy record and is left byte-identical on purpose: rewriting a historical
audit to hide what the tool actually reported in 1.24.0 would falsify the
record, and the acceptance criterion is about the report the fixed renderer
produces.

### Typecheck

```
$ bun run --cwd packages/opencode typecheck
$ tsgo --noEmit
exit 0 (9.2s)
```

### Test change in this pass

`graph.test.ts`'s repository run asserted `result.stats.durationMs < 60_000`
(wall-clock). On a saturated host the same scan burns 35s of CPU but waits 60s
for a core, so a correct scan failed intermittently; the assertion now measures
`process.cpuUsage()` for the scan (load-independent, same 60s budget) and adds
the "every cycle has ≥2 members" check above. The scan's `durationMs` remains in
the result for reporting.
