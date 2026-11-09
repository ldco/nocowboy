# Feature: `slugify`

`src/text.mjs` holds string helpers and `src/index.mjs` is the package entry
point. Add a `slugify` helper and export it from the entry point.

## Contract

`slugify(value)` returns a URL slug:

- lowercase everything;
- replace every run of characters outside `[a-z0-9]` with a single `-`;
- trim leading and trailing `-`.

Examples:

- `slugify("Hello World")` → `"hello-world"`
- `slugify("  A  B  ")` → `"a-b"`
- `slugify("Foo--Bar")` → `"foo-bar"`
- `slugify("...Hello...")` → `"hello"`
- `slugify("Already-slugged")` → `"already-slugged"`

## Rules

- `upper` must keep working unchanged.
- `slugify` must be importable from `src/index.mjs`.
- Do not add dependencies. The grader is hidden.
