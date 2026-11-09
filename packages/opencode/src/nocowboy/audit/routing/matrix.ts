/**
 * Routing matrix: path/module → applicable `domain × stack` cells.
 *
 * The matrix is the answer to "which specialists should look at this code".
 * It is a pure function of the ProjectProfile and a path list, so a full audit
 * and a per-feature diff use the same rules — the diff simply passes the
 * changed zone. A cell is never created for a domain whose path rules do not
 * match, which is what prevents "all domains on all code" and "one agent per
 * file": one cell covers many files of the same module, language, domain and
 * stack.
 */

import { fileLanguage } from "../languages/detect"
import type { AuditDomainId } from "./domains"
import { DOMAIN_REGISTRY } from "./domains"
import { moduleRootFor, type ProjectProfile } from "./profile"

export interface RoutingCell {
  domain: AuditDomainId
  /** Stack id that scopes the cell, or `none` when the module has no pack. */
  stack: string
  /** Module display name. */
  module: string
  /** Audit language the cell's files share. */
  language: string
  /** Repository-relative files in this cell, sorted. */
  paths: string[]
}

export interface RouteOptions {
  /** Restrict to one module name (a per-feature or per-package audit). */
  module?: string
  /** Restrict to one domain (a manual specialist run). */
  domain?: AuditDomainId
  /** Cap the number of cells; the caller reports the rest unchecked. */
  maxCells?: number
}

function toPosix(value: string): string {
  return value.trim().replace(/\\/g, "/").replace(/^\.\//, "")
}

function cellKey(cell: Pick<RoutingCell, "domain" | "stack" | "module" | "language">): string {
  return `${cell.domain}\u0000${cell.stack}\u0000${cell.module}\u0000${cell.language}`
}

/** Cell label used by coverage, prompts and the CLI. Stable and readable. */
export function cellId(cell: Pick<RoutingCell, "domain" | "stack" | "module" | "language">): string {
  return `${cell.domain}:${cell.stack}:${cell.module}:${cell.language}`
}

/**
 * Build the applicable cells for `paths`. Files with no matching domain still
 * receive `code-quality`: every source file deserves a judgement pass, and a
 * silent omission is the failure this matrix exists to prevent.
 */
export function routeAudit(profile: ProjectProfile, paths: readonly string[], options: RouteOptions = {}): RoutingCell[] {
  const roots = profile.modules.map((module) => module.root)
  const moduleByRoot = new Map(profile.modules.map((module) => [module.root, module]))
  const stacksByRoot = new Map<string, string[]>()
  for (const stack of profile.stacks) {
    const list = stacksByRoot.get(stack.packageRoot) ?? []
    list.push(stack.id)
    stacksByRoot.set(stack.packageRoot, list)
  }

  const cells = new Map<string, RoutingCell>()
  for (const raw of paths) {
    const path = toPosix(raw)
    if (!path) continue
    const root = moduleRootFor(path, roots)
    const module = root === undefined ? undefined : moduleByRoot.get(root)
    const moduleName = module?.name ?? "root"
    if (options.module && moduleName !== options.module) continue
    const stacks = (root !== undefined ? stacksByRoot.get(root) : undefined) ?? []
    const stackIds = stacks.length > 0 ? [...new Set(stacks)].sort() : ["none"]
    const language = languageOf(path)
    const available = profile.domains.includes("code-quality") ? profile.domains : [...profile.domains, "code-quality" as const]
    const applicable = available.filter((domain) => DOMAIN_REGISTRY[domain].paths.some((pattern) => pattern.test(path)))
    const chosen = options.domain ? applicable.filter((domain) => domain === options.domain) : applicable
    const domains = chosen.length > 0 ? chosen : options.domain ? [] : ["code-quality" as const]
    for (const domain of domains) {
      for (const stack of stackIds) {
        const key = cellKey({ domain, stack, module: moduleName, language })
        const cell = cells.get(key)
        if (cell) cell.paths.push(path)
        else cells.set(key, { domain, stack, module: moduleName, language, paths: [path] })
      }
    }
  }

  const sorted = [...cells.values()]
    .map((cell) => ({ ...cell, paths: [...new Set(cell.paths)].sort() }))
    .sort(
      (left, right) =>
        left.module.localeCompare(right.module) ||
        left.domain.localeCompare(right.domain) ||
        left.stack.localeCompare(right.stack) ||
        left.language.localeCompare(right.language),
    )
  return options.maxCells && options.maxCells > 0 ? sorted.slice(0, options.maxCells) : sorted
}

/** Cells not produced by `routeAudit` are named, never silently clean. */
export function missingCells(all: readonly RoutingCell[], ran: readonly RoutingCell[]): RoutingCell[] {
  const seen = new Set(ran.map(cellId))
  return all.filter((cell) => !seen.has(cellId(cell)))
}

/** Text table used by the CLI and the report. */
export function renderRoutingMatrix(cells: readonly RoutingCell[], options: { checked?: readonly string[] } = {}): string {
  const lines = [`routing matrix: ${cells.length} cell(s)`]
  const checked = options.checked ? new Set(options.checked) : undefined
  for (const cell of cells) {
    const status = checked ? (checked.has(cellId(cell)) ? "checked" : "unchecked") : undefined
    lines.push(
      `  ${cellId(cell)} — ${cell.paths.length} file(s)${status ? ` [${status}]` : ""}`,
    )
  }
  return lines.join("\n")
}

function languageOf(path: string): string {
  return fileLanguage(path)?.language ?? "unknown"
}
