# Deterministic knowledge-graph audit rules

Four zero-token rules read the graph the knowledge-graph engine already builds:
imports, call edges and symbol nodes. They give the whole repository coverage,
while the LLM is left with semantics.

```
bun scripts/graph-audit.ts            # verify (exit 1 on a new finding)
bun scripts/graph-audit.ts --update   # accept the current findings
```

The engine lives in `packages/opencode/src/nocowboy/audit/rules/graph.ts`; the
legacy baseline is `scripts/audit-baseline.json`; the language matrix is
`packages/opencode/src/nocowboy/audit/capability.ts`.

## Rules

| rule | finding | evidence |
|---|---|---|
| `graph/import-cycles` | a strongly connected component over exact import edges (A -> B -> A, or a self-import) | the concrete cycle path and its members; a self-import is labeled `self-import` |
| `graph/layer-violations` | a UI file importing a Data or API file by `DEFAULT_LAYER_RULES` | both layers and the exact import edge |
| `graph/dead-exports` | an exported definition with no incoming use outside the entrypoint allowlist | the export name and the absence of a consumer |
| `graph/unreachable-symbols` | a non-exported callable with no path from an entrypoint or an exported symbol | the symbol and the exact-call reachability rule |

### ESM specifiers

Source imports often name the emitted file, not the source file: a consumer
writes `./x.js` while the repository stores `x.ts`. `resolveFileCandidates`
(`knowledge-graph/importer.ts`) resolves the source counterpart first:

- `.js` -> `.ts`, `.tsx`, `.js`;
- `.jsx` -> `.tsx`, `.jsx`;
- `.mjs` -> `.mts`, `.ts`, `.mjs`;
- `.cjs` -> `.cts`, `.ts`, `.cjs`;
- directory specifiers (`./x/index.js`) get the same replacement on the file
  segment;
- extensionless resolution (`./x`) is unchanged.

If both a source and an emitted file exist, both are candidates and the edge is
`heuristic` — an ambiguity is never silently bound to a stale artifact. Before
this rule, every `from "../x.js"` edge resolved to zero candidates, so exports
imported through it looked dead (the nutausik backend was the reference case).

### Confidence is honest

Only `confidence=exact` call edges participate in reachability. A heuristic
call is a name match without a proven target, so it can never be evidence that
a symbol is reachable; a symbol with only heuristic edges remains a finding.
The fixture roots both calls at the entrypoint (`index.ts`): the exact call
imports its target and proves a path, while the unresolved heuristic call is
fired from the same reachable root. An implementation that treated heuristic
edges as proof would traverse that edge and miss the finding, so the test
isolates the semantic instead of relying on an unreachable caller.
Import cycles and layer violations likewise use exact import edges only.

`dead-exports` and `unreachable-symbols` are emitted with
`confidence=hypothesis`: the analysis is static, so dynamic dispatch can hide a
consumer. That is why they are baseline-guarded rather than hard errors.

## Entrypoint allowlist

`DEFAULT_ENTRYPOINT_PATTERNS` is explicit and shared by the dead-export and
unreachable rules:

- `index.*` / `main.*`;
- `bin/`, `cli/`, `command(s)/`, `script(s)/`;
- `test/`, `*test*`, `*.test.*`, `*.spec.*`, `*.stories.*`;
- generated API files (`*.gen.*`);
- runnable ADR evidence scripts (`docs/adr/spikes/`), which execute at module
  scope;
- `*.d.ts` and `*.config.*`.

Exports declared in an entrypoint are public surface, not dead code. Tests are
entrypoints because an export consumed only by a test is still consumed.

## Language capability matrix

`capability.ts` is the single source for `language -> parse | definitions |
calls | confidence`. It is derived from the tree-sitter extension catalog in
`@nocowboy/indexing`, so a newly recognised extension cannot disappear silently.

- `ts`, `tsx`, `js`, `jsx` — structured definitions and call edges, confidence
  `exact`;
