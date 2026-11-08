/**
 * SvelteKit StackPack.
 *
 * SvelteKit splits a route into a universal module (`+page.ts`, runs on the
 * server and in the browser) and a server module (`+page.server.ts`, server
 * only). The boundary is the audit surface: a private env import or
 * `process.env` in a universal module is compiled to the client, a server load
 * that returns the whole env object serializes secrets to the browser, and a
 * `.svelte` component cannot import the private env module at all.
 */

import { sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule } from "../types"

const VERSION = "1.0.0"

const PRIVATE_ENV = /\$env\/(?:static|dynamic)\/private/g
const SERVER_ENV = /\bprocess\.env\b/g
const SECRET_RETURN = /\breturn\s*\{[^}\n]*(?:process\.env|\.\.\.env)\b|\breturn\s+process\.env\b/g

function isUniversalLoad(path: string): boolean {
  return /(?:^|\/)\+(?:page|layout)\.(?:ts|js)$/.test(path)
}

function isServerLoad(path: string): boolean {
  return /(?:^|\/)\+(?:page|layout)\.server\.(?:ts|js)$/.test(path)
}

function isComponent(path: string): boolean {
  return /\.svelte$/.test(path)
}

const RULES: StackRule[] = [
  {
    id: "universal-load-private-env",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "sveltekit +page.ts / +layout.ts",
    message: "A universal load reads a private env module or `process.env`",
    match: whenPath(
      (path) => isUniversalLoad(path),
      (file) => [...sourceMatches(file.source, PRIVATE_ENV), ...sourceMatches(file.source, SERVER_ENV)],
    ),
    examples: {
      path: "src/routes/+page.ts",
      bad: 'import { API_SECRET } from "$env/static/private"\nexport const load = () => ({ secret: API_SECRET })\n',
      good: 'import { PUBLIC_URL } from "$env/static/public"\nexport const load = () => ({ url: PUBLIC_URL })\n',
    },
    rationale:
      "A universal load runs in the browser as well as on the server, so anything it imports is part of the client bundle.",
    fix: "Move the private read into `+page.server.ts` and return only the derived public value.",
    source: "SvelteKit documentation: load functions and $env modules",
  },
  {
    id: "server-load-secret-return",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "sveltekit +page.server.ts / +layout.server.ts",
    message: "A server load returns the environment object, serializing secrets to the browser",
    match: whenPath(
      (path) => isServerLoad(path),
      (file) => sourceMatches(file.source, SECRET_RETURN),
    ),
    examples: {
      path: "src/routes/+page.server.ts",
      bad: "export const load = () => {\n  return { token: process.env.API_TOKEN }\n}\n",
      good: 'export const load = () => {\n  return { name: "ok" }\n}\n',
    },
    rationale:
      "Everything a server load returns is serialized into the page payload; `env` or `process.env` in the return value ships the secret.",
    fix: "Return only the specific derived values the page needs, never the environment object.",
    source: "SvelteKit documentation: server load return value serialization",
  },
  {
    id: "client-private-env",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "sveltekit .svelte component",
    message: "A Svelte component imports the private env module",
    match: whenPath(
      (path) => isComponent(path),
      (file) => sourceMatches(file.source, PRIVATE_ENV),
    ),
    examples: {
      path: "src/lib/Widget.svelte",
      bad: '<script>\n  import { API_SECRET } from "$env/static/private"\n</script>\n',
      good: '<script>\n  import { PUBLIC_URL } from "$env/static/public"\n</script>\n',
    },
    rationale:
      "A `.svelte` component is part of the client bundle; SvelteKit refuses the private module at build time, and a mixed import hides the failure until bundling.",
    fix: "Import from `$env/static/public` or pass the value from a server load as a prop.",
    source: "SvelteKit documentation: $env/static/private is server-only",
  },
]

export const SVELTEKIT_PACK: StackPack = {
  id: "sveltekit",
  title: "SvelteKit",
  language: "typescript",
  frameworks: ["@sveltejs/kit", "svelte"],
  priority: "P0",
  kind: "framework",
  detection: {
    dependencies: ["@sveltejs/kit"],
    configFiles: ["svelte.config.js", "svelte.config.ts", "svelte.config.mjs"],
    conventions: [
      "(?:^|/)src/routes/(?:.+/)?\\+page\\.server\\.(?:ts|js)$",
      "(?:^|/)src/routes/(?:.+/)?\\+(?:page|layout)\\.svelte$",
    ],
  },
  rules: RULES,
  semantic: {
    focus: [
      "universal versus server load: which module reads request state and secrets",
      "form action validation and the `fail` path",
      "serialization boundary: what a load returns reaches the page payload",
      "route hook (`hooks.server.ts`) authentication coverage",
    ],
    idioms: [
      "`+page.ts` is universal and `+page.server.ts` is server-only",
      "`$env/static/private` and `$env/dynamic/private` are server-only modules",
      "a load return value is serialized into the HTML payload",
    ],
    contextRecipe: [
      "the route's `+page.svelte`, `+page.ts` and `+page.server.ts` together",
      "`src/hooks.server.ts` when the route reads locals",
      "the form action and the schema it validates against",
    ],
  },
  corpus: {
    clean: [
      {
        id: "server-boundary-clean",
        files: [
          {
            path: "src/routes/+page.ts",
            source: 'import { PUBLIC_URL } from "$env/static/public"\nexport const load = () => ({ url: PUBLIC_URL })\n',
          },
          {
            path: "src/routes/+page.server.ts",
            source: 'export const load = () => {\n  return { name: "ok" }\n}\n',
          },
          { path: "src/lib/Widget.svelte", source: '<script>\n  import { PUBLIC_URL } from "$env/static/public"\n</script>\n' },
        ],
      },
    ],
    defect: [
      {
        id: "universal-load-private-env",
        files: [
          {
            path: "src/routes/+page.ts",
            source: 'import { API_SECRET } from "$env/static/private"\nexport const load = () => ({ secret: API_SECRET })\n',
          },
        ],
        expected: [{ ruleId: "universal-load-private-env", path: "src/routes/+page.ts" }],
      },
      {
        id: "server-load-secret-return",
        files: [
          {
            path: "src/routes/+page.server.ts",
            source: "export const load = () => {\n  return { token: process.env.API_TOKEN }\n}\n",
          },
        ],
        expected: [{ ruleId: "server-load-secret-return", path: "src/routes/+page.server.ts" }],
      },
      {
        id: "client-private-env",
        files: [
          {
            path: "src/lib/Widget.svelte",
            source: '<script>\n  import { API_SECRET } from "$env/static/private"\n</script>\n',
          },
        ],
        expected: [{ ruleId: "client-private-env", path: "src/lib/Widget.svelte" }],
      },
    ],
  },
  source: "SvelteKit documentation: routing, load functions, $env modules",
  version: VERSION,
}
