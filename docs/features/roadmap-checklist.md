# Roadmap-вкладка в sidebar

> Спека: [docs/backlog/working/1.9.0/roadmap-checklist.md](../backlog/working/1.9.0/roadmap-checklist.md).
> Виджет: `packages/opencode/src/nocowboy/plugins/sidebar-roadmap.tsx`.

## Проблема

Секция `Roadmap` жила внутри вкладки `Info` и страдала тремя дефектами:

1. **Pending-элементы исчезали.** Модель оставляла в `active` только
   `planned`/`in_progress`, а `blocked` (и любой незнакомый статус) молча
   выбрасывала. Заголовок считал `doneTotal/total` по всему merged-roadmap и
   показывал `249/269`, а список — только свёрнутый `✓ done 249`. Те 20
   заблокированных/незавершённых задач не рендерились нигде.
2. **Действия пересекались.** Заголовок, `TodoItem` и две текстовые кнопки
   лежали в одной строке без фиксированной ширины: длинное название
   наезжало на `✓ done`/`✕ hide`.
3. **Hide был необратимым и применялся к активной работе.** Скрытая строка
   исчезала из текущего вида без способа вернуть её; хуже того, hide мог
   убрать pending-элемент.

## Модель

Виджет разделён на три слоя, чтобы правила можно было тестировать без TUI:

| Слой | Файл | Ответственность |
|------|------|-----------------|
| Чистая модель | `nocowboy/plugins/roadmap-checklist-model.ts` | партиционирование, overlay, скрытие |
| Файловый край | `nocowboy/plugins/roadmap-checklist-source.ts` | `readRoadmapMerged`, `markFeatureDone` |
| Виджет | `nocowboy/plugins/sidebar-roadmap.tsx` | рендер, подтверждение, polling |

`buildChecklist(features, overlay, hidden)` даёт:

- `active` — реальная работа впереди: `planned`, `in_progress`, `pending`
  и **любой неизвестный статус**. Принцип: не-terminal фича никогда не
  исчезает молча;
- `blocked` — статус `blocked`. Это pending-работа с блокером, но **не
  активная**: прогон не может её взять, пока блокер не снят. Рендерится в
  отдельной секции `Blocked · N` и не попадает в `Up next`;
- `done` — статус ровно `done` (с учётом legacy-алиасов), свёрнут в
  `Completed N`;
- `doneCount` / `doneTotal` — видимые и все завершённые;
- `hiddenDone` — завершённые, убранные из вида кнопкой `[✕]`;
- `progress` / `percent` — `doneTotal/total` и процент для прогресс-бара;
- `stage` — текущая стадия, только если она указывает на активный item.

`blocked` рендерится со значком `⊘` в собственной секции `Blocked · N` и
никогда не смешивается с `active`. У blocked-строки нет действия `[✓]`:
отметить заблокированную задачу выполненной нельзя, пока блокер не снят в
`docs/roadmap.json`. `abandoned`/`removed`/`cancelled` — терминальные без
`done`; они не рендерятся, но входят в `total` (как и раньше).

`hidden` применяется **только** к завершённым строкам. Скрыть pending-элемент
нельзя: это и был механизм, которым «пропадали» задачи.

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
- `goal.stage`, указывающий на `blocked`, не делает его активным;
- архивная фича остаётся видимой как done, потому что `readRoadmapMerged`
  сливает `docs/roadmap-finished.json`.

Виджет реактивен к файлу: `fs.watch` на `docs/` обновляет вид сразу после
записи или атомарного rename (десятки миллисекунд), а опрос каждые 2 секунды
(`REFRESH_MS`) остаётся fallback'ом для ФС, где watch недоступен или потерял
событие. Пока вкладка не видима, опрос приостановлен; при возврате выполняется
немедленный refresh. То же происходит сразу после действия `[✓]`.
`session.goal` больше не является единственным триггером обновления, и
перезапуск TUI для правки `docs/roadmap.json` не нужен.

## Навигация

`Roadmap` — отдельная вкладка sidebar, а не секция `Info`:

```
Info · Roadmap · Files · History · Templates · Settings
```

