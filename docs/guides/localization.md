# Localization (RU/EN)

The TUI renders every user-facing string through the catalog in
`packages/opencode/src/cli/cmd/tui/context/i18n-catalog.ts`. English literals in
JSX are a regression: the interface is Russian by default and an English system
message looks like a bug.

## Two mechanisms

| What | How | Source |
|---|---|---|
| Text rendered by the TUI itself (status bar, dialogs, errors, labels) | `t("key", {param})` | `@tui/context/i18n` |
| Strings registered as data: `title:`, `desc:`, `group:`, `category:` in `useBindings`; command-palette entries | `p("English source")` | `@tui/context/i18n` |

`t()` reads the key from `I18n.Strings`. `p()` looks up the English phrase in the
`phrases` table and passes it through when no translation exists (acceptable for
data labels; never acceptable for `t()`).

## Adding a string

1. Add the key to the `I18n.Key` union.
2. Add it to both `ru` and `en` tables. `Strings` is `Record<Key, string>`, so a
   missing entry is a type error.
3. Render with `t("key")`. Never branch on `lang` inside a component.
4. For server-provided text, translate stable data (for example
   `stall.phase`) instead of the English server message.

A missing key renders as `[MISSING: <key>]` — loud on purpose. It is a bug, not
a silent English fallback.

## Gates

- `packages/opencode/test/nocowboy/i18n-coverage.test.ts` verifies every literal
  `t("...")` exists in both tables and every `useBindings` title has a Russian
  phrase.
- `packages/opencode/test/nocowboy/i18n.test.ts` forbids specific English
  status-bar and notification literals (`Provider stopped responding`,
  `again to exit`, `again to interrupt`, `aborting in`, `Question needs input`, …).
  When you add a system message, add its English literal to that denial list.
- `.husky/pre-commit` runs both files, so a hardcoded English system message
  cannot be committed.

## Out of scope

Do not translate provider errors, LSP diagnostics, file contents, model names or
other data. They are not UI copy.
