/**
 * Hono StackPack.
 *
 * Hono is a web-standard router, so the audit surface is the middleware chain
 * around a handler: `c.req.json()` is raw client data until a validator
 * middleware parses it, an `/admin` route relies on an auth middleware
 * somewhere in the file, and the CORS middleware defaults to every origin.
 */

import { lineText, patternCalls, sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/hono.json"

const VERSION = "1.0.0"

const HONO = /\bfrom\s+["']hono["']|\brequire\(\s*["']hono["']\s*\)|new\s+Hono\s*\(/
const ROUTE = /\.(?:get|post|put|patch|delete)\s*\(/g
const JSON_BODY = /\bc\.req\.json\s*\(/g
const VALIDATION = /\b(?:zValidator|validator\s*\(|safeParse|z\.object)\b/
const AUTH = /\b(?:auth|bearer|requireAuth|verifyToken|jwt|session)\b/i
const CORS_BARE = /\bcors\(\s*\)/g

function isSource(path: string): boolean {
  return /\.(?:ts|js|mjs|cjs|tsx|jsx)$/.test(path)
}

function unvalidatedBody(source: string): StackRuleMatch[] {
  if (!HONO.test(source) || VALIDATION.test(source)) return []
  return sourceMatches(source, JSON_BODY)
}

function corsWildcard(source: string): StackRuleMatch[] {
  if (!/from\s+["']hono\/cors["']|require\(\s*["']hono\/cors/.test(source)) return []
  return sourceMatches(source, CORS_BARE)
}

function adminRouteNoAuth(source: string): StackRuleMatch[] {
  if (!HONO.test(source) || AUTH.test(source)) return []
  const out: StackRuleMatch[] = []
  for (const route of patternCalls(source, ROUTE)) {
    const first = /^\s*["'`]([^"'`]+)["'`]/.exec(route.args)
    if (!first?.[1]?.includes("/admin")) continue
    out.push({ line: route.line, evidence: lineText(source, route.start) })
  }
  return out
}

const RULES: StackRule[] = [
  {
    id: "unvalidated-body",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Hono route handlers",
    message: "A handler reads `c.req.json()` without a validator middleware",
    match: whenPath((path) => isSource(path), (file) => unvalidatedBody(file.source)),
    examples: FIXTURES.examples["unvalidated-body"],
    rationale:
      "`c.req.json()` parses the request body but does not validate it; the handler receives whatever shape the caller sent.",
    fix: "Add a `zValidator(\"json\", schema)` (or an equivalent validator) before the handler and read `c.req.valid(\"json\")`.",
    source: "Hono documentation: validation middleware",
  },
  {
    id: "admin-route-no-auth",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Hono admin routes",
    message: "An `/admin` route has no auth middleware in the module",
    match: whenPath((path) => isSource(path), (file) => adminRouteNoAuth(file.source)),
    examples: FIXTURES.examples["admin-route-no-auth"],
    rationale:
      "A Hono route runs with every middleware registered above it; an admin route with no auth middleware in the module is reachable by any caller.",
    fix: "Mount an auth middleware on `/admin/*` (or pass it to the route) and check the role.",
    source: "Hono documentation: middleware and routing",
  },
  {
    id: "cors-wildcard",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Hono CORS middleware",
    message: "`cors()` with no origin policy allows every origin",
    match: whenPath((path) => isSource(path), (file) => corsWildcard(file.source)),
    examples: FIXTURES.examples["cors-wildcard"],
    rationale:
      "Hono's `cors()` default is `origin: \"*\"`; with credentials that lets any site call the API as the user.",
    fix: "Pass an explicit `origin` allowlist to `cors()`.",
    source: "Hono documentation: CORS middleware",
  },
]

export const HONO_PACK: StackPack = {
  id: "hono",
  title: "Hono",
  language: "typescript",
  frameworks: ["hono"],
  priority: "P0",
  kind: "framework",
  detection: {
    dependencies: ["hono"],
    configFiles: [],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "middleware order: validators, auth and CORS relative to the route",
      "request body validation before a write",
      "admin route guards",
      "CORS origin policy",
    ],
    idioms: [
      "a route runs the middleware registered above it",
      "`c.req.json()` parses but does not validate",
      "Hono CORS defaults to every origin",
    ],
    contextRecipe: [
      "the router module and its `app.use` chain",
      "the validator middleware and its schema",
      "the auth middleware and the routes it covers",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Hono documentation: routing, middleware, validation, CORS",
  version: VERSION,
}
