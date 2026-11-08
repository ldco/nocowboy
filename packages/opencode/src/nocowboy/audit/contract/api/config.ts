/**
 * API configuration adapter: CORS policy and transport content types.
 *
 * A wildcard origin combined with credentials is the classic CORS hole: the
 * browser will not send credentials to `*`, so servers that configure both
 * usually reflect the request origin at runtime. A YAML/JSON service config is
 * checked with the same rule as a `cors({...})` call.
 */

import { createFinding, type AuditFinding } from "../../finding"
import { balancedRegion, extensionOf, lineAt, normalizePath, type SourceFile } from "../domain/source"

export const CONFIG_RULE_IDS = {
  corsWildcardCredentials: "api/cors-wildcard-credentials",
} as const

const RULE_VERSION = "1.0.0"
const REPRO = "nocowboy audit api-db"

const CORS_CALL = /\bcors\s*\(/g
const WILDCARD_ORIGIN = /origin\s*:\s*(?:["']\*["']|true)/
const CREDENTIALS = /credentials\s*:\s*true/
const YAML_WILDCARD = /allow_origins\s*:\s*\[[^\]]*["']\*["']|allowedOrigins\s*:\s*\[[^\]]*["']\*["']|origins\s*:\s*\[[^\]]*["']\*["']/
const YAML_CREDENTIALS = /allow_credentials\s*:\s*true|credentials\s*:\s*true/

interface ConfigScan {
  findings: AuditFinding[]
  corsConfigured: boolean
}

export function scanApiConfig(files: readonly SourceFile[]): ConfigScan {
  const findings: AuditFinding[] = []
  let corsConfigured = false
  for (const file of files) {
    const extension = extensionOf(file.path)
    if (["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs"].includes(extension)) {
      for (const match of file.source.matchAll(CORS_CALL)) {
        const open = (match.index ?? 0) + match[0].length - 1
        const region = balancedRegion(file.source, open, { open: "(", close: ")" })
        if (!region) continue
        corsConfigured = true
        if (!WILDCARD_ORIGIN.test(region) || !CREDENTIALS.test(region)) continue
        findings.push(
          createFinding({
            language: "any",
            ruleId: CONFIG_RULE_IDS.corsWildcardCredentials,
            ruleVersion: RULE_VERSION,
            severity: "warning",
            confidence: "hypothesis",
            detector: "deterministic",
            path: file.path,
            line: lineAt(file.source, match.index ?? 0),
            evidence: ["cors() origin is wildcard or reflected", "credentials: true"],
            repro: REPRO,
            message: "CORS allows a wildcard origin together with credentials",
            symbol: `cors:${normalizePath(file.path)}`,
          }),
        )
      }
      continue
    }
    if (!["yaml", "yml", "json", "toml"].includes(extension)) continue
    if (!YAML_WILDCARD.test(file.source) || !YAML_CREDENTIALS.test(file.source)) continue
    corsConfigured = true
    findings.push(
      createFinding({
        language: "any",
        ruleId: CONFIG_RULE_IDS.corsWildcardCredentials,
        ruleVersion: RULE_VERSION,
        severity: "warning",
        confidence: "hypothesis",
        detector: "deterministic",
        path: file.path,
        line: lineAt(file.source, Math.max(0, file.source.search(YAML_WILDCARD))),
        evidence: ["configured origin list contains *", "credentials are enabled"],
        repro: REPRO,
        message: "CORS config allows a wildcard origin together with credentials",
        symbol: `cors:${normalizePath(file.path)}`,
      }),
    )
  }
  return { findings, corsConfigured }
}
