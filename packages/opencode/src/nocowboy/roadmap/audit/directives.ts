// Reading the verifier's report contract and rendering skipped directives.

import { idOf as scopeId } from "@/nocowboy/roadmap/audit-scope"

/**
 * Feature ids the project verifier reported as failing (`FAIL <id>` lines).
 * The verifier contract exists so the audit can turn a failure into work
 * instead of blindly re-bouncing every merged item.
 */
export function parseFailedIds(output: string): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  for (const line of output.split("\n")) {
    const match = line.match(/^\s*FAIL\s+(\S+)/)
    if (!match?.[1] || seen.has(match[1])) continue
    seen.add(match[1])
    ids.push(match[1])
  }
  return ids
}

/** FAIL lines from stdout first, then the combined output as a fallback. */
export function scanFailedIds(stdout: string, output: string): string[] {
  const fromStdout = parseFailedIds(stdout)
  return fromStdout.length > 0 ? fromStdout : parseFailedIds(output)
}

/** Render one raw verify directive for a human-readable skipped list. */
export function describeDirective(entry: unknown): string {
  if (typeof entry === "string") return entry
  if (!entry || typeof entry !== "object") return JSON.stringify(entry)
  const value = entry as { type?: unknown; path?: unknown; pattern?: unknown; command?: unknown; target?: unknown }
  const parts = [value.type, value.path, value.pattern, value.command, value.target].filter(
    (part): part is string => typeof part === "string" && part.length > 0,
  )
  return parts.length > 0 ? parts.join(":") : JSON.stringify(entry)
}

/**
 * The proof of the features an audit could not use, listed explicitly instead
 * of silently skipped. Refusals (`in_progress`/`in_review`) and scoped audits
 * both render this list, so a PASS can never imply coverage it did not have.
 */
export function describeSkippedDirectives(features: unknown, ids: readonly string[]): string[] {
  const wanted = new Set(ids)
  const rows = Array.isArray(features) ? features : []
  const lines: string[] = []
  for (const feature of rows) {
    const id = scopeId(feature)
    if (!id || !wanted.has(id)) continue
    const verify = (feature as { verify?: unknown })?.verify
    if (!Array.isArray(verify) || verify.length === 0) {
      lines.push(`- ${id}: no verify directives`)
      continue
    }
    for (const entry of verify) lines.push(`- ${id}: ${describeDirective(entry)}`)
  }
  return lines
}
