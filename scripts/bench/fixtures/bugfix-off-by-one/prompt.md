# Bugfix: inclusive `range()`

`src/range.mjs` exports `range(start, end)`. Its comment and the public API
promise an inclusive `end`, but callers receive an exclusive range.

## Task

Fix the implementation so that:

- `range(1, 4)` returns `[1, 2, 3, 4]`
- `range(3, 3)` returns `[3]`
- `range(-1, 1)` returns `[-1, 0, 1]`
- `range(2, 1)` returns `[]`

## Rules

- Keep the exported signature `range(start, end)`.
- Do not add dependencies.
- The grader is hidden and runs against the files you produce; nothing else in
  the repository needs to change.
