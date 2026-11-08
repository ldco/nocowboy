/**
 * tRPC StackPack.
 *
 * Every tRPC procedure is an HTTP endpoint. The two defects a rule can prove
 * are structural: a procedure declared directly on `publicProcedure`/
 * `procedure` has no `.input()` parser, and a destructive procedure on
 * `publicProcedure` has no per-procedure auth. Both match the router
 * declaration, not the handler body.
 */

import { lineText, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/trpc.json"

const VERSION = "1.0.0"

const TRPC = /@trpc\/server|\binitTRPC\b|\bcreateTRPC\b|\b(?:publicProcedure|protectedProcedure|t\.procedure)\b/
const PROCEDURE = /(\bt\.procedure|\b(?:publicProcedure|procedure))\s*\.\s*(query|mutation)\s*\(/g
const DESTRUCTIVE_PUBLIC = /(\w*(?:admin|delete|remove|destroy|purge)\w*)\s*:\s*publicProcedure\b/gi

function isSource(path: string): boolean {
  return /\.(?:ts|tsx|js|jsx)$/.test(path)
}

function unvalidatedProcedure(source: string): StackRuleMatch[] {
  if (!TRPC.test(source)) return []
  const out: StackRuleMatch[] = []
  for (const match of source.matchAll(PROCEDURE)) {
    out.push({ line: source.slice(0, match.index).split("\n").length, evidence: lineText(source, match.index) })
  }
  return out
}

const RULES: StackRule[] = [
  {
    id: "unvalidated-procedure",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "tRPC router procedures",
    message: "A tRPC procedure has no `.input()` parser, so its payload is unvalidated",
    match: whenPath((path) => isSource(path), (file) => unvalidatedProcedure(file.source)),
    examples: FIXTURES.examples["unvalidated-procedure"],
    rationale:
      "tRPC types the handler from the `.input()` parser; without it the runtime payload is whatever the client sent and the handler's input type is a guess.",
    fix: "Attach `.input(zodSchema)` (or another parser) before `.query()`/`.mutation()`.",
    source: "tRPC documentation: input validators",
  },
  {
    id: "destructive-public-procedure",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "tRPC router procedures",
    message: "A destructive procedure is declared on `publicProcedure`",
    match: whenPath((path) => isSource(path), (file) => {
      const out: StackRuleMatch[] = []
      for (const match of file.source.matchAll(DESTRUCTIVE_PUBLIC)) {
        out.push({ line: file.source.slice(0, match.index).split("\n").length, evidence: lineText(file.source, match.index) })
      }
      return out
    }),
    examples: FIXTURES.examples["destructive-public-procedure"],
    rationale:
      "`publicProcedure` adds no session check; a destructive procedure declared on it is callable by anyone who can reach the router.",
    fix: "Declare the procedure on `protectedProcedure` or add an auth middleware that rejects a missing session.",
    source: "tRPC documentation: authorization and protected procedures",
  },
]

export const TRPC_PACK: StackPack = {
  id: "trpc",
  title: "tRPC",
  language: "typescript",
  frameworks: ["@trpc/server", "@trpc/client"],
  priority: "P1",
  kind: "library",
  detection: {
    dependencies: ["@trpc/server", "@trpc/client"],
    configFiles: [],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "per-procedure input validation and authorization",
      "N+1 queries inside a resolver loop",
      "transaction boundaries across several writes",
      "error shape and middleware ordering",
    ],
    idioms: [
      "`.input()` is the runtime parser and the source of the handler type",
      "`protectedProcedure` is where the session check lives",
      "a client can call any procedure that is mounted on the router",
    ],
    contextRecipe: [
      "the router file and every procedure chain",
      "the middleware stack and the context it builds",
      "the database calls inside a resolver",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "tRPC documentation: input validators and protected procedures",
  version: VERSION,
}
