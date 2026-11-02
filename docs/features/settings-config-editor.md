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
| `compaction.threshold_percent` | Compaction & Budget | number (empty = unset) | `compaction.threshold_percent` |
| `context_profile` | Compaction & Budget | select (default/compact/standard/deep; `default` writes `standard`) | `context_profile` |
| `budget.max_cost_usd` | Compaction & Budget | number (required) | `budget.max_cost_usd` |
| `budget.max_tokens` | Compaction & Budget | number (required) | `budget.max_tokens` |
| `tools.webfetch` | Tools | boolean | `tools.webfetch` |
| `tools.websearch` | Tools | boolean | `tools.websearch` |
| `tools.lsp` | Tools | boolean | `lsp` (top-level key, Tools grouping) |
| `tools.indexing` | Tools | boolean | `indexing.enabled` |
| `mcp.<name>.enabled` | Tools | boolean | `mcp.<name>.enabled` (one row per configured MCP server) |

Interaction: booleans toggle on click, selects render their options inline,
text/number rows swap into a one-line input (Enter saves, Escape cancels).
The language switcher (`LanguageRow`) stays above the sections.

## Save semantics

1. `parseSettingsInput` validates the inline value. An empty text/number input
   removes the key (`null`) only where `Config.Info` accepts `null` for that key
   (`model`, `small_model`, `default_agent`, `agent.<name>.model`,
   `compaction.threshold_percent`) and for `select` fields with a `default`
   option (permission actions are nullable). Required numbers such as
   `budget.max_*` reject an empty input with `a value is required` instead of
   sending a patch the config endpoint would refuse with 400.
2. `context_profile` is not nullable in `Config.Info`, so its `default` option
   writes the schema default `"standard"` rather than `null`.
3. `fieldPatch` builds the nested Config.Info patch. Permission fields write
   `permission.<key>.*` only, so custom per-pattern rules are preserved. When
   the config uses the scalar shorthand (`"permission": "allow"`), the patch
   carries it forward as `permission."*"` so the server's jsonc patch replaces
   the scalar node instead of dropping the global default. `SettingsTab`
   computes the patch against the pre-edit config (before its optimistic write),
   so this carry-forward is not lost on the second computation.
4. `applySettingsPatch` updates `sync.data.config` optimistically for the
   immediate UI update.
5. `saveSettingsField` calls `sdk.client.config.update({ directory, config })`.
   The server patches the project config file (`Config.update` →
   `updateProjectConfig`) and emits `global.config.updated`; the TUI refetches
   config, so the value applies immediately and is present after a restart.
6. The SDK client returns `{ error }` instead of throwing on a rejected request.
   `saveSettingsField` turns that into a thrown error; `SettingsTab` then rolls
   the optimistic config back to the pre-edit snapshot and shows the failure,
   so the UI never displays a value the server refused.

All patches that the editor can produce are validated against `Config.Info` in
the tests (`Schema.decodeUnknownSync(Config.Info)`), including permission
wildcard rules and the `null` (remove-key) form. A dedicated test walks every
field's empty-input parse result: a field that accepts an empty value must
produce a patch the schema decodes, and a field that does not must reject the
input with `a value is required`.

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
