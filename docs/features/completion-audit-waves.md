# Completion Audit Waves

**Status:** done
**Roadmap id:** completion-audit-waves
**Touches:** `packages/opencode/src/nocowboy/roadmap/audit.ts`,
`roadmap/audit-attempts.ts`, `roadmap/archive.ts`, `session/goal.ts`,
`session/autopilot.ts`, `tool/completion-audit.ts`

## Problem

A completion audit used to verify every merged feature, then settle the whole
batch at once. Two failures followed from that shape:

1. **No durable progress.** `verifyFeatureDirectives` returned
   `{ cancelled: true }` on the first cancel/signal/timeout and threw away the
   results it already had. On PuppetMaster4 that meant 17 runs × ~360 s =
   2 h 03 min with **zero promotions**: a 43-feature scope never reached its
   last directive, so the whole batch was discarded.
2. **A silent spin.** The interruption was not named in the verdict, and
   `goal.read()` dropped `interrupted` from `Goal.audit`. `auditAttemptNeeded`
   therefore treated the failed attempt as a real verdict and told the model to
   run `completion_audit(action="run")` again — forever, at the same HEAD.
   `settleReviews` additionally wrote `review.audit.ok = false` to merged rows
   nobody had verified.

## Behavior

- **Wave.** `runCompletionWave` (completion mode only) verifies one feature and
  settles it immediately: a pass promotes it (durable on disk), a failure
  returns it, a done row that regressed is re-opened. The wave stops only
  **between** features.
- **Order.** Dependencies are verified before their dependents, because a merge
  changes the surface under a dependent.
- **Gates once.** `checkMergeProofs` and the `batch-review` ledger are read once
  per wave, not per feature. A row without a merge proof in the trunk is
  returned and never promoted.
- **Checkpoints.** Every `NOCOWBOY_ROADMAP_AUDIT_CHECKPOINT_FEATURES` (default
  8) processed features the wave archives terminal rows and commits the
  roadmap metadata. The final flush runs at the end of the wave.
- **Stop limits.** The wave stops when the remaining time budget is below 20 %
  of `timeoutMs`, when the measured average cost of the features already
  verified no longer fits into the remaining budget after that margin, or after
  `NOCOWBOY_ROADMAP_AUDIT_WAVE_FEATURES` features (0/undefined = unlimited). The
  measured projection is the automatic form of a hand-set wave size: starting a
  feature that cannot finish burns its whole cost and yields no verdict, so the
  wave cuts between features instead. A stopped wave reports `partial: true`, stays
  `ok: true` when nothing failed, and the next run resumes from the remaining
  merged rows. `Goal.audit.partial` keeps the audit due at the same state.
- **Dedup.** Identical compiled commands run once per `run()` (`Map<cmd,
  result>`), so a shared directive (e.g. typecheck) is paid once.
- **Named interruption.** `runVerifier` returns `cancelReason` (`signal.reason`,
  `signal N` for exit 128+n, `timeout after Nms`). `AuditRun` carries
  `interruptedReason`; `runScoped`, the wave and the full path put it in a
  warning, and `formatResult` prints `interrupted: <reason>`. Unverified rows
  are never written as `ok: false` and never returned.
- **Bounded retry.** `auditAttemptNeeded` stops the automatic retry after 3
  consecutive interrupted attempts at the same `(head, done, mode)` and
  `auditInstruction` renders a P1 escalation naming the cause and the cure —
  with no `completion_audit(action="run")` instruction.
- **Metrics** are recorded only for the items an audit actually moved
  (`promoted` + `returned`), never for the whole merged batch.

## Cross-session attempt memory

The bounded retry above lived only in `Goal.audit`, and a goal file is **per
session**. Resuming a roadmap writes a fresh goal (`GoalService.set`) with
`preflight: true` and no `audit`, so the harness saw "never audited" and started
the same 43-feature sweep from zero — the 17-run spin survived every restart.

- **Durable record.** Every attempt that started is appended to
  `Global.Path.data/roadmap-audit-attempts/<sha1(root)>.json` (override:
  `NOCOWBOY_AUDIT_ATTEMPTS_DIR`): `head`, `done`, `mode`, `ok`, `interrupted`,
  `interruptedReason`, `interruptedStreak`, `partial`, `promoted`, `returned`,
  `remaining`, `scopeSize`, `durationMs`, `buildId`, `escalated`. The ring keeps
  the last 10 attempts and is replaced atomically (write temp + rename).
- **The gate reads it.** `effectiveLast` returns the newer of the goal verdict
  and the durable attempt **for the same `(head, done, mode)`**; a scoped PASS
  never hides a failing completion sweep. The streak is also counted against it,
  so the first attempt after a resume continues the sequence instead of
  restarting at 1.
- **The re-arm inherits.** `GoalService.set` for a roadmap goal copies `audit`
  and `mergedSinceAudit` from the most recent run of the same project
  (`Goal.project`) **that has a verdict** — freshest `audit.at` wins; recency is
  only the fallback when the project never audited. A resume-armed goal without
  an audit must not shadow the interrupted verdict of the run before it.
- **Stuck is refused, not retried.** After 3 interruptions at one state
  `runIfDue` does not start the audit, `completion_audit(action="run")` refuses
  unless `force: true`, and a P1 escalation is filed once per state
  (`escalated` flag; the memory endpoint is best-effort and never blocks).
- **Progress re-arms.** A promotion changes `done`, so the next interruption is
  attempt one of a new sequence: an interrupted wave resumes from the remainder.
- **Status names it.** `completion_audit(action="status")` prints
  `last attempt (project): interrupted #3 at head <sha>, done <n>, mode
  completion, 0/43 promoted — <reason>`, and the inherited verdict itself reads
  `last audit: INTERRUPTED #3 (<reason>)` instead of a generic `FAIL`.

## How to verify

```bash
cd packages/opencode
bun test test/nocowboy/roadmap-audit-wave.test.ts \
         test/nocowboy/roadmap-audit-scope.test.ts \
         test/nocowboy/roadmap-audit-tool.test.ts \
         test/nocowboy/goal.test.ts test/nocowboy/goal-persistence.test.ts
bun run typecheck
```

`test/nocowboy/roadmap-audit-wave.test.ts` covers: interruption is named and
blames nobody (T1), per-feature durable promotion (T2), a bounded wave resumes
from the remainder (T3), identical directives run once (T4), the goal keeps the
interrupted reason/streak (T6), a stuck audit escalates (T7), and dependencies
are verified first (T8). An interruption is modelled with `exit 130`, the same
`128 + signal` branch a killed verifier takes.

`roadmap-audit-scope.test.ts` covers the cross-session half: a fresh goal plus a
persisted 3-interruption record refuses the sweep and files the P1 once, a new
HEAD re-arms it and promotes, and a scoped PASS does not shadow a failing
completion attempt. `goal-persistence.test.ts` covers the inherited
`audit`/`mergedSinceAudit`, the verdict-over-recency rule and its project
scoping. `roadmap-audit-tool.test.ts` covers the manual refusal (`force`
overrides) and the status line. `roadmap-audit-wave.test.ts` T9 covers the
measured budget: a wave promotes the first feature, leaves the second merged for
the next run, and never writes a verdict to a feature it did not verify.