Tab bar переносится на две строки (`flexWrap="wrap"`), потому что шесть
подписей не помещаются в 38 колонок. `Info` больше не содержит чеклист.

Вкладка монтируется при первом открытии и дальше не размонтируется: при
переключении она получает `visible=false` (yoga `display: none`). Поэтому
скрытые строки и развёрнутый done-блок переживают переключение вкладок.
`TuiPluginRuntime.Slot` идёт в режиме `single_winner` с fallback-компонентом,
так что вкладка работает и без загруженного plugin runtime.

## Действия

| Действие | Где | Что делает |
|----------|-----|------------|
| `[✓]` | на каждом активном item (не на blocked) | `markFeatureDone` → статус `done` в `docs/roadmap.json` → `archiveTerminalFeatures` (перенос в `docs/roadmap-finished.json` и backlog-файла в `finished/`) |
| `[✕]` | на каждом завершённом item | убирает строку только из текущего вида; roadmap не трогает |
| `⇱ Show hidden (N)` | футер, когда что-то скрыто | возвращает все скрытые завершённые строки |
| `▸ Completed N` | заголовок done-блока | разворачивает/сворачивает завершённые items |

`[✓]` спрашивает подтверждение (`DialogConfirm`), потому что это запись в
roadmap и перенос backlog-файла. На время записи вместо кнопки показывается
`…`; после успеха — toast и немедленное перечитывание файла.

Легенда в футере (`[✓] done  [✕] hide`) и значки `○`/`▶`/`⊘`/`✓` заменяют
tooltips, которых в терминале нет.

## Раскладка

Каждая строка — flex-row с `justifyContent="space-between"`:

```
Up next · 2
○  Очень длинное название задачи…            [✓]
▶  Задача в работе                             [✓]

Blocked · 1
⊘  Turso — production SQLite…                  (без действия)
```

Слева — статус-глиф и название, обрезанное `Locale.truncate` до бюджета
колонки; справа — фиксированный `[✓]`/`[✕]` (`flexShrink={0}`). У blocked
строки правой колонки нет. Название никогда не заходит в колонку действий.
Наведение подсвечивает строку (`backgroundElement`).

## Гарантии

- Ни одна non-terminal фича не исчезает из списка: заголовок `249/269` и
  список всегда согласованы.
- `blocked` виден в секции `Blocked`, но никогда не считается активным.
- `stage` не маскирует blocked под `in_progress`.
- Скрытие не может убрать pending-элемент.
- Завершённая фича уходит из `active` в `Completed N` в том же тике, что и
  перечитывание файла.
- Устаревший `session.goal` не может показать done-фичу активной.
- Mark-done пишет через тот же путь, что и завершённый worktree, а не в
  локальный сигнал.
- Состояние вида (hidden, раскрытый done-блок) переживает переключение
  вкладок.

## Тесты

`packages/opencode/test/nocowboy/roadmap-checklist.test.ts`:

- партиционирование active/done;
- `blocked` попадает в `blocked`, неизвестный статус — в `active` (регрессия `249/269`);
- legacy `backlog` нормализуется в `planned`;
- overlay: stage поднимает planned до in_progress, но не воскрешает done, не
  добавляет неизвестные id и не перебивает blocked;
- `hidden` убирает только done, не меняя прогресс;
- mark-done пишет в `docs/roadmap.json` и архивирует в
  `docs/roadmap-finished.json`;
- повторное чтение после завершения не залипает на старом goal-payload.

`packages/opencode/test/cli/tui/roadmap-sidebar.test.tsx`:

- pending-элементы видны, blocked — в отдельной секции `Blocked`; done свёрнут;
- `[✕]` скрывает completed-строку, `Show hidden` возвращает её;
- длинное название обрезается и не выталкивает `[✓]` из строки;
- `Roadmap` — отдельная вкладка; hidden-состояние переживает переход
  Info → Roadmap;
- внешняя правка `docs/roadmap.json` появляется в уже смонтированной вкладке
  без перезапуска TUI.

```bash
cd packages/opencode
bun test ./test/nocowboy/roadmap-checklist.test.ts ./test/cli/tui/roadmap-sidebar.test.tsx
bun run typecheck
```
