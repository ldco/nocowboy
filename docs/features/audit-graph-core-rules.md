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
| `graph/import-cycles` | a strongly connected component over exact import edges (A -> B -> A, or a self-import) | the concrete cycle path and its members |
| `graph/layer-violations` | a UI file importing a Data or API file by `DEFAULT_LAYER_RULES` | both layers and the exact import edge |
| `graph/dead-exports` | an exported definition with no incoming use outside the entrypoint allowlist | the export name and the absence of a consumer |
| `graph/unreachable-symbols` | a non-exported callable with no path from an entrypoint or an exported symbol | the symbol and the exact-call reachability rule |

### Confidence is honest

Only `confidence=exact` call edges participate in reachability. A heuristic
call is a name match without a proven target, so it can never be evidence that
a symbol is reachable; a symbol with only heuristic edges remains a finding.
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
seconds (typically ~24s). Two things keep it there and keep it deterministic:

- language WASM and parser/query pairs are cached per extension in
  `tree-sitter/languageParser.ts`; loading a language per file exhausted the
  WASM heap;
- every parsed tree is deleted after use in `tree-sitter/ast.ts`; a leaked tree
  per file silently made later parses return empty results.

## Tests

`packages/opencode/test/nocowboy/audit/graph/` contains:

- `graph.test.ts` — cycle fixture, layer fixture, dead/used export, exact vs
  heuristic reachability, unsupported-language coverage, `.nocowboy` scan
  regression, ratchet re-run, full-repository time/baseline check, entrypoints
  and rule registration;
- `capability.test.ts` — matrix presence (`ts`/`py`/`go`/`rs`/`c`), calls only
  for TS/JS/TSX, explicit coverage, `.nocowboy`/fixture/generated scope;
- `baseline.test.ts` — stable-id baseline round-trip, new/legacy/fixed
  comparison, malformed-baseline rejection;
- `fixtures/` — the small A -> B -> A, UI -> Data, dead-export, unreachable and
  unsupported-language projects.
