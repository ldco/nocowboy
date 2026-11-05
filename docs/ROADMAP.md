# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.9.0 — TUI feature layer, scale and autonomy — variant-A feature assembly, direct config editor, Changed tab and command/skill catalog, perf gate, multi-instance RSS budget, scheduled runs, reliable tool-calling for Chinese models, SQLite vector store

- ⬜ Мульти-инстанс: максимум проектов на одном лэптопе без фриза
  > Задача-цель: запускать как можно больше проектов/сессий NoCowboy на одном лэптопе без
  > зависания. Сейчас лэптоп фризится. Причина составная: высокий RSS на процесс + N×MCP-процессов
  > + несколько отдельных TUI-процессов.
  >
  > Это критический путь — память/конкурентность сейчас важнее косметики.
  >
  > ## Что делает
  > - Жёсткий memory budget на сессию/инстанс (потолок RSS, отдача weak с превышением — как budget on_exceed).
  > - Продвигать одну серверную инстанцию + много сессий (`nocowboy serve`/`attach`/`web`),
  >   а не N отдельных TUI-процессов на проект.
  > - MCP минимизирован до 1–2 (см. `mcp-minimize.md`); shared MCP уже есть — держать один набор.
  > - Индексация/фоновые worker'ы не блокируют event loop и уступают память в idle.
  > - Метрика: N одновременных сессий при пиковом RSS < порога; замер в `perf-gate.md`.
  >
  > ## Точки кода
  > - `packages/opencode/src/server/` — серверная инстанция (много сессий).
  > - `packages/opencode/src/nocowboy/session-metrics.ts`, `budget.ts` — замер/потолки.
  > - `packages/opencode/src/indexing-worker.ts` — фоновый worker (память/блокировка).
  > - `packages/opencode/src/nocowboy/mcp/proxy-standalone.mjs` — shared MCP.
  >
  > ## AC
  > - N сессий (цель: 5–10) работают одновременно на целевом лэптопе без фриза.
  > - Пик суммарного RSS укладывается в бюджет (порог задаётся baseline в perf-gate).
  > - Вторая сессия не поднимает второй набор MCP (shared), не удваивает память пустыми процессами.
  >
  > Source: docs/backlog/working/1.9.0/multi-instance-low-rss.md
  > Audit #2 FAILED — re-opened for a fix: FAIL settings-config-ux, multi-instance-low-rss
  >     ✅ file packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/sidebar.tsx
  >     ✅ file packages/opencode/src/cli/cmd/tui/renderer.ts
  >     ✅ test packages/opencode/test/cli/tui/headless-render.test.tsx
  >     ✅ file docs/features/tui-assembly.md
  >   📌 A
  >
  > Verify directive updated 2026-11-06: daemon/daemon.ts was intentionally removed in 30c48ca048 (ADR-009: one embedded worker per process); the RSS ceiling this feature promises is now proven by memory-budget.test.ts against nocowboy/budget.ts.
  `verify:file docs/features/multi-instance-low-rss.md`
  `verify:file packages/opencode/src/nocowboy/budget.ts`
  `verify:test packages/opencode/test/nocowboy/multi-instance-rss.test.ts`

---

## v1.10.0 — Product-quality TUI pass — model/agent configuration hierarchy with real selectors, readable permissions, complete RU/EN localization, and independent resumable indexing memory budget

