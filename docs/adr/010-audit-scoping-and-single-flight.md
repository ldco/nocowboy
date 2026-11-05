# ADR-010: Audit scoping and single-flight — two levels, one writer per root

**Status:** Accepted
**Date:** 2026-11-05
**Author:** NoCowboy Worker
**Related:** `packages/opencode/src/nocowboy/roadmap/audit.ts`,
`packages/opencode/src/nocowboy/roadmap/task-worktree.ts`,
`scripts/verify-roadmap.ts`, `docs/PRINCIPLES.md` (P2–P7), ADR-005 (durable
workflows)

## Context

On 2026-11-05 two roadmap audits ran concurrently on the same checkout. Both
executed `pnpm run build && pnpm run test:budgets`, `pnpm run db:reset` and
Playwright against the same `build/` directory and the same database. Each run
turned the other's intermediate state into a false FAIL. The self-heal consumed
those FAILs and re-opened features that were already `done`; the re-opens broke
two architecture gates and cascaded into further re-opens and re-runs.

The failure was not a bug in any single feature. It was a concurrency bug in the
verifier layer: a whole-roadmap audit is a *writer* of shared mutable state
(`build/`, the database, browser profiles), and the harness allowed two writers
on one working tree. Git already forbids that for the index and HEAD; the
verifier had no equivalent constraint.

Two things had to be decided together:

1. **Scoping** — which verification runs when. A cheap run after every merge and
   an expensive run at completion are different jobs, and paying the expensive
   price on every merge is itself a source of contention and timeouts.
2. **Exclusion** — a second audit of the same project must not start at all
   while the first is alive, rather than start and lose a race.

## Decision

### 1. Two audit levels, with different jobs

**Level A — merge-integrity audit (early signal).**
After `git merge --ff-only` in the trunk, `finish` in
`packages/opencode/src/nocowboy/roadmap/task-worktree.ts` calls
`runLevelAAudit`. It diffs the merge range (`git diff --name-only <onto> <tip>`)
and runs:

```
bun run scripts/verify-roadmap.ts --changed=<files changed by the merge>
```

`scripts/verify-roadmap.ts` interprets `--changed=<files>` through
`selectVerification` (`scripts/lib/roadmap-types.ts`): only verify directives
that point into the changed files are executed. This is a regression alarm for
this specific merge, not the release gate.

A level-A failure fails the **finish**: the merge stays in the trunk (it already
happened and reverting it silently would be worse), the item is **not** marked
`done`, and it remains `in_review` so the next full audit can judge it.

**Level B — whole-roadmap audit (final gate).**
`run` / `runLocked` / `runIfDue` in
`packages/opencode/src/nocowboy/roadmap/audit.ts`, with the command chosen by
`runIfDue` → `resolveAuditCommand(root, explicit?, scope)`:

