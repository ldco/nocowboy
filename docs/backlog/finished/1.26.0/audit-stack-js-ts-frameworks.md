# Audit stack js ts frameworks

> Релиз v1.26.0. JS/TS-экосистема — первый набор StackPack'ов, framework-специфичный.

## Контекст

JS/TS — самый вероятный стек в харнессе. Next.js, SvelteKit, Nuxt, React, Vue, Solid, Astro, Remix,
Express/Fastify/Nest/Hono/Koa, tRPC, Prisma/Drizzle, Vite/Bun — у каждого свои правила, которые нельзя
выразить общим language pack.

## Что проверяем (примеры framework-правил)

- **Next.js:** server/client boundaries (`"use client"`), data fetching в Server Components, caching/revalidation,
  route handlers, middleware matcher, `NEXT_PUBLIC_` секреты, server actions без auth, `next/image`, metadata, ISR.
- **SvelteKit:** `+page.server.ts` vs `+page.ts`, `load`, form actions, `+server.ts`, hooks, `$lib/server` в клиенте,
  `$env/static/private`, prerender, адаптеры, CSRF.
- **Nuxt:** `useAsyncData`/`useFetch` SSR, `server/` routes, `runtimeConfig` private/public, `useState`, middleware,
  Nitro presets, route rules, islands, auth.
- **React:** hooks rules, keys, effect deps, memoization, suspense/error boundaries, a11y.
- **Vue:** reactivity, v-for keys, computed/watch, provide/inject, composition API.
- **Solid:** reactivity, stores, effects, SSR hydration.
- **Astro:** islands, client directives, zero-JS, content collections.
- **Remix:** loaders/actions, server-only, forms, error boundaries.
- **Servers:** Express/Fastify/Nest/Hono/Koa — middleware order, validation, error handler, auth guard, CORS, rate limit, DI.
- **Koa:** onion middleware order (next() ровно один раз, без двойного вызова), `ctx`/`ctx.state`, async middleware, error handling (`ctx.throw`/`app.on("error")`), koa-router, body limits, validation, auth, CORS, rate limit, context leakage.
- **tRPC/Prisma/Drizzle:** input validation, auth per procedure, N+1, transactions, migrations.
- **Vite/Bun:** env exposure, build config, SSR, bundling.

## Что делает

- Детектирует конкретный фреймворк и применяет его StackPack: правила + semantic prompt + контекст + corpus.
- Framework-специфичный prompt спрашивает именно про эти границы/паттерны, а не общий «найди баги».
- Один репозиторий может содержать несколько стеков; каждый обрабатывается своим паком.

## Точки кода

- `packages/opencode/src/nocowboy/audit/stacks/*`
- `audit/rules/*` (framework rules), `audit/semantic/*` (prompts), `precision/*` (corpus)

## AC

- Минимум Next.js, SvelteKit, Nuxt, React, Express/Fastify/Nest/Hono/Koa детектируются и имеют bad/good кейсы.
- Framework-правила ловят конкретные ошибки (напр. `NEXT_PUBLIC_` secret, `$lib/server` в клиенте, `runtimeConfig.public` secret).
- Clean-кейсы без FP; неподдержанный фреймворк — unchecked.
- Отчёт: framework-секция с правилом и evidence.

**Priority:** P1

**Version при импорте:** v1.26.0
