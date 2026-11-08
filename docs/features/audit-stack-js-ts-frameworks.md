# JS/TS framework StackPacks — audit

The StackPack architecture landed in `audit-stack-packs`. This item fills it
with the JS/TS framework set: each pack is one module under
`packages/opencode/src/nocowboy/audit/stacks/packs/`, registered append-only in
`defaultStackPackLoaders()` and in the catalogue matrix. No second registry, no
second conformance path: the same `StackPackRegistry`, the same
`STACK_CONFORMANCE_SUITE`, the same `scanStack`/`report.ts` wiring.

## What ships

| pack | title | kind | priority | frameworks | detection (dependencies) | rules |
|---|---|---|---|---|---|---|
| `astro` | Astro | framework | P1 | astro | astro | 3 |
| `bun` | Bun runtime | runtime | P0 | bun | bun-types, @types/bun | 2 |
| `drizzle` | Drizzle ORM | library | P0 | drizzle-orm | drizzle-orm | 3 |
| `express` | Express | framework | P1 | express | express | 4 |
| `fastify` | Fastify | framework | P1 | fastify | fastify | 3 |
| `hono` | Hono | framework | P0 | hono | hono | 3 |
| `koa` | Koa | framework | P1 | koa | koa | 7 |
| `nest` | NestJS | framework | P1 | @nestjs/core | @nestjs/core | 3 |
| `nextjs` | Next.js | framework | P1 | next | next | 9 |
| `nuxt` | Nuxt | framework | P1 | nuxt | nuxt | 8 |
| `prisma` | Prisma | library | P1 | prisma, @prisma/client | prisma, @prisma/client | 3 |
| `react` | React | library | P1 | react, react-dom | react | 5 |
| `remix` | Remix | framework | P1 | @remix-run/react, @remix-run/node | @remix-run/react, @remix-run/node | 4 |
| `solid` | SolidJS | library | P0 | solid-js | solid-js | 3 |
| `sveltekit` | SvelteKit | framework | P0 | @sveltejs/kit, svelte | @sveltejs/kit | 9 |
| `trpc` | tRPC | library | P1 | @trpc/server, @trpc/client | @trpc/server, @trpc/client | 2 |
| `vite` | Vite | runtime | P1 | vite | vite | 2 |
| `vue` | Vue | library | P1 | vue | vue | 4 |

Each pack also has a detection signature (config files and path conventions)
in `stacks/catalog.ts`; detection stays per package root, so a monorepo with a
Next.js app and a SvelteKit site yields two stacks with different roots.

## Rules

Every rule is a runnable `match(file)` over a repository-relative path and
source, with a bad/good fixture pair, a rationale, a fix direction and a
corpus case. The registry id is `stack/<pack>/<rule>`.

