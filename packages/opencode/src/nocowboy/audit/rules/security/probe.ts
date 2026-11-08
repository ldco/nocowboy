/**
 * Security-domain source primitives.
 *
 * Every check is a structural read, never an execution. Comments are blanked
 * before matching so a documented anti-pattern (`// never use md5`) cannot fire,
 * while string bodies stay visible where a rule needs a literal value. Code
 * rules then run through the shared `matchRegexInCode` mask, which already
 * understands strings, template interpolation, comments and regular-expression
 * bodies — so the audit's own rule definitions cannot match themselves.
 *
 * Pure apart from the parser: no filesystem.
 */

import { balancedRegion, lineAt, splitTopLevel } from "../../contract/text"
import { codeMask, matchRegex, snippetAt, scanRegex } from "../../languages/matcher"
import type { SecurityFile, SecurityHit } from "./types"


const CONFIG_EXTENSIONS: ReadonlySet<string> = new Set([
  "yaml",
  "yml",
  "json",
  "jsonc",
  "toml",
  "ini",
  "conf",
  "properties",
  "tf",
  "tfvars",
  "env",
])

const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "typescript",
  jsx: "typescript",
  mjs: "typescript",
  cjs: "typescript",
  py: "python",
  pyi: "python",
  go: "go",
  rb: "ruby",
  php: "php",
  cs: "csharp",
  java: "java",
  kt: "kotlin",
  yaml: "any",
  yml: "any",
  json: "any",
  jsonc: "any",
  toml: "any",
  ini: "any",
  conf: "any",
  properties: "any",
  tf: "any",
  tfvars: "any",
  env: "any",
}

/** Basenames that are configuration even without a telling extension. */
const CONFIG_BASENAMES: ReadonlySet<string> = new Set([
  "Dockerfile",
  "docker-compose.yml",
  "docker-compose.yaml",
  ".env",
  "compose.yml",
  "compose.yaml",
  "nginx.conf",
  "Caddyfile",
])

export function extensionOfPath(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1)
  const dot = base.lastIndexOf(".")
  return dot === -1 || dot === base.length - 1 ? "" : base.slice(dot + 1).toLowerCase()
}

export function baseNameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1)
}

