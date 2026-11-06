# Бисекция пакета worktree-мержей

> Фича v1.22.0. Реализована в worktree `task/merge-queue-bisect`.

## Что шипится

Пакет готовых worktree-веток теперь можно влить одной операцией — очередью
мержей. Очередь строит rebase-стек из всех веток и проверяет его **одним**
прогоном верификатора:

- стек зелёный → все ветки вливаются в порядке очереди (`finish` по одной);
- стек красный → префиксная бисекция находит первую ветку, из-за которой стек
  падает. Зелёные ветки перед ней вливаются, сама ветка помечается
  `FAIL <id>` с выводом верификатора, остаток перестраивается на новый trunk и
  проверяется снова;
- конфликт rebase/merge никогда не форсируется: очередь останавливается,
  возвращает конфликтующие файлы, worktree и ветка сохраняются.

Стоимость: один прогон верификатора на полный стек плюс `ceil(log2 N)` проб
префиксов на каждого виновника (поле `bisectionRuns`), затем один прогон
перестроенного остатка (`runs`). Для одной ветки `finishQueue` делегирует в
старый `finish` без изменений — одиночное поведение не тронуто.

## Точки кода

- `packages/opencode/src/nocowboy/roadmap/merge-queue.ts` — чистая очередь:
  `runMergeQueue`, `bisectFailingPrefix`, `formatQueueFailure`. Верификатор
  инжектится, второго верификатора нет.
- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — `finishQueue`,
  `prepareStack` (коммит работы, reset на исходный tip, последовательный
  rebase), `commitWorktree` и `finishGate` вынесены из `finish` и
  переиспользуются.
- `packages/opencode/src/nocowboy/tool/worktree.ts` — действие
  `worktree(action="queue", ids=[...], verify=[...])` с потоковым прогрессом,
  остановкой LSP для влитых worktree и запуском audit #2, если очередь
  опустошила roadmap.
- `packages/opencode/src/nocowboy/roadmap/remediation.ts` — без изменений:
  `formatQueueFailure` выдаёт блок `❌ cmd verify` + вывод + `FAIL <id>`,
  который `parseFailureBlocks`/`classifyFailure` уже понимают.

`prepareStack` сбрасывает каждую ветку на tip, зафиксированный при старте
очереди, перед повторным rebase. Без этого ветка, ребейзнутая на
изолированную (падающую) ветку, протянула бы её коммит в trunk при следующем
rebuild.

## Проверка

```bash
cd packages/opencode
bun test test/nocowboy/roadmap-merge-queue.test.ts
bun test test/nocowboy/worktree-tool.test.ts test/nocowboy/task-worktree.test.ts
bun run typecheck
```

`roadmap-merge-queue.test.ts` покрывает AC:

- N веток, одна падает → `N-1` влиты, падающая изолирована с verify-выводом;
- счётчик `bisectionRuns` укладывается в `ceil(log2 N)` для всех позиций
  падающей ветки (N = 4, 8, 16), общий `runs` ≤ `ceil(log2 N) + 2`;
- конфликт в стеке и конфликт слияния останавливают очередь, возвращают
  конфликтующие файлы и оставляют worktree/ветки нетронутыми;
- одна ветка идёт через `finish` без изменений (регрессия);
- `FAIL <id>` разбирается `remediation.parseFailureBlocks` и
  классифицируется как `test-failure`.
