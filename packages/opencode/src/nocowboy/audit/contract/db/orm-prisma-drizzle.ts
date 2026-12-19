/**
 * Prisma and Drizzle schema parsers.
 *
 * Split from `orms.ts` to keep the adapter file within its size budget; every
 * parser is pure and returns plain model records. Types are exported only for
 * the missing-index checks in `orms.ts`.
 */

import { braceBlock, lineAt, splitTopLevel, type SourceFile } from "../domain/source"

function indexColumns(spec: string): string[] {
  return spec
    .split(",")
    .map((part) => part.trim().replace(/^(?:asc|desc)\s*/i, "").replace(/[`"]/g, ""))
    .filter(Boolean)
}

// ── Prisma ────────────────────────────────────────────────────────────────

export interface PrismaModel {
  name: string
  path: string
  table: string
  columns: string[]
  indexes: string[][]
  foreignKeys: Array<{ field: string; line: number }>
  line: number
}

const PRISMA_MODEL = /\bmodel\s+([A-Za-z_]\w*)\s*\{/g

interface PrismaAccumulator {
  columns: string[]
  indexes: string[][]
  foreignKeys: Array<{ field: string; line: number }>
}

function parsePrismaField(lineText: string, rowLine: number, acc: PrismaAccumulator): void {
  const index = lineText.match(/@@(?:unique|index)\s*\(\s*\[([^\]]*)\]/)
  if (index?.[1]) {
    acc.indexes.push(indexColumns(index[1]))
    return
  }
  if (lineText.startsWith("@@")) return
  const field = lineText.match(/^([A-Za-z_]\w*)\s+([A-Za-z_]\w*)(\[\])?([^/]*)/)
  if (!field?.[1]) return
  const type = field[2] ?? ""
  if (/^(?:String|Int|BigInt|Float|Decimal|Boolean|DateTime|Json|Bytes)$/.test(type)) acc.columns.push(field[1])
  const relation = lineText.match(/@relation\s*\([^)]*fields\s*:\s*\[([^\]]*)\]/)
  if (relation?.[1]) {
    for (const entry of indexColumns(relation[1])) acc.foreignKeys.push({ field: entry, line: rowLine })
  }
}

export function parsePrismaSchema(files: readonly SourceFile[]): PrismaModel[] {
  const models: PrismaModel[] = []
  for (const file of files) {
    for (const match of file.source.matchAll(PRISMA_MODEL)) {
      const open = (match.index ?? 0) + match[0].length - 1
      const block = braceBlock(file.source, open)
      if (!block) continue
      const body = block.slice(1, -1)
      const acc: PrismaAccumulator = { columns: [], indexes: [], foreignKeys: [] }
      let offset = open + 1
      for (const row of body.split("\n")) {
        const lineText = row.trim()
        const rowLine = lineAt(file.source, offset)
        offset += row.length + 1
        if (!lineText || lineText.startsWith("//")) continue
        parsePrismaField(lineText, rowLine, acc)
      }
      const name = match[1] ?? ""
      const line = lineAt(file.source, match.index ?? 0)
      const map = body.match(/@@map\s*\(\s*["']([^"']+)["']\s*\)/)?.[1]
      models.push({ name, path: file.path, table: map ?? name, ...acc, line })
    }
  }
  return models
}

// ── Drizzle ───────────────────────────────────────────────────────────────

export interface DrizzleTable {
  variable: string
  path: string
  table: string
  columns: Map<string, string>
  indexed: Set<string>
  references: Array<{ field: string; line: number }>
  line: number
}

const DRIZZLE_TABLE = /\b(?:const|let|var)\s+([A-Za-z_]\w*)\s*=\s*(?:sqliteTable|pgTable|mysqlTable)\s*\(\s*["']([^"']+)["']\s*,\s*\{/g

function addDrizzleRow(
  row: string,
  rowLine: number,
  columns: Map<string, string>,
  references: Array<{ field: string; line: number }>,
  indexed: Set<string>,
): void {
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

export function parseDrizzleSchema(files: readonly SourceFile[]): DrizzleTable[] {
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
        addDrizzleRow(row, rowLine, columns, references, indexed)
      }
      const afterTable = file.source.slice(open + block.length, open + block.length + 400)
      const indexPattern = /\b(?:index|uniqueIndex)\s*\([^)]*\)\s*\.\s*on\(\s*[A-Za-z_]\w*\.([A-Za-z_]\w*)/g
      for (const matchIndex of afterTable.matchAll(indexPattern)) {
        if (matchIndex[1]) indexed.add(matchIndex[1])
      }
      tables.push({
        variable: match[1] ?? "",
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
