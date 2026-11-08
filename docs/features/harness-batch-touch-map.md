# harness-batch-touch-map — deterministic touch-map precheck

Status: implemented on `task/harness-batch-touch-map`.

`depends_on` proves *declared* independence, not file independence. Two items
with no declared dependency can still edit the same file, the same subsystem, or
a file and its one-hop importer. A per-item reviewer never sees that, and audit
#2 only sees it after both merges. This stage adds the cheap deterministic check
in between: git diff + import graph + declared fields, no model.

## What changed

### New module: `packages/opencode/src/nocowboy/roadmap/touch-map.ts`

One pure function computes the map; everything else derives from it:

- `buildTouchMap({ items, neighbors, width })` — compares each item's **zone**
  (declared ticket files/subsystem + actual changed paths) and its one-hop graph
  expansion. Every unordered pair gets exactly one reason:
  `no overlap`, `shared file`, `shared neighbor`, `declared dependency`
  (priority in that order, declared dependency first).
- `interactionSurface(map)` — the single derivation of the 1.27.0 `batch-review`
  surface: the windows plus the pairs that actually interact. No phase
  re-implements the overlap rule.
- `serializeTouchMap` / `parseTouchMap` — canonical JSON (arrays sorted, keys
  fixed). Same tree → byte-identical map; corrupt state degrades to "no map".
- `parseDeclaredZone` / `readDeclaredZone` — reads the ticket's declared zone:
  explicit `zone:`/`files:` lines first, then the inline-code paths under
  `## Точки кода` / `## Files` / `## Zone`, then the whole ticket as a fallback.
  Wildcards and absolute paths are dropped; a `source` outside the repo is
  refused.
- `importNeighbors(root, files)` — one-hop importers/importees from
  `buildImportGraph`, both directions, sorted. `.nocowboy/` worktree copies are
  excluded so a stage worktree cannot pollute the trunk graph.
- `writeTouchMapState` / `readTouchMapState` / `previousChangedPaths` —
  `.nocowboy/worktrees/.touch-map.json` (git-excluded), the "previous touch map"
  that enriches the next batch selection.
- `renderInteractionSurface` — compact deterministic tool output.

Windows are assigned greedily in input (roadmap) order: an item goes into the
first window that has room and no overlap with its members; otherwise it opens
a new one. Disjoint items therefore fill the full width W; overlapping items are
serialized into different windows.

### Batch selection: `packages/opencode/src/nocowboy/session/autopilot.ts`

- `RoadmapSummary` gains optional `zones` and `dependencies`.
- `readRoadmap` attaches each startable item's declared zone: the ticket's
  files/subsystem plus the changed paths from the previous touch map. Only
  `ready` + `unblock` items are read — an item that is not startable cannot be
  compared at selection, and reading every ticket in a large roadmap would add
  I/O to every turn for no decision.
- `batch()` now returns the **first touch window**: when two ready items declare
  an overlapping zone, the first is started and the second is deferred to a
  later batch. No declared zone → the old roadmap-order width behavior is kept.
- `batchTouchMap(summary, width)` exposes the same map for tests and for the
  review layer; `batch()` delegates to it, so selection has one implementation.

### Merge time: `packages/opencode/src/nocowboy/roadmap/task-worktree.ts`

`finishQueue` (several ids) now builds the batch's actual touch map **before**
touching the stack:

- changed paths per item = `git diff --name-status <recorded base> <task branch>`
  ∪ `git status --porcelain --untracked-files=all` in the worktree (a worker
  that has not committed yet still has its zone there; `prepareStack` commits
  exactly that state);
- declared zone from the roadmap feature's `source` ticket, declared
  `depends_on`, and one-hop import neighbours of all changed paths;
- the queue runs `runMergeQueue` **once per window**, in order. The next window
  rebases on the trunk the previous one produced, so shared-file/shared-neighbour
  items are never verified or merged as one concurrent unit. Within a window the
  existing prefix bisection still isolates a red branch, so a failure cannot
  block disjoint peers;
- `FinishQueueResult.interaction` carries the surface; it is also persisted to
  `.nocowboy/worktrees/.touch-map.json`, which is exactly what 1.27.0
  `batch-review` reads. `worktree(action="queue")` prints it and puts it in the
  tool metadata.

The graph is the trunk graph. A file that exists only on a branch has no
neighbours until it merges — a miss, never a false "no overlap", because the
direct file intersection is still checked. A branch rebased onto a neighbour by
an interrupted queue can over-report changed paths; that only serializes more,
never less. No reopen is needed when serialization already separates the items:
the existing `FAIL <id>` bisection still isolates a genuinely red branch.

## Acceptance criteria — where each is met

| AC | Implementation | Test |
|----|----------------|------|
| Two items with a shared changed file never merge concurrently; serialized, reason recorded | `finishQueue` splits windows; `interaction.overlaps` records `shared file` + exact paths | `touch-map.test.ts` → "serializes two items that share a changed file…" and "merges items that share a changed file in different windows" |
| One-hop graph overlap is caught like a direct overlap | `expandedZone` + `importNeighbors`; reason `shared neighbor` | "catches a one-hop graph neighbour exactly like a direct overlap" and "catches a shared one-hop import neighbour from the real graph" |
| Disjoint items keep full width W | greedy window fill, `width` clamp | "keeps disjoint items at full width W in one window" + `Autopilot.batch` test + "keeps disjoint items in one window" |
| Touch map is deterministic; no LLM | pure `buildTouchMap`, sorted output, canonical serialization; module imports only git/graph/declared data — no model call | "produces byte-identical output for the same tree", "ignores neighbour-record insertion order", round-trip test |
| Result is the 1.27.0 batch-review interaction surface, single source | `interactionSurface(map)` is the only derivation; it is returned in `FinishQueueResult.interaction` and persisted | "exposes the same map for batch-review instead of a second heuristic", persisted-state assertion in the queue test |
| Tests: shared file, shared one-hop, disjoint, declared dependency | — | all four in `touch-map.test.ts` |

## Verification

Targeted tests (from `packages/opencode`):

```
$ bun test test/nocowboy/touch-map.test.ts test/nocowboy/autopilot.test.ts \
    test/nocowboy/roadmap-merge-queue.test.ts test/nocowboy/task-worktree.test.ts \
    test/nocowboy/worktree-tool.test.ts

181 pass
0 fail
909 expect() calls
Ran 181 tests across 5 files. [16.00s]
```

Root typecheck (no cache):

```
$ bun turbo typecheck --force

 Tasks:    14 successful, 14 total
Cached:    0 cached, 14 total
  Time:    8.533s
```

`bun run typecheck` (the root script) is the same 14 successful tasks (the plain
run reported `14 successful, 14 total`; the forced run above proves no stale
turborepo cache was involved).

## Files

- `packages/opencode/src/nocowboy/roadmap/touch-map.ts` (new)
- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts`
- `packages/opencode/src/nocowboy/session/autopilot.ts`
- `packages/opencode/src/nocowboy/tool/worktree.ts`
- `packages/opencode/test/nocowboy/touch-map.test.ts` (new)

Not touched (trunk owns them): `docs/roadmap.json`, `docs/ROADMAP.md`,
`CHANGELOG.md`, `scripts/generate-docs.ts`.
