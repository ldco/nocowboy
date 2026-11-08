/**
 * SQL schema and migration adapter.
 *
 * Reads DDL structurally: tables, columns, foreign keys, indexes and the
 * migration statements that mutate them. A migration file is applied to an
 * in-memory schema, so a chain of `CREATE TABLE` / `ALTER TABLE` files yields
 * the table set the database actually has — which is what makes the missing
 * index and schema-drift checks honest instead of per-file guesses.
 *
 * The adapter never executes SQL and never infers a dialect it cannot see: a
 * destructive statement is reported with its exact text, and an unparseable
 * file is a coverage hole.
 */

import { createFinding, type AuditFinding } from "../../finding"
import { isMigrationPath, lineAt, matches, normalizePath, splitTopLevel } from "../domain/source"
import type { SqlColumn, SqlIndex, SqlSchema, SqlTable } from "./types"

export const SQL_RULE_IDS = {
  destructiveMigration: "db/destructive-migration",
  missingIndex: "db/missing-index",
  migrationWithoutTransaction: "db/migration-without-transaction",
  weakIsolation: "db/weak-isolation",
  rawSql: "db/raw-sql",
  hardDeleteWithSoftDelete: "db/hard-delete-with-soft-delete",
  schemaDrift: "db/schema-drift",
} as const

const RULE_VERSION = "1.0.0"
const REPRO = "nocowboy audit api-db"

const CONSTRAINT_WORDS = /^(?:CONSTRAINT|PRIMARY|FOREIGN|UNIQUE|CHECK|KEY|INDEX)\b/i
const NOT_DESTRUCTIVE_FILE = /(?:^|[./_-])(?:down|rollback|revert|undo)(?:[./_-]|$)/i

function unquote(name: string): string {
  return name.trim().replace(/^[`"[]|[`"\]]$/g, "").replace(/[`"[\]]/g, "").toLowerCase()
}

/** Blank SQL comments and single-quoted strings, preserving offsets. */
export function maskSql(source: string): string {
  const out = source.split("")
  const blank = (from: number, to: number): void => {
    for (let index = from; index < to && index < out.length; index++) if (out[index] !== "\n") out[index] = " "
  }
  let index = 0
  while (index < source.length) {
    const ch = source.charAt(index)
    const next = source.charAt(index + 1)
    if (ch === "-" && next === "-") {
      const end = source.indexOf("\n", index)
      const stop = end === -1 ? source.length : end
      blank(index, stop)
      index = stop
      continue
    }
    if (ch === "#") {
      const end = source.indexOf("\n", index)
      const stop = end === -1 ? source.length : end
      blank(index, stop)
      index = stop
      continue
    }
    if (ch === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2)
      const stop = end === -1 ? source.length : end + 2
      blank(index, stop)
      index = stop
      continue
    }
    if (ch === "'") {
      let cursor = index + 1
      while (cursor < source.length) {
        if (source.charAt(cursor) === "'" && source.charAt(cursor + 1) === "'") {
          cursor += 2
          continue
        }
        if (source.charAt(cursor) === "'") break
        cursor++
      }
      const stop = Math.min(cursor + 1, source.length)
      blank(index + 1, stop - 1)
      index = stop
      continue
    }
    index++
  }
  return out.join("")
}

