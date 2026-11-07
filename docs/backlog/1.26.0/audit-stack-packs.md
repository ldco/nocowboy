# Audit stack packs

> Релиз v1.26.0. Архитектура, которая делает аудит framework-aware, а не только language-aware.

## Контекст

Одного language pack мало: Next.js и SvelteKit — разные вещи, как и FastAPI и Django.
Нужен **StackPack** — пакет «язык + фреймворк(и) + runtime + tooling» с detection, правилами,
prompt, corpus и отчётом. Без этого аудит будет давать общие советы вместо framework-специфичных находок.

## Что делает

- `StackPack` registry: `detection` (manifests, deps, config files, conventions), `language`, `frameworks`,
  `rules` (deterministic), `semantic` (prompt + contextRecipe), `corpus` (clean/defect), `report`.
- Detection: package.json deps + config (next.config, svelte.config, nuxt.config, vite.config, astro.config, remix.config),
  pyproject/go.mod/Cargo.toml/pom.xml/composer.json/Gemfile/.csproj, file conventions (`app/`, `pages/`, `+page.server.ts`, `server/`).
- Monorepo: несколько стеков в одном репо; детекция по пакетам.
- Conformance: пак без detection/bad-good fixtures/corpus/prompt не регистрируется.
- Неподдержанный фреймворк → `unchecked` с именем фреймворка; никогда не silent clean.

## Базовая матрица (наша, не «все фреймворки»)

- **Tier 0 — first-party, обязаны проходить:** PuppetMaster (Node 26, SvelteKit 2/Svelte 5, SQLite/libSQL, Postgres planned, Drizzle, Traefik, Docker, Ansible), **NoCowboy (Bun 1.3, TypeScript, Turbo, SolidJS/OpenTUI, Effect, AI SDK, Hono, MCP SDK, SQLite/libSQL, tree-sitter/Qdrant, OTel)**, Rust/Tauri, Elixir/Phoenix, Python/FastAPI, **Capacitor** (mobile shell для PM4/PWA).
- **Tier 1 — широкая матрица:** JS/TS (Next.js, SvelteKit, Nuxt, React, Vue, Solid, Astro, Remix, Express/Fastify/Nest/Hono, tRPC, Prisma/Drizzle), Python (FastAPI, Django, Flask, SQLAlchemy/Pydantic), Go (net/http, Gin, Echo, Fiber, GORM), Rust (Axum, Actix, SQLx), JVM (Spring Boot, Ktor), PHP (Laravel, Symfony), Ruby (Rails), .NET, **Mobile: Capacitor, Flutter (Dart), React Native (TS/JS)**.
- **Tier 2 — расширение разработчиком:** локальный пак в `.nocowboy/audit/stacks/<id>/` с detection/rules/prompt/corpus; проходит conformance; ядро не меняется.

Базовая матрица — это наш список, а не претензия на «все фреймворки». Разработчик добавляет свой Tier 2 пак; неподдержанное — `unchecked`.

## Точки кода

- новый `packages/opencode/src/nocowboy/audit/stacks/*` (registry, detect, conformance, types)
- связка с `languages/*`, `semantic/*`, `precision/*`
- тесты и фикстуры стеков

## AC

- StackPack детектится по манифесту/конфигу/конвенциям; тест на Next.js, SvelteKit, Nuxt минимум.
- Пак без conformance не регистрируется; неподдержанный стек — unchecked.
- Framework-специфичные правила и prompt реально применяются.
- Монорепо с двумя стеками обрабатывается корректно.
- Базовая матрица зафиксирована; Tier 0 паки есть; Tier 2 расширение работает без правок ядра.
- Тест на детекцию, на unchecked и на загрузку Tier 2 пака.

**Priority:** P1

**Version при импорте:** v1.26.0
