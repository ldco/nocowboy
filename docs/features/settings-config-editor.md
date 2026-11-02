# Settings tab — direct config editor

The Settings tab (`SettingsTab` in
`packages/opencode/src/cli/cmd/tui/routes/session/sidebar.tsx`) is a direct editor
for `Config.Info` keys. Every key is an inline field — no dialog carries the
value, and the tab never renders runtime status.

The pure field model lives in
`packages/opencode/src/cli/cmd/tui/component/settings-config-model.ts`; the
inline row in `.../settings-field-row.tsx`. Tests:
`packages/opencode/test/nocowboy/settings-config-model.test.ts`.

## Field table

| Key | Section | Type | Config path |
| --- | --- | --- | --- |
| `model` | Model | text | `model` |
| `small_model` | Model | text | `small_model` |
| `default_agent` | Agent | text | `default_agent` |
| `agent.<name>.model` | Agent | text | `agent.<name>.model` (one row per configured/known agent) |
| `permission.bash` | Permissions | select (default/allow/ask/deny) | `permission.bash.*` |
| `permission.edit` | Permissions | select | `permission.edit.*` |
| `permission.webfetch` | Permissions | select | `permission.webfetch.*` |
| `permission.websearch` | Permissions | select | `permission.websearch.*` |
| `permission.task` | Permissions | select | `permission.task.*` |
| `permission.external_directory` | Permissions | select | `permission.external_directory.*` |
| `compaction.auto` | Compaction & Budget | boolean | `compaction.auto` |
| `compaction.prune` | Compaction & Budget | boolean | `compaction.prune` |
| `compaction.threshold_percent` | Compaction & Budget | number | `compaction.threshold_percent` |
| `context_profile` | Compaction & Budget | select (default/compact/standard/deep) | `context_profile` |
| `budget.max_cost_usd` | Compaction & Budget | number | `budget.max_cost_usd` |
| `budget.max_tokens` | Compaction & Budget | number | `budget.max_tokens` |
| `tools.webfetch` | Tools | boolean | `tools.webfetch` |
| `tools.websearch` | Tools | boolean | `tools.websearch` |
| `tools.lsp` | Tools | boolean | `lsp` (top-level key, Tools grouping) |
| `tools.indexing` | Tools | boolean | `indexing.enabled` |
| `mcp.<name>.enabled` | Tools | boolean | `mcp.<name>.enabled` (one row per configured MCP server) |

Interaction: booleans toggle on click, selects render their options inline,
text/number rows swap into a one-line input (Enter saves, Escape cancels).
The language switcher (`LanguageRow`) stays above the sections.

## Save semantics

1. `parseSettingsInput` validates the inline value (empty text/number →
   `null`, which removes the key).
2. `fieldPatch` builds the nested Config.Info patch. Permission fields write
   `permission.<key>.*` only, so custom per-pattern rules are preserved.
3. `applySettingsPatch` updates `sync.data.config` optimistically for the
   immediate UI update.
4. `saveSettingsField` calls `sdk.client.config.update({ directory, config })`.
   The server patches the project config file (`Config.update` →
   `updateProjectConfig`) and emits `global.config.updated`; the TUI refetches
   config, so the value applies immediately and is present after a restart.

All patches are validated against `Config.Info` in the tests
(`Schema.decodeUnknownSync(Config.Info)`), including permission wildcard rules.

## Settings vs Info — what was removed

| Concern | Info tab (read-only status) | Settings tab (configuration) |
| --- | --- | --- |
| Code indexing | progress/state message (`sidebar-indexing` plugin) | `tools.indexing` enable toggle |
| MCP | connection status per server (`sidebar/mcp.tsx`) | `mcp.<name>.enabled` toggle + add-server action |
| LSP | server list/status (`sidebar/lsp.tsx`) | `tools.lsp` enable toggle |

Removed from Settings:

- the indexing status block (`indexingStatus`/`indexingColor`/`indexingText`)
  and its Ctrl+I dialog shortcut;
- the LSP enabled/disabled status line and Ctrl+L shortcut (replaced by the
  `tools.lsp` toggle);
- the connected-provider status list (the `+ Connect a provider` action stays);
- the agent-models and indexing-configuration dialogs (per-agent `model` rows
  replace the agent-models dialog).

The Settings field model contains no runtime status keys: a test asserts that
no field key/path is a status (`indexing.status`, `indexing.state`,
`mcp.status`, `lsp.status`, etc.) — Settings only carries enable/toggle keys
that exist in `Config.Info`.
