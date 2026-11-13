/**
 * The single language catalog.
 *
 * One entry per language ties together everything the audit knows about it:
 * detection inputs, parser capabilities, adapters, rule metadata and the
 * manifests of languages the audit can recognise but does not cover. Detection
 * (`detect.ts`) and rule registration (`registry.ts`) read this catalog instead
 * of keeping their own extension/manifest lists, so adding a language is one
 * edit rather than several lists that can drift apart.
 *
 * The catalog stays lightweight: it carries metadata and fixture *paths*, never
 * matcher functions or examples. Loading it must not import a pack module.
 */

import type { FindingDetector, FindingSeverity } from "../finding"
import { PYTHON_EXTENSIONS, TYPESCRIPT_EXTENSIONS } from "./boundary/catalog"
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

/** An adapter that reads this language and the fixture pair that proves it. */
export interface PackAdapterDescriptor {
  /** Stable adapter id, unique across the catalog. */
  id: string
  kind: "rule-scanner" | "trust-boundary"
  /** Extensions the adapter reads, without the leading dot. */
  extensions: readonly string[]
  /**
   * Repository-relative bad/good fixture pair for adapters whose fixtures are
   * files. Rule-scanner adapters use the pack's inline rule examples instead.
   */
  fixtures: readonly AdapterFixture[]
}

interface AdapterFixture {
  ruleId: string
  /** Repository-relative path to a fixture the adapter must flag. */
  bad: string
  /** Repository-relative path to a fixture the adapter must not flag. */
  good: string
}

export interface PackDescriptor {
  language: string
  title: string
  detection: LanguageDetectionSpec
  parser: ParserCapabilities
  adapters: readonly PackAdapterDescriptor[]
  rules: readonly PackRuleDescriptor[]
  source: string
  version: string
}

const TS_SCOPE = "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"
const PY_SCOPE = "**/*.{py,pyi}"
const GO_SCOPE = "**/*.go"
const SHELL_SCOPE = "**/*.{bash,sh,zsh}"

const BOUNDARY_RULE = "boundary/unvalidated-input"
const TS_BOUNDARY_EXTENSIONS = [...TYPESCRIPT_EXTENSIONS].sort()
const PY_BOUNDARY_EXTENSIONS = [...PYTHON_EXTENSIONS].sort()

function r(
  id: string,
  scope: string,
  severity: FindingSeverity,
  security: boolean,
  detector: FindingDetector = "deterministic",
): PackRuleDescriptor {
  return { id, version: "1.0.0", severity, detector, scope, security }
}

const TS_EXTENSIONS = ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"] as const
const PY_EXTENSIONS = ["py", "pyi"] as const
const GO_EXTENSIONS = ["go"] as const
const SHELL_EXTENSIONS = ["bash", "sh", "zsh"] as const

