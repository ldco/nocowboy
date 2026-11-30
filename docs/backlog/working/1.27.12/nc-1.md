# NC-1: prompt-режим — лимит ревью-циклов (как в roadmap)

## Контекст

В roadmap-режиме есть жёсткий лимит `MAX_REVIEW_CYCLES = 2`
(`packages/opencode/src/nocowboy/roadmap/item-pipeline.ts:25`): после двух
отказов ревьюером пункт останавливается. В prompt/autopilot-режиме такого
лимита нет.

Воспроизведение (29.11.2026, FABRICA22 landing):
- прогон `20261129-191713`: таймаут 30 мин (код 124), весь бюджет ушёл в цикл
  «Reviewer REJECTED → новая попытка» на задаче про полосу #specs;
- прогон `20261129-174749`: остановлен сторожем (код 143), тот же цикл.

Итог: точечная правка стоит часов и $3+, хотя шаг стоит копейки. Цикл «отказ →
новая попытка» без предела превращает дешёвую модель в дорогую карусель.

## Что делает

- В prompt/autopilot-режиме действует программный лимит свежих субагентов:
  автономный goal (auto, не roadmap) может диспатчить не более
  `MAX_FRESH_SUBAGENTS = 3` новых субагентов (это worker + до двух
  ревью-циклов) — после этого инструмент task возвращает терминальный текст
  «finish with the results at hand» вместо новой итерации.
- Roadmap-режим не затрагивается: там свой детерминированный
  `MAX_REVIEW_CYCLES = 2` в item-pipeline.ts.
- Лимит виден в метаданных результата (`freshDispatches`), чтобы оператор
  видел, что прогон остановлен сознательно, а не сломан.

## Критерий

Запуск задачи, которая раньше крутилась бесконечно (воспроизведение с полосой
#specs), завершается ≤ 15 ходов с ≤ 3 свежими диспатчами субагентов и коммитом
артефакта.

## Проверка

```bash
grep -n "MAX_REVIEW_CYCLES" packages/opencode/src/nocowboy/roadmap/item-pipeline.ts
grep -n "MAX_FRESH_SUBAGENTS" packages/opencode/src/nocowboy/autopilot/dispatch-budget.ts
grep -n "consumeFreshSubagent" packages/opencode/src/tool/task.ts
bun test test/nocowboy/dispatch-budget.test.ts
```
