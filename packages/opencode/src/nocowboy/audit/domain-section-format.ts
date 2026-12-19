/**
 * Coverage rendering for one API/database domain section.
 */

interface DomainSectionCoverageLike {
  id: string
  status: string
  files: number
  findings: number
  reason?: string
}

export function domainCoverageLines(coverage: readonly DomainSectionCoverageLike[]): string[] {
  const lines: string[] = ["  coverage:"]
  for (const entry of coverage) {
    const detail = entry.status === "unchecked" || entry.status === "manual" ? ` (${entry.reason ?? entry.status})` : ""
    lines.push(`    ${entry.id} [${entry.status}] ${entry.files} file(s), ${entry.findings} finding(s)${detail}`)
  }
  return lines
}
