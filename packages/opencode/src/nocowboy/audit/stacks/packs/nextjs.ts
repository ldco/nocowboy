/**
 * Next.js StackPack.
 *
 * The App Router split is the whole audit surface: a module under `app/` is a
 * server component unless a `"use client"` directive says otherwise, a route
 * handler must export an HTTP method, and an env var prefixed `NEXT_PUBLIC_` is
 * inlined into the client bundle. The three rules prove exactly those
 * boundaries; they do not try to model rendering or caching strategy.
 */

import { hasDirective, lineText, sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule } from "../types"

const VERSION = "1.0.0"

const PUBLIC_SECRET = /\bNEXT_PUBLIC_[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PRIVATE_KEY|API_KEY|KEY)\b/g
const COMPONENT_HOOK = /\b(?:useState|useEffect|useReducer|useLayoutEffect|useRef|useContext)\s*\(/g
const ROUTE_METHOD =
  /\bexport\s+(?:(?:async\s+)?function\s+|const\s+)(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/

function isAppModule(path: string): boolean {
  return /(?:^|\/)app\/.+\.(?:tsx?|jsx?)$/.test(path)
}

function isRouteHandler(path: string): boolean {
  return /(?:^|\/)app\/.+\/route\.(?:ts|js|tsx|jsx)$/.test(path)
}

const RULES: StackRule[] = [
  {
    id: "public-secret",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "next.js app/** and pages/** public environment",
    message: "A `NEXT_PUBLIC_` variable with a secret-like name is inlined into the client bundle",
    match: whenPath(
      (path) => isAppModule(path) || /(?:^|\/)pages\//.test(path) || /\.(?:tsx?|jsx?)$/.test(path),
      (file) => sourceMatches(file.source, PUBLIC_SECRET),
    ),
    examples: {
      path: "lib/keys.ts",
      bad: 'export const stripeKey = process.env.NEXT_PUBLIC_STRIPE_SECRET\n',
      good: 'export const siteUrl = process.env.NEXT_PUBLIC_SITE_URL\n',
    },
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
    examples: {
      path: "app/dashboard/page.tsx",
      bad: 'import { useState } from "react"\nexport default function Page() {\n  const [n] = useState(0)\n  return <p>{n}</p>\n}\n',
      good: '"use client"\nimport { useState } from "react"\nexport default function Page() {\n  const [n] = useState(0)\n  return <p>{n}</p>\n}\n',
    },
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
    examples: {
      path: "app/api/health/route.ts",
      bad: 'export const runtime = "nodejs"\n',
      good: 'export async function GET() {\n  return Response.json({ ok: true })\n}\n',
    },
    rationale:
      "App Router file conventions expose only exported `GET`/`POST`/... functions; a route module without one answers 405 for every request.",
    fix: "Export the HTTP methods the endpoint serves, or remove the route module if it is not an endpoint.",
    source: "Next.js documentation: route handlers",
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
      "route handler contract: method exports, request parsing and response status",
      "server action input validation before a write",
      "cache and revalidation directives that contradict the data's mutability",
    ],
    idioms: [
      "App Router file conventions (`page`, `layout`, `route`, `loading`, `error`) carry behaviour by name",
      "`NEXT_PUBLIC_*` values are compiled into the client bundle",
      "server actions are public HTTP endpoints and must validate their input",
    ],
    contextRecipe: [
      "the route module and its nearest `layout`",
      "the component that renders the boundary plus its `\"use client\"` neighbours",
      "the server action or route handler the component calls",
    ],
  },
  corpus: {
    clean: [
      {
        id: "app-router-clean",
        files: [
          {
            path: "app/page.tsx",
            source:
              '"use client"\nimport { useState } from "react"\nexport default function Page() {\n  const [n] = useState(0)\n  return <p>{n}</p>\n}\n',
          },
          {
            path: "app/api/users/route.ts",
            source: "export async function GET() {\n  return Response.json([])\n}\n",
          },
          {
            path: "lib/config.ts",
            source: "export const siteUrl = process.env.NEXT_PUBLIC_SITE_URL\n",
          },
        ],
      },
    ],
    defect: [
      {
        id: "public-secret",
        files: [
          {
            path: "lib/keys.ts",
            source: "export const stripeKey = process.env.NEXT_PUBLIC_STRIPE_SECRET\n",
          },
        ],
        expected: [{ ruleId: "public-secret", path: "lib/keys.ts" }],
      },
      {
        id: "server-component-hook",
        files: [
          {
            path: "app/dashboard/page.tsx",
            source:
              'import { useState } from "react"\nexport default function Page() {\n  const [n] = useState(0)\n  return <p>{n}</p>\n}\n',
          },
        ],
        expected: [{ ruleId: "server-component-hook", path: "app/dashboard/page.tsx" }],
      },
      {
        id: "route-handler-no-method",
        files: [{ path: "app/api/health/route.ts", source: 'export const runtime = "nodejs"\n' }],
        expected: [{ ruleId: "route-handler-no-method", path: "app/api/health/route.ts" }],
      },
    ],
  },
  source: "Next.js documentation: App Router, route handlers, server/client components",
  version: VERSION,
}
