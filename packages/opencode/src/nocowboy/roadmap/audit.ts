// Completion audit — the whole-roadmap functional audit.
//
// Merge gate (merge integrity) is cheap and lives inside worktree finish. This
// one is expensive and must see the merged trunk after the stage was marked
// done: it runs the project's full roadmap verifier, which executes the verify
// directives of every done feature. The harness calls it automatically when an
// audit is due and no stage is in progress; the completion_audit tool exposes the
// same runner for manual re-runs and status.
//
// The implementation lives in `./audit/`: paths, lock, verifier lifecycle,
// completion wave, scoped boundary, full sweep, reporting and scheduling. This
// file is the facade the rest of the harness imports.

export type {
  AuditInput,
  AuditMetricsSnapshot,
  AuditRun,
  AuditSkippedDirective,
  InReviewFailure,
  VerifyFeatureResult,
} from "./audit/types"
export { emptyRun } from "./audit/types"

export {
  auditTimeoutMs,
  commitInTrunk,
  head,
  readRoadmapFile,
  resolveAuditCommand,
  resolveFullAuditCommand,
  summarize,
  tail,
} from "./audit/paths"

export { acquireAuditLock, auditLockDir, auditLockPath, reapStaleAuditLocks } from "./audit/lock"
export type { AuditLockRecord } from "./audit/lock"

export { auditMetricsDir, readAuditMetrics, recordAuditMetrics } from "./audit/metrics"
export type { AuditMetricTotals } from "./audit/metrics"

export {
  killTree,
  liveVerifiers,
  readVerifierRecord,
  registerVerifier,
  unregisterVerifier,
  verifierRegistryDir,
} from "./audit/verifier-registry"
export type { VerifierRecord } from "./audit/verifier-registry"

export { procAlive, readProcStartTime, removeRegistryFile } from "./audit/procs"
export { installVerifierReaper, reapStaleVerifiers, stopOwnedVerifiers } from "./audit/verifier-reap"
export { abortReason, runVerifier } from "./audit/verifier-run"
export { describeDirective, describeSkippedDirectives, parseFailedIds, scanFailedIds } from "./audit/directives"
export { verifyFeature, verifyFeatureDirectives } from "./audit/verify-feature"
export {
  auditCheckpointFeatures,
  auditWaveFeatureLimit,
  checkMergeProofs,
  commitReviewMetadata,
  orderByDependencies,
  waveVerdict,
} from "./audit/promote"
export type { MergeProofCheck } from "./audit/promote"

export { formatResult } from "./audit/report"
export { run } from "./audit/runner"
export { auditAttemptFrom } from "./audit/attempts"
export { escalateRemediationPending, escalateStuckAudit } from "./audit/escalation"
export { runIfDue } from "./audit/scheduler"
export { worktreesBlockingAudit } from "./audit/worktrees"
