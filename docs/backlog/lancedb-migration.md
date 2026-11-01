# Миграция lancedb → SQLite

Не мёртвый код: `lancedb.ts`, `data-migration*` и ссылки живы — `app-runtime.ts` кладёт
`DataMigration.defaultLayer`, `indexing.ts` зовёт `LanceDBRuntime.ensure()`, `init.ts` пишет
`vectorStore: "lancedb"`. Миграция частично сделана (`turso-database-adoption` Phase 2) — добить.

## Scope
- Reachability-анализ lancedb/DataMigration (что реально вызывается, что уже заменено SQLite).
- Добить перенос на SQLite-векторы, удалить `lancedb.ts`, `data-migration*` и ссылки.
- Data-migration-анализ: сохранение/перенос старых векторов и схемы без потери.

## Dependencies
- `baseline-freeze.md`. Независима от остальных волн — может идти параллельно или отдельно.

## Guardrails
- Индексация не ломается (индексация + семантический поиск работают после удаления).
- Typecheck/тесты зелёные; старые векторы либо мигрируют, либо явно переиндексируются.