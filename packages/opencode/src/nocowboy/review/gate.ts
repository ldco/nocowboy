/**
 * Pure commit-gate rule for review verdicts.
 *
 * The verdicts live in the product database (`review/store.ts`); this module
 * only turns open rejections into human-readable blockers so the rule can be
 * tested without a database or a git hook.
 */
export interface RejectionRow {
  feature: string
  findings: string[]
}

export function verdictBlockers(rows: RejectionRow[]): string[] {
  return rows.map(
    (row) =>
      `${row.feature}: REJECTED` +
      (row.findings.length ? `\n${row.findings.map((finding) => `  - ${finding}`).join("\n")}` : ""),
  )
}