- ⬜ Settings — model/agent hierarchy, real selectors, responsive permissions
  > Settings теперь объясняет наследование моделей и не заставляет вводить provider/model вручную.
  >
  > ## Что делает
  > - Иерархия: Providers → Default models (model, small_model) → Agents (default_agent, agent.<name>.model).
  > - Agent row показывает `inherits: <model>`, если явного override нет; смена глобального default не переписывает явные agent-модели.
  > - DialogSettingsModel: только модели настроенных провайдеров, поиск, provider/context/price, `inherit/automatic`, запись через config.update.
  > - DialogSettingsAgent: primary-агенты с описанием роли и automatic.
  > - Permissions: двухколоночный responsive layout, ellipsis вместо mid-word wrap, selector allow/ask/deny/default, keyboard ↑/↓/Enter/Esc.
  > - Сохранение permission-правил сохраняет per-pattern rules и scalar shorthand.
  > Audit #2 FAILED — re-opened for a fix: FAIL settings-config-ux, multi-instance-low-rss
  >     ✅ file packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/sidebar.tsx
  >     ✅ file packages/opencode/src/cli/cmd/tui/renderer.ts
  >     ✅ test packages/opencode/test/cli/tui/headless-render.test.tsx
  >     ✅ file docs/features/tui-assembly.md
  >   📌 A
  >
  > Verify directive updated 2026-11-06: tui-comprehensive.test.ts was deleted in 30c48ca048 (v1.18.1 TUI refactor); the settings editor contract now lives in tui-structure.test.ts (B4).
  `verify:file docs/features/settings-config-editor.md`
  `verify:test packages/opencode/test/nocowboy/settings-config-model.test.ts`
  `verify:test packages/opencode/test/cli/tui/tui-structure.test.ts`

---

## v1.21.0 — Imported from the backlog

