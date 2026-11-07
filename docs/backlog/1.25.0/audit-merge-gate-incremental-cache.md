# Audit merge gate incremental cache

## Контекст

`audit/incremental-run.ts` уже содержит persistent `AuditCache`: ключ — содержимое файла + ревизия детекторов,
есть `cacheHits/cacheMisses`, `ruleVersion`, `cachePath`. Потребителей нет: `runIncremental` вне модуля не вызывается,
а `merge-gate.ts:246` зовёт `runAuditWorkflow` напрямую — отсюда ~25 с на audit-scope коммит. Это не «написать кэш»,
а «подключить существующий».

## Что делает

- Подключает `AuditCache` к `runAuditWorkflow`/`merge-gate` с корректным ключом (контент + ruleVersion + baseline).
- Инвалидирует кэш при изменении правила, baseline или зависимостей графа.
- Гейт не ослабляется: новые confirmed по-прежнему блокируют; false-clean запрещён.

## Точки кода

- `packages/opencode/src/nocowboy/audit/incremental-run.ts`
- `packages/opencode/src/nocowboy/audit/merge-gate.ts`
- `packages/opencode/src/nocowboy/audit/workflow.ts`
- `scripts/audit-ci.ts`

## AC

- Тёплый повторный прогон без изменений < 5 с (реальный замер).
- Изменение правила/baseline инвалидирует кэш; новые confirmed блокируют.
- Кэш не попадает в git и не влияет на baseline.
- Тесты на инвалидацию и отсутствие false-clean.

**Priority:** P2

**Version при импорте:** v1.25.0
