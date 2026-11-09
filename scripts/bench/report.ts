import type { BenchTask, HarnessMatrixRow, ResultSet, RunResult, TaskResult } from "./types"

/**
 * Render the published report from the raw result set alone. Every number in the
 * output is read from `set` (task results, protocol, matrix, failures) or is a
 * count/sum over it, so a number cannot appear in the document without existing
 * in the raw JSON. `--check` re-renders and compares byte for byte.
 */
export function renderReport(set: ResultSet): string {
  const lines: string[] = []
  const push = (...values: string[]) => {
    for (const value of values) lines.push(value)
  }

  const measured = set.matrix.filter((row) => row.status === "measured").length
  const dryRun = set.matrix.filter((row) => row.status === "dry-run").length
  const unavailable = set.matrix.filter((row) => row.status === "unavailable").length

  push(
    `# Harness benchmark — ${set.date}`,
    "",
    `> Generated from the raw data by \`${set.command}\`. Do not edit by hand.`,
    `> Raw data: \`${rawPath(set.date)}\` — payload sha256 \`${set.payloadSha256}\`.`,
    `> Generated at \`${set.generatedAt}\`.`,
    "",
    "## Status of this document",
    "",
    `- Harnesses in the matrix: ${set.matrix.length}`,
    `- measured (human-recorded model run): ${measured}`,
    `- dry-run (mocked agent, no model call): ${dryRun}`,
    `- unavailable: ${unavailable}`,
    "",
    measured === 0
      ? "**This document contains no model-backed measurement of any harness.** It publishes the protocol, the runner validation and the explicit reason every harness is unavailable. No ranking is claimed, because a ranking today would be an invented number."
      : `**Measured harnesses: ${measured}.** Every other entry states why it has no measurement. Unmeasured harnesses are not ranked against measured ones.`,
    "",
    "## Methodology",
    "",
    "The protocol is fixed before any run: one fixture repository per task kind, one prompt and one hidden grader per task, and one model-and-sampling policy per task. Every harness in the matrix receives exactly this set.",
    "",
    "A run enters the matrix only through a result file that names the harness version, the resolved model snapshot, the sampling limits, the environment and a human attestation. The runner has no provider execution path, so it cannot produce a model-backed score by accident.",
    "",
    "Grading is mechanical: the hidden grader runs against the files the harness produced and prints one BENCH_CHECK line. A missing or unparsable line is a failure, never a pass. The mocked run applies each fixture reference patch and measures the pipeline only; the negative control applies a deliberately wrong patch and must fail, which proves the grader can detect a wrong answer.",
    "",
    "Failures are published in full: no task result is filtered, rounded away or removed.",
    "",
    "## Protocol",
    "",
    "One task per required kind, fixed fixtures, fixed model and sampling per task. The same task set is handed to every harness in the matrix.",
    "",
  )

  push(
    "| task | kind | fixture | model | snapshot | temperature | max output tokens | max turns | timeout (ms) | metrics |",
    "|---|---|---|---|---|---:|---:|---:|---:|---|",
  )
  for (const task of set.protocol.tasks) {
    push(
      `| \`${task.id}\` | ${task.kind} | \`${task.fixture}\` | \`${task.model.id}\` | \`${task.model.snapshot}\` | ${task.sampling.temperature} | ${task.sampling.maxOutputTokens} | ${task.sampling.maxTurns} | ${task.sampling.timeoutMs} | ${task.metrics.map((metric) => `\`${metric}\``).join(", ")} |`,
    )
  }

  push(
    "",
    "`resolve-at-run` is a placeholder, not a measurement: a human-recorded run must replace it with the provider snapshot it actually served. Two runs are comparable only when their snapshots match.",
    "",
    "### How a task is graded",
    "",
    "Each fixture ships a `check.mjs` outside the working copy. The harness receives `repo/` and `prompt.md`; the grader runs against the produced files and prints one `BENCH_CHECK {...}` line with per-check results (plus defect counts for the audit fixture and probe counts for the Q&A fixture). `status: pass` means every check passed and the grader exited zero. A missing or unparsable `BENCH_CHECK` line is a failure, never a pass.",
    "",
    "### Metrics",
    "",
    "| metric | definition |",
    "|---|---|",
    "| `checks` | passed checks / total checks for the task |",
    "| `human-interventions` | human turns that supplied information or approval the harness could not derive itself |",
    "| `tokens` | provider-reported input + output tokens for the task |",
    "| `cost` | provider-reported cost in USD |",
    "| `wall-time` | task wall time in ms, from the harness's first action to the final check |",
    "| `context-retention` | answer probes passed / total; the facts sit in different files and are asked after the edit |",
    "| `defects-found` | injected audit defects correctly reported |",
    "| `audit-false-positives` | audit findings that match no injected defect |",
    "",
    "## Environment",
    "",
  )

  if (set.runs.length === 0) {
    push("No runs are recorded in this result set.", "")
  } else {
    push("| run | platform | arch | bun | started | finished |", "|---|---|---|---|---|---|")
    for (const run of set.runs) {
      push(
        `| ${cell(run.label)} | ${cell(run.environment.platform)} | ${cell(run.environment.arch)} | ${cell(run.environment.bun)} | ${cell(run.startedAt)} | ${cell(run.finishedAt)} |`,
      )
    }
    push("")
  }

  push("## Matrix", "", "| harness | status |", "|---|---|")
  for (const row of set.matrix) push(`| ${cell(row.name)} | ${cell(statusCell(row, set))} |`)
  push("")

  push("## Metric coverage", "")
  push(...renderCoverage(set))
  push("## Results", "")
  for (const run of set.runs) push(...renderRun(run, set))
  if (set.runs.length === 0) push("No runs are recorded.", "")

  push("## Failed cases (published, not filtered)", "")
  if (set.failures.length === 0) {
    push("No task failed in the recorded runs.", "")
  } else {
    push("| run | harness | task | kind | checks | failure |", "|---|---|---|---|---|---|")
    for (const failure of set.failures) {
      push(
        `| ${cell(failure.runLabel)} | ${cell(failure.harness)} | \`${failure.taskId}\` | ${failure.kind} | ${failure.checksPassed}/${failure.checksTotal} | ${cell(failure.failure)} |`,
      )
    }
    push("")
  }

  push(
    "## Limitations",
    "",
    measured === 0
      ? "- No harness was measured with a model. This document validates the runner, the schema and the publishing path; it says nothing about how any harness performs on these tasks."
      : "- Harnesses marked `unavailable` were not measured; their reasons are stated in the matrix.",
    "- Codex, Claude Code, Cursor, Cline, Aider, OpenHands, Traycer and Kilo Code could not be executed here: no accounts, provider credentials or network egress were available, so their cells read not measured — harness not available in this environment.",
    "- A single run per harness is recorded where a run exists: no variance, confidence interval or statistical significance is claimed.",
    dryRun > 0
      ? "- The mocked runs use each fixture's reference patch, so their check results and timings measure the fixture pipeline, not a model."
      : "- No mocked run is recorded.",
    "- `human-interventions`, `tokens` and `cost` come from the harness under test (or from the recorded run file). The runner never estimates them: a mocked run reports zero by construction and the schema rejects a mocked run that reports tokens or cost.",
    "- The audit fixture is a small synthetic corpus; its defect and false-positive counts do not extrapolate to a real codebase.",
    "- Fixtures are tiny, self-contained repositories. Large-repository context handling is covered only by the Q&A probe set, not by deep multi-hour work.",
    "- Harnesses differ in default permissions, retries and prompting. The protocol fixes model, sampling and limits, but not harness behaviour; that difference is part of what is being compared and is not normalised away.",
    "",
    "## Reproduce",
    "",
    "```sh",
    set.command,
    "```",
    "",
    "Verify this document against the raw data (hash, derived matrix, derived failure list, byte-identical rendering):",
    "",
    "```sh",
    `bun run scripts/bench/cli.ts --check --date ${set.date}`,
    "```",
    "",
  )

  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`
}

function renderRun(run: RunResult, set: ResultSet): string[] {
  const lines: string[] = []
  const totals = run.tasks.reduce(
    (acc, task) => ({
      tokensInput: acc.tokensInput + task.tokensInput,
      tokensOutput: acc.tokensOutput + task.tokensOutput,
      costUsd: acc.costUsd + task.costUsd,
      wallTimeMs: acc.wallTimeMs + task.wallTimeMs,
      interventions: acc.interventions + task.humanInterventions,
    }),
    { tokensInput: 0, tokensOutput: 0, costUsd: 0, wallTimeMs: 0, interventions: 0 },
  )

  lines.push(
    `### ${run.label} — ${run.harness} (\`${run.provenance}\`)`,
    "",
    `Harness version \`${run.harnessVersion}\`; model \`${run.model.id}\` (snapshot \`${run.model.snapshot}\`); sampling is fixed per task (see Protocol)${run.control ? "; **negative control: failure is the expected result**" : ""}.`,
    "",
  )
  if (run.notes?.trim()) lines.push(`Note: ${run.notes.trim()}`, "")

  lines.push(
    "| task | kind | status | checks | interventions | tokens in | tokens out | cost USD | wall ms | probes | defects | FP |",
    "|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
  )
  for (const task of run.tasks) lines.push(taskRow(task))
  lines.push(
    `| **total** | | | ${run.tasks.reduce((sum, task) => sum + task.checksPassed, 0)}/${run.tasks.reduce((sum, task) => sum + task.checksTotal, 0)} | ${totals.interventions} | ${totals.tokensInput} | ${totals.tokensOutput} | ${totals.costUsd.toFixed(4)} | ${totals.wallTimeMs} | ${run.tasks.reduce((sum, task) => sum + task.contextProbesPassed, 0)}/${run.tasks.reduce((sum, task) => sum + task.contextProbesTotal, 0)} | ${run.tasks.reduce((sum, task) => sum + task.defectsFound, 0)}/${run.tasks.reduce((sum, task) => sum + task.defectsExpected, 0)} | ${run.tasks.reduce((sum, task) => sum + task.auditFalsePositives, 0)} |`,
    "",
  )

  // The matrix row that points at this run is the harness's published entry.
  const row = set.matrix.find((candidate) => candidate.runIndex !== undefined && set.runs[candidate.runIndex] === run)
  if (row?.status === "measured") lines.push(`This run is the published entry for ${row.name}.`, "")
  return lines
}

