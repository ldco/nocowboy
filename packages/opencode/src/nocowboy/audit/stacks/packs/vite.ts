/**
 * Vite StackPack.
 *
 * Vite inlines every `import.meta.env.VITE_*` value into the client bundle and
 * its `define` option replaces identifiers at build time. The two rules prove
 * that boundary: a secret-named `VITE_` variable is public, and spreading
 * `process.env` into `define` publishes the whole build environment.
 */

import { sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/vite.json"

const VERSION = "1.0.0"

const PUBLIC_SECRET = /\bVITE_[A-Z0-9_]*(?:SECRET|PASSWORD|PRIVATE_KEY)\b/g
const DEFINE_SPREAD = /define\s*:\s*\{[^}]*\.\.\.process\.env/g

function isConfig(path: string): boolean {
  return /(?:^|\/)vite\.config\.(?:ts|js|mjs|mts|cjs)$/.test(path)
}

function isSource(path: string): boolean {
  return /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|vue|svelte)$/.test(path)
}

const RULES: StackRule[] = [
  {
    id: "public-secret",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Vite client environment (`import.meta.env.VITE_*`)",
    message: "A `VITE_` variable with a secret-like name is inlined into the client bundle",
    match: whenPath(
      (path) => isSource(path),
      (file) => sourceMatches(file.source, PUBLIC_SECRET),
    ),
    examples: FIXTURES.examples["public-secret"],
    rationale:
      "Vite replaces every `import.meta.env.VITE_*` reference with a literal at build time; the value ships to every browser.",
    fix: "Keep the secret server-side and expose only a derived public value.",
    source: "Vite documentation: env variables and client exposure",
  },
  {
    id: "define-env-spread",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Vite config `define` option",
    message: "The Vite config spreads `process.env` into `define`, publishing the build environment",
    match: whenPath((path) => isConfig(path), (file) => sourceMatches(file.source, DEFINE_SPREAD)),
    examples: FIXTURES.examples["define-env-spread"],
    rationale:
      "Every identifier under `define` is textually replaced in the client build; spreading `process.env` injects build-machine values, including secrets, into the bundle.",
    fix: "Name each public constant explicitly and never spread the environment into `define`.",
    source: "Vite documentation: define option",
  },
]

export const VITE_PACK: StackPack = {
  id: "vite",
  title: "Vite",
  language: "typescript",
  frameworks: ["vite"],
  priority: "P1",
  kind: "runtime",
  detection: {
    dependencies: ["vite"],
    configFiles: ["vite.config.ts", "vite.config.js", "vite.config.mjs", "vite.config.mts", "vite.config.cjs"],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "client exposure: build-time env values and the `define` map",
      "SSR versus client build: server-only modules imported from the client graph",
      "bundle configuration: target, minification and sourcemaps in production",
    ],
    idioms: [
      "`import.meta.env.VITE_*` is compiled into the client bundle",
      "`define` replaces identifiers textually",
      "the client graph must not import a server-only module",
    ],
    contextRecipe: [
      "`vite.config.ts` and its `define`/`envPrefix`",
      "the module that reads `import.meta.env`",
      "the entry HTML and the client graph it builds",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Vite documentation: env variables and define",
  version: VERSION,
}
