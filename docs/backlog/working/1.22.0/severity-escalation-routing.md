# Severity-маршрутизация эскалации блокеров

## Контекст

Сейчас блокер агента выражается статусом `BLOCKED` или
`DONE_WITH_CONCERNS` (`docs/features/escalation-statuses.md`,
`task_done_with_concerns`). Этого достаточно, чтобы не врать о готовности, но
недостаточно, чтобы понять **кого будить и насколько срочно**: в автономном
прогоне несколько задач могут упереться в блокеры разной важности, и все они
выглядят одинаково.

Gas Town использует severity-маршрут (P0/P1/P2 → Overseer/Mayor/Deacon). Нам
нужен структурный эквивалент внутри одного процесса: запись эскалации с
серьёзностью, источником, причиной и адресатом, которая видна человеку и
переживает сессию через handoff.

## Что делает

- Тип `Escalation { id, severity: P0|P1|P2, source: {agent, taskID},
  reason, target, createdAt, ack }`.
- Инструмент/API `escalate` создаёт запись; `BLOCKED` без эскалации остаётся
  валидным, но автономные роли обязаны эскалировать перед остановкой.
- Маршрут по severity: P0 — немедленно к человеку (блокирующий prompt), P1 —
  в очередь на ревью/следующий шаг, P2 — в backlog/notes без прерывания.
- Запись персистентна (NUTAUSIK) и попадает в handoff как «открытые
  эскалации»; `ack` снимает её.
- TUI: индикатор открытых эскалаций и их severity; без отдельного экрана —
  строка/бейдж.

## Точки кода

- `packages/opencode/src/tool/` — инструмент `escalate`.
- `packages/nutausik/src/service/` — хранение и выборка эскалаций.
- `packages/opencode/src/nocowboy/session/` — handoff-секция.
- `packages/opencode/src/nocowboy/cli/cmd/tui/` — бейдж/строка.

## AC

- Создание эскалации с severity/source/reason/target и чтение её обратно —
  `bun test packages/opencode/test/nocowboy/escalation.test.ts` (critical).
- Маршрут: P0 будит человека, P1 не блокирует, P2 не прерывает — тест на три
  ветки.
- Handoff включает открытые эскалации —
  `bun test packages/opencode/test/nocowboy/handoff-escalation.test.ts`.
- `ack` снимает эскалацию; повторный ack идемпотентен.
- `BLOCKED` без эскалации не ломает существующие тесты статусов.

**Priority:** P2
**Version при импорте:** v1.22.0
