/**
 * Drizzle StackPack.
 *
 * Drizzle is a query builder with no runtime safety net: `.delete()` without
 * `.where()` deletes the table, `sql.raw()` interpolates a template into SQL,
 * and a query inside a loop is N+1. The rules match the builder chain, so a
 * `Map.delete` or an unrelated `.delete(` is never reported.
 */

import { blockBodies, lineText, patternCalls, sourceMatches, whenPath } from "../match"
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
  return !/(?:^|\/)(?:test|tests|__tests__|fixtures)\//.test(path)
}

function deleteWithoutWhere(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  for (const call of patternCalls(source, DELETE)) {
    const tail = source.slice(call.close + 1, call.close + 200)
    if (WHERE_AFTER.test(tail)) continue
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
    ],
    idioms: [
      "`.delete(table)` renders no predicate",
      "`sql.raw()` receives a plain string",
      "`inArray` replaces a loop of equality filters",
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
