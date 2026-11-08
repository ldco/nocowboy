/**
 * Database-domain facts.
 *
 * An adapter parses one technology (SQL migrations, a Prisma schema, a Drizzle
 * table definition, an ORM call site) into these shapes. Rules never parse text
 * themselves, so a new ORM is an adapter, not a second rule implementation.
 */

import type { AuditFinding } from "../../finding"
import type { SourceFile } from "../domain/types"

export const ORM_IDS = ["prisma", "drizzle", "sqlalchemy", "gorm", "activerecord", "ef"] as const
export type OrmId = (typeof ORM_IDS)[number]

export interface SqlColumn {
  name: string
  type: string
  notNull: boolean
  primaryKey: boolean
  /** `references` target (`table.column`) when the column declares a foreign key. */
  references?: string
  line: number
}

interface SqlForeignKey {
  column: string
  references: string
  line: number
}

export interface SqlTable {
  name: string
  columns: Map<string, SqlColumn>
  foreignKeys: SqlForeignKey[]
  primaryKey: string[]
  line: number
}

export interface SqlIndex {
  name: string
  table: string
  columns: string[]
  unique: boolean
  line: number
}

export interface SqlSchema {
  tables: Map<string, SqlTable>
  indexes: SqlIndex[]
  /** File that defined each table, for evidence. */
  origin: Map<string, string>
}

export interface OrmModel {
  name: string
  /** File that defines the model; every finding anchors here. */
  path: string
  /** Physical table name when the ORM maps one. */
  table?: string
  columns: string[]
  indexes: string[][]
  relations: Array<{ field: string; target: string }>
  line: number
}

interface OrmMigration {
  path: string
  /** The migration declares a reversible down/rollback step. */
  hasRollback: boolean
}

export interface OrmFacts {
  orm: OrmId
  title: string
  language: string
  /** Files the adapter read. */
  files: string[]
  models: OrmModel[]
  migrations: OrmMigration[]
  findings: AuditFinding[]
  /** True when the adapter saw a schema to compare against migrations. */
  schemaObserved: boolean
}

export interface OrmAdapter {
  id: OrmId
  title: string
  language: string
  /** Marker used for project detection; a file matching it is read by the adapter. */
  marker: RegExp
  analyze(files: readonly SourceFile[]): OrmFacts
}

