# UI localization — complete settings and TUI coverage

The TUI uses one typed catalog (`packages/opencode/src/cli/cmd/tui/context/i18n-catalog.ts`)
for both `ru` and `en`. The catalog type is `Record<I18n.Key, string>`, so a key
that exists in only one language fails the typecheck.

## What changed

- Settings section titles, field labels, descriptions and hints are catalog keys
  (`SettingsField.labelKey`, `descriptionKey`; section `titleKey`), not literals.
- The sidebar tab labels keep their keys in data and translate at render time, so
  a language switch re-renders them instead of freezing the label at mount.
- Model/agent selectors, permission selectors, session actions, dialogs, toasts,
  errors, empty states and indexing notifications use the same catalog.
- The language row resolves the active language through `resolveLanguage`
  (TUI config first, then project config), writes `lang` through `config.update`,
  applies it optimistically, rolls back on failure, and says when `tui.json`
  pins a different language.

## Missing-key detection

`packages/opencode/test/nocowboy/i18n-coverage.test.ts` scans the TUI sources for
literal `t("key")` calls and fails if a key is absent from either dictionary. The
existing dictionary test also checks non-empty values for every key.

## Verification

- `packages/opencode/test/nocowboy/i18n.test.ts`
- `packages/opencode/test/nocowboy/i18n-coverage.test.ts`
- `packages/opencode/test/cli/tui/tui-comprehensive.test.ts`
