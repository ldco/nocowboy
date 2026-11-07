# Audit merge gate — incremental cache

The merge gate used to pay a full graph audit on every audit-scope commit:
language detection, a tree-sitter AST pass over the whole repository, the global
graph rules, then per-file language-pack scans. On this repository that is
**~55 s per gate run**. Repeated runs on an unchanged tree paid it again.

`audit/incremental-run.ts` already shipped a persistent `AuditCache`
(`audit/cache.ts`, key = path + file hash + rule version + graph hash) but no
consumer called it. This change **connects** that store to
`runAuditWorkflow` — it does not add a second cache.

## What runs now

```
runMergeGate ──▶ runAuditWorkflow(cachePath = .nocowboy/audit/workflow-cache.json)
                    │
                    ├─ hit  → replay findings + target set, skip detectors
                    └─ miss → graph audit + pack scans → store → save
```

- `audit/workflow-cache-key.ts` derives the run key (tree fingerprint and rule
  version); `audit/workflow-cache.ts` opens the existing `AuditCache` and
  (de)serialises the run payload.
- `runAuditWorkflow` gained an opt-in `cachePath` (`null` disables). Omitted
  means no cache, so every existing caller is unchanged.
- `runMergeGate` passes the default gitignored path; a caller can override or
  disable it.
- The result exposes `cache: { path, hit }` so a warm run is observable, never
  inferred.

## Cache key

One entry represents one whole run, stored under the synthetic path
`<audit-workflow>` (the store keeps one record per path, so a new run key
evicts the previous one):

```text
fileHash    = sha256(config, treeFingerprint, ruleVersion)
ruleVersion = sha256(engine revision, every CORE_RULES language/id@version,
                     clean-corpus digest, graph constants, baseline content,
                     config)
graphHash   = treeFingerprint
path        = "<audit-workflow>"
```

`treeFingerprint` hashes the **content of every audit source file** plus every
workspace `package.json` (root and `packages/**` up to depth 3) and the file
list itself. The graph and the language packs are pure functions of those
bytes, so a whole-tree digest is a sound — if deliberately over-invalidating —
dependency fingerprint. The fingerprint is intentionally not per-file: the graph
rules are global, and a cheaper set would risk missing an input.

`config` carries mode, the sorted changed list, an explicit scope, the language
filter, and the `includeGraph` / `includeLanguagePacks` /
`failOnUncoveredChanged` flags.

### Invalidation

| change | key part that moves |
| --- | --- |
| any audited file or workspace manifest | `treeFingerprint` |
| added/removed audit file | `treeFingerprint` (file list participates) |
| any rule id or version, clean corpus, graph constants, engine revision | `ruleVersion` |
| baseline content | `ruleVersion` |
| mode, changed list, scope, language filter, flags | `config` / `fileHash` |

A semantic pass (`options.semantic`) and `updateBaseline` are never cached: the
first is non-deterministic and spends tokens, the second is an explicit write.

## Why a warm run cannot report a false clean

The cache is authoritative only when **every** input that a fresh scan reads is
byte-identical:

1. The key includes the whole-tree content fingerprint, not a per-file shortcut,
   so a change anywhere rejects the entry.
2. The baseline is in the key, and the ratchet is recomputed from the *current*
   baseline on every replay — the cached entry holds raw findings, not a
   verdict.
3. A missing or malformed payload (`parseWorkflowCacheMeta`) is a miss, not a
   partial pass; the run rescans.
4. The cache stores the detector pass before precision containment, so the
   precision/ratchet classification is recomputed per run, not replayed.
5. Exit codes, blocker counts and coverage are derived from the replayed
   findings and the current baseline, exactly as in a cold run.

## Cache file

- Path: `.nocowboy/audit/workflow-cache.json`.
- Gitignored: `.nocowboy/` is ignored, and `.nocowboy` is also excluded from the
  audit walker, so the cache can never enter findings or the baseline.
- Written atomically (`write-then-rename`); a corrupt store degrades to a cold
  run.
- Store format `AUDIT_CACHE_VERSION = 2` adds an optional per-entry `meta`
  payload (opaque string, not part of the key) used for the run's target set and
  graph summary. Entries from version 1 are discarded.

## Measurement

Same tree, same changed file, `runMergeGate({ root, changed:
["packages/opencode/src/nocowboy/audit/cache.ts"] })`, run cold then warm on this
machine:

Two back-to-back `runMergeGate` calls on this worktree, with the cache file
removed before the cold run:

| run | wall time |
| --- | --- |
| cold (graph audit + pack scans + store) | **61,746 ms** |
| warm, unchanged tree (cache hit) | **99 ms** |

Both returned the same verdict (`outcome: clean`, `audited: 10`, `blockers: 0`).
Across repeated measurements of the same code the cold gate ranged
47.5–61.7 s (machine/load dependent) while the warm replay stayed at 99–103 ms —
~500× faster and well under the 5 s target.

Fixture-sized check (`repo-defect`, full python run):

| run | wall time |
| --- | --- |
| cold | 50 ms |
| warm | 1 ms |

## Tests

`packages/opencode/test/nocowboy/audit/workflow/workflow-cache.test.ts`:

- an unchanged rerun replays findings, ratchet, coverage groups and target set,
  and does not rewrite the store;
- editing an audited file invalidates the entry, and the newly introduced
  confirmed finding still blocks (no false clean);
- changing the baseline invalidates the entry and the ratchet uses the new
  baseline; the gate never rewrites the tracked baseline;
- a changed manifest and a changed rule set move the fingerprint / rule version;
- a malformed payload degrades to a cold rescan with identical findings;
- the cache path lives under the gitignored `.nocowboy/` state directory.

## Verification commands

```bash
bun run --cwd packages/opencode test nocowboy/audit/incremental nocowboy/audit/workflow
bun run --cwd packages/opencode typecheck
bun run scripts/audit-ci.ts --staged
```
