/**
 * Next.js StackPack.
 *
 * The App Router split is the whole audit surface: a module under `app/` is a
 * server component unless a `"use client"` directive says otherwise; a server
 * action is a public HTTP endpoint; a route segment's caching configuration
 * must not contradict the request state it reads; and an env var prefixed
 * `NEXT_PUBLIC_` is inlined into the client bundle. Each rule proves one
 * boundary with a path-aware matcher — no rule is a generic TypeScript check
 * wearing a Next.js name.
 */

import { hasDirective, lineText, sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/nextjs.json"

const VERSION = "1.0.0"

const PUBLIC_SECRET = /\bNEXT_PUBLIC_[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PRIVATE_KEY|API_KEY|KEY)\b/g
const COMPONENT_HOOK = /\b(?:useState|useEffect|useReducer|useLayoutEffect|useRef|useContext)\s*\(/g
const ROUTE_METHOD =
  /\bexport\s+(?:(?:async\s+)?function\s+|const\s+)(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/
const ASYNC_CLIENT = /\bexport\s+default\s+async\s+(?:function\b|\()/
const SERVER_DIRECTIVE = /["']use server["']/
const WRITE =
  /\b(?:prisma|db|knex|sql)\.\w+\.(?:create|update|delete|upsert|insert)\b|\b(?:prisma|db)\.(?:create|update|delete|upsert|insert)\s*\(/
const AUTH = /\b(?:auth|getServerSession|getSession|requireUser|requireAuth|currentUser|verifySession)\s*\(/
const FORCE_STATIC = /\bexport\s+const\s+dynamic\s*=\s*["']force-static["']/
const FORCE_DYNAMIC = /\bexport\s+const\s+dynamic\s*=\s*["']force-dynamic["']/
const REVALIDATE = /\bexport\s+const\s+revalidate\s*=/
const DYNAMIC_API = /\b(?:cookies|headers)\s*\(/
const MIDDLEWARE_EXPORT = /\bexport\s+(?:default\s+)?(?:async\s+)?(?:function\s+middleware|const\s+middleware)\b/
const MATCHER = /\bmatcher\s*:/
const METADATA_EXPORT = /\bexport\s+(?:const\s+metadata\b|(?:async\s+)?function\s+generateMetadata\b)/
const RAW_IMAGE = /<img\s/g

function isAppModule(path: string): boolean {
  return /(?:^|\/)app\/.+\.(?:tsx?|jsx?)$/.test(path)
}

function isPagesModule(path: string): boolean {
  return /(?:^|\/)pages\/.+\.(?:tsx?|jsx?)$/.test(path)
}

function isComponentModule(path: string): boolean {
  return /\.(?:tsx|jsx)$/.test(path)
}

function isRouteHandler(path: string): boolean {
  return /(?:^|\/)app\/.+\/route\.(?:ts|js|tsx|jsx)$/.test(path)
}

function isMiddleware(path: string): boolean {
  return /(?:^|\/)middleware\.(?:ts|js)$/.test(path)
}

function directiveLine(source: string, directive: string): StackRuleMatch[] {
  const index = source.search(new RegExp(`["']${directive}["']`))
  if (index === -1) return []
  return [{ line: Math.max(1, source.slice(0, index).split("\n").length), evidence: lineText(source, index) }]
}

function configConflict(source: string): StackRuleMatch[] {
  const staticIndex = source.search(FORCE_STATIC)
  if (staticIndex !== -1 && DYNAMIC_API.test(source)) {
    return [{ line: source.slice(0, staticIndex).split("\n").length, evidence: lineText(source, staticIndex) }]
  }
  const dynamicIndex = source.search(FORCE_DYNAMIC)
  if (dynamicIndex !== -1 && REVALIDATE.test(source)) {
    return [{ line: source.slice(0, dynamicIndex).split("\n").length, evidence: lineText(source, dynamicIndex) }]
  }
  return []
}

const RULES: StackRule[] = [
  {
    id: "public-secret",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "next.js source reading `process.env.NEXT_PUBLIC_*`",
    message: "A `NEXT_PUBLIC_` variable with a secret-like name is inlined into the client bundle",
    match: whenPath(
      (path) => /\.(?:tsx?|jsx?)$/.test(path),
      (file) => sourceMatches(file.source, PUBLIC_SECRET),
    ),
    examples: FIXTURES.examples["public-secret"],
    rationale:
      "Next.js replaces every `NEXT_PUBLIC_*` reference at build time, so the value ships to every browser; a secret in that namespace is public.",
    fix: "Move the secret to an unprefixed server-only variable and expose only a derived public value.",
    source: "Next.js documentation: environment variables and client bundling",
  },
  {
    id: "server-component-hook",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "next.js app/** module without the client directive",
    message: "A React hook is called in a module under `app/` without a `\"use client\"` directive",
    match: whenPath(
      (path) => isAppModule(path),
      (file) => (hasDirective(file.source, "use client") ? [] : sourceMatches(file.source, COMPONENT_HOOK)),
    ),
    examples: FIXTURES.examples["server-component-hook"],
    rationale:
      "A server component runs on the server and has no hook runtime; calling a hook there fails at render time, not at build time.",
    fix: "Add the `\"use client\"` directive at the top of the module or move the hook into a child client component.",
    source: "Next.js documentation: server and client components",
  },
  {
    id: "route-handler-no-method",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "next.js app/**/route.{ts,js,tsx,jsx}",
    message: "A route handler exports no HTTP method",
    match: whenPath(
      (path) => isRouteHandler(path),
      (file) =>
        ROUTE_METHOD.test(file.source)
          ? []
          : [{ line: 1, evidence: lineText(file.source, 0) || `no exported HTTP method in ${file.path}` }],
    ),
    examples: FIXTURES.examples["route-handler-no-method"],
    rationale:
      "App Router file conventions expose only exported `GET`/`POST`/... functions; a route module without one answers 405 for every request.",
    fix: "Export the HTTP methods the endpoint serves, or remove the route module if it is not an endpoint.",
    source: "Next.js documentation: route handlers",
  },
  {
    id: "client-async-component",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "next.js app/** module with the client directive",
    message: "A client component is declared `async`; async components are server-only",
    match: whenPath(
      (path) => isAppModule(path),
      (file) => (hasDirective(file.source, "use client") ? sourceMatches(file.source, ASYNC_CLIENT) : []),
    ),
    examples: FIXTURES.examples["client-async-component"],
    rationale:
      "React client components run in the browser and cannot be async; Next.js only supports async server components.",
    fix: "Move the data fetch to the server component parent or a route handler and pass the result as props.",
    source: "Next.js documentation: async server components and client components",
  },
  {
    id: "server-action-no-auth",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "next.js server action module or function (`\"use server\"`)",
    message: "A server action writes without an auth check; it is a public HTTP endpoint",
    match: whenPath(
      (path) => isComponentModule(path) || /\.(?:ts|mts|cts)$/.test(path),
      (file) => {
        if (!SERVER_DIRECTIVE.test(file.source)) return []
        if (!WRITE.test(file.source) || AUTH.test(file.source)) return []
        return directiveLine(file.source, "use server")
      },
    ),
    examples: FIXTURES.examples["server-action-no-auth"],
    rationale:
      "A module marked `\"use server\"` is callable over HTTP; without a session check any client can invoke the write.",
    fix: "Verify the session at the top of every server action before it touches data.",
    source: "Next.js documentation: server actions and authorization",
  },
  {
    id: "segment-config-conflict",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "next.js route segment config",
    message: "A route segment caching configuration contradicts the request state or ISR it declares",
    match: whenPath(
      (path) => /(?:^|\/)app\/.+\.(?:tsx?|jsx?)$/.test(path),
      (file) => configConflict(file.source),
    ),
    examples: FIXTURES.examples["segment-config-conflict"],
    rationale:
      "`force-static` removes the request from the render, so `cookies()`/`headers()` cannot be read; `force-dynamic` disables the ISR `revalidate` the module declares.",
    fix: "Choose one strategy: static without request state, or dynamic with `cookies()`/`headers()`, or ISR with `revalidate`.",
    source: "Next.js documentation: route segment config and caching",
  },
  {
    id: "middleware-no-matcher",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "next.js middleware.ts",
    message: "A middleware module declares no `matcher`, so it runs on every request including static assets",
    match: whenPath(
      (path) => isMiddleware(path),
      (file) =>
        MIDDLEWARE_EXPORT.test(file.source) && !MATCHER.test(file.source)
          ? [{ line: sourceMatches(file.source, MIDDLEWARE_EXPORT)[0]?.line ?? 1, evidence: lineText(file.source, file.source.search(MIDDLEWARE_EXPORT)) }]
          : [],
    ),
    examples: FIXTURES.examples["middleware-no-matcher"],
    rationale:
      "Without `config.matcher`, Next.js invokes the middleware for every path, adding an edge round trip to assets and static pages it does not guard.",
    fix: "Export a `config.matcher` naming only the routes the middleware protects.",
    source: "Next.js documentation: middleware matcher",
  },
  {
    id: "client-metadata",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "next.js client component metadata export",
    message: "A client component exports `metadata`; metadata is supported only in server components",
    match: whenPath(
      (path) => isAppModule(path) || isPagesModule(path),
      (file) => {
        if (!hasDirective(file.source, "use client") || !METADATA_EXPORT.test(file.source)) return []
        return sourceMatches(file.source, METADATA_EXPORT)
      },
    ),
    examples: FIXTURES.examples["client-metadata"],
    rationale:
      "Metadata is evaluated by the server render; a `\"use client\"` module cannot export it and Next.js ignores the export.",
    fix: "Drop the directive or move the metadata export to the nearest server `layout.tsx` / `page.tsx`.",
    source: "Next.js documentation: metadata and client components",
  },
  {
    id: "image-raw-tag",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "next.js app/** and pages/** components",
    message: "A raw `<img>` bypasses `next/image` sizing and optimization",
    match: whenPath(
      (path) => (isAppModule(path) || isPagesModule(path)) && isComponentModule(path),
      (file) => sourceMatches(file.source, RAW_IMAGE),
    ),
    examples: FIXTURES.examples["image-raw-tag"],
    rationale:
      "`next/image` reserves dimensions and serves optimized variants; a raw `<img>` ships the original asset and can shift layout.",
    fix: "Use `next/image` with explicit width/height (or `fill`) for every content image.",
    source: "Next.js documentation: next/image",
  },
]

export const NEXTJS_PACK: StackPack = {
  id: "nextjs",
  title: "Next.js",
  language: "typescript",
  frameworks: ["next"],
  priority: "P1",
  kind: "framework",
  detection: {
    dependencies: ["next"],
    configFiles: ["next.config.js", "next.config.mjs", "next.config.ts", "next.config.cjs"],
    conventions: [
      "(?:^|/)app/(?:page|layout|route|loading|error|not-found|template)\\.(?:tsx?|jsx?)$",
      "(?:^|/)pages/.+\\.(?:tsx?|jsx?)$",
    ],
  },
  rules: RULES,
  semantic: {
    focus: [
      "server/client boundary: a hook or browser global in a module that is not a client component",
      "server action authorization and input validation before a write",
      "cache and revalidation directives that contradict the data's mutability or request state",
      "route handler contract: method exports, request parsing and response status",
    ],
    idioms: [
      "App Router file conventions (`page`, `layout`, `route`, `loading`, `error`) carry behaviour by name",
      "`NEXT_PUBLIC_*` values are compiled into the client bundle",
      "server actions are public HTTP endpoints and must validate their input and check the session",
      "`force-static` removes the request, so `cookies()` and `headers()` are unavailable",
    ],
    contextRecipe: [
      "the route module and its nearest `layout`",
      "the component that renders the boundary plus its `\"use client\"` neighbours",
      "the server action or route handler the component calls",
      "`middleware.ts` and its matcher when the route is protected",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Next.js documentation: App Router, route handlers, server/client components",
  version: VERSION,
}
