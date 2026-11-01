# Сборка TUI: platform общая, feature — свой (вариант А)

Свой feature-слой TUI поверх общей platform. Самый рискованный перенос — под headless-харнессом.

## Scope
- Feature-слой (routes/session, sidebar, контентные диалоги, feature-plugins, roadmap)
  собирается в `src/nocowboy/cli/cmd/tui/`.
- Platform (render-пламбинг `@tui/*`: keymap/scroll/dialog-примитивы) остаётся.
- Импорт только nocowboy → `@tui`; убрать все upstream→nocowboy импорты.
- Карта модулей и граница **до** переноса; поэлементно под гейтом headless-харнесса.

## Out of scope
- Рендер-ядро (`@tui/*`) — не переносится (вариант А, платформа общая).

## Dependencies
- `unreachable-cleanup.md`, `headless-tui-test-harness.md` (защита рендера).

## Guardrails
- Нет циклов импортов, `bun turbo typecheck` зелёный после каждого переноса.
- Уровень 1 headless-харнесса ловит регрессию рендера; без skip.