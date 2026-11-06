# Инкрементальность, кэш и бюджет токенов

## Контекст

Главная причина, почему Traycer «ест много токенов»: каждый прогон заново
читает репозиторий. Встроенный аудит не должен повторять эту ошибку. Граф и
хэши файлов уже есть, значит повторный прогон без изменений может стоить ноль
LLM-вызовов, а обычная проверка — ограничиваться diff-зоной.

## Что делает

- Кэш по ключу `(file hash, rule version, graph hash)`.
- Diff-mode: изменённые файлы плюс callers/callees из графа.
- Жёсткий бюджет на токены и время; при исчерпании отчёт содержит покрытие и
  список непроверенного, а не молчит.
- Явный exit-код для «бюджет исчерпан, проверено частично».
- Инвалидация только затронутой зоны при изменении одного файла.

## Точки кода

- `packages/opencode/src/nocowboy/audit/cache.ts` — кэш и ключи.
- `packages/opencode/src/nocowboy/audit/incremental.ts` — diff-mode и граф-соседи.
- `packages/opencode/src/nocowboy/indexing.ts` — хэши и индекс.
- `packages/opencode/src/nocowboy/budget.ts`, `phase-cost.ts` — бюджетная модель.
- `packages/opencode/src/nocowboy/knowledge-graph/provider.ts` — callers/callees.
- `packages/opencode/test/nocowboy/audit/incremental/` — тесты.

## AC

- Повторный прогон без изменений делает 0 LLM-вызовов (счётчик в тесте)
  (critical).
- Изменение одного файла инвалидирует только его зону плюс callers/callees
  (тест).
- Diff-mode включает граф-соседей, а не только изменённые файлы.
- При исчерпании бюджета отчёт содержит покрытие и список непроверенного,
  exit-код определён.
- Кэш-ключ включает rule version и graph hash (тест инвалидации).
- `bun run typecheck` и целевые тесты зелёные.

**Priority:** P1
**Version при импорте:** v1.23.0
