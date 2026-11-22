/**
 * Verify-list warnings (ADR-031 D4).
 *
 * A verify list is the plan's own claim about what proves it. Nothing in the
 * schema stops a plan from putting the whole project gate on every item, from
 * declaring the same command twice, or from leaving an item with no proof it can
 * run at its own merge. Those cost days (`docs:check` ran seven times in one
 * PM4 audit) and they are visible in the list itself, so they are reported as
 * warnings — a refusal would block a plan that is merely expensive, not wrong.
 *
 * Pure: no filesystem, no engine.
 */

import { compileVerifyTier, directivesOf, hasTierVerify } from "./verify-tier"

export type VerifyLintRule = "release-in-stage" | "duplicate-command" | "no-stage-proof"

export interface VerifyLintFinding {
  /** The feature id, or `<plan>` when the row carries none. */
  id: string
  rule: VerifyLintRule
  message: string
}

/**
 * Commands that prove the project, not the item: a root-level suite, lint, build
 * or a `validate:*`/`check:*` script. A targeted run (`bun test test/x.test.ts`)
 * is not project-wide and stays a stage proof.
 */
const PROJECT_WIDE = [
  /^bun run test$/,
  /^bun test$/,
  /^bun run (typecheck|lint|build|docs:check|test:style|validate|check)\b/,
  /^bunx? tsc\b/,
  /^bun run (validate|check):[a-z0-9:_-]+$/,
  /^(pnpm|npm|yarn) (run )?(test|build|lint|typecheck)(\s|$)/,
  /^(pnpm|npm|yarn) run (validate|check)[:a-z0-9_-]*$/,
  /^vitest run( --project [^\s]+)?$/,
]

function isProjectWide(command: string): boolean {
  return PROJECT_WIDE.some((pattern) => pattern.test(command.trim()))
}

function idOf(feature: unknown): string {
  const id = feature && typeof feature === "object" ? (feature as { id?: unknown }).id : undefined
  return typeof id === "string" && id ? id : "<plan>"
}

/** Warnings for one plan's verify lists. Empty when the lists are honest. */
export function lintVerify(rows: readonly unknown[], workspaceDirs?: readonly string[]): VerifyLintFinding[] {
  const findings: VerifyLintFinding[] = []
  for (const feature of rows) {
    const id = idOf(feature)
    const stage = compileVerifyTier(feature, "stage", workspaceDirs)
    const release = compileVerifyTier(feature, "release", workspaceDirs)
    const stageCommands = stage.ok ? stage.commands.map((command) => command.cmd) : []
    const releaseCommands = release.ok ? release.commands.map((command) => command.cmd) : []

    for (const command of stageCommands) {
      if (!isProjectWide(command)) continue
      findings.push({
        id,
        rule: "release-in-stage",
        message: `"${command}" is the project gate, but it runs as a stage proof on "${id}": every merge and every audit pays for it. Mark it { "tier": "release" } so the audit runs it once.`,
      })
    }

    const seen = new Set<string>()
    for (const command of [...stageCommands, ...releaseCommands]) {
      if (seen.has(command)) {
        findings.push({
          id,
          rule: "duplicate-command",
          message: `"${command}" is declared twice on "${id}": the second copy is the same proof again.`,
        })
        continue
      }
      seen.add(command)
    }

    if (directivesOf(feature).length > 0 && hasTierVerify(feature, "release") && stageCommands.length === 0) {
      findings.push({
        id,
        rule: "no-stage-proof",
        message: `"${id}" declares only release proofs: its merge gate has nothing it can run. Add a targeted file/grep/test directive.`,
      })
    }
  }
  return findings
}

/** One line per finding, for the warning list of a command. */
export function formatVerifyLint(findings: readonly VerifyLintFinding[]): string[] {
  return findings.map((finding) => `verify lint [${finding.rule}] ${finding.message}`)
}