| Moment | Scope | Command |
| --- | --- | --- |
| Actionable work still remains | `"active"` | `bun run scripts/verify-roadmap.ts --changed` (the active plan's completed features) |
| Only in-review work is left (completion) | `"all"` | `bun run scripts/verify-roadmap.ts --all` (active plan + finished archive) |
| Explicit manual `roadmap_audit(action="run")` | `"all"` unless overridden | same resolution; an explicit `command` always wins |

`runIfDue` computes `scope = summary.actionable.length > 0 ? "active" : "all"`.
The active pre-flight is intentionally not file-targeted; file targeting is the
pre-commit/level-A path. Both pre-flight forms are cheap; the archive sweep is
only paid when nothing is left to start.

Rationale: the two levels answer different questions. Level A answers "did this
merge regress a done feature?" and must be cheap and immediate. Level B answers
"is the whole roadmap still green?" and is expensive, so it runs at completion
or on explicit request. Neither replaces the other: level A does not see the
archive, and level B does not run per merge.

### 2. Single-flight, keyed by project root

`audit.ts` provides:

- `auditLockDir()` — `NOCOWBOY_AUDIT_LOCK_DIR`, else
  `Global.Path.data/roadmap-audit-locks`.
- `auditLockPath(root)` — `sha1(root)` truncated to 16 hex chars, plus `.lock`.
- `acquireAuditLock(root)` — creates the lock file atomically with
  `flag: "wx"` and writes `AuditLockRecord { pid, starttime, root, at }`.
- `lockOwnerAlive(record)` — the pid must be alive **and** the kernel start time
  from `/proc/<pid>/stat` (field 22) must match `record.starttime`. A reused pid
  is therefore a different owner. On a platform without `/proc`, an alive pid
  with an empty recorded starttime is the best evidence available.
- `reapStaleAuditLocks()` — on startup, removes lock files whose owner is dead,
  never the lock this process holds.

Behaviour:

- **Live owner** → the second `run` returns `busy: true` **without spawning** a
  verifier. `runIfDue` converts that into `{ pending: true, ran: false }` and
  records **no attempt**, so the replay guard is not advanced by a busy result;
  the running audit owns the verdict.
- **Dead owner, reused pid, or unreadable lock** → the slot is reclaimed once
  (remove + atomic re-create). A lost race after reclaim also returns busy.
- **Release** → `finally` always removes the lock, so a normal exit never leaks
  it. A SIGKILL'd process leaks the file, which the liveness check and
  `reapStaleAuditLocks` handle on the next run.

`reapStaleVerifiers` is the complementary mechanism for the detached verifier
process itself: it uses the same on-disk registry plus `/proc/<pid>/stat`
starttime, so a detached verifier that survived an app SIGKILL is identifiable
and reclaimable rather than becoming a permanent ghost.

Rationale: the trunk is a single working tree — one HEAD, one index, one
`build/`, one database. `git merge` into it is already serialized by git.
The verifier mutates the same files, so two concurrent audits race and lie.
Single-flight mirrors git's own single-writer constraint at the verifier layer,
which is the layer that actually writes `build/` and the database.

### 3. Multi-developer and parallel model (explicit)

This decision is written down so it is not re-litigated:

- **Parallel stage work** happens in per-ticket git worktrees. Each worktree is
  a separate directory and therefore a separate physical root, a separate lock,
  and parallel execution. Worktrees do not contend on the audit lock.
- **Different developers** use different clones, hence different roots and
  different locks. There is no cross-developer blocking.
- **Only the trunk merge and the trunk-scoped audit are serialized**, because
  the trunk is one working tree. That serialization is the intended cost.
- **Known limit:** the lock key is the physical root. It does **not** protect
  state outside the root — a fixed port, an absolute shared database path, or a
  shared cache is not covered by a per-root lock. If the verifier ever reaches
  outside the root, the lock must key by that resource instead (see revisit
  triggers).

### 4. Explicit non-decision: level A does not move into the worktree yet

We deliberately do **not** run the level-A audit inside the worktree before the
merge at this time:

1. It requires `node_modules` and the full toolchain in every worktree — real
   setup cost and a new failure mode per stage.
2. The current batch width is about 4, and the trunk merge plus level A take
   seconds; the measured cost of trunk serialization does not justify it.
3. The fast-forward merge is cheap; moving the audit earlier does not make the
   merge cheaper.

This is a scoped postponement, not a rejection. The triggers below define when
it must be revisited.

## Consequences

**What becomes easier:**

- A concurrent audit request is a truthful "busy", not a second verifier and not
  a false FAIL. The cascade root cause is removed at the writer.
- The common path pays only for the changed files (level A) or the active plan
  (level-B pre-flight); the archive sweep is paid once, at completion.
- A level-A regression stops the stage from being promoted while the merge
  remains inspectable in the trunk.

**What becomes harder:**

- The trunk audit is single-writer, so a second actor must wait. This is
  intentional and bounded by the batch width.
- Two different scopes (`active` vs `all`) mean the verdict of a cheap run is
  narrower than the verdict of a completion run. A reader must not treat an
  active pre-flight pass as a whole-roadmap pass.
- The lock is best-effort on platforms without `/proc`: liveness falls back to
  pid existence and cannot detect pid reuse there.

**Risks and mitigations:**

- 🟡 **Stale lock after SIGKILL.** A leaked lock file is not fatal: the liveness
  check plus `reapStaleAuditLocks` reclaim it, and a reclaimed-then-raced slot
  returns busy rather than running twice.
- 🟡 **Shared resource outside the root** (fixed port, absolute DB path, shared
  cache) is outside the lock's protection. Named here; the trigger below forces
  a resource-keyed lock if it materializes.
- 🟡 **Busy result mistaken for "no audit needed".** `runIfDue` returns
  `pending: true, ran: false` and records no attempt, so the next turn retries;
  busy never promotes or re-opens anything.
- 🟡 **Level-A failure leaving a bad merge in the trunk.** The item stays
  `in_review` and level B judges it; the failure text names the changed files
  and the verifier tail, so the merge is attributable, not silent.

## Revisit triggers

1. Parallel stage finishing becomes a bottleneck — then move level A into the
   worktree (setup cost must be paid for a real reason).
2. Heavy verify directives become per-worktree — the cost model that justified
   the trunk-only level A no longer holds.
3. The database, a port, or a cache becomes shared across roots — then the lock
   must key by that resource, not by the physical root.
4. A platform without `/proc` becomes a supported target for concurrent runs —
   then pid-based liveness needs a stronger identity (e.g. a boot id or a
   heartbeat in the lock record).

## References

- `docs/PRINCIPLES.md` — P2 (incomplete ≠ failure ≠ success), P3 (reason names
  the offender), P4 (one audit per project), P5 (gate cost matches the
  decision), P6 (do not replay a failure on unchanged state), P7 (work starts
  only by intent)
- `packages/opencode/src/nocowboy/roadmap/audit.ts` — `run`, `runLocked`,
  `runIfDue`, `resolveAuditCommand`, `acquireAuditLock`, `auditLockDir`,
  `auditLockPath`, `lockOwnerAlive`, `reapStaleAuditLocks`, `reapStaleVerifiers`
- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — `finish`,
  `runLevelAAudit`
- `scripts/verify-roadmap.ts` — `--changed` (active plan), `--changed=<files>`
  (level A), `--all` (level B)
- `scripts/lib/roadmap-types.ts` — `selectVerification` (`changed` / `active` /
  `all`)
- `docs/adr/005-durable-workflows.md` — workflow durability and the
  no-silent-loss posture this builds on
