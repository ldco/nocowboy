/**
 * RISE universal gap detectors.
 *
 * These four checks have no shipped detector, so the domain owns them. Every
 * other universal check reuses a detector that already exists (`structure/*`,
 * `quality-ratchet/*`, `boundary/*`, `graph/*`, `duplication/*`, `deps/*`).
 *
 * Each detector is text-structural and deterministic: it never executes code
 * and it masks comments/strings where a symbol name matters, so documentation
 * that mentions an alias cannot be reported as one.
 *
 * Pure: no filesystem.
 */

import { builtinModules } from "node:module"
import {
  balancedRegion,
  baseName,
  braceBlock,
  extensionOf,
  lineAt,
  normalizePath,
  type SourceFile,
} from "../../contract/domain/source"
import { buildCodeMask, isCode } from "../../contract/text"
import { npmRoot } from "../../deps/unused"
import { fileLanguage } from "../../languages/detect"
import type { AuditFinding } from "../../finding"
import { RISE_RULE_IDS } from "./catalog"
import { riseFinding } from "./finding"

/** Extensions that carry executable source for the universal checks. */
const RISE_SOURCE_EXTENSIONS: ReadonlySet<string> = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "mts",
  "cts",
  "mjs",
  "cjs",
  "py",
  "go",
  "rs",
  "rb",
  "java",
  "cs",
  "php",
  "swift",
  "kt",
  "kts",
  "scala",
  "lua",
  "zig",
  "c",
  "h",
  "cpp",
  "hpp",
  "sol",
  "ex",
  "exs",
])

/** True when a path carries executable source (not a manifest or asset). */
export function isRiseSourcePath(path: string): boolean {
  return RISE_SOURCE_EXTENSIONS.has(extensionOf(path))
}

const CONFIG_SEGMENTS: ReadonlySet<string> = new Set(["config", "configs", "settings", "constants"])

function isConfigPath(path: string): boolean {
  const normalized = normalizePath(path).toLowerCase()
  const segments = normalized.split("/")
  if (segments.some((segment) => CONFIG_SEGMENTS.has(segment))) return true
  const base = segments[segments.length - 1] ?? ""
  return /^(?:config|settings)\./.test(base)
}

function languageOf(path: string): string {
  return fileLanguage(path)?.language ?? "any"
}

const EXPORTED_MUTABLE = /^\s*export\s+(?:let|var)\s+([A-Za-z_$][\w$]*)/

/** Configuration exported as a mutable binding is code, not data. */
export function findConfigAsData(files: readonly SourceFile[]): ReadonlyArray<{
  path: string
  line: number
  symbol: string
}> {
  const hits: Array<{ path: string; line: number; symbol: string }> = []
  for (const file of files) {
    if (!isConfigPath(file.path)) continue
    const lines = file.source.split("\n")
    lines.forEach((line, index) => {
      const match = line.match(EXPORTED_MUTABLE)
      if (!match) return
      hits.push({ path: normalizePath(file.path), line: index + 1, symbol: match[1] ?? "config" })
    })
  }
  return hits
}

const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*|#|<!--|--)\s*(.*)$/
const BC_MARKER = /@deprecated\b|\b(?:backwards?[ -]compat(?:ible|ibility)?|legacy alias|deprecated alias|bc alias)\b/i
const BC_SYMBOL = /export\s+(?:async\s+)?(?:const|let|var|function|class|type|interface)\s+([A-Za-z_$][\w$]*(?:Legacy|Deprecated|Compat))\b/g

/** Machine-generated sources are produced, not written; zero-BC is about authored code. */
const GENERATED_PATH = /(?:^|\/)(?:gen|generated)\/|\.(?:gen|generated)\.[^/]+$/i

function isGeneratedPath(path: string): boolean {
  return GENERATED_PATH.test(normalizePath(path))
}

type MaskStyle = "c" | "hash"

function maskStyle(path: string): MaskStyle | undefined {
  const extension = extensionOf(path)
  if (["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs", "go", "rs", "java", "cs", "php", "swift", "kt", "kts", "scala", "zig", "c", "h", "cpp", "hpp", "sol"].includes(extension)) {
    return "c"
  }
  if (["py", "rb", "sh", "bash", "zsh", "ex", "exs", "lua"].includes(extension)) return "hash"
  return undefined
}

/**
 * A retained compatibility alias: a comment that announces one, or an exported
 * symbol named `*Legacy` / `*Deprecated` / `*Compat`. The symbol scan reads code
 * positions only, so a string that mentions `XLegacy` is invisible.
 */
