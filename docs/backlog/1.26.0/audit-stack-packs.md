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

## Точки кода

- новый `packages/opencode/src/nocowboy/audit/stacks/*` (registry, detect, conformance, types)
- связка с `languages/*`, `semantic/*`, `precision/*`
- тесты и фикстуры стеков

## AC

- StackPack детектится по манифесту/конфигу/конвенциям; тест на Next.js, SvelteKit, Nuxt минимум.
- Пак без conformance не регистрируется; неподдержанный стек — unchecked.
- Framework-специфичные правила и prompt реально применяются.
- Монорепо с двумя стеками обрабатывается корректно.
- Тест на детекцию и на unchecked.

**Priority:** P1

**Version при импорте:** v1.26.0
