# Incremental audit, cache and token budget

The audit never re-reads an unchanged tree. Three pieces make that true:

- `packages/opencode/src/nocowboy/audit/cache.ts` — persistent cache keyed by
  `(file hash, rule version, graph hash)`.
- `packages/opencode/src/nocowboy/audit/incremental.ts` — diff-mode zones over
  the knowledge graph (the changed file plus its callers and callees).
- `packages/opencode/src/nocowboy/audit/incremental-run.ts` — the budgeted
  runner and the detector seam.

```
bun run --cwd packages/opencode test nocowboy/audit/incremental
```

## Cache key and invalidation

```ts
key = sha256(path, fileHash, ruleVersion, graphHash)
```

Every component is part of the invalidation contract:

- `fileHash` — SHA-256 of the file content.
- `ruleVersion` — `ruleVersionDigest(detectors)`: sorted `id@version` of every
  detector that produced the cached findings. Bumping any detector version
  invalidates the entry.
- `graphHash` — `zoneGraphHash(file, index, hashOf)`: the file's one-hop zone
  (itself plus callers/callees) with each member's content hash and the
  relation edges induced by the zone. `generatedAt` and edge order are
  excluded, so two runs over the same tree produce the same key.

The store format is versioned (`AUDIT_CACHE_VERSION`). A cache written by
another version is discarded (a deliberate invalidation). Writes are atomic
(temp file + rename in the same directory), so a crash cannot truncate the
previous store. A corrupt or unreadable store degrades to a cold cache instead
of failing the audit, while `parseCache` still rejects malformed entries for
callers that need the raw format contract. A pure-hit run has no dirty entry
and does not rewrite the store. The store path is injectable
(`AuditCache.load(path)`); `AuditCache.memory()` is the no-persistence variant.

The result: a repeat run with no changes makes **zero detector calls**. For a
semantic detector that is zero LLM calls and zero tokens — the test suite
counts them explicitly (`test/nocowboy/audit/incremental/incremental.test.ts`).

## Diff-mode zones

`buildGraphIndex(snapshot)` indexes `import` and `call` edges by file.
`diffZone(changed, index)` returns:

- `changed` — the anchor files;
- `callers` — files importing or calling an anchor;
- `callees` — files an anchor imports or calls;
- `files` — the union, which is the diff-mode target set.

`incrementalTargets(changed, index, available)` narrows that set to the audit
scope. A one-file change therefore re-checks only that file's zone; the
untouched remainder is neither targeted nor invalidated.

Because the zone's graph hash includes member content hashes, changing `a.ts`
invalidates `a.ts`, its importers and its imports — exactly one hop — and
nothing outside it.

## Detector seam

```ts
interface AuditDetector {
  id: string
  version: string
  detector: "deterministic" | "semantic" | "hybrid"
  estimatedTokens?: number
  run(input: AuditDetectorInput): AuditDetectorResult | Promise<AuditDetectorResult>
}
```

`estimatedTokens` is charged before the detector starts, so the budget can
refuse an expensive check instead of overrunning it. `run` reports actual
`tokensUsed` and `llmCalls`; a cache hit skips `run` entirely, which is why an
unchanged re-run reports `llmCalls: 0`. Tests inject a fake semantic detector.

## Budget and exit codes

`runIncrementalAudit({ root, detectors, budget, changed?, cachePath?, graph?,
files? })` enforces `maxTokens` and `maxDurationMs`. On exhaustion it stops
before the next check and returns:

- `budget` — limits, used tokens, elapsed time, `exhausted`, `reason`
  (`"tokens"` / `"time"`);
- `coverage` — `totalFiles`, `checkedFiles`, `uncheckedFiles`,
  `totalChecks`, `completedChecks`, and the full `unchecked` list of
  `(path, detectorId, reason)` entries;
- `findings` — everything checked before the stop;
- `complete: false` and `exitCode`.

| exit code | meaning |
|---|---|
| `0` | every target checked, no findings (`AUDIT_EXIT_CLEAN`) |
| `1` | every target checked, findings present (`AUDIT_EXIT_FINDINGS`) |
| `2` | incomplete for a non-budget reason: detector error or unreadable file (`AUDIT_EXIT_INCOMPLETE`) |
| `3` | budget exhausted, partially checked (`AUDIT_BUDGET_EXHAUSTED_EXIT_CODE`) |

Exit `3` is emitted even when no finding was produced: a partial run is never
reported as clean. Files completed before the stop are cached, so the next run
resumes from the cache instead of repeating paid work.

## Scope

The runner's default scope is `listAuditSourceFiles(root)` filtered to files
with a structured AST. The existing scope policy already excludes
`.nocowboy/**` harness worktrees, test fixtures and generated code, so a
worktree is never scanned as a second copy of the repository.

## Re-verification after audit #2

Re-checked on 2026-11-09 (audit #2 had reopened this feature, together with
five others, on a verify-directive failure that turned out to be a harness bug,
not a regression here).

The failure was the *cwd*, not the code. Audit #2 compiled the feature's
`{ type: "test", path: "packages/opencode/test/nocowboy/audit/incremental/incremental.test.ts" }`
directive into `bun test '<repo-root-relative path>'` and ran it with cwd = the
repository root. The root `bunfig.toml` sets
`[test] root = "./do-not-run-tests-from-root"`, so bun exits 1 before scanning:

```
Failed to scan non-existent root directory for tests: ".../do-not-run-tests-from-root"
```

`compileVerify` (`packages/opencode/src/nocowboy/roadmap/verify.ts`) now derives
the owning workspace package from the path layout (`<workspaceDir>/<pkg>/...`,
still pure — no `package.json` lookup) and compiles the directive to run from
that package root:

```
cd 'packages/opencode' && bun test 'test/nocowboy/audit/incremental/incremental.test.ts'
```

A path outside every workspace package keeps the root-relative form. Pinned by
`test/nocowboy/roadmap/verify.test.ts`. Run from the repository root, the
compiled form passes (`7 pass` in that suite), while the pre-fix
`bun test 'packages/opencode/test/nocowboy/roadmap/verify.test.ts'` still exits
1 with the scan error above.

Evidence on this tree:

| command (cwd = `packages/opencode`) | result |
|---|---|
| `bun test test/nocowboy/audit/incremental/incremental.test.ts` | 19 pass, 0 fail, 105 `expect()` calls |
| `bun test test/nocowboy/roadmap/verify.test.ts` | 7 pass, 0 fail, 14 `expect()` calls |
| `bun run typecheck` | exit 0 |

End to end through the fixed compiler: `compileVerify` produced the commands
above for this feature, and all three of its directives (the incremental
suite, the compiler suite, and `test -f` on this document) exit `0` when
executed from the repository root.

All six acceptance criteria are exercised by `incremental.test.ts`: the
zero-LLM repeat run, one-hop diff-zone invalidation, diff-mode graph neighbours,
budget exhaustion with coverage plus the unchecked list and exit code, and cache
invalidation on a rule-version or graph-hash change. No source change under
`src/nocowboy/audit/incremental` was needed.