- `py`, `go`, `rs`, `c`, and the other tree-sitter languages — parsable, but no
  structured AST in the current adapter;
- `.mts`, `.cts`, `.mjs`, `.cjs` — listed with `parse=false` because the adapter
  has no parser route for them.

A file without a structured AST is an explicit `unsupported-language` coverage
entry (`path`, `extension`, `language`, `reason`, `parse`). It is never a silent
skip. The CLI prints the matrix and the coverage next to every run.

### Cycles: self-imports are not multi-file cycles

A file importing itself (`export * as X from "./self"`) is a self-import, not a
dependency cycle between modules. Historically the rule reported it with a
`self-import` message and evidence so the baseline could be read honestly: at
v1.23.0 delivery the baseline had 207 cycle findings, 193 self-imports and 14
meaningful multi-file cycles, and the multi-file count was the architecture
signal while the self-imports were a separate, mechanical cleanup class.

That policy was superseded by `audit-import-cycles-self-reexport-policy`: a
namespace self re-export (`export * as X from "./self"`) is a documented
namespace convention, not a defect. `graph/import-cycles` now holds only real
multi-file cycles — 14 findings in `scripts/audit-baseline.json` — and namespace
self re-exports are reported under `graph/self-reexport` as non-blocking
coverage (~201 statements), never as blocking errors. A plain self `import`
that is not a re-export stays a blocking `graph/self-reexport` error. The
governing policy is `docs/features/audit-import-cycles-self-reexport-policy.md`.

## Baseline ratchet

`scripts/audit-baseline.json` records legacy findings by stable id
(`language + ruleId + path + symbol`, line numbers excluded). A run reports only
ids that are not in the baseline:

- no new finding → exit 0;
- a new finding → exit 1 with the finding list;
- a baseline entry that no longer occurs → reported as fixed; lower the
  baseline with `--update`.

A second run on an unchanged tree produces 0 new findings. The baseline records
real current findings; it does not disable a rule or exclude a source tree.

At delivery of this feature, after the ESM specifier fix, the baseline held 1642
entries — 1027 `dead-exports`, 405 `unreachable-symbols`, 207 `import-cycles`
(193 self-imports, 14 multi-file), 3 `layer-violations`. The fix removed 100
dead-export findings, including all 32 previously reported
`packages/nutausik/src/backend/crud.ts` exports; an export imported through
`./x.js` is now counted as used.

Current baseline on this tree: 896 entries — 710 `graph/dead-exports`, 169
`graph/unreachable-symbols`, 14 `graph/import-cycles`, 3
`graph/layer-violations`. The drop from 207 to 14 `import-cycles` entries is the
self-reexport policy described above: self re-exports no longer live in the
baseline, they are non-blocking `graph/self-reexport` coverage.

## Ratchet cleanup (audit #2)

The certification/memory-contract item and the audit #2 gate surfaced 17 new
`graph/dead-exports` findings: an `export` keyword on a name that nothing outside
its own file consumes. `scripts/audit-baseline.json` was **not** touched — a
baseline is accepted debt, not a place to hide a new export. `rg` over the whole
repository (imports, re-exports, call sites, tests, scripts, docs) found no
consumer for any of them, so:

| file | symbol | action |
|---|---|---|
| `packages/opencode/src/nocowboy/child-registry.ts` | `ChildRecord` | `export` dropped |
| `packages/opencode/src/nocowboy/roadmap/resume-state.ts` | `ResumeState` | `export` dropped |
| `packages/opencode/src/nocowboy/roadmap/trunk-lock.ts` | `DEFAULT_TRUNK_LOCK_TIMEOUT_MS` | `export` dropped |
| `packages/opencode/src/session/router.ts` | `HandoffGuard`, `HopSettlement` | `export` dropped |
| `packages/opencode/src/nocowboy/diagnostics/fd-probe.ts` | `FdKind`, `FD_KINDS`, `FdHistogram`, `WorkerCounters`, `WorkerCreation`, `FdSnapshot`, `enabled` | `export` dropped (internal types/constants) |
| `packages/opencode/src/nocowboy/diagnostics/fd-probe.ts` | `fdHistogram`, `fdScreen`, `resetMarks`, `wrappedWorkerCount`, `workerCreations` | deleted (no caller, no test, no script) |

