import { fingerprint, stableStringify } from "./hash"
import { HARNESSES, harnessById } from "./harnesses"
import { BENCH_TASKS, MODEL_SNAPSHOT_PLACEHOLDER, taskById, validateTasks } from "./tasks"
import type {
  BenchTask,
  FailureEntry,
  HarnessMatrixRow,
  ResultSet,
  RunResult,
  SamplingPolicy,
  TaskResult,
  UnsignedResultSet,
} from "./types"

const DATE = /^\d{4}-\d{2}-\d{2}$/
const PROVENANCES = new Set(["dry-run-mocked", "manual-recorded"])
const STATUSES = new Set(["pass", "fail", "skipped"])

/**
 * The matrix is derived, never typed by hand: a harness has zero runs
 * (`unavailable` with the reason from `harnesses.ts`), a mocked run (`dry-run`),
 * or a human-recorded run (`measured`). A control run never stands in for a
 * harness's result.
 */
export function buildMatrix(runs: readonly RunResult[]): HarnessMatrixRow[] {
  return HARNESSES.map((definition) => {
    const index = runs.findIndex((run) => run.harness === definition.id && !run.control)
    if (index < 0) {
      return { id: definition.id, name: definition.name, status: "unavailable", reason: definition.reason }
    }
    const run = runs[index]!
    if (run.provenance === "manual-recorded") {
      return { id: definition.id, name: definition.name, status: "measured", runIndex: index }
    }
    return { id: definition.id, name: definition.name, status: "dry-run", reason: definition.reason, runIndex: index }
  })
}

/** Every failed task of every run. Publishing failures is not optional. */
export function collectFailures(runs: readonly RunResult[]): FailureEntry[] {
  const failures: FailureEntry[] = []
  for (const run of runs) {
    for (const task of run.tasks) {
      if (task.status !== "fail") continue
      failures.push({
        runLabel: run.label,
        harness: run.harness,
        taskId: task.taskId,
        kind: task.kind,
        checksPassed: task.checksPassed,
        checksTotal: task.checksTotal,
        failure: task.failure ?? "no failure message recorded",
      })
    }
  }
  return failures
}

export function buildResultSet(input: {
  date: string
  command: string
  generatedAt: string
  runs: readonly RunResult[]
  tasks?: readonly BenchTask[]
}): ResultSet {
  const tasks = structuredClone([...(input.tasks ?? BENCH_TASKS)])
  const runs = structuredClone([...input.runs])
  const unsigned: UnsignedResultSet = {
    schemaVersion: 1,
    date: input.date,
    generatedAt: input.generatedAt,
    command: input.command,
    protocol: { tasks },
    runs,
    matrix: buildMatrix(runs),
    failures: collectFailures(runs),
  }
  return { ...unsigned, payloadSha256: fingerprint(unsigned) }
}

export function validateTaskResult(task: TaskResult): string[] {
  const errors: string[] = []
  const where = task.taskId || "<unnamed task>"

  if (!task.taskId?.trim()) errors.push("task result has an empty taskId")
  if (!STATUSES.has(task.status)) errors.push(`${where}: unknown status "${String(task.status)}"`)

  for (const field of [
    "checksPassed",
    "checksTotal",
    "humanInterventions",
    "tokensInput",
    "tokensOutput",
    "wallTimeMs",
    "contextProbesPassed",
    "contextProbesTotal",
    "defectsExpected",
    "defectsFound",
    "auditFalsePositives",
  ] as const) {
    const value = task[field]
    if (!Number.isInteger(value) || value < 0) errors.push(`${where}: ${field} must be a non-negative integer`)
  }

  if (task.checksPassed > task.checksTotal) errors.push(`${where}: checksPassed exceeds checksTotal`)
  if (task.contextProbesPassed > task.contextProbesTotal) errors.push(`${where}: contextProbesPassed exceeds contextProbesTotal`)
  if (task.defectsFound > task.defectsExpected) errors.push(`${where}: defectsFound exceeds defectsExpected`)
  if (task.defectsFound > 0 && task.defectsExpected === 0) errors.push(`${where}: defects found without expected defects`)
  if (!Number.isFinite(task.costUsd) || task.costUsd < 0) errors.push(`${where}: costUsd must be a non-negative number`)

  if (task.status === "pass" && (task.checksTotal === 0 || task.checksPassed !== task.checksTotal)) {
    errors.push(`${where}: a passing task must pass a non-zero number of checks`)
  }
  if (task.status === "fail" && !task.failure?.trim()) errors.push(`${where}: a failing task must record a failure message`)
  if (task.status !== "fail" && task.failure !== undefined) errors.push(`${where}: only failing tasks carry a failure message`)

  return errors
}

export function validateSampling(sampling: SamplingPolicy, where: string): string[] {
  const errors: string[] = []
  if (!Number.isFinite(sampling.temperature) || sampling.temperature < 0 || sampling.temperature > 2)
    errors.push(`${where}: temperature must be within 0..2`)
  for (const field of ["maxOutputTokens", "maxTurns", "timeoutMs"] as const) {
    if (!Number.isInteger(sampling[field]) || sampling[field] <= 0) errors.push(`${where}: ${field} must be a positive integer`)
  }
  return errors
}