export function findBcAliases(files: readonly SourceFile[]): ReadonlyArray<{
  path: string
  line: number
  symbol: string
  detail: string
}> {
  const hits: Array<{ path: string; line: number; symbol: string; detail: string }> = []
  for (const file of files) {
    if (!isRiseSourcePath(file.path) || isGeneratedPath(file.path)) continue
    const path = normalizePath(file.path)
    const lines = file.source.split("\n")
    lines.forEach((line, index) => {
      const comment = line.match(COMMENT_LINE)
      if (!comment) return
      const marker = (comment[1] ?? "").match(BC_MARKER)
      if (!marker) return
      hits.push({
        path,
        line: index + 1,
        symbol: `bc-marker:${index + 1}`,
        detail: `comment announces backward compatibility: ${marker[0]}`,
      })
    })
    const style = maskStyle(file.path)
    if (!style) continue
    const mask = buildCodeMask(file.source, style)
    for (const match of file.source.matchAll(BC_SYMBOL)) {
      const index = match.index ?? 0
      if (!isCode(mask, index)) continue
      hits.push({
        path,
        line: lineAt(file.source, index),
        symbol: match[1] ?? "bc-alias",
        detail: `exported symbol ${match[1]} retains a superseded shape`,
      })
    }
  }
  return hits
}

