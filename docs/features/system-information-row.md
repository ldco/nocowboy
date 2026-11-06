# System information row

> A permanent one-line «Система:» row in the bottom chrome. System messages can
> never wrap, grow the footer, or move the token statistics line.

## What was wrong

The prompt footer was one flex row: the growing left cell rendered the working
indicator («Думаю…», retry text, the provider-stall countdown) and the right
group held usage and shortcuts. Nothing about that row had a fixed height, the
stall text was a plain `text` that wrapped, and the `esc прервать` hint had no
`flexShrink={0}`. On a narrow terminal a long stall/retry message wrapped to
several lines, the footer grew, and the whole layout jumped when the message
disappeared.

## What changed

`packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/index.tsx`:

- New dedicated system row as the LAST line of the prompt chrome — directly
  under the prompt area (input, model line, token row): `height={1}`,
  `flexShrink={0}`. In a session it is always rendered; while idle it still
  occupies its line (the «Система:» label), so the bottom edge is constant. On
  the home prompt (no session) there is no run status, so the row appears only
  while a workspace is being created instead of leaving a stray empty label.
- Moved into it: «Думаю…»/«Работа…», the provider-stall countdown, retry text,
  workspace creation / warp notices, the ctrl+c exit hint and `esc прервать`.
- The message cell is measured (`onSizeChange`) and the text is cut with
  `Locale.truncate` to end in `…`; it never wraps. Native `truncate` was avoided
  because it keeps a tail and emits ASCII `...`. The `esc` hint is a
  non-shrinking sibling, so a long message cannot swallow it.
- The token row is statistics only: token usage / agent shortcut /
  `ctrl+p команды` (plus the short editor-context chip). It is a fixed one-line
  row and never contains a system message; the system line sits below it.

`packages/opencode/src/cli/cmd/tui/context/i18n-catalog.ts`:

- Added the `status.system` key: «Система:» (ru) / "System:" (en).

## Key files

- `packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/index.tsx`
- `packages/opencode/src/cli/cmd/tui/context/i18n-catalog.ts`
- `packages/opencode/test/nocowboy/cli/cmd/tui/system-information-row.test.tsx`

## Verification

```sh
bun run --cwd packages/opencode typecheck
```

```
$ tsgo --noEmit
```

```sh
cd packages/opencode && bun test test/nocowboy/cli/cmd/tui
```

```
 9 pass
 0 fail
 43 expect() calls
Ran 9 tests across 3 files. [3.36s]
```

The headless test mounts the real Prompt providers and asserts the rendered
frame:

- idle and busy frames put the system row and the token row on the same line
  numbers — the bottom edge does not move;
- a long retry message is truncated with `…` on one line, while `esc прервать`
  stays visible;
- stall text is on the «Система:» line and never leaks into the token row.
