# Settings tab — configuration architecture

The Settings tab (`SettingsTab` in
`packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/sidebar.tsx`) edits
`Config.Info` through `sdk.client.config.update`, so a change applies immediately
and survives a restart.

The screen is organised around one question: *what does each value inherit?*

1. **Providers** — which providers are connected; the only place to add one.
2. **Default models** — `model` (the fallback for every agent) and `small_model`
   (cheap auxiliary work: titles, summaries, drafts).
3. **Agent models** — `default_agent` (who starts a session) and
   `agent.<name>.model` (an explicit override for one agent).
4. **Permissions**, **Compaction & Budget**, **Tools**.

## Inheritance rules

| Setting | Meaning | Empty value means |
| --- | --- | --- |
| `model` | Global default for every agent | first available model |
| `small_model` | Auxiliary fast model | provider's own small model |
| `default_agent` | Primary agent for new sessions | first available primary agent |
| `agent.<name>.model` | Explicit model for one agent | inherit `model` |

An agent row renders `inherits: <model>` when no explicit override exists. A
model selector for an agent writes only `agent.<name>.model`; clearing it writes
`null` and restores inheritance. Changing the global default never rewrites an
explicit agent assignment.

`settings-config-model.ts` owns these rules as pure functions
(`modelAssignment`, `settingsModelTargetPatch`, `settingsModelTargetValue`) so
they are testable without the TUI.

## Selectors, not identifiers

Model and agent rows open real selectors:

- `DialogSettingsModel` lists only models from configured providers, grouped by
  provider, with context window and price. It is searchable, offers
  *inherit/automatic*, and writes the selection through `config.update`.
- `DialogSettingsAgent` lists primary agents with their role description and an
  *automatic* option.
- If no provider is connected, the model selector offers *Connect a provider*
  and opens `DialogProvider`.

The raw `provider/model` identifier is secondary text in the option
description, never a value the user has to type.

## Permissions layout

Each permission is a row with a fixed-width label column and a separate value
column (`SettingsFieldRow`). Long labels are truncated with an ellipsis; values
are never squeezed against the label. Activating a permission row opens a
selector with `allow` / `ask` / `deny` / `default` and a one-line explanation of
each. The same interaction is available with the keyboard: `↑`/`↓` move between
rows, `Enter` activates the focused row, `Esc` closes a selector.

Permission saves still write only `permission.<key>.*`, preserving custom
per-pattern rules. A scalar shorthand (`"permission": "allow"`) is carried
forward as `permission."*"`.

The save path is `saveSettingsField` -> `sdk.client.config.update` ->
`Config.update` -> `patchJsonc`, so the on-disk `.nocowboy/nocowboy.jsonc`
keeps every rule a Settings edit does not touch. The pure rules in
`settings-config-model.ts` and this persistence behaviour are covered by
`test/nocowboy/settings-config-model.test.ts`; the Settings tab's structure is
covered by test B4 in `test/cli/tui/tui-structure.test.ts`.

## Localization

Every row label and description is a key in the central catalog
(`@tui/context/i18n-catalog`), not a literal. Settings section titles are keys
too (`SECTION_TITLE_KEYS`). The language switcher writes `lang`, updates the
sync store optimistically, rolls back on failure, and shows when `tui.json`
pins a different language.

`packages/opencode/test/nocowboy/i18n-coverage.test.ts` scans the TUI sources
for `t("key")` calls and fails if a key is missing from either dictionary; the
typed catalog already fails the typecheck for a missing entry.

## Indexing memory

Code indexing has an independent admission budget, not the process-wide
`budget.max_rss_mb`:

- `indexing.maxRssMb` — process RSS ceiling used to admit indexing. Defaults to
  half of physical RAM, clamped to 1024–8192 MiB.
- `indexing.minHeadroomMb` — free headroom required below that ceiling
  (default 256 MiB; also checks free system memory).

When admission fails, the warning reports current RSS, the ceiling, headroom,
required headroom, free system memory, whether idle caches were just released,
and the next action. Existing index data is preserved.

The scanner processes files in bounded parse and embedding batches (bounded
concurrency, `MAX_PENDING_BATCHES`, file cap), and checkpoints a file's hash only
after every batch containing that file succeeded. An interrupted scan therefore
does not corrupt the index and does not mark partially indexed files as current.
