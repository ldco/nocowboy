# Templates catalog — full command/skill card in a modal

## What

The sidebar's **Templates** tab (`CommandsTab`) used to show only a slash name and
one line of description, then started the command on click. It now opens a
read-only card for the selected row. The card shows:

- what the entry does (`description`),
- **when to use it** (the new optional `when` field),
- arguments parsed from `hints` (`$1`, `$ARGUMENTS`, …),
- the source (`Command` / `MCP` / `Skill`),
- the bound `agent` and `model`, defaulting to `default` when unset,
- a scrollable preview of the full `template`, truncated at 4000 characters.

The card keeps the previous execution path: **Enter** (or the mouse/session)
runs the command through the existing argument prompt, **Esc** closes the card
without blocking the session. The dialog is a plain `dialog.replace(...)` entry,
so it is not a blocking modal and the rest of the TUI keeps updating.

Samples without a template (MCP prompts are resolved lazily by the server) show
an explicit explanation instead of an empty box.

## Why

A name plus a truncated description is not enough to choose between several
similarly named templates. The data (`description`, `template`, `hints`,
`agent`, `model`, `source`) was already in `Command.Info`; only the UI was
missing. No new service, route or data fetch was needed.

## Design

- **`when` is a first-class field.** `Command.Info` had no "when" hint, so it was
  added as an optional string to:
  - `ConfigCommand.Info` (frontmatter `when:` for markdown commands),
  - `Skill.Info` (frontmatter `when:` for skills),
  - `Command.Info` (propagated from config commands and skills),
  - the generated SDK types / OpenAPI command schemas.
  Fields are optional, so every existing command and skill loads unchanged
  (covered by a regression test that loads one command with `when` and one
  without in the same directory).
- **Pure view + thin dialog wrapper.** `CommandInfoView` receives a command object
  and a `theme` prop and owns Esc/Enter, which makes it renderable headlessly
  (same pattern as `IconButtonView` / `RunCommandMenuBody`). `DialogCommandInfo`
  only wires `useDialog()` and `useTheme()` to that view.
- **No blocking flag.** The card is opened with `dialog.replace`, which the
  existing `DialogProvider` dismisses on Esc; the view also handles Esc itself
  so dismissal does not depend on the surrounding keymap.
- **Preview safety.** The template is typed `unknown` in the view and only
  string values are rendered; the server field can be a promise for MCP prompts.

## Key files

- `packages/opencode/src/cli/cmd/tui/component/dialog-command-info.tsx` — new
  card view (`CommandInfoView`), dialog wrapper (`DialogCommandInfo`), source
  labels and template truncation.
- `packages/opencode/src/cli/cmd/tui/routes/session/sidebar.tsx` — `CommandsTab`
  rows open the card (`openInfo`), entry mapping carries `when` / `hints` /
  `template`, previous run flow preserved as the card's `onRun`.
- `packages/opencode/src/config/command.ts` — optional `when` in command
  frontmatter schema.
- `packages/opencode/src/skill/index.ts` — optional `when` in skill frontmatter
  and `Skill.Info`.
- `packages/opencode/src/command/index.ts` — optional `when` in `Command.Info`,
  populated for config commands and skills.
- `packages/sdk/js/src/v2/gen/types.gen.ts`, `packages/sdk/openapi.json` —
  generated type/schema for `when`.
- `packages/opencode/test/cli/tui/command-info.test.tsx` — headless render tests:
  full command card, skill/MCP source labels, Esc dismissal.
- `packages/opencode/test/config/config.test.ts` — frontmatter `when` loading,
  including backward compatibility for commands without it.

## Verification

```
$ bun run --cwd packages/opencode typecheck
$ tsgo --noEmit
(no errors)

$ cd packages/opencode && bun run script/test-runner.ts command-info config/config.test.ts
Running 3 test files with concurrency 4
[1/3] PASS cli/tui/command-info.test.tsx (1.9s)
[2/3] PASS nocowboy/config/config.test.ts (2.6s)
[3/3] PASS config/config.test.ts (5.6s)
3 files | 3 passed | 0 failed | 0 flaky | 5.6s
```

Acceptance criteria mapping:

1. Clicking a templates row opens the card — `CommandsTab` row `onMouseDown`
   → `dialog.replace(() => <DialogCommandInfo …>)`.
2. The card shows description, when-to-use, arguments, source, agent/model and
   the prompt preview — rendered and asserted in
   `command-info.test.tsx` ("card renders what it does, …").
3. Esc closes it and does not block the session — view's `useKeyboard` calls
   `dialog.clear()` (`DialogCommandInfo.onClose`); asserted by the
   "Esc closes the dialog" test. No blocking flag is used.
