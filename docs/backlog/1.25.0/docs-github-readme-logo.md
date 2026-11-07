# Docs github readme logo

> Релиз v1.25.0. GitHub README — первое, что видит разработчик; сейчас он устарел и без лого.

## Контекст

`README.md` — 391 строка, описывает fork Kilo Code, старые фичи и не отражает текущее состояние
(audit-hardening, roadmap/backlog, merge gate, RISE, MCP hygiene). Логотип лежит в `logo/logo.svg` и
`logo/favicon.svg`, но в README его нет. Нет быстрого старта, скриншотов TUI, ссылки на честное сравнение.

## Что делает

- Переписывает `README.md` под GitHub: лого (`logo/logo.svg`, favicon), badges, one-line pitch, «why» (ссылка на
  `WHY_NOCOWBOY`), install/quickstart (Linux/macOS; Windows — честно), фичи, архитектура, audit/roadmap,
  provider-agnostic, Russian/152-ФЗ, docs links, license/fork lineage, contributing.
- Скриншоты/GIF TUI и ключевых флоу (roadmap, audit, память).
- Русская версия: `README.ru.md` или явная ссылка на русский док; без смеси языков в одном файле.
- Никаких непроверенных обещаний: каждое утверждение — по коду или со ссылкой.

## Точки кода

- `README.md`, `README.ru.md`, `logo/logo.svg`, `logo/favicon.svg`
- `docs/WHY_NOCOWBOY.md` (ссылка), `docs/README.md`
- screenshots в `docs/assets/` или `docs/reference/`

## AC

- Лого рендерится в README (относительный путь, не внешний CDN).
- Установка и quickstart проверены на чистой машине; версия команд актуальна.
- Есть скриншоты/GIF; ссылки на docs и сравнение работают.
- Нет устаревших утверждений (Kilo-форк описан честно, текущие фичи на месте).
- Русская версия или ссылка на неё; `docs:check` зелёный.

**Priority:** P1

**Version при импорте:** v1.25.0
