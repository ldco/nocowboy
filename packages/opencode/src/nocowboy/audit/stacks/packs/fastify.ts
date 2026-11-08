/**
 * Fastify StackPack.
 *
 * Fastify has a JSON-schema pipeline built in, so dead rules here are the ones
 * where the pipeline is bypassed: a route that reads `request.body` with no
 * schema, an admin route with no `preHandler` auth hook, and a CORS plugin
 * registered with a wildcard origin. The rules match the registration options,
 * not the handler body.
 */

import { lineText, patternCalls, sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/fastify.json"

const VERSION = "1.0.0"

const FASTIFY = /\bfrom\s+["']fastify["']|\brequire\(\s*["']fastify["']\s*\)/
const ROUTE = /\.(?:post|put|patch)\s*\(/g
const SCHEMA = /\bschema\s*:/
const AUTH = /\b(?:preHandler|onRequest|authenticate|verifyToken|requireAuth|fastify\.authenticate)\b/
const CORS_WILDCARD = /origin\s*:\s*(?:true|["']\*["'])/g

function isSource(path: string): boolean {
  return /\.(?:ts|js|mjs|cjs)$/.test(path)
}

function unvalidatedBody(source: string): StackRuleMatch[] {
  if (!FASTIFY.test(source) || !/\brequest\s*\.\s*body\b/.test(source) || SCHEMA.test(source)) return []
  return patternCalls(source, ROUTE).map((route) => ({ line: route.line, evidence: lineText(source, route.start) }))
}

function corsWildcard(source: string): StackRuleMatch[] {
  if (!/from\s+["']@fastify\/cors["']|require\(\s*["']@fastify\/cors/.test(source)) return []
  return sourceMatches(source, CORS_WILDCARD)
}

function adminRouteNoAuth(source: string): StackRuleMatch[] {
  if (!FASTIFY.test(source)) return []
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
    id: "unvalidated-body",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Fastify route registrations",
    message: "A route reads `request.body` with no route schema",
    match: whenPath((path) => isSource(path), (file) => unvalidatedBody(file.source)),
    examples: FIXTURES.examples["unvalidated-body"],
    rationale:
      "Fastify validates the body only when the route declares a schema; without one `request.body` is raw client data.",
    fix: "Declare a `schema.body` (JSON schema or a type-provider schema) on the route.",
    source: "Fastify documentation: validation and serialization",
  },
  {
    id: "admin-route-no-auth",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Fastify admin routes",
    message: "An `/admin` route has no auth hook in its options",
    match: whenPath((path) => isSource(path), (file) => adminRouteNoAuth(file.source)),
    examples: FIXTURES.examples["admin-route-no-auth"],
    rationale:
      "A Fastify route is public unless a `preHandler`/`onRequest` hook rejects the request; an admin route with no hook trusts every caller.",
    fix: "Attach the auth hook to the route options or register the admin routes inside an encapsulated plugin with an `onRequest` guard.",
    source: "Fastify documentation: hooks and encapsulation",
  },
  {
    id: "cors-wildcard",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Fastify CORS plugin registration",
    message: "The CORS plugin allows every origin",
    match: whenPath((path) => isSource(path), (file) => corsWildcard(file.source)),
    examples: FIXTURES.examples["cors-wildcard"],
    rationale:
      "`origin: true` (or `\"*\"`) reflects any caller; with credentials enabled that lets any site drive the API.",
    fix: "Pass an explicit origin list or a predicate that checks the caller.",
    source: "Fastify CORS plugin documentation",
  },
]

export const FASTIFY_PACK: StackPack = {
  id: "fastify",
  title: "Fastify",
  language: "typescript",
  frameworks: ["fastify"],
  priority: "P1",
  kind: "framework",
  detection: {
    dependencies: ["fastify"],
    configFiles: [],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "schema coverage: routes that read a body or params without a schema",
      "hooks and encapsulation: auth guards on admin routes",
      "CORS origin policy",
      "error handler and rate limiting on auth routes",
    ],
    idioms: [
      "Fastify validates only the routes that declare a schema",
      "hooks are registered per scope and inherited by encapsulation",
      "`origin: true` reflects any origin",
    ],
    contextRecipe: [
      "the route registration and its options",
      "the plugin scope that registers the route",
      "the auth hook and the CORS registration",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Fastify documentation: validation, hooks, CORS",
  version: VERSION,
}
