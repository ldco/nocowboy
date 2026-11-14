/**
 * Drizzle StackPack.
 *
 * Drizzle is a query builder with no runtime safety net: `.delete()` without
 * `.where()` deletes the table, `sql.raw()` interpolates a template into SQL,
 * and a query inside a loop is N+1. The rules match the builder chain, so a
 * `Map.delete` or an unrelated `.delete(` is never reported.
 */

import { blockBodies, lineAt, lineText, matchingClose, patternCalls, sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/drizzle.json"

const VERSION = "1.0.0"

const DELETE = /\b(?:db|tx|drizzle)\.delete\s*\(/g
const WHERE_AFTER = /^\s*\.where\s*\(/
const SQL_RAW = /\bsql\.raw\s*\(\s*`[^`]*\$\{/g
const LOOP = /for\s*\([^)]*\)\s*\{/g
const LOOP_QUERY = /\bawait\s+(?:db|tx)\s*\./g

function isSource(path: string): boolean {
  return /\.(?:ts|tsx|js|jsx|mts|cts)$/.test(path)
}

function isProductionPath(path: string): boolean {
  if (/\.(?:test|spec)\./.test(path)) return false
  // The pack sources and language rules are the rule registry, not application
  // code: their fixtures and docstrings quote the very patterns the rules match.
  if (/(?:^|\/)audit\/(?:stacks\/packs|languages)\//.test(path)) return false
  return !/(?:^|\/)(?:test|tests|__tests__|fixtures)\//.test(path)
}

/**
 * The builder chain that follows a call, up to the end of the statement.
 *
 * A fixed character window is not enough: this codebase writes without
 * semicolons and `.set({ …eight lines… }).where(...)` pushed `.where` past a
 * 200-character window, so a correctly scoped update was reported as an
 * unscoped one (2026-11-14). Walk `.name(...)` calls with balanced parentheses
 * and stop at the first token that is not a continuation.
 */
function chainAfter(source: string, close: number): string {
  let index = close + 1
  let chain = ""
  while (index < source.length) {
    const whitespace = /^\s*/.exec(source.slice(index))?.[0] ?? ""
    index += whitespace.length
    if (source[index] === ";") break
    if (source[index] !== ".") break
    const call = /^\.[A-Za-z_$][\w$]*\s*\(/.exec(source.slice(index))
    if (!call) break
    const open = index + call[0].length - 1
    const end = matchingClose(source, open)
    if (end < 0) break
    chain += source.slice(index, end + 1)
    index = end + 1
  }
  return chain
}

function deleteWithoutWhere(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  for (const call of patternCalls(source, DELETE)) {
    if (/\.where\s*\(/.test(chainAfter(source, call.close))) continue
    out.push({ line: call.line, evidence: lineText(source, call.start) })
  }
  return out
}

function loopQuery(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  for (const loop of blockBodies(source, LOOP)) {
    const at = loop.body.search(LOOP_QUERY)
    if (at === -1) continue
    const index = loop.open + 1 + at
    out.push({ line: source.slice(0, index).split("\n").length, evidence: lineText(source, index) })
  }
  return out
}


const UPDATE = /\b(?:db|tx|drizzle)\.update\s*\(/g
const SELECT_STAR = /\b(?:db|tx|drizzle)\.select\s*\(\s*\)\s*\.from\s*\(/g
const FIND_MANY = /\b(?:db|tx)\.query\.[\w.]+?\.findMany\s*\(/g
const TRANSACTION = /\.transaction\s*\(\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*\{/g
const FK_COLUMN = /[A-Za-z_$][\w$]*\s*:\s*(?:uuid|integer|bigint|text|serial)\s*\(\s*["'`][\w.]+_id["'`]\s*\)/g

function updateWithoutWhere(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  for (const call of patternCalls(source, UPDATE)) {
    if (/\.where\s*\(/.test(chainAfter(source, call.close))) continue
    out.push({ line: call.line, evidence: lineText(source, call.start) })
  }
  return out
}

function queryWithoutLimit(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  for (const call of patternCalls(source, FIND_MANY)) {
    if (!/\bwith\s*:/.test(call.args)) continue
    if (/\blimit\s*:/.test(call.args)) continue
    out.push({ line: call.line, evidence: lineText(source, call.start) })
  }
  return out
}

function findManyThenIndex(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  for (const call of patternCalls(source, FIND_MANY)) {
    const tail = source.slice(call.close + 1, call.close + 120)
    const index = /\[\s*0\s*\]/.exec(tail)
    if (!index) continue
    const at = call.close + 1 + index.index
    out.push({ line: lineAt(source, at), evidence: lineText(source, at) })
  }
  return out
}

/**
 * A module-scope `db` binding. Without it, `db.` inside a transaction is a local
 * handle: `Database.transaction((db) => { db.delete(…) })` passes the
 * transaction as its own parameter, and `prune(db: Db)` receives the client as
 * an argument. Both were reported as "global db" (2026-11-14).
 */
const MODULE_DB =
  /^(?:import\s+[^"'\n]*\bdb\b[^"'\n]*\bfrom\b|import\s+\*\s+as\s+db\b|(?:const|let|var)\s+db\b)/m

function transactionUsesGlobalDb(source: string): StackRuleMatch[] {
  if (!MODULE_DB.test(source)) return []
  const out: StackRuleMatch[] = []
  for (const block of blockBodies(source, TRANSACTION)) {
    const header = source.slice(block.start, block.open)
    const list = /\(([^)]*)\)/.exec(header)?.[1] ?? /([A-Za-z_$][\w$]*)\s*=>/.exec(header)?.[1] ?? ""
    const params = list
      .split(",")
      .map((part) => part.trim().split(/[:=\s]/)[0] ?? "")
      .filter(Boolean)
    // The callback's own `db` parameter IS the transaction handle.
    if (params.includes("db")) continue
    const match = /\bdb\s*\./.exec(block.body)
    if (!match) continue
    const index = block.open + 1 + match.index
    out.push({ line: lineAt(source, index), evidence: lineText(source, index) })
  }
  return out
}

function foreignKeyWithoutReference(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  for (const match of source.matchAll(FK_COLUMN)) {
    const at = match.index
    const tail = source.slice(at, at + 200)
    if (/\.references\s*\(/.test(tail)) continue
    out.push({ line: lineAt(source, at), evidence: lineText(source, at) })
  }
  return out
}

const RULES: StackRule[] = [
  {
    id: "delete-without-where",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Drizzle delete statements",
    message: "A Drizzle `.delete()` has no `.where()`, so it deletes every row",
    match: whenPath(
      (path) => isSource(path) && isProductionPath(path),
      (file) => deleteWithoutWhere(file.source),
    ),
    examples: FIXTURES.examples["delete-without-where"],
    rationale:
      "Drizzle renders `.delete(table)` as `DELETE FROM table` with no predicate; an empty filter is a full-table delete and the builder accepts it.",
    fix: "Chain the `.where()` that scopes the delete (or use a test-only reset helper).",
    source: "Drizzle documentation: delete with a filter",
  },
  {
    id: "sql-raw",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Drizzle raw SQL",
    message: "`sql.raw()` interpolates a value into the SQL template",
    match: whenPath(
      (path) => isSource(path) && isProductionPath(path),
      (file) => sourceMatches(file.source, SQL_RAW),
    ),
    examples: FIXTURES.examples["sql-raw"],
    rationale:
      "`sql.raw()` does not parameterize its template; a value interpolated with `${}` becomes SQL and is an injection sink.",
    fix: "Use the tagged `sql` template so the value is passed as a bind parameter.",
    source: "Drizzle documentation: sql template and raw SQL",
  },
  {
    id: "loop-query",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Drizzle queries inside a loop",
    message: "A Drizzle query runs inside a loop, issuing one round trip per iteration (N+1)",
    match: whenPath(
      (path) => isSource(path) && isProductionPath(path),
      (file) => loopQuery(file.source),
    ),
    examples: FIXTURES.examples["loop-query"],
    rationale:
      "A query inside a loop is one database round trip per iteration; the same data is one `inArray` query.",
    fix: "Batch the ids into a single `inArray`/`in` query and join in memory.",
    source: "Drizzle documentation: filters and query batching",
  },
  {
    id: "update-without-where",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Drizzle update statements",
    message: "A Drizzle `.update()` has no `.where()`, so it rewrites every row",
    match: whenPath(
      (path) => isSource(path) && isProductionPath(path),
      (file) => updateWithoutWhere(file.source),
    ),
    examples: FIXTURES.examples["update-without-where"],
    rationale:
      "Drizzle renders `.update(table).set(...)` as `UPDATE table SET ...` with no predicate; the builder accepts it and every row is written.",
    fix: "Chain the `.where()` that scopes the update; batch writes through a transaction when several rows change.",
    source: "Drizzle documentation: update with a filter",
  },
  {
    id: "select-without-projection",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Drizzle select statements",
    message: "`db.select().from(table)` reads every column, including blobs and long text",
    match: whenPath(
      (path) => isSource(path) && isProductionPath(path),
      (file) => sourceMatches(file.source, SELECT_STAR),
    ),
    examples: FIXTURES.examples["select-without-projection"],
    rationale:
      "An empty selection projects every column; on a table with blobs or metadata the row size dominates the query cost.",
    fix: "Project the columns the caller needs: `db.select({ id: table.id, name: table.name })`.",
    source: "Drizzle documentation: partial select",
  },
  {
    id: "query-without-limit",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Drizzle relational queries",
    message: "A relational `findMany` nests `with` relations without a `limit`",
    match: whenPath(
      (path) => isSource(path) && isProductionPath(path),
      (file) => queryWithoutLimit(file.source),
    ),
    examples: FIXTURES.examples["query-without-limit"],
    rationale:
      "A nested `with` array has no implicit bound: a parent with many children multiplies rows and payload without a limit.",
    fix: "Add `limit` to each nested relation (or filter it) so the result has a known bound.",
    source: "Drizzle documentation: relational queries",
  },
  {
    id: "find-many-then-index",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Drizzle relational queries",
    message: "`findMany(...)[0]` fetches every row to read one",
    match: whenPath(
      (path) => isSource(path) && isProductionPath(path),
      (file) => findManyThenIndex(file.source),
    ),
    examples: FIXTURES.examples["find-many-then-index"],
    rationale:
      "The whole result set is materialized before the first element is read; a single row is a `findFirst()` or a `.limit(1)`.",
    fix: "Use `db.query.table.findFirst(...)` or `.limit(1)` and read the row directly.",
    source: "Drizzle documentation: findFirst",
  },
  {
    id: "tx-global-db",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Drizzle transactions",
    message: "A transaction callback writes through the global `db` instead of `tx`",
    match: whenPath(
      (path) => isSource(path) && isProductionPath(path),
      (file) => transactionUsesGlobalDb(file.source),
    ),
    examples: FIXTURES.examples["tx-global-db"],
    rationale:
      "The global client runs outside the transaction, so its writes commit even when the callback rolls back, and they can deadlock with the transaction's own locks.",
    fix: "Use the callback argument `tx` for every statement inside `db.transaction`.",
    source: "Drizzle documentation: transactions",
  },
  {
    id: "fk-missing-references",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Drizzle schema columns",
    message: "A `*_id` column is declared without `.references()`",
    match: whenPath(
      (path) => isSource(path) && isProductionPath(path),
      (file) => foreignKeyWithoutReference(file.source),
    ),
    examples: FIXTURES.examples["fk-missing-references"],
    rationale:
      "A foreign key declared only in the column name is not enforced by the database, so a deleted parent silently orphans its children.",
    fix: "Declare `.references(() => parent.id, { onDelete: 'cascade' | 'restrict' })` on the column.",
    source: "Drizzle documentation: foreign keys",
  },
]


export const DRIZZLE_PACK: StackPack = {
  id: "drizzle",
  title: "Drizzle ORM",
  language: "typescript",
  frameworks: ["drizzle-orm"],
  priority: "P0",
  kind: "library",
  detection: {
    dependencies: ["drizzle-orm"],
    configFiles: ["drizzle.config.ts", "drizzle.config.js"],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "full-table delete and update without a filter",
      "raw SQL interpolation",
      "N+1 queries inside a loop",
      "transaction boundaries across several writes",
      "a multi-table mutation is wrapped in `db.transaction` and uses `tx`",
      "the schema and the generated migrations do not drift (drizzle-kit check)",
      "a destructive migration is expanded and contracted, not applied in one step",
    ],
    idioms: [
      "`.delete(table)` renders no predicate",
      "`sql.raw()` receives a plain string",
      "`inArray` replaces a loop of equality filters",
      "an empty selection projects every column, including blobs",
      "a nested `with` relation has no implicit row limit",
    ],
    contextRecipe: [
      "the query builder chain and its filters",
      "the loop that issues the query",
      "the schema and the column being filtered",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Drizzle documentation: delete, sql template, query filters",
  version: VERSION,
}
