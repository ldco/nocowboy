# ADR-018: Trunk-drift gate — harness runtime state and declared docs are metadata, foreign code is not

**Status:** Accepted
**Date:** 2026-11-12
**Author:** NoCowboy Architect
**Related:** ADR-011, `packages/opencode/src/nocowboy/workspace/lease.ts`,
`packages/opencode/src/nocowboy/roadmap/task-worktree.ts`,
`packages/opencode/src/nocowboy/roadmap/auto-merge.ts`,
`packages/opencode/src/nocowboy/roadmap/metadata.ts`,
`packages/opencode/src/config/config.ts`

## Context

A roadmap stage must not merge over a trunk that a foreign writer changed. That
is the whole point of `WorkspaceLease.assertTrunkStable`: it compares the trunk
against the run's last observed point and refuses a merge when the diff leaves
the roadmap metadata paths.

The gate fired on PM4's `doc-03-agents-md-false-facts` and the conductor could
not get out: the reported drift files were `.gitignore`, `docs/README.md` and
`public/llms.txt`, the item's worktree was irrelevant, and the message told it
to "resolve the blocker inside the worktree". Five defects were found:

1. **The admission list is narrower than the harness's own writes.**
   `assertTrunkStable` defaults to `isRoadmapWritePath` (8 paths).
   `isHarnessStatePath` (`.nocowboy/audit/**`) already existed and was applied
   in `classifyTrunkChanges` and the post-merge audit, but never passed into the
   drift gate. In a project that does not gitignore `.nocowboy/`, the harness
   blocked the merge on a file it wrote itself during that same merge.
   (`lease.ts:824`, `task-worktree.ts:504`, `task-worktree.ts:2098`.)
2. **The project's own generated docs are not covered.** The harness ran only
   `roadmap:generate` / `generate-docs` (`docs-regen.ts:33`). PM4's
   `docs:generate` also writes `docs/README.md` and `public/llms.txt`
   (`scripts/lib/docs-index.mjs`). Every regeneration of those files re-armed
   the gate for the next merge — a structural trap for any project with its own
   docs generator.
3. **The stop reason has no `drift` class.** `mergeStopReason` mapped everything
   that was not conflict/audit/verify to `"blocked"`, and `digestEvents` then
   said "Resolve the blocker above inside the worktree, then review and approve
   the item again" — both halves wrong: the cause is the trunk, and the review
   verdict is still valid. (`auto-merge.ts:354`, `auto-merge.ts:765`.)
4. **No loop guard.** The durable event file is consumed exactly once
   (`takeMergeEvents`), so the same text appearing five times meant five real
   retries. Nothing told the conductor that a retry cannot help.
5. **The message is not actionable.** It named the files and `since → head` but
   did not separate committed from uncommitted changes and gave no recovery
   commands. The conductor concluded it should `git reset --hard` and revert its
   own administrative commits — a data-loss path that must not be reachable
   from an error string.

Two sources of truth for the same idea already existed
(`ROADMAP_DOC_PATHS`, 7 paths, and `ROADMAP_WRITE_PATHS`, 8 with
`docs/backlog`).

## Decision

### 1. The gate stays generic; admission is supplied by the caller

`WorkspaceLease.assertTrunkStable(root, allowed?)` keeps its default
(`isRoadmapWritePath`) and `finish` passes the full predicate
`isAllowedTrunkPath(file, roadmap)` — built-in roadmap metadata ∪ harness
runtime state ∪ project-declared metadata. `lease.ts` does not import the
roadmap module, so the dependency direction stays `roadmap → workspace`.

The same predicate is the ONE definition of "metadata" for the whole finish
transaction. It is applied where the harness separates its own writes from
foreign ones:

| Use | Predicate |
|---|---|
| trunk drift admission | `isAllowedTrunkPath` (metadata ∪ harness state ∪ declared) |
| stale-review check after the rebase | `isAllowedTrunkPath` — a metadata file that rode the stage commit must not read as "code changed since review" |
| committable trunk changes | `isCommittableTrunkPath` (roadmap views ∪ declared; `docs/backlog` and harness state are never committed) |
| post-merge dirty-trunk audit | harness state excluded |

The stale-review case was the second half of the PM4 trap: committing a declared
generated doc into the trunk before the rebase changed the reviewed tree, and the
stale gate refused the merge it had just prepared.

### 2. Harness runtime state is excluded locally, never by editing a tracked file