const SOURCE_IMPORT = /^\s*import\s+(?:[^'"]*?\s+from\s+)?["']([^"']+)["']/gm
const SOURCE_EXPORT = /^\s*export\s+[^'"]*?\s+from\s+["']([^"']+)["']/gm
const REQUIRE = /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g
const DYNAMIC_IMPORT = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g

const NON_PRODUCTION_PATH = /\.(?:stories?|story|test|spec)\.[^/]+$/i
const IMPOSSIBLE_PACKAGE = /[$\s*]/

const BUILTINS: ReadonlySet<string> = new Set([
  ...builtinModules,
  "bun:test",
  "bun:ffi",
  "bun:sqlite",
  "bun:jsc",
  "bun:main",
  "bun:wrap",
])

interface ManifestFacts {
  declared: Set<string>
  aliases: string[]
}

function readManifestFacts(files: readonly SourceFile[]): ManifestFacts | undefined {
  const declared = new Set<string>()
  const aliases: string[] = []
  let found = false
  for (const file of files) {
    const base = baseName(file.path)
    if (base === "package.json") {
      found = true
      try {
        const parsed = JSON.parse(file.source) as Record<string, unknown>
        if (typeof parsed.name === "string") declared.add(parsed.name)
        for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
          const table = parsed[field]
          if (!table || typeof table !== "object" || Array.isArray(table)) continue
          for (const name of Object.keys(table)) declared.add(name)
        }
      } catch {
        // An unparseable manifest cannot prove a declaration; it also cannot prove a violation.
      }
      continue
    }
    if (base !== "tsconfig.json") continue
    // Path aliases are not npm packages; parse the `paths` keys tolerantly because
    // tsconfig allows comments and trailing commas.
    for (const match of file.source.matchAll(/"([^"]*?\*)"\s*:/g)) {
      const prefix = (match[1] ?? "").replace(/\*$/, "")
      if (prefix) aliases.push(prefix)
    }
  }
  return found ? { declared, aliases } : undefined
}

function importSpecifiers(source: string): Array<{ specifier: string; index: number }> {
  const out: Array<{ specifier: string; index: number }> = []
  for (const pattern of [SOURCE_IMPORT, SOURCE_EXPORT, REQUIRE, DYNAMIC_IMPORT]) {
    for (const match of source.matchAll(pattern)) {
      out.push({ specifier: match[1] ?? "", index: match.index ?? 0 })
    }
  }
  return out
}

/** A bare import whose package root is absent from every manifest. */
export function findUndeclaredDependencies(files: readonly SourceFile[]): ReadonlyArray<{
  path: string
  line: number
  packageName: string
}> {
  const facts = readManifestFacts(files)
  if (!facts) return []
  const hits: Array<{ path: string; line: number; packageName: string }> = []
  const seen = new Set<string>()
  for (const file of files) {
    if (!isRiseSourcePath(file.path) || NON_PRODUCTION_PATH.test(file.path)) continue
    const extension = extensionOf(file.path)
    if (!["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs"].includes(extension)) continue
    const path = normalizePath(file.path)
    for (const { specifier, index } of importSpecifiers(file.source)) {
      if (!specifier || specifier.startsWith(".") || specifier.startsWith("/")) continue
      if (specifier.startsWith("node:") || specifier.startsWith("bun:") || specifier.startsWith("#")) continue
      if (specifier.includes("://") || IMPOSSIBLE_PACKAGE.test(specifier)) continue
      if (facts.aliases.some((prefix) => specifier.startsWith(prefix))) continue
      const root = npmRoot(specifier)
      if (!root || BUILTINS.has(root) || facts.declared.has(root)) continue
      const key = `${path}\u0000${root}`
      if (seen.has(key)) continue
      seen.add(key)
      hits.push({ path, line: lineAt(file.source, index), packageName: root })
    }
  }
  return hits
}

const BUILD_ARTIFACT = /\.(?:min\.(?:js|css)|bundle\.js|js\.map|css\.map)$/i

/** A committed build artifact beside its source: bandwidth and review waste. */
export function findLayoutWaste(files: readonly SourceFile[]): ReadonlyArray<{ path: string }> {
  const out: Array<{ path: string }> = []
  for (const file of files) {
    const path = normalizePath(file.path)
    const base = baseName(path)
    if (!BUILD_ARTIFACT.test(base)) continue
    out.push({ path })
  }
  return out
}

const RETRY_CALL = /\bretry\s*\(/g
const ATTEMPT_LOOP = /\bwhile\s*\([^)]*attempt[^)]*\)\s*\{/gi
const WRITE_CALL = /(?:\.(?:insert|update|delete|create|save|exec|send)\s*\(|fetch\s*\([^)]*method\s*:\s*["']POST["'])/

function regionOf(source: string, openIndex: number, brace: boolean): string | undefined {
  if (brace) return braceBlock(source, openIndex)
  return balancedRegion(source, openIndex, { open: "(", close: ")" })
}

/**
 * A retry of a side-effecting write without an idempotency guard. The file is
 * exempt as soon as it mentions idempotency: the guard is then explicit, and a
 * text scan cannot prove it wrong.
 */
export function findNonIdempotentRetries(files: readonly SourceFile[]): ReadonlyArray<{
  path: string
  line: number
  construct: string
}> {
  const hits: Array<{ path: string; line: number; construct: string }> = []
  for (const file of files) {
    if (!isRiseSourcePath(file.path)) continue
    const extension = extensionOf(file.path)
    if (!["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs"].includes(extension)) continue
    if (/idempotenc/i.test(file.source)) continue
    const path = normalizePath(file.path)
    for (const match of file.source.matchAll(RETRY_CALL)) {
      const open = (match.index ?? 0) + match[0].length - 1
      const region = regionOf(file.source, open, false)
      if (!region || !WRITE_CALL.test(region)) continue
      hits.push({ path, line: lineAt(file.source, match.index ?? 0), construct: "retry(" })
    }
    for (const match of file.source.matchAll(ATTEMPT_LOOP)) {
      const open = (match.index ?? 0) + match[0].length - 1
      const region = regionOf(file.source, open, true)
      if (!region || !WRITE_CALL.test(region)) continue
      hits.push({ path, line: lineAt(file.source, match.index ?? 0), construct: "attempt loop" })
    }
  }
  return hits
}

export function configAsDataFindings(files: readonly SourceFile[]): ReadonlyArray<AuditFinding> {
  return findConfigAsData(files).map((hit) =>
    riseFinding({
      ruleId: RISE_RULE_IDS.configAsData,
      severity: "warning",
      confidence: "confirmed",
      path: hit.path,
      line: hit.line,
      symbol: hit.symbol,
      language: languageOf(hit.path),
      message: `configuration binding \`${hit.symbol}\` is mutable; configuration is data`,
      evidence: [`${hit.path}:${hit.line} exports a mutable ${hit.symbol} binding`, "config-as-data requires const values with one owner"],
    }),
  )
}

export function bcAliasFindings(files: readonly SourceFile[]): ReadonlyArray<AuditFinding> {
  return findBcAliases(files).map((hit) =>
    riseFinding({
      ruleId: RISE_RULE_IDS.bcAlias,
      severity: "warning",
      confidence: "hypothesis",
      path: hit.path,
      line: hit.line,
      symbol: hit.symbol,
      language: languageOf(hit.path),
      message: hit.detail,
      evidence: [`${hit.path}:${hit.line} ${hit.detail}`, "zero-BC requires removal, not a compatibility bridge"],
    }),
  )
}

export function undeclaredDependencyFindings(files: readonly SourceFile[]): ReadonlyArray<AuditFinding> {
  return findUndeclaredDependencies(files).map((hit) =>
    riseFinding({
      ruleId: RISE_RULE_IDS.undeclaredDependency,
      severity: "warning",
      confidence: "hypothesis",
      path: hit.path,
      line: hit.line,
      symbol: hit.packageName,
      language: languageOf(hit.path),
      message: `import of \`${hit.packageName}\` is not declared in any manifest`,
      evidence: [`${hit.path}:${hit.line} imports ${hit.packageName}`, "no package.json declares this package"],
    }),
  )
}

export function layoutWasteFindings(files: readonly SourceFile[]): ReadonlyArray<AuditFinding> {
  return findLayoutWaste(files).map((hit) =>
    riseFinding({
      ruleId: RISE_RULE_IDS.layoutWaste,
      severity: "info",
      confidence: "hypothesis",
      path: hit.path,
      line: 1,
      symbol: baseName(hit.path),
      message: "committed build artifact duplicates what the build produces",
      evidence: [`${hit.path} is a minified bundle or source map`, "build output belongs in the build, not in source"],
    }),
  )
}

export function nonIdempotentRetryFindings(files: readonly SourceFile[]): ReadonlyArray<AuditFinding> {
  return findNonIdempotentRetries(files).map((hit) =>
    riseFinding({
      ruleId: RISE_RULE_IDS.nonIdempotentRetry,
      severity: "warning",
      confidence: "hypothesis",
      path: hit.path,
      line: hit.line,
      symbol: hit.construct,
      language: languageOf(hit.path),
      message: `${hit.construct} retries a side-effecting write without an idempotency guard`,
      evidence: [`${hit.path}:${hit.line} ${hit.construct} contains a write call`, "the file mentions no idempotency key or guard"],
    }),
  )
}
