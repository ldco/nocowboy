/**
 * Roadmap verify adapter.
 *
 * `verify` is the only runnable proof a roadmap item carries. A merged item
 * with an empty list is the 2026-11-06 false positive: the audit promoted it
 * because there was nothing that could fail. A directive that names a missing
 * script is the same hole one level down. This adapter reads the roadmap,
 * keeps only completed work (done/merged), and classifies every directive.
 *
 * Path resolution mirrors `scripts/verify-roadmap.ts`: a `src/…` reference
 * under a package layout resolves inside `packages/<name>/src`.
 */

import { existsSync } from "node:fs"
import { join } from "node:path"
import type { ContractTree } from "./files"
import { baseName, normalizeSegments } from "./files"
import { runnableVerifyCount } from "../../roadmap/verify"
import { lineAt } from "./text"

const AUDITED_STATUSES: ReadonlySet<string> = new Set(["done", "merged"])

const KNOWN_BINARIES: ReadonlySet<string> = new Set([
  "bun",
  "bunx",
  "node",
  "npm",
  "npx",
  "pnpm",
  "yarn",
  "bash",
  "sh",
  "zsh",
  "python",
  "python3",
  "py",
  "go",
  "cargo",
  "rustc",
  "java",
  "mvn",
  "gradle",
  "dotnet",
  "php",
  "composer",
  "ruby",
  "bundle",
  "grep",
  "rg",
  "git",
  "test",
  "tsc",
  "turbo",
  "make",
  "cd",
  "deno",
])

const SCRIPT_EXTENSION = /\.(?:ts|tsx|js|mjs|cjs|sh|py|go|rs|java|rb|php|cs)$/

interface RoadmapDirectiveFact {
  label: string
  /** `undefined` when the directive can run; otherwise the drift reason. */
  problem: string | undefined
}

interface RoadmapFeatureFact {
  id: string
  status: string
  path: string
  line: number
  /** Number of directives the shared verify gate considers runnable. */
  runnable: number
  directives: RoadmapDirectiveFact[]
}

/** A feature of the active plan, whatever its status (for task-link drift). */
export interface TrackedRoadmapFeature {
  id: string
  status: string
  path: string
  line: number
  /**
   * ISO timestamp of the last recorded verification failure when no later
   * promotion followed it. A non-null value means the roadmap itself put the
   * item back in the work queue: `in_progress` there is "not done", not a claim
   * that someone is executing it.
   */
  reopenedAt: string | null
}

/** An archived roadmap item: only the status matters for task drift. */
export interface ArchivedRoadmapFeature {
  id: string
  status: string
}

/** Timestamp helpers for the roadmap's own reopen record. */
function parseIso(value: unknown): number | null {
  if (typeof value !== "string" || !value.trim()) return null
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? null : parsed
}

/**
 * When the roadmap records that a verification failure returned this item and
 * no later promotion cleared it. `remediation.at` is written by the repair
 * planner; `review.failed_at` by the audit settle step; `review.completed_at`
 * marks a promotion that superseded the failure. A reset roadmap (no record)
 * yields null — the item was never verified, so nothing reopened it.
 */
function reopenedAtOf(feature: unknown): string | null {
  if (!feature || typeof feature !== "object") return null
  const record = feature as { remediation?: unknown; review?: unknown }
  const remediation =
    record.remediation && typeof record.remediation === "object"
      ? (record.remediation as { at?: unknown })
      : undefined
  const review =
    record.review && typeof record.review === "object"
      ? (record.review as { failed_at?: unknown; completed_at?: unknown })
      : undefined
  const failures = [remediation?.at, review?.failed_at]
    .map((value) => ({ raw: value, ms: parseIso(value) }))
    .filter((entry): entry is { raw: string; ms: number } => typeof entry.raw === "string" && entry.ms !== null)
  if (failures.length === 0) return null
  const latest = failures.reduce((left, right) => (right.ms > left.ms ? right : left))
  const promoted = parseIso(review?.completed_at)
  return promoted !== null && promoted >= latest.ms ? null : latest.raw
}

interface RoadmapFacts {
  /** Every completed feature with a verify field, across both roadmap files. */
  features: RoadmapFeatureFact[]
  /** Every feature of the active plan, used by the task-link drift rule. */
  tracked: TrackedRoadmapFeature[]
  /** Finished-archive items; a `done` one settles its task's `done`. */
  archived: ArchivedRoadmapFeature[]
  parseErrors: string[]
}

function roadmapFiles(tree: ContractTree) {
  return tree.files.filter(
    (file) => file.path === "docs/roadmap.json" || file.path === "docs/roadmap-finished.json",
  )
}