export const PACK_CATALOG: readonly PackDescriptor[] = [
  {
    language: "go",
    title: "Go",
    detection: { extensions: GO_EXTENSIONS, manifests: ["go.mod", "go.sum", "go.work"] },
    parser: { parse: true, definitions: false, calls: false, confidence: "none" as PackCallConfidence },
    adapters: [
      { id: "go-rule-scanner", kind: "rule-scanner", extensions: GO_EXTENSIONS, fixtures: [] },
    ],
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
      extensions: PY_EXTENSIONS,
      manifests: ["pyproject.toml", "requirements.txt", "setup.py", "setup.cfg", "Pipfile", "Pipfile.lock"],
    },
    parser: { parse: true, definitions: false, calls: false, confidence: "none" as PackCallConfidence },
    adapters: [
      { id: "python-rule-scanner", kind: "rule-scanner", extensions: PY_EXTENSIONS, fixtures: [] },
      {
        id: "python-trust-boundary",
        kind: "trust-boundary",
        extensions: PY_BOUNDARY_EXTENSIONS,
        fixtures: [
          {
            ruleId: BOUNDARY_RULE,
            bad: "packages/opencode/test/nocowboy/audit/boundary/fixtures/python-unvalidated.py",
            good: "packages/opencode/test/nocowboy/audit/boundary/fixtures/python-validated.py",
          },
        ],
      },
    ],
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
    language: "rust",
    title: "Rust",
    detection: {
      extensions: ["rs"],
      manifests: ["Cargo.toml"],
    },
    parser: { parse: true, definitions: false, calls: false, confidence: "none" as PackCallConfidence },
    adapters: [
      { id: "rust-rule-scanner", kind: "rule-scanner", extensions: ["rs"], fixtures: [] },
    ],
    rules: [
      r("rust-todo", "**/*.rs", "error", false),
      r("rust-mem-forget", "**/*.rs", "warning", false),
      r("rust-unsafe-without-safety-comment", "**/*.rs", "warning", false),
      r("rust-let-underscore", "**/*.rs", "error", false),
      r("rust-silent-error-arm", "**/*.rs", "error", false),
      r("rust-std-mutex-in-async", "**/*.rs", "warning", false),
      r("rust-boxed-error", "**/*.rs", "warning", false),
      r("rust-unbounded-channel", "**/*.rs", "warning", false),
    ],
    source: "The Rust Programming Language; Clippy lint groups; Tokio documentation",
    version: "1.0.0",
  },
  {
    language: "shell",
    title: "Shell (bash, sh, zsh)",
    detection: { extensions: SHELL_EXTENSIONS, manifests: [".shellcheckrc"] },
    parser: { parse: true, definitions: false, calls: false, confidence: "none" as PackCallConfidence },
    adapters: [
      { id: "shell-rule-scanner", kind: "rule-scanner", extensions: SHELL_EXTENSIONS, fixtures: [] },
    ],
    rules: [
      r("sh-rm-rf-unquoted-variable", SHELL_SCOPE, "error", true),
      r("sh-curl-pipe-shell", SHELL_SCOPE, "critical", true),
      r("sh-chmod-777", SHELL_SCOPE, "warning", true),
      r("sh-eval-downloaded", SHELL_SCOPE, "error", true),
      r("sh-publish-without-errexit", SHELL_SCOPE, "warning", false),
    ],
    source: "POSIX Shell Command Language; Bash Reference Manual; ShellCheck rule set (SC2086, SC2091, SC2164)",
    version: "1.0.0",
  },
  {
    language: "typescript",
    title: "TypeScript / JavaScript",
    detection: {
      extensions: TS_EXTENSIONS,
      manifests: ["package.json", "tsconfig.json", "jsconfig.json"],
    },
    parser: { parse: true, definitions: true, calls: true, confidence: "exact" as PackCallConfidence },
    adapters: [
      { id: "typescript-rule-scanner", kind: "rule-scanner", extensions: TS_EXTENSIONS, fixtures: [] },
      {
        id: "typescript-trust-boundary",
        kind: "trust-boundary",
        extensions: TS_BOUNDARY_EXTENSIONS,
        fixtures: [
          {
            ruleId: BOUNDARY_RULE,
            bad: "packages/opencode/test/nocowboy/audit/boundary/fixtures/http-unvalidated.ts",
            good: "packages/opencode/test/nocowboy/audit/boundary/fixtures/http-validated.ts",
          },
        ],
      },
    ],
    rules: [
      r("ts-suppress-type-checking", TS_SCOPE, "warning", false),
      r("ts-native-enum", TS_SCOPE, "warning", false),
      r("ts-double-cast", TS_SCOPE, "error", false),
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

/** Extension -> pack language, derived from the catalog detection specs. */
export const PACK_EXTENSION_LANGUAGE: ReadonlyMap<string, string> = new Map(
  PACK_CATALOG.flatMap((pack) => pack.detection.extensions.map((extension) => [extension, pack.language] as const)),
)

/** Manifest base name -> pack language, derived from the catalog detection specs. */
const PACK_MANIFEST_LANGUAGE: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(
    PACK_CATALOG.flatMap((pack) => pack.detection.manifests.map((manifest) => [manifest, pack.language] as const)),
  ),
)

/** LANGUAGES the audit recognises but has no pack for, with their manifests. */
interface UnsupportedManifestLanguage {
  language: string
  manifests: readonly string[]
}

export const UNSUPPORTED_LANGUAGE_MANIFESTS: readonly UnsupportedManifestLanguage[] = [
  { language: "java", manifests: ["pom.xml", "build.gradle"] },
  { language: "kotlin", manifests: ["build.gradle.kts"] },
  { language: "php", manifests: ["composer.json"] },
  { language: "ruby", manifests: ["Gemfile"] },
  { language: "swift", manifests: ["Package.swift"] },
]

/** Manifests matched by suffix, e.g. every `*.csproj` is C#. */
interface ManifestSuffixLanguage {
  suffix: string
  language: string
}

export const MANIFEST_SUFFIX_LANGUAGES: readonly ManifestSuffixLanguage[] = [
  { suffix: ".csproj", language: "csharp" },
]

/**
 * Every manifest base name the detector knows, covered or not. One map, so a
 * manifest can never be claimed by two languages or silently dropped.
 */
export const DETECTED_MANIFEST_LANGUAGE: Readonly<Record<string, string>> = Object.freeze({
  ...PACK_MANIFEST_LANGUAGE,
  ...Object.fromEntries(
    UNSUPPORTED_LANGUAGE_MANIFESTS.flatMap((entry) =>
      entry.manifests.map((manifest) => [manifest, entry.language] as const),
    ),
  ),
})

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
