/**
 * Nuxt StackPack.
 *
 * Nuxt's runtime config is the boundary: keys outside `public` exist only on
 * the server, and a server route that returns the whole config object ships
 * them. On the client side `process.env` is not a supported runtime API, so a
 * secret-named variable is either undefined or bundled; a composable that reads
 * a non-public key gets the same undefined value. The rest of the pack proves
 * the SSR contract: data composables belong in `setup`, not `onMounted`; a
 * server route must validate its body and authorize its write; and module-scope
 * `useState` is shared across requests.
 */

import { lineText, matchingClose, sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/nuxt.json"

const VERSION = "1.0.0"

const CONFIG_RETURN = /\breturn\s+useRuntimeConfig\s*\(|\breturn\s*\{[^}\n]*\buseRuntimeConfig\s*\(/g
const CLIENT_SECRET_ENV = /\bprocess\.env\.[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PRIVATE_KEY|API_KEY|KEY)\b/g
const NON_PUBLIC_CONFIG = /useRuntimeConfig\(\)\s*\.\s*(?!public\b)[A-Za-z_]/g
const SSR_DATA_IN_MOUNTED =
  /onMounted\s*\(\s*(?:async\s*)?\([^)]*\)\s*=>\s*\{[^}]*\b(?:useAsyncData|useFetch)\s*\(/g
const MODULE_STATE = /^(?:const|let|var)\s+\w+\s*=\s*useState\s*\(/gm
const PUBLIC_SECRET_NAME = /(?:secret|password|private)/i
const CLIENT_SECRET_READ = /useRuntimeConfig\(\)\s*\.\s*public\s*\.\s*[A-Za-z0-9_]*(?:secret|password|private)[A-Za-z0-9_]*/gi
const PUBLIC_PROPERTY =
  /([A-Za-z_$][\w$]*)\s*:\s*(?:["'`]([^"'`]+)["'`]|((?:process|import\.meta)\.env\.[A-Za-z0-9_]+))/g
const READ_BODY = /\breadBody\s*\(/
const WRITE =
  /\b(?:prisma|db|knex|sql)\.\w+\.(?:create|update|delete|upsert|insert)\b|\b(?:prisma|db)\.(?:create|update|delete|upsert|insert)\s*\(/
const VALIDATION = /\b(?:safeParse|\.parse\s*\(|z\.object|valibot|schema\.)/
const AUTH = /\b(?:requireUser|requireAuth|getServerSession|getUser|verifyAuth|authenticated|auth)\s*\(/

function objectBody(source: string, pattern: RegExp): { body: string; start: number } | undefined {
  const match = pattern.exec(source)
  if (!match) return undefined
  const open = match.index + match[0].length - 1
  if (source[open] !== "{") return undefined
  const close = matchingClose(source, open)
  if (close === -1) return undefined
  return { body: source.slice(open + 1, close), start: open + 1 }
}

/** A value that is provider-shaped or long enough to be a credential. */
function looksLikeSecret(value: string): boolean {
  if (/^(?:sk_(?:live|test)_|sk-|gh[pousr]_|xox[baprs]-|AKIA|AIza|-----BEGIN )/.test(value)) return true
  if (value.length < 24) return false
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((pattern) => pattern.test(value)).length
  return classes >= 2
}

function configPublicSecret(source: string): StackRuleMatch[] {
  const config = objectBody(source, /runtimeConfig\s*:\s*\{/)
  if (!config) return []
  const publicConfig = objectBody(config.body, /\bpublic\s*:\s*\{/)
  if (!publicConfig) return []
  const out: StackRuleMatch[] = []
  for (const match of publicConfig.body.matchAll(PUBLIC_PROPERTY)) {
    const name = match[1] ?? ""
    if (!PUBLIC_SECRET_NAME.test(name)) continue
    const literal = match[2]
    const env = match[3]
    if (literal === undefined && env === undefined) continue
    if (literal !== undefined && !looksLikeSecret(literal)) continue
    if (env !== undefined && !/(?:SECRET|PASSWORD|PRIVATE|TOKEN|KEY)/.test(env)) continue
    const index = publicConfig.start + match.index
    out.push({ line: source.slice(0, index).split("\n").length, evidence: lineText(source, index) })
  }
  return out
}

function publicConfigSecret(source: string, path: string): StackRuleMatch[] {
  if (/(?:^|\/)nuxt\.config\.(?:ts|js|mjs)$/.test(path)) return configPublicSecret(source)
  return sourceMatches(source, CLIENT_SECRET_READ)
}

function isServerRoute(path: string): boolean {
  return /(?:^|\/)server\/(?:api|routes)\/.+\.(?:ts|js|mjs)$/.test(path)
}

function isClientModule(path: string): boolean {
  if (/(?:^|\/)server\//.test(path)) return false
  return (
    /(?:^|\/)(?:components|composables|pages|layouts|plugins)\/.+\.(?:ts|js|vue)$/.test(path) ||
    /(?:^|\/)app\.vue$/.test(path)
  )
}

const RULES: StackRule[] = [
  {
    id: "runtime-config-secret-leak",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "nuxt server/api/** and server/routes/**",
    message: "A Nuxt server route returns the whole runtime config, including private keys",
    match: whenPath(
      (path) => isServerRoute(path),
      (file) => sourceMatches(file.source, CONFIG_RETURN),
    ),
    examples: FIXTURES.examples["runtime-config-secret-leak"],
    rationale:
      "`useRuntimeConfig()` returns private keys on the server; returning it from an HTTP handler serializes every secret into the response.",
    fix: "Return only the specific `config.public.*` value the client needs.",
    source: "Nuxt documentation: runtimeConfig and private keys",
  },
  {
    id: "client-process-env",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "nuxt client components, composables, pages",
    message: "A Nuxt client module reads a secret-named `process.env` variable",
    match: whenPath(
      (path) => isClientModule(path),
      (file) => sourceMatches(file.source, CLIENT_SECRET_ENV),
    ),
    examples: FIXTURES.examples["client-process-env"],
    rationale:
      "`process.env` is a build-time substitution in Nuxt, not a runtime API; a secret-named variable reaches the client bundle or is undefined.",
    fix: "Expose the value through `runtimeConfig.public` and read it with `useRuntimeConfig()`.",
    source: "Nuxt documentation: runtime config and environment variables",
  },
  {
    id: "client-nonpublic-config",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "nuxt client components, composables, pages",
    message: "Client code reads a non-public `runtimeConfig` key, which is undefined in the browser",
    match: whenPath(
      (path) => isClientModule(path),
      (file) => sourceMatches(file.source, NON_PUBLIC_CONFIG),
    ),
    examples: FIXTURES.examples["client-nonpublic-config"],
    rationale:
      "Only `runtimeConfig.public` is serialized to the client; a private key read in client code is `undefined` at runtime and hides the missing value until the request fails.",
    fix: "Read the server value in a server route and return the derived value, or move it under `public` if it is safe to expose.",
    source: "Nuxt documentation: runtime config keys and the public namespace",
  },
  {
    id: "async-data-in-mounted",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "nuxt pages, components, composables",
    message: "`useFetch`/`useAsyncData` runs inside `onMounted`, losing server-side rendering",
    match: whenPath(
      (path) => isClientModule(path),
      (file) => sourceMatches(file.source, SSR_DATA_IN_MOUNTED),
    ),
    examples: FIXTURES.examples["async-data-in-mounted"],
    rationale:
      "`onMounted` runs only in the browser, so the data composable fires after hydration instead of during SSR and the page ships without content.",
    fix: "Call `useFetch`/`useAsyncData` in `setup` (top level), optionally with `{ lazy: true }`.",
    source: "Nuxt documentation: data fetching and SSR",
  },
  {
    id: "server-route-unvalidated-body",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "nuxt server/api/** and server/routes/**",
    message: "A server route writes a `readBody()` payload without validating it",
    match: whenPath(
      (path) => isServerRoute(path),
      (file) => {
        if (!READ_BODY.test(file.source) || !WRITE.test(file.source) || VALIDATION.test(file.source)) return []
        return sourceMatches(file.source, READ_BODY)
      },
    ),
    examples: FIXTURES.examples["server-route-unvalidated-body"],
    rationale:
      "A Nitro handler is a public endpoint; a raw `readBody()` value that reaches a write lets the client choose any column.",
    fix: "Validate the body with a schema and write only the parsed fields.",
    source: "Nuxt documentation: server routes and request body",
  },
  {
    id: "server-route-no-auth",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "nuxt server/api/** and server/routes/**",
    message: "A server route writes without checking the session",
    match: whenPath(
      (path) => isServerRoute(path),
      (file) => {
        if (!WRITE.test(file.source) || AUTH.test(file.source)) return []
        const index = file.source.search(WRITE)
        return [{ line: file.source.slice(0, index).split("\n").length, evidence: "write without an auth check" }]
      },
    ),
    examples: FIXTURES.examples["server-route-no-auth"],
    rationale:
      "`server/api` handlers are reachable by anyone who can reach the Nitro server; a write without a session check is an unauthenticated mutation.",
    fix: "Resolve the session at the start of the handler and reject when it is missing or unauthorized.",
    source: "Nuxt documentation: server routes and authentication",
  },
  {
    id: "public-config-secret",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "nuxt runtimeConfig.public and client reads of it",
    message: "A secret-looking credential is exposed through `runtimeConfig.public`",
    match: whenPath(
      (path) => /(?:^|\/)nuxt\.config\.(?:ts|js|mjs)$/.test(path) || isClientModule(path),
      (file) => publicConfigSecret(file.source, file.path),
    ),
    examples: FIXTURES.examples["public-config-secret"],
    rationale:
      "Every `runtimeConfig.public` value is serialized into the client payload. A provider-shaped token or a long credential under a secret-like key is published to every browser, and a client read of such a key confirms the leak is intentional.",
    fix: "Move the value out of `runtimeConfig.public` (server-only config) and expose only a derived, non-secret value.",
    source: "Nuxt documentation: runtimeConfig and the public namespace",
  },
  {
    id: "use-state-module-scope",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "nuxt client modules",
    message: "`useState` is called at module scope, sharing one value across every request",
    match: whenPath(
      (path) => isClientModule(path),
      (file) => sourceMatches(file.source, MODULE_STATE),
    ),
    examples: FIXTURES.examples["use-state-module-scope"],
    rationale:
      "`useState` is a per-request Nuxt payload slot; calling it once at module scope captures the first request's state and leaks it into later requests.",
    fix: "Call `useState` inside `setup` or a composable function so each request gets its own slot.",
    source: "Nuxt documentation: useState and SSR state",
  },
]

export const NUXT_PACK: StackPack = {
  id: "nuxt",
  title: "Nuxt",
  language: "typescript",
  frameworks: ["nuxt"],
  priority: "P1",
  kind: "framework",
  detection: {
    dependencies: ["nuxt"],
    configFiles: ["nuxt.config.ts", "nuxt.config.js", "nuxt.config.mjs"],
    conventions: ["(?:^|/)server/api/.+\\.(?:ts|js|mjs)$", "(?:^|/)app\\.vue$"],
  },
  rules: RULES,
  semantic: {
    focus: [
      "private runtime config crossing a server route boundary",
      "`process.env` and non-public config in client code where only `runtimeConfig.public` is available",
      "SSR data fetching placed in `onMounted` instead of `setup`",
      "server route input validation and authorization before a write",
      "module-scope `useState` shared across requests",
    ],
    idioms: [
      "`runtimeConfig` keys outside `public` are server-only",
      "`server/api` and `server/routes` run on the Nitro server",
      "composables and components are part of the client bundle",
      "`useAsyncData`/`useFetch` in `setup` render on the server; in `onMounted` they do not",
      "`useState` is a per-request payload slot",
    ],
    contextRecipe: [
      "the server route and the composable that calls it",
      "`nuxt.config.ts` runtimeConfig block",
      "the page or component that consumes the response",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Nuxt documentation: runtime config, server routes, auto-imports",
  version: VERSION,
}
