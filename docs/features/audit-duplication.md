# Normalized-AST duplicate detector

> Part of the audit contract for v1.23.0. This document is the human-readable
> counterpart of `packages/opencode/src/nocowboy/audit/rules/duplication.ts`.

## Description

Text search for duplicated code catches formatting and misses copy-paste with
renamed variables. The duplicate detector compares behaviour, not form: it
parses every source file into a tree-sitter AST, erases identifiers and
literals, hashes sliding token windows, and reports the maximal duplicated
blocks as `file:line` pairs. It is deterministic, runs without an LLM, and
reuses the existing source walker and tree-sitter parser layer.

Registry entry:

| Field | Value |
|---|---|
| language | `typescript` |
| rule id | `duplication/normalized-ast` |
| version | `1.0.0` |
| scope | `{packages/opencode,packages/core,packages/llm}/src/**/*.ts` |
| detector | `deterministic` |
| autofixable | `false` |

## Algorithm

1. **Token stream.** `@nocowboy/indexing` parses a file with tree-sitter and
   returns a pre-order walk of every syntax node: node type, start line, end
   line, and whether it has children. The file-root node (`program`, `module`)
   is skipped so matches anchor at the first real declaration instead of line 1.
2. **Normalization.** Comments are dropped. Identifier nodes (`identifier`,
   `type_identifier`, `property_identifier`, every `*_identifier`) collapse to
   `$identifier`; literal leaves (`number`, `string`, booleans, regex,
   `*_literal`, string fragments, …) collapse to `$literal`. Structural node
   types — keywords, operators, punctuation, declarations — are kept verbatim.
   Two renamed copies therefore have identical streams, while `a + b` and
   `a * b` do not.
3. **Sliding window hash.** Every window of `threshold` tokens is hashed with a
   rolling polynomial hash over interned token types. The default threshold is
   **100 tokens** (`DEFAULT_TOKEN_THRESHOLD`), matching the common copy-paste
   tooling convention; callers may set any integer `>= 2`.
4. **Clustering.** Inside a hash bucket only the first window of a run is an
   anchor, and it is paired with the next non-overlapping occurrence. This keeps
   work proportional to the number of copies instead of the square of the window
   count. Each anchor match is extended token by token to its maximal length.
   Shifted windows of the same block are contained in the extended match and are
   skipped, so one duplicated region produces one reported pair.
5. **Findings.** Each pair becomes one `AuditFinding` at the first occurrence
   (`path`/`line`), with both anchors and the exact token/line size in `evidence`
   and `message`. `symbol` combines the second anchor and the token count so
   distinct pairs keep distinct stable ids.

## Configuration

```ts
import { detectDuplication } from "@/nocowboy/audit/rules/duplication"

const report = await detectDuplication({
  root: process.cwd(),      // repository root
  threshold: 100,           // normalized tokens per window
  exclude: ["**/generated/**"], // omit to use the defaults; [] scans everything
})
```

`DEFAULT_EXCLUDE_PATTERNS` excludes `node_modules`, build output, coverage,
`fixtures`/`__fixtures__`, `generated`, `*.generated.*`, `*.gen.*` and `*.d.ts`.
Passing `exclude` replaces the default list. Globs support `**`, `*` and `?` and
match repository-relative forward-slash paths.

| Option | Default | Meaning |
|---|---|---|
| `root` | required | Repository root; result paths are relative to it |
| `threshold` | `100` | Window size in normalized tokens (`>= 2`) |
| `files` | `listSourceFiles(root)` | File discovery override (tests) |
| `exclude` | `DEFAULT_EXCLUDE_PATTERNS` | Path globs to skip |

`detectDuplication` returns:

```ts
interface DuplicationReport {
  pairs: DuplicatePair[]        // a/b anchors, tokens, line span
  findings: AuditFinding[]      // one contract finding per pair
  scannedFiles: number          // files that produced a token stream
  excludedFiles: number         // files skipped by a pattern
  tokens: number                // normalized tokens hashed
}
```

## Performance

The tree-sitter walk is cached per file extension, so each language WASM is
loaded once per run. A full scan of this repository (≈2.5k TypeScript files,
≈5M normalized tokens) takes roughly 10–12 seconds on the development machine,
well inside the 60-second budget. The performance test in
`test/nocowboy/audit/duplication/duplication.test.ts` measures the real scan and
asserts the bound.

## Tests

| AC | Test |
|---|---|
| Renamed copy-paste is detected (critical) | `normalized AST → renaming identifiers…` and `duplicate detection → catches copy-paste…` |
| Literals normalize | `normalized AST → literals normalize…` and `duplicate detection → two blocks with different literals…` |
| Threshold configurable, below it silent | `duplicate detection → threshold is configurable…` |
| Report has `file:line` pair and block size | `duplicate detection → the report carries both file:line anchors…` |
| Exclusions by path | `path exclusions → generated paths…` and the glob unit test |
| Full run ≤ 60 s | `repository performance → full repository scan…` |
| Rule registered | `rule registry → the duplication rule is part of the core catalog` |

Fixtures live under `packages/opencode/test/nocowboy/audit/duplication/fixtures/`
and are excluded from a default repository scan by the `fixtures` pattern.
