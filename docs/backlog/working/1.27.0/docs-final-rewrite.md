# Docs final rewrite

> **Финальная задача релиза v1.27.0.** Выполняется строго последней: после всех implementation-тикетов
> и `docs-harness-benchmark`, когда код уже смержен. Документация описывает то, что реально сделано,
> а не то, что планировалось.

## Контекст

В репозитории **537 markdown-файлов**: 307 feature-доков, reference, guides, ADR, archive, `README.md`, `AGENTS.md`,
package READMEs. Часть сгенерирована (`ROADMAP.md`, `CHANGELOG.md`, feature-доки), часть ручная. Уже есть
устаревшие ссылки, старые версии и противоречия; `docs/reference/competitive-analysis.md` — снимок 2026-06-24,
частично опровергнут кодом; `docs/что-такое-ноковбой.md` — исторический текст. Нет одного актуального
`WHY_NOCOWBOY` и нет README, отражающего 1.27.0.

## Что делает

- **Инвентаризация и freshness-аудит после merge:** каждый `.md` классифицируется (canonical / reference / guide /
  feature / adr / historical / archive / generated), проверяется по коду; устаревшее переписывается или архивируется.
- **Один канонический `docs/README.md`** и обновлённые `PRINCIPLES.md`, `TAB_ARCHITECTURE.md`, reference/guides;
  дубли и противоречия убираются. Сгенерированные доки не правятся руками.
- **GitHub README:** лого из `logo/logo.svg` и `logo/favicon.svg`, badges, one-line pitch, install/quickstart,
  screenshots/GIF TUI, фичи 1.27.0, архитектура, docs links, license/fork lineage; русская версия `README.ru.md`.
- **WHY_NOCOWBOY** (`docs/WHY_NOCOWBOY.md` + `docs/ru/WHY_NOCOWBOY.ru.md`): зачем нужен NoCowboy и чем отличается
  **по коду**; честные слабые места; таблица сравнения с популярными харнессами (Codex, Claude Code, Cursor,
  Windsurf, Cline, Roo Code, Aider, OpenHands, Traycer, Kilo Code, Continue, Goose, Zed, Copilot CLI, Gemini CLI);
  у каждого утверждения — code anchor; у конкурентов — источник и дата; результаты — из `docs-harness-benchmark`.
- **Документирование 1.27.0:** все реально сделанные домены/паки/гейты/метрики/ограничения и unchecked-зоны
  попадают в release notes и docs; никаких обещаний без доказательств.
- **Гейт:** ссылки, code anchors, версии, «as of» даты, `docs:check`; `verified` / `public claim` / `unknown`.

## Точки кода

- `docs/**`, `README.md`, `README.ru.md`, `AGENTS.md`, `packages/*/README.md`
- `docs/WHY_NOCOWBOY.md`, `docs/ru/WHY_NOCOWBOY.ru.md`
- `docs/reference/competitive-analysis.md`, `docs/что-такое-ноковбой.md` (supersede/merge)
- `scripts/generate-docs.ts`, `scripts/generate-feature-docs.ts`, `docs:check`
- лого: `logo/logo.svg`, `logo/favicon.svg`

## AC

- Задача выполнена последней: код 1.27.0 и бенчмарк уже в транке; документы соответствуют реальному коду.
- Все 537 доков классифицированы; устаревшее переписано/архивировано; дублей и противоречий нет.
- README с лого, install/quickstart, скриншотами и русской версией; установка проверена.
- WHY с code anchors, источниками, датой, честными слабыми местами и таблицей популярных харнессов; ссылка на бенчмарк.
- Сгенерированные доки не правятся руками; `docs:check` зелёный.
- Release notes 1.27.0 перечисляют реально сделанное, ограничения и unchecked-зоны; непроверенных обещаний нет.

**Priority:** P1

**Приказ:** последняя задача v1.27.0 (после всех implementation + benchmark).

**Version при импорте:** v1.27.0
