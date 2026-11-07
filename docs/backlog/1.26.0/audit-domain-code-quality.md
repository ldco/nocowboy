# Audit domain code quality

> Релиз v1.26.0. «Code best practices» — это домен, а не один линтер и не только god files.

## Контекст

Сейчас есть typecheck, quality ratchet, dead code, duplication, god files (1.25). Нет системного code-quality:
архитектура, связность/связанность, обработка ошибок, конкурентность, утечки ресурсов, тесты, документация,
границы модулей, магические числа, API-дизайн. Язык/фреймворк добавляет свои best practices (см. stack packs).

## Что проверяем

- **Структура:** god files/functions, сложность, дублирование, слои, направление зависимостей, связность/связанность, границы модулей.
- **Надёжность:** обработка ошибок, пустые catch, глотание исключений, ретраи, таймауты, конкурентность, гонки, утечки ресурсов/подписок/таймеров, graceful shutdown.
- **Типы и контракты:** strict, any/unknown, exhaustive switch, discriminated unions, nullable, API-дизайн.
- **Тесты:** покрытие критичных путей, негативные кейсы, flaky, тесты против сломанного кода, mutation survival (RENAR).
- **Документация:** README, ADR, публичные API, устаревшие комментарии.
- **Чистота:** мёртвый код, неиспользуемые зависимости, магические числа, конфиг, naming, форматирование.
- **Языковые best practices:** per-language (TS/Python/Go/Rust/Java/Kotlin/PHP/Ruby/C#) — в stack packs.

## Как проверяем

- Детерминированно: размер/сложность/дублирование/линт/типы/мёртвый код/утечки по AST.
- Semantic: архитектурные смелы, error paths, конкурентность, качество тестов, границы.
- Вручную: архитектурный sign-off, ADR review — attestation.

## Точки кода

- `packages/opencode/src/nocowboy/audit/rules/*` (structure/quality)
- `packages/opencode/src/nocowboy/audit/semantic/*`
- `packages/opencode/src/nocowboy/audit/precision/*` (corpus)
- `scripts/quality-ratchet.ts`

## AC

- Каждая категория имеет проверку (детерминированную или semantic) и corpus-кейс.
- God files/functions, дублирование, пустые catch, утечки, flaky-тесты ловятся.
- Blocking только при FP=0; отчёт с code-quality-секцией.
- Тесты на категории; неподдержанный язык — unchecked.

**Priority:** P1

**Version при импорте:** v1.26.0
