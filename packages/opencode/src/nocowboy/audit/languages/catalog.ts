/**
 * Lightweight pack catalog.
 *
 * `CORE_RULES` must list every rule the audit can emit, but loading matchers and
 * examples at startup would defeat on-demand loading. This module duplicates
 * only the rule metadata (id, version, severity, detector, scope) and detection
 * inputs; the pack test asserts it stays in sync with the loaded packs.
 */

import type { FindingDetector, FindingSeverity } from "../finding"
import type { LanguageDetectionSpec, PackCallConfidence, ParserCapabilities } from "./types"

/** Structural twin of `AuditRule`, kept local so the catalog does not import the registry back. */
interface CatalogRule {
  language: string
  id: string
  version: string
  scope: string
  detector: FindingDetector
  autofixable: boolean
}

interface PackRuleDescriptor {
  id: string
  version: string
  severity: FindingSeverity
  detector: FindingDetector
  scope: string
  security: boolean
}

export interface PackDescriptor {
  language: string
  title: string
  detection: LanguageDetectionSpec
  parser: ParserCapabilities
  rules: readonly PackRuleDescriptor[]
  source: string
  version: string
}

const TS_SCOPE = "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"
const PY_SCOPE = "**/*.{py,pyi}"
const GO_SCOPE = "**/*.go"

function r(
  id: string,
  scope: string,
  severity: FindingSeverity,
  security: boolean,
  detector: FindingDetector = "deterministic",
): PackRuleDescriptor {
  return { id, version: "1.0.0", severity, detector, scope, security }
}

export const PACK_CATALOG: readonly PackDescriptor[] = [
  {
    language: "go",
    title: "Go",
    detection: { extensions: ["go"], manifests: ["go.mod", "go.sum", "go.work"] },
    parser: { parse: true, definitions: false, calls: false, confidence: "none" as PackCallConfidence },
    rules: [
      r("go-ignored-error", GO_SCOPE, "error", true),
      r("go-panic", GO_SCOPE, "error", false),
      r("go-default-http-client", GO_SCOPE, "warning", true),
      r("go-defer-in-loop", GO_SCOPE, "warning", false),
      r("go-context-todo", GO_SCOPE, "warning", false),
      r("go-goroutine-without-context", GO_SCOPE, "warning", false),
    ],
    source: "Go language specification; go vet; staticcheck rule set; Effective Go",
    version: "1.0.0",
  },
  {
    language: "python",
    title: "Python",
    detection: {
      extensions: ["py", "pyi"],
      manifests: ["pyproject.toml", "requirements.txt", "setup.py", "setup.cfg", "Pipfile", "Pipfile.lock"],
    },
    parser: { parse: true, definitions: false, calls: false, confidence: "none" as PackCallConfidence },
    rules: [
      r("py-mutable-default-argument", PY_SCOPE, "warning", false),
      r("py-bare-except", PY_SCOPE, "warning", false),
      r("py-dynamic-eval", PY_SCOPE, "error", true),
      r("py-pickle-load", PY_SCOPE, "critical", true),
      r("py-subprocess-shell-true", PY_SCOPE, "critical", true),
      r("py-unsafe-yaml-load", PY_SCOPE, "error", true),
    ],
    source: "books/25-black-hat-python.md; books/28-owasp-top-10.md; Python language reference; Bandit rule set",
    version: "1.0.0",
  },
  {
    language: "typescript",
    title: "TypeScript / JavaScript",
    detection: { extensions: ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"], manifests: ["package.json", "tsconfig.json", "jsconfig.json"] },
    parser: { parse: true, definitions: true, calls: true, confidence: "exact" as PackCallConfidence },
    rules: [
      r("ts-suppress-type-checking", TS_SCOPE, "warning", false),
      r("ts-dynamic-eval", TS_SCOPE, "error", true),
      r("ts-unsafe-html-sink", TS_SCOPE, "error", true),
      r("ts-throw-literal", TS_SCOPE, "warning", false),
      r("ts-hardcoded-secret", TS_SCOPE, "critical", true),
      r("ts-async-foreach", TS_SCOPE, "warning", false),
    ],
    source: "books/24-webapp-hackers-handbook.md; books/28-owasp-top-10.md; TypeScript compiler diagnostics; ESLint core rules",
    version: "1.0.0",
  },
]

/** Canonical language ids that have a pack, sorted. */
export const PACK_LANGUAGES: readonly string[] = PACK_CATALOG.map((pack) => pack.language).sort()

/** Registry entries contributed by the packs. Appended to `CORE_RULES`. */
export const LANGUAGE_PACK_RULES: readonly CatalogRule[] = PACK_CATALOG.flatMap((pack) =>
  pack.rules.map((rule) => ({
    language: pack.language,
    id: `language/${pack.language}/${rule.id}`,
    version: rule.version,
    scope: rule.scope,
    detector: rule.detector,
    autofixable: false,
  })),
)
