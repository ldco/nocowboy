// Harness benchmark: the contract shared by the task set, recorded runs and the
// published result set. Nothing here executes a harness; a run is either a
// mocked dry run produced by `runner.ts` or a file recorded by a human, and the
// schema decides which claims each provenance may make.

export const TASK_KINDS = [
  "bugfix",
  "feature",
  "refactor",
  "multi-file",
  "test-writing",
  "audit",
  "codebase-qa",
] as const

export type TaskKind = (typeof TASK_KINDS)[number]

export const METRIC_IDS = [
  "checks",
  "human-interventions",
  "tokens",
  "cost",
  "wall-time",
  "context-retention",
  "defects-found",
  "audit-false-positives",
] as const

export type MetricId = (typeof METRIC_IDS)[number]

export interface ModelPolicy {
  /** Provider-qualified model id shared by every harness in the matrix. */
  id: string
  /**
   * Resolved provider snapshot. The protocol uses `resolve-at-run`; a real run
   * must replace it with the exact snapshot the provider served, so two runs are
   * only comparable when their snapshots match.
   */
  snapshot: string
}

export interface SamplingPolicy {
  temperature: number
  maxOutputTokens: number
  maxTurns: number
  timeoutMs: number
}

export interface BenchTask {
  id: string
  kind: TaskKind
  title: string
  /** Directory under `scripts/bench/fixtures/` holding repo/, prompt.md, check.mjs. */
  fixture: string
  model: ModelPolicy
  sampling: SamplingPolicy
  /** Metrics this task is graded on, in addition to the always-recorded ones. */
  metrics: readonly MetricId[]
}

export interface CheckEntry {
  name: string
  ok: boolean
  error?: string
}

/** Payload a fixture prints on its final `BENCH_CHECK {...}` line. */
export interface CheckReport {
  checks: CheckEntry[]
  /** Audit fixtures: how many defects were seeded and how many were matched. */
  defectsExpected?: number
  defectsFound?: number
  falsePositives?: number
  /** Q&A fixtures: answer probes (facts spread across files). */
  probesTotal?: number
  probesPassed?: number
}

export interface TaskResult {
  taskId: string
  kind: TaskKind
  status: "pass" | "fail" | "skipped"
  checksPassed: number
  checksTotal: number
  humanInterventions: number
  tokensInput: number
  tokensOutput: number
  costUsd: number
  wallTimeMs: number
  contextProbesPassed: number
  contextProbesTotal: number
  defectsExpected: number
  defectsFound: number
  auditFalsePositives: number
  failure?: string
  notes?: string
}

/**
 * What produced a run:
 * - `dry-run-mocked` — the runner applied a fixture's reference patch with no
 *   model call. It validates the runner; it never scores a harness.
 * - `manual-recorded` — a human executed the protocol and recorded the result
 *   in a file. It must carry an attestation and a resolved model snapshot.
 */
export type Provenance = "dry-run-mocked" | "manual-recorded"

export interface RunEnvironment {
  platform: string
  arch: string
  bun: string
}

export interface Attestation {
  recordedBy: string
  recordedAt: string
  method: string
}

export interface RunResult {
  schemaVersion: 1
  harness: string
  harnessVersion: string
  /** Human-readable label; the matrix points at the non-control run. */
  label: string
  /**
   * A negative control is an intentionally failing run used to prove that
   * failures are published. It never becomes a harness's matrix entry.
   */
  control: boolean
  provenance: Provenance
  model: ModelPolicy
  sampling: SamplingPolicy
  startedAt: string
  finishedAt: string
  environment: RunEnvironment
  tasks: TaskResult[]
  notes?: string
  attestation?: Attestation
}

export type HarnessStatus = "measured" | "dry-run" | "unavailable"

export interface HarnessMatrixRow {
  id: string
  name: string
  status: HarnessStatus
  /** Present when status is `unavailable`: why no run exists. */
  reason?: string
  /** Index into `ResultSet.runs` for measured/dry-run rows. */
  runIndex?: number
}

export interface FailureEntry {
  runLabel: string
  harness: string
  taskId: string
  kind: TaskKind
  checksPassed: number
  checksTotal: number
  failure: string
}

export interface BenchProtocol {
  /**
   * Snapshot of the task set the run used. Publishing it inside the raw data
   * keeps every protocol number in the report traceable, and lets the validator
   * refuse a report generated from a different task set.
   */
  tasks: BenchTask[]
}

export interface ResultSet {
  schemaVersion: 1
  date: string
  generatedAt: string
  /** Command that reproduces this document from the fixtures. */
  command: string
  protocol: BenchProtocol
  runs: RunResult[]
  matrix: HarnessMatrixRow[]
  failures: FailureEntry[]
  /** sha256 over the canonical JSON of this set without this field. */
  payloadSha256: string
}

export type UnsignedResultSet = Omit<ResultSet, "payloadSha256">