- 🔵 Тултипы: шорткаты форматируются, а не печатаются как [object Object]
  > ## Контекст
  >
  > Тултип кнопки вставки показывает битую строку
  > `Вставить из буфера — изображение или текст ([ o b j e c t   s p a c e   o b j e c t ])`
  > вместо `Вставить из буфера — изображение или текст (Ctrl+V)`.
  >
  > `HoverTipView` склеивает подсказку и шорткат шаблонной строкой
  > (`components/hover-tip.tsx`, ~55): `${props.hint} (${props.shortcut})`. Prop
  > объявлен как `shortcut?: string`, но в рантайме приходит не строка: шаблонная
  > интерполяция вызывает `String(value)` и даёт `[object Object]`. Дополнительный
  > дефект — рендер этого текста идёт с межбуквенными промежутками (каждая буква в
  > своей клетке), то есть ширина/позиция тултипа считается неверно.
  >
  > Источник значения — `useCommandShortcut(command)` в
  > `src/cli/cmd/tui/keymap.tsx` (~154): он берёт
  > `getCommandBindings(...).get(command)?.[0]?.sequence` и передаёт в
  > `formatKeySequence`. Типы `@opentui/keymap` обещают строку, но фактический тип
  > `sequence` в установленной версии нужно подтвердить воспроизведением — это и
  > есть первый шаг фикса.
  >
  > Все кнопки бара передают `shortcut={shortcut()}` в один и тот же компонент:
  > `paste-button.tsx`, `attach-button.tsx`, `prompt-actions.tsx` (reset/submit),
  > `icon-button.tsx` — поэтому дефект общий, а не локальный для paste.
  >
  > ## Что делает
  >
  > - Единый форматтер шорткатов (`formatShortcut`), который принимает binding/
  >   sequence/строку и всегда возвращает человекочитаемую строку:
  >   - простая клавиша `v` → `V`;
  >   - модификаторы `ctrl+v` / `{ctrl:true,key:"v"}` → `Ctrl+V`;
  >   - спецклавиши `escape` → `Esc`, `space` → `Пробел`, `enter` → `Enter`;
  >   - macOS — `⌘` (или оставить текстовый `Ctrl`, чтобы TUI не зависел от ОС);
  >   - `undefined`, `null`, объект без известной формы → пустая строка, никогда
  >     `[object Object]`.
  > - `HoverTipView` больше не строкифицирует произвольные значения: prop —
  >   `shortcut?: string`, в рантайме guard `typeof value === "string"`, иначе
  >   подсказка рендерится без скобок (образец — `safeText` в
  >   `src/cli/cmd/tui/ui/dialog-select-text.ts`, где та же болезнь уже вылечена
  >   для палитры: `String(undefined)`/`[object Object]` больше не печатаются).
  > - Аудит всех мест, где шорткат попадает в текст: tooltips бара, command
  >   palette, footer-хинты модалок, `[esc]`, `[ctrl+p]`, `alt+←/→`, подсказки
  >   сайдбара. Все — через форматтер, ни одного `${binding}` в шаблонах.
  > - Межбуквенный интервал: проверить `label()`/`contentWidth`/`tipWidth` и
  >   `anchor` тултипа — `Bun.stringWidth` должен считаться от итоговой строки,
  >   ширина пересчитываться при ресайзе; текст — `wrapMode="none" truncate` без
  >   дробления на клетки.
  > - Типобезопасность: тип для текста шортката (branded string) + runtime guard +
  >   тест, который падает, если в tooltip передать объект.
  > - Локализация: описательный текст по-русски через `p()`, имена клавиш
  >   `Ctrl/Alt/Esc` остаются техническими.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/components/hover-tip.tsx` — склейка
  >   `hint + shortcut`, `label()`, `contentWidth()`, `tipWidth()`.
  > - `packages/opencode/src/nocowboy/components/paste-button.tsx`,
  >   `attach-button.tsx`, `prompt-actions.tsx`, `icon-button.tsx` — все вызовы
  >   `HoverTip`/`useCommandShortcut`.
  > - `packages/opencode/src/cli/cmd/tui/keymap.tsx` — `useCommandShortcut`,
  >   `formatKeySequence`, `formatKeyBindings`.
  > - `packages/opencode/src/cli/cmd/tui/ui/dialog-select-text.ts` — `safeText` как
  >   образец guard'а.
  > - `packages/opencode/src/cli/cmd/tui/context/i18n-catalog.ts` — `2274`
  >   (`Paste from the clipboard — image or text`) и соседние подсказки.
  > - `packages/opencode/test/nocowboy/hover-tip.test.tsx` — существующий
  >   headless-тест тултипа (`testRender`, `mockMouse`).
  >
  > ## AC
  >
  > - Тултип paste показывает `Вставить из буфера — изображение или текст (Ctrl+V)`;
  >   ни в одном тултипе/хинте нет `[object Object]` и `undefined`.
  > - Строка тултипа непрерывная — без пробелов между буквами.
  > - `formatShortcut` покрыт юнит-тестами: простая клавиша, комбинация
  >   модификаторов, спецклавиши, `undefined`/объект.
  > - Объект, переданный в `shortcut`-prop, не печатается (runtime guard + тест).
  > - Аудит подтверждает: все места рендера шорткатов идут через форматтер.
  > - `bun run --cwd packages/opencode typecheck`,
  >   `bun test test/nocowboy/hover-tip.test.tsx` и смежные TUI-тесты — зелёные.
  >
  > **Priority:** P1 (видимый дефект UI)
  >
  > Source: docs/backlog/working/1.21.0/shortcut-tooltip-format.md
  `verify:file packages/opencode/src/nocowboy/util/shortcut-format.ts`
  `verify:test packages/opencode/test/nocowboy/shortcut-format.test.ts`
  `verify:test packages/opencode/test/nocowboy/hover-tip.test.tsx`
  `verify:file docs/features/shortcut-tooltip-format.md`
- 🔵 Сайдбар: ресайз мышью в одну сторону (только расширение)
  > ## Контекст
  >
  > Ширина сайдбара захардкожена в двух местах и меняется только хоткеем Ctrl+X b:
  >
  > - `routes/session/sidebar.tsx` — корневой `box` с `width={42}`;
  > - `routes/session/index.tsx` — `contentWidth = dimensions().width - (visible ? 42 : 0) - 4`;
  > - `session.sidebar.toggle` (~766) переключает `kv.signal("sidebar")` и
  >   `sidebarOpen()`; `sidebarVisible()` учитывает `wide()` (ширина терминала
  >   > 120), в узком режиме сайдбар рисуется overlay'ем (`position="absolute"`).
  >
  > Интерактивного изменения ширины нет. Нужен divider между сайдбаром и основным
  > полотном, который тянется мышью, но НЕ даёт сайдбару стать уже базовой ширины.
  >
  > ## Что делает
  >
  > - Сигналы `sidebarWidth` (initial `DEFAULT_WIDTH = 42`) и `dragging`.
  > - Вертикальный divider шириной 1 колонка (`│`) между сайдбаром и main-панелью:
  >   `onMouseDown` стартует drag, `onMouseMove` считает новую ширину,
  >   `onMouseUp`/mouse-out завершает. При drag — акцентная подсветка divider.
  > - Клампинг строго в одну сторону:
  >   `Math.max(DEFAULT_WIDTH, Math.min(MAX_WIDTH, x))`, где `x` — позиция
  >   указателя в колонках; `MAX_WIDTH` (например 80) дополнительно ограничен
  >   шириной терминала, чтобы main-панель не схлопнулась.
  > - `width={sidebarWidth()}` в сайдбаре и `contentWidth` в `index.tsx` считают
  >   реальную ширину, а не константу 42.
  > - Совместимость с Ctrl+X b: при скрытии сайдбара ширина сохраняется, при
  >   показе — восстанавливается; в overlay-режиме (`!wide()`) ресайз выключен,
  >   ширина прежняя.
  > - `sidebarWidth` живёт в контексте/`kv`, чтобы переживать переключение сессий;
  >   в `localStorage`/kv пишется только по завершении drag, не на каждый mousemove.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/sidebar.tsx`
  >   — `width={42}` (~980), корневой контейнер табов.
  > - `packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/index.tsx`
  >   — `dimensions`/`wide()` (~286–301), `contentWidth` (~310),
  >   `session.sidebar.toggle` (~766), рендер `Sidebar` (~1491–1509).
  > - `packages/opencode/src/nocowboy/cli/cmd/tui/context/sidebar-state.ts`
  >   — глобальное состояние видимости сайдбара.
  > - `packages/opencode/src/cli/cmd/tui/config/keybind.ts` —
  >   `command_list`/`session.sidebar.toggle` (не менять поведение).
  > - Тесты: `packages/opencode/test/nocowboy/cli/cmd/tui/`,
  >   `packages/opencode/test/nocowboy/hover-tip.test.tsx` (образец `testRender`
  >   и `mockMouse`).
  >
  > ## AC
  >
  > - Drag divider'а вправо расширяет сайдбар до `MAX_WIDTH` и не дальше; влево
  >   ширина клампится на `DEFAULT_WIDTH` и сайдбар никогда не становится уже базы.
  > - Divider видим, шириной 1 колонка, ловит мышь; во время drag имеет отличный
  >   акцентный вид.
  > - Ctrl+X b скрывает и показывает сайдбар с сохранённой шириной; навигационные
  >   биндинги и `command_list` не регрессируют.
  > - В узком терминале (`wide() === false`) overlay-сайдбар работает как раньше,
  >   ресайз не активен.
  > - `contentWidth` совпадает с фактической шириной main-панели (нет зазора или
  >   наложения на divider).
  > - `bun run --cwd packages/opencode typecheck` и
  >   `bun test test/nocowboy/cli/cmd/tui` — зелёные; drag проверен в `bun dev`.
  >
  > **Priority:** P2 (UX, не блокирует работу)
  >
  > Source: docs/backlog/working/1.21.0/sidebar-mouse-resize.md
  `verify:file packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/sidebar.tsx`
  `verify:file packages/opencode/src/nocowboy/cli/cmd/tui/context/sidebar-state.tsx`
  `verify:test packages/opencode/test/nocowboy/cli/cmd/tui/sidebar-resize.test.tsx`
  `verify:file docs/features/sidebar-mouse-resize.md`
