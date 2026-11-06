# Единый источник истины: roadmap item ↔ NUTAUSIK task, без второй доски

## Контекст

В проекте две системы описывают одну и ту же работу и не связаны машинно:

- `docs/backlog/<release>/*.md` → `docs/roadmap.json` → worktree → `worktree
  finish` → `roadmap_audit` → `done`;
- NUTAUSIK task: `task_start` (QG-0), `task_done` (QG-2), plan, logs, cost,
  память.

Из-за отсутствия связи появились: ручное создание 11 NUTAUSIK-задач вместо
тикетов бэклога (инцидент 2026-11-06), два параллельных статуса «сделано»,
невозможность QG-0 отказать задаче без roadmap-контекста и невидимость
task-evidence для `roadmap_audit`. Зафиксировано в NUTAUSIK memory #571.

Это не косметика: пока связь не машинная, дублирование вернётся при каждом
релизе и будет обходить аудит.

## Что делает

- `feature_id` у NUTAUSIK task — slug roadmap-фичи; `kind`:
  `product` | `internal` | `research`.
- QG-0: `task_start` для `product` без существующего `feature_id` в
  `docs/roadmap.json` отказывает с внятной ошибкой. `internal`/`research`
  разрешены без версии и не участвуют в roadmap-промоушене.
- Автосоздание: старт roadmap item (`worktree start`, autopilot dispatch)
  создаёт ровно один связанный task; повторный вызов идемпотентен и возвращает
  существующий.
- Проекция статусов: roadmap — источник истины, task — исполнение.
  `task_done` не переводит фичу в `done`; это делают только merge и audit #2.
- Детектор дрейфа: roadmap `in_progress` без активного task; task `done` без
  merge; два task на одну фичу — находки, связаны с `audit-contract-drift`.
- Миграция: существующие task без `feature_id` получают `kind: internal`
  (без потери данных и без ретро-привязки).
- CLI/MCP: `nocowboy roadmap work <id>` и `task_start(feature=<slug>)` создают
  или переиспользуют связь.

## Точки кода

- `packages/nutausik/src/types/index.ts` — поля task.
- `packages/nutausik/src/backend/migrations/index.ts`, `backend/crud.ts` —
  схема, миграции и `task_start`/`task_done`.
- `packages/nutausik/src/mcp/tools.ts` — MCP-схема `task_start`.
- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — старт item.
- `packages/opencode/src/nocowboy/roadmap/worktree-runner.ts` — dispatch.
- `packages/opencode/src/nocowboy/roadmap/audit.ts` — авторитет `done`.
- `packages/opencode/src/nocowboy/roadmap/backlog-import.ts` — вход тикетов.
- `packages/opencode/src/nocowboy/nutausik-client.ts`,
  `nutausik-auto-wire.ts` — мост.
- `packages/opencode/src/nocowboy/cli/cmd/roadmap.ts` — `roadmap work`.
- `packages/opencode/src/nocowboy/audit/rules/contract.ts` — детектор дрейфа.
- `packages/opencode/test/nocowboy/roadmap/`, `packages/nutausik/test/` — тесты.

## AC

- `feature_id` и `kind` есть в схеме NUTAUSIK, миграция идемпотентна и не теряет
  данные (critical).
- `task_start` отказывает `product`-задаче без существующего `feature_id` в
  `docs/roadmap.json`; `internal` разрешён (тест QG-0).
- Старт roadmap item создаёт ровно один связанный task; повторный вызов
  возвращает существующий, дубликата нет (critical).
- `task_done` не переводит roadmap item в `done`; финальный статус даёт только
  merge + audit #2 (тест проекции).
- Детектор дрейфа ловит: `in_progress` без активного task, task `done` без
  merge, два task на одну фичу (фикстуры).
- Старые task без `feature_id` становятся `internal`; ни одна запись не
  удалена (миграционный тест).
- `nocowboy roadmap work <id>` и `task_start(feature=<slug>)` идемпотентны
  (CLI/MCP-тест).
- `bun run typecheck` и целевые тесты зелёные.

**Priority:** P0
**Version при импорте:** v1.23.0
