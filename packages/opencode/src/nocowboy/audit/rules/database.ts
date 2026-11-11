/**
 * Database audit rule catalog and runner.
 *
 * The catalog is the registry source of truth for the DB domain: destructive
 * migrations, missing indexes, N+1, transaction boundaries, isolation, schema
 * drift, raw SQL, pool bounds and soft delete, for SQL and for every supported
 * ORM. The adapters live under `audit/contract/db/`; this module only names the
 * rules, runs the domain and renders its section.
 *
 * None of these rules is registered as blocking. Blocking requires a shared
 * clean-corpus case (`precision/policy.ts`); the domain advertises which rules
 * its own clean fixtures prove instead, so a future promotion has evidence.
 */

import { loadContractTree, type ContractFile } from "../contract/files"
import { renderDomainSection } from "../report"
import {
  analyzeDatabaseFiles,
  DATABASE_MANUAL_CONTROLS,
  type DatabaseAuditResult,
} from "../contract/db"
import { ORM_RULE_IDS } from "../contract/db/common"
import { POOL_RULE_ID } from "../contract/db/pool"
import { SQL_RULE_IDS } from "../contract/db/sql"
import { normalizePath, type SourceFile } from "../contract/domain/source"
import type { DomainRuleDescriptor } from "../contract/domain/types"

const RULE_VERSION = "1.0.0"
export type { DatabaseAuditResult }

function rule(language: string, id: string, scope: string, blockingEligible = false): DomainRuleDescriptor {
  return {
    language,
    id,
    version: RULE_VERSION,
    scope,
    detector: "deterministic",
    autofixable: false,
    ...(blockingEligible ? { blockingEligible: true } : {}),
  }
}

const CODE_LANGUAGES = ["typescript", "python", "go", "ruby", "csharp"] as const

function perLanguage(
  id: string,
  scope: string,
  languages: readonly string[] = CODE_LANGUAGES,
  blockingEligible = false,
): DomainRuleDescriptor[] {
  return languages.map((language) => rule(language, id, scope, blockingEligible))
}

/** Registry catalog for the database domain; appended to `CORE_RULES`. */
export const DATABASE_RULES: readonly DomainRuleDescriptor[] = [
  rule("sql", SQL_RULE_IDS.destructiveMigration, "migration: DROP TABLE/COLUMN, TRUNCATE, unqualified DELETE, column type change", true),
  rule("sql", SQL_RULE_IDS.missingIndex, "foreign-key column without a leading index", true),
  rule("sql", SQL_RULE_IDS.migrationWithoutTransaction, "multi-statement migration without BEGIN/COMMIT"),
  rule("sql", SQL_RULE_IDS.weakIsolation, "READ UNCOMMITTED transaction isolation", true),
  rule("sql", SQL_RULE_IDS.rawSql, "dynamic SQL built by string concatenation in a migration", true),
  rule("sql", SQL_RULE_IDS.hardDeleteWithSoftDelete, "soft-deleted table removed with a hard DELETE"),
  rule("sql", SQL_RULE_IDS.schemaDrift, "migration schema drifts from the ORM model", true),
  ...perLanguage(ORM_RULE_IDS.nPlusOne, "query inside a loop: one round trip per iteration"),
  ...perLanguage(ORM_RULE_IDS.rawSql, "ORM raw escape hatch with interpolated input", CODE_LANGUAGES, true),
  ...perLanguage(ORM_RULE_IDS.missingTransaction, "several writes in one file without a transaction boundary", CODE_LANGUAGES, true),
  ...perLanguage(ORM_RULE_IDS.missingIndex, "ORM foreign key without an index", ["typescript", "python", "csharp"], true),
  ...perLanguage(ORM_RULE_IDS.migrationWithoutRollback, "migration with an up step and no down/rollback step", ["python", "ruby", "csharp"], true),
  ...perLanguage(SQL_RULE_IDS.schemaDrift, "ORM model and migration schema disagree", ["typescript", "python"], true),
  ...perLanguage(POOL_RULE_ID, "connection pool constructed without an upper bound", ["typescript", "python", "go"], true),
  rule("any", SQL_RULE_IDS.hardDeleteWithSoftDelete, "ORM model hard-deleted although it uses soft delete"),
]

interface DatabaseAuditOptions {
  files?: readonly string[]
  sources?: readonly SourceFile[]
}

function domainFiles(root: string, options: DatabaseAuditOptions): SourceFile[] {
  if (options.sources) return options.sources.map((file) => ({ path: normalizePath(file.path), source: file.source }))
  const tree = loadContractTree(root, { extraExtensions: ["sql", "prisma", "rb", "cs", "php", "yaml", "yml", "json", "toml"] })
  const filter = options.files ? new Set(options.files.map(normalizePath)) : undefined
  return tree.files
    .filter((file: ContractFile) => !filter || filter.has(file.path))
    .map((file: ContractFile) => ({ path: file.path, source: file.source }))
}

/** Read and analyze the database domain under `root`. */
export function runDatabaseAudit(root: string, options: DatabaseAuditOptions = {}): DatabaseAuditResult {
  const result = analyzeDatabaseFiles(domainFiles(root, options))
  return { ...result, blocking: DATABASE_RULES.filter((entry) => entry.blockingEligible === true).map((entry) => entry.id) }
}

/** `db` report section: engines, evidence, unchecked ORMs, attestations. */
export function renderDatabaseSection(result: DatabaseAuditResult): string[] {
  const body = renderDomainSection({
    heading: "db",
    summary: `${result.engines.filter((entry) => entry.status === "checked").length}/${result.engines.length} engine(s) checked, ${result.coverage.files} file(s), ${result.findings.length} finding(s), ${result.schema.tables} table(s), ${result.schema.migrations} migration(s)`,
    coverage: result.coverage.entries,
    findings: result.findings,
    unsupported: result.unsupported,
    manual: result.manual,
    blocking: result.blocking,
  })
  // Same contract as the API section: a heading the coverage map can cite,
  // and the plain-text layout kept verbatim in an indented code block.
  return ["## Database", "", ...body.map((line) => `    ${line}`)]
}
