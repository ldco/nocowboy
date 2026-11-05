# Тултипы: шорткаты форматируются, а не печатаются как [object Object]

## Контекст

Тултип кнопки вставки показывает битую строку
`Вставить из буфера — изображение или текст ([ o b j e c t   s p a c e   o b j e c t ])`
вместо `Вставить из буфера — изображение или текст (Ctrl+V)`.

`HoverTipView` склеивает подсказку и шорткат шаблонной строкой
(`components/hover-tip.tsx`, ~55): `${props.hint} (${props.shortcut})`. Prop
объявлен как `shortcut?: string`, но в рантайме приходит не строка: шаблонная
интерполяция вызывает `String(value)` и даёт `[object Object]`. Дополнительный
дефект — рендер этого текста идёт с межбуквенными промежутками (каждая буква в
своей клетке), то есть ширина/позиция тултипа считается неверно.

Источник значения — `useCommandShortcut(command)` в
`src/cli/cmd/tui/keymap.tsx` (~154): он берёт
`getCommandBindings(...).get(command)?.[0]?.sequence` и передаёт в
`formatKeySequence`. Типы `@opentui/keymap` обещают строку, но фактический тип
`sequence` в установленной версии нужно подтвердить воспроизведением — это и
есть первый шаг фикса.

Все кнопки бара передают `shortcut={shortcut()}` в один и тот же компонент:
`paste-button.tsx`, `attach-button.tsx`, `prompt-actions.tsx` (reset/submit),
`icon-button.tsx` — поэтому дефект общий, а не локальный для paste.

## Что делает

- Единый форматтер шорткатов (`formatShortcut`), который принимает binding/
  sequence/строку и всегда возвращает человекочитаемую строку:
  - простая клавиша `v` → `V`;
  - модификаторы `ctrl+v` / `{ctrl:true,key:"v"}` → `Ctrl+V`;
  - спецклавиши `escape` → `Esc`, `space` → `Пробел`, `enter` → `Enter`;
  - macOS — `⌘` (или оставить текстовый `Ctrl`, чтобы TUI не зависел от ОС);
  - `undefined`, `null`, объект без известной формы → пустая строка, никогда
    `[object Object]`.
- `HoverTipView` больше не строкифицирует произвольные значения: prop —
  `shortcut?: string`, в рантайме guard `typeof value === "string"`, иначе
  подсказка рендерится без скобок (образец — `safeText` в
  `src/cli/cmd/tui/ui/dialog-select-text.ts`, где та же болезнь уже вылечена
  для палитры: `String(undefined)`/`[object Object]` больше не печатаются).
- Аудит всех мест, где шорткат попадает в текст: tooltips бара, command
  palette, footer-хинты модалок, `[esc]`, `[ctrl+p]`, `alt+←/→`, подсказки
  сайдбара. Все — через форматтер, ни одного `${binding}` в шаблонах.
- Межбуквенный интервал: проверить `label()`/`contentWidth`/`tipWidth` и
  `anchor` тултипа — `Bun.stringWidth` должен считаться от итоговой строки,
  ширина пересчитываться при ресайзе; текст — `wrapMode="none" truncate` без
  дробления на клетки.
- Типобезопасность: тип для текста шортката (branded string) + runtime guard +
  тест, который падает, если в tooltip передать объект.
- Локализация: описательный текст по-русски через `p()`, имена клавиш
  `Ctrl/Alt/Esc` остаются техническими.

## Точки кода

- `packages/opencode/src/nocowboy/components/hover-tip.tsx` — склейка
  `hint + shortcut`, `label()`, `contentWidth()`, `tipWidth()`.
- `packages/opencode/src/nocowboy/components/paste-button.tsx`,
  `attach-button.tsx`, `prompt-actions.tsx`, `icon-button.tsx` — все вызовы
  `HoverTip`/`useCommandShortcut`.
- `packages/opencode/src/cli/cmd/tui/keymap.tsx` — `useCommandShortcut`,
  `formatKeySequence`, `formatKeyBindings`.
- `packages/opencode/src/cli/cmd/tui/ui/dialog-select-text.ts` — `safeText` как
  образец guard'а.
- `packages/opencode/src/cli/cmd/tui/context/i18n-catalog.ts` — `2274`
  (`Paste from the clipboard — image or text`) и соседние подсказки.
- `packages/opencode/test/nocowboy/hover-tip.test.tsx` — существующий
  headless-тест тултипа (`testRender`, `mockMouse`).

## AC

- Тултип paste показывает `Вставить из буфера — изображение или текст (Ctrl+V)`;
  ни в одном тултипе/хинте нет `[object Object]` и `undefined`.
- Строка тултипа непрерывная — без пробелов между буквами.
- `formatShortcut` покрыт юнит-тестами: простая клавиша, комбинация
  модификаторов, спецклавиши, `undefined`/объект.
- Объект, переданный в `shortcut`-prop, не печатается (runtime guard + тест).
- Аудит подтверждает: все места рендера шорткатов идут через форматтер.
- `bun run --cwd packages/opencode typecheck`,
  `bun test test/nocowboy/hover-tip.test.tsx` и смежные TUI-тесты — зелёные.

**Priority:** P1 (видимый дефект UI)
