# Settings — полноценный редактор конфига без дубля с Info

Settings-таб (`SettingsTab` в `routes/session/sidebar.tsx`) сырой: лимитирован
LanguageRow, provider-connect, indexing-диалогом, agent-models-диалогом, lsp-toggle
и MCP-add. Реальных полей конфига нет — всё уезжает в модалки, и он дублирует Info
(indexing/MCP статусы есть и там и там). Переделать в читаемый редактор конфига.

## Что делает
- Прямая правка ключей конфига — не модалки: `model`, `small_model`, `agent`,
  `permission`, `compaction`, `context_profile`, `budget` (max_cost/max_tokens),
  `tools` (webfetch/websearch/lsp/indexing).
- Каждый ключ — редактируемое поле с сохранением через существующий `sdk.client.config.update`.
- Разделённые секции: Model / Agent / Permissions / Compaction & Budget / Tools.
- Убрать дубль с Info: indexing/MCP — это статус (read-only) и остаётся в Info;
  в Settings — только их настройка (enable/toggle), не дубль статуса.

## Точки кода
- `packages/opencode/src/cli/cmd/tui/routes/session/sidebar.tsx` — `SettingsTab`.
- `packages/opencode/src/cli/cmd/tui/component/language-row.tsx` — образец редактируемого поля (конфиг-правка).
- `packages/opencode/src/config/config.ts` — `Config.Info` (авторитетная схема ключей).
- `packages/opencode/src/cli/cmd/tui/feature-plugins/sidebar/{mcp,lsp}.tsx` — статус в Info.

## AC
- Из Settings настраиваются model / agent / permission / compaction / budget / tools без модалок.
- Изменение применяется сразу (config.update) и переживает рестарт.
- Indexing/MCP статус больше не дублируется между Info и Settings (статус — Info, настройка — Settings).