`ensureExcluded` now writes every directory in `HARNESS_RUNTIME_DIRS`
(`.nocowboy/worktrees`, `.nocowboy/audit`) to `<git-common-dir>/info/exclude`,
idempotently. Two invariants:

- never the whole `.nocowboy/` — that directory also holds real project files
  (`.nocowboy/rules/`, `.nocowboy/agent/`);
- never the project's tracked `.gitignore` — an ignore entry would itself be
  trunk drift, and a blanket ignore could mask foreign writes.

### 3. Declared metadata is explicit configuration, not inference

`nocowboy.json` gains a `roadmap` block:

- `metadata_paths: string[]` — extra repository paths a stage may change and
  commit (PM4: `docs/README.md`, `public/llms.txt`), normalized; absolute and
  escaping paths are refused;
- `metadata_generate: string` — the project command that regenerates them,
  run before the stage metadata commit alongside the built-in generator.

A path must be declared to be admitted; the gate never guesses. Declared paths
ride the same metadata commit as the roadmap status change, otherwise an
accepted generated file would stay untracked and re-arm the gate.

### 4. Drift is a first-class stop reason with a trunk instruction

`MergeStopReason` gains `"drift"` and `mergeStopReason` detects it from the
error text (`trunk drift`). The `finish` message separates committed files
(with `git log --oneline <since>..<head>`) from uncommitted/untracked paths and
states the recovery explicitly:

- the cause is the trunk, not the worktree; the worktree, branch and review
  verdict are untouched;
- bring the trunk back to the stage anchor or move those commits to their own
  branch;
- do **not** `reset --hard` and do **not** revert blindly — those commits may be
  real work;
- a file this stage legitimately generates belongs in
  `roadmap.metadata_paths`.

The conductor digest for `drift` no longer says anything about the worktree.

### 5. An identical retry is a loop, not a new attempt

`drainPending` records a durable fingerprint of the last stop
(`.nocowboy/worktrees/.sessions/merge-stop-streak.json`, error hashed so the
state file cannot become a verifier-output leak). The same `(id, reason, error)`
reported twice marks the event `repeat: true`; the digest then says the blocker
is unchanged and that the conductor must escalate to the human instead of
retrying. A successful merge clears the streak.

### 6. The gate is not weakened

`src/**`, an unknown file, or a foreign commit remain drift with or without a
project contract. There is no auto-revert, no blanket `.gitignore` allowance,
and no heuristic detection of generated docs. Re-anchoring the trunk after a
deliberate human change stays an explicit human action with an audit record.

## Alternatives

| Alternative | Verdict |
|---|---|
| Allow `.gitignore` in the drift gate | Rejected — an ignore rule can mask foreign files, exactly what the gate exists to catch |
| Auto-detect generated docs by running the project's scripts and diffing | Rejected — heuristic, slow, and it would hide real writes |
| Auto-revert foreign trunk commits | Rejected — destroys real work; this is the safe-looking path the conductor took |
| Move `isHarnessStatePath` into `lease.ts` | Rejected — pulls roadmap context into the lease primitive; the caller supplies admission instead |
| One shared path list for both `ROADMAP_DOC_PATHS` and `ROADMAP_WRITE_PATHS` | Deferred — `docs/backlog` is deliberately in the write list but not the auto-commit list; the ADR keeps those semantics and records the difference |

## Consequences

- A stage no longer blocks on the harness's own runtime state, in any project.
- Projects with their own docs pipeline stop living in perpetual drift once they
  declare `roadmap.metadata_paths` / `roadmap.metadata_generate`.
- The conductor gets a correct instruction and a repeat signal instead of a
  loop invitation.
- The safety invariant is intact: foreign code in the trunk still stops the
  merge, and the recovery path no longer suggests destroying history.

## Verification

- `packages/opencode/test/nocowboy/roadmap/metadata.test.ts` — normalization,
  admission, committability, config schema.
- `packages/opencode/test/nocowboy/workspace-lease.test.ts` — harness runtime
  state and declared docs pass the gate; `src/a.ts` and a foreign commit still
  drift; the default predicate still refuses the harness state.
- `packages/opencode/test/nocowboy/auto-merge-on-pass.test.ts` — drift is
  reported as a trunk blocker, the worktree survives, the digest carries the
  trunk instruction, and an identical retry is flagged `repeat`.
- `packages/opencode/test/nocowboy/task-worktree.test.ts` — a declared
  generated doc is refused without the contract and committed with it, and it
  does not make the review stale.