- 🔵 Системная информационная строка: постоянный ряд статуса внизу
  > ## Контекст
  >
  > Сейчас сообщения системного уровня и подсказки действий делят одну строку с
  > токен-статистикой. В `component/prompt/index.tsx` нижний ряд собран так:
  >
  > - внешний `box flexDirection="row"`: слева растущая ячейка, справа группа
  >   `usage` / `agent.cycle` / `ctrl+p команды`;
  > - внутри левой ячейки ветка `working()` рисует spinner + «Думаю…» + stall-текст
  >   («Провайдер перестал отвечать — прерывание через Nс» / retry) и `esc прервать`
  >   в одном `box flexDirection="row" justifyContent="space-between"`;
  > - у ряда нет фиксированной высоты, stall-текст — обычный `text` с переносом по
  >   умолчанию, а `esc`-хинт — соседний `text` без `flexShrink={0}`.
  >
  > Поэтому длинное системное сообщение в узком терминале переносит текст,
  > увеличивает высоту подвала и сдвигает весь интерфейс; когда сообщение исчезает
  > (ветка `working()` сменяется на `props.hint`), высота возвращается — это и есть
  > UI jump / cumulative layout shift.
  >
  > ## Уточнение фактов (скриншотная формулировка неточна)
  >
  > Формулировка «сообщение вставлено в строку токенов» неточна: это ОДИН внешний
  > ряд, но stall-сообщение живёт в левой ячейке, а usage — в правой группе того же
  > ряда. «esc уходит в wrap» — тоже неточно: `esc` не переносится как отдельная
  > строка, он сжимается и выталкивается вправо, потому что у него нет
  > `flexShrink={0}`, а контейнер — `justifyContent="space-between"`. Реальная
  > причина нестабильности: у ряда нет постоянной высоты и нет truncation у
  > системного текста. Требование «always render» из тикета остаётся в силе —
  > именно оно фиксирует высоту.
  >
  > ## Что делает
  >
  > - Новый постоянный ряд «Система:» в нижнем chrome, между строкой модели и
  >   строкой токенов. Высота ровно 1 строка, `flexShrink={0}`, присутствует в
  >   layout ВСЕГДА.
  > - В idle ряд рендерится пустой строкой (пробел/padding), а не исчезает: высота
  >   нижнего блока постоянна, layout shift невозможен.
  > - В ряд переезжают системные сообщения: «Думаю…»/working, stall-сообщение с
  >   секундами до прерывания, retry-сообщение, worktree/audit/merging статусы,
  >   `esc прервать`.
  > - Текст системного сообщения — `wrapMode="none"` + `truncate` с «…»; подсказка
  >   `esc прервать` — `flexShrink={0}`, выровнена вправо (space-between), не
  >   тонет в тексте.
  > - Строка токенов (`139.8K (13%)` / `ctrl+p команды`) остаётся отдельным чистым
  >   рядом и не смешивается с системными сообщениями.
  > - Локализация: лейбл «Система:» и динамические сообщения — по-русски через
  >   существующие ключи i18n.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/index.tsx` —
  >   внешний нижний ряд (~1922), ветка `working()` со stall/retry/esc (~1932–2102),
  >   `Match when={true}` с `props.hint` (~2104), правая группа usage/agent/commands
  >   (~2110–2145), memo `usage` (~418).
  > - `packages/opencode/src/cli/cmd/tui/context/i18n-catalog.ts` — ключи
  >   `status.thinking`, `status.stallFirstEvent`, `status.stallBetweenEvents`,
  >   `status.stallAborting`, `status.interrupt`, `status.interruptAgain`,
  >   `dialog.commandsHint`.
  > - Тесты: `packages/opencode/test/nocowboy/hover-tip.test.tsx` — образец
  >   headless-рендера `testRender`; тесты TUI лежат в
  >   `packages/opencode/test/nocowboy/cli/cmd/tui/`.
  >
  > ## AC
  >
  > - Ряд системных сообщений присутствует в layout всегда: при idle кадр содержит
  >   пустую зарезервированную строку, нижняя граница окна не смещается при
  >   появлении/исчезновении сообщения.
  > - Stall-сообщение, retry, «Думаю…» и `esc прервать` рендерятся в новом ряду, а
  >   не в строке `139.8K (13%) · ctrl+p команды`.
  > - Длинное сообщение обрезается с «…» и не переносится на вторую строку;
  >   `esc прервать` остаётся видимым и right-aligned.
  > - Headless-тест: высота нижнего блока одинакова в idle и при активном
  >   сообщении; сообщение присутствует целиком или обрезано, но `esc` не исчез и
  >   не перенёсся.
  > - `bun run --cwd packages/opencode typecheck` и
  >   `bun test test/nocowboy/cli/cmd/tui` — зелёные.
  >
  > **Priority:** P1 (UI stability, видимый дефект)
  >
  > Source: docs/backlog/working/1.21.0/system-information-row.md
  `verify:file packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/index.tsx`
  `verify:test packages/opencode/test/nocowboy/cli/cmd/tui/system-information-row.test.tsx`
  `verify:file docs/features/system-information-row.md`

---
