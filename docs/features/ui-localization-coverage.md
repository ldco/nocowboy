# UI localization — complete settings and TUI coverage

> Part of v1.10.0. Settings, sidebar, dialogs, toasts, errors and the blocking
> question prompts are rendered from one typed catalog; a source scan enforces
> that no key the UI requests is missing from `ru` or `en`, and that no catalog
> key is left unused.

The TUI uses one typed catalog (`packages/opencode/src/cli/cmd/tui/context/i18n-catalog.ts`)
for both locales. The dictionary type is `Record<I18n.Key, string>`, so a key
that exists in only one language is a compile error before any test runs.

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
- The blocking question prompt (`routes/session/question.tsx`) now renders the
  keys a request carries as data — `questionKey`, `headerKey`, `labelKey`,
  `descriptionKey` — through a new `tData(key, fallback)` helper, so the plan
  follow-up and slow-snapshot prompts are translated instead of showing English
  under a Russian UI. The reply still sends the canonical `option.label` the
  server matches on. `tData` is prototype-safe (an own-property check) and falls
  back to the server text for a key we do not ship: those keys arrive from tools
  as untyped string data, so they cannot be compile-checked or source-scanned.
- 14 data-carried keys (`plan.followup.*`, `snapshot.slowRepo.*`) and two dialog
  labels (`question.selectAll`, `question.notAnswered`) were added to both
  locales.
- Dead catalog entries were removed: keys that no source referenced (the UI had
  moved off them) are gone from the `Key` union and from both dictionaries, so
  the orphan check can stay strict instead of carrying an allowlist.

## Missing-key and orphan-key detection

The detector is a pure module, `packages/opencode/src/cli/cmd/tui/context/i18n-coverage.ts`,
so its negative cases can be tested with synthetic fixtures instead of trusting a
happy path on the real tree. It answers two different questions with two
different scans.

### Missing keys — only key positions count

A plain string literal is not a key request. The scan reads:

- translation calls with a literal key (`t` with a `"…"`/`'…'`/`` `…` `` key);
- data fields that carry a key: `labelKey`, `descriptionKey`, `titleKey`,
  `headerKey`, `questionKey`.

For every key found, each locale is checked separately; the report names the
locale that lacks it, so a half-translated key fails even when the other locale
has it. Typed paths — `t(field.labelKey)` where the field is `labelKey: I18n.Key`
— are enforced by the typecheck instead of the scan, and this scan covers the
untyped paths the compiler cannot see: server-provided `Schema.String` keys and
keys sitting in plain object literals.

### Orphan keys — literal appearance is enough

A catalog key is referenced when its exact literal appears anywhere in the
scanned sources (it may be handed to `t()` indirectly through data, a ternary or
a lookup table) or when it falls under a dynamic key family (a template that
appends a name to a prefix at runtime). Literal appearance is deliberately
broader than key position: that is the safe direction for orphans — a false
"used" is silent, a false "unused" would delete a live translation.

### What is scanned

Every `*.ts`/`*.tsx` file under `packages/opencode/src`, minus the catalog itself
and the detector's own source (regex fragments and documented call shapes, not
UI). At the time of this change: 1334 source files, 641 catalog keys, 597 keys
requested through key positions, 0 missing, 0 inconsistent, 0 orphans. The
44-key difference is the point of the second scan: those keys are reached through
data literals rather than a direct call. Re-derive the numbers with the scan in
`test/nocowboy/i18n-coverage.test.ts`.

## Acceptance criteria → evidence

| AC | Status | Evidence |
|---|---|---|
| RU/EN catalogues cover every key the UI uses — no missing key in either locale | implemented | Pre-existing: typed catalog plus a `t()` scan over three TUI roots. Completed here: the scan now covers all of `src` (it missed `nocowboy/plugins`, `nocowboy/suggestion/tui`, `nocowboy/feature-plugins` and every data-carried key), 14 genuinely missing keys were added to both locales, and the question prompt consumes them. `i18n-coverage.test.ts`: `every key the sources request exists in both RU and EN` → `missing` is `[]`; `RU and EN define the same key set` → `inconsistent` is `[]` |
| A missing-key detector exists and fails on an uncovered key | implemented | Pre-existing: a happy-path test over the real tree. New: the reusable detector and the negative fixtures in `i18n-coverage.test.ts` — key absent from both locales, key present in only one locale, data-field key (`questionKey`), single-quote and template-literal keys with the reported line, and a plain literal that must *not* be reported |
| No orphan key goes unreported | implemented | New: orphan detection (`every catalog key is still used` → `orphans` is `[]`), negative fixture `reports a catalog key no source references as an orphan`, dynamic-family fixture proving a runtime-built key is not a false orphan, and 72 dead keys removed from the union and both dictionaries |
| Typecheck and both target suites are green | verified | `bun run typecheck` exits 0; `bun test test/nocowboy/i18n.test.ts` and `bun test test/nocowboy/i18n-coverage.test.ts` both pass |

## Verification

- `cd packages/opencode && bun run typecheck`
- `cd packages/opencode && bun test test/nocowboy/i18n.test.ts`
- `cd packages/opencode && bun test test/nocowboy/i18n-coverage.test.ts`
- `cd packages/opencode && bun run test i18n question settings-config` (isolated runner,
  wider regression around the question prompt and settings rows)

## Residual gaps

- Language support stays `ru`/`en`. Any other `lang` value selects English
  (`getStrings` falls back), and the coverage check has exactly those two
  locales to compare.
- Command-palette and key-binding **titles** are translated by phrase
  (`phrases` / `translatePhrase`), not by key; the coverage test scans `title:`
  lines in `useBindings` blocks across `src`. Binding *descriptions* go through
  the same phrase table at render time but are not enumerated by the scan.
- A key supplied at runtime by a tool that is not in the catalog falls back to
  the server's source text — a deliberate degradation, because that key does not
  exist in the source tree for the scan to see.
