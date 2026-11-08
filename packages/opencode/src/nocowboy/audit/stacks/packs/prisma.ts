/**
 * Prisma StackPack.
 *
 * Prisma's defects are the ones the client type system cannot see: a query
 * inside a loop (N+1), a `$queryRawUnsafe` template that interpolates a value
 * instead of binding it, and a `deleteMany()` with no `where` (deletes every
 * row). The pack is a library pack: it runs wherever `prisma`/`@prisma/client`
 * is declared.
 */

import { blockBodies, lineText, sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/prisma.json"

const VERSION = "1.0.0"

const LOOP = /for\s*\([^)]*\)\s*\{/g
const LOOP_QUERY = /\bawait\s+prisma\s*\./g
const RAW_UNSAFE = /\$queryRawUnsafe\s*\(\s*`[^`]*\$\{/g
const DELETE_MANY = /\bdeleteMany\s*\(\s*(?:\{\s*\})?\s*\)/g

function isSource(path: string): boolean {
  return /\.(?:ts|tsx|js|jsx|mts|cts)$/.test(path)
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
    id: "loop-query",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Prisma queries inside a loop",
    message: "A Prisma query runs inside a loop, issuing one round trip per iteration (N+1)",
    match: whenPath((path) => isSource(path), (file) => loopQuery(file.source)),
    examples: FIXTURES.examples["loop-query"],
    rationale:
      "A query inside a loop is one database round trip per iteration; the same data is one `findMany` with an `in` filter.",
    fix: "Batch the ids into a single `findMany`/`where in` query and join in memory.",
    source: "Prisma documentation: query optimization and N+1",
  },
  {
    id: "query-raw-unsafe",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Prisma raw SQL",
    message: "`$queryRawUnsafe` interpolates a value into the SQL template",
    match: whenPath((path) => isSource(path), (file) => sourceMatches(file.source, RAW_UNSAFE)),
    examples: FIXTURES.examples["query-raw-unsafe"],
    rationale:
      "`$queryRawUnsafe` does not parameterize its template; a value interpolated with `${}` becomes SQL and is an injection sink.",
    fix: "Pass the value as a bind parameter (`$1`/`?`) or use the tagged `$queryRaw` template.",
    source: "Prisma documentation: raw queries and SQL injection",
  },
  {
    id: "delete-many-no-where",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Prisma deleteMany",
    message: "`deleteMany()` has no `where`, so it deletes every row in the table",
    match: whenPath((path) => isSource(path), (file) => sourceMatches(file.source, DELETE_MANY)),
    examples: FIXTURES.examples["delete-many-no-where"],
    rationale:
      "Prisma treats an empty `where` as \"match all\"; a missing filter is a full-table delete and the type checker accepts it.",
    fix: "Pass the `where` that scopes the delete, or use `deleteMany({})` only in an explicit test reset.",
    source: "Prisma documentation: deleteMany and filtering",
  },
]

export const PRISMA_PACK: StackPack = {
  id: "prisma",
  title: "Prisma",
  language: "typescript",
  frameworks: ["prisma", "@prisma/client"],
  priority: "P1",
  kind: "library",
  detection: {
    dependencies: ["prisma", "@prisma/client"],
    configFiles: ["schema.prisma"],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "N+1: a query inside a loop or a resolver fan-out",
      "raw SQL interpolation and unsafe query construction",
      "transaction boundaries across several writes",
      "migration and schema drift",
    ],
    idioms: [
      "`findMany({ where: { id: { in: ids } } })` replaces a loop of `findUnique`",
      "`$queryRawUnsafe` does not bind its template",
      "an empty `where` matches every row",
    ],
    contextRecipe: [
      "the resolver and the loop it queries in",
      "the schema model and the relation being walked",
      "the migration directory and the schema it expects",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Prisma documentation: queries, raw SQL, deleteMany",
  version: VERSION,
}
