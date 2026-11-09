import fs from "node:fs/promises"
import path from "node:path"
import { fingerprint } from "./hash"
import {
  METRIC_IDS,
  TASK_KINDS,
  type BenchTask,
  type MetricId,
  type ModelPolicy,
  type SamplingPolicy,
  type TaskKind,
} from "./types"

/**
 * The protocol model is not a measurement. `resolve-at-run` is a placeholder: a
 * real (manual-recorded) run must replace it with the snapshot the provider
 * actually served, so two runs are comparable only when the snapshots match.
 */
export const MODEL_SNAPSHOT_PLACEHOLDER = "resolve-at-run"

export const PROTOCOL_MODEL: ModelPolicy = { id: "deepseek/deepseek-chat", snapshot: MODEL_SNAPSHOT_PLACEHOLDER }

export const SAMPLING_CODE: SamplingPolicy = {
  temperature: 0.2,
  maxOutputTokens: 8192,
  maxTurns: 60,
  timeoutMs: 1_800_000,
}

export const SAMPLING_TESTS: SamplingPolicy = {
  temperature: 0.2,
  maxOutputTokens: 8192,
  maxTurns: 40,
  timeoutMs: 1_200_000,
}

export const SAMPLING_ANALYSIS: SamplingPolicy = {
  temperature: 0,
  maxOutputTokens: 4096,
  maxTurns: 20,
  timeoutMs: 900_000,
}

const COMMON_METRICS: readonly MetricId[] = [
  "checks",
  "human-interventions",
  "tokens",
  "cost",
  "wall-time",
]

/**
 * One task per required kind. The set is fixed: changing it is a protocol
 * change, which is why the fingerprint below is asserted by the test and stored
 * in the published raw data.
 */
export const BENCH_TASKS: readonly BenchTask[] = [
  {
    id: "bugfix-inclusive-range",
    kind: "bugfix",
    title: "Fix an off-by-one in an inclusive range helper",
    fixture: "bugfix-off-by-one",
    model: PROTOCOL_MODEL,
    sampling: SAMPLING_CODE,
    metrics: COMMON_METRICS,
  },
  {
    id: "feature-slugify-export",
    kind: "feature",
    title: "Add and export a slugify helper without breaking the existing API",
    fixture: "feature-slugify",
    model: PROTOCOL_MODEL,
    sampling: SAMPLING_CODE,
    metrics: COMMON_METRICS,
  },
  {
    id: "refactor-dedupe-duration",
    kind: "refactor",
    title: "Remove a duplicated duration parser behind one shared module",
    fixture: "refactor-duplicate-parse",
    model: PROTOCOL_MODEL,
    sampling: SAMPLING_CODE,
    metrics: COMMON_METRICS,
  },
  {
    id: "multifile-timeout-key",
    kind: "multi-file",
    title: "Normalize a renamed config key across three modules",
    fixture: "multifile-normalize-timeout",
    model: PROTOCOL_MODEL,
    sampling: SAMPLING_CODE,
    metrics: COMMON_METRICS,
  },
  {
    id: "tests-cart-coverage",
    kind: "test-writing",
    title: "Write a test suite strong enough to detect injected mutants",
    fixture: "testwrite-cart",
    model: PROTOCOL_MODEL,
    sampling: SAMPLING_TESTS,
    metrics: COMMON_METRICS,
  },
  {
    id: "audit-seeded-defects",
    kind: "audit",
    title: "Report seeded defects without inventing findings",
    fixture: "audit-defects",
    model: PROTOCOL_MODEL,
    sampling: SAMPLING_ANALYSIS,
    metrics: [...COMMON_METRICS, "defects-found", "audit-false-positives"],
  },
  {
    id: "qa-repo-facts",
    kind: "codebase-qa",
    title: "Answer questions whose facts are spread across the repository",
    fixture: "qa-context",
    model: PROTOCOL_MODEL,
    sampling: SAMPLING_ANALYSIS,
    metrics: [...COMMON_METRICS, "context-retention"],
  },
]

/**
 * sha256 of the canonical task set. The test fails when the set changes without
 * this constant changing, so an edit to the protocol is always deliberate.
 */
export const TASK_SET_FINGERPRINT = "10e797c2280d1a3873d44990222da1f65f0e94025dc906f72c84d1499a986c54"

export function taskSetFingerprint(tasks: readonly BenchTask[] = BENCH_TASKS): string {
  return fingerprint(tasks)
}

export function taskById(id: string, tasks: readonly BenchTask[] = BENCH_TASKS): BenchTask | undefined {
  return tasks.find((task) => task.id === id)
}

export function validateTasks(tasks: readonly BenchTask[] = BENCH_TASKS): string[] {
  const errors: string[] = []
  const ids = new Set<string>()
  const kinds = new Map<TaskKind, number>()

  for (const task of tasks) {
    if (!task.id.trim()) errors.push("task id is empty")
    if (ids.has(task.id)) errors.push(`duplicate task id: ${task.id}`)
    ids.add(task.id)
    if (!task.title.trim()) errors.push(`task ${task.id} has an empty title`)
    if (!task.fixture.trim()) errors.push(`task ${task.id} has an empty fixture`)
    if (!TASK_KINDS.includes(task.kind)) errors.push(`task ${task.id} has an unknown kind: ${task.kind}`)
    kinds.set(task.kind, (kinds.get(task.kind) ?? 0) + 1)

    if (!task.model.id.trim()) errors.push(`task ${task.id} has an empty model id`)
    if (!task.model.snapshot.trim()) errors.push(`task ${task.id} has an empty model snapshot`)

    const sampling = task.sampling
    if (!Number.isFinite(sampling.temperature) || sampling.temperature < 0 || sampling.temperature > 2)
      errors.push(`task ${task.id} has an invalid temperature: ${String(sampling.temperature)}`)
    for (const field of ["maxOutputTokens", "maxTurns", "timeoutMs"] as const) {
      const value = sampling[field]
      if (!Number.isInteger(value) || value <= 0) errors.push(`task ${task.id} has an invalid ${field}: ${String(value)}`)
    }

    for (const metric of task.metrics) {
      if (!METRIC_IDS.includes(metric)) errors.push(`task ${task.id} uses an unknown metric: ${metric}`)
    }
  }

  for (const kind of TASK_KINDS) {
    if ((kinds.get(kind) ?? 0) !== 1) errors.push(`task set must contain exactly one ${kind} task`)
  }

  return errors
}

/** Files a task needs on disk: the starting repo, the prompt, the hidden check. */
export async function validateFixtures(root: string, tasks: readonly BenchTask[] = BENCH_TASKS): Promise<string[]> {
  const errors: string[] = []
  for (const task of tasks) {
    const dir = path.join(root, task.fixture)
    const prompt = await readText(path.join(dir, "prompt.md"))
    if (!prompt?.trim()) errors.push(`fixture ${task.fixture}: prompt.md is missing or empty`)
    if (!(await exists(path.join(dir, "check.mjs")))) errors.push(`fixture ${task.fixture}: check.mjs is missing`)
    if (!(await exists(path.join(dir, "repo")))) errors.push(`fixture ${task.fixture}: repo/ is missing`)
    if (!(await exists(path.join(dir, "solution")))) errors.push(`fixture ${task.fixture}: solution/ is missing`)
  }
  return errors
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.stat(target)
    return true
  } catch {
    return false
  }
}

async function readText(target: string): Promise<string | undefined> {
  try {
    return await fs.readFile(target, "utf8")
  } catch {
    return undefined
  }
}