| rule | pack | severity | scope |
|---|---|---|---|
| `stack/astro/set-html` | Astro | error | Astro templates |
| `stack/astro/prerender-request` | Astro | error | Astro pages with `prerender = true` |
| `stack/astro/island-client-directive-missing` | Astro | warning | Astro pages rendering framework components |
| `stack/bun/public-secret` | Bun runtime | error | Bun client environment (`BUN_PUBLIC_*`) |
| `stack/bun/build-define-env` | Bun runtime | warning | Bun.build define map |
| `stack/drizzle/delete-without-where` | Drizzle ORM | error | Drizzle delete statements |
| `stack/drizzle/sql-raw` | Drizzle ORM | error | Drizzle raw SQL |
| `stack/drizzle/loop-query` | Drizzle ORM | warning | Drizzle queries inside a loop |
| `stack/express/error-handler-order` | Express | error | Express app/router registration |
| `stack/express/unvalidated-body` | Express | warning | Express route handlers |
| `stack/express/admin-route-no-auth` | Express | warning | Express admin routes |
| `stack/express/cors-wildcard` | Express | warning | Express CORS middleware |
| `stack/fastify/unvalidated-body` | Fastify | warning | Fastify route registrations |
| `stack/fastify/admin-route-no-auth` | Fastify | warning | Fastify admin routes |
| `stack/fastify/cors-wildcard` | Fastify | warning | Fastify CORS plugin registration |
| `stack/hono/unvalidated-body` | Hono | warning | Hono route handlers |
| `stack/hono/admin-route-no-auth` | Hono | warning | Hono admin routes |
| `stack/hono/cors-wildcard` | Hono | warning | Hono CORS middleware |
| `stack/koa/double-next` | Koa | error | Koa middleware |
| `stack/koa/missing-await-next` | Koa | error | Koa middleware |
| `stack/koa/unvalidated-body` | Koa | warning | Koa request body |
| `stack/koa/admin-route-no-auth` | Koa | warning | Koa router admin routes |
| `stack/koa/cors-wildcard` | Koa | warning | Koa CORS middleware |
| `stack/koa/module-state-leak` | Koa | error | Koa middleware |
| `stack/koa/error-handler-missing` | Koa | warning | Koa app creation |
| `stack/nest/body-any` | NestJS | error | NestJS controller handlers |
| `stack/nest/controller-no-guard` | NestJS | warning | NestJS controllers with write routes |
| `stack/nest/manual-service-instantiation` | NestJS | warning | NestJS providers |
| `stack/nextjs/public-secret` | Next.js | error | next.js source reading `process.env.NEXT_PUBLIC_*` |
| `stack/nextjs/server-component-hook` | Next.js | error | next.js app/** module without the client directive |
| `stack/nextjs/route-handler-no-method` | Next.js | warning | next.js app/**/route.{ts,js,tsx,jsx} |
| `stack/nextjs/client-async-component` | Next.js | error | next.js app/** module with the client directive |
| `stack/nextjs/server-action-no-auth` | Next.js | warning | next.js server action module or function (`"use server"`) |
| `stack/nextjs/segment-config-conflict` | Next.js | error | next.js route segment config |
| `stack/nextjs/middleware-no-matcher` | Next.js | warning | next.js middleware.ts |
| `stack/nextjs/client-metadata` | Next.js | error | next.js client component metadata export |
| `stack/nextjs/image-raw-tag` | Next.js | warning | next.js app/** and pages/** components |
| `stack/nuxt/runtime-config-secret-leak` | Nuxt | error | nuxt server/api/** and server/routes/** |
| `stack/nuxt/client-process-env` | Nuxt | error | nuxt client components, composables, pages |
| `stack/nuxt/client-nonpublic-config` | Nuxt | error | nuxt client components, composables, pages |
| `stack/nuxt/async-data-in-mounted` | Nuxt | warning | nuxt pages, components, composables |
| `stack/nuxt/server-route-unvalidated-body` | Nuxt | warning | nuxt server/api/** and server/routes/** |
| `stack/nuxt/server-route-no-auth` | Nuxt | warning | nuxt server/api/** and server/routes/** |
| `stack/nuxt/public-config-secret` | Nuxt | error | nuxt runtimeConfig.public and client reads of it |
| `stack/nuxt/use-state-module-scope` | Nuxt | warning | nuxt client modules |
| `stack/prisma/loop-query` | Prisma | warning | Prisma queries inside a loop |
| `stack/prisma/query-raw-unsafe` | Prisma | error | Prisma raw SQL |
| `stack/prisma/delete-many-no-where` | Prisma | error | Prisma deleteMany |
| `stack/react/hook-in-condition` | React | error | React components and hooks |
| `stack/react/list-key-missing` | React | warning | React JSX list rendering |
| `stack/react/effect-no-deps` | React | warning | React useEffect |
| `stack/react/lazy-outside-suspense` | React | warning | React modules using React.lazy |
| `stack/react/clickable-without-role` | React | warning | React JSX interactive elements |
| `stack/remix/client-process-env-secret` | Remix | error | remix app/routes/** route modules |
| `stack/remix/module-scope-window` | Remix | error | remix app/routes/** route modules |
| `stack/remix/action-unvalidated` | Remix | warning | remix app/routes/** actions |
| `stack/remix/loader-secret-return` | Remix | error | remix app/routes/** loaders |
| `stack/solid/async-create-effect` | SolidJS | error | SolidJS createEffect |
| `stack/solid/destructured-props` | SolidJS | warning | SolidJS components |
| `stack/solid/ssr-module-dom` | SolidJS | error | SolidJS hydration entry modules |
| `stack/sveltekit/universal-load-private-env` | SvelteKit | error | sveltekit +page.ts / +layout.ts |
| `stack/sveltekit/server-load-secret-return` | SvelteKit | error | sveltekit +page.server.ts / +layout.server.ts |
| `stack/sveltekit/client-private-env` | SvelteKit | error | sveltekit .svelte component |
| `stack/sveltekit/server-lib-in-client` | SvelteKit | error | sveltekit .svelte components and universal load modules |
| `stack/sveltekit/form-action-unvalidated` | SvelteKit | warning | sveltekit +page.server.ts form actions |
| `stack/sveltekit/hooks-handle-no-resolve` | SvelteKit | error | sveltekit hooks.server.ts |
| `stack/sveltekit/prerender-request` | SvelteKit | error | sveltekit route modules with `prerender = true` |
| `stack/sveltekit/csrf-disabled` | SvelteKit | warning | sveltekit svelte.config.* |
| `stack/sveltekit/adapter-auto` | SvelteKit | warning | sveltekit svelte.config.* |
| `stack/trpc/unvalidated-procedure` | tRPC | error | tRPC router procedures |
| `stack/trpc/destructive-public-procedure` | tRPC | warning | tRPC router procedures |
| `stack/vite/public-secret` | Vite | error | Vite client environment (`import.meta.env.VITE_*`) |
| `stack/vite/define-env-spread` | Vite | warning | Vite config `define` option |
| `stack/vue/v-for-no-key` | Vue | error | Vue SFC templates |
| `stack/vue/v-html` | Vue | error | Vue SFC templates |
| `stack/vue/reactive-destructure` | Vue | warning | Vue reactivity in SFC `<script>` blocks and composables |
| `stack/vue/computed-side-effect` | Vue | error | Vue computed properties |

`stack/koa/double-next` counts awaited and un-awaited calls, so
`next(); next()` inside an async middleware is caught as well as two
`await next()` calls.

## Detection

Detection uses the existing three-signal contract (`detect.ts`):

- a declared dependency (`next`, `@sveltejs/kit`, `nuxt`, `react`, `vue`,
  `solid-js`, `astro`, `@remix-run/react`, `express`, `fastify`, `@nestjs/core`,
  `hono`, `koa`, `@trpc/server`, `prisma`, `drizzle-orm`, `vite`,
  `bun-types`/`@types/bun`);
- a canonical config file (`next.config.*`, `svelte.config.*`, `nuxt.config.*`,
  `astro.config.*`, `remix.config.*`, `schema.prisma`, `drizzle.config.*`,
  `vite.config.*`, `bunfig.toml`);
- a file convention (`app/page.tsx`, `src/routes/+page.server.ts`,
  `server/api/**`, `app/routes/**`).

A detected framework with no pack stays `unchecked`; nothing is silently clean.
Declared-but-unimplemented frameworks (still `unchecked`): capacitor, fastapi,
gin, echo, fiber, axum, actix, tauri, react-native, flutter, spring-boot,
laravel, symfony, rails, dotnet, phoenix.

## Semantic prompt

Every pack carries `focus`, `idioms` and `contextRecipe`; `renderSemanticPrompt`
renders them under `## Stack pack focus` for the zones whose package contains
the subsystem (`stackPromptsFor` in `workflow.ts`). The focus entries name the
framework's boundaries (server/client, runtime config, onion middleware,
loader/action split, island hydration), not a generic "find bugs".

## Report

`renderStackSection` prints the coverage table and, when a rule fired, a
`### Framework rule evidence` subsection listing
- `stack/<pack>/<rule>` (pack, count): evidence line.
The evidence line is the same one stored in the finding, so the report and the
finding cannot drift. `StackPackCoverage.ruleHits` is the join between them.

## Acceptance criteria → evidence

| AC | evidence |
|---|---|
| Next.js/SvelteKit/Nuxt/React and Express/Fastify/Nest/Hono/Koa are detected | `test/nocowboy/audit/stacks/stack-packs.test.ts` — detection tests for Next.js, SvelteKit, Nuxt, React and the `SERVER_PROJECTS` loop (express, fastify, nest, hono, koa) |
| bad/good cases per rule | conformance `rules` check on every pack plus the `every shipped pack passes its own bad/good fixtures and corpus` test |
| concrete defects are caught | `NEXT_PUBLIC_` secret (existing test), `$lib/server` in client code, Nuxt server route returning `useRuntimeConfig()`, React clean case produces no finding |
| clean cases produce no false positives | per-pack `corpus.clean` in conformance; `a clean React component produces no finding`; `the SvelteKit clean fixture produces no finding` |
| unsupported framework is `unchecked` | `detectStacks` Flutter test and `runStackAudit` Flutter coverage-row test; workflow `stack:flutter` unchecked zone |
| report has rule ids and evidence | `the report names the framework rule and its evidence` (asserts `### Framework rule evidence`, `stack/nextjs/public-secret`, `NEXT_PUBLIC_STRIPE_SECRET`) |
| monorepo detects both frameworks | `a monorepo detects one stack per package root` (`apps/web:nextjs`, `apps/docs:sveltekit`) |
| catalogue matrix implemented | `implemented packs match the loader set and the registry rules`; `bun scripts/audit-conformance.ts` reports 18 stack packs and the registered rule count |

## Corpus and fixtures

Each pack declares, in `packs/fixtures/<pack>.json`:

- one `clean` corpus case that must produce zero findings;
- one `defect` case per rule with the exact expected `(ruleId, path)` set;
- the bad/good fixture pair of every rule.

The snippets live in JSON, not in the pack module, for the same reason
`audit/precision/corpus.json` does: the audit scans its own TypeScript, and a
string containing `db.delete(users)` inside a `.ts` fixture would be reported as
a real finding. JSON is outside every audited extension, so a pack cannot
report its own fixtures. `runStackAudit` over this repository produces **0**
stack findings.

Conformance scans the corpus with the real `scanStack`, so a clean case that
starts firing or a defect case that stops firing fails registration. Rules are
deterministic: no network, no subprocess, no model. The semantic prompt is text
handed to the existing injected agent.

## Verification

```
cd packages/opencode && bun run typecheck
cd packages/opencode && bun run script/test-runner.ts nocowboy/audit
bun scripts/audit-conformance.ts
bun scripts/audit-baseline-guard.ts
```

The language-graph performance canary in
`test/nocowboy/audit/graph/graph.test.ts` has a fixed 60s budget; on this machine
the full repository scan measures ~58–61s, so the test can flake under parallel
loader. It is unrelated to the packs (the untouched base tree measures the same)
and passes on retry; no baseline entry was changed.

## Deliberate limits

- Frameworks listed as declared-but-unimplemented above stay `unchecked`, never
  clean.
- A rule is a deterministic matcher; it does not model a build graph. Anything
  that needs resolution (a dynamic import, a computed config key) is left to
  the semantic pass, which receives the pack's focus list.
- Solid/Vue/React are library packs: they run in every package that declares
  them, including inside a framework (Next.js apps also get the React rules).