function candidatePaths(tree: ContractTree, reference: string): string[] {
  const cleaned = reference.replace(/\\/g, "/").replace(/^\.\//, "")
  if (!cleaned) return []
  if (cleaned.startsWith("src/")) {
    const rest = cleaned.slice(4)
    return ["packages/opencode/src/" + rest, "packages/nocowboy/src/" + rest, "src/" + rest]
  }
  return [cleaned]
}

function pathProblem(tree: ContractTree, reference: string): string | undefined {
  const candidates = candidatePaths(tree, reference)
  if (candidates.length === 0) return "empty path"
  const found = candidates.some((candidate) => tree.paths.includes(candidate) || existsSync(join(tree.root, candidate)))
  return found ? undefined : `path not found: ${reference}`
}

function shellTokens(command: string): string[] {
  return (command.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((token) => token.replace(/^["']|["']$/g, ""))
}

function commandProblem(tree: ContractTree, command: string): string | undefined {
  const tokens = shellTokens(command)
  let cwd = ""
  let expectDirectory = false
  let sawCommand = false
  for (const token of tokens) {
    if (expectDirectory) {
      cwd = normalizeSegments(`${cwd}/${token}`)
      expectDirectory = false
      if (!tree.paths.includes(cwd) && !existsSync(join(tree.root, cwd))) {
        return `directory not found: ${token}`
      }
      continue
    }
    // `cd <dir>` and bun's `--cwd <dir>` both change the base for later
    // relative paths; `--cwd=<dir>` carries the directory in the same token.
    if (token === "cd" || token === "--cwd") {
      expectDirectory = true
      continue
    }
    if (token.startsWith("--cwd=")) {
      const directory = token.slice("--cwd=".length)
      cwd = normalizeSegments(`${cwd}/${directory}`)
      if (!tree.paths.includes(cwd) && !existsSync(join(tree.root, cwd))) {
        return `directory not found: ${directory}`
      }
      continue
    }
    if (!token || token === "&&" || token === ";" || token === "|") continue
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) continue
    const isPath = token.includes("/") || token.startsWith(".") || SCRIPT_EXTENSION.test(token)
    if (!sawCommand) {
      sawCommand = true
      if (token.startsWith("-")) continue
      if (isPath) {
        const resolved = normalizeSegments(`${cwd}/${token.replace(/^\.\//, "")}`)
        if (!tree.paths.includes(resolved) && !existsSync(join(tree.root, resolved)) && !existsSync(token)) {
          return `script not found: ${token}`
        }
        continue
      }
      if (!KNOWN_BINARIES.has(token)) return `command not found: ${token}`
      continue
    }
    if (token.startsWith("-") || token.includes("=") || token.startsWith("$")) continue
    if (/^[a-z]+:\/\//.test(token)) continue
    if (!isPath) continue
    const cleaned = token.replace(/^\.\//, "")
    const resolved = normalizeSegments(`${cwd}/${cleaned}`)
    if (!tree.paths.includes(resolved) && !existsSync(join(tree.root, resolved))) {
      return `script not found: ${token}`
    }
  }
  return sawCommand ? undefined : "empty command"
}

function directiveProblem(tree: ContractTree, directive: unknown): string | undefined {
  if (typeof directive === "string") return commandProblem(tree, directive)
  if (!directive || typeof directive !== "object") return "malformed directive"
  const record = directive as { type?: unknown; path?: unknown; command?: unknown }
  const type = typeof record.type === "string" ? record.type : ""
  if (type === "file" || type === "grep" || type === "test") {
    return typeof record.path === "string" ? pathProblem(tree, record.path) : "directive has no path"
  }
  if (type === "cmd") {
    const command = typeof record.command === "string" ? record.command : typeof record.path === "string" ? record.path : ""
    return commandProblem(tree, command)
  }
  return undefined
}

function directiveLabel(directive: unknown): string {
  if (typeof directive === "string") return directive
  if (!directive || typeof directive !== "object") return JSON.stringify(directive)
  const record = directive as Record<string, unknown>
  return `${String(record.type ?? "unknown")} ${String(record.path ?? record.pattern ?? record.command ?? "")}`.trim()
}

/** Completed roadmap features and the runnability of every verify directive. */
export function analyzeRoadmap(tree: ContractTree): RoadmapFacts {
  const features: RoadmapFeatureFact[] = []
  const tracked: TrackedRoadmapFeature[] = []
  const archived: ArchivedRoadmapFeature[] = []
  const parseErrors: string[] = []
  for (const file of roadmapFiles(tree)) {
    let data: unknown
    try {
      data = JSON.parse(file.source)
    } catch (error) {
      parseErrors.push(`${file.path}: ${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    const list = (data as { features?: unknown })?.features
    if (!Array.isArray(list)) continue
    for (const entry of list) {
      if (!entry || typeof entry !== "object") continue
      const feature = entry as { id?: unknown; status?: unknown; verify?: unknown }
      if (typeof feature.id !== "string" || typeof feature.status !== "string") continue
      const escaped = feature.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      const at = file.source.search(new RegExp(`["']id["']\\s*:\\s*["']${escaped}["']`))
      const line = lineAt(file.source, at === -1 ? 0 : at)
      // The active plan is the source of truth for the task-link drift rule;
      // finished history is audited by the roadmap verify rule above.
      if (file.path === "docs/roadmap-finished.json") {
        archived.push({ id: feature.id, status: feature.status })
      }
      if (file.path === "docs/roadmap.json") {
        tracked.push({
          id: feature.id,
          status: feature.status,
          path: file.path,
          line,
          reopenedAt: reopenedAtOf(feature),
        })
      }
      if (!AUDITED_STATUSES.has(feature.status)) continue
      const verify = Array.isArray(feature.verify) ? feature.verify : []
      features.push({
        id: feature.id,
        status: feature.status,
        path: file.path,
        line,
        runnable: runnableVerifyCount(feature),
        directives: verify.map((directive) => ({
          label: directiveLabel(directive),
          problem: directiveProblem(tree, directive),
        })),
      })
    }
  }
  return { features, tracked, archived, parseErrors }
}
