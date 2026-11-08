# Audit import cycles self-reexport policy

## Контекст

В baseline 207 записей `graph/import-cycles`; release-отчёт печатает их как confirmed `imports itself`.
Проверка исходников: это **не** ложные срабатывания импортёра, а осознанный паттерн `export * as X from "."` / `from "./stem"` — 220 вхождений в src (`auth/index.ts`, `agent/agent.ts:572`, `bus/bus-event.ts:45`, `file/ripgrep.ts:481`). Правило `findImportCycles` (`rules/graph.ts:598-621`) честно видит self-loop и помечает его `confirmed/error`. Итог: 207 из 278 confirmed — шум, который топит реальный сигнал.

## Что делает

- Фиксирует политику: self re-export — это namespace-конвенция, а не межмодульный цикл.
- Выносит self re-export в отдельное non-blocking правило `graph/self-reexport` (hypothesis/coverage), а `import-cycles` оставляет только циклам между модулями.
- Честно prunes 207 записей baseline с reason; настоящий цикл `A → B → A` по-прежнему флагается.
- Если решим убирать сам паттерн — это отдельный тикет; здесь только аудит.

## Точки кода

- `packages/opencode/src/nocowboy/audit/rules/graph.ts` (`findImportCycles`, `GRAPH_RULE_IDS`)
- `packages/opencode/src/nocowboy/knowledge-graph/importer.ts`
- `scripts/audit-baseline.json`, `scripts/audit-workflow-baseline.json`
- `packages/opencode/test/nocowboy/audit/graph/graph.test.ts`

## AC

- В `graph/import-cycles` больше нет self-записей; реальный `A → B → A` даёт ровно одну.
- Self re-export виден явно в отдельной секции/покрытии, не как blocking error.
- Baseline сокращён ровно на исчезнувшие 207 id (prune с reason), числа до/после приложены.
- В `docs/releases/<version>-audit.md` нет строк `imports itself`.
- Тесты: self re-export не цикл; настоящий цикл ловится.

**Priority:** P1

**Version при импорте:** v1.25.0
