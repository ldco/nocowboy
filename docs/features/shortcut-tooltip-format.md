# Шорткаты в тултипах: единый форматтер вместо `[object Object]`

> Код: `src/nocowboy/util/shortcut-format.ts`,
> `src/nocowboy/components/hover-tip.tsx`,
> `src/cli/cmd/tui/keymap.tsx`.

## Проблема

`HoverTipView` склеивал подсказку и шорткат шаблонной строкой
`${hint} (${shortcut})`. Prop объявлен как `string`, но keymap отдаёт
`binding.sequence` — массив объектов `KeySequencePart`, а не текст. Шаблонная
интерполяция вызывала `String(value)` и печатала `[object Object]`. Вторая
поломка — ширина тултипа считалась от неверной строки, поэтому буквы
раскладывались по отдельным клеткам.

## Что делает

`formatShortcut(value: unknown): string` — единственная точка превращения
keymap-значения в читаемый текст. Принимает строку, массив частей
`KeySequencePart`, binding (`{ key }` / `{ sequence }`) и stroke
(`{ ctrl: true, key: "v" }`).

- простая клавиша: `v` → `V`;
- комбинация: `ctrl+v` / `{ ctrl: true, key: "v" }` → `Ctrl+V`;
- спецклавиши: `escape` → `Esc`, `space` → `Пробел`, `enter` → `Enter`,
  `pageup` → `PgUp`, стрелки → `←/→/↑/↓`;
- leader-последовательность: `ctrl+x n` → `Ctrl+X N`;
- `undefined`, `null`, пустой или неизвестный объект → `""`, никогда
  `[object Object]` / `undefined`.

Технические имена (`Ctrl`, `Alt`, `Esc`) не переводятся; описательные слова
берутся из TUI-языка (`Пробел`).

## Где применён

- `useCommandShortcut` в `keymap.tsx` форматирует результат
  `formatKeySequence` через `formatShortcut`, поэтому тултипы бара, footer-хинты
  модалок, `[esc]`, `[ctrl+p]`, подсказки сайдбара и tips-view получают строку.
- `formatKeyBindings` собирает несколько биндингов через тот же форматтер
  (command palette, footer'ы `DialogSelect`).
- `api.keys.formatSequence` / `api.keys.formatBindings` плагинов идут через те же
  обёртки (which-key, плагинные хинты).
- `HoverTipView` оставляет prop `shortcut?: string`, но в рантайме проверяет
  `typeof value === "string"`: объект или `undefined` рендерят подсказку без
  скобок. Строка дополнительно нормализуется `formatShortcut`.
- Ширина тултипа считается `Bun.stringWidth(label()) + 4` от итоговой строки;
  `onSizeChange` пересчитывает anchor при ресайзе, текст рендерится
  `wrapMode="none" truncate` одной непрерывной строкой.

## Проверка

```bash
bun run --cwd packages/opencode typecheck
cd packages/opencode && bun test test/nocowboy/hover-tip.test.tsx test/nocowboy/shortcut-format.test.ts
```

- `shortcut-format.test.ts` — простая клавиша, модификаторы, спецклавиши,
  строковые последовательности, реальный массив `sequence` из
  `@opentui/keymap` и защита от `[object Object]` / `undefined`;
- `hover-tip.test.tsx` — тултип показывает `Attach a file (Ctrl+V)`, объект в
  prop не печатается, метка занимает непрерывный ряд клеток.
