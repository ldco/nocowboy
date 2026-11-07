# Audit dead code shrink continuation

## Контекст

После 1.24.0 baseline: graph 1359, workflow 1427 (бюджет 1493/1627 — уже зелёный с запасом).
Внутри 992 `graph/dead-exports` и 157 `graph/unreachable-symbols`, и оба правила — **hypothesis**, не blocking.
Отдельный «confidence calibration» не нужен: единственные hypothesis-находки — это и есть эти два правила.
Нужен следующий target и политика, а не research-проект.

## Что делает

- Ставит новый target: start 1359/1427, shrink 10% → 1223/1284, с owner/reason/expires и планом
  «какие правила/пакеты дают больше всего записей и что делаем».
- Сокращает реальными исправлениями/повышением точности; публичный API не выпиливается.
- Фиксирует политику: graph dead-code остаётся hypothesis, пока у правила не измерен FP на corpus;
  в 1.25.0 ни одно graph-правило не поднимается до blocking.
- Release-отчёт печатает долю confirmed.

## Точки кода

- `packages/opencode/src/nocowboy/audit/rules/graph.ts`
- `packages/opencode/src/nocowboy/audit/baseline-command.ts`
- `scripts/audit-baseline.json`, `scripts/audit-workflow-baseline.json`, `scripts/audit-baseline-notes.json`
- `packages/opencode/src/nocowboy/audit/shrink-report.ts`
- `packages/opencode/src/nocowboy/audit/release-report.ts`

## AC

- Baseline уменьшен до нового target; числа до/после приложены.
- Каждая удалённая запись реально больше не возникает (нет prune живых находок).
- Публичный API не выпилен; каждое удаление обосновано.
- `audit:budget --release-version 1.25.0` проходит; тесты reachability не ослаблены.
- В отчёте есть доля confirmed; graph-правила не подняты до blocking.

**Priority:** P2

**Version при импорте:** v1.25.0