function columnFrom(raw: string, line: number): SqlColumn | undefined {
  const text = raw.trim()
  if (!text || CONSTRAINT_WORDS.test(text)) return undefined
  const name = text.match(/^([`"[]?[A-Za-z_][\w.]*[`"\]]?)\s+([^\s]+(?:\s*\([^)]*\))?)/)
  if (!name?.[1]) return undefined
  const rest = text.slice(name[0].length)
  const reference = rest.match(/REFERENCES\s+([`"[]?[\w.]+[`"\]]?)\s*\(\s*([`"[]?[\w]+[`"\]]?)\s*\)/i)
  const type = (name[2] ?? "unknown").replace(/\s+/g, " ")
  return {
    name: unquote(name[1]),
    type: type.toLowerCase(),
    notNull: /\bNOT\s+NULL\b/i.test(rest),
    primaryKey: /\bPRIMARY\s+KEY\b/i.test(rest),
    ...(reference?.[1] && reference[2] ? { references: `${unquote(reference[1])}.${unquote(reference[2])}` } : {}),
    line,
  }
}

function tableConstraint(statement: string): { primaryKey: string[]; foreignKeys: Array<{ column: string; references: string }> } {
  const primaryKey: string[] = []
  const foreignKeys: Array<{ column: string; references: string }> = []
  const primary = statement.match(/PRIMARY\s+KEY\s*\(([^)]*)\)/i)
  if (primary?.[1]) {
    for (const part of splitTopLevel(primary[1])) primaryKey.push(unquote(part))
  }
  const foreign = statement.match(/FOREIGN\s+KEY\s*\(\s*([^)]*?)\s*\)\s*REFERENCES\s+([`"[]?[\w.]+[`"\]]?)\s*\(\s*([^)]*?)\s*\)/i)
  if (foreign?.[1] && foreign[2] && foreign[3]) {
    const target = `${unquote(foreign[2])}.${unquote(foreign[3])}`
    for (const part of splitTopLevel(foreign[1])) foreignKeys.push({ column: unquote(part), references: target })
  }
  return { primaryKey, foreignKeys }
}

function findTableOpen(source: string, start: number): number {
  for (let index = start; index < source.length; index++) if (source.charAt(index) === "(") return index
  return -1
}

function balancedSql(source: string, open: number): string | undefined {
  let depth = 0
  for (let index = open; index < source.length; index++) {
    const ch = source.charAt(index)
    if (ch === "(") depth++
    else if (ch === ")") {
      depth--
      if (depth === 0) return source.slice(open, index + 1)
    }
  }
  return undefined
}

/**
 * Apply every statement in one SQL file to the schema, in source order.
 *
 * Order matters: a SQLite rebuild creates a temp table, drops the old one and
 * renames the temp table. Applying "all creates, then all alters, then all
 * drops" would delete the renamed table and invent an index drift finding.
 */
export function applySqlFile(schema: SqlSchema, path: string, source: string): void {
  const masked = maskSql(source)
  interface Statement {
    index: number
    kind: "create-table" | "create-index" | "alter-table" | "drop-table"
    match: RegExpExecArray
  }
  const statements: Statement[] = []
  for (const match of matches(masked, /CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+([`"[]?[\w.]+[`"\]]?)/gi)) {
    statements.push({ index: match.index ?? 0, kind: "create-table", match })
  }
  for (const match of matches(masked, /CREATE\s+(UNIQUE\s+)?INDEX(?:\s+IF\s+NOT\s+EXISTS)?\s+([`"[]?[\w.]+[`"\]]?)\s+ON\s+([`"[]?[\w.]+[`"\]]?)\s*\(([^)]*)\)/gi)) {
    statements.push({ index: match.index ?? 0, kind: "create-index", match })
  }
  for (const match of matches(masked, /ALTER\s+TABLE\s+([`"[]?[\w.]+[`"\]]?)\s+([^;]+)/gi)) {
    statements.push({ index: match.index ?? 0, kind: "alter-table", match })
  }
  for (const match of matches(masked, /DROP\s+TABLE(?:\s+IF\s+EXISTS)?\s+([`"[]?[\w.]+[`"\]]?)/gi)) {
    statements.push({ index: match.index ?? 0, kind: "drop-table", match })
  }
  statements.sort((left, right) => left.index - right.index)

  const lineOf = (offset: number): number => lineAt(source, offset)
  for (const statement of statements) {
    const match = statement.match
    const line = lineOf(statement.index)
    if (statement.kind === "create-table") {
      const name = unquote(match[1] ?? "")
      if (!name) continue
      const open = findTableOpen(masked, statement.index + match[0].length)
      const body = open === -1 ? undefined : balancedSql(masked, open)
      if (!body) continue
      const table: SqlTable = { name, columns: new Map(), foreignKeys: [], primaryKey: [], line }
      for (const raw of splitTopLevel(body.slice(1, -1))) {
        const column = columnFrom(raw, line)
        if (column) {
          table.columns.set(column.name, column)
          if (column.primaryKey) table.primaryKey.push(column.name)
          if (column.references) table.foreignKeys.push({ column: column.name, references: column.references, line })
          continue
        }
        const constraint = tableConstraint(raw)
        table.primaryKey.push(...constraint.primaryKey)
        for (const foreignKey of constraint.foreignKeys) table.foreignKeys.push({ ...foreignKey, line })
      }
      schema.tables.set(name, table)
      schema.origin.set(name, path)
      continue
    }
    if (statement.kind === "create-index") {
      const columns = splitTopLevel(match[4] ?? "").map((part) => unquote(part.split(/\s+/)[0] ?? ""))
      schema.indexes.push({
        name: unquote(match[2] ?? ""),
        table: unquote(match[3] ?? ""),
        columns,
        unique: Boolean(match[1]),
        line,
      })
      continue
    }
    if (statement.kind === "drop-table") {
      const name = unquote(match[1] ?? "")
      schema.tables.delete(name)
      schema.origin.delete(name)
      schema.indexes = schema.indexes.filter((index) => index.table !== name)
      continue
    }

    const tableName = unquote(match[1] ?? "")
    const table = schema.tables.get(tableName)
    if (!table) continue
    const body = match[2] ?? ""
    const renameTable = body.match(/RENAME\s+TO\s+([`"[]?[\w.]+[`"\]]?)/i)
    if (renameTable?.[1]) {
      const renamed = unquote(renameTable[1])
      schema.tables.delete(tableName)
      schema.tables.set(renamed, { ...table, name: renamed })
      schema.origin.delete(tableName)
      schema.origin.set(renamed, path)
      for (const index of schema.indexes) if (index.table === tableName) index.table = renamed
      continue
    }
    for (const add of matches(body, /ADD\s+(?:COLUMN\s+)?([^,]+)/gi)) {
      const column = columnFrom(add[1] ?? "", line)
      if (!column) continue
      table.columns.set(column.name, column)
      if (column.references) table.foreignKeys.push({ column: column.name, references: column.references, line })
    }
    for (const drop of matches(body, /DROP\s+(?:COLUMN\s+)?([`"[]?[\w.]+[`"\]]?)/gi)) {
      table.columns.delete(unquote(drop[1] ?? ""))
    }
    for (const rename of matches(body, /RENAME\s+COLUMN\s+([`"[]?[\w.]+[`"\]]?)\s+TO\s+([`"[]?[\w.]+[`"\]]?)/gi)) {
      const from = unquote(rename[1] ?? "")
      const to = unquote(rename[2] ?? "")
      const column = table.columns.get(from)
      if (!column) continue
      table.columns.delete(from)
      table.columns.set(to, { ...column, name: to })
    }
    const foreign = body.match(/FOREIGN\s+KEY\s*\(\s*([^)]*?)\s*\)\s*REFERENCES\s+([`"[]?[\w.]+[`"\]]?)\s*\(\s*([^)]*?)\s*\)/i)
    if (foreign?.[1] && foreign[2] && foreign[3]) {
      table.foreignKeys.push({
        column: unquote(foreign[1]),
        references: `${unquote(foreign[2])}.${unquote(foreign[3])}`,
        line,
      })
    }
  }
}

/** Final schema after applying `files` in path order (timestamps sort). */
export function finalSqlSchema(files: ReadonlyArray<{ path: string; source: string }>): SqlSchema {
  const schema: SqlSchema = { tables: new Map(), indexes: [], origin: new Map() }
  for (const file of [...files].sort((left, right) => normalizePath(left.path).localeCompare(normalizePath(right.path)))) {
    applySqlFile(schema, file.path, file.source)
  }
  return schema
}

function indexed(schema: SqlSchema, table: string, column: string): boolean {
  if (schema.tables.get(table)?.primaryKey.includes(column)) return true
  return schema.indexes.some((index) => index.table === table && index.columns[0] === column)
}

function sqlFinding(
  ruleId: string,
  path: string,
  line: number,
  message: string,
  evidence: string[],
  symbol: string,
  severity: "warning" | "critical" = "warning",
): AuditFinding {
  return createFinding({
    language: "sql",
    ruleId,
    ruleVersion: RULE_VERSION,
    severity,
    confidence: "hypothesis",
    detector: "deterministic",
    path,
    line,
    evidence,
    repro: REPRO,
    message,
    symbol,
  })
}

interface SqlAudit {
  findings: AuditFinding[]
  /** Migration schema after every file is applied. */
  schema: SqlSchema
  /** Files that looked like migrations. */
  migrations: string[]
  /** Files whose DDL statements were applied (schema + migrations). */
  schemaFiles: string[]
}

/** Check every SQL file. Migration-only checks run on migration paths. */
export function auditSql(files: ReadonlyArray<{ path: string; source: string }>): SqlAudit {
  const findings: AuditFinding[] = []
  const migrations: string[] = []
  const schemaFiles: string[] = []
  for (const file of files) {
    if (!/\.sql$/i.test(file.path)) continue
    const masked = maskSql(file.source)
    const migration = isMigrationPath(file.path)
    if (migration) migrations.push(file.path)
    if (/\bCREATE\s+TABLE\b/i.test(masked) || /\bALTER\s+TABLE\b/i.test(masked)) schemaFiles.push(file.path)
    if (!migration) continue
    if (NOT_DESTRUCTIVE_FILE.test(file.path)) continue

    for (const match of matches(masked, /\b(DROP\s+TABLE(?:\s+IF\s+EXISTS)?|TRUNCATE(?:\s+TABLE)?|ALTER\s+TABLE\b[^;]*\bDROP\s+(?:COLUMN\s+)?[`"[]?[\w.]+|ALTER\s+TABLE\b[^;]*\b(?:ALTER|MODIFY)\s+(?:COLUMN\s+)?[`"[]?[\w.]+[^;]*\bTYPE\b)/gi)) {
      const statement = match[1]?.replace(/\s+/g, " ").trim() ?? ""
      findings.push(
        sqlFinding(
          SQL_RULE_IDS.destructiveMigration,
          file.path,
          lineAt(file.source, match.index ?? 0),
          `destructive migration statement: ${statement.split(" ").slice(0, 3).join(" ").toUpperCase()}`,
          [file.source.split("\n")[lineAt(file.source, match.index ?? 0) - 1]?.trim() ?? statement],
          `migration:${normalizePath(file.path)}:${lineAt(file.source, match.index ?? 0)}`,
          "critical",
        ),
      )
    }
    for (const match of matches(masked, /\bDELETE\s+FROM\s+([`"[]?[\w.]+[`"\]]?)([^;]*)/gi)) {
      if (/\bWHERE\b/i.test(match[2] ?? "")) continue
      findings.push(
        sqlFinding(
          SQL_RULE_IDS.destructiveMigration,
          file.path,
          lineAt(file.source, match.index ?? 0),
          "DELETE without a WHERE clause removes every row",
          [file.source.split("\n")[lineAt(file.source, match.index ?? 0) - 1]?.trim() ?? match[0].trim()],
          `migration-delete:${normalizePath(file.path)}`,
          "critical",
        ),
      )
    }

    const statements = matches(masked, /^\s*(?:CREATE|ALTER|DROP|TRUNCATE|DELETE|INSERT|UPDATE)\b/gim).length
    const transactional = /\b(?:BEGIN|START\s+TRANSACTION)\b/i.test(masked) && /\b(?:COMMIT|ROLLBACK)\b/i.test(masked)
    if (statements >= 2 && !transactional) {
      findings.push(
        sqlFinding(
          SQL_RULE_IDS.migrationWithoutTransaction,
          file.path,
          1,
          "migration runs multiple DDL statements without a transaction",
          [`${statements} DDL statement(s)`, "no BEGIN/START TRANSACTION + COMMIT/ROLLBACK pair"],
          `migration-tx:${normalizePath(file.path)}`,
        ),
      )
    }

    if (/\bREAD\s+UNCOMMITTED\b/i.test(masked)) {
      findings.push(
        sqlFinding(
          SQL_RULE_IDS.weakIsolation,
          file.path,
          lineAt(file.source, Math.max(0, file.source.search(/READ\s+UNCOMMITTED/i))),
          "transaction runs at READ UNCOMMITTED isolation",
          ["READ UNCOMMITTED permits dirty reads"],
          `isolation:${normalizePath(file.path)}`,
        ),
      )
    }

    for (const match of matches(masked, /\b(?:EXECUTE\s+(?:IMMEDIATE\s+)?|PREPARE\s+\w+\s+FROM\s+|sp_executesql\s+)[^;\n]*(?:\|\||\+)/gi)) {
      findings.push(
        sqlFinding(
          SQL_RULE_IDS.rawSql,
          file.path,
          lineAt(file.source, match.index ?? 0),
          "dynamic SQL is built by string concatenation",
          [match[0].trim().slice(0, 160)],
          `raw-sql:${normalizePath(file.path)}`,
        ),
      )
    }
  }

  const schema = finalSqlSchema(files.filter((file) => /\.sql$/i.test(file.path)))
  for (const table of schema.tables.values()) {
    for (const foreignKey of table.foreignKeys) {
      if (indexed(schema, table.name, foreignKey.column)) continue
      findings.push(
        sqlFinding(
          SQL_RULE_IDS.missingIndex,
          schema.origin.get(table.name) ?? table.name,
          foreignKey.line,
          `foreign key ${table.name}.${foreignKey.column} has no index`,
          [`${table.name}(${foreignKey.column}) -> ${foreignKey.references}`, "no primary-key or leading index on the column"],
          `index:${table.name}.${foreignKey.column}`,
        ),
      )
    }
  }
  return { findings, schema, migrations, schemaFiles }
}

/** Table names in a final schema that declare a soft-delete column. */
export function softDeletedTables(schema: SqlSchema): string[] {
  return [...schema.tables.values()]
    .filter((table) => table.columns.has("deleted_at") || table.columns.has("deletedat"))
    .map((table) => table.name)
}
