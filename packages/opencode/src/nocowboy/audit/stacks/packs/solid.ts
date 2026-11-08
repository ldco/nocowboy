/**
 * Solid StackPack.
 *
 * Solid's reactivity is compile-time: a component reads `props.x` through the
 * proxy, effects run synchronously, and an SSR entry executes on the server
 * too. The three rules match the three ways a Solid app breaks that model: an
 * async `createEffect`, destructured props, and a module-scope DOM access in a
 * hydration entry.
 */

import { sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/solid.json"

const VERSION = "1.0.0"

const ASYNC_EFFECT = /createEffect\s*\(\s*async\b/g
const DESTRUCTURED_PROPS = /\bfunction\s+[A-Z]\w*\s*\(\s*\{/g
const MODULE_DOM = /^(?:const|let|var)\s+\w+[^=\n]*=\s*(?:window|document)\./gm

function isTsx(path: string): boolean {
  return /\.(?:tsx|jsx)$/.test(path)
}

function ssrDomAccess(source: string): StackRuleMatch[] {
  if (!/\bhydrate\s*\(/.test(source)) return []
  return sourceMatches(source, MODULE_DOM)
}

const RULES: StackRule[] = [
  {
    id: "async-create-effect",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "SolidJS createEffect",
    message: "`createEffect` is declared `async`, so its body runs after the effect returns",
    match: whenPath(
      (path) => /\.(?:tsx|jsx|ts|js)$/.test(path),
      (file) => sourceMatches(file.source, ASYNC_EFFECT),
    ),
    examples: FIXTURES.examples["async-create-effect"],
    rationale:
      "Solid tracks the synchronous reads in an effect; an async body returns a promise immediately, so the reads inside it are untracked and the effect never re-runs.",
    fix: "Keep the effect synchronous and call the async function from it with `void`.",
    source: "Solid documentation: createEffect and tracking",
  },
  {
    id: "destructured-props",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "SolidJS components",
    message: "A component destructures its props, freezing the value at first render",
    match: whenPath(
      (path) => isTsx(path),
      (file) => sourceMatches(file.source, DESTRUCTURED_PROPS),
    ),
    examples: FIXTURES.examples["destructured-props"],
    rationale:
      "Solid props are a reactive proxy; destructuring reads the value once, so the component renders the initial value forever.",
    fix: "Read `props.count` in the JSX, or wrap the destructured read in a getter/`splitProps`.",
    source: "Solid documentation: props and reactivity",
  },
  {
    id: "ssr-module-dom",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "SolidJS hydration entry modules",
    message: "A hydration entry reads `window`/`document` at module scope, which crashes on the server",
    match: whenPath(
      (path) => /\.(?:tsx|jsx|ts|js)$/.test(path),
      (file) => ssrDomAccess(file.source),
    ),
    examples: FIXTURES.examples["ssr-module-dom"],
    rationale:
      "A `hydrate` entry is imported by the server render as well; a module-scope `document` access throws before the first component renders.",
    fix: "Move the DOM lookup into `onMount`/`createEffect`, or keep it in a client-only `render` entry.",
    source: "Solid documentation: SSR and hydration",
  },
]

export const SOLID_PACK: StackPack = {
  id: "solid",
  title: "SolidJS",
  language: "typescript",
  frameworks: ["solid-js"],
  priority: "P0",
  kind: "library",
  detection: {
    dependencies: ["solid-js"],
    configFiles: [],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "reactivity: props destructured or a store read that is not tracked",
      "effects: async bodies, untracked reads and cleanup",
      "SSR: module-scope DOM access and hydration-only code",
    ],
    idioms: [
      "components run once; the JSX expressions re-run",
      "props are a reactive proxy and must not be destructured",
      "`createEffect` tracks synchronous reads only",
      "a hydration entry is imported on the server",
    ],
    contextRecipe: [
      "the component and the props it reads",
      "the effect and the signals it tracks",
      "the client entry module and its render/hydrate call",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Solid documentation: reactivity, createEffect, SSR and hydration",
  version: VERSION,
}
