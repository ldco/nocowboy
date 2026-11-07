# Audit dead code shrink continuation

## Контекст

После 1.24.0 baseline: graph 1359, workflow 1427. Внутри 992 `graph/dead-exports` и 157 `graph/unreachable-symbols`.
Цель −10% взята, но абсолютная масса легаси всё ещё велика; без следующего цикла «новых нет» снова станет означать «мы перестали смотреть».

## Что делает

- Следующий цикл сокращения dead-exports и unreachable-symbols: реальные исправления и повышение точности правила (public API/entry points, dynamic loading), без удаления используемого кода.
- Новый target в бюджете `scripts/audit-baseline-notes.json` с owner/reason/expires и планом сокращения (какие правила/пакеты дают больше всего записей и что делаем).

## Точки кода

- `packages/opencode/src/nocowboy/audit/rules/graph.ts`
- `packages/opencode/src/nocowboy/audit/baseline-command.ts`
- `scripts/audit-baseline.json`, `scripts/audit-workflow-baseline.json`, `scripts/audit-baseline-notes.json`
- `packages/opencode/src/nocowboy/audit/shrink-report.ts`

## AC

- Baseline уменьшен до зафиксированного target; числа до/после приложены.
- Каждая удалённая запись реально больше не возникает (нет prune живых находок).
- Публичный API не выпилен ради числа; каждое удаление обосновано.
- `audit:budget --release-version <целевая>` проходит; тесты reachability не ослаблены.

**Priority:** P1

**Version при импорте:** v1.25.0
