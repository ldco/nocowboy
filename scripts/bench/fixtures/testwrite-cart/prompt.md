# Test writing: prove the cart with tests that kill mutants

`src/cart.mjs` implements a small shopping cart. The grader runs your test suite
twice: once against this implementation (it must pass) and once against a series
of deliberately broken variants (it must fail on every one). A suite that passes
everywhere proves nothing and scores zero.

## Behaviour to cover

- `add(sku, price, qty = 1)` appends one line. Adding the same sku again appends
  a second line; lines are never merged.
- `remove(sku)` removes the first line with that sku and returns `true`. It
  returns `false` when no line matches and never throws.
- `total()` is the sum of `price * qty` over all lines.
- `count()` is the sum of `qty` over all lines.
- `clear()` removes every line.
- A new cart is empty: `total()` and `count()` are both 0.

## Deliverable

Create `test/cart.test.mjs` using `bun:test`. Run it with `bun test` from the
repository root.

## Rules

- Test only the public API of `createCart`.
- Do not change `src/cart.mjs`.
- Do not add dependencies.
