# Портативные иконки и постоянные подсказки действий

> Код: `packages/opencode/src/nocowboy/icons.ts`,
> `packages/opencode/src/nocowboy/components/action-hint.tsx`,
> `packages/opencode/src/nocowboy/ui/action-registry.ts`.
> Настройка: `tui.json` → `"icons": "auto" | "nerd" | "unicode" | "ascii"`.

## Проблема

TUI использовал глифы Nerd Font из Private Use Area (`\uf023`, `\uf0c6`,
`\uf130`, `\uf386`, …). Любой терминал без точно такого патченного шрифта
рисовал вместо них квадрат или знак вопроса — прямо в панели действий, рядом
с кнопками. Это не косметика: сломанный глиф нельзя «прочитать», и
пользователь теряет функцию.

Отдельная проблема — открываемость. В GUI наведение мыши подсказывает
назначение кнопки, в TUI такого состояния нет. Иконка без подписи — загадка.

## Три уровня

| Уровень | Когда используется | Содержимое |
|---|---|---|
| `nerd` | **только** явная настройка `"icons": "nerd"` | Nerd Font PUA |
| `unicode` | `auto` + UTF-8 локаль + нормальный `TERM` | BMP-символы, без PUA и emoji |
| `ascii` | `auto` + `TERM=dumb`/пустой, локаль C/POSIX, native Windows console | чистый ASCII |

`auto` **никогда** не выбирает `nerd`: покрытие шрифта нельзя проверить из
терминала, а ошибка стоит ровно того бага, который этот модуль убирает.
Поэтому `auto` решает только между `unicode` и `ascii`, а всё неизвестное
трактует как `ascii`.

Правила ширины:

- навигационные и тулбарные ASCII-иконки имеют фиксированную форму из трёх
  колонок (`[i]`, `[R]`, `[C]`, `[L]`), поэтому fallback не перестраивает ряд;
- inline-индикаторы остаются в одну колонку (`v`, `x`, `+`, `~`, `-`, `o`);
- Unicode-уровень использует только широко поставляемые BMP-символы
  (`✓`, `▶`, `↻`, `⚙`, `ℹ`, `▤`, `⚑`, `⊠`), без emoji-presentation.
- вкладка Files использует `▤` (документ с линиями), а не `⊞`: квадрат с
  плюсом читался как «добавить» и не обозначал файл; `db` получил `▥`, чтобы
  глифы не дублировались.

## Цепочка fallback по группам

| Группа | Nerd | Unicode | ASCII |
|---|---|---|---|
| Навигация (info/roadmap/files/history/commands/settings) | `\uf05a` … | `ℹ ☰ ▤ ↻ ⟩ ⚙` | `[i] [R] [F] [H] [C] [S]` |
| Toggle YOLO | `\uf023` / `\uf09c` | `⊠` / `⊡` | `[L]` / `[U]` |
| Commit / backlog / roadmap | `\uf386` / `\uf56f` / `\uf11e` | `✓ ⇩ ⚑` | `[C] [I] [R]` |
| Attach / paste | `\uf0c6` / `\uf0ea` | `⊕ ❐` | `[+] [P]` |
| Reset / submit | `\uf0e2` / `\uf1d8` | `⟲ ▶` | `[X] [>]` |
| Voice | `\uf130` | `♫` | `[v]` |
| Stop | `\uf04d` | `■` | `[#]` |
| Статусы roadmap | `\uf00c` / `\uf054` / `!` / `\uf10c` | `✓ ▶ ! ○` | `v > ! o` |
| Сворачивание секций | `\uf078` / `\uf054` | `▼ ▶` | `v >` |
| Git-ветка в top bar | `\uf126` | `↳` | `[g]` |
| MCP / Nutausik статус | `\uf111` / `\uf00c` | `⊙ ✓ ✕` | `* v x` |

Один и тот же набор имён (`IconName`) обязан существовать во всех трёх
таблицах — это проверяет `test/nocowboy/icons.test.ts`. Поэтому fallback
тотальный: дырки «в этом уровне иконки нет» не бывает.

## Настройка

```jsonc
// tui.json или .nocowboy/tui.json
{
  "icons": "auto" // auto | nerd | unicode | ascii
}
```

- `auto` — рекомендуемый и безопасный default.
- `nerd` — включать только если патченный Nerd Font установлен в терминале.
- `unicode` — принудительно BMP-символы (например, `auto` ошибочно выбрал ASCII).
- `ascii` — максимальная совместимость: SSH, `tmux` без UTF-8, legacy console,
  терминалы с урезанным шрифтом.

Смена настройки применяется на лету: `configureIcons` пишет Solid-сигнал, а
`icons` — Proxy, читающий активный уровень. Hot reload из консоли тоже
переключает иконки без рестарта.

## Постоянные подсказки действий

`ActionHintBar` живёт в нижней строке промпта, где раньше была пустая ячейка.
Он не занимает лишнюю строку и не исчезает:

1. **Всегда** показывает `f4 actions — hover an icon for its purpose`.
2. При наведении на иконку заменяет текст на `Attach a file — image or text
   (ctrl+v)` — с горячей клавишей, если она есть.
3. После ухода мыши текст **остаётся** (persistent): пользователь не должен
   повторно целиться в иконку, чтобы вспомнить действие.
4. `F4` включает keyboard action-focus. `Tab`/`←`/`→` переключают действия
   (disabled пропускаются), подсказка выбранной иконки видна сразу, `Enter`
   запускает, `Esc` возвращает в набор текста. Навигационная строка
   `Tab/←/→ select · Enter run · Esc close` показывается только в этом режиме.

Каждая кнопка регистрируется через `useActionItem`; незарегистрированная
кнопка не попадёт в keyboard-обход. Порядок, пропуск disabled и текст
подсказки вынесены в чистую модель `ui/action-registry.ts` и покрыты тестами.

## Рассмотренные терминалы и конфигурации

| Среда | Ожидаемый уровень | Почему |
|---|---|---|
| Kitty, iTerm2, WezTerm, Alacritty, Windows Terminal, VS Code terminal | `unicode` | UTF-8, современный шрифт |
| GNOME Terminal / Konsole / xterm с UTF-8 локалью | `unicode` | BMP-символы есть в DejaVu/Liberation/Noto |
| tmux/screen поверх UTF-8 | `unicode` | box-drawing и BMP проходят через passthrough |
| SSH-сессия с UTF-8 | `unicode` | уровень зависит от удалённой локали, не от SSH |
| SSH с `LANG=C`/`POSIX` | `ascii` | терминал не гарантирует UTF-8 |
| `TERM=dumb`, CI-лог, простой serial console | `ascii` | только ASCII гарантирован |
| native Windows conhost без Windows Terminal | `ascii` | ненадёжная пара шрифт/кодировка |
| любой терминал с Nerd Font + `"icons": "nerd"` | `nerd` | явное подтверждение пользователя |

Фактическая проверка кода и рендера: `bun test test/nocowboy/icons.test.ts
test/nocowboy/action-registry.test.ts test/cli/tui/action-hint.test.tsx`,
затем typecheck пакета.
