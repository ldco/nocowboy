/**
 * Zod StackPack.
 *
 * Zod is the boundary validator: the schema is only as strong as the call site
 * that uses it. `parse` throws a 500 out of a request handler, `.passthrough()`
 * lets unknown fields through, `z.coerce.boolean()` turns `"false"` into `true`,
 * an `await` inside `.transform()` makes validation non-deterministic, and a
 * generated insert schema carries every internal column to the client unless it
 * is narrowed with `.omit()`.
 */

import { lineAt, lineText, patternCalls, sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/zod.json"

const VERSION = "1.0.0"

const SCHEMA_PARSE = /\b\w*[Ss]chema\s*\.\s*parse\s*\(/g
const PASSTHROUGH = /\.passthrough\s*\(\s*\)/g
const COERCE_BOOLEAN = /\bz\.coerce\.boolean\s*\(/g
const GENERATED_SCHEMA = /\bcreate(?:Insert|Select)Schema\s*\(/g
const TRANSFORM = /\.(?:transform|refine|superRefine)\s*\(/g

function isSource(path: string): boolean {
  return /\.(?:ts|tsx|js|jsx|mts|cts)$/.test(path)
}

function isBoundary(path: string): boolean {
  return /(?:^|\/)(?:\+server|\+(?:page|layout)\.server|route)\.(?:ts|js)$/.test(path) ||
    /(?:^|\/)(?:server\/api|server\/routes)\//.test(path)
}

function isProductionPath(path: string): boolean {
  if (/\.(?:test|spec)\./.test(path)) return false
  // The pack sources and language rules are the rule registry, not application
  // code: their fixtures and docstrings quote the very patterns the rules match.
  if (/(?:^|\/)audit\/(?:stacks\/packs|languages)\//.test(path)) return false
  return !/(?:^|\/)(?:test|tests|__tests__|fixtures)\//.test(path)
}

function asyncInValidator(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  for (const call of patternCalls(source, TRANSFORM)) {
    if (!/\bawait\b/.test(call.args)) continue
    out.push({ line: call.line, evidence: lineText(source, call.start) })
  }
  return out
}

function unfilteredGeneratedSchema(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  for (const call of patternCalls(source, GENERATED_SCHEMA)) {
    const tail = source.slice(call.close + 1, call.close + 160)
    const stop = tail.indexOf(";")
    const chain = stop === -1 ? tail : tail.slice(0, stop)
    if (/\.(?:omit|pick)\s*\(/.test(chain)) continue
    out.push({ line: call.line, evidence: lineText(source, call.start) })
  }
  return out
}

const RULES: StackRule[] = [
  {
    id: "zod-parse-in-boundary",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "zod request handlers and server boundaries",
    message: "`schema.parse()` in a request handler turns invalid input into a 500",
    match: whenPath((path) => isSource(path) && isBoundary(path), (file) => sourceMatches(file.source, SCHEMA_PARSE)),
    examples: FIXTURES.examples["zod-parse-in-boundary"],
    rationale:
      "`parse` throws a `ZodError` that no handler catches, so a malformed request becomes an unhandled 500 instead of a 400 with the field list.",
    fix: "Use `safeParse` and return a formatted 400 when `!result.success`.",
    source: "Zod documentation: parse vs safeParse",
  },
  {
    id: "zod-passthrough",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "zod object schemas",
    message: "A schema passes unknown fields through instead of stripping them",
    match: whenPath((path) => isSource(path) && isProductionPath(path), (file) => sourceMatches(file.source, PASSTHROUGH)),
    examples: FIXTURES.examples["zod-passthrough"],
    rationale:
      "`z.object` strips unknown keys by default; `.passthrough()` forwards them into the domain object, so a client can add fields the code never validated.",
    fix: "Remove `.passthrough()` (default strip) or use `.strict()` where unknown keys must be rejected.",
    source: "Zod documentation: object unknown keys",
  },
  {
    id: "zod-coerce-boolean",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "zod coercions",
    message: "`z.coerce.boolean()` treats the string \"false\" as true",
    match: whenPath((path) => isSource(path) && isProductionPath(path), (file) =>
      sourceMatches(file.source, COERCE_BOOLEAN),
    ),
    examples: FIXTURES.examples["zod-coerce-boolean"],
    rationale:
      "Boolean coercion uses JavaScript truthiness: every non-empty string, including `\"false\"`, is true, so a query flag cannot be turned off.",
    fix: "Parse the two accepted values explicitly: `z.enum(['true', 'false']).transform((v) => v === 'true')`.",
    source: "Zod documentation: z.coerce",
  },
  {
    id: "zod-async-transform",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "zod transform and refine callbacks",
    message: "A validator callback awaits IO, so validation is async and non-deterministic",
    match: whenPath((path) => isSource(path) && isProductionPath(path), (file) => asyncInValidator(file.source)),
    examples: FIXTURES.examples["zod-async-transform"],
    rationale:
      "`transform` and `refine` are synchronous predicates; an awaited query inside one turns validation into a second data path with its own failure modes and makes it untestable as a pure function.",
    fix: "Keep the schema pure; check uniqueness and other business invariants in the service layer after parsing.",
    source: "Zod documentation: transform and refine are not async",
  },
  {
    id: "zod-insert-schema-unfiltered",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "drizzle-zod generated schemas on a public boundary",
    message: "A generated insert/select schema exposes every table column",
    match: whenPath((path) => isSource(path) && isProductionPath(path), (file) =>
      unfilteredGeneratedSchema(file.source),
    ),
    examples: FIXTURES.examples["zod-insert-schema-unfiltered"],
    rationale:
      "`createInsertSchema(table)` mirrors the table, so internal columns (`id`, `hashed_password`, timestamps) become client-writable or client-visible.",
    fix: "Narrow the generated schema with `.omit({ id: true, hashedPassword: true, createdAt: true, updatedAt: true })`.",
    source: "drizzle-zod documentation: createInsertSchema",
  },
]

export const ZOD_PACK: StackPack = {
  id: "zod",
  title: "Zod",
  language: "typescript",
  frameworks: ["zod"],
  priority: "P1",
  kind: "library",
  detection: {
    dependencies: ["zod"],
    configFiles: [],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "every external input (params, query, body, headers, cookies, queue message) is parsed by a schema",
      "a DTO is derived from the schema, not a hand-written duplicate interface",
      "the database schema and the validation schema stay in sync through drizzle-zod",
      "a public response does not serialize an internal entity",
    ],
    idioms: [
      "`z.infer<typeof Schema>` is the only source of the TypeScript type",
      "`safeParse` at the boundary, `parse` only inside trusted code",
      "`z.object` strips unknown keys; `.strict()` rejects them",
      "a transform is a pure function, never an await",
    ],
    contextRecipe: [
      "the request handler and the schema it parses with",
      "the table definition and the generated schema in the same module",
      "the response mapping between the entity and the DTO",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Zod documentation: parsing, coercion, transform; drizzle-zod generated schemas",
  version: VERSION,
}
