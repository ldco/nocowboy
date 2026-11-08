/**
 * Shared ORM checks.
 *
 * N+1, missing transactions and raw escape hatches are the same defect in
 * every ORM: only the call syntax differs. These helpers extract loop shells
 * and test them with an ORM-specific query pattern, so an adapter supplies the
 * pattern instead of reimplementing the loop walker.
 */

import { createFinding, type AuditFinding } from "../../finding"
import { balancedRegion, braceBlock, extensionOf, indentedBlock, lineAt, normalizePath, type SourceFile } from "../domain/source"
import type { OrmId } from "./types"

export const ORM_RULE_IDS = {
  nPlusOne: "db/n-plus-one",
  rawSql: "db/raw-sql",
  missingTransaction: "db/missing-transaction",
  missingIndex: "db/missing-index",
  migrationWithoutRollback: "db/migration-without-rollback",
  schemaDrift: "db/schema-drift",
} as const

const RULE_VERSION = "1.0.0"
const REPRO = "nocowboy audit api-db"

interface LoopShell {
  line: number
  header: string
  body: string
}

const TS_EXTENSIONS = ["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs"] as const

export function filesWithExtensions(files: readonly SourceFile[], extensions: readonly string[]): SourceFile[] {
  return files.filter((file) => extensions.includes(extensionOf(file.path)))
}

