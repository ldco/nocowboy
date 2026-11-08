/**
 * Express StackPack.
 *
 * Express registers behaviour in order: an error handler only catches what is
 * registered before it, a route body is an untrusted value, an admin route
 * needs an auth middleware in the same registration, and a bare `cors()`
 * answers every origin. Each rule matches the registration call that makes the
 * defect, so the finding points at the route rather than the file.
 */

import { lineText, patternCalls, sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/express.json"

const VERSION = "1.0.0"

const EXPRESS = /\bfrom\s+["']express["']|\brequire\(\s*["']express["']\s*\)/
const VALIDATION = /\b(?:z\.object|safeParse|Joi|joi|celebrate|express-validator|validate\s*\()/
const AUTH = /\b(?:requireAuth|isAuthenticated|passport\.authenticate|authMiddleware|ensureLoggedIn|verifyToken)\b/
const ROUTE = /\.(?:get|post|put|patch|delete)\s*\(/g
const ERROR_HANDLER = /\(\s*(?:err|error)\s*,\s*req\s*,\s*res\s*,\s*next\s*\)\s*=>/
const CORS_BARE = /\bcors\(\s*\)/g

function isSource(path: string): boolean {
  return /\.(?:ts|js|mjs|cjs)$/.test(path)
}

function errorHandlerOrder(source: string): StackRuleMatch[] {
  if (!EXPRESS.test(source)) return []
  const errorIndex = source.search(ERROR_HANDLER)
  if (errorIndex === -1) return []
  const routes = patternCalls(source, ROUTE)
  if (routes.length === 0) return []
  if (routes.every((route) => route.start < errorIndex)) return []
  return [{ line: source.slice(0, errorIndex).split("\n").length, evidence: lineText(source, errorIndex) }]
}

function unvalidatedBody(source: string): StackRuleMatch[] {
  if (!EXPRESS.test(source) || VALIDATION.test(source)) return []
  return patternCalls(source, ROUTE)
    .filter((route) => /\breq\s*\.\s*body\b/.test(route.args))
    .map((route) => ({ line: route.line, evidence: lineText(source, route.start) }))
}

function corsWildcard(source: string): StackRuleMatch[] {
  if (!EXPRESS.test(source)) return []
  return sourceMatches(source, CORS_BARE)
}

function adminRouteNoAuth(source: string): StackRuleMatch[] {
  if (!EXPRESS.test(source)) return []
  const out: StackRuleMatch[] = []
  for (const route of patternCalls(source, ROUTE)) {
    const first = /^\s*["'`]([^"'`]+)["'`]/.exec(route.args)
    if (!first?.[1]?.includes("/admin")) continue
    if (AUTH.test(route.args)) continue
    out.push({ line: route.line, evidence: lineText(source, route.start) })
  }
  return out
}

const RULES: StackRule[] = [
  {
    id: "error-handler-order",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Express app/router registration",
    message: "The error handler is registered before a route, so that route's errors are not caught",
    match: whenPath((path) => isSource(path), (file) => errorHandlerOrder(file.source)),
    examples: FIXTURES.examples["error-handler-order"],
    rationale:
      "Express walks the middleware stack in registration order; an error handler placed before a route never sees that route's errors and the request falls through to the default handler.",
    fix: "Register the error handler after every route and router.",
    source: "Express documentation: error handling order",
  },
  {
    id: "unvalidated-body",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Express route handlers",
    message: "A route reads `req.body` without a validator in the module",
    match: whenPath((path) => isSource(path), (file) => unvalidatedBody(file.source)),
    examples: FIXTURES.examples["unvalidated-body"],
    rationale:
      "`req.body` is whatever the client sent; without a schema the handler passes untyped, unseeded values into the rest of the app.",
    fix: "Validate the body with a schema middleware (zod, joi, express-validator) before the handler runs.",
    source: "Express documentation: request body and validation",
  },
  {
    id: "admin-route-no-auth",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Express admin routes",
    message: "An `/admin` route has no authentication middleware in its registration",
    match: whenPath((path) => isSource(path), (file) => adminRouteNoAuth(file.source)),
    examples: FIXTURES.examples["admin-route-no-auth"],
    rationale:
      "An admin route is a privileged surface; without an auth middleware in the chain the handler trusts every caller.",
    fix: "Add the auth middleware to the route (or mount the router behind one) and assert the role inside the handler.",
    source: "Express documentation: middleware chains and authorization",
  },
  {
    id: "cors-wildcard",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Express CORS middleware",
    message: "`cors()` with no origin policy allows every origin",
    match: whenPath((path) => isSource(path), (file) => corsWildcard(file.source)),
    examples: FIXTURES.examples["cors-wildcard"],
    rationale:
      "The default `cors()` reflects any origin; a browser on any site can call the API with the user's credentials.",
    fix: "Pass an explicit `origin` allowlist (or a function that checks it) to `cors()`.",
    source: "Express cors middleware documentation",
  },
]

export const EXPRESS_PACK: StackPack = {
  id: "express",
  title: "Express",
  language: "typescript",
  frameworks: ["express"],
  priority: "P1",
  kind: "framework",
  detection: {
    dependencies: ["express"],
    configFiles: [],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "middleware order: error handler and auth guards relative to routes",
      "request validation before a write",
      "CORS origin policy and credentials",
      "rate limiting on authentication endpoints",
    ],
    idioms: [
      "Express executes middleware in registration order",
      "an error handler is the four-argument middleware and must be last",
      "`req.body` is client data without a validator",
    ],
    contextRecipe: [
      "the app module and the middleware registration order",
      "the route module and its validation middleware",
      "the auth middleware and the routes it guards",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Express documentation: middleware, error handling, CORS",
  version: VERSION,
}
