# Audit release budget scope

## Контекст

Бюджет baseline версионно-скоуплен: до целевой версии он informational. Значит «красный» baseline можно пронести
через всю линию и увидеть провал только на самом релизе.

## Что делает

- Включить enforce на release-ветке / PR к целевой версии (явный `--enforce` в CI), сохранив informational для хотфикс-линий.
- Задокументировать правило: когда бюджет блокирует, а когда информирует.

## Точки кода

- `packages/opencode/src/nocowboy/audit/baseline-command.ts`
- `scripts/audit-ci.ts`
- `.github/workflows/audit-merge-gate.yml`
- `packages/opencode/test/nocowboy/audit/` (baseline tests)

## AC

- Хотфикс-версия остаётся informational.
- Release-ветка/PR к target падает на перерасходе бюджета.
- Тест на обе ветки поведения.
- Поведение задокументировано.

**Priority:** P1

**Version при импорте:** v1.25.0
