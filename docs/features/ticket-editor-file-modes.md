# Roadmap tickets in the Editor: view / diff / edit

Status: implemented 2026-11-04 (v1.17.1)

## What changed

The Editor screen is now the single file surface. A roadmap row opens its ticket
there instead of raising the old full-screen modal, and the same screen can show
one file in three modes:

- **view** — read the file; `.md`/`.mdx` render as markdown, everything else
  keeps the numbered plain-text body;
- **diff** — the working-tree change rendered with the opentui `<diff>`
  renderable (unified, syntax-styled, line numbers);
- **edit** — a `<textarea>` plus `[Сохранить]`, which writes through the new
  `POST /file/content` endpoint.

## Model

`components/workbench.tsx` owns `OpenFile` with `mode`, `origin`, `diff` and
`diffMissing`, plus a `draft` for the textarea. `dirty` is derived:
`draft !== content`. A file read carries the working-tree patch when one exists;
`diff` mode falls back to `vcs.diff` only when the reader had nothing (e.g. an
untracked file), and then to `view` with a "no changes" hint instead of an empty
diff body.

## Files screen

Changed rows open **diff**, project-tree rows open **view**. Rows activate on
mouse-up: switching the screen on mouse-down moved the Editor toolbar under the
cursor and the matching mouse-up clicked its first button.

## Roadmap tickets

`plugins/roadmap-ticket.ts` resolves the file (`source` → `docs/features/<id>.md`
→ recursive `docs/backlog`/`docs/plans`) and `toOrigin` builds the Editor's
origin bar (status, agent, created, changed). A missing ticket opens its
canonical path and the Editor offers `[Создать файл]` (`createTicketFile` uses
`flag: "wx"`, so it never overwrites an existing file). The old
`roadmap-ticket-dialog.tsx` is deleted.

## Trust boundary

`File.read` now returns the file exactly as written. It used to `.trim()` the
content; the Editor writes that text back, so trimming silently deleted the
final newline and leading/trailing whitespace on every save.

`File.write` mirrors `File.read`: it refuses `../`, absolute paths and `.git`,
and writes through `AppFileSystem.writeWithDirs` so a new `docs/features/`
ticket needs no separate mkdir. The SDK method `file.write` was added by hand to
the committed generated client (`build.ts` regeneration currently rewrites the
whole client against a newer generator and breaks unrelated response types).

## Verification

- `test/nocowboy/roadmap-ticket.test.ts` — resolver order, missing/empty/error,
  create-never-overwrites, metadata dates.
- `test/cli/tui/roadmap-ticket-editor.test.tsx` — row → Editor with metadata and
  rendered markdown (100x40 and 80x24), missing ticket → create writes
  `docs/features/<id>.md`, `[← Chat]` returns to the untouched chat.
- `test/cli/tui/files-editor-screen.test.tsx` — changed row renders the diff,
  `[Редактировать]` shows the textarea and `[Сохранить]` posts the edited text.
- `test/file/path-traversal.test.ts` — write rejects traversal, absolute paths
  and `.git`.
