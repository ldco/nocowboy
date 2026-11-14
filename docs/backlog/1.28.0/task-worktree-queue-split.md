# task-worktree: очередь и reconcile отдельными модулями

> Релиз v1.28.0 (P1). finishQueueUnlocked 397 и reconcileUnlocked 217 после сплита finish.

## Контекст

После `task-worktree-finish-split` в файле остаются два гиганта: `finishQueueUnlocked` 397 строк и `reconcileUnlocked` 217. Очередь мержа — самое частое место регрессий (4 отказа подряд в PM4 2026-11-14).

## Что делает

1. Вынести очередь в `roadmap/task-worktree/queue.ts`, reconcile в `reconcile.ts`.
2. Фасад `task-worktree.ts` остаётся точкой входа и держит ≤200 строк.
3. Внутренние типы не утекают наружу.

Не трогать поведение: только перенос кода. Пороги 200/80/15 не меняются.

## Точки кода

- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts`
- новые `task-worktree/queue.ts`, `task-worktree/reconcile.ts`
- `packages/opencode/test/nocowboy/worktree-tool.test.ts`

## AC

- [ ] Обе функции ≤80 строк, фасад ≤200.
- [ ] Очередь и reconcile покрыты существующими тестами без правок assertions.
- [ ] Structure-аудит: 0 new, значение файла падает.

**Priority:** P1

**Version при импорте:** v1.28.0

## Проверка

```bash
bun run --cwd packages/opencode test test/nocowboy/worktree-tool.test.ts
bun run --cwd packages/opencode test test/nocowboy/roadmap/item-metrics.test.ts
bun run --cwd packages/opencode typecheck
```

## Связь

Зависит от `task-worktree-finish-split`.