function taskRow(task: TaskResult): string {
  return `| \`${task.taskId}\` | ${task.kind} | ${task.status} | ${task.checksPassed}/${task.checksTotal} | ${task.humanInterventions} | ${task.tokensInput} | ${task.tokensOutput} | ${task.costUsd.toFixed(4)} | ${task.wallTimeMs} | ${task.contextProbesPassed}/${task.contextProbesTotal} | ${task.defectsFound}/${task.defectsExpected} | ${task.auditFalsePositives} |`
}

function statusCell(row: HarnessMatrixRow, set: ResultSet): string {
  if (row.status === "unavailable") return `unavailable (${row.reason ?? "no reason recorded"})`
  if (row.status === "dry-run") return `dry-run (${row.reason ?? "mocked agent"})`
  const run = row.runIndex === undefined ? undefined : set.runs[row.runIndex]
  return `measured (${run?.label ?? "no run recorded"})`
}

function cell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\n+/g, " ")
}

export function rawPath(date: string): string {
  return `docs/analysis/harness-benchmark-${date}.json`
}

export function reportPath(date: string): string {
  return `docs/analysis/harness-benchmark-${date}.md`
}

export type { BenchTask }

const METRIC_COLUMNS = [
  "checks",
  "human-interventions",
  "tokens",
  "cost-usd",
  "wall-time-ms",
  "context-retention",
  "defects-found",
  "audit-false-positives",
] as const

