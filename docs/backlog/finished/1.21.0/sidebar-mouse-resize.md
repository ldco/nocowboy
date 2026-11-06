# Сайдбар: ресайз мышью в одну сторону (только расширение)

## Контекст

Ширина сайдбара захардкожена в двух местах и меняется только хоткеем Ctrl+X b:

- `routes/session/sidebar.tsx` — корневой `box` с `width={42}`;
- `routes/session/index.tsx` — `contentWidth = dimensions().width - (visible ? 42 : 0) - 4`;
- `session.sidebar.toggle` (~766) переключает `kv.signal("sidebar")` и
  `sidebarOpen()`; `sidebarVisible()` учитывает `wide()` (ширина терминала
  > 120), в узком режиме сайдбар рисуется overlay'ем (`position="absolute"`).

Интерактивного изменения ширины нет. Нужен divider между сайдбаром и основным
полотном, который тянется мышью, но НЕ даёт сайдбару стать уже базовой ширины.

## Что делает

- Сигналы `sidebarWidth` (initial `DEFAULT_WIDTH = 42`) и `dragging`.
- Вертикальный divider шириной 1 колонка (`│`) между сайдбаром и main-панелью:
  `onMouseDown` стартует drag, `onMouseMove` считает новую ширину,
  `onMouseUp`/mouse-out завершает. При drag — акцентная подсветка divider.
- Клампинг строго в одну сторону:
  `Math.max(DEFAULT_WIDTH, Math.min(MAX_WIDTH, x))`, где `x` — позиция
  указателя в колонках; `MAX_WIDTH` (например 80) дополнительно ограничен
  шириной терминала, чтобы main-панель не схлопнулась.
- `width={sidebarWidth()}` в сайдбаре и `contentWidth` в `index.tsx` считают
  реальную ширину, а не константу 42.
- Совместимость с Ctrl+X b: при скрытии сайдбара ширина сохраняется, при
  показе — восстанавливается; в overlay-режиме (`!wide()`) ресайз выключен,
  ширина прежняя.
- `sidebarWidth` живёт в контексте/`kv`, чтобы переживать переключение сессий;
  в `localStorage`/kv пишется только по завершении drag, не на каждый mousemove.

## Точки кода

- `packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/sidebar.tsx`
  — `width={42}` (~980), корневой контейнер табов.
- `packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/index.tsx`
  — `dimensions`/`wide()` (~286–301), `contentWidth` (~310),
  `session.sidebar.toggle` (~766), рендер `Sidebar` (~1491–1509).
- `packages/opencode/src/nocowboy/cli/cmd/tui/context/sidebar-state.ts`
  — глобальное состояние видимости сайдбара.
- `packages/opencode/src/cli/cmd/tui/config/keybind.ts` —
  `command_list`/`session.sidebar.toggle` (не менять поведение).
- Тесты: `packages/opencode/test/nocowboy/cli/cmd/tui/`,
  `packages/opencode/test/nocowboy/hover-tip.test.tsx` (образец `testRender`
  и `mockMouse`).

## AC

- Drag divider'а вправо расширяет сайдбар до `MAX_WIDTH` и не дальше; влево
  ширина клампится на `DEFAULT_WIDTH` и сайдбар никогда не становится уже базы.
- Divider видим, шириной 1 колонка, ловит мышь; во время drag имеет отличный
  акцентный вид.
- Ctrl+X b скрывает и показывает сайдбар с сохранённой шириной; навигационные
  биндинги и `command_list` не регрессируют.
- В узком терминале (`wide() === false`) overlay-сайдбар работает как раньше,
  ресайз не активен.
- `contentWidth` совпадает с фактической шириной main-панели (нет зазора или
  наложения на divider).
- `bun run --cwd packages/opencode typecheck` и
  `bun test test/nocowboy/cli/cmd/tui` — зелёные; drag проверен в `bun dev`.

**Priority:** P2 (UX, не блокирует работу)
