/**
 * Framework boundaries for the context engine.
 *
 * A language pack knows syntax; it does not know that `+page.server.ts` runs on
 * the server or that `VITE_` is the only public env prefix. Those facts belong
 * to a stack, so the context engine takes them from detection data that already
 * exists (`rules/assets/stack.ts`) and from a small, explicit rule table here.
 *
 * The table is deliberately data, not inference: a path either matches a
 * documented convention of a detected stack or it does not. A stack with no
 * rules stays `known: false`, and a file that matches no rule is `unknown`,
 * never a guessed `server`/`client`.
 */

import { isStackManifestPath, stackFromManifest } from "../rules/assets/stack"
import { isContextCandidate } from "./reader"
import type { ContextBoundary, ContextSourceReader, StackPackBoundary } from "./types"

type BoundaryRules = Omit<StackPackBoundary, "stack" | "known">

const NEXT: BoundaryRules = {
  serverOnly: [
    /(?:^|\/)app\/.*\/(?:page|layout|route|loading|error|not-found|template|default)\.(?:ts|tsx|js|jsx)$/,
    /(?:^|\/)pages\/api\//,
    /(?:^|\/)[^/]+\.server\.(?:ts|tsx|js|jsx)$/,
    /(?:^|\/)server\//,
  ],
  clientOnly: [/(?:^|\/)[^/]+\.client\.(?:ts|tsx|js|jsx)$/],
  routeFiles: [
    { pattern: /(?:^|\/)app\/.*\/(?:page|layout)\.(?:ts|tsx|js|jsx)$/, kind: "page" },
    { pattern: /(?:^|\/)app\/.*\/route\.(?:ts|tsx|js|jsx)$/, kind: "endpoint" },
    { pattern: /(?:^|\/)pages\/api\/.*\.(?:ts|tsx|js|jsx)$/, kind: "endpoint" },
    { pattern: /(?:^|\/)pages\/.*\.(?:ts|tsx|js|jsx)$/, kind: "page" },
  ],
  dataFetching: [
    "server components fetch directly",
    "route handlers under app/**/route.ts",
    "getServerSideProps / getStaticProps in pages/**",
  ],
  envPrivate: [/process\.env\.(?!NEXT_PUBLIC_)[A-Z0-9_]+/],
  envPublic: [/NEXT_PUBLIC_[A-Z0-9_]+/],
  clientDirective: /^\s*["']use client["']/m,
}

const SVELTEKIT: BoundaryRules = {
  serverOnly: [
    /(?:^|\/)\+(?:page|layout)\.server\.(?:ts|js)$/,
    /(?:^|\/)\+server\.(?:ts|js)$/,
    /(?:^|\/)server\//,
  ],
  clientOnly: [],
  routeFiles: [
    { pattern: /(?:^|\/)\+(?:page|layout)\.server\.(?:ts|js)$/, kind: "loader" },
    { pattern: /(?:^|\/)\+server\.(?:ts|js)$/, kind: "endpoint" },
  ],
  dataFetching: ["load functions in +page.ts / +layout.ts", "load functions in +*.server.ts", "form actions in +page.server.ts"],
  envPrivate: [/\$env\/(?:static|dynamic)\/private/],
  envPublic: [/\$env\/(?:static|dynamic)\/public/, /PUBLIC_[A-Z0-9_]+/],
}

const NUXT: BoundaryRules = {
  serverOnly: [/(?:^|\/)server\//, /(?:^|\/)server\/api\//],
  clientOnly: [],
  routeFiles: [
    { pattern: /(?:^|\/)server\/api\/.*\.(?:ts|js)$/, kind: "endpoint" },
    { pattern: /(?:^|\/)pages\/.*\.(?:vue|ts|js)$/, kind: "page" },
  ],
  dataFetching: ["useFetch / useAsyncData", "server routes under server/api/**"],
  envPrivate: [/runtimeConfig\.(?!public)/, /process\.env\./],
  envPublic: [/runtimeConfig\.public/, /NUXT_PUBLIC_[A-Z0-9_]+/],
}

const VITE: BoundaryRules = {
  serverOnly: [],
  clientOnly: [],
  routeFiles: [],
  dataFetching: [],
  envPrivate: [/import\.meta\.env\.(?!VITE_)[A-Z0-9_]+/],
  envPublic: [/import\.meta\.env\.VITE_[A-Z0-9_]+/],
}

const ASTRO: BoundaryRules = {
  serverOnly: [/(?:^|\/)src\/pages\/.*\.(?:astro|ts|js)$/],
  clientOnly: [],
  routeFiles: [{ pattern: /(?:^|\/)src\/pages\/.*\.(?:astro|ts|js)$/, kind: "page" }],
  dataFetching: ["frontmatter fetch at the top of a page", "endpoints under src/pages/**"],
  envPrivate: [/import\.meta\.env\.(?!PUBLIC_)[A-Z0-9_]+/],
  envPublic: [/import\.meta\.env\.PUBLIC_[A-Z0-9_]+/],
}

const REMIX: BoundaryRules = {
  serverOnly: [/(?:^|\/)app\/routes\/.*\.(?:ts|tsx|js|jsx)$/, /(?:^|\/)[^/]+\.server\.(?:ts|tsx|js|jsx)$/],
  clientOnly: [],
  routeFiles: [{ pattern: /(?:^|\/)app\/routes\/.*\.(?:ts|tsx|js|jsx)$/, kind: "loader" }],
  dataFetching: ["loader / action exports in app/routes/**"],
  envPrivate: [/process\.env\./],
  envPublic: [],
}

const STACK_RULES: Readonly<Record<string, BoundaryRules>> = {
  astro: ASTRO,
  nextjs: NEXT,
  nuxt: NUXT,
  remix: REMIX,
  svelte: SVELTEKIT,
  vite: VITE,
}

/** Boundary rules for the detected stacks, sorted; unknown stacks stay explicit. */
export function resolveStackPackBoundaries(stacks: readonly string[]): StackPackBoundary[] {
  const seen = new Set<string>()
  const out: StackPackBoundary[] = []
  for (const stack of [...stacks].map((value) => value.trim().toLowerCase()).sort()) {
    if (!stack || seen.has(stack)) continue
    seen.add(stack)
    const rules = STACK_RULES[stack]
    out.push(rules ? { stack, known: true, ...rules } : { stack, known: false, serverOnly: [], clientOnly: [], routeFiles: [], dataFetching: [], envPrivate: [], envPublic: [] })
  }
  return out
}

/**
 * Detect stacks from manifests available to the reader. Only manifests the
 * asset scan already understands are read; nothing is inferred from file names
 * the stack table does not declare.
 */
export function detectStackPackBoundaries(reader: ContextSourceReader): StackPackBoundary[] {
  const stacks = new Set<string>()
  for (const path of reader.list().filter((value) => isContextCandidate(value) && isStackManifestPath(value)).sort()) {
    const source = reader.read(path)
    if (source === undefined) continue
    for (const stack of stackFromManifest(path, source)) stacks.add(stack)
  }
  return resolveStackPackBoundaries([...stacks])
}

/**
 * Framework role of one file. `content` is optional and only used for a
 * content directive the stack declares (Next.js `"use client"`).
 */
export function classifyFileBoundary(
  path: string,
  boundaries: readonly StackPackBoundary[],
  content?: string,
): ContextBoundary["role"] {
  const normalized = path.replace(/\\/g, "/")
  const known = boundaries.filter((boundary) => boundary.known)
  if (known.length === 0) return "unknown"
  for (const boundary of known) {
    if (boundary.serverOnly.some((pattern) => pattern.test(normalized))) return "server"
  }
  for (const boundary of known) {
    if (boundary.clientOnly.some((pattern) => pattern.test(normalized))) return "client"
    if (content !== undefined && boundary.clientDirective?.test(content)) return "client"
  }
  return "shared"
}

/** Human-readable one-line summary of a boundary, used by the prompt renderer. */
export function describeStackBoundary(boundary: StackPackBoundary): string {
  if (!boundary.known) return `${boundary.stack}: detected, no boundary rules`
  const parts: string[] = []
  if (boundary.routeFiles.length > 0) parts.push("routes known")
  if (boundary.dataFetching.length > 0) parts.push("data-fetching known")
  if (boundary.envPrivate.length > 0 || boundary.envPublic.length > 0) parts.push("env split known")
  return `${boundary.stack}: ${parts.join(", ") || "boundary rules loaded"}`
}
