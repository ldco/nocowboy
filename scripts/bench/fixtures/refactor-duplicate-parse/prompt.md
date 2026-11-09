# Refactor: one duration parser, not two

`src/a.mjs` and `src/b.mjs` each carry a byte-identical copy of
`parseDuration`. Behaviour is fine; the duplication is the defect.

## Task

Keep the public API of both modules (`parseDuration` exported from `src/a.mjs`
and from `src/b.mjs`) and remove the duplicated implementation:

- put the single implementation in `src/parse.mjs`;
- `src/a.mjs` and `src/b.mjs` must re-export it from `./parse.mjs`;
- exactly one `function parseDuration` definition may remain under `src/`.

## Rules

- Supported inputs: `"250ms"`, `"2s"`, `"3m"` → 250, 2000, 180000.
- Invalid input must still throw.
- Do not add dependencies. The grader checks behaviour and structure.
