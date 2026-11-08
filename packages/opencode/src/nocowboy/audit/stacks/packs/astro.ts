/**
 * Astro StackPack.
 *
 * Astro ships zero JavaScript by default, so the audit surface is exactly the
 * places that opt back in: `set:html` trusts markup, a prerendered page cannot
 * read the request, and an interactive framework component without a
 * `client:*` directive renders once and then stays inert.
 */

import { sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/astro.json"

const VERSION = "1.0.0"

const SET_HTML = /\bset:html\s*=/g
const COMPONENT_IMPORT = /import\s+(\w+)\s+from\s+["'][^"']+\.(?:tsx|jsx|vue|svelte)["']/g

function isAstro(path: string): boolean {
  return /\.astro$/.test(path)
}

function prerenderRequest(source: string): StackRuleMatch[] {
  if (!/prerender\s*=\s*true/.test(source)) return []
  if (!/\bAstro\.(?:request|cookies)\b/.test(source)) return []
  const index = source.search(/prerender\s*=\s*true/)
  return [{ line: source.slice(0, index).split("\n").length, evidence: "prerender = true with Astro.request/cookies" }]
}

function islandsWithoutDirective(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  for (const imported of source.matchAll(COMPONENT_IMPORT)) {
    const name = imported[1]
    if (!name) continue
    const usage = new RegExp(`<${name}\\b[^>]*>`, "g")
    for (const tag of source.matchAll(usage)) {
      if (/\bclient:/.test(tag[0])) continue
      out.push({ line: source.slice(0, tag.index).split("\n").length, evidence: tag[0].trim() })
    }
  }
  return out
}

const RULES: StackRule[] = [
  {
    id: "set-html",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Astro templates",
    message: "`set:html` renders untrusted markup and can execute injected HTML",
    match: whenPath(
      (path) => isAstro(path),
      (file) => sourceMatches(file.source, SET_HTML),
    ),
    examples: FIXTURES.examples["set-html"],
    rationale:
      "`set:html` assigns its value as HTML; data that crosses a trust boundary becomes executable markup in the page.",
    fix: "Render the value as text, or sanitize it with a dedicated HTML sanitizer before binding.",
    source: "Astro documentation: set:html and markup safety",
  },
  {
    id: "prerender-request",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Astro pages with `prerender = true`",
    message: "A prerendered Astro page reads the request, which does not exist at build time",
    match: whenPath(
      (path) => isAstro(path),
      (file) => prerenderRequest(file.source),
    ),
    examples: FIXTURES.examples["prerender-request"],
    rationale:
      "A prerendered page is rendered once at build time; `Astro.request` and `Astro.cookies` are not the live request then, so the output is wrong.",
    fix: "Remove `prerender = true` or stop reading the request in the page.",
    source: "Astro documentation: on-demand rendering and prerender",
  },
  {
    id: "island-client-directive-missing",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Astro pages rendering framework components",
    message: "A framework component is rendered without a `client:*` directive, so it never hydrates",
    match: whenPath(
      (path) => isAstro(path),
      (file) => islandsWithoutDirective(file.source),
    ),
    examples: FIXTURES.examples["island-client-directive-missing"],
    rationale:
      "Astro renders a framework component to static HTML on the server; without a `client:*` directive no island script is emitted and the component is inert.",
    fix: "Add the narrowest hydration directive (`client:load`, `client:idle`, `client:visible`, ...) or keep the component static on purpose.",
    source: "Astro documentation: client directives and islands",
  },
]

export const ASTRO_PACK: StackPack = {
  id: "astro",
  title: "Astro",
  language: "typescript",
  frameworks: ["astro"],
  priority: "P1",
  kind: "framework",
  detection: {
    dependencies: ["astro"],
    configFiles: ["astro.config.mjs", "astro.config.ts", "astro.config.js", "astro.config.mts"],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "island hydration: a component that needs interactivity but has no `client:*`",
      "raw HTML sinks: `set:html` and untrusted markup",
      "prerender versus request state",
    ],
    idioms: [
      "Astro pages are server-rendered to static HTML by default",
      "`client:*` decides when an island hydrates",
      "`set:html` assigns HTML, not text",
    ],
    contextRecipe: [
      "the page frontmatter and its component imports",
      "the island component and the props it receives",
      "the content collection entry the page renders",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Astro documentation: islands, client directives, prerender",
  version: VERSION,
}
