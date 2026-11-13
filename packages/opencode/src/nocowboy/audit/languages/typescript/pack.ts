/**
 * TypeScript/JavaScript pack.
 *
 * The pack covers the JS/TS family: tree-sitter has structured definitions and
 * exact call edges for ts, tsx, js and jsx, so graph-backed rules also apply.
 * Detection accepts the importer spellings (`mts`, `cts`, `mjs`, `cjs`).
 */

import { annotateRules, type LanguagePack } from "../types"
import { TYPESCRIPT_RULES } from "./rules"

const NOTES = {
  "ts-suppress-type-checking": {
    rationale: "A suppression hides the exact incompatibility the checker reported, so a later refactor cannot see the broken contract and the error moves to runtime.",
    fix: "Narrow with a type guard or a checked cast; if suppression is unavoidable use @ts-expect-error plus a written reason, never @ts-nocheck.",
  },
  "ts-native-enum": {
    rationale: "A native enum compiles to a runtime IIFE object, so the values survive tree-shaking and every importer carries the emitted code.",
    fix: "Use an `as const` object plus a union of its values; both are erased at compile time.",
  },
  "ts-double-cast": {
    rationale: "`as unknown as T` routes around the structural check entirely; the compiler is told the shape without any proof.",
    fix: "Validate the value at the boundary (Zod schema or a type guard) and return the narrowed type.",
  },
  "ts-dynamic-eval": {
    rationale: "eval and the Function constructor execute arbitrary strings in the current realm, defeating CSP and every input-validation layer above them.",
    fix: "Parse the data as JSON or dispatch through a lookup table keyed by an allowlisted name.",
  },
  "ts-unsafe-html-sink": {
    rationale: "innerHTML and dangerouslySetInnerHTML parse attacker-controlled markup, so a single untrusted value becomes script execution in the page origin.",
    fix: "Write textContent, or sanitize the fragment with an allowlist-based sanitizer before the sink.",
  },
  "ts-throw-literal": {
    rationale: "A literal throw has no stack and no type, so callers cannot distinguish expected failures from bugs and logging loses the origin.",
    fix: "Throw an Error subclass with a message and context, or return a typed result where the failure is expected.",
  },
  "ts-hardcoded-secret": {
    rationale: "A committed credential is copied into every clone and every cache; deleting it later does not un-leak it, so rotation is mandatory once found.",
    fix: "Read the value from the environment or a secret store and fail fast when it is absent; keep only a .env.example placeholder in the tree.",
  },
  "ts-async-foreach": {
    rationale: "forEach ignores the promise returned by an async callback, so the loop finishes before the work does and a rejection becomes an unhandled rejection.",
    fix: "Use for...of with await when order matters, or Promise.all(items.map(...)) when it does not.",
  },
} as const

export const typescriptPack: LanguagePack = {
  language: "typescript",
  title: "TypeScript / JavaScript",
  detection: {
    extensions: ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"],
    manifests: ["package.json", "tsconfig.json", "jsconfig.json"],
  },
  parser: { parse: true, definitions: true, calls: true, confidence: "exact" },
  security: [
    {
      rule: "ts-dynamic-eval",
      threat: "arbitrary code execution: a string crosses eval or the Function constructor",
      control: "parse data, dispatch through an allowlist, and keep CSP free of unsafe-eval",
    },
    {
      rule: "ts-unsafe-html-sink",
      threat: "cross-site scripting through markup parsed in the page origin",
      control: "write textContent or sanitize with an allowlist-based sanitizer",
    },
    {
      rule: "ts-hardcoded-secret",
      threat: "credential disclosure: the value is copied into every clone and cache",
      control: "read from the environment or secret store and rotate the leaked value",
    },
  ],
  rules: annotateRules(TYPESCRIPT_RULES, NOTES),
  idioms: [
    "type-check suppression instead of narrowing",
    "empty object type or global Object annotation where Record<string, unknown> is meant",
    "dynamic evaluation of string input",
    "HTML sinks fed with untrusted strings",
    "lossy error handling through literal throws",
    "credentials committed as object literals",
    "async work launched from forEach without awaiting",
    "module-scope state shared across requests",
    "boolean blind casts at the trust boundary",
    "environment values read at import time, before the process is configured",
    "timers and listeners registered without a matching cleanup",
  ],
  testConventions: [
    "Bun test with describe/test from `bun:test`",
    "one fixture pair (bad/good) per rule, asserted by the pack test",
    "temporary directories via mkdtemp for filesystem behaviour",
    "no network access in unit tests",
    "typecheck is part of the gate: a passing runtime test is not enough",
    "test files live next to the source as *.test.ts under the matching package",
    "DOM behaviour is asserted through textContent, never through rendered HTML strings",
  ],
  source: "books/24-webapp-hackers-handbook.md; books/28-owasp-top-10.md; TypeScript compiler diagnostics; ESLint core rules",
  version: "1.0.0",
}
