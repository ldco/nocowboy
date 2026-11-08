/**
 * Bun StackPack.
 *
 * Bun build exposes `BUN_PUBLIC_*` to the browser bundle and its `define` map
 * replaces identifiers textually. The two rules prove the same boundary the
 * Vite pack proves for its runner: a public-prefixed secret and a spread of
 * `process.env` into the client build.
 */

import { lineText, sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/bun.json"

const VERSION = "1.0.0"

const PUBLIC_SECRET = /\bBUN_PUBLIC_[A-Z0-9_]*(?:SECRET|PASSWORD|PRIVATE_KEY)\b/g
const DEFINE_SPREAD = /define\s*:\s*\{[^}]*\.\.\.process\.env/g

function isSource(path: string): boolean {
  return /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/.test(path)
}

function buildDefineSpread(source: string): StackRuleMatch[] {
  if (!/\bBun\s*\.\s*build\s*\(/.test(source)) return []
  const match = new RegExp(DEFINE_SPREAD.source).exec(source)
  if (!match) return []
  return [{ line: source.slice(0, match.index).split("\n").length, evidence: lineText(source, match.index) }]
}

const RULES: StackRule[] = [
  {
    id: "public-secret",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Bun client environment (`BUN_PUBLIC_*`)",
    message: "A `BUN_PUBLIC_` variable with a secret-like name is inlined into the client bundle",
    match: whenPath(
      (path) => isSource(path),
      (file) => sourceMatches(file.source, PUBLIC_SECRET),
    ),
    examples: FIXTURES.examples["public-secret"],
    rationale:
      "Bun's bundler inlines `BUN_PUBLIC_*` into the client output; a secret in that namespace ships to the browser.",
    fix: "Keep the secret server-side and expose only a derived public value.",
    source: "Bun documentation: environment variables and the bundler",
  },
  {
    id: "build-define-env",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Bun.build define map",
    message: "`Bun.build` spreads `process.env` into `define`, publishing the build environment",
    match: whenPath((path) => isSource(path), (file) => buildDefineSpread(file.source)),
    examples: FIXTURES.examples["build-define-env"],
    rationale:
      "`define` replaces identifiers in the client output; spreading `process.env` publishes build-machine values, including secrets.",
    fix: "Name each public constant explicitly and never spread the environment into `define`.",
    source: "Bun documentation: Bun.build define",
  },
]

export const BUN_PACK: StackPack = {
  id: "bun",
  title: "Bun runtime",
  language: "typescript",
  frameworks: ["bun"],
  priority: "P0",
  kind: "runtime",
  detection: {
    dependencies: ["bun-types", "@types/bun"],
    configFiles: ["bunfig.toml"],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "client exposure: `BUN_PUBLIC_*` and the `define` map",
      "runtime parity: a Node-only API used under Bun",
      "the build config and what it inlines",
    ],
    idioms: [
      "`BUN_PUBLIC_*` is inlined into the client bundle",
      "`define` replaces identifiers textually",
    ],
    contextRecipe: [
      "`bunfig.toml` and the build script",
      "the module that reads the public env value",
      "the entry point passed to `Bun.build`",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Bun documentation: environment variables and Bun.build",
  version: VERSION,
}
