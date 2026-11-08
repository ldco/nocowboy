/**
 * Koa StackPack.
 *
 * Koa's contract is the onion: a middleware receives `next`, calls it exactly
 * once, and awaits it; `ctx` is the only per-request state, so a module-level
 * variable leaks between requests. The pack proves the six ways that contract
 * breaks — a double `next()`, a missing `await`, a module-scope assignment in a
 * middleware, an unvalidated body, an unguarded admin route, a wildcard CORS —
 * plus the missing `app.on("error")` listener that leaves a thrown error
 * unlogged.
 */

import { blockBodies, lineText, patternCalls, sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/koa.json"

const VERSION = "1.0.0"

const KOA = /\bfrom\s+["']koa["']|\brequire\(\s*["']koa["']\s*\)|new\s+Koa\s*\(/
const KOA_ROUTER = /\bfrom\s+["'](?:@koa\/router|koa-router)["']|\brequire\(\s*["'](?:@koa\/router|koa-router)["']\s*\)/
const KOA_CORS = /\bfrom\s+["'](?:@koa\/cors|koa-cors)["']|\brequire\(\s*["'](?:@koa\/cors|koa-cors)["']\s*\)/
const MIDDLEWARE =
  /(?:async\s+)?\([^)]*\bnext\b[^)]*\)\s*=>\s*\{|(?:async\s+)?function\s*\w*\s*\([^)]*\bnext\b[^)]*\)\s*\{/g
const NEXT_CALL = /(?<!await\s)\bnext\s*\(\s*\)/g
const ANY_NEXT = /\b(?:await\s+)?next\s*\(\s*\)/g
const ROUTE = /\.(?:get|post|put|patch|delete)\s*\(/g
const MODULE_STATE = /^(?:let|var)\s+(\w+)\b/gm
const WRITE =
  /\b(?:prisma|db|knex|sql)\.\w+\.(?:create|update|delete|upsert|insert)\b|\b(?:prisma|db)\.(?:create|update|delete|upsert|insert)\s*\(/
const VALIDATION = /\b(?:safeParse|\.parse\s*\(|z\.object|valibot|schema\.|validate\s*\()/
const AUTH = /\b(?:requireAuth|isAuthenticated|authMiddleware|verifyToken|ensureLoggedIn)\b/
const CORS_BARE = /\bcors\(\s*\)/g

function isSource(path: string): boolean {
  return /\.(?:ts|js|mjs|cjs)$/.test(path)
}

function middlewares(source: string) {
  return blockBodies(source, MIDDLEWARE)
}

function doubleNext(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  for (const middleware of middlewares(source)) {
    const calls = [...middleware.body.matchAll(ANY_NEXT)]
    if (calls.length < 2) continue
    const at = calls[1]?.index ?? 0
    out.push({ line: source.slice(0, middleware.open + 1 + at).split("\n").length, evidence: lineText(source, middleware.open + 1 + at) })
  }
  return out
}

function missingAwaitNext(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  for (const middleware of middlewares(source)) {
    const signature = source.slice(middleware.start, middleware.open)
    if (/\basync\b/.test(signature)) continue
    const at = middleware.body.search(NEXT_CALL)
    if (at === -1) continue
    out.push({ line: source.slice(0, middleware.open + 1 + at).split("\n").length, evidence: lineText(source, middleware.open + 1 + at) })
  }
  return out
}

function moduleStateLeak(source: string): StackRuleMatch[] {
  const names: string[] = []
  for (const match of source.matchAll(MODULE_STATE)) if (match[1]) names.push(match[1])
  if (names.length === 0) return []
  const out: StackRuleMatch[] = []
  for (const middleware of middlewares(source)) {
    for (const name of names) {
      const assignment = new RegExp(`\\b${name}\\s*=(?!=)`)
      const at = middleware.body.search(assignment)
      if (at === -1) continue
      out.push({ line: source.slice(0, middleware.open + 1 + at).split("\n").length, evidence: lineText(source, middleware.open + 1 + at) })
    }
  }
  return out
}

function unvalidatedBody(source: string): StackRuleMatch[] {
  if (!KOA.test(source) || VALIDATION.test(source)) return []
  if (!/\bctx\s*\.\s*request\s*\.\s*body\b/.test(source) || !WRITE.test(source)) return []
  return sourceMatches(source, /\bctx\.request\.body\b/g)
}

function adminRouteNoAuth(source: string): StackRuleMatch[] {
  if (!KOA_ROUTER.test(source)) return []
  const out: StackRuleMatch[] = []
  for (const route of patternCalls(source, ROUTE)) {
    const first = /^\s*["'`]([^"'`]+)["'`]/.exec(route.args)
    if (!first?.[1]?.includes("/admin")) continue
    if (AUTH.test(route.args)) continue
    out.push({ line: route.line, evidence: lineText(source, route.start) })
  }
  return out
}

function corsWildcard(source: string): StackRuleMatch[] {
  if (!KOA_CORS.test(source)) return []
  return sourceMatches(source, CORS_BARE)
}

function errorHandlerMissing(source: string): StackRuleMatch[] {
  const created = source.search(/new\s+Koa\s*\(/)
  if (created === -1) return []
  if (!/\bapp\s*\.\s*use\s*\(/.test(source)) return []
  if (/\bapp\s*\.\s*on\s*\(\s*["']error["']/.test(source)) return []
  return [{ line: source.slice(0, created).split("\n").length, evidence: "Koa app without app.on(\"error\")" }]
}

const RULES: StackRule[] = [
  {
    id: "double-next",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Koa middleware",
    message: "A middleware calls `next()` more than once, running the downstream chain twice",
    match: whenPath((path) => isSource(path), (file) => doubleNext(file.source)),
    examples: FIXTURES.examples["double-next"],
    rationale:
      "Koa's onion runs downstream once per `next()` call; a second call re-runs every later middleware and can send two responses.",
    fix: "Call `await next()` exactly once in a middleware.",
    source: "Koa documentation: middleware cascade",
  },
  {
    id: "missing-await-next",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Koa middleware",
    message: "A non-async middleware calls `next()` without awaiting it",
    match: whenPath((path) => isSource(path), (file) => missingAwaitNext(file.source)),
    examples: FIXTURES.examples["missing-await-next"],
    rationale:
      "`next()` returns a promise; without `await` the middleware continues before the downstream chain finishes and the response is written out of order.",
    fix: "Mark the middleware `async` and `await next()`.",
    source: "Koa documentation: async middleware",
  },
  {
    id: "unvalidated-body",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Koa request body",
    message: "A middleware writes `ctx.request.body` without a validator",
    match: whenPath((path) => isSource(path), (file) => unvalidatedBody(file.source)),
    examples: FIXTURES.examples["unvalidated-body"],
    rationale:
      "`ctx.request.body` is whatever the body parser accepted; without a schema the value reaches a write unchecked.",
    fix: "Validate the body with a schema before the write.",
    source: "Koa documentation: request body and validation",
  },
  {
    id: "admin-route-no-auth",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Koa router admin routes",
    message: "An `/admin` route has no auth middleware in its registration",
    match: whenPath((path) => isSource(path), (file) => adminRouteNoAuth(file.source)),
    examples: FIXTURES.examples["admin-route-no-auth"],
    rationale:
      "A koa-router route is a plain middleware chain; without an auth middleware in the chain the handler trusts every caller.",
    fix: "Add the auth middleware to the route (or mount the admin router behind it) and check the role.",
    source: "koa-router documentation: route middleware",
  },
  {
    id: "cors-wildcard",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Koa CORS middleware",
    message: "`cors()` with no origin policy allows every origin",
    match: whenPath((path) => isSource(path), (file) => corsWildcard(file.source)),
    examples: FIXTURES.examples["cors-wildcard"],
    rationale:
      "`@koa/cors` with no options reflects any origin; with credentials that lets any site drive the API.",
    fix: "Pass an explicit `origin` allowlist to `cors()`.",
    source: "@koa/cors documentation",
  },
  {
    id: "module-state-leak",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Koa middleware",
    message: "A middleware writes a module-scope variable, leaking state across requests",
    match: whenPath((path) => isSource(path), (file) => moduleStateLeak(file.source)),
    examples: FIXTURES.examples["module-state-leak"],
    rationale:
      "A module-level variable is shared by every request; two concurrent requests overwrite each other's state and a handler reads the wrong user.",
    fix: "Store request state on `ctx.state` (or `ctx`), never on a module-scope variable.",
    source: "Koa documentation: ctx and per-request state",
  },
  {
    id: "error-handler-missing",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Koa app creation",
    message: "A Koa app registers middleware but has no `app.on(\"error\")` listener",
    match: whenPath((path) => isSource(path), (file) => errorHandlerMissing(file.source)),
    examples: FIXTURES.examples["error-handler-missing"],
    rationale:
      "Koa emits `error` for a thrown exception; without a listener the error is written to the default stderr handler and the log has no request context.",
    fix: "Register `app.on(\"error\", ...)` where the app is created and log the request context.",
    source: "Koa documentation: error handling",
  },
]

export const KOA_PACK: StackPack = {
  id: "koa",
  title: "Koa",
  language: "typescript",
  frameworks: ["koa"],
  priority: "P1",
  kind: "framework",
  detection: {
    dependencies: ["koa"],
    configFiles: [],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "onion order: `next()` called once and awaited",
      "per-request state: `ctx.state` versus a module-scope variable",
      "error handling: `ctx.throw`, try/catch and `app.on(\"error\")`",
      "body validation, auth and CORS on the router",
    ],
    idioms: [
      "a middleware calls `await next()` exactly once",
      "`ctx` and `ctx.state` are the per-request state",
      "koa-router composes plain middleware chains",
    ],
    contextRecipe: [
      "the app module and its `app.use` order",
      "the middleware and the `next()` call it makes",
      "the router registration and the auth middleware",
      "the error listener and the `ctx.throw` sites",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Koa documentation: middleware cascade, ctx, error handling",
  version: VERSION,
}
