# Roadmap-чеклист — скрывать done, mark-done, живой source

Sidebar Roadmap-чеклист (`plugins/sidebar-roadmap.tsx`) сырой и глючный:
- completed items остаются в списке (с чеком), не убираются;
- нет действия «пометить done», есть только collapse (▼/▶), который читается как «убрать»;
- источник — только `session.goal` event, который не пересчитывает items после завершения фичи → список залипает.

Привести до идеала.

## Что делает
- Показывать только активные items (planned/in_progress); done скрывать в свернутый блок «✓ done N».
- Добавить интерактив на item: «пометить done» и «убрать» из текущего вида (в отличие от бессмысленного collapse-всего).
- Источник сделать живым: читать `docs/roadmap.json` (merged, `readRoadmapMerged`) как базовый,
  `session.goal` — только как оверлей текущего шага/стадии. Список не залипает после завершения.
- Выбранные действия писать обратно в roadmap (mark done → terminal -> archive), а не только в локальный сигнал.

## Точки кода
- `packages/opencode/src/nocowboy/plugins/sidebar-roadmap.tsx` — сам чеклист.
- `packages/opencode/src/nocowboy/roadmap/archive.ts` — `readRoadmapMerged` (активный + finished).
- `packages/opencode/src/cli/cmd/tui/context/sync.tsx` — `session.goal` event (overlay).
- `packages/opencode/src/nocowboy/roadmap/shell.ts` + `task-worktree.ts` — mark done/archive.

## AC
- Completed фича не маячит в активном списке (уходит в «✓ done N»), а при автономном прогоне — из списка.
- Есть явные действия «пометить done» / «убрать», отличимые от collapse.
- Список читается из roadmap.json и обновляется после завершения item, не залипает на session.goal.