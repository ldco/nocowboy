/** JSON, YAML and TOML config detectors: secrets, drift, CI permissions. */

import type { AuditFinding } from "../../../finding"
import { jsonDuplicateKeys, tomlDuplicateKeys, yamlDuplicateKeys, type DuplicateKey } from "./config-keys"
import { emit, matches, type ScanContext } from "./shared"

const SECRET_KEY =
  /(^|[\s"'{,-])(password|passwd|pwd|secret|token|api[_-]?key|apikey|private[_-]?key|access[_-]?key|client[_-]?secret|auth[_-]?token)\s*["']?\s*[:=]\s*(.+)$/i

const PLACEHOLDER =
  /^(?:$|null|true|false|0|~|\$\{|\$\(|\{\{|<|your[-_ ]|change[-_ ]?me|example|dummy|test(?:ing)?$|placeholder|secret$|password$|token$|x{3,}|\*+|process\.env|os\.environ|env\(|vault:|secret:\/\/|@)/i

function secretValue(raw: string): string | undefined {
  let value = raw.trim()
  if (value.startsWith('"') || value.startsWith("'")) {
    const quote = value[0]
    const end = value.indexOf(quote, 1)
    value = end > 0 ? value.slice(1, end) : value.slice(1)
  } else {
    value = value.replace(/\s+#.*$/, "").replace(/\s+\/\/.*$/, "").trim()
  }
  if (value.length < 6 || PLACEHOLDER.test(value)) return undefined
  return value
}

function scanSecrets(context: ScanContext, ruleId: string): AuditFinding[] {
  const findings: AuditFinding[] = []
  let offset = 0
  for (const line of context.source.split("\n")) {
    if (!/^\s*(?:#|\/\/)/.test(line)) {
      const match = SECRET_KEY.exec(line)
      const value = match ? secretValue(match[3]) : undefined
      if (match && value) {
        findings.push(
          emit(context, ruleId, offset + match.index, `possible secret in ${match[2].toLowerCase()}`, [line.trim()], match[2].toLowerCase()),
        )
      }
    }
    offset += line.length + 1
  }
  return findings
}

function duplicateFindings(context: ScanContext, ruleId: string, duplicates: readonly DuplicateKey[]): AuditFinding[] {
  return duplicates.map((duplicate) =>
    emit(context, ruleId, duplicate.offset, `duplicate config key ${duplicate.key}`, [duplicate.key], duplicate.key),
  )
}

export function scanJson(context: ScanContext): AuditFinding[] {
  const findings = [
    ...scanSecrets(context, "asset/json-secret"),
    ...duplicateFindings(context, "asset/json-duplicate-key", jsonDuplicateKeys(context.source)),
  ]
  if ((context.path.split("/").pop() ?? "").toLowerCase() !== "package.json") return findings
  for (const match of matches(context.source, /"(?:pre|post)?(?:install|prepare)"\s*:\s*"([^"]*(?:curl|wget)[^"]*\|\s*(?:sh|bash)[^"]*)"/gi)) {
    findings.push(emit(context, "asset/json-package-script", match.index, "package script pipes a download into a shell", [match[0]], match[1]))
  }
  return findings
}

export function scanYaml(context: ScanContext): AuditFinding[] {
  return [
    ...scanSecrets(context, "asset/yaml-secret"),
    ...duplicateFindings(context, "asset/yaml-duplicate-key", yamlDuplicateKeys(context.source)),
  ]
}

export function scanToml(context: ScanContext): AuditFinding[] {
  return [
    ...scanSecrets(context, "asset/toml-secret"),
    ...duplicateFindings(context, "asset/toml-duplicate-key", tomlDuplicateKeys(context.source)),
  ]
}

export function scanCi(context: ScanContext): AuditFinding[] {
  const permissions = /^\s*permissions\s*:\s*(.*)$/m.exec(context.source)
  if (!permissions) {
    return [emit(context, "asset/ci-permissions", 0, "CI workflow declares no permissions block", ["no top-level permissions:"], "permissions")]
  }
  if (!/write-all/i.test(permissions[1])) return []
  return [
    emit(context, "asset/ci-permissions", permissions.index, "CI workflow grants write-all permissions", [permissions[0].trim()], "permissions"),
  ]
}
