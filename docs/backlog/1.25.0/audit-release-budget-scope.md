# Audit release budget scope

## Контекст

Бюджет версионно-скоуплен: до целевой версии он informational. Это фикс ревью 1.24.0 — он защищал
хотфиксы 1.22.x от падения на бюджете 1.24.0. Побочный эффект: «красный» baseline можно пронести
через всю линию и увидеть провал только на релизе.

## Что делает

- Включает enforce на release-ветке / PR к целевой версии через явный `--enforce` в CI.
- Сохраняет informational для хотфикс-линий.
- Документирует точное правило: когда бюджет блокирует, когда информирует.

## Точки кода

- `packages/opencode/src/nocowboy/audit/baseline-command.ts`
- `scripts/audit-ci.ts`
- `.github/workflows/audit-merge-gate.yml`
- `packages/opencode/test/nocowboy/audit/` (baseline tests)

## AC

- Хотфикс-версия остаётся informational (регресс-тест на 1.22.x/1.23.x).
- Release-ветка/PR к target падает на перерасходе.
- Тест на обе ветки поведения; правило задокументировано.

**Priority:** P2

**Version при импорте:** v1.25.0
