/**
 * Language capability matrix for graph-backed audit rules.
 *
 * The audit must never silently skip a source file. Tree-sitter in
 * `@nocowboy/indexing` recognises ~40 extensions, but structured AST extraction
 * (`tree-sitter/ast.ts`) provides definitions and call edges only for
 * TS/JS/TSX. This module is the single source of truth for that boundary:
 * rules consult it before expecting symbols, and the report renders it next to
 * the coverage so an unsupported file is a visible entry, not a hole.
 *
 * `parse` means "the audit adapter has a tree-sitter route for this extension".
 * `definitions`/`calls` mean the structured extractor can produce them.
 * `confidence` is the best call-edge confidence the adapter can produce; rules
 * that need proof use only `exact`.
 *
 * Pure except for the coverage walk, which only reads directory entries.
 */

import { readdirSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { isAuditArtifactPath } from "./artifacts"
import { extensions } from "@nocowboy/indexing"

export type CallConfidence = "exact" | "heuristic" | "none"

export interface LanguageCapability {
  /** File extension without the leading dot, e.g. `ts`. */
  extension: string
  /** Canonical audit language id, e.g. `typescript`. */
  language: string
  /** The audit adapter has a tree-sitter route for this extension. */
  parse: boolean
  /** Structured definitions are available. */
  definitions: boolean
  /** Call edges are available. */
  calls: boolean
  /** Best call-edge confidence; `none` when calls are unavailable. */
  confidence: CallConfidence
}

/** Extensions with structured definitions and call edges in the AST adapter. */
export const STRUCTURED_EXTENSIONS: ReadonlySet<string> = new Set(["ts", "tsx", "js", "jsx"])

/**
 * Importer extensions that are JavaScript/TypeScript in spirit but have no
 * parser route in `loadRequiredLanguageParsers`, so the adapter cannot read
 * their structure. They are listed explicitly to keep coverage honest.
 */
const UNROUTED_EXTENSIONS: Readonly<Record<string, string>> = {
  mts: "typescript",
  cts: "typescript",
  mjs: "javascript",
  cjs: "javascript",
  // `.pyi` stubs are Python in detection, but the parser route is `.py` only.
  pyi: "python",
}

/** Canonical language ids for the extensions the harness actually meets. */
const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  bash: "shell",
  sh: "shell",
  zsh: "shell",
  js: "javascript",
  jsx: "javascript",
  ts: "typescript",
  tsx: "typescript",
  py: "python",
  rs: "rust",
  go: "go",
  c: "c",
  h: "c",
  cpp: "cpp",
  hpp: "cpp",
  cs: "csharp",
  rb: "ruby",
  java: "java",
  php: "php",
  swift: "swift",
  kt: "kotlin",
  kts: "kotlin",
  scala: "scala",
  ml: "ocaml",
  mli: "ocaml",
  sol: "solidity",
  toml: "toml",
  vue: "vue",
  lua: "lua",
  rdl: "systemrdl",
  tla: "tlaplus",
  zig: "zig",
  ejs: "embedded-template",
  erb: "embedded-template",
  el: "elisp",
  ex: "elixir",
  exs: "elixir",
  htm: "html",
  html: "html",
  md: "markdown",
  markdown: "markdown",
  rst: "rst",
  yaml: "yaml",
  yml: "yaml",
  sql: "sql",
  css: "css",
  json: "json",
}

/**
 * Documentation, data and style files are not programming languages; the graph
 * and language-pack rules would drown in them. They stay in the matrix (so the
 * report can name them) but the coverage walk does not treat them as source
 * files. They are audited by the separate deterministic asset scope instead
 * (`audit/rules/assets/`): exclusion from the graph is not a blind spot.
 */
export const NON_CODE_EXTENSIONS: ReadonlySet<string> = new Set([
  "css",
  "htm",
  "html",
  "json",
  "markdown",
  "md",
  "rst",
  "sql",
  "svg",
  "toml",
  "yaml",
  "yml",
])

/**
 * Files the devops domain owns instead of the AST graph.
 *
 * A Dockerfile, an nginx config or a Terraform module is not a programming
 * language, so the graph and language-pack rules cannot read it. That is not a
 * blind spot: the devops domain (`audit/infra`) detects these files and runs a
 * matching adapter. `INFRA_FILE_NAMES` and `INFRA_EXTENSIONS` are shared by
 * detection, and `isInfraScopePath` is the topology pass's scope predicate, so
 * "not in the graph" never means "not audited".
 */