export function validateRunResult(run: RunResult): string[] {
  const errors: string[] = []
  const where = `${run.harness || "<unnamed harness>"} / ${run.label || "<unlabelled run>"}`

  if (run.schemaVersion !== 1) errors.push(`${where}: schemaVersion must be 1`)
  if (!harnessById(run.harness)) errors.push(`${where}: harness "${run.harness}" is not declared in scripts/bench/harnesses.ts`)
  if (!run.label?.trim()) errors.push(`${where}: label is empty`)
  if (typeof run.control !== "boolean") errors.push(`${where}: control must be a boolean`)
  if (!PROVENANCES.has(run.provenance)) errors.push(`${where}: provenance must be dry-run-mocked or manual-recorded`)
  if (!run.harnessVersion?.trim()) errors.push(`${where}: harnessVersion is empty`)
  if (!run.model?.id?.trim()) errors.push(`${where}: model.id is empty`)
  if (!run.model?.snapshot?.trim()) errors.push(`${where}: model.snapshot is empty`)
  errors.push(...validateSampling(run.sampling, `${where}: sampling`))
  if (!isTimestamp(run.startedAt)) errors.push(`${where}: startedAt is not a timestamp`)
  if (!isTimestamp(run.finishedAt)) errors.push(`${where}: finishedAt is not a timestamp`)
  if (!run.environment?.platform?.trim() || !run.environment?.arch?.trim() || !run.environment?.bun?.trim())
    errors.push(`${where}: environment must record platform, arch and bun version`)

  if (!Array.isArray(run.tasks) || run.tasks.length === 0) {
    errors.push(`${where}: a run must contain at least one task result`)
    return errors
  }

  const seen = new Set<string>()
  for (const task of run.tasks) {
    const declared = taskById(task.taskId)
    if (!declared) {
      errors.push(`${where}: task "${task.taskId}" is not part of the protocol`)
    } else if (declared.kind !== task.kind) {
      errors.push(`${where}: task ${task.taskId} has kind ${task.kind}, protocol says ${declared.kind}`)
    }
    if (seen.has(task.taskId)) errors.push(`${where}: duplicate task ${task.taskId}`)
    seen.add(task.taskId)
    errors.push(...validateTaskResult(task).map((error) => `${where}: ${error}`))

    if (run.provenance === "dry-run-mocked" && (task.tokensInput !== 0 || task.tokensOutput !== 0 || task.costUsd !== 0)) {
      errors.push(`${where}/${task.taskId}: a mocked run reports zero tokens and zero cost; ${String(task.tokensInput)}/${String(task.tokensOutput)}/${String(task.costUsd)} is a fabricated measurement`)
    }
  }

  if (run.provenance === "manual-recorded") {
    if (!run.attestation) {
      errors.push(`${where}: manual-recorded runs require an attestation`)
    } else {
      for (const field of ["recordedBy", "recordedAt", "method"] as const) {
        if (!run.attestation[field]?.trim()) errors.push(`${where}: attestation.${field} is empty`)
      }
    }
    if (run.model.snapshot === MODEL_SNAPSHOT_PLACEHOLDER) {
      errors.push(`${where}: manual-recorded runs must resolve the model snapshot, not leave "${MODEL_SNAPSHOT_PLACEHOLDER}"`)
    }
    if (!run.notes?.trim()) errors.push(`${where}: manual-recorded runs must describe the environment in notes`)
  }

  return errors
}

export function validateResultSet(set: ResultSet): string[] {
  const errors: string[] = []

  if (set.schemaVersion !== 1) errors.push("result set schemaVersion must be 1")
  if (!DATE.test(set.date)) errors.push(`result set date must be YYYY-MM-DD, got "${String(set.date)}"`)
  if (!isTimestamp(set.generatedAt)) errors.push("result set generatedAt is not a timestamp")
  if (!set.command?.trim()) errors.push("result set command is empty")

  const tasks = set.protocol?.tasks
  if (!Array.isArray(tasks) || tasks.length === 0) {
    errors.push("result set protocol.tasks is empty")
  } else {
    errors.push(...validateTasks(tasks).map((error) => `protocol: ${error}`))
    if (stableStringify(tasks) !== stableStringify(BENCH_TASKS)) {
      errors.push("protocol.tasks does not match scripts/bench/tasks.ts; regenerate the report from the current task set")
    }
  }

  if (!Array.isArray(set.runs)) {
    errors.push("result set runs must be an array")
    return errors
  }
  for (const run of set.runs) errors.push(...validateRunResult(run))

  const expectedMatrix = buildMatrix(set.runs)
  if (stableStringify(set.matrix) !== stableStringify(expectedMatrix)) {
    errors.push("matrix does not match the runs; it must be derived by buildMatrix(), never edited by hand")
  }

  const expectedFailures = collectFailures(set.runs)
  if (stableStringify(set.failures) !== stableStringify(expectedFailures)) {
    errors.push("failures list does not match the runs; failed tasks are published, not filtered")
  }

  const { payloadSha256, ...unsigned } = set
  const expectedHash = fingerprint(unsigned)
  if (payloadSha256 !== expectedHash) {
    errors.push(`payloadSha256 mismatch: file says ${String(payloadSha256)}, content hashes to ${expectedHash}`)
  }

  return errors
}

export function parseResultSet(text: string): ResultSet {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new Error(`raw result JSON is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (parsed === null || typeof parsed !== "object") throw new Error("raw result JSON must be an object")
  const set = parsed as ResultSet
  const errors = validateResultSet(set)
  if (errors.length > 0) throw new Error(`invalid result set:\n- ${errors.join("\n- ")}`)
  return set
}

export function assertValidRun(run: RunResult): void {
  const errors = validateRunResult(run)
  if (errors.length > 0) throw new Error(`invalid recorded run:\n- ${errors.join("\n- ")}`)
}

function isTimestamp(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0 && !Number.isNaN(Date.parse(value))
}
