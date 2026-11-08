/**
 * Database audit domain.
 *
 * Applies the SQL adapter (migrations, indexes, isolation, raw SQL, schema
 * drift) and every ORM adapter, then adds the cross-cutting data-layer checks:
 * soft delete vs hard delete, and connection-pool bounds. Manual controls
 * (retention, backup/restore) are listed as attestation entries, never as a
 * pass.
 */

import { dedupeFindings, type AuditFinding, createFinding } from "../../finding"
import type { CoverageEntry, DomainResult, UnsupportedSignal, SourceFile } from "../domain/types"
import { ORM_IDS } from "./types"
import type { SqlSchema } from "./types"
import { auditSql, softDeletedTables } from "./sql"
import { ORM_ADAPTERS, detectOrms } from "./orms"
import { poolFindings } from "./pool"

const RULE_VERSION = "1.0.0"
const REPRO = "nocowboy audit api-db"

interface ManualControl {
  id: string
  title: string
}

export interface DatabaseAuditResult extends DomainResult {
  /** One entry per SQL/ORM adapter in the coverage table. */
  engines: CoverageEntry[]
  unsupported: UnsupportedSignal[]
  /** Manual controls that require an attestation. */
  manual: ManualControl[]
  schema: { tables: number; migrations: number; files: number }
}

/** Manual controls are a fixed part of the domain: the audit cannot run them. */
export const DATABASE_MANUAL_CONTROLS: readonly ManualControl[] = [
  { id: "retention", title: "data-retention policy and purge job (attestation)" },
  { id: "backup-restore", title: "backup and restore drill, verified restore point (attestation)" },
  { id: "migration-plan", title: "production migration/rollback plan reviewed (attestation)" },
]

const SQL_EXTENSIONS = ["sql"]

function softDeleteFindings(files: readonly SourceFile[], schema: SqlSchema): AuditFinding[] {
  const soft = softDeletedTables(schema)
  if (soft.length === 0) return []
  const findings: AuditFinding[] = []
  for (const file of files) {
    if (/\.sql$/i.test(file.path)) {
      for (const table of soft) {
        const pattern = new RegExp(`\\bDELETE\\s+FROM\\s+[\\x60"\\[]?${table}[\\x60"\\]]?\\b`, "i")
        const match = file.source.match(pattern)
        if (!match || match.index === undefined) continue
        if (/\bWHERE\b/i.test(file.source.slice(match.index, match.index + 400))) continue
        findings.push(
          createFinding({
            language: "sql",
            ruleId: "db/hard-delete-with-soft-delete",
            ruleVersion: RULE_VERSION,
            severity: "warning",
            confidence: "hypothesis",
            detector: "deterministic",
            path: file.path,
            line: match.index === undefined ? 1 : file.source.slice(0, match.index).split("\n").length,
            evidence: [`${table} declares a soft-delete column`, `hard delete: ${match[0].trim()}`],
            repro: REPRO,
            message: `table ${table} uses soft delete but is hard-deleted`,
            symbol: `soft-delete:${table}:${file.path}`,
          }),
        )
      }
      continue
    }
    for (const table of soft) {
      const model = new RegExp(`\\b${table}\\b`, "i").test(file.source)
      if (!model || !/\.delete\s*\(/.test(file.source)) continue
      const match = file.source.match(/\.delete\s*\(/)
      if (!match || match.index === undefined) continue
      findings.push(
        createFinding({
          language: "any",
          ruleId: "db/hard-delete-with-soft-delete",
          ruleVersion: RULE_VERSION,
          severity: "warning",
          confidence: "hypothesis",
          detector: "deterministic",
          path: file.path,
          line: file.source.slice(0, match.index).split("\n").length,
          evidence: [`${table} declares a soft-delete column`, "ORM .delete() removes the row"],
          repro: REPRO,
          message: `model ${table} is hard-deleted although it uses soft delete`,
          symbol: `soft-delete:${table}:${file.path}`,
        }),
      )
    }
  }
  return findings
}

function entry(
  id: string,
  title: string,
  status: CoverageEntry["status"],
  files: number,
  findings: number,
  reason?: string,
): CoverageEntry {
  return { id, title, status, files, findings, ...(reason ? { reason } : {}) }
}

/** Analyze an in-memory file set. The test and corpus seam. */
export function analyzeDatabaseFiles(files: readonly SourceFile[]): DatabaseAuditResult {
  const sqlFiles = files.filter((file) => SQL_EXTENSIONS.some((extension) => file.path.toLowerCase().endsWith(`.${extension}`)))
  const sql = auditSql(files)
  const findings: AuditFinding[] = [...sql.findings]
  const entries: CoverageEntry[] = []
  entries.push(
    sqlFiles.length > 0
      ? entry("sql", "SQL migrations/schema", "checked", sqlFiles.length, sql.findings.length)
      : entry("sql", "SQL migrations/schema", "empty", 0, 0),
  )

  const detection = detectOrms(files)
  let schemaObserved = false
  for (const adapter of ORM_ADAPTERS) {
    const facts = adapter.analyze(files)
    schemaObserved = schemaObserved || facts.schemaObserved
    findings.push(...facts.findings)
    const detected = detection.supported.includes(adapter.id)
    entries.push(
      facts.files.length > 0 || detected
        ? entry(adapter.id, adapter.title, "checked", facts.files.length, facts.findings.length)
        : entry(adapter.id, adapter.title, "empty", 0, 0),
    )
  }

  findings.push(...poolFindings(files), ...softDeleteFindings(files, sql.schema))

  if (!schemaObserved) {
    entries.push(entry("schema-drift", "ORM schema vs migrations", "unchecked", 0, 0, "no ORM schema observed"))
  } else if (sql.migrations.length === 0) {
    entries.push(entry("schema-drift", "ORM schema vs migrations", "unchecked", 0, 0, "no SQL migrations to compare"))
  } else {
    entries.push(entry("schema-drift", "ORM schema vs migrations", "checked", sql.migrations.length, 0))
  }

  const soft = softDeletedTables(sql.schema)
  entries.push(
    soft.length > 0
      ? entry("soft-delete", "soft delete vs hard delete", "checked", soft.length, findings.filter((item) => item.ruleId === "db/hard-delete-with-soft-delete").length)
      : entry("soft-delete", "soft delete vs hard delete", "empty", 0, 0),
  )

  const poolFiles = files.filter((file) => /new\s+(?:Pool|pg\.Pool|mysql\.createPool)\s*\(|createPool\s*\(|create_engine\s*\(|sql\.Open(?:DB)?\s*\(/.test(file.source))
  entries.push(
    poolFiles.length > 0
      ? entry("pool", "connection pool bound", "checked", poolFiles.length, findings.filter((item) => item.ruleId === "db/unbounded-connection-pool").length)
      : entry("pool", "connection pool bound", "empty", 0, 0),
  )

  for (const control of DATABASE_MANUAL_CONTROLS) {
    entries.push(entry(control.id, control.title, "manual", 0, 0, "attestation required"))
  }

  return {
    findings: dedupeFindings(findings),
    coverage: {
      entries: entries.sort((left, right) => left.id.localeCompare(right.id)),
      unsupported: detection.unsupported,
      files: files.length,
    },
    engines: entries.filter((item) => (ORM_IDS as readonly string[]).includes(item.id) || item.id === "sql"),
    unsupported: detection.unsupported,
    manual: [...DATABASE_MANUAL_CONTROLS],
    schema: { tables: sql.schema.tables.size, migrations: sql.migrations.length, files: sqlFiles.length },
  }
}

/** ORM ids the domain supports; exported for the coverage test. */

