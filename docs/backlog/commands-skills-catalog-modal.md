# Модал-каталог команд и скилов с полной карточкой

Таб templates (CommandsTab) показывает только имя + однострочный description, из-за чего
непонятно, что делает каждая команда/скил и зачем она нужна. Нужен модал с полной карточкой.

Данные для карточки уже есть в `Command.Info`: `description`, `template` (полный промпт),
`hints` (аргументы $1/$2/$ARGUMENTS), `agent`, `model`, `source` — сейчас не рендерятся.

## Что делает
- Сделать каждую строку в tab templates кликабельной → открывается модал с полной карточкой:
  description, «когда использовать» (поле `when`), аргументы из `hints`, источник
  (команда / скил / MCP), привязанные agent/model, превью полного `template`.
- Образец модала: `dialog-mcp.tsx` / `dialog-agent-model.tsx` (существующие dialog-паттерны).
- Карточка читает те же `sync.data.command`, без новых backend-точек — чистый UI.

## Точки кода
- `packages/opencode/src/cli/cmd/tui/routes/session/sidebar.tsx` — `CommandsTab`.
- `packages/opencode/src/command/index.ts` — `Command.Info` (description/template/hints/agent/model/source).
- `packages/opencode/src/cli/cmd/tui/component/dialog-mcp.tsx` — образец модала.

## AC
- Клик по команде/скилу в templates открывает модал с полной карточкой.
- В карточке видно: что делает, когда использовать, аргументы, источник, agent/model, превью промпта.
- Модал закрывается Esc и не блокирует сессию.