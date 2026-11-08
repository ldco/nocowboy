/**
 * React StackPack.
 *
 * React is a library, not a framework, so its rules are the component-level
 * contracts every React app shares: hooks are called unconditionally at the top
 * of a component, a list renders with a stable key, an effect declares the
 * values it closes over, `React.lazy` is rendered inside a `Suspense`
 * boundary, and a clickable element is reachable by keyboard. The pack is
 * also applied inside a framework (Next.js, Remix) because those apps still
 * follow React's component rules.
 */

import { argumentCount, callSites, lineText, sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/react.json"

const VERSION = "1.0.0"

const HOOK_IN_CONDITION = /\bif\s*\([^)]*\)\s*\{\s*(?:(?:const|let|var)\s+[^\n=]+=\s*)?use[A-Z]\w*\s*\(/g
const LIST_ITEM = /\.map\s*\(\s*(?:\([^)]*\)|\w+)\s*=>\s*<([A-Za-z][\w.]*)([^>]*)>/g
const LAZY = /(?:React\s*\.\s*lazy|\blazy)\s*\(/g
const CLICKABLE = /<(?:div|span|li)\b[^>]*\bonClick=[^>]*>/g

function isComponentModule(path: string): boolean {
  return /\.(?:tsx|jsx)$/.test(path)
}

function missingListKeys(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  for (const match of source.matchAll(LIST_ITEM)) {
    if (/\bkey\s*=/.test(match[2] ?? "")) continue
    out.push({ line: source.slice(0, match.index).split("\n").length, evidence: lineText(source, match.index) })
  }
  return out
}

function missingEffectDeps(source: string): StackRuleMatch[] {
  return callSites(source, "useEffect")
    .filter((site) => argumentCount(site.args) === 1)
    .map((site) => ({ line: site.line, evidence: lineText(source, site.start) }))
}

function clickableWithoutRole(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  for (const match of source.matchAll(CLICKABLE)) {
    if (/\brole\s*=/.test(match[0])) continue
    out.push({ line: source.slice(0, match.index).split("\n").length, evidence: lineText(source, match.index) })
  }
  return out
}

function lazyOutsideSuspense(source: string): StackRuleMatch[] {
  const lazy = source.search(LAZY)
  if (lazy === -1) return []
  if (/\bSuspense\b/.test(source)) return []
  return [{ line: source.slice(0, lazy).split("\n").length, evidence: lineText(source, lazy) }]
}

const RULES: StackRule[] = [
  {
    id: "hook-in-condition",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "React components and hooks",
    message: "A React hook is called inside an `if` block, so the hook order depends on the condition",
    match: whenPath(
      (path) => isComponentModule(path) || /\.(?:ts|tsx)$/.test(path),
      (file) => sourceMatches(file.source, HOOK_IN_CONDITION),
    ),
    examples: FIXTURES.examples["hook-in-condition"],
    rationale:
      "React identifies hooks by call order; a hook that runs only when a condition holds changes the order between renders and corrupts every later hook slot.",
    fix: "Call the hook unconditionally at the top of the component and branch on its value instead.",
    source: "React documentation: rules of hooks",
  },
  {
    id: "list-key-missing",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "React JSX list rendering",
    message: "A list item rendered from `.map` has no `key`",
    match: whenPath(
      (path) => isComponentModule(path),
      (file) => missingListKeys(file.source),
    ),
    examples: FIXTURES.examples["list-key-missing"],
    rationale:
      "A missing key makes React reconcile list items by position; reordering or inserting an item reuses the wrong DOM node and state.",
    fix: "Give each rendered item a key stable across renders (usually the entity id, not the array index).",
    source: "React documentation: lists and keys",
  },
  {
    id: "effect-no-deps",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "React useEffect",
    message: "A `useEffect` call has no dependency array, so it runs after every render",
    match: whenPath(
      (path) => /\.(?:ts|tsx|js|jsx)$/.test(path),
      (file) => missingEffectDeps(file.source),
    ),
    examples: FIXTURES.examples["effect-no-deps"],
    rationale:
      "An effect without a dependency array re-subscribes or re-fetches after every render, which usually hides an unstable value that should be memoized or named.",
    fix: "Declare the closed-over values in the dependency array, or add an empty array for a mount-only effect.",
    source: "React documentation: useEffect dependencies",
  },
  {
    id: "lazy-outside-suspense",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "React modules using React.lazy",
    message: "A lazy component is used without a `Suspense` boundary in the module",
    match: whenPath(
      (path) => isComponentModule(path),
      (file) => lazyOutsideSuspense(file.source),
    ),
    examples: FIXTURES.examples["lazy-outside-suspense"],
    rationale:
      "`React.lazy` throws a promise while the chunk loads; without a `Suspense` boundary above it React unmounts the tree instead of showing a fallback.",
    fix: "Wrap the lazy component (or the route that renders it) in `<Suspense fallback={...}>`.",
    source: "React documentation: lazy and Suspense",
  },
  {
    id: "clickable-without-role",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "React JSX interactive elements",
    message: "A non-interactive element has an `onClick` handler but no interactive role",
    match: whenPath(
      (path) => isComponentModule(path),
      (file) => clickableWithoutRole(file.source),
    ),
    examples: FIXTURES.examples["clickable-without-role"],
    rationale:
      "A `<div>` with a click handler is invisible to assistive technology and unreachable by keyboard; the role and tab stop are what make it a control.",
    fix: "Use a `<button>` (or `<a>` for navigation); if a non-interactive element is required, add `role`, `tabIndex` and a key handler.",
    source: "WAI-ARIA Authoring Practices and React accessibility guidance",
  },
]

export const REACT_PACK: StackPack = {
  id: "react",
  title: "React",
  language: "typescript",
  frameworks: ["react", "react-dom"],
  priority: "P1",
  kind: "library",
  detection: {
    dependencies: ["react"],
    configFiles: [],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "hook order: a hook behind a condition or an early return",
      "render identity: list keys, effect dependencies and values that change every render",
      "suspense and error boundaries around lazy or throwing subtrees",
      "accessibility: interactive element semantics and keyboard reachability",
    ],
    idioms: [
      "hooks are identified by call order, not by name",
      "`useEffect` without a dependency array runs after every render",
      "`React.lazy` throws a promise until the chunk resolves",
      "a `<div onClick>` is not a control without a role",
    ],
    contextRecipe: [
      "the component and the hooks it calls",
      "the list renderer and the shape of each item",
      "the parent that mounts a lazy component and its Suspense boundary",
      "the interaction handler and the element that carries it",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "React documentation: rules of hooks, lists and keys, lazy/Suspense, accessibility",
  version: VERSION,
}
