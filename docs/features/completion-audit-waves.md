# Completion Audit Waves

**Status:** done
**Roadmap id:** completion-audit-waves
**Touches:** `packages/opencode/src/nocowboy/roadmap/audit.ts`,
`roadmap/archive.ts`, `session/goal.ts`, `session/autopilot.ts`,
`tool/completion-audit.ts`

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
  of `timeoutMs`, or after `NOCOWBOY_ROADMAP_AUDIT_WAVE_FEATURES` features
  (0/undefined = unlimited). A stopped wave reports `partial: true`, stays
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

## How to verify

```bash
cd packages/opencode
bun test test/nocowboy/roadmap-audit-wave.test.ts \
         test/nocowboy/roadmap-audit-scope.test.ts \
         test/nocowboy/roadmap-audit-tool.test.ts \
         test/nocowboy/goal.test.ts
bun run typecheck
```

`test/nocowboy/roadmap-audit-wave.test.ts` covers: interruption is named and
blames nobody (T1), per-feature durable promotion (T2), a bounded wave resumes
from the remainder (T3), identical directives run once (T4), the goal keeps the
interrupted reason/streak (T6), a stuck audit escalates (T7), and dependencies
are verified first (T8). An interruption is modelled with `exit 130`, the same
`128 + signal` branch a killed verifier takes.
