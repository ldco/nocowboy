/**
 * Connection-pool adapter.
 *
 * A pool without an upper bound can exhaust the database's connection limit
 * under load. The adapter proves the bound is absent from the construction
 * site; it does not claim a particular runtime default.
 */

import { createFinding, type AuditFinding } from "../../finding"
import { balancedRegion, extensionOf, lineAt, type SourceFile } from "../domain/source"

export const POOL_RULE_ID = "db/unbounded-connection-pool"

const RULE_VERSION = "1.0.0"
const REPRO = "nocowboy audit api-db"

interface PoolPattern {
  language: string
  construct: RegExp
  bound: RegExp
}

const PATTERNS: readonly PoolPattern[] = [
  { language: "typescript", construct: /\bnew\s+(?:Pool|pg\.Pool)\s*\(|\b(?:mysql|mysql2|pg)\.createPool\s*\(/, bound: /\b(?:max|connectionLimit|maxUses)\s*:/ },
  { language: "python", construct: /\bcreate_engine\s*\(/, bound: /\b(?:pool_size|max_overflow|poolclass)\s*=/ },
  { language: "go", construct: /\bsql\.Open(?:DB)?\s*\(/, bound: /SetMax(?:Open|Idle)Conns\s*\(/ },
]

export function poolFindings(files: readonly SourceFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    const extension = extensionOf(file.path)
    if (!["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs", "py", "go"].includes(extension)) continue
    const pattern = PATTERNS.find((entry) => {
      if (entry.language === "typescript") return ["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs"].includes(extension)
      if (entry.language === "python") return extension === "py"
      return extension === "go"
    })
    if (!pattern) continue
    const match = file.source.match(pattern.construct)
    if (!match || match.index === undefined) continue
    const open = file.source.indexOf("(", match.index)
    const region = open === -1 ? "" : balancedRegion(file.source, open, { open: "(", close: ")" }) ?? ""
    if (pattern.bound.test(region) || pattern.bound.test(file.source)) continue
    findings.push(
      createFinding({
        language: pattern.language,
        ruleId: POOL_RULE_ID,
        ruleVersion: RULE_VERSION,
        severity: "warning",
        confidence: "hypothesis",
        detector: "deterministic",
        path: file.path,
        line: lineAt(file.source, match.index),
        evidence: [`pool construction: ${match[0].trim()}`, "no max/connectionLimit/pool_size bound"],
        repro: REPRO,
        message: "connection pool is constructed without an upper bound",
        symbol: `pool:${file.path}`,
      }),
    )
  }
  return findings
}
