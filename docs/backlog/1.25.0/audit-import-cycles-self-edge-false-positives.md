# Audit import cycles self-edge false positives

## Контекст

В 1.24.0 baseline graph = 1359, из них 207 записей `graph/import-cycles`. Release-отчёт печатает их как confirmed:
`packages/core/src/aisdk.ts imports itself`, `.../auth.ts imports itself` и т.д. — это ложные срабатывания (self-edge/самопсевдоним),
и они составляют 207 из 278 confirmed. Публичный отчёт сейчас показывает самообман вместо сигнала.

## Что делает

- Детекция циклов не считает self-edge (файл импортирует сам себя или свой реэкспорт) циклом.
- Настоящий цикл `A → B → A` по-прежнему флагается.
- После фикса — честный `audit baseline --prune --reason` для исчезнувших id и перегенерация release-отчёта.

## Точки кода

- `packages/opencode/src/nocowboy/audit/rules/graph.ts` (`detectImportCycles`)
- `packages/opencode/src/nocowboy/knowledge-graph/importer.ts`
- `packages/opencode/test/nocowboy/audit/graph/graph.test.ts`
- `scripts/audit-baseline.json`, `scripts/audit-workflow-baseline.json`

## AC

- Self-import не даёт находку; реальный цикл `A → B → A` даёт ровно одну.
- Baseline сокращён ровно на исчезнувшие self-edge id (prune с причиной), числа до/после приложены.
- В `docs/releases/<version>-audit.md` больше нет строк `imports itself`.
- Тесты на оба случая (self-edge и настоящий цикл) в `graph.test.ts`.

**Priority:** P1

**Version при импорте:** v1.25.0
