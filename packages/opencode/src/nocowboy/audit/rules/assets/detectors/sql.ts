/** SQL detectors: destructive migrations, missing indexes, tables without keys. */

import type { AuditFinding } from "../../../finding"
import { emit, matches, type ScanContext } from "./shared"

const CREATE_TABLE = /CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+([A-Za-z0-9_."`]+)\s*\(([\s\S]*?)\)\s*;/gi
const FOREIGN_COLUMN = /FOREIGN\s+KEY\s*\(\s*([A-Za-z0-9_."`]+)\s*\)/gi
const INLINE_REFERENCE = /([A-Za-z0-9_."`]+)\s+[^,]*?\bREFERENCES\s+/gi

function destructiveFindings(context: ScanContext): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const match of matches(context.source, /\b(DROP\s+TABLE(?:\s+IF\s+EXISTS)?|TRUNCATE(?:\s+TABLE)?|ALTER\s+TABLE\b[^;]*\bDROP\b|DROP\s+COLUMN\b)/gi)) {
    findings.push(
      emit(context, "asset/sql-destructive-statement", match.index, `destructive SQL statement: ${match[1].toUpperCase()}`, [match[0].trim()], match[1].toUpperCase()),
    )
  }
  for (const match of matches(context.source, /\bDELETE\s+FROM\s+[A-Za-z0-9_."`]+([^;]*)/gi)) {
    if (/\bWHERE\b/i.test(match[1])) continue
    findings.push(emit(context, "asset/sql-destructive-statement", match.index, "DELETE without a WHERE clause removes every row", [match[0].trim()], "DELETE"))
  }
  return findings
}

function referencedColumns(body: string): string[] {
  const columns = new Set<string>()
  for (const match of matches(body, FOREIGN_COLUMN)) columns.add(match[1].replace(/["`]/g, ""))
  for (const match of matches(body, INLINE_REFERENCE)) {
    const column = match[1].replace(/["`]/g, "")
    if (!/\b(PRIMARY|FOREIGN|UNIQUE|KEY|CONSTRAINT)\b/i.test(column)) columns.add(column)
  }
  return [...columns]
}

function indexed(source: string, table: string, column: string): boolean {
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(
    `CREATE\\s+(?:UNIQUE\\s+)?INDEX[^;]*\\bON\\s+${escape(table)}\\s*\\([^)]*\\b${escape(column)}\\b`,
    "i",
  ).test(source)
}

function tableFindings(context: ScanContext): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const table of matches(context.source, CREATE_TABLE)) {
    const name = table[1]
    const body = table[2]
    if (!/\bPRIMARY\s+KEY\b/i.test(body)) {
      findings.push(
        emit(context, "asset/sql-table-without-primary-key", table.index, `table ${name} has no primary key`, [table[0].split("\n")[0].trim()], name),
      )
    }
    for (const column of referencedColumns(body)) {
      if (indexed(context.source, name, column)) continue
      findings.push(
        emit(context, "asset/sql-missing-index", table.index, `foreign-key column ${name}.${column} has no index`, [`${name}(${column})`], `${name}.${column}`),
      )
    }
  }
  return findings
}

export function scanSql(context: ScanContext): AuditFinding[] {
  return [...destructiveFindings(context), ...tableFindings(context)]
}