export function normalizeSecurityPath(path: string): string {
  return path.trim().replace(/\\/g, "/").replace(/^\.\//, "")
}

/** Whether the path is a workflow/CI definition (`#` comments, YAML). */
export function isWorkflowPath(path: string): boolean {
  const normalized = normalizeSecurityPath(path)
  return normalized.includes(".github/workflows/") || normalized.includes(".gitlab-ci")
}

export function isDockerfilePath(path: string): boolean {
  const base = baseNameOf(path).toLowerCase()
  return base === "dockerfile" || base.startsWith("dockerfile.") || base.endsWith(".dockerfile")
}

export function isConfigPath(path: string): boolean {
  const base = baseNameOf(path)
  if (CONFIG_BASENAMES.has(base) || base === ".env" || base.startsWith(".env.")) return true
  if (isDockerfilePath(path)) return true
  if (isWorkflowPath(path)) return true
  return CONFIG_EXTENSIONS.has(extensionOfPath(path))
}

export function languageOfPath(path: string): string {
  const explicit = LANGUAGE_BY_EXTENSION[extensionOfPath(path)]
  if (explicit) return explicit
  if (isDockerfilePath(path)) return "any"
  if (isWorkflowPath(path)) return "any"
  return "unknown"
}

function usesHashComments(path: string): boolean {
  return extensionOfPath(path) === "py" || extensionOfPath(path) === "pyi" || isConfigPath(path)
}

/**
 * Blank comments, preserving length and newlines.
 *
 * Strings are copied verbatim: a `#` or `//` inside them is not a comment. The
 * Python triple-quoted string is treated as one unit so a docstring cannot
 * desynchronise the scanner.
 */
export function blankComments(source: string, style: "c" | "hash"): string {
  const chars = source.split("")
  const blank = (from: number, to: number): void => {
    for (let index = from; index < to && index < chars.length; index++) {
      if (source.charCodeAt(index) !== 10) chars[index] = " "
    }
  }
  let index = 0
  while (index < source.length) {
    const char = source.charAt(index)
    const next = source.charAt(index + 1)
    if (style === "c" && char === "/" && next === "/") {
      const end = source.indexOf("\n", index + 2)
      blank(index, end === -1 ? source.length : end)
      index = end === -1 ? source.length : end
      continue
    }
    if (style === "c" && char === "/" && next === "*") {
      const close = source.indexOf("*/", index + 2)
      const end = close === -1 ? source.length : close + 2
      blank(index, close === -1 ? source.length : close)
      index = end
      continue
    }
    if (style === "hash" && char === "#") {
      const end = source.indexOf("\n", index + 1)
      blank(index, end === -1 ? source.length : end)
      index = end === -1 ? source.length : end
      continue
    }
    if (char === '"' || char === "'" || (style === "c" && char === "`")) {
      const quote = char
      const triple = style === "hash" && source.slice(index, index + 3) === quote.repeat(3)
      const closing = triple ? quote.repeat(3) : quote
      let cursor = index + closing.length
      while (cursor < source.length) {
        if (!triple && source.charAt(cursor) === "\\") {
          cursor += 2
          continue
        }
        if (source.startsWith(closing, cursor)) {
          cursor += closing.length
          break
        }
        if (!triple && source.charAt(cursor) === "\n") break
        cursor++
      }
      index = cursor
      continue
    }
    index++
  }
  return chars.join("")
}

/** Build the per-file input every matcher receives. */
export function securityFile(path: string, source: string): SecurityFile {
  const normalized = normalizeSecurityPath(path)
  const style = usesHashComments(normalized) ? "hash" : "c"
  return {
    path: normalized,
    source,
    probe: blankComments(source, style),
    extension: extensionOfPath(normalized),
    basename: baseNameOf(normalized),
    language: languageOfPath(normalized),
    kind: isConfigPath(normalized) ? "config" : "code",
  }
}

/**
 * One code mask per file, shared by every rule.
 *
 * The mask is a full lexer pass; rebuilding it for each of the ~50 checks made
 * a repository scan quadratic in rule count. The cache is keyed by the file
 * object `analyzeSecurityFiles` creates for the run.
 */
const CODE_MASKS: WeakMap<SecurityFile, Uint8Array> = new WeakMap()

function maskFor(file: SecurityFile): Uint8Array {
  const cached = CODE_MASKS.get(file)
  if (cached) return cached
  const mask = codeMask(file.probe)
  CODE_MASKS.set(file, mask)
  return mask
}

/** Regex over executable code: comments, strings and regex bodies are excluded. */
export function codeHits(file: SecurityFile, pattern: RegExp): SecurityHit[] {
  const mask = maskFor(file)
  const hits: SecurityHit[] = []
  for (const match of scanRegex(file.probe, pattern)) {
    if (!mask[match.index]) continue
    hits.push({ line: lineAt(file.probe, match.index), evidence: snippetAt(file.probe, match.index) })
  }
  return hits
}

/** Regex over configuration text: comments are excluded, values stay visible. */
export function textHits(file: SecurityFile, pattern: RegExp): SecurityHit[] {
  return matchRegex(file.probe, pattern).map((match) => ({
    line: match.line,
    evidence: match.evidence,
  }))
}

/** The full source line a hit points at, for context before the match. */
export function lineText(file: SecurityFile, line: number): string {
  return file.source.split("\n")[line - 1] ?? ""
}

/** True when the executable/config text satisfies a pattern. */
export function includes(file: SecurityFile, pattern: RegExp): boolean {
  return new RegExp(pattern.source, pattern.flags.replace("g", "")).test(file.probe)
}

interface CallVerdict {
  detail?: string
  symbol?: string
}

interface CallMatch {
  /** Index of the opening parenthesis in `file.probe`. */
  open: number
  /** Raw (strings intact) argument list text, without the parentheses. */
  argsText: string
  /** Top-level arguments, trimmed. */
  args: readonly string[]
  /** Index of the match start. */
  index: number
}

/**
 * Find call expressions whose text matches `pattern` and inspect their
 * top-level arguments. The pattern must end at the opening parenthesis.
 */
export function callHits(file: SecurityFile, pattern: RegExp, inspect: (call: CallMatch, file: SecurityFile) => CallVerdict | undefined): SecurityHit[] {
  const mask = maskFor(file)
  const hits: SecurityHit[] = []
  for (const match of scanRegex(file.probe, pattern)) {
    if (!mask[match.index]) continue
    const open = match.index + match.text.length - 1
    const region = balancedRegion(file.probe, open, { open: "(", close: ")" })
    if (!region) continue
    const raw = file.source.slice(open, open + region.length)
    const argsText = raw.slice(1, -1)
    const verdict = inspect({ open, argsText, args: splitTopLevel(argsText), index: match.index }, file)
    if (!verdict) continue
    const hit: SecurityHit = {
      line: lineAt(file.source, match.index),
      evidence: snippetAt(file.source, match.index),
    }
    if (verdict.detail) hit.detail = verdict.detail
    if (verdict.symbol) hit.symbol = verdict.symbol
    hits.push(hit)
  }
  return hits
}

/** Whether the first top-level argument builds a string dynamically. */
export function isDynamicArgument(argument: string | undefined): boolean {
  if (!argument) return false
  const trimmed = argument.trim()
  if (/^f(?:["'])/.test(trimmed)) return true
  if (trimmed.includes("${")) return true
  if (/["'`]\s*\+/.test(trimmed)) return true
  if (/^\w[\w.]*\s*\+/.test(trimmed)) return true
  return false
}

/** A safe expression that neutralizes a path argument. */
export function isSanitizedPath(argument: string | undefined): boolean {
  if (!argument) return false
  return /\b(?:basename|normalize|realpath)\s*\(|\bresolve\s*\(/.test(argument)
}

/** Log sinks whose arguments may leak data. */
export const LOG_CALL =
  /\b(?:console\.(?:log|info|warn|error|debug)|logger\.(?:info|warn|error|debug|trace)|log\.(?:info|warn|error|debug))\s*\(/g

/** Auth-ish middleware tokens; a route that names one is protected. */
export const AUTH_MIDDLEWARE = /\b(?:requireRole|requireAuth|authenticated|authorize|permission|session|jwt|guard|middleware|verifyToken|isAuthenticated)\b/i

/** Tenant/owner constraints that make an object lookup scoped. */
export const TENANT_FILTER = /\b(?:userId|user_id|tenantId|tenant_id|ownerId|owner_id|organizationId|orgId|accountId|customerId)\b/
