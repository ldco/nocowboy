# Roadmap-чеклист в sidebar

> Спека: [docs/backlog/working/1.9.0/roadmap-checklist.md](../backlog/working/1.9.0/roadmap-checklist.md).
> Виджет: `packages/opencode/src/nocowboy/plugins/sidebar-roadmap.tsx`.

## Проблема

Секция `Roadmap` в sidebar показывала снимок из `session.goal`: список
`items`, который сервер положил в событие при старте прогона. Из этого
следовало три дефекта:

1. **Done не исчезал.** Завершённый item оставался в списке с чеком — payload
   не пересчитывался, пока не придёт следующее событие цели.
2. **Не было действия «готово».** Единственным интерактивом был `▼/▶`,
   сворачивающий весь список; он читался как «убрать», хотя ничего не менял.
3. **Список залипал.** `session.goal` — push-сигнал, а не источник истины.
   После merge/archive фичи (или ручной правки `docs/roadmap.json`) список
   продолжал показывать старый состав.

## Модель

Виджет разделён на три слоя, чтобы правила можно было тестировать без TUI:

| Слой | Файл | Ответственность |
|------|------|-----------------|
| Чистая модель | `nocowboy/plugins/roadmap-checklist-model.ts` | партиционирование, overlay, скрытие |
| Файловый край | `nocowboy/plugins/roadmap-checklist-source.ts` | `readRoadmapMerged`, `markFeatureDone` |
| Виджет | `nocowboy/plugins/sidebar-roadmap.tsx` | рендер, подтверждение, polling |

`buildChecklist(features, overlay, hidden)` даёт:

- `active` — статусы `planned`/`in_progress`; элемент, на котором сейчас идёт
  прогон, показывается как `in_progress`;
- `done` — статус ровно `done`; в UI он свёрнут в `✓ done N`;
- `doneCount` / `doneLabel` — число и подпись свёрнутого блока;
- `doneTotal/total` — прогресс по всему merged-roadmap;
- `stage` — текущая стадия, только если она указывает на активный item.

`blocked`/`abandoned`/`removed`/`cancelled` — терминальные для прогона, но не
`done`: чеклист их не рендерит и не приписывает к done-блоку.

## Приоритет источников

```
readRoadmapMerged(docs/roadmap.json + docs/roadmap-finished.json)   ← база
        │  статус фичи решает, куда она попадёт
        ▼
session.goal                                                        ← оверлей
        │  только stage: «этот planned-item сейчас in_progress»
        ▼
buildChecklist → active / done / progress
```

Правила, которые обеспечивают «не залипает»:

- статус из roadmap.json сильнее goal: `done` в файле не может быть
  воскрешён как `in_progress` из `goal.items`;
- `goal.items` не добавляет элементов, которых нет в roadmap;
- `goal.stage`, указывающий на уже завершённый item, игнорируется;
- архивная фича остаётся видимой как done, потому что `readRoadmapMerged`
  сливает `docs/roadmap-finished.json`.

Виджет перечитывает roadmap каждые 2 секунды (`REFRESH_MS`) и немедленно
после действия. Это покрывает все способы завершения: merge-worktree, ручной
mark-done, правку файла другим процессом. `session.goal` больше не является
единственным триггером обновления.

## Действия

| Действие | Где | Что делает |
|----------|-----|------------|
| `✓ done` | на каждом активном item | `markFeatureDone` → статус `done` в `docs/roadmap.json` → `archiveTerminalFeatures` (перенос в `docs/roadmap-finished.json` и backlog-файла в `finished/`) |
| `✕ hide` | на каждом активном item | убирает строку только из текущего вида; roadmap не трогает |
| `▸ ✓ done N` | заголовок done-блока | разворачивает/сворачивает завершённые items |

`✓ done` спрашивает подтверждение (`DialogConfirm`), потому что это запись в
roadmap и перенос backlog-файла. `✕ hide` — обратимое локальное действие:
скрытые id живут в сигнале компонента и исчезают при перемонтировании.

Collapse-контрол остался только у done-блока (`▸/▾`) и визуально отделён от
per-item действий (зелёный `✓ done` / приглушённый `✕ hide`).

## Гарантии

- Завершённая фича уходит из `active` в `✓ done N` в том же тике, что и
  перечитывание файла.
- Устаревший `session.goal` не может показать done-фичу активной.
- Mark-done пишет через тот же путь, что и завершённый worktree, а не в
  локальный сигнал.

## Тесты

`packages/opencode/test/nocowboy/roadmap-checklist.test.ts`:

- партиционирование active/done и счётчик свёрнутого блока;
- overlay: stage поднимает planned до in_progress, но не воскрешает done и не
  добавляет неизвестные id;
- `✕ hide` убирает строку, не меняя прогресс;
- mark-done пишет в `docs/roadmap.json` и архивирует в
  `docs/roadmap-finished.json`;
- повторное чтение после завершения не залипает на старом goal-payload.

```bash
cd packages/opencode
bun test ./test/nocowboy/roadmap-checklist.test.ts
bun run typecheck
```