export const INFRA_FILE_NAMES: ReadonlySet<string> = new Set([
  "Dockerfile",
  ".dockerignore",
  "docker-compose.yml",
  "docker-compose.yaml",
  "compose.yml",
  "compose.yaml",
  "Jenkinsfile",
  "Caddyfile",
  "Caddyfile.dev",
  "haproxy.cfg",
  "supervisord.conf",
  "my.cnf",
  "crontab",
  "Chart.yaml",
  "mongod.conf",
  "redis.conf",
  "postgresql.conf",
  "pg_hba.conf",
  "grafana.ini",
  "vault.hcl",
  "vault.json",
  "Pulumi.yaml",
  "Pulumi.yml",
  "wrangler.toml",
  "wrangler.json",
  "wrangler.jsonc",
  "fastly.toml",
  "cloudfront.yaml",
  "cloudfront.yml",
  ".gitlab-ci.yml",
  ".drone.yml",
  ".drone.yaml",
  ".woodpecker.yml",
  ".woodpecker.yaml",
  ".sops.yaml",
  ".sops.yml",
])

/** Extensions whose files belong to the devops domain, not to source analysis. */
export const INFRA_EXTENSIONS: ReadonlySet<string> = new Set([
  "conf",
  "cfg",
  "cnf",
  "tf",
  "tfvars",
  "service",
  "timer",
  "socket",
  "cron",
  "hcl",
  "ini",
])

/** Whether a repository-relative path is devops-domain scope. */
export function isInfraScopePath(path: string): boolean {
  const normalized = path.replace(/\\/g, "/")
  const base = normalized.slice(normalized.lastIndexOf("/") + 1)
  if (INFRA_FILE_NAMES.has(base)) return true
  const dot = base.lastIndexOf(".")
  const extension = dot === -1 || dot === base.length - 1 ? "" : base.slice(dot + 1).toLowerCase()
  if (INFRA_EXTENSIONS.has(extension)) return true
  return (
    /^\.github\/workflows\/.+\.ya?ml$/.test(normalized) ||
    /^\.woodpecker\/.+\.ya?ml$/.test(normalized) ||
    /(?:^|\/)cron\.d\//.test(normalized) ||
    /^playbook.*\.ya?ml$/.test(base) ||
    /^kustomization\.(?:ya?ml)$/.test(base) ||
    /(?:^|\/)(?:roles|group_vars|host_vars)\//.test(normalized)
  )
}

function stripDot(extension: string): string {
  return extension.startsWith(".") ? extension.slice(1) : extension
}

function capability(extension: string): LanguageCapability {
  const normalized = stripDot(extension).toLowerCase()
  const language = LANGUAGE_BY_EXTENSION[normalized] ?? normalized
  const structured = STRUCTURED_EXTENSIONS.has(normalized)
  return {
    extension: normalized,
    language,
    parse: true,
    definitions: structured,
    calls: structured,
    confidence: structured ? "exact" : "none",
  }
}

function unrouted(extension: string, language: string): LanguageCapability {
  return {
    extension,
    language,
    parse: false,
    definitions: false,
    calls: false,
    confidence: "none",
  }
}

/** The complete matrix, sorted by extension for stable output. */
export const LANGUAGE_CAPABILITIES: readonly LanguageCapability[] = [
  ...extensions.map(capability),
  ...Object.entries(UNROUTED_EXTENSIONS).map(([extension, language]) => unrouted(extension, language)),
].sort((a, b) => a.extension.localeCompare(b.extension))

const CAPABILITY_BY_EXTENSION: ReadonlyMap<string, LanguageCapability> = new Map(
  LANGUAGE_CAPABILITIES.map((entry) => [entry.extension, entry]),
)

/** Capability for an extension with or without the leading dot. */
export function capabilityForExtension(extension: string): LanguageCapability | undefined {
  return CAPABILITY_BY_EXTENSION.get(stripDot(extension).toLowerCase())
}

/** Capability for a repository-relative path; `undefined` for no extension. */
export function capabilityForPath(path: string): LanguageCapability | undefined {
  const normalized = path.replace(/\\/g, "/")
  const base = normalized.slice(normalized.lastIndexOf("/") + 1)
  const dot = base.lastIndexOf(".")
  if (dot === -1 || dot === base.length - 1) return undefined
  return capabilityForExtension(base.slice(dot + 1))
}

/** True when the adapter can extract structured definitions for this file. */
export function isStructuredPath(path: string): boolean {
  return capabilityForPath(path)?.definitions === true
}

export interface UnsupportedLanguageCoverage {
  path: string
  extension: string
  language: string
  /** Stable reason literal so the report can group coverage entries. */
  reason: "unsupported-language"
  /** True when tree-sitter knows the language but structure is unavailable. */
  parse: boolean
}

