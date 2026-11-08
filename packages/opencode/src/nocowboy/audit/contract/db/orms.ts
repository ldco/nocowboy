/**
 * ORM adapters: Prisma, Drizzle, SQLAlchemy, GORM, ActiveRecord, EF Core.
 *
 * Each adapter parses its own schema dialect into `OrmModel`s and delegates the
 * shared defects to `common.ts` (N+1, raw escape hatches, transaction
 * boundaries, missing rollback). ORM-specific index checks live here because
 * only the dialect knows where a foreign key and an index are declared.
 *
 * Adapter presence is declared, not guessed: a project that imports TypeORM or
 * Sequelize is reported as an unsupported ORM, never silently clean.
 */

import { createFinding, type AuditFinding } from "../../finding"
import { balancedRegion, braceBlock, extensionOf, indentedBlock, lineAt, normalizePath, splitTopLevel, type SourceFile } from "../domain/source"
import { ORM_RULE_IDS, filesWithExtensions, migrationWithoutRollback, nPlusOneFindings, rawSqlFindings, transactionFindings } from "./common"
import { applySqlFile, finalSqlSchema } from "./sql"
import type { OrmAdapter, OrmFacts, OrmId, OrmModel } from "./types"

const RULE_VERSION = "1.0.0"
const REPRO = "nocowboy audit api-db"
const TS = ["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs"]

