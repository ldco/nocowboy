# ADR-032: One paint owner for PM4 — a migration brief, not a rewrite

**Status:** Accepted (brief; implemented in the `PuppetMaster4` checkout)
**Date:** 2026-11-22
**Supersedes:** —
**Related:** ADR-031 (verify tiers and the proof cache), ADR-025 (verify at import), ADR-028 (no-grow gate)
**Files (PM4):** `src/app.css`, `src/lib/design-system/{registry,recipes,recipes-*,ui-engine,token-contract}.ts`, `src/lib/components/ui/**`, `tests/architecture/style-contract.test.ts`, `e2e-playwright/style-contract.spec.ts`, `docs/roadmap.json` (style items)

## Context

The style batch (`ds-20` … `ds-31`) was read as "three competing CSS systems".
Measured on the checkout, that is not what exists, and the real defect is
elsewhere.

What exists:

| Surface | Size | What it is |
|---|---|---|
| `src/app.css` | 1997 lines | the `@theme` token namespace (`--color-*`, `--space-*`, `--radius-*`, `--shadow-*`, `--z-*`, `--text-*`) |
| `src/lib/design-system/` | 27 modules, 5332 lines | behaviour taxonomy + recipes + registry |
| `…/recipes-*.ts` | 12 modules, 1149 lines | recipe tables (class strings per component × variant) |
| `…/recipes.ts` + `registry.ts` | 191 + 266 lines | entry point and lookup |
| `…/ui-engine.ts` | 217 lines | taxonomy: 39 `bits`, 81 `composition`, 4 `custom` |
| `src/lib/components/ui/` | 134 components | render surfaces |
| literal Tailwind palette classes in `ui/**` + `routes/**` | **0** | no palette duplication |

So the palette is single-sourced already: `token-contract.ts` states one token
namespace and its test parses `app.css` to prove it, and no component paints a
raw `bg-slate-700`. The triple the audit kept "finding" is a three-way split of
*ownership*: `app.css` owns values, `recipes-*` own class combinations, `ui-engine`
owns a behaviour category. Three owners of three different things is not a
duplicate — but they are not wired to each other, so each drift is invisible:

1. **A recipe can invent a combination** the registry does not know, and nothing
   fails: the taxonomy classifies a recipe it cannot resolve.
2. **A style item's verify list never runs the style gate.** `pnpm run test:style`
   (`package.json:38`, `style-contract.test.ts` + `style-contract.spec.ts`) appears
   **0** times in the active plan and 4 times in the finished archive. `ds-20`
   claims 13 directives and none of them is the gate that proves style.
3. **The behaviour split is not a gate either.** `ui-engine` counts 124
   primitives, but no test asserts that every `ui/` component lands in exactly one
   category, so a new component can be none of them.

The result is the one the user saw: the style batch "finished" while the UI still
diverges, and the next wave found new style defects. Not because three palettes
exist, but because nothing proved the three owners agreed.

## Decision

**D1. Three owners, one contract, no fourth.**

| Concern | Sole owner | Must not |
|---|---|---|
| values (colour, space, radius, shadow, z, type scale) | `src/app.css` `@theme` + `token-contract.ts` names | be restated in a component, a recipe, or a test |
| combination (which classes make a button variant) | `registry.ts` entries | contain a raw value (`#hex`, `rgb()`, palette class, pixel size) |
| category (bit / composition / custom) | `ui-engine.ts` | carry class strings |

`recipes-*.ts` are **data modules feeding the registry**, not a second lookup.
Their entries are keyed by the registry's keys and contain only token-derived
class names. A recipe that the registry cannot resolve is a failing test, not a
warning.

**D2. The invariants live in the existing style contract test.**

`tests/architecture/style-contract.test.ts` already parses `app.css`. It gains
four assertions and stays the single gate:

1. No literal palette class (`bg-<palette>-<n>`) and no raw colour
   (`#hex`, `rgb(`, `hsl(`) under `src/lib/components/ui/**` and `src/routes/**`.
   (Already true — this locks it.)
2. Every `recipes-*.ts` entry key resolves in `registry.ts`, and every registry
   key has exactly one recipe.
3. Every token a recipe references exists in `token-contract.ts` and in a fresh
   parse of `app.css`.
4. Every component under `src/lib/components/ui/**` is classified by
   `ui-engine.ts` exactly once (39 + 81 + 4 accounts for the whole directory).

**D3. The gate is in the plan, not in a habit.**

`pnpm run test:style` is a `stage`-tier verify directive of **every** style item
(`ds-20` … `ds-31`). The visual contracts (`audit:visual`, `matrix:visual`) stay
separate configs and run in the release tier — a renderer check is a release
proof, not a per-item one (ADR-031 D1). No style item may be imported without it:
`backlog-verify` reports `no-stage-proof` otherwise.

**D4. Non-destructive order.**

1. Add the four assertions (they fail against the current tree — that is the
   diagnosis, not a regression).
2. Merge the 12 `recipes-*.ts` into registry-keyed entries, deleting duplicates
   as they are absorbed. No visual change is allowed in this step; the visual
   contract must stay green.
3. Fix what the assertions report: orphan recipes, unclassified components,
   token drift.
4. Only then continue `ds-24`/`ds-28`-style work — on a system that can prove a
   change did not fork.

A rewrite of `app.css` is explicitly out of scope: it is the only correct owner
of values, and 1997 lines of `@theme` is not the problem.

## Options considered

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| Rewrite the style layer as one CSS file | "one system" on paper | discards a working token source and 134 components; unprovable during the rewrite | rejected |
| Delete the recipe modules, put classes in components | fewer layers | 134 components each re-inventing variants; the worst duplication | rejected |
| Keep three layers, add the contract test + gate only | smallest honest change; locks what is already right | does not by itself merge the recipe tables | **chosen** (with D4 step 2) |
| Treat `ui-engine` as dead taxonomy | less code | loses the only statement of what a primitive is | rejected |
| Add a fourth "design system" module | a clean slate | a fourth owner is the failure mode, not the cure | rejected |

## Consequences

- The PM4 style batch stops being "three systems" and becomes one contract with
  three owners. The work is assertions plus a registry merge, not a repaint.
- `test:style` moves from "a script nobody calls" to a stage gate on twelve
  items, so a new divergence fails at the item that introduced it.
- The visual configs move to the release tier, so the audit does not pay a
  renderer pass per item.
- ADR-031's tier split is what makes this affordable: the style gate runs per
  item (stage), the visual matrix once per audit (release).
- Anything already merged under the old verify lists stays merged; the new gate
  applies to items that have not promoted yet, and the contract test covers the
  trunk immediately.

## Acceptance criteria (PM4)

1. `bun run test:style` runs `style-contract.test.ts` and
   `style-contract.spec.ts`, and the four D2 assertions fail on the current tree
   before D4 step 2 and pass after it.
2. `rg "bg-(slate|gray|zinc|…)-[0-9]" src/lib/components/ui src/routes` returns
   nothing, and the assertion refuses a new one.
3. Every `recipes-*.ts` key resolves in `registry.ts`; a registry key with no
   recipe fails.
4. `ui-engine.ts` classifies every component under `src/lib/components/ui/**`
   exactly once.
5. Every `ds-20` … `ds-31` row carries
   `{ "type": "cmd", "command": "pnpm run test:style" }` without a tier
   (stage), and the visual configs appear only as `tier: "release"`.
6. A style item that declares no stage proof is reported as `no-stage-proof` by
   verify lint at import.