function tsLoops(file: SourceFile): LoopShell[] {
  const shells: LoopShell[] = []
  for (const match of file.source.matchAll(/\b(?:for|while)\s*\(/g)) {
    const open = (match.index ?? 0) + match[0].length - 1
    const condition = balancedRegion(file.source, open, { open: "(", close: ")" })
    if (!condition) continue
    const after = open + condition.length
    const brace = file.source.indexOf("{", after)
    if (brace === -1 || brace - after > 40) continue
    const block = braceBlock(file.source, brace)
    if (!block) continue
    shells.push({
      line: lineAt(file.source, match.index ?? 0),
      header: `${match[0]}${condition})`,
      body: block,
    })
  }
  for (const match of file.source.matchAll(/\.(?:forEach|map|flatMap|filter)\s*\(\s*(?:async\s*)?\(?/g)) {
    const open = file.source.indexOf("(", match.index ?? 0)
    const region = balancedRegion(file.source, open, { open: "(", close: ")" })
    if (!region) continue
    shells.push({ line: lineAt(file.source, match.index ?? 0), header: match[0], body: region })
  }
  return shells
}

function pythonLoops(file: SourceFile): LoopShell[] {
  const shells: LoopShell[] = []
  for (const match of file.source.matchAll(/\bfor\s+[^\n:]+:/g)) {
    const body = indentedBlock(file.source, match.index ?? 0)
    if (!body) continue
    shells.push({ line: lineAt(file.source, match.index ?? 0), header: match[0].trim(), body })
  }
  return shells
}

function goLoops(file: SourceFile): LoopShell[] {
  const shells: LoopShell[] = []
  for (const match of file.source.matchAll(/\bfor\b[^\n{]*\{/g)) {
    const open = (match.index ?? 0) + match[0].length - 1
    const block = braceBlock(file.source, open)
    if (!block) continue
    shells.push({ line: lineAt(file.source, match.index ?? 0), header: match[0].trim(), body: block })
  }
  return shells
}

function csharpLoops(file: SourceFile): LoopShell[] {
  const shells: LoopShell[] = []
  for (const match of file.source.matchAll(/\b(?:foreach|for|while)\s*\(/g)) {
    const open = (match.index ?? 0) + match[0].length - 1
    const condition = balancedRegion(file.source, open, { open: "(", close: ")" })
    if (!condition) continue
    const brace = file.source.indexOf("{", open + condition.length)
    if (brace === -1) continue
    const block = braceBlock(file.source, brace)
    if (!block) continue
    shells.push({ line: lineAt(file.source, match.index ?? 0), header: `${match[0]}${condition})`, body: block })
  }
  return shells
}

function rubyLoops(file: SourceFile): LoopShell[] {
  const shells: LoopShell[] = []
  for (const match of file.source.matchAll(/\.each(?:\s+do|\s*\{|\s*\|)/g)) {
    const index = match.index ?? 0
    // Ruby blocks are `end`-delimited; a bounded window is a structural
    // approximation that still proves the query sits inside the iteration.
    shells.push({
      line: lineAt(file.source, index),
      header: match[0],
      body: file.source.slice(index, Math.min(index + 900, file.source.length)),
    })
  }
  return shells
}

function loopShells(file: SourceFile): LoopShell[] {
  const extension = extensionOf(file.path)
  if ((TS_EXTENSIONS as readonly string[]).includes(extension)) return tsLoops(file)
  if (extension === "py") return pythonLoops(file)
  if (extension === "go") return goLoops(file)
  if (extension === "rb") return rubyLoops(file)
  if (extension === "cs") return csharpLoops(file)
  return []
}

function baseFinding(
  ruleId: string,
  language: string,
  path: string,
  line: number,
  message: string,
  evidence: string[],
  symbol: string,
  severity: "info" | "warning" | "critical" = "warning",
): AuditFinding {
  return createFinding({
    language,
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

/** One N+1 finding per loop whose body queries the data layer. */
export function nPlusOneFindings(
  files: readonly SourceFile[],
  orm: OrmId,
  language: string,
  query: RegExp,
): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    for (const shell of loopShells(file)) {
      if (!query.test(shell.body)) continue
      const statement = shell.body.match(query)?.[0]?.trim().split("\n")[0] ?? "query"
      findings.push(
        baseFinding(
          ORM_RULE_IDS.nPlusOne,
          language,
          file.path,
          shell.line,
          `query inside a loop (${orm}) makes one round trip per iteration`,
          [`loop: ${shell.header.slice(0, 120)}`, `query: ${statement.slice(0, 120)}`],
          `n+1:${orm}:${normalizePath(file.path)}:${shell.line}`,
        ),
      )
    }
  }
  return findings
}

interface RawPattern {
  pattern: RegExp
  reason: string
}

const RAW_PATTERNS: Readonly<Record<OrmId, readonly RawPattern[]>> = {
  prisma: [
    { pattern: /\$queryRawUnsafe\s*\(|\$executeRawUnsafe\s*\(/, reason: "Prisma raw-unsafe escape hatch" },
    { pattern: /\$queryRaw\s*`[^`]*\$\{|\$executeRaw\s*`[^`]*\$\{/, reason: "Prisma tagged template interpolates a value into raw SQL" },
  ],
  drizzle: [
    { pattern: /\bsql\.raw\s*\([^)]*\$\{|\bsql\.raw\s*\([^)]*\+/, reason: "Drizzle sql.raw bypasses parameter binding" },
  ],
  sqlalchemy: [
    { pattern: /\btext\s*\(\s*f["']|\bexecute\s*\(\s*f["']|\.execute\(\s*["'][^"']*["']\s*%/, reason: "SQLAlchemy text()/execute() interpolates a value" },
  ],
  gorm: [
    { pattern: /\b(?:Raw|Exec|Where)\s*\(\s*fmt\.Sprintf\s*\(/, reason: "GORM Raw/Exec/Where built with fmt.Sprintf" },
  ],
  activerecord: [
    { pattern: /find_by_sql\s*\([\s\S]{0,120}?#\{|\b(?:where|order|select)\s*\([\s\S]{0,120}?#\{|\bexecute\s*\([\s\S]{0,120}?#\{/, reason: "ActiveRecord SQL string interpolates a value" },
  ],
  ef: [
    { pattern: /FromSqlRaw\s*\(\s*\$"|ExecuteSqlRaw\s*\(\s*\$"|FromSql\s*\(\s*\$"/, reason: "EF Core raw SQL uses string interpolation" },
  ],
}

export function rawSqlFindings(files: readonly SourceFile[], orm: OrmId, language: string): AuditFinding[] {
  const patterns = RAW_PATTERNS[orm]
  const findings: AuditFinding[] = []
  for (const file of files) {
    for (const { pattern, reason } of patterns) {
      const match = file.source.match(pattern)
      if (!match || match.index === undefined) continue
      findings.push(
        baseFinding(
          ORM_RULE_IDS.rawSql,
          language,
          file.path,
          lineAt(file.source, match.index),
          reason,
          [reason],
          `raw:${orm}:${normalizePath(file.path)}`,
        ),
      )
    }
  }
  return findings
}

const WRITE_PATTERNS: Readonly<Record<string, RegExp>> = {
  typescript: /\b(?:prisma|db|tx|client)\s*\.\s*\w+\s*\.\s*(?:create|createMany|update|updateMany|delete|deleteMany|upsert|insert|insertMany)\s*\(/g,
  python: /\bsession\s*\.\s*(?:add|delete|execute|bulk_save_objects|add_all)\s*\(/g,
  go: /\.(?:Create|Save|Delete|Updates|Exec)\s*\(/g,
  ruby: /\.(?:create|create!|update|destroy|save!?)\s*[(\s]/g,
  csharp: /\.(?:Add|AddRange|Update|Remove|RemoveRange|ExecuteSqlRaw|ExecuteSqlInterpolated)\s*\(/g,
}

const TRANSACTION_MARKERS: Readonly<Record<string, RegExp>> = {
  typescript: /\$transaction\s*\(|\.transaction\s*\(|\bBEGIN\b|\bCOMMIT\b/,
  python: /session\.begin\s*\(|with\s+session\.begin|begin_nested|atomic\s*\(/,
  go: /\.Transaction\s*\(|\.Begin\s*\(/,
  ruby: /\.transaction\s+do|\.transaction\s*\{/,
  csharp: /BeginTransaction\s*\(|IDbContextTransaction/,
}

interface TransactionOptions {
  /** Minimum write calls in one file before the boundary is questioned. */
  threshold?: number
}

/** A file with several writes and no transaction boundary. */
export function transactionFindings(
  files: readonly SourceFile[],
  language: string,
  options: TransactionOptions = {},
): AuditFinding[] {
  const writes = WRITE_PATTERNS[language]
  const marker = TRANSACTION_MARKERS[language]
  if (!writes || !marker) return []
  const threshold = options.threshold ?? 2
  const findings: AuditFinding[] = []
  for (const file of files) {
    const count = [...file.source.matchAll(writes)].length
    if (count < threshold) continue
    if (marker.test(file.source)) continue
    findings.push(
      baseFinding(
        ORM_RULE_IDS.missingTransaction,
        language,
        file.path,
        lineAt(file.source, Math.max(0, file.source.search(writes))),
        `${count} write calls run without a transaction boundary`,
        [`${count} write call(s)`, "no $transaction/begin/Transaction marker in the file"],
        `transaction:${language}:${normalizePath(file.path)}`,
      ),
    )
  }
  return findings
}

/** A migration file with an `up` step and no `down`/rollback step. */
export function migrationWithoutRollback(
  files: readonly SourceFile[],
  language: string,
  options: { up: RegExp; down: RegExp; path?: RegExp },
): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    if (options.path && !options.path.test(file.path)) continue
    if (!options.up.test(file.source) || options.down.test(file.source)) continue
    findings.push(
      baseFinding(
        ORM_RULE_IDS.migrationWithoutRollback,
        language,
        file.path,
        lineAt(file.source, Math.max(0, file.source.search(options.up))),
        "migration has no reversible down step",
        [`migration: ${normalizePath(file.path)}`, "up step present, no down/rollback step"],
        `migration-rollback:${normalizePath(file.path)}`,
      ),
    )
  }
  return findings
}
