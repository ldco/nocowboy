/**
 * Vue StackPack.
 *
 * Vue's defects are reactivity defects: a list keyed by index reuses the wrong
 * component state, `v-html` trusts server data, destructuring a `reactive`
 * object loses reactivity, and a `computed` with a side effect runs on every
 * dependency change. Each rule matches the Vue template/API token that makes
 * the defect, not a generic TypeScript pattern.
 */

import { lineText, sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/vue.json"

const VERSION = "1.0.0"

const V_FOR = /<[^>]*\bv-for\s*=[^>]*>/g
const V_HTML = /\bv-html\s*=/g
const REACTIVE_DECL = /(?:const|let|var)\s+(\w+)\s*=\s*reactive\s*\(/g
const DESTRUCTURE = /(?:const|let|var)\s*\{[^}]*\}\s*=\s*(\w+)/g
const COMPUTED_SIDE_EFFECT = /computed\s*\(\s*(?:async\s*)?\([^)]*\)\s*=>\s*\{[^}]*\b\w+\s*=\s/g

function isVue(path: string): boolean {
  return /\.vue$/.test(path)
}

function isVueScript(path: string): boolean {
  return /\.(?:vue|ts|js)$/.test(path)
}

function reactiveDestructure(source: string): StackRuleMatch[] {
  const reactive = new Set<string>()
  for (const match of source.matchAll(REACTIVE_DECL)) if (match[1]) reactive.add(match[1])
  const out: StackRuleMatch[] = []
  for (const match of source.matchAll(DESTRUCTURE)) {
    if (!match[1] || !reactive.has(match[1])) continue
    out.push({ line: source.slice(0, match.index).split("\n").length, evidence: lineText(source, match.index) })
  }
  return out
}

function listWithoutKey(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  for (const match of source.matchAll(V_FOR)) {
    if (/(?::|v-bind:)key\s*=/.test(match[0])) continue
    out.push({ line: source.slice(0, match.index).split("\n").length, evidence: match[0].trim() })
  }
  return out
}

const RULES: StackRule[] = [
  {
    id: "v-for-no-key",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Vue SFC templates",
    message: "A `v-for` list has no stable `:key`, so Vue patches items by index",
    match: whenPath(
      (path) => isVue(path),
      (file) => listWithoutKey(file.source),
    ),
    examples: FIXTURES.examples["v-for-no-key"],
    rationale:
      "Without a key Vue patches the list by position: inserting or sorting an item reuses the previous component instance and its local state.",
    fix: "Set `:key` to a value stable across renders (the entity id), not the array index.",
    source: "Vue documentation: list rendering and key",
  },
  {
    id: "v-html",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Vue SFC templates",
    message: "`v-html` renders untrusted HTML and can execute injected markup",
    match: whenPath(
      (path) => isVue(path),
      (file) => sourceMatches(file.source, V_HTML),
    ),
    examples: FIXTURES.examples["v-html"],
    rationale:
      "`v-html` assigns the value as `innerHTML`; any markup in the data runs as page HTML, which is an XSS sink when the data crosses a trust boundary.",
    fix: "Render the value as text (`{{ }}`) or sanitize it with a dedicated HTML sanitizer before binding.",
    source: "Vue documentation: raw HTML and security",
  },
  {
    id: "reactive-destructure",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Vue reactivity in SFC `<script>` blocks and composables",
    message: "A `reactive` object is destructured, losing reactivity on the copies",
    match: whenPath(
      (path) => isVueScript(path),
      (file) => reactiveDestructure(file.source),
    ),
    examples: FIXTURES.examples["reactive-destructure"],
    rationale:
      "Destructuring reads the current value into a plain variable; later mutations of the reactive object never reach that variable and the template stops updating.",
    fix: "Read through `state.name`, or use `toRefs(state)` when a destructured binding is required.",
    source: "Vue documentation: reactivity fundamentals and toRefs",
  },
  {
    id: "computed-side-effect",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Vue computed properties",
    message: "A `computed` getter assigns state, so reading it mutates the component",
    match: whenPath(
      (path) => isVueScript(path),
      (file) => sourceMatches(file.source, COMPUTED_SIDE_EFFECT),
    ),
    examples: FIXTURES.examples["computed-side-effect"],
    rationale:
      "A computed getter must be pure: Vue may evaluate it any number of times and caches by dependency, so an assignment inside it writes unpredictable state.",
    fix: "Compute from the dependencies and return the value; move the write into a `watch` or an explicit action.",
    source: "Vue documentation: computed properties must be side-effect free",
  },
]

export const VUE_PACK: StackPack = {
  id: "vue",
  title: "Vue",
  language: "typescript",
  frameworks: ["vue"],
  priority: "P1",
  kind: "library",
  detection: {
    dependencies: ["vue"],
    configFiles: [],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "reactivity loss: destructured `reactive`, detached `ref` values, stale closures in watchers",
      "template safety: raw HTML binding and untrusted attribute interpolation",
      "list identity: `v-for` keys and component reuse",
      "computed and watch purity: side effects inside getters",
    ],
    idioms: [
      "`reactive` objects are reactive only through property access",
      "`v-html` assigns `innerHTML`",
      "`v-for` patches by index without a key",
      "a `computed` getter is re-evaluated from its dependencies",
    ],
    contextRecipe: [
      "the SFC `<template>` and its `<script setup>`",
      "the composable that owns the reactive state",
      "the parent that supplies list items and their identity",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Vue documentation: list rendering, raw HTML, reactivity and computed",
  version: VERSION,
}
