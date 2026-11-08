/**
 * Nuxt StackPack.
 *
 * Nuxt's runtime config is the boundary: keys outside `public` exist only on
 * the server, and a server route that returns the whole config object ships
 * them. On the client side `process.env` is not a supported runtime API, so a
 * secret-named variable is either undefined or bundled. Both rules prove the
 * boundary without guessing at Nuxt's auto-import graph.
 */

import { sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule } from "../types"

const VERSION = "1.0.0"

const CONFIG_RETURN = /\breturn\s+useRuntimeConfig\s*\(|\breturn\s*\{[^}\n]*\buseRuntimeConfig\s*\(/g
const CLIENT_SECRET_ENV = /\bprocess\.env\.[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PRIVATE_KEY|API_KEY|KEY)\b/g

function isServerRoute(path: string): boolean {
  return /(?:^|\/)server\/(?:api|routes)\/.+\.(?:ts|js|mjs)$/.test(path)
}

function isClientModule(path: string): boolean {
  if (/(?:^|\/)server\//.test(path)) return false
  return /(?:^|\/)(?:components|composables|pages|layouts|plugins)\/.+\.(?:ts|js|vue)$/.test(path) || /(?:^|\/)app\.vue$/.test(path)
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
    examples: {
      path: "server/api/config.ts",
      bad: "export default defineEventHandler(() => {\n  return useRuntimeConfig()\n})\n",
      good:
        "export default defineEventHandler(() => {\n  const config = useRuntimeConfig()\n  return { url: config.public.apiBase }\n})\n",
    },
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
    examples: {
      path: "composables/useStripe.ts",
      bad: "export const key = process.env.STRIPE_SECRET_KEY\n",
      good: "export const key = useRuntimeConfig().public.stripeKey\n",
    },
    rationale:
      "`process.env` is a build-time substitution in Nuxt, not a runtime API; a secret-named variable reaches the client bundle or is undefined.",
    fix: "Expose the value through `runtimeConfig.public` and read it with `useRuntimeConfig()`.",
    source: "Nuxt documentation: runtime config and environment variables",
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
      "`process.env` in client code where only `runtimeConfig.public` is available",
      "server route input validation before a write",
      "SSR-only and client-only component guards",
    ],
    idioms: [
      "`runtimeConfig` keys outside `public` are server-only",
      "`server/api` and `server/routes` run on the Nitro server",
      "composables and components are part of the client bundle",
    ],
    contextRecipe: [
      "the server route and the composable that calls it",
      "`nuxt.config.ts` runtimeConfig block",
      "the page or component that consumes the response",
    ],
  },
  corpus: {
    clean: [
      {
        id: "runtime-config-clean",
        files: [
          {
            path: "server/api/config.ts",
            source:
              "export default defineEventHandler(() => {\n  const config = useRuntimeConfig()\n  return { url: config.public.apiBase }\n})\n",
          },
          {
            path: "composables/useStripe.ts",
            source: "export const key = useRuntimeConfig().public.stripeKey\n",
          },
        ],
      },
    ],
    defect: [
      {
        id: "runtime-config-secret-leak",
        files: [
          {
            path: "server/api/config.ts",
            source: "export default defineEventHandler(() => {\n  return useRuntimeConfig()\n})\n",
          },
        ],
        expected: [{ ruleId: "runtime-config-secret-leak", path: "server/api/config.ts" }],
      },
      {
        id: "client-process-env",
        files: [{ path: "composables/useStripe.ts", source: "export const key = process.env.STRIPE_SECRET_KEY\n" }],
        expected: [{ ruleId: "client-process-env", path: "composables/useStripe.ts" }],
      },
    ],
  },
  source: "Nuxt documentation: runtime config, server routes, auto-imports",
  version: VERSION,
}
