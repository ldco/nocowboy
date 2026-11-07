# Audit stack packs

> Релиз v1.26.0. Архитектура, которая делает аудит framework-aware, а не только language-aware.

## Контекст

Одного language pack мало: Next.js и SvelteKit — разные вещи, как и FastAPI и Starlette.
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

## Модель: ProjectProfile и StackPack (вместо «Tier 0/Tier 1»)

Это **не уровни языков**. Здесь два разных объекта, и их нельзя смешивать:

- **ProjectProfile** — конкретный наш проект: detection + какие StackPack'и он использует + конвенции + нативные гейты
  + quality bar. Профили: **PuppetMaster**, **NoCowboy**.
- **StackPack** — переиспользуемый пакет «язык + фреймворк + runtime/артефакт»: detection + rules + prompt + corpus
  + evidence. Примеры: SvelteKit, Next.js, FastAPI, Axum, Tauri, Capacitor, Flutter, React Native, Spring Boot.
- Один проект использует **много** StackPack'ов; один StackPack используется **многими** проектами. Пересечение по языку —
  норма: TypeScript есть и у PM4, и у NoCowboy, но паки и конвенции разные.

### ProjectProfile: PuppetMaster

StackPacks: SvelteKit 2/Svelte 5 (web), Node 26 (runtime), Drizzle + SQLite/libSQL (data), Postgres (planned),
Capacitor (mobile shell), Traefik (edge), Docker (containers), Ansible (provisioning). Конвенции: PM4 rulebook A–G,
RISE, нативные гейты.

### ProjectProfile: NoCowboy

StackPacks: Bun/TypeScript (runtime), SolidJS/OpenTUI (CLI/TUI), Effect (services), MCP SDK (service),
SQLite/libSQL (data), Hono (HTTP), tree-sitter/Qdrant (indexing), OTel (telemetry). Конвенции: RISE-профили,
нативные гейты.

### Default StackPack catalogue (наш базовый список)

- **Web:** SvelteKit, Next.js, Nuxt, React, Vue, Solid, Astro, Remix, Express/Fastify/Nest/Hono/Koa, tRPC, Prisma/Drizzle.
- **Python:** FastAPI, SQLAlchemy/Pydantic.
- **Go:** net/http, Gin, Echo, Fiber, GORM.
- **Rust:** Axum, Actix, SQLx; GUI: egui/eframe, iced, slint, Dioxus, Leptos, gpui, relm4/gtk-rs, winit/wgpu, Tauri (webview).
- **Desktop:** Tauri.
- **Mobile:** Capacitor, Flutter (Dart), React Native (TS/JS).
- **JVM:** Spring Boot, Ktor.
- **PHP:** Laravel, Symfony, Laravel Octane, RoadRunner, FrankenPHP, Swoole.
- **Ruby:** Rails.
- **.NET.**
- **Elixir/Phoenix.**

### Приоритет (не «tier»)

- **P0 — must pass:** профили PuppetMaster и NoCowboy + паки, которые они используют.
- **P1 — default catalogue:** остальные паки из списка выше.
- **P2 — developer extension:** локальный пак в `.nocowboy/audit/stacks/<id>/` (detection/rules/prompt/corpus), conformance, ядро не меняется.

Пак — переиспользуемый строительный блок; профиль — композиция. Неподдержанный пак — `unchecked`, не clean.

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