function finding(
  ruleId: string,
  language: string,
  path: string,
  line: number,
  message: string,
  evidence: string[],
  symbol: string,
): AuditFinding {
  return createFinding({
    language,
    ruleId,
    ruleVersion: RULE_VERSION,
    severity: "warning",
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

function indexColumns(spec: string): string[] {
  return spec
    .split(",")
    .map((part) => part.trim().replace(/^(?:asc|desc)\s*/i, "").replace(/[`"]/g, ""))
    .filter(Boolean)
}

// ── Prisma ────────────────────────────────────────────────────────────────

interface PrismaModel {
  name: string
  path: string
  table: string
  columns: string[]
  indexes: string[][]
  foreignKeys: Array<{ field: string; line: number }>
  line: number
}

const PRISMA_MODEL = /\bmodel\s+([A-Za-z_]\w*)\s*\{/g

function parsePrismaSchema(files: readonly SourceFile[]): PrismaModel[] {
  const models: PrismaModel[] = []
  for (const file of files) {
    for (const match of file.source.matchAll(PRISMA_MODEL)) {
      const name = match[1] ?? ""
      const open = (match.index ?? 0) + match[0].length - 1
      const block = braceBlock(file.source, open)
      if (!block) continue
      const body = block.slice(1, -1)
      const rows = body.split("\n")
      const columns: string[] = []
      const indexes: string[][] = []
      const foreignKeys: Array<{ field: string; line: number }> = []
      const line = lineAt(file.source, match.index ?? 0)
      const map = body.match(/@@map\s*\(\s*["']([^"']+)["']\s*\)/)?.[1]
      let offset = open + 1
      for (const row of rows) {
        const lineText = row.trim()
        const rowLine = lineAt(file.source, offset)
        offset += row.length + 1
        if (!lineText || lineText.startsWith("//")) continue
        const index = lineText.match(/@@(?:unique|index)\s*\(\s*\[([^\]]*)\]/)
        if (index?.[1]) {
          indexes.push(indexColumns(index[1]))
          continue
        }
        if (lineText.startsWith("@@")) continue
        const field = lineText.match(/^([A-Za-z_]\w*)\s+([A-Za-z_]\w*)(\[\])?([^/]*)/)
        if (!field?.[1]) continue
        const type = field[2] ?? ""
        if (/^(?:String|Int|BigInt|Float|Decimal|Boolean|DateTime|Json|Bytes)$/.test(type)) columns.push(field[1])
        const relation = lineText.match(/@relation\s*\([^)]*fields\s*:\s*\[([^\]]*)\]/)
        if (relation?.[1]) {
          for (const entry of indexColumns(relation[1])) foreignKeys.push({ field: entry, line: rowLine })
        }
      }
      models.push({ name, path: file.path, table: map ?? name, columns, indexes, foreignKeys, line })
    }
  }
  return models
}

function prismaMissingIndex(models: readonly PrismaModel[], path: string, findings: AuditFinding[]): void {
  for (const model of models) {
    for (const key of model.foreignKeys) {
      if (model.indexes.some((index) => index[0] === key.field)) continue
      findings.push(
        finding(
          ORM_RULE_IDS.missingIndex,
          "typescript",
          path,
          key.line,
          `Prisma relation key ${model.name}.${key.field} has no @@index`,
          [`${model.name}(${key.field}) has no @@index/@unique`, "a foreign key without a leading index costs a scan per join"],
          `orm-index:prisma:${model.name}.${key.field}`,
        ),
      )
    }
  }
}

// ── Drizzle ───────────────────────────────────────────────────────────────

const DRIZZLE_TABLE = /\b(?:const|let|var)\s+([A-Za-z_]\w*)\s*=\s*(?:sqliteTable|pgTable|mysqlTable)\s*\(\s*["']([^"']+)["']\s*,\s*\{/g
const DRIZZLE_MARKER = /\b(?:sqliteTable|pgTable|mysqlTable)\s*\(/

interface DrizzleTable {
  variable: string
  path: string
  table: string
  columns: Map<string, string>
  indexed: Set<string>
  references: Array<{ field: string; line: number }>
  line: number
}

function parseDrizzleSchema(files: readonly SourceFile[]): DrizzleTable[] {
  const tables: DrizzleTable[] = []
  for (const file of files) {
    for (const match of file.source.matchAll(DRIZZLE_TABLE)) {
      const open = (match.index ?? 0) + match[0].length - 1
      const block = braceBlock(file.source, open)
      if (!block) continue
      const body = block.slice(1, -1)
      const line = lineAt(file.source, match.index ?? 0)
      const columns = new Map<string, string>()
      const references: Array<{ field: string; line: number }> = []
      const indexed = new Set<string>()
      let offset = open + 1
      for (const row of body.split("\n")) {
        const rowLine = lineAt(file.source, offset)
        offset += row.length + 1
        const field = row.match(/^\s*([A-Za-z_]\w*)\s*:\s*[A-Za-z_]\w*\s*\(\s*["']([^"']+)["']/)
        if (field?.[1]) {
          columns.set(field[1], field[2] ?? field[1])
          if (/\.references\s*\(/.test(row)) references.push({ field: field[1], line: rowLine })
        }
        const index = row.match(/\b(?:uniqueIndex|index|primaryKey)\s*\([^)]*\)\s*\.\s*on\(([^)]*)\)/)
        if (index?.[1]) {
          for (const part of splitTopLevel(index[1])) {
            const column = part.match(/[A-Za-z_]\w*\s*\.\s*([A-Za-z_]\w*)\s*$/)
            if (column?.[1]) indexed.add(column[1])
          }
        }
      }
      const variable = match[1] ?? ""
      const afterTable = file.source.slice(open + block.length, open + block.length + 400)
      const indexPattern = /\b(?:index|uniqueIndex)\s*\([^)]*\)\s*\.\s*on\(\s*[A-Za-z_]\w*\.([A-Za-z_]\w*)/g
      for (const matchIndex of afterTable.matchAll(indexPattern)) {
        if (matchIndex[1]) indexed.add(matchIndex[1])
      }
      tables.push({
        variable,
        path: file.path,
        table: match[2] ?? "",
        columns,
        indexed,
        references,
        line,
      })
    }
  }
  return tables
}

function drizzleMissingIndex(tables: readonly DrizzleTable[], path: string, findings: AuditFinding[]): void {
  for (const table of tables) {
    for (const reference of table.references) {
      if (table.indexed.has(reference.field)) continue
      findings.push(
        finding(
          ORM_RULE_IDS.missingIndex,
          "typescript",
          path,
          reference.line,
          `Drizzle relation column ${table.table}.${reference.field} has no index`,
          [`${table.table}(${reference.field}) declares .references() without index()/uniqueIndex()`],
          `orm-index:drizzle:${table.table}.${reference.field}`,
        ),
      )
    }
  }
}

// ── SQLAlchemy ────────────────────────────────────────────────────────────

const SQLALCHEMY_MODEL = /\bclass\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*:/g

interface SqlAlchemyModel {
  name: string
  path: string
  table?: string
  columns: string[]
  foreignKeys: Array<{ field: string; line: number; indexed: boolean }>
  line: number
}

function parseSqlAlchemyModels(files: readonly SourceFile[]): SqlAlchemyModel[] {
  const models: SqlAlchemyModel[] = []
  for (const file of files) {
    for (const match of file.source.matchAll(SQLALCHEMY_MODEL)) {
      const bases = match[2] ?? ""
      if (!/Base|Model|DeclarativeBase|db\.Model/i.test(bases)) continue
      const body = indentedBlock(file.source, match.index ?? 0)
      if (!body) continue
      const line = lineAt(file.source, match.index ?? 0)
      const table = body.match(/__tablename__\s*=\s*["']([^"']+)["']/)?.[1]
      const columns: string[] = []
      const foreignKeys: Array<{ field: string; line: number; indexed: boolean }> = []
      const bodyStart = (match.index ?? 0) + (file.source.slice(match.index ?? 0).indexOf("\n") + 1)
      let offset = bodyStart
      for (const row of body.split("\n")) {
        const rowLine = lineAt(file.source, offset)
        offset += row.length + 1
        const column = row.match(/^\s*([A-Za-z_]\w*)\s*=\s*(?:mapped_column|Column)\s*\(([\s\S]*)$/)
        if (!column?.[1]) continue
        columns.push(column[1])
        if (/ForeignKey\s*\(/.test(column[2] ?? "")) {
          foreignKeys.push({ field: column[1], line: rowLine, indexed: /index\s*=\s*True/.test(column[2] ?? "") })
        }
      }
      models.push({ name: match[1] ?? "", path: file.path, ...(table ? { table } : {}), columns, foreignKeys, line })
    }
  }
  return models
}

function sqlAlchemyMissingIndex(
  files: readonly SourceFile[],
  models: readonly SqlAlchemyModel[],
  findings: AuditFinding[],
): void {
  const explicitByFile = new Map<string, Set<string>>()
  for (const file of files) {
    const explicit = new Set<string>()
    for (const match of file.source.matchAll(/\bIndex\s*\(\s*["'][^"']*["']\s*,\s*["']([^"']+)["']/g)) {
      if (match[1]) explicit.add(match[1].toLowerCase())
    }
    explicitByFile.set(file.path, explicit)
  }
  for (const model of models) {
    const explicit = explicitByFile.get(model.path) ?? new Set<string>()
    for (const key of model.foreignKeys) {
      if (key.indexed || explicit.has(key.field.toLowerCase())) continue
      findings.push(
        finding(
          ORM_RULE_IDS.missingIndex,
          "python",
          model.path,
          key.line,
          `SQLAlchemy foreign key ${model.name}.${key.field} has no index`,
          [`${model.name}.${key.field}: ForeignKey without index=True or Index(...)`],
          `orm-index:sqlalchemy:${model.name}.${key.field}`,
        ),
      )
    }
  }
}

// ── GORM ──────────────────────────────────────────────────────────────────

function gormFindings(go: readonly SourceFile[]): AuditFinding[] {
  return [
    ...nPlusOneFindings(go, "gorm", "go", /\b(?:db|tx)\s*\.\s*(?:Where|Find|First|Take|Last|Joins)\s*\(/),
    ...rawSqlFindings(go, "gorm", "go"),
    ...transactionFindings(go, "go"),
  ]
}

// ── ActiveRecord ──────────────────────────────────────────────────────────

function activeRecordFindings(files: readonly SourceFile[]): AuditFinding[] {
  const ruby = filesWithExtensions(files, ["rb"])
  const migrations = ruby.filter((file) => /ActiveRecord::Migration/.test(file.source))
  return [
    ...nPlusOneFindings(
      ruby,
      "activerecord",
      "ruby",
      /\.(?:where|find_by|find|first|last|pluck|count|includes)\s*\(|\.(?:where|find_by|find|first|last|pluck|count)\b(?!\s*\()/,
    ),
    ...rawSqlFindings(ruby, "activerecord", "ruby"),
    ...migrationWithoutRollback(migrations, "ruby", {
      up: /def\s+(?:up|change)\b/,
      down: /def\s+(?:down|change)\b/,
      path: /migrate|migration/i,
    }),
  ]
}

// ── EF Core ───────────────────────────────────────────────────────────────

function efFindings(files: readonly SourceFile[]): AuditFinding[] {
  const dotnet = filesWithExtensions(files, ["cs"]).filter((file) =>
    /Microsoft\.EntityFrameworkCore|:\s*DbContext\b|DbSet\s*<\s*[A-Z]\w*\s*>|:\s*Migration\b|_context\b/.test(file.source),
  )
  const findings: AuditFinding[] = [
    ...nPlusOneFindings(
      dotnet,
      "ef",
      "csharp",
      /\b(?:context|_context|db)\s*\.\s*[A-Za-z_]\w*\s*\.\s*(?:Where|FirstOrDefault|SingleOrDefault|Find|ToList|Count|Any)\s*\(/,
    ),
    ...rawSqlFindings(dotnet, "ef", "csharp"),
    ...transactionFindings(dotnet, "csharp"),
    ...migrationWithoutRollback(dotnet, "csharp", {
      up: /override\s+void\s+Up\b/,
      down: /override\s+void\s+Down\b/,
      path: /migrations?/i,
    }),
  ]
  for (const file of dotnet) {
    for (const match of file.source.matchAll(/HasForeignKey\s*\(\s*[A-Za-z_]\w*\s*=>\s*([A-Za-z_]\w*)/g)) {
      const property = match[1] ?? ""
      const configured = new RegExp(`HasIndex\\s*\\(\\s*[A-Za-z_]\\w*\\s*=>\\s*${property}\\b`).test(file.source)
      if (configured) continue
      findings.push(
        finding(
          ORM_RULE_IDS.missingIndex,
          "csharp",
          file.path,
          lineAt(file.source, match.index ?? 0),
          `EF foreign key ${property} has no HasIndex`,
          [`HasForeignKey(${property}) without HasIndex(${property})`],
          `orm-index:ef:${property}`,
        ),
      )
    }
  }
  return findings
}

// ── Prisma / Drizzle / SQLAlchemy adapters ────────────────────────────────

function driftFindings(
  models: ReadonlyArray<{ name: string; table: string; columns: readonly string[]; line: number; path: string }>,
  files: readonly SourceFile[],
  language: string,
  orm: OrmId,
): AuditFinding[] {
  const sqlFiles = files.filter((file) => /\.sql$/i.test(file.path))
  if (sqlFiles.length === 0 || models.length === 0) return []
  const schema = finalSqlSchema(sqlFiles)
  // Some stores create their schema with inline DDL (a worker SQLite database
  // next to the app migrations). That DDL is the real schema for those models,
  // so it must be applied before claiming a table is missing.
  for (const file of files) {
    if (/\.sql$/i.test(file.path)) continue
    if (!/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"[]?[A-Za-z_]/i.test(file.source)) continue
    applySqlFile(schema, file.path, file.source)
  }
  const findings: AuditFinding[] = []
  for (const model of models) {
    // Evidence is the model definition, never a file that merely mentions the
    // model name: a `.vscode/launch.json` or a docs spike is not a schema.
    if (!model.path) continue
    const table = schema.tables.get(model.table.toLowerCase())
    if (!table) {
      findings.push(
        finding(
          ORM_RULE_IDS.schemaDrift,
          language,
          model.path,
          Math.max(1, model.line),
          `ORM model ${model.name} (${model.table}) has no matching database table`,
          [
            `ORM model: ${model.name}`,
            `ORM table: ${model.table}`,
            `migrations define: ${[...schema.tables.keys()].sort().join(", ") || "no tables"}`,
          ],
          `drift:${orm}:missing-table:${model.table}`,
        ),
      )
      continue
    }
    if (model.columns.length === 0) continue
    const missing = model.columns.filter((column) => !table.columns.has(column.toLowerCase()))
    if (missing.length === 0) continue
    const origin = schema.origin.get(model.table.toLowerCase()) ?? ""
    findings.push(
      finding(
        ORM_RULE_IDS.schemaDrift,
        language,
        model.path,
        Math.max(1, model.line),
        `ORM model ${model.name} (${model.table}) and table ${model.table} disagree on column(s): ${missing.join(", ")}`,
        [
          `ORM ${model.name}: ${model.columns.join(", ")}`,
          `migration table: ${origin || "unknown file"}`,
          `migrations: ${[...table.columns.keys()].join(", ")}`,
        ],
        `drift:${orm}:${model.table}`,
      ),
    )
  }
  return findings
}

const prismaAdapter: OrmAdapter = {
  id: "prisma",
  title: "Prisma",
  language: "typescript",
  marker: /from\s+["']@prisma\/client["']|new\s+PrismaClient\s*\(|prisma\.[A-Za-z_]\w*\.[A-Za-z_]\w*\s*\(/,
  analyze(files): OrmFacts {
    const schemas = files.filter((file) => extensionOf(file.path) === "prisma")
    const models = parsePrismaSchema(schemas)
    const code = filesWithExtensions(files, TS).filter((file) =>
      /from\s+["']@prisma\/client["']|new\s+PrismaClient\s*\(|prisma\.[A-Za-z_]\w*\.[A-Za-z_]\w*\s*\(/.test(file.source),
    )
    const findings: AuditFinding[] = [
      ...nPlusOneFindings(code, "prisma", "typescript", /\bprisma\s*\.\s*\w+\s*\.\s*(?:findMany|findUnique|findFirst|count|aggregate|groupBy)\s*\(/),
      ...rawSqlFindings(code, "prisma", "typescript"),
      ...transactionFindings(code, "typescript"),
    ]
    for (const file of schemas) prismaMissingIndex(models.filter((model) => file.source.includes(model.name)), file.path, findings)
    const prismaDrift = driftFindings(models, files, "typescript", "prisma")
    findings.push(...prismaDrift)
    return {
      orm: "prisma",
      title: "Prisma",
      language: "typescript",
      files: [...new Set([...schemas.map((file) => file.path), ...code.map((file) => file.path)])],
      models: models.map((model) => ({
        name: model.name,
        path: model.path,
        table: model.table,
        columns: model.columns,
        indexes: model.indexes,
        relations: [],
        line: model.line,
      })),
      migrations: [],
      findings,
      schemaObserved: schemas.length > 0,
    }
  },
}

const drizzleAdapter: OrmAdapter = {
  id: "drizzle",
  title: "Drizzle",
  language: "typescript",
  marker: /from\s+["']drizzle-orm|require\(["']drizzle-orm|from\s+["']drizzle-kit/,
  analyze(files): OrmFacts {
    const schemaFiles = filesWithExtensions(files, TS).filter((file) => DRIZZLE_MARKER.test(file.source))
    const tables = parseDrizzleSchema(schemaFiles)
    const code = filesWithExtensions(files, TS).filter((file) =>
      /from\s+["']drizzle-orm|require\(["']drizzle-orm/.test(file.source),
    )
    const findings: AuditFinding[] = [
      ...nPlusOneFindings(code, "drizzle", "typescript", /\b(?:db|tx)\s*\.\s*(?:select|execute|query)\b|\bdb\s*\.\s*select\s*\(/),
      ...rawSqlFindings(code, "drizzle", "typescript"),
      ...transactionFindings(code, "typescript"),
    ]
    for (const file of schemaFiles) drizzleMissingIndex(tables.filter((table) => file.source.includes(table.table)), file.path, findings)
    const drizzleDrift = driftFindings(
      tables.map((table) => ({
        name: table.table,
        path: table.path,
        table: table.table,
        columns: [...table.columns.values()],
        line: table.line,
      })),
      files,
      "typescript",
      "drizzle",
    )
    findings.push(...drizzleDrift)
    return {
      orm: "drizzle",
      title: "Drizzle",
      language: "typescript",
      files: [...new Set([...schemaFiles.map((file) => file.path), ...code.map((file) => file.path)])],
      models: tables.map((table) => ({
        name: table.table,
        path: table.path,
        table: table.table,
        columns: [...table.columns.values()],
        indexes: [[...table.indexed]],
        relations: [],
        line: table.line,
      })),
      migrations: [],
      findings,
      schemaObserved: schemaFiles.length > 0,
    }
  },
}

const sqlAlchemyAdapter: OrmAdapter = {
  id: "sqlalchemy",
  title: "SQLAlchemy",
  language: "python",
  marker: /from\s+sqlalchemy|import\s+sqlalchemy|declarative_base\s*\(/,
  analyze(files): OrmFacts {
    const python = filesWithExtensions(files, ["py"]).filter((file) =>
      /from\s+sqlalchemy|import\s+sqlalchemy|declarative_base\s*\(/.test(file.source),
    )
    const models = parseSqlAlchemyModels(python)
    const migrations = python.filter((file) => /^def\s+upgrade\b/m.test(file.source))
    const findings: AuditFinding[] = [
      ...nPlusOneFindings(python, "sqlalchemy", "python", /\bsession\s*\.\s*(?:query|get|execute|scalars?)\s*\(|\bselect\s*\(/),
      ...rawSqlFindings(python, "sqlalchemy", "python"),
      ...transactionFindings(python, "python"),
      ...migrationWithoutRollback(migrations, "python", {
        up: /^def\s+upgrade\b/m,
        down: /^def\s+downgrade\b/m,
        path: /versions|migrations/i,
      }),
    ]
    sqlAlchemyMissingIndex(python, models, findings)
    const sqlAlchemyDrift = driftFindings(
      models
        .filter((model) => model.table !== undefined)
        .map((model) => ({
          name: model.name,
          path: model.path,
          table: model.table ?? model.name,
          columns: model.columns,
          line: model.line,
        })),
      files,
      "python",
      "sqlalchemy",
    )
    findings.push(...sqlAlchemyDrift)
    return {
      orm: "sqlalchemy",
      title: "SQLAlchemy",
      language: "python",
      files: python.map((file) => file.path),
      models: models.map((model) => ({
        name: model.name,
        path: model.path,
        ...(model.table ? { table: model.table } : {}),
        columns: model.columns,
        indexes: [],
        relations: model.foreignKeys.map((key) => ({ field: key.field, target: "" })),
        line: model.line,
      })),
      migrations: migrations.map((file) => ({ path: file.path, hasRollback: /^def\s+downgrade\b/m.test(file.source) })),
      findings,
      schemaObserved: models.length > 0,
    }
  },
}

const gormAdapter: OrmAdapter = {
  id: "gorm",
  title: "GORM",
  language: "go",
  marker: /gorm\.io\/gorm|gorm\.Model/,
  analyze(files): OrmFacts {
    const go = filesWithExtensions(files, ["go"]).filter((file) => /gorm\.io\/gorm/.test(file.source))
    const models: OrmModel[] = []
    for (const file of go) {
      for (const match of file.source.matchAll(/\btype\s+([A-Za-z_]\w*)\s+struct\s*\{/g)) {
        const open = (match.index ?? 0) + match[0].length - 1
        const block = braceBlock(file.source, open)
        if (!block) continue
        if (!/gorm:/.test(block) && !/\bgorm\.Model\b/.test(block)) continue
        const columns = [...block.matchAll(/^\s*([A-Za-z_]\w*)\s+[A-Za-z_][\w.]*/gm)].map((entry) => entry[1] ?? "").filter(Boolean)
        models.push({ name: match[1] ?? "", path: file.path, columns, indexes: [], relations: [], line: lineAt(file.source, match.index ?? 0) })
      }
    }
    const findings = gormFindings(go)
    return {
      orm: "gorm",
      title: "GORM",
      language: "go",
      files: go.map((file) => file.path),
      models,
      migrations: [],
      findings,
      schemaObserved: models.length > 0,
    }
  },
}

const activeRecordAdapter: OrmAdapter = {
  id: "activerecord",
  title: "ActiveRecord",
  language: "ruby",
  marker: /<\s*ApplicationRecord\b|<\s*ActiveRecord::Base\b|ActiveRecord::Migration\[/,
  analyze(files): OrmFacts {
    const ruby = filesWithExtensions(files, ["rb"]).filter((file) =>
      /ApplicationRecord|ActiveRecord::Base|ActiveRecord::Migration|find_by_sql|ApplicationRecord/.test(file.source) || /\.each/.test(file.source) || /\.rb$/.test(file.path),
    )
    const models: OrmModel[] = []
    for (const file of ruby) {
      const match = file.source.match(/\bclass\s+([A-Za-z_]\w*)\s*<\s*(?:ApplicationRecord|ActiveRecord::Base)\b/)
      if (!match?.[1]) continue
      models.push({ name: match[1], path: file.path, columns: [], indexes: [], relations: [], line: lineAt(file.source, Math.max(0, file.source.search(/class\s+/))) })
    }
    const findings = activeRecordFindings(ruby)
    return {
      orm: "activerecord",
      title: "ActiveRecord",
      language: "ruby",
      files: ruby.map((file) => file.path),
      models,
      migrations: ruby
        .filter((file) => /ActiveRecord::Migration/.test(file.source))
        .map((file) => ({ path: file.path, hasRollback: /def\s+(?:down|change)\b/.test(file.source) })),
      findings,
      schemaObserved: models.length > 0,
    }
  },
}

const efAdapter: OrmAdapter = {
  id: "ef",
  title: "Entity Framework Core",
  language: "csharp",
  marker: /Microsoft\.EntityFrameworkCore|:\s*DbContext\b|DbSet\s*<\s*[A-Z]\w*\s*>/,
  analyze(files): OrmFacts {
    const dotnet = filesWithExtensions(files, ["cs"]).filter((file) =>
      /Microsoft\.EntityFrameworkCore|:\s*DbContext\b|DbSet\s*<\s*[A-Z]\w*\s*>|:\s*Migration\b|_context\b/.test(file.source),
    )
    const models: OrmModel[] = []
    for (const file of dotnet) {
      for (const match of file.source.matchAll(/\bDbSet<\s*([A-Za-z_]\w*)\s*>\s+([A-Za-z_]\w*)/g)) {
        models.push({ name: match[1] ?? "", path: file.path, columns: [], indexes: [], relations: [], line: lineAt(file.source, match.index ?? 0) })
      }
    }
    const findings = efFindings(dotnet)
    return {
      orm: "ef",
      title: "Entity Framework Core",
      language: "csharp",
      files: dotnet.map((file) => file.path),
      models,
      migrations: dotnet
        .filter((file) => /override\s+void\s+Up\b/.test(file.source))
        .map((file) => ({ path: file.path, hasRollback: /override\s+void\s+Down\b/.test(file.source) })),
      findings,
      schemaObserved: models.length > 0,
    }
  },
}

export const ORM_ADAPTERS: readonly OrmAdapter[] = [
  prismaAdapter,
  drizzleAdapter,
  sqlAlchemyAdapter,
  gormAdapter,
  activeRecordAdapter,
  efAdapter,
]

/** Detected ORMs and unsupported data-layer libraries. */
export function detectOrms(files: readonly SourceFile[]): { supported: OrmId[]; unsupported: Array<{ id: string; reason: string; files: number; examples: string[] }> } {
  const supported: OrmId[] = []
  for (const adapter of ORM_ADAPTERS) {
    if (files.some((file) => adapter.marker.test(file.source))) supported.push(adapter.id)
  }
  const unsupportedMarkers: ReadonlyArray<{ id: string; pattern: RegExp }> = [
    { id: "typeorm", pattern: /from\s+["']typeorm["']|require\(["']typeorm["']\)/ },
    { id: "sequelize", pattern: /from\s+["']sequelize["']|require\(["']sequelize["']\)/ },
    { id: "knex", pattern: /from\s+["']knex["']|require\(["']knex["']\)/ },
    { id: "mikro-orm", pattern: /from\s+["']@mikro-orm\/|require\(["']@mikro-orm\// },
    { id: "mongoose", pattern: /from\s+["']mongoose["']|require\(["']mongoose["']\)|mongoose\.(?:connect|model)\s*\(/ },
    { id: "hibernate", pattern: /org\.hibernate|jakarta\.persistence/ },
    { id: "diesel", pattern: /\buse diesel::|diesel\s*=/ },
  ]
  const unsupported: Array<{ id: string; reason: string; files: number; examples: string[] }> = []
  for (const marker of unsupportedMarkers) {
    const matched = files.filter((file) => marker.pattern.test(file.source))
    if (matched.length === 0) continue
    unsupported.push({
      id: marker.id,
      reason: "detected ORM with no adapter",
      files: matched.length,
      examples: [...new Set(matched.map((file) => normalizePath(file.path)))].slice(0, 3),
    })
  }
  return { supported, unsupported }
}