`fd-probe`'s consumed surface is `mark` (imported by every process entrypoint);
the deleted helpers had no caller at all, and the creation-history buffer existed
only for `workerCreations()`, so it went with it. After the change the same scan
reports **0 new findings** and the CLI exits 0 (`scripts/graph-audit.ts`: 1072
findings, 870 legacy, 0 new, 19 baseline entries that no longer occur, 7 whose
files are absent). Those 19 are stale rows from earlier trunk commits — an
export the ratchet never reported is not a baseline entry, so this cleanup adds
nothing to the baseline in either direction.

Exports that the rule does not report stay untouched: `classifyFdTarget`,
`emptyHistogram`, `histogramFromTargets`, `diffHistograms`, `readFdTargets`,
`workerCounters` and `instrumentWorker` are called inside `fd-probe.ts`, and an
intra-file call is an incoming use by the rule's definition. They are not
reported, so they are not part of this cleanup — the same holds for any symbol
with a real consumer anywhere in the tree.

## Scope

The scan covers production source under the repository and skips:

- `node_modules`, `.git`, `dist`, `build`, `.turbo`, `coverage`, `.next`,
  `target`;
- `.nocowboy/**` — a harness worktree is a full checkout, so scanning it would
  multiply the tree indefinitely (regression-tested);
- test fixtures (`fixture/`, `fixtures/`, `__fixtures__/`) and generated files
  (`generated/`, `*.gen.*`, `*.generated.*`), matching the duplication rule.

## Performance and determinism

The full repository run is measured in `graph.test.ts` and must stay under 60
seconds. Three things keep it there and keep it deterministic:

- **one parse per file.** `buildAstGraph` calls `parseFileStructure`
  (`@nocowboy/indexing`) once per file and gets definitions, call edges and
  reference edges from the same tree. It used to call the three single-purpose
  parsers, which read and parsed every source file three times — the parse was
  ~99% of the run (81.3s of 81.7s profiled), so the audit ran 81s in a worktree
  and exceeded the 60s budget. After the change the same worktree scan measured
  34.8s and 39.2s (two runs, 3069 files, 0 new findings), and the
  `graph.test.ts` full-scan test completes in 39.7s under the isolated runner;
- language WASM and parser/query pairs are cached per extension in
  `tree-sitter/languageParser.ts`; loading a language per file exhausted the
  WASM heap;
- every parsed tree is deleted after use in `tree-sitter/ast.ts`; a leaked tree
  per file silently made later parses return empty results.

The single-parse API is regression-tested: `parseFileStructure` must return
exactly what `parseDefinitionsForFile`, `parseCallEdgesForFile` and
`parseReferenceEdgesForFile` return for the same file
(`packages/nocowboy-indexing/test/nocowboy/tree-sitter/ast.test.ts`).

## Tests

`packages/opencode/test/nocowboy/audit/graph/` contains:

- `graph.test.ts` — cycle fixture, self-import labeling, layer fixture,
  dead/used export, ESM `.js` specifier fixture and resolver ordering, exact vs
  heuristic reachability from a reachable root, unsupported-language coverage,
  `.nocowboy` scan regression, ratchet re-run, full-repository time/baseline
  check, entrypoints and rule registration;
- `capability.test.ts` — matrix presence (`ts`/`py`/`go`/`rs`/`c`), calls only
  for TS/JS/TSX, explicit coverage, `.nocowboy`/fixture/generated scope;
- `baseline.test.ts` — stable-id baseline round-trip, new/legacy/fixed
  comparison, malformed-baseline rejection;
- `fixtures/` — the small A -> B -> A, UI -> Data, dead-export, unreachable and
  unsupported-language projects.