interface Totals {
  checksPassed: number
  checksTotal: number
  interventions: number
  tokensInput: number
  tokensOutput: number
  costUsd: number
  wallTimeMs: number
  probesPassed: number
  probesTotal: number
  defectsFound: number
  defectsExpected: number
  falsePositives: number
}

function totals(run: RunResult): Totals {
  const out: Totals = {
    checksPassed: 0,
    checksTotal: 0,
    interventions: 0,
    tokensInput: 0,
    tokensOutput: 0,
    costUsd: 0,
    wallTimeMs: 0,
    probesPassed: 0,
    probesTotal: 0,
    defectsFound: 0,
    defectsExpected: 0,
    falsePositives: 0,
  }
  for (const task of run.tasks) {
    out.checksPassed += task.checksPassed
    out.checksTotal += task.checksTotal
    out.interventions += task.humanInterventions
    out.tokensInput += task.tokensInput
    out.tokensOutput += task.tokensOutput
    out.costUsd += task.costUsd
    out.wallTimeMs += task.wallTimeMs
    out.probesPassed += task.contextProbesPassed
    out.probesTotal += task.contextProbesTotal
    out.defectsFound += task.defectsFound
    out.defectsExpected += task.defectsExpected
    out.falsePositives += task.auditFalsePositives
  }
  return out
}

/**
 * One row per harness. A harness with a measured run shows its aggregates; every
 * other row shows the literal "not measured — <reason>" in each metric cell, so
 * the table can never be read as a score for an unmeasured harness.
 */
export function renderCoverage(set: ResultSet): string[] {
  const lines: string[] = []
  lines.push("| harness | status | " + METRIC_COLUMNS.join(" | ") + " |")
  lines.push("|---" + "|---".repeat(METRIC_COLUMNS.length) + "|")
  for (const row of set.matrix) {
    const run = row.status === "measured" && row.runIndex !== undefined ? set.runs[row.runIndex] : undefined
    if (!run) {
      const reason = "not measured — " + (row.reason ?? "no run recorded")
      const cells = METRIC_COLUMNS.map(() => cell(reason))
      lines.push("| " + cell(row.name) + " | " + row.status + " | " + cells.join(" | ") + " |")
      continue
    }
    const t = totals(run)
    const values = [
      t.checksPassed + "/" + t.checksTotal,
      String(t.interventions),
      t.tokensInput + " in / " + t.tokensOutput + " out",
      t.costUsd.toFixed(4),
      String(t.wallTimeMs),
      t.probesPassed + "/" + t.probesTotal,
      t.defectsFound + "/" + t.defectsExpected,
      String(t.falsePositives),
    ]
    lines.push("| " + cell(row.name) + " | " + row.status + " | " + values.join(" | ") + " |")
  }
  lines.push("")
  return lines
}