export interface LanguageCoverage {
  supported: string[]
  unsupported: UnsupportedLanguageCoverage[]
}

/** Classify files by the matrix; every file lands in exactly one bucket. */
export function classifyLanguageCoverage(files: readonly string[]): LanguageCoverage {
  const supported: string[] = []
  const unsupported: UnsupportedLanguageCoverage[] = []
  for (const path of [...files].sort()) {
    const capability = capabilityForPath(path)
    if (capability?.definitions) {
      supported.push(path)
      continue
    }
    const extension = capability?.extension ?? extensionOf(path)
    unsupported.push({
      path,
      extension,
      language: capability?.language ?? extension,
      reason: "unsupported-language",
      parse: capability?.parse ?? false,
    })
  }
  return { supported, unsupported }
}

function extensionOf(path: string): string {
  const base = path.replace(/\\/g, "/").split("/").pop() ?? path
  const dot = base.lastIndexOf(".")
  return dot === -1 ? "" : base.slice(dot + 1).toLowerCase()
}

export const IGNORED_DIRS: ReadonlySet<string> = new Set([
  ".git",
  ".next",
  ".nocowboy",
  ".turbo",
  "__fixtures__",
  "build",
  "coverage",
  "dist",
  "fixture",
  "fixtures",
  "generated",
  "node_modules",
  "target",
])

const GENERATED_FILE = /\.(?:gen|generated)\.[^.]+$/

function isAuditExtension(path: string): boolean {
  const extension = extensionOf(path)
  if (!extension || NON_CODE_EXTENSIONS.has(extension)) return false
  return CAPABILITY_BY_EXTENSION.has(extension)
}

/**
 * Whether a repository-relative path is production audit scope.
 *
 * Test fixtures and generated code are excluded (the duplication rule uses the
 * same policy); harness worktrees under `.nocowboy/` are excluded because a
 * worktree is a full checkout and scanning it multiplies the tree indefinitely.
 */
export function isAuditScopePath(path: string): boolean {
  const normalized = path.replace(/\\/g, "/")
  const segments = normalized.split("/")
  const base = segments.pop() ?? ""
  if (!base || GENERATED_FILE.test(base) || !isAuditExtension(base)) return false
  return !segments.some((segment) => IGNORED_DIRS.has(segment))
}

function toPosix(value: string): string {
  return value.replace(/\\/g, "/")
}

/**
 * Every audit-relevant source file under `root`, repo-relative and posix.
 * Documentation/data/style extensions are excluded; every remaining file has a
 * matrix entry, so nothing is skipped without a capability decision.
 */
export function listAuditSourceFiles(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      return
    }
    for (const name of entries) {
      const full = join(dir, name)
      let stat
      try {
        stat = statSync(full)
      } catch {
        continue
      }
      if (stat.isDirectory()) {
        if (!IGNORED_DIRS.has(name)) walk(full)
      } else if (stat.isFile() && isAuditScopePath(name)) {
        const path = toPosix(relative(root, full))
        if (isAuditArtifactPath(root, path)) continue
        out.push(path)
      }
    }
  }
  walk(root)
  return out.sort()
}

/** The matrix as a fixed-width table for CLI/report output. */
export function renderCapabilityMatrix(capabilities: readonly LanguageCapability[] = LANGUAGE_CAPABILITIES): string {
  const header = ["language", "parse", "definitions", "calls", "confidence"]
  const rows = capabilities.map((entry) => [
    entry.language,
    yesNo(entry.parse),
    yesNo(entry.definitions),
    yesNo(entry.calls),
    entry.confidence,
  ])
  const all = [header, ...rows]
  const widths = header.map((_, column) => Math.max(...all.map((row) => row[column].length)))
  return all
    .map((row) => row.map((cell, column) => (column === row.length - 1 ? cell : cell.padEnd(widths[column]))).join("  "))
    .join("\n")
}

function yesNo(value: boolean): string {
  return value ? "yes" : "no"
}

/** Coverage lines: one explicit entry per file without a structured AST. */
export function renderLanguageCoverage(coverage: LanguageCoverage): string {
  if (coverage.unsupported.length === 0) return "unsupported-language coverage: none"
  const lines = [
    `unsupported-language coverage: ${coverage.unsupported.length} file(s) without structured AST`,
  ]
  for (const entry of coverage.unsupported) {
    lines.push(`  ${entry.path} (${entry.language}, parse=${yesNo(entry.parse)})`)
  }
  return lines.join("\n")
}
