# task-worktree: finishInternal 842 строки разложить по фазам

> Релиз v1.28.0 (P0). finishInternal — самая большая функция харнесса; любая правка мержа идёт в 842-строчный блок.

## Контекст

`roadmap/task-worktree.ts` 3880 строк; `finishInternal` 842 строки, `finishQueueUnlocked` 397, `reconcileUnlocked` 217. Файл правился 39 раз за 14 дней. Гейт 80 строк для функции он нарушает многократно, а baseline фиксирует размер — расти нельзя.

## Что делает

1. Разложить `finishInternal` на шаги: подготовка, verify-директивы, sandbox, merge, откат, отчёт.
2. Каждый шаг — отдельная функция ≤80 строк, с явным входом/выходом.
3. Публичный API `finish` не меняется.

Не трогать поведение: только перенос кода. Пороги 200/80/15 не меняются.

## Точки кода

- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts`
- `packages/opencode/test/nocowboy/worktree-tool.test.ts`
- `packages/opencode/test/nocowboy/roadmap/item-metrics.test.ts`

## AC

- [ ] Ни одна функция в `finish`-пути не превышает 80 строк.
- [ ] Публичный API `finish` тот же: существующие тесты не правятся.
- [ ] Файл показывает в structure-аудите меньшее значение, чем 3880.
- [ ] Поведение мержа не меняется: item-metrics и worktree-тесты зелёные.

**Priority:** P0

**Version при импорте:** v1.28.0

## Проверка

```bash
bun run --cwd packages/opencode test test/nocowboy/worktree-tool.test.ts
bun run --cwd packages/opencode test test/nocowboy/roadmap/item-metrics.test.ts
bun run --cwd packages/opencode typecheck
```

## Связь

Блокирует `task-worktree-queue-split`. Источник: ADR-028, фаза 5.
