/**
 * Remix StackPack.
 *
 * A Remix route module is bundled for both the server and the browser; only
 * `loader`/`action` run exclusively on the server. The rules prove that split:
 * a secret-named `process.env` read and a module-scope DOM access ship to the
 * client, an action is a public POST endpoint that must validate its form, and
 * a loader that returns the environment object serializes secrets.
 */

import { sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/remix.json"

const VERSION = "1.0.0"

const SECRET_ENV = /\bprocess\.env\.[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PRIVATE_KEY|API_KEY|KEY)\b/g
const MODULE_DOM = /^(?:const|let|var)\s+\w+[^=\n]*=\s*(?:window|document)\./gm
const FORM_DATA = /\b(?:request|formData)\.formData\s*\(|\bformData\s*\(/
const WRITE =
  /\b(?:prisma|db|knex|sql)\.\w+\.(?:create|update|delete|upsert|insert)\b|\b(?:prisma|db)\.(?:create|update|delete|upsert|insert)\s*\(/
const VALIDATION = /\b(?:safeParse|\.parse\s*\(|z\.object|valibot|schema\.)/
const ENV_RETURN = /\breturn\s+json\(\s*process\.env\b|\breturn\s*\{[^}\n]*\.\.\.process\.env/g

function isRouteModule(path: string): boolean {
  return /(?:^|\/)app\/routes\/.+\.(?:tsx?|jsx?)$/.test(path)
}

function actionUnvalidated(source: string): StackRuleMatch[] {
  if (!/\bexport\s+(?:async\s+)?function\s+action\b|\bexport\s+const\s+action\b/.test(source)) return []
  if (!FORM_DATA.test(source) || !WRITE.test(source) || VALIDATION.test(source)) return []
  const index = source.search(/\bexport\s+(?:async\s+)?function\s+action\b|\bexport\s+const\s+action\b/)
  return [{ line: source.slice(0, index).split("\n").length, evidence: "action without validation" }]
}

const RULES: StackRule[] = [
  {
    id: "client-process-env-secret",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "remix app/routes/** route modules",
    message: "A route module reads a secret-named `process.env` variable in client-bundled code",
    match: whenPath(
      (path) => isRouteModule(path),
      (file) => sourceMatches(file.source, SECRET_ENV),
    ),
    examples: FIXTURES.examples["client-process-env-secret"],
    rationale:
      "Only `loader`/`action` are server-only; the component body of a route module is part of the client bundle, where `process.env` is replaced or undefined.",
    fix: "Read the secret in `loader` and return only the derived value, or use a `.server` module.",
    source: "Remix documentation: route modules and server-only code",
  },
  {
    id: "module-scope-window",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "remix app/routes/** route modules",
    message: "A route module reads `window`/`document` at module scope, which crashes during SSR",
    match: whenPath(
      (path) => isRouteModule(path),
      (file) => sourceMatches(file.source, MODULE_DOM),
    ),
    examples: FIXTURES.examples["module-scope-window"],
    rationale:
      "Remix renders the route on the server first; a module-scope `window`/`document` access throws before the component mounts.",
    fix: "Read the browser value inside `useEffect` or behind a `typeof window !== \"undefined\"` guard.",
    source: "Remix documentation: browser-only code and SSR",
  },
  {
    id: "action-unvalidated",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "remix app/routes/** actions",
    message: "A route action writes a `formData()` payload without validating it",
    match: whenPath(
      (path) => isRouteModule(path),
      (file) => actionUnvalidated(file.source),
    ),
    examples: FIXTURES.examples["action-unvalidated"],
    rationale:
      "An action is invoked by any client that can POST the route; a raw form value that reaches a write lets the client choose any column.",
    fix: "Validate the form data with a schema and write only the parsed fields.",
    source: "Remix documentation: actions and form data",
  },
  {
    id: "loader-secret-return",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "remix app/routes/** loaders",
    message: "A loader returns the environment object, serializing secrets into the page data",
    match: whenPath(
      (path) => isRouteModule(path),
      (file) => sourceMatches(file.source, ENV_RETURN),
    ),
    examples: FIXTURES.examples["loader-secret-return"],
    rationale:
      "Everything a loader returns is serialized into the route data; returning `process.env` ships every secret to the browser.",
    fix: "Return only the specific public values the route needs.",
    source: "Remix documentation: loaders and serialization",
  },
]

export const REMIX_PACK: StackPack = {
  id: "remix",
  title: "Remix",
  language: "typescript",
  frameworks: ["@remix-run/react", "@remix-run/node"],
  priority: "P1",
  kind: "framework",
  detection: {
    dependencies: ["@remix-run/react", "@remix-run/node"],
    configFiles: ["remix.config.js", "remix.config.ts"],
    conventions: ["(?:^|/)app/routes/.+\\.(?:tsx?|jsx?)$"],
  },
  rules: RULES,
  semantic: {
    focus: [
      "server/client split: which module body ships to the browser",
      "action validation and loader serialization",
      "SSR safety of module-scope browser APIs",
    ],
    idioms: [
      "a route module is bundled for both server and browser",
      "`loader` and `action` are the server-only entry points",
      "a loader return value is serialized into the route data",
    ],
    contextRecipe: [
      "the route module and its loader/action",
      "the form that posts to the action",
      "the server-only module the route imports",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Remix documentation: route modules, loaders, actions",
  version: VERSION,
}
