/**
 * Leptos StackPack.
 *
 * Leptos renders the same `view!` on the server (SSR) and in the browser
 * (hydration). Three defects follow from that: a `#[server]` function that
 * blocks pins the async runtime that every request shares, a `<div on:click>`
 * in a template is not a control once it reaches the DOM, and a value that is
 * not reproducible (clock, randomness) makes the server render and the client
 * hydration disagree. CSRF on server functions is a server concern and stays in
 * the semantic recipe: the rule set here cannot see the middleware stack.
 */

import { blockBodies, lineAt, lineText, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"
import { blockingInBody, isRustSource, markedBlock } from "./shared"

const VERSION = "1.0.0"
const SOURCE =
  "Leptos documentation and book: server functions, view! macros, SSR and hydration, accessibility"

const SERVER_FN = /fn\s+[A-Za-z_]\w*\s*\([^{};]*\)[^{};]*\{/
const SERVER_MARKER = /#\[server/
const VIEW = /view!\s*\{/
const NONDETERMINISTIC = /\{\s*(?:rand::|SystemTime::now)/
/** An opening tag: its name and its own attribute text, up to `>`. */
const OPEN_TAG = /<([a-z][a-z0-9-]*)\b([^<>]*)>/g

function blockingInServerFn(source: string): StackRuleMatch[] {
  if (!SERVER_MARKER.test(source)) return []
  return blockBodies(source, SERVER_FN)
    .filter((block) => markedBlock(source, block.start, SERVER_MARKER))
    .flatMap((block) => blockingInBody(source, block.open, block.body))
}

function divClickWithoutRole(source: string): StackRuleMatch[] {
  const matches: StackRuleMatch[] = []
  for (const block of blockBodies(source, VIEW)) {
    // `on:click` lives inside the opening tag's attributes, so the tag that
    // carries it is the element that owns the handler — never a parent.
    for (const tag of block.body.matchAll(new RegExp(OPEN_TAG.source, "g"))) {
      if (tag[1] !== "div") continue
      const attributes = tag[2] ?? ""
      if (!/\bon:click\s*=/.test(attributes)) continue
      if (/\brole\s*=|\btabindex\s*=/.test(attributes)) continue
      const index = block.open + 1 + tag.index
      matches.push({ line: lineAt(source, index), evidence: lineText(source, index) })
    }
  }
  return matches
}

function nondeterministicInView(source: string): StackRuleMatch[] {
  const matches: StackRuleMatch[] = []
  for (const block of blockBodies(source, VIEW)) {
    const match = NONDETERMINISTIC.exec(block.body)
    if (!match) continue
    const index = block.open + 1 + match.index
    matches.push({ line: lineAt(source, index), evidence: lineText(source, index) })
  }
  return matches
}

const COMPONENT_HEAD = [
  "use leptos::prelude::*;",
  "",
  "#[component]",
  "pub fn Counter() -> impl IntoView {",
  "    let (count, set_count) = signal(0);",
]

const RULES: StackRule[] = [
  {
    id: "blocking-in-server-fn",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "leptos `#[server]` functions",
    message: "A server function performs a blocking call on the async runtime",
    match: whenPath(isRustSource, (file) => blockingInServerFn(file.source)),
    examples: {
      path: "src/server/data.rs",
      bad: ["#[server(SaveState)]", "pub async fn save_state(state: State) -> Result<(), ServerFnError> {", "    std::fs::write(\"state.json\", state.body)?;", "    Ok(())", "}", ""].join("\n"),
      good: ["#[server(SaveState)]", "pub async fn save_state(state: State) -> Result<(), ServerFnError> {", "    tokio::fs::write(\"state.json\", state.body).await?;", "    Ok(())", "}", ""].join("\n"),
    },
    rationale:
      "A server function runs on the shared async runtime; a synchronous filesystem write occupies a worker for its whole duration and delays every other request on that worker.",
    fix: "Use the async equivalent (`tokio::fs`, `reqwest`) or offload with `spawn_blocking`.",
    source: SOURCE,
  },
  {
    id: "div-click-no-role",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "leptos `view!` interactive elements",
    message: "A `div` has an `on:click` handler but no interactive role",
    match: whenPath(isRustSource, (file) => divClickWithoutRole(file.source)),
    examples: {
      path: "src/components/counter.rs",
      bad: [...COMPONENT_HEAD, "    view! { <div on:click=move |_| set_count.update(|n| *n += 1)>{count}</div> }", "}", ""].join("\n"),
      good: [...COMPONENT_HEAD, "    view! { <button on:click=move |_| set_count.update(|n| *n += 1)>{count}</button> }", "}", ""].join("\n"),
    },
    rationale:
      "Leptos renders to DOM: a clickable `div` reaches the browser with no role and no tab stop, so keyboard and screen-reader users cannot operate it.",
    fix: "Render a `<button>` (or an `<a>` for navigation); if a `div` is required, add `role`, `tabindex` and an `on:keydown` handler.",
    source: SOURCE,
  },
  {
    id: "nondeterministic-in-view",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "leptos `view!` under SSR and hydration",
    message: "The rendered view interpolates wall-clock or random state, so SSR and hydration disagree",
    match: whenPath(isRustSource, (file) => nondeterministicInView(file.source)),
    examples: {
      path: "src/components/counter.rs",
      bad: [...COMPONENT_HEAD, "    view! { <p>{SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs()}</p> }", "}", ""].join("\n"),
      good: [...COMPONENT_HEAD, "    let started = signal(Instant::now());", "    view! { <p>\"ready\"</p> }", "}", ""].join("\n"),
    },
    rationale:
      "The server renders the first tree and the browser hydrates it; a timestamp or random value rendered during that pass cannot match, so Leptos either warns about a hydration mismatch or replaces the subtree.",
    fix: "Read the value in an effect after mount, or pass a server-generated value down as a prop.",
    source: SOURCE,
  },
]

export const LEPTOS_PACK: StackPack = {
  id: "leptos",
  title: "Leptos",
  language: "rust",
  frameworks: ["leptos"],
  priority: "P1",
  kind: "framework",
  detection: { dependencies: ["leptos"], configFiles: [], conventions: [] },
  rules: RULES,
  semantic: {
    focus: [
      "signals and reactivity: derived signals instead of effects that copy state, owners and scopes that drop on navigation",
      "SSR/hydration: deterministic first render, `Suspense` boundaries, resources awaited consistently",
      "server functions: input validation, authorization and CSRF on every `#[server]` call",
      "routing and WASM: route definitions, bundle size, assets and accessibility of the rendered markup",
    ],
    idioms: [
      "`#[server]` marks a function the client calls over HTTP; it runs on the server runtime",
      "`view! { ... }` produces DOM-like markup with `on:click`-style event attributes",
      "`signal()`/`Resource` are the reactive primitives; `Suspense` carries the loading state",
    ],
    contextRecipe: [
      "components that return `impl IntoView` through `view!`",
      "`#[server]` functions and their return types",
      "the router and the SSR entry (`main.rs`, `lib.rs`)",
    ],
  },
  corpus: {
    clean: [
      {
        id: "semantic-view-clean",
        files: [
          {
            path: "src/components/counter.rs",
            source: [...COMPONENT_HEAD, "    view! { <button on:click=move |_| set_count.update(|n| *n += 1)>{count}</button> }", "}", ""].join("\n"),
          },
          {
            path: "src/server/data.rs",
            source: ["#[server(SaveState)]", "pub async fn save_state(state: State) -> Result<(), ServerFnError> {", "    tokio::fs::write(\"state.json\", state.body).await?;", "    Ok(())", "}", ""].join("\n"),
          },
        ],
      },
    ],
    defect: [
      {
        id: "blocking-in-server-fn",
        files: [
          {
            path: "src/server/data.rs",
            source: ["#[server(SaveState)]", "pub async fn save_state(state: State) -> Result<(), ServerFnError> {", "    std::fs::write(\"state.json\", state.body)?;", "    Ok(())", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "blocking-in-server-fn", path: "src/server/data.rs" }],
      },
      {
        id: "div-click-no-role",
        files: [
          {
            path: "src/components/counter.rs",
            source: [...COMPONENT_HEAD, "    view! { <div on:click=move |_| set_count.update(|n| *n += 1)>{count}</div> }", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "div-click-no-role", path: "src/components/counter.rs" }],
      },
      {
        id: "nondeterministic-in-view",
        files: [
          {
            path: "src/components/counter.rs",
            source: [...COMPONENT_HEAD, "    view! { <p>{SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs()}</p> }", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "nondeterministic-in-view", path: "src/components/counter.rs" }],
      },
    ],
  },
  source: SOURCE,
  version: VERSION,
}
