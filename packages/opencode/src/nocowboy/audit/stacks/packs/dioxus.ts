/**
 * Dioxus StackPack.
 *
 * Dioxus renders one component tree to web, desktop (webview or native) and
 * mobile, so its defects are the ones that survive that portability: a component
 * that blocks during render freezes every target, a `<div onclick>` in `rsx!`
 * is not a control on any of them, and interpolating wall-clock or random state
 * into the tree makes the server and the hydrating client disagree.
 */

import { blockBodies, lineAt, lineText, matchingClose, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"
import { blockingInBody, isRustSource, markedBlock } from "./shared"

const VERSION = "1.0.0"
const SOURCE =
  "Dioxus documentation and guide: components and rsx!, SSR/hydration, event handlers, accessibility"

const COMPONENT = /#\[component\]/
const COMPONENT_FN = /fn\s+[A-Za-z_]\w*\s*\([^{};]*\)[^{};]*\{/
const RSX = /rsx!\s*\{/
const NONDETERMINISTIC = /\{\s*(?:rand::|SystemTime::now)/
const ELEMENT_OPEN = /\b([a-z][a-z0-9_-]*)\s*\{/g

function componentBlocks(source: string): { body: string; open: number; start: number; line: number }[] {
  if (!COMPONENT.test(source)) return []
  return blockBodies(source, COMPONENT_FN).filter((block) => markedBlock(source, block.start, COMPONENT))
}

function blockingInComponent(source: string): StackRuleMatch[] {
  return componentBlocks(source).flatMap((block) => blockingInBody(source, block.open, block.body))
}

/**
 * The innermost `tag { ... }` element whose braces contain `index`. Walking the
 * braces backwards is what keeps the finding on the element that owns the
 * handler: a clickable child never accuses its parent `div`.
 */
function enclosingElement(source: string, index: number): { tag: string; open: number; close: number } | undefined {
  let depth = 0
  for (let cursor = index - 1; cursor >= 0; cursor--) {
    const char = source[cursor]
    if (char === "}") depth++
    else if (char === "{") {
      if (depth > 0) {
        depth--
        continue
      }
      const before = source.slice(Math.max(0, cursor - 64), cursor)
      const tag = /([a-z][a-z0-9_-]*)\s*$/.exec(before)
      if (!tag) return undefined
      return { tag: tag[1], open: cursor, close: matchingClose(source, cursor) }
    }
  }
  return undefined
}

/** End of an element's own property list: its first nested element, or its close. */
function propertyEnd(source: string, open: number, close: number): number {
  const nested = new RegExp(ELEMENT_OPEN.source, "g")
  nested.lastIndex = open + 1
  const match = nested.exec(source)
  return match && match.index < close ? match.index : close
}

function divClickWithoutRole(source: string): StackRuleMatch[] {
  if (!RSX.test(source)) return []
  const matches: StackRuleMatch[] = []
  for (const handler of source.matchAll(/\bonclick\s*:/g)) {
    const element = enclosingElement(source, handler.index)
    if (!element || element.tag !== "div") continue
    const close = element.close === -1 ? source.length : element.close
    const properties = source.slice(element.open + 1, propertyEnd(source, element.open, close))
    if (/\brole\s*:|\btabindex\s*:/.test(properties)) continue
    matches.push({ line: lineAt(source, element.open), evidence: lineText(source, element.open) })
  }
  return matches
}

function nondeterministicInRsx(source: string): StackRuleMatch[] {
  const matches: StackRuleMatch[] = []
  for (const block of blockBodies(source, RSX)) {
    const match = NONDETERMINISTIC.exec(block.body)
    if (!match) continue
    const index = block.open + 1 + match.index
    matches.push({ line: lineAt(source, index), evidence: lineText(source, index) })
  }
  return matches
}

const COMPONENT_HEAD = [
  "use dioxus::prelude::*;",
  "",
  "#[component]",
  "fn Counter() -> Element {",
  "    let mut count = use_signal(|| 0);",
]

const RULES: StackRule[] = [
  {
    id: "blocking-in-component",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "dioxus `#[component]` render",
    message: "A component performs a blocking call while rendering",
    match: whenPath(isRustSource, (file) => blockingInComponent(file.source)),
    examples: {
      path: "src/components/counter.rs",
      bad: [...COMPONENT_HEAD, "    let data = std::fs::read_to_string(\"config.toml\").unwrap_or_default();", "    rsx! { div { \"{count}\" } }", "}", ""].join("\n"),
      good: [...COMPONENT_HEAD, "    let data = use_resource(|| async { load_config().await });", "    rsx! { div { \"{count}\" } }", "}", ""].join("\n"),
    },
    rationale:
      "Components run on the render thread of every target; blocking there stops the webview, the desktop window and the mobile UI alike, and on the web it blocks the JS event loop.",
    fix: "Load through `use_resource`/`use_future` and render the loading state until the value arrives.",
    source: SOURCE,
  },
  {
    id: "div-click-no-role",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "dioxus rsx interactive elements",
    message: "A `div` has an `onclick` handler but no interactive role",
    match: whenPath(isRustSource, (file) => divClickWithoutRole(file.source)),
    examples: {
      path: "src/components/counter.rs",
      bad: [...COMPONENT_HEAD, "    rsx! { div { onclick: move |_| count += 1, \"{count}\" } }", "}", ""].join("\n"),
      good: [...COMPONENT_HEAD, "    rsx! { button { onclick: move |_| count += 1, \"{count}\" } }", "}", ""].join("\n"),
    },
    rationale:
      "A clickable `div` is invisible to assistive technology and unreachable by keyboard; the role and tab stop are what turn it into a control, and Dioxus renders straight to DOM attributes.",
    fix: "Render a `button` (or an `a` for navigation); if a `div` is required, add `role`, `tabindex` and an `onkeydown` handler.",
    source: SOURCE,
  },
  {
    id: "nondeterministic-in-rsx",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "dioxus components under SSR and hydration",
    message: "The rendered tree interpolates wall-clock or random state, so the server and client disagree",
    match: whenPath(isRustSource, (file) => nondeterministicInRsx(file.source)),
    examples: {
      path: "src/components/counter.rs",
      bad: [...COMPONENT_HEAD, "    rsx! { div { \"count {count}\" } span { \"{SystemTime::now().elapsed().unwrap().as_secs()}\" } }", "}", ""].join("\n"),
      good: [...COMPONENT_HEAD, "    let started = use_signal(|| Instant::now());", "    rsx! { div { \"count {count}\" } span { \"ready\" } }", "}", ""].join("\n"),
    },
    rationale:
      "With SSR the server renders one tree and the client hydrates it; a timestamp or random value rendered during that first pass differs between the two, and hydration fails or the tree is replaced.",
    fix: "Render the value after mount (`use_effect`/`onmounted`) or pass a seeded value from the server.",
    source: SOURCE,
  },
]

export const DIOXUS_PACK: StackPack = {
  id: "dioxus",
  title: "Dioxus",
  language: "rust",
  frameworks: ["dioxus"],
  priority: "P1",
  kind: "framework",
  detection: { dependencies: ["dioxus"], configFiles: [], conventions: [] },
  rules: RULES,
  semantic: {
    focus: [
      "components and signals: components defined per render, signal reads outside a reactive scope, clones that drop state",
      "target parity: web, desktop (webview) and mobile differences in assets, routing and assets bundling",
      "async: `use_resource`/`use_future` instead of blocking work in a component",
      "accessibility and SSR/hydration: semantic elements, `aria-*` attributes, deterministic first render",
    ],
    idioms: [
      "`#[component] fn Name() -> Element` is the component form",
      "`rsx! { ... }` renders DOM-like elements; `onclick` is an attribute on them",
      "`use_signal`/`use_resource` are the state and async primitives",
    ],
    contextRecipe: [
      "component modules that return `Element` and use `rsx!`",
      "router setup and the routes it declares",
      "the assets/configuration for each target (`Dioxus.toml`, `index.html`)",
    ],
  },
  corpus: {
    clean: [
      {
        id: "resource-driven-clean",
        files: [
          {
            path: "src/components/counter.rs",
            source: [...COMPONENT_HEAD, "    let data = use_resource(|| async { load_config().await });", "    rsx! { button { onclick: move |_| count += 1, \"{count}\" } }", "}", ""].join("\n"),
          },
        ],
      },
    ],
    defect: [
      {
        id: "blocking-in-component",
        files: [
          {
            path: "src/components/counter.rs",
            source: [...COMPONENT_HEAD, "    let data = std::fs::read_to_string(\"config.toml\").unwrap_or_default();", "    rsx! { div { \"{count}\" } }", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "blocking-in-component", path: "src/components/counter.rs" }],
      },
      {
        id: "div-click-no-role",
        files: [
          {
            path: "src/components/counter.rs",
            source: [...COMPONENT_HEAD, "    rsx! { div { onclick: move |_| count += 1, \"{count}\" } }", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "div-click-no-role", path: "src/components/counter.rs" }],
      },
      {
        id: "nondeterministic-in-rsx",
        files: [
          {
            path: "src/components/counter.rs",
            source: [...COMPONENT_HEAD, "    rsx! { div { \"count {count}\" } span { \"{SystemTime::now().elapsed().unwrap().as_secs()}\" } }", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "nondeterministic-in-rsx", path: "src/components/counter.rs" }],
      },
    ],
  },
  source: SOURCE,
  version: VERSION,
}
