/**
 * SQLAlchemy schema parser.
 *
 * Split from `orms.ts` to keep the adapter file within its size budget; the
 * model type is exported only for the missing-index check in `orms.ts`.
 */

import { indentedBlock, lineAt, type SourceFile } from "../domain/source"

export interface SqlAlchemyModel {
  name: string
  path: string
  table?: string
  columns: string[]
  foreignKeys: Array<{ field: string; line: number; indexed: boolean }>
  line: number
}

const SQLALCHEMY_MODEL = /\bclass\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*:/g

function addSqlAlchemyRow(
  row: string,
  rowLine: number,
  columns: string[],
  foreignKeys: Array<{ field: string; line: number; indexed: boolean }>,
): void {
  const column = row.match(/^\s*([A-Za-z_]\w*)\s*=\s*(?:mapped_column|Column)\s*\(([\s\S]*)$/)
  if (!column?.[1]) return
  columns.push(column[1])
  if (/ForeignKey\s*\(/.test(column[2] ?? "")) {
    foreignKeys.push({ field: column[1], line: rowLine, indexed: /index\s*=\s*True/.test(column[2] ?? "") })
  }
}

export function parseSqlAlchemyModels(files: readonly SourceFile[]): SqlAlchemyModel[] {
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
        addSqlAlchemyRow(row, rowLine, columns, foreignKeys)
      }
      models.push({ name: match[1] ?? "", path: file.path, ...(table ? { table } : {}), columns, foreignKeys, line })
    }
  }
  return models
}
