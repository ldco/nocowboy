/**
 * SvelteKit StackPack.
 *
 * SvelteKit splits a route into a universal module (`+page.ts`, runs on the
 * server and in the browser) and a server module (`+page.server.ts`, server
 * only). The boundary is the audit surface: a private env import or
 * `process.env` in a universal module is compiled to the client, a server load
 * that returns the whole env object serializes secrets to the browser, and a
 * `.svelte` component cannot import the private env or `$lib/server` at all.
 * The remaining rules cover the route contract: form actions are public POST
 * endpoints, a `handle` hook must call `resolve`, a prerendered route cannot
 * read the request, and a config that disables CSRF or leaves `adapter-auto` in
 * place is a deployment defect.
 */

import { blockBodies, lineAt, lineText, patternCalls, sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch, StackSource } from "../types"

import FIXTURES from "./fixtures/sveltekit.json"

const VERSION = "1.0.0"

const PRIVATE_ENV = /\$env\/(?:static|dynamic)\/private/g
const SERVER_ENV = /\bprocess\.env\b/g
const SECRET_RETURN = /\breturn\s*\{[^}\n]*(?:process\.env|\.\.\.env)\b|\breturn\s+process\.env\b/g
const SERVER_ONLY_MODULE = /\$lib\/server/g
const FORM_DATA = /\b(?:event\.)?request\.formData\s*\(/
const WRITE =
  /\b(?:prisma|db|knex|sql)\.\w+\.(?:create|update|delete|upsert|insert)\b|\b(?:prisma|db)\.(?:create|update|delete|upsert|insert)\s*\(/
const VALIDATION = /\b(?:safeParse|\.parse\s*\(|z\.object|valibot|superValidate|schema\.)/

function isUniversalLoad(path: string): boolean {
  return /(?:^|\/)\+(?:page|layout)\.(?:ts|js)$/.test(path)
}

function isServerLoad(path: string): boolean {
  return /(?:^|\/)\+(?:page|layout)\.server\.(?:ts|js)$/.test(path)
}

function isComponent(path: string): boolean {
  return /\.svelte$/.test(path)
}

function isRouteServerModule(path: string): boolean {
  return /(?:^|\/)\+(?:page|layout)\.server\.(?:ts|js)$/.test(path)
}

function isConfig(path: string): boolean {
  return /(?:^|\/)svelte\.config\.(?:js|ts|mjs)$/.test(path)
}


function isServerModule(path: string): boolean {
  return /(?:^|\/)(?:\+(?:page|layout)\.server|\+server|hooks\.server)\.(?:ts|js)$/.test(path)
}

/** `$state`-backed names assigned inside a `$effect` body: a cascading loop. */
function effectMutation(file: StackSource): StackRuleMatch[] {
  const names = new Set<string>()
  for (const match of file.source.matchAll(/\b(?:let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*\$state\s*\(/g)) {
    const name = match[1]
    if (name) names.add(name)
  }
  if (names.size === 0) return []
  const out: StackRuleMatch[] = []
  for (const block of blockBodies(file.source, /\$effect\s*\(\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*\{/g)) {
    for (const name of names) {
      const assignment = new RegExp(`\\b${name}\\s*(?:\\+\\+|--|[+\\-*/]?=(?!=))`).exec(block.body)
      if (!assignment) continue
      const index = block.open + 1 + assignment.index
      out.push({ line: lineAt(file.source, index), evidence: lineText(file.source, index) })
    }
  }
  return out
}

/** `redirect()` / `error()` swallowed by a `catch` block instead of rethrown. */
function redirectInCatch(file: StackSource): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  for (const block of blockBodies(file.source, /\bcatch\s*(?:\([^)]*\))?\s*\{/g)) {
    if (!/\b(?:redirect|error)\s*\(/.test(block.body)) continue
    if (/\bthrow\b/.test(block.body)) continue
    out.push({ line: block.line, evidence: lineText(file.source, block.start) })
  }
  return out
}

/** `cookies.set()` without the security flags a session cookie needs. */
function cookiesInsecure(file: StackSource): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  for (const call of patternCalls(file.source, /\bcookies\.set\s*\(/g)) {
    const missing: string[] = []
    if (!/httpOnly\s*:\s*true/.test(call.args)) missing.push("httpOnly")
    if (!/\bsecure\s*:/.test(call.args)) missing.push("secure")
    if (!/\bpath\s*:\s*["'`]\/["'`]/.test(call.args)) missing.push("path: '/'")
    if (!/\bsameSite\s*:\s*["'`](?:lax|strict)["'`]/.test(call.args)) missing.push("sameSite")
    if (missing.length === 0) continue
    out.push({ line: call.line, evidence: `cookies.set without ${missing.join(", ")}` })
  }
  return out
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
    examples: FIXTURES.examples["universal-load-private-env"],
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
    examples: FIXTURES.examples["server-load-secret-return"],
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
    examples: FIXTURES.examples["client-private-env"],
    rationale:
      "A `.svelte` component is part of the client bundle; SvelteKit refuses the private module at build time, and a mixed import hides the failure until bundling.",
    fix: "Import from `$env/static/public` or pass the value from a server load as a prop.",
    source: "SvelteKit documentation: $env/static/private is server-only",
  },
  {
    id: "server-lib-in-client",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "sveltekit .svelte components and universal load modules",
    message: "A client-bundled module imports `$lib/server`",
    match: whenPath(
      (path) => isComponent(path) || isUniversalLoad(path),
      (file) => sourceMatches(file.source, SERVER_ONLY_MODULE),
    ),
    examples: FIXTURES.examples["server-lib-in-client"],
    rationale:
      "SvelteKit treats `$lib/server` as server-only: importing it from a universal module or a component is a build error that leaks the server code into the client graph.",
    fix: "Move the import into `+page.server.ts` and return only serializable data to the page.",
    source: "SvelteKit documentation: $lib/server is server-only",
  },
  {
    id: "form-action-unvalidated",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "sveltekit +page.server.ts form actions",
    message: "A form action writes a `formData()` payload without validating it",
    match: whenPath(
      (path) => isRouteServerModule(path),
      (file) => {
        if (!FORM_DATA.test(file.source) || !WRITE.test(file.source) || VALIDATION.test(file.source)) return []
        return sourceMatches(file.source, FORM_DATA)
      },
    ),
    examples: FIXTURES.examples["form-action-unvalidated"],
    rationale:
      "A form action is a public POST endpoint; a raw `formData()` value that reaches a write lets the client choose any column value.",
    fix: "Parse the form data with a schema and write only the validated fields.",
    source: "SvelteKit documentation: form actions",
  },
  {
    id: "hooks-handle-no-resolve",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "sveltekit hooks.server.ts",
    message: "A `handle` hook never calls `resolve`, so the request is not answered",
    match: whenPath(
      (path) => /(?:^|\/)hooks\.server\.(?:ts|js)$/.test(path),
      (file) => {
        if (!/\bhandle\b/.test(file.source) || /\bresolve\s*\(/.test(file.source)) return []
        const index = file.source.search(/\bexport\s+const\s+handle\b|\bexport\s+async\s+function\s+handle\b/)
        return index === -1 ? [] : [{ line: file.source.slice(0, index).split("\n").length, evidence: "handle without resolve" }]
      },
    ),
    examples: FIXTURES.examples["hooks-handle-no-resolve"],
    rationale:
      "A `handle` hook must return a `Response`; the supported path is `resolve(event)`. A hook that never resolves leaves every request unanswered.",
    fix: "Call `resolve(event)` for the paths the hook does not reject.",
    source: "SvelteKit documentation: handle hook",
  },
  {
    id: "prerender-request",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "sveltekit route modules with `prerender = true`",
    message: "A prerendered route reads request state that does not exist at build time",
    match: whenPath(
      (path) => /(?:^|\/)\+(?:page|layout)(?:\.server)?\.(?:ts|js)$/.test(path),
      (file) => {
        if (!/prerender\s*=\s*true/.test(file.source)) return []
        const requestState = /\b(?:cookies|request\.headers|request\.url|url\.searchParams)\b/
        if (!requestState.test(file.source)) return []
        const index = file.source.search(/prerender\s*=\s*true/)
        return [{ line: file.source.slice(0, index).split("\n").length, evidence: "prerender = true with request state" }]
      },
    ),
    examples: FIXTURES.examples["prerender-request"],
    rationale:
      "A prerendered route is rendered at build time; `cookies`, `request.headers` and `url.searchParams` are not request values then, so the output is wrong.",
    fix: "Remove `prerender = true` from the route or stop reading request state in it.",
    source: "SvelteKit documentation: prerendering",
  },
  {
    id: "csrf-disabled",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "sveltekit svelte.config.*",
    message: "The config disables SvelteKit's CSRF origin check",
    match: whenPath(
      (path) => isConfig(path),
      (file) => sourceMatches(file.source, /csrf\s*:\s*\{[^}]*checkOrigin\s*:\s*false/g),
    ),
    examples: FIXTURES.examples["csrf-disabled"],
    rationale:
      "SvelteKit rejects cross-origin form posts by checking the origin; `checkOrigin: false` removes that protection from every action.",
    fix: "Remove the override or scope the exemption to the single endpoint that needs it.",
    source: "SvelteKit documentation: CSRF protection",
  },
  {
    id: "adapter-auto",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "sveltekit svelte.config.*",
    message: "The production build still uses `adapter-auto`",
    match: whenPath(
      (path) => isConfig(path),
      (file) => sourceMatches(file.source, /@sveltejs\/adapter-auto/g),
    ),
    examples: FIXTURES.examples["adapter-auto"],
    rationale:
      "`adapter-auto` only guesses a platform at build time and falls back to a serverless default; a production deployment needs the adapter of its target.",
    fix: "Install and configure the adapter for the deployment target (node, static, cloudflare, ...).",
    source: "SvelteKit documentation: adapters",
  },
  {
    id: "svelte5-legacy-rune",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "svelte .svelte component",
    message: "A component uses a `$:` reactive declaration instead of `$derived` / `$effect`",
    match: whenPath(isComponent, (file) => sourceMatches(file.source, /^[ \t]*\$:(?!:)/gm)),
    examples: FIXTURES.examples["svelte5-legacy-rune"],
    rationale:
      "Svelte 5 keeps `$:` only through the legacy compatibility path; the runes model expresses derivation with `$derived` and side effects with `$effect`.",
    fix: "Replace `$: value = expr` with `let value = $derived(expr)` and `$: { ... }` with `$effect(() => { ... })`.",
    source: "Svelte 5 documentation: runes migration",
  },
  {
    id: "svelte5-export-let",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "svelte .svelte component",
    message: "A component declares props with `export let` instead of `$props()`",
    match: whenPath(isComponent, (file) => sourceMatches(file.source, /^[ \t]*export[ \t]+let[ \t]+/gm)),
    examples: FIXTURES.examples["svelte5-export-let"],
    rationale:
      "In runes mode props are a single destructurable object; `export let` is legacy syntax that no longer compiles with runes enabled.",
    fix: "Declare `let { title }: Props = $props();` and type the props interface.",
    source: "Svelte 5 documentation: $props",
  },
  {
    id: "svelte5-create-event-dispatcher",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "svelte .svelte component",
    message: "A component dispatches events with `createEventDispatcher` instead of callback props",
    match: whenPath(isComponent, (file) => sourceMatches(file.source, /\bcreateEventDispatcher\s*(?:<[^>]*>)?\s*\(/g)),
    examples: FIXTURES.examples["svelte5-create-event-dispatcher"],
    rationale:
      "Component events are deprecated in Svelte 5; callbacks passed as props cover the same use without a dispatcher contract.",
    fix: "Accept a callback prop (`onselect`) and call it directly.",
    source: "Svelte 5 documentation: component events",
  },
  {
    id: "svelte5-legacy-slot",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "svelte .svelte component",
    message: "A component renders content with `<slot>` instead of a snippet",
    match: whenPath(isComponent, (file) => sourceMatches(file.source, /<slot\b/g)),
    examples: FIXTURES.examples["svelte5-legacy-slot"],
    rationale:
      "Svelte 5 replaces slots with snippets: children arrive as a `children` prop and render through `{@render}`.",
    fix: "Render `{@render children()}` and define named snippets with `{#snippet name()}...{/snippet}`.",
    source: "Svelte 5 documentation: snippets and render",
  },
  {
    id: "svelte5-effect-mutation",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "svelte .svelte component",
    message: "A `$effect` body mutates `$state` it also reads, so updates can cascade",
    match: whenPath(isComponent, effectMutation),
    examples: FIXTURES.examples["svelte5-effect-mutation"],
    rationale:
      "An effect that writes the state it reads re-triggers itself; derivation belongs in `$derived` and writes belong in event handlers.",
    fix: "Move the computation into `$derived` / `$derived.by`, or write the state from the event that caused it.",
    source: "Svelte 5 documentation: $effect",
  },
  {
    id: "svelte-redirect-in-catch",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "sveltekit server modules",
    message: "A `catch` block swallows a `redirect()` / `error()` control exception",
    match: whenPath(isServerModule, redirectInCatch),
    examples: FIXTURES.examples["svelte-redirect-in-catch"],
    rationale:
      "`redirect` and `error` throw control-flow objects; catching and ignoring them turns a redirect into a silent no-op.",
    fix: "Rethrow inside the catch (`throw e`) or narrow the try block so control exceptions are not caught.",
    source: "SvelteKit documentation: redirect and error",
  },
  {
    id: "svelte-browser-global-on-server",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "sveltekit server modules",
    message: "A server module reads a browser global that does not exist at SSR",
    match: whenPath(isServerModule, (file) =>
      sourceMatches(file.source, /\b(?:window|document|localStorage|sessionStorage|navigator)\b/g),
    ),
    examples: FIXTURES.examples["svelte-browser-global-on-server"],
    rationale:
      "Server modules run in Node with no DOM; a browser global read there throws at request time.",
    fix: "Guard with `if (browser)` from `$app/environment`, or move the read into `$effect` / `onMount` in a component.",
    source: "SvelteKit documentation: SSR and $app/environment",
  },
  {
    id: "svelte-cookies-insecure",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "sveltekit server modules",
    message: "A cookie is set without `httpOnly`, `secure`, `path: '/'` or `sameSite`",
    match: whenPath(isServerModule, cookiesInsecure),
    examples: FIXTURES.examples["svelte-cookies-insecure"],
    rationale:
      "A session cookie without `httpOnly` is readable by script, without `secure` it travels over HTTP, and without `path` it is not sent to every route.",
    fix: "Pass `{ path: '/', httpOnly: true, secure: true, sameSite: 'lax' }` (secure conditioned on production).",
    source: "SvelteKit documentation: cookies.set",
  },
  {
    id: "svelte-server-shared-state",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "sveltekit server modules",
    message: "A server module keeps request-scoped state in a module-level object",
    match: whenPath(isServerModule, (file) =>
      sourceMatches(
        file.source,
        /^(?:let\s+[A-Za-z_$][\w$]*\s*(?::[^=\n]+)?=|const\s+[A-Za-z_$][\w$]*\s*=\s*new\s+(?:Map|Set|WeakMap|WeakSet)\b)/gm,
      ),
    ),
    examples: FIXTURES.examples["svelte-server-shared-state"],
    rationale:
      "A server module is instantiated once for all requests, so a module-level object shared between requests leaks one user's data into another's.",
    fix: "Keep per-request state in `event.locals`; a module-level constant is only safe when it is immutable configuration.",
    source: "SvelteKit documentation: event.locals",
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
      "prerender and adapter configuration versus the deployed target",
      "load returns a DTO, not a raw ORM entity with password/token/internal columns",
      "every `[param=matcher]` segment has a real `src/params/<matcher>.ts`",
      "a route directory does not mix `+server.ts` methods with `+page.svelte` form actions",
    ],
    idioms: [
      "`+page.ts` is universal and `+page.server.ts` is server-only",
      "`$env/static/private`, `$env/dynamic/private` and `$lib/server` are server-only modules",
      "a load return value is serialized into the HTML payload",
      "`handle` must return `resolve(event)`",
      "`redirect()` and `error()` throw control objects and must not be caught",
      "`$effect` must not write the `$state` it reads; derivation belongs in `$derived`",
    ],
    contextRecipe: [
      "the route's `+page.svelte`, `+page.ts` and `+page.server.ts` together",
      "`src/hooks.server.ts` when the route reads locals",
      "the form action and the schema it validates against",
      "`svelte.config.js` adapter and CSRF settings",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "SvelteKit documentation: routing, load functions, $env modules",
  version: VERSION,
}
