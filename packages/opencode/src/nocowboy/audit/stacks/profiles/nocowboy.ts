/**
 * NoCowboy project profile — the harness auditing itself.
 *
 * This is a ProjectProfile, not a StackPack: it composes the artifact profiles
 * of one repository (CLI/TUI, MCP service, library/SDK, web UI, indexing,
 * telemetry), the conventions of its stack (Bun/TypeScript, SolidJS, Effect,
 * MCP, SQLite, tree-sitter/Qdrant, OpenTelemetry, terminal output) and the
 * native gates the repository already ships.
 *
 * Three honesty rules drive the design:
 *
 *   - Reuse first. CLI/MCP/web checks come from the artifact profiles that
 *     already own them; SQLite comes from the database domain; TypeScript and
 *     reliability come from the language packs and the unsafe-pattern ratchet.
 *     A new rule exists only for a real gap (Solid reactivity, Effect error
 *     contract, tree-sitter parser lifetime, OTel PII/retention).
 *   - A gate is never fabricated. The native gates run the repository's own
 *     commands through an injected runner; a missing script or binary is
 *     `unchecked`, and a non-zero exit is a `confirmed` finding with the parsed
 *     evidence lines. Nothing here rewrites a gate command.
 *   - An artifact with no executed check is `unchecked`, never "clean". The
 *     report prints the reason.
 *
 * Pure apart from the project runner, which reads the tree and spawns gates.
 */

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { isAuditScopePath, isStructuredPath } from "../../capability"
import { loadContractTree, baseName } from "../../contract/files"
import { analyzeDatabaseFiles } from "../../contract/db"
import { balancedRegion, extensionOf, lineAt, normalizePath, type SourceFile } from "../../contract/domain/source"
import { buildCodeMask, isCode } from "../../contract/text"
import type { DomainRuleDescriptor } from "../../contract/domain/types"
import { createFinding, dedupeFindings, type AuditFinding } from "../../finding"
import { renderFindingDetail } from "../../report"
import { RISE_RULE_IDS } from "../../rules/architecture/catalog"
import { scanCodeQualitySource } from "../../rules/code-quality"
import { CONTRACT_RULE_IDS, auditContractTree } from "../../rules/contract"
import { SQL_RULE_IDS } from "../../contract/db/sql"
import { CLI_PROFILE } from "./cli"
import { MCP_PROFILE } from "./mcp"
import { WEB_PROFILE } from "./web"

const RULE_VERSION = "1.0.0"
const REPRO = "nocowboy audit project-audit"
const GATE_TIMEOUT_MS = 20 * 60 * 1000
const GATE_BUDGET_MS = 45 * 60 * 1000
const MAX_EVIDENCE_LINES = 5
const MAX_EVIDENCE_CHARS = 240

const TS_EXTENSIONS: ReadonlySet<string> = new Set(["ts", "tsx", "mts", "cts"])
const CODE_EXTENSIONS: ReadonlySet<string> = new Set(["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs"])

/** The gap rules this profile implements itself; all other classes are reused. */
export const NOCOWBOY_RULE_IDS = {
  solidPropsDestructure: "nocowboy/solid-props-destructure",
  effectStringFailure: "nocowboy/effect-string-failure",
  treeSitterParserPerFile: "nocowboy/tree-sitter-parser-per-file",
  otelPiiAttribute: "nocowboy/otel-pii-attribute",
  otelBatchProcessorUnbounded: "nocowboy/otel-batch-processor-unbounded",
  gateFailed: "nocowboy/native-gate-failed",
} as const

function rule(id: string, scope: string): DomainRuleDescriptor {
  return {
    language: "any",
    id,
    version: RULE_VERSION,
    scope,
    detector: "deterministic",
    autofixable: false,
  }
}

/**
 * Registry entries appended to `CORE_RULES` in one block.
 *
 * Every rule is a hypothesis emitter: a textual stack convention can be
 * deliberate, so it is scope until the shared clean corpus proves zero false
 * positives. The gate rule is the exception because the command literally
 * exited non-zero.
 */
export const NOCOWBOY_RULES: readonly DomainRuleDescriptor[] = [
  rule(
    NOCOWBOY_RULE_IDS.solidPropsDestructure,
    "SolidJS component destructures props, losing the reactive getter",
  ),
  rule(
    NOCOWBOY_RULE_IDS.effectStringFailure,
    "Effect.fail/die receives a string literal instead of a typed error contract",
  ),
  rule(
    NOCOWBOY_RULE_IDS.treeSitterParserPerFile,
    "tree-sitter parser constructed or initialized once per file inside a scan loop",
  ),
  rule(
    NOCOWBOY_RULE_IDS.otelPiiAttribute,
    "OpenTelemetry span attribute carries a PII-bearing key",
  ),
  rule(
    NOCOWBOY_RULE_IDS.otelBatchProcessorUnbounded,
    "OpenTelemetry BatchSpanProcessor has no queue/export bound or timeout",
  ),
  rule(
    NOCOWBOY_RULE_IDS.gateFailed,
    "a native repository gate exited non-zero",
  ),
]

type NoCowboyCheckSource = "reused" | "new"

interface NoCowboyCheck {
  ruleId: string
  source: NoCowboyCheckSource
  summary: string
}

interface NoCowboyArtifactDefinition {
  id: string
  title: string
  /** Workspace package directories that instantiate the artifact. */
  packages: readonly string[]
  checks: readonly NoCowboyCheck[]
}

const LIBRARY_RULE_IDS: ReadonlySet<string> = new Set([
  "quality-ratchet/empty-catch-uncommented",
  "quality-ratchet/process-exit",
])

const DATABASE_RULE_IDS: ReadonlySet<string> = new Set([
  SQL_RULE_IDS.migrationWithoutTransaction,
  SQL_RULE_IDS.missingIndex,
  SQL_RULE_IDS.destructiveMigration,
])

/**
 * The artifact composition. Package aliases cover both the documented shape
 * (`packages/indexing`) and the shipping names (`packages/nocowboy-indexing`).
 */
export const NOCOWBOY_ARTIFACTS: readonly NoCowboyArtifactDefinition[] = [
  {
    id: "cli-tui",
    title: "CLI / TUI",
    packages: ["packages/opencode"],
    checks: [
      { ruleId: RISE_RULE_IDS.cliSecretInArgv, source: "reused", summary: "secret passed through child-process argv" },
      { ruleId: RISE_RULE_IDS.cliSecretInLog, source: "reused", summary: "secret written to a log or the terminal" },
      { ruleId: RISE_RULE_IDS.cliEscapeInjection, source: "reused", summary: "untrusted terminal output without escaping" },
      { ruleId: NOCOWBOY_RULE_IDS.solidPropsDestructure, source: "new", summary: "SolidJS props destructured, losing reactivity" },
      { ruleId: NOCOWBOY_RULE_IDS.effectStringFailure, source: "new", summary: "Effect failure is a string literal" },
    ],
  },
  {
    id: "mcp-service",
    title: "MCP service",
    packages: ["packages/nutausik"],
    checks: [
      { ruleId: RISE_RULE_IDS.mcpToolWithoutSchema, source: "reused", summary: "tool registered without an input schema" },
      { ruleId: CONTRACT_RULE_IDS.toolPermission, source: "reused", summary: "tool has no permission binding" },
      { ruleId: SQL_RULE_IDS.migrationWithoutTransaction, source: "reused", summary: "multi-statement migration without a transaction" },
      { ruleId: SQL_RULE_IDS.missingIndex, source: "reused", summary: "foreign-key column without a leading index" },
      { ruleId: SQL_RULE_IDS.destructiveMigration, source: "reused", summary: "migration drops or truncates data" },
      { ruleId: NOCOWBOY_RULE_IDS.effectStringFailure, source: "new", summary: "Effect failure is a string literal" },
    ],
  },
  {
    id: "library-sdk",
    title: "Library / SDK",
    packages: ["packages/plugin", "packages/sdk"],
    checks: [
      { ruleId: "quality-ratchet/empty-catch-uncommented", source: "reused", summary: "an empty catch swallows the failure" },
      { ruleId: "quality-ratchet/process-exit", source: "reused", summary: "a library exits the host process" },
      { ruleId: NOCOWBOY_RULE_IDS.effectStringFailure, source: "new", summary: "Effect failure is a string literal" },
    ],
  },
  {
    id: "web-ui",
    title: "Web UI",
    packages: ["packages/app", "packages/ui"],
    checks: [
      { ruleId: RISE_RULE_IDS.webCookieInsecure, source: "reused", summary: "cookie missing HttpOnly/Secure/SameSite" },
      { ruleId: RISE_RULE_IDS.webCsrfMissing, source: "reused", summary: "state-changing form without a CSRF token" },
      { ruleId: RISE_RULE_IDS.webCspAbsent, source: "reused", summary: "web app with no Content-Security-Policy" },
      { ruleId: NOCOWBOY_RULE_IDS.solidPropsDestructure, source: "new", summary: "SolidJS props destructured, losing reactivity" },
    ],
  },
  {
    id: "indexing",
    title: "Indexing",
    packages: ["packages/nocowboy-indexing", "packages/indexing"],
    checks: [
      { ruleId: NOCOWBOY_RULE_IDS.treeSitterParserPerFile, source: "new", summary: "tree-sitter parser built per file inside a loop" },
    ],
  },
  {
    id: "telemetry",
    title: "Telemetry",
    packages: ["packages/nocowboy-telemetry", "packages/telemetry"],
    checks: [
      { ruleId: NOCOWBOY_RULE_IDS.otelPiiAttribute, source: "new", summary: "span attribute carries a PII key" },
      { ruleId: NOCOWBOY_RULE_IDS.otelBatchProcessorUnbounded, source: "new", summary: "BatchSpanProcessor is unbounded" },
    ],
  },
]

/** The stack conventions, mapped to the checks that actually implement them. */
interface NoCowboyConvention {
  id: string
  title: string
  checks: readonly NoCowboyCheck[]
}

export const NOCOWBOY_CONVENTIONS: readonly NoCowboyConvention[] = [
  {
    id: "bun-typescript",
    title: "Bun / TypeScript best practices",
    checks: [
      { ruleId: "language/typescript/*", source: "reused", summary: "TypeScript language pack" },
      { ruleId: "quality-ratchet/as-any", source: "reused", summary: "type escape hatch" },
      { ruleId: "quality-ratchet/non-null-assertion", source: "reused", summary: "non-null assertion" },
      { ruleId: "rise/undeclared-dependency", source: "reused", summary: "import of an undeclared package" },
    ],
  },
  {
    id: "solid-reactivity",
    title: "SolidJS reactivity",
    checks: [
      { ruleId: NOCOWBOY_RULE_IDS.solidPropsDestructure, source: "new", summary: "props destructured away from its getter" },
    ],
  },
  {
    id: "effect-contracts",
    title: "Effect error / resource / layer contracts",
    checks: [
      { ruleId: NOCOWBOY_RULE_IDS.effectStringFailure, source: "new", summary: "string failure instead of a typed error" },
      { ruleId: "quality-ratchet/floating-promise", source: "reused", summary: "a dropped promise loses its rejection" },
      { ruleId: "quality-ratchet/unawaited-async-call", source: "reused", summary: "an async call is started and never observed" },
    ],
  },
  {
    id: "mcp-tools",
    title: "MCP tool schema / permissions",
    checks: [
      { ruleId: RISE_RULE_IDS.mcpToolWithoutSchema, source: "reused", summary: "tool without an input schema" },
      { ruleId: CONTRACT_RULE_IDS.toolPermission, source: "reused", summary: "tool without a permission binding" },
    ],
  },
  {
    id: "sqlite",
    title: "SQLite migrations / transactions",
    checks: [
      { ruleId: SQL_RULE_IDS.migrationWithoutTransaction, source: "reused", summary: "migration without a transaction" },
      { ruleId: SQL_RULE_IDS.missingIndex, source: "reused", summary: "foreign key without an index" },
      { ruleId: SQL_RULE_IDS.destructiveMigration, source: "reused", summary: "destructive migration" },
    ],
  },
  {
    id: "indexing",
    title: "tree-sitter / Qdrant resource limits",
    checks: [
      { ruleId: NOCOWBOY_RULE_IDS.treeSitterParserPerFile, source: "new", summary: "parser per file instead of a cached parser" },
    ],
  },
  {
    id: "observability",
    title: "OpenTelemetry PII / retention",
    checks: [
      { ruleId: NOCOWBOY_RULE_IDS.otelPiiAttribute, source: "new", summary: "PII-bearing span attribute" },
      { ruleId: NOCOWBOY_RULE_IDS.otelBatchProcessorUnbounded, source: "new", summary: "unbounded span processor queue" },
    ],
  },
  {
    id: "cli-tui",
    title: "CLI / TUI escape injection and secrets",
    checks: [
      { ruleId: RISE_RULE_IDS.cliEscapeInjection, source: "reused", summary: "untrusted terminal output without escaping" },
      { ruleId: RISE_RULE_IDS.cliSecretInLog, source: "reused", summary: "secret written to a log or the terminal" },
      { ruleId: RISE_RULE_IDS.cliSecretInArgv, source: "reused", summary: "secret passed through argv" },
    ],
  },
]

interface NoCowboyDetection {
  detected: boolean
  evidence: string[]
}

/** Detection is declared: a strong marker or both weak monorepo markers. */
export function detectNoCowboyProject(files: readonly SourceFile[]): NoCowboyDetection {
  const paths = files.map((file) => normalizePath(file.path))
  const strong: string[] = []
  const weak: string[] = []
  const add = (list: string[], evidence: string): void => {
    if (!list.includes(evidence)) list.push(evidence)
  }
  for (const path of paths) {
    if (baseName(path) === "nocowboy.json") add(strong, "nocowboy.json")
    if (path === "packages/opencode/package.json" || path.startsWith("packages/opencode/")) add(strong, "packages/opencode")
    if (path === "packages/nutausik/package.json" || path.startsWith("packages/nutausik/")) add(strong, "packages/nutausik")
    if (path === "packages/ui/package.json" || path.startsWith("packages/ui/")) add(strong, "packages/ui")
    if (path === "bun.lock" || path === "bun.lockb") add(weak, path)
    if (baseName(path) === "turbo.json") add(weak, "turbo.json")
  }
  const detected = strong.length > 0 || weak.length >= 2
  return { detected, evidence: [...strong, ...weak].sort() }
}

function finding(input: {
  ruleId: string
  path: string
  line: number
  symbol: string
  message: string
  evidence: string[]
  severity?: AuditFinding["severity"]
  confidence?: AuditFinding["confidence"]
}): AuditFinding {
  return createFinding({
    language: "any",
    ruleId: input.ruleId,
    ruleVersion: RULE_VERSION,
    severity: input.severity ?? "warning",
    confidence: input.confidence ?? "hypothesis",
    detector: "deterministic",
    path: normalizePath(input.path),
    line: input.line,
    symbol: input.symbol,
    evidence: input.evidence,
    repro: REPRO,
    message: input.message,
  })
}

function isCodePath(path: string): boolean {
  return CODE_EXTENSIONS.has(extensionOf(path))
}

/**
 * Solid props destructuring. In Solid, `props` is a reactive getter: reading a
 * field at component setup and keeping it in a local severs the dependency. The
 * rule is `.tsx`-only so a `props` variable in plain TypeScript is not touched.
 */
const PROPS_DESTRUCTURE = /\b(?:const|let|var)\s*\{[^}]*\}\s*=\s*props\b/g

function solidFindings(files: readonly SourceFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    if (extensionOf(file.path) !== "tsx") continue
    const mask = buildCodeMask(file.source, "c")
    for (const match of file.source.matchAll(PROPS_DESTRUCTURE)) {
      const index = match.index ?? 0
      if (!isCode(mask, index)) continue
      const line = lineAt(file.source, index)
      findings.push(
        finding({
          ruleId: NOCOWBOY_RULE_IDS.solidPropsDestructure,
          path: file.path,
          line,
          symbol: `props:${line}`,
          message: "a Solid component destructures props, losing the reactive getter",
          evidence: [
            `${normalizePath(file.path)}:${line} ${(file.source.split("\n")[line - 1] ?? "").trim()}`,
            "read fields through the props object or `splitProps` so updates stay reactive",
          ],
        }),
      )
    }
  }
  return findings
}

/** Effect failure with a string literal: no typed error contract and no stack. */
const EFFECT_STRING_FAILURE = /\bEffect\.(?:fail|die)\s*\(\s*["'`]/g

function effectFindings(files: readonly SourceFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    if (!TS_EXTENSIONS.has(extensionOf(file.path))) continue
    const mask = buildCodeMask(file.source, "c")
    for (const match of file.source.matchAll(EFFECT_STRING_FAILURE)) {
      const index = match.index ?? 0
      if (!isCode(mask, index)) continue
      const line = lineAt(file.source, index)
      findings.push(
        finding({
          ruleId: NOCOWBOY_RULE_IDS.effectStringFailure,
          path: file.path,
          line,
          symbol: `effect-failure:${line}`,
          message: "Effect fails with a string literal instead of a typed error",
          evidence: [
            `${normalizePath(file.path)}:${line} ${(file.source.split("\n")[line - 1] ?? "").trim()}`,
            "a typed tagged error keeps the failure channel inspectable with catchTag",
          ],
        }),
      )
    }
  }
  return findings
}

const TREE_SITTER_MARKER = /web-tree-sitter|tree-sitter-wasms/
const PARSER_CONSTRUCT = /\b(?:new\s+Parser\s*\(|Parser\.init\s*\()/g
const LOOP_HEAD = /(?:for\s*\(|while\s*\(|\.(?:map|forEach|flatMap)\s*\()/g
const FILE_PARAM =
  /^(?:file|files|path|paths|doc|docs|document|documents|source|sources|entry|entries|item|items|input|inputs)$/i

function loopFileParameter(head: string): string | undefined {
  const forOf = head.match(
    /\bfor\s*\(\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s+(?:of|in)\s+([A-Za-z_$][\w$]*)/,
  )
  if (forOf !== null) {
    const [element, iterable] = [forOf[1] ?? "", forOf[2] ?? ""]
    if (FILE_PARAM.test(element)) return element
    if (FILE_PARAM.test(iterable)) return iterable
    return undefined
  }
  const callback = head.match(/\.(?:map|forEach|flatMap)\s*\(\s*(?:async\s+)?\(?\s*([A-Za-z_$][\w$]*)/)
  if (callback?.[1] !== undefined) return FILE_PARAM.test(callback[1]) ? callback[1] : undefined
  const arrow = head.match(/\.(?:map|forEach|flatMap)\s*\(\s*async\s+([A-Za-z_$][\w$]*)\s*=>/)
  if (arrow?.[1] !== undefined) return FILE_PARAM.test(arrow[1]) ? arrow[1] : undefined
  return undefined
}

/**
 * The file-ish loop parameter that encloses `index`, if any. A loop over
 * languages is fine (one parser per language is the cache), a loop over files
 * is the resource leak this rule names.
 */
function enclosingFileLoop(source: string, index: number, mask: Uint8Array): string | undefined {
  let found: string | undefined
  for (const match of source.matchAll(LOOP_HEAD)) {
    const start = match.index ?? 0
    if (!isCode(mask, start)) continue
    if (start >= index) break
    const open = start + match[0].length - 1
    const header = balancedRegion(source, open, { open: "(", close: ")" })
    if (header === undefined) continue
    const headerEnd = open + header.length - 1
    const head = source.slice(start, Math.min(headerEnd + 1, start + 240))
    const parameter = loopFileParameter(head)
    if (parameter === undefined) continue
    // A `for`/`while` header ends before the body; a callback call region
    // already contains it. Extend a brace-delimited loop body.
    let bodyEnd = headerEnd
    let cursor = headerEnd + 1
    while (cursor < source.length && /\s/.test(source.charAt(cursor))) cursor++
    if (source.charAt(cursor) === "{") {
      const body = balancedRegion(source, cursor, { open: "{", close: "}" })
      if (body !== undefined) bodyEnd = cursor + body.length - 1
    }
    if (index > bodyEnd) continue
    found = parameter
  }
  return found
}

function treeSitterFindings(files: readonly SourceFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    if (!TS_EXTENSIONS.has(extensionOf(file.path))) continue
    if (!TREE_SITTER_MARKER.test(file.source)) continue
    const mask = buildCodeMask(file.source, "c")
    for (const match of file.source.matchAll(PARSER_CONSTRUCT)) {
      const index = match.index ?? 0
      if (!isCode(mask, index)) continue
      const parameter = enclosingFileLoop(file.source, index, mask)
      if (parameter === undefined) continue
      const line = lineAt(file.source, index)
      findings.push(
        finding({
          ruleId: NOCOWBOY_RULE_IDS.treeSitterParserPerFile,
          path: file.path,
          line,
          symbol: `parser-loop:${line}`,
          message: "a tree-sitter parser is built per file inside a scan loop",
          evidence: [
            `${normalizePath(file.path)}:${line} parser construction inside a loop over \`${parameter}\``,
            "reuse one parser per language; rebuilding the WASM parser per file exhausts the heap",
          ],
        }),
      )
    }
  }
  return findings
}

const SPAN_ATTRIBUTE_CALL = /\b(?:setAttribute|setAttributes|setRunSpanAttributes)\s*\(/g
const ATTRIBUTES_LITERAL = /\battributes\s*:\s*\{/g
const ATTRIBUTE_KEY = /(["'`])([A-Za-z0-9_.:/-]+)\1\s*:/g
const FIRST_ATTRIBUTE_ARG = /^\s*(["'`])([A-Za-z0-9_.:/-]+)\1\s*,/
const PII_KEY =
  /(?:email|e-mail|phone|authorization|cookie|password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|prompt|user[._-]?(?:name|email|phone))/i

function piiKeys(region: string, firstArgument: boolean): string[] {
  const keys: string[] = []
  for (const match of region.matchAll(ATTRIBUTE_KEY)) {
    const key = match[2] ?? ""
    if (PII_KEY.test(key)) keys.push(key)
  }
  if (firstArgument) {
    const first = region.slice(1).match(FIRST_ATTRIBUTE_ARG)
    const key = first?.[2] ?? ""
    if (key !== "" && PII_KEY.test(key) && !keys.includes(key)) keys.push(key)
  }
  return keys
}

function otelPiiFindings(files: readonly SourceFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    if (!TS_EXTENSIONS.has(extensionOf(file.path))) continue
    const mask = buildCodeMask(file.source, "c")
    const scan = (index: number, open: string, close: string, firstArgument: boolean): void => {
      const region = balancedRegion(file.source, index, { open, close })
      if (region === undefined) return
      const keys = piiKeys(region, firstArgument)
      if (keys.length === 0) return
      const line = lineAt(file.source, index)
      findings.push(
        finding({
          ruleId: NOCOWBOY_RULE_IDS.otelPiiAttribute,
          path: file.path,
          line,
          symbol: `otel-pii:${line}:${keys.join(",")}`,
          message: "an OpenTelemetry span attribute carries a PII-bearing key",
          evidence: [
            `${normalizePath(file.path)}:${line} attribute key(s): ${keys.join(", ")}`,
            "span attributes leave the process and are retained by the exporter; keep PII out of them",
          ],
        }),
      )
    }
    for (const match of file.source.matchAll(SPAN_ATTRIBUTE_CALL)) {
      const index = match.index ?? 0
      if (!isCode(mask, index)) continue
      const open = index + match[0].length - 1
      scan(open, "(", ")", true)
    }
    for (const match of file.source.matchAll(ATTRIBUTES_LITERAL)) {
      const index = match.index ?? 0
      if (!isCode(mask, index)) continue
      const open = index + match[0].length - 1
      scan(open, "{", "}", false)
    }
  }
  return findings
}

const BATCH_PROCESSOR = /\bnew\s+(?:[A-Za-z_$][\w$]*\.)?BatchSpanProcessor\s*\(/g
const RETENTION_OPTION = /\b(?:maxQueueSize|maxExportBatchSize|exportTimeoutMillis|scheduledDelayMillis)\b/

function otelRetentionFindings(files: readonly SourceFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    if (!TS_EXTENSIONS.has(extensionOf(file.path))) continue
    const mask = buildCodeMask(file.source, "c")
    for (const match of file.source.matchAll(BATCH_PROCESSOR)) {
      const index = match.index ?? 0
      if (!isCode(mask, index)) continue
      const open = index + match[0].length - 1
      const region = balancedRegion(file.source, open, { open: "(", close: ")" })
      if (region === undefined) continue
      if (RETENTION_OPTION.test(region)) continue
      const line = lineAt(file.source, index)
      findings.push(
        finding({
          ruleId: NOCOWBOY_RULE_IDS.otelBatchProcessorUnbounded,
          path: file.path,
          line,
          symbol: `otel-retention:${line}`,
          message: "a BatchSpanProcessor has no queue, batch or export bound",
          evidence: [
            `${normalizePath(file.path)}:${line} BatchSpanProcessor constructed without maxQueueSize/maxExportBatchSize/exportTimeoutMillis`,
            "an unbounded span queue grows with the longest burst and retains spans indefinitely",
          ],
        }),
      )
    }
  }
  return findings
}

interface NewRuleScan {
  findings: AuditFinding[]
  ranRules: Set<string>
}

/** Run the profile's own detectors once over the whole file set. */
function scanNewRules(files: readonly SourceFile[]): NewRuleScan {
  const ranRules = new Set<string>()
  const hasTsx = files.some((file) => extensionOf(file.path) === "tsx")
  const hasTs = files.some((file) => TS_EXTENSIONS.has(extensionOf(file.path)))
  if (hasTsx) ranRules.add(NOCOWBOY_RULE_IDS.solidPropsDestructure)
  if (hasTs) {
    ranRules.add(NOCOWBOY_RULE_IDS.effectStringFailure)
    ranRules.add(NOCOWBOY_RULE_IDS.treeSitterParserPerFile)
    ranRules.add(NOCOWBOY_RULE_IDS.otelPiiAttribute)
    ranRules.add(NOCOWBOY_RULE_IDS.otelBatchProcessorUnbounded)
  }
  return {
    findings: [
      ...solidFindings(files),
      ...effectFindings(files),
      ...treeSitterFindings(files),
      ...otelPiiFindings(files),
      ...otelRetentionFindings(files),
    ],
    ranRules,
  }
}

function inPackages(path: string, packages: readonly string[]): boolean {
  const normalized = normalizePath(path)
  return packages.some((pkg) => normalized === pkg || normalized.startsWith(`${pkg}/`))
}

interface ReusedScan {
  findings: AuditFinding[]
  ranChecks: Set<string>
}

/** Run the detectors another domain already owns, scoped to the artifact. */
function reusedScan(artifactId: string, scopedInput: readonly SourceFile[]): ReusedScan {
  const scoped = scopedInput.filter((file) => isAuditScopePath(file.path))
  switch (artifactId) {
    case "cli-tui": {
      const result = CLI_PROFILE.scan(scoped)
      return { findings: result.findings, ranChecks: new Set(result.ranChecks) }
    }
    case "mcp-service": {
      const result = MCP_PROFILE.scan(scoped)
      const database = analyzeDatabaseFiles(scoped)
      const ranChecks = new Set(result.ranChecks)
      if (database.engines.some((engine) => engine.status === "checked")) {
        for (const ruleId of DATABASE_RULE_IDS) ranChecks.add(ruleId)
      }
      return {
        findings: [
          ...result.findings,
          ...database.findings.filter((entry) => DATABASE_RULE_IDS.has(entry.ruleId)),
        ],
        ranChecks,
      }
    }
    case "library-sdk": {
      const findings: AuditFinding[] = []
      const ranChecks = new Set<string>()
      let structured = false
      for (const file of scoped) {
        if (!isCodePath(file.path)) continue
        findings.push(
          ...scanCodeQualitySource(file.path, file.source).filter((entry) => LIBRARY_RULE_IDS.has(entry.ruleId)),
        )
        ranChecks.add("quality-ratchet/empty-catch-uncommented")
        if (isStructuredPath(file.path)) structured = true
      }
      if (structured) ranChecks.add("quality-ratchet/process-exit")
      return { findings, ranChecks }
    }
    case "web-ui": {
      const result = WEB_PROFILE.scan(scoped)
      return { findings: result.findings, ranChecks: new Set(result.ranChecks) }
    }
    default:
      return { findings: [], ranChecks: new Set() }
  }
}

interface NoCowboyArtifactCoverage {
  id: string
  title: string
  packages: readonly string[]
  status: "checked" | "empty" | "unchecked"
  files: number
  findings: number
  ranChecks: readonly string[]
  checks: readonly string[]
  uncheckedChecks: readonly string[]
  reason?: string
}

interface NoCowboyGateOutcome {
  id: string
  title: string
  command: readonly string[]
  cwd: string
  status: "passed" | "failed" | "unchecked"
  exitCode: number | null
  evidence: readonly string[]
}

export interface NoCowboyProfileResult {
  detected: boolean
  evidence: readonly string[]
  artifacts: readonly NoCowboyArtifactCoverage[]
  gates: readonly NoCowboyGateOutcome[]
  findings: AuditFinding[]
  ranChecks: readonly string[]
  files: number
}

interface NoCowboyScanOptions {
  /** `contract/tool-permission` findings computed by the project runner. */
  contractFindings?: readonly AuditFinding[]
  /** True when the contract domain actually ran in this invocation. */
  contractRan?: boolean
}

/** Pure composition: no filesystem, no gates. */
export function scanNoCowboyProject(
  files: readonly SourceFile[],
  options: NoCowboyScanOptions = {},
): NoCowboyProfileResult {
  const normalized = files.map((file) => ({ path: normalizePath(file.path), source: file.source }))
  const detection = detectNoCowboyProject(normalized)
  if (!detection.detected) {
    return {
      detected: false,
      evidence: detection.evidence,
      artifacts: NOCOWBOY_ARTIFACTS.map((artifact) => emptyArtifact(artifact)),
      gates: [],
      findings: [],
      ranChecks: [],
      files: normalized.length,
    }
  }
  const newRules = scanNewRules(normalized)
  const contractFindings = (options.contractFindings ?? []).filter(
    (entry) => entry.ruleId === CONTRACT_RULE_IDS.toolPermission,
  )
  const artifacts: NoCowboyArtifactCoverage[] = []
  const reusedFindings: AuditFinding[] = []
  for (const artifact of NOCOWBOY_ARTIFACTS) {
    const scoped = normalized.filter((file) => inPackages(file.path, artifact.packages))
    if (scoped.length === 0) {
      artifacts.push(emptyArtifact(artifact))
      continue
    }
    const reused = reusedScan(artifact.id, scoped)
    const ownedNew = newRules.findings.filter(
      (entry) =>
        inPackages(entry.path, artifact.packages) &&
        artifact.checks.some((check) => check.ruleId === entry.ruleId),
    )
    const artifactContract = artifact.id === "mcp-service" ? contractFindings : []
    const findings = dedupeFindings([...reused.findings, ...ownedNew, ...artifactContract])
    reusedFindings.push(...reused.findings)
    const ranChecks = artifact.checks
      .map((check) => check.ruleId)
      .filter(
        (ruleId) =>
          reused.ranChecks.has(ruleId) ||
          newRules.ranRules.has(ruleId) ||
          (ruleId === CONTRACT_RULE_IDS.toolPermission && options.contractRan === true),
      )
    artifacts.push({
      id: artifact.id,
      title: artifact.title,
      packages: artifact.packages,
      status: ranChecks.length > 0 ? "checked" : "unchecked",
      files: scoped.length,
      findings: findings.length,
      ranChecks,
      checks: artifact.checks.map((check) => check.ruleId),
      uncheckedChecks: artifact.checks.map((check) => check.ruleId).filter((ruleId) => !ranChecks.includes(ruleId)),
      ...(ranChecks.length > 0
        ? {}
        : { reason: "no profile check executed for this artifact" }),
    })
  }
  return {
    detected: true,
    evidence: detection.evidence,
    artifacts,
    gates: [],
    findings: dedupeFindings([...newRules.findings, ...reusedFindings, ...contractFindings]),
    ranChecks: [...newRules.ranRules].sort(),
    files: normalized.length,
  }
}

function emptyArtifact(artifact: NoCowboyArtifactDefinition): NoCowboyArtifactCoverage {
  return {
    id: artifact.id,
    title: artifact.title,
    packages: artifact.packages,
    status: "empty",
    files: 0,
    findings: 0,
    ranChecks: [],
    checks: artifact.checks.map((check) => check.ruleId),
    uncheckedChecks: artifact.checks.map((check) => check.ruleId),
  }
}

export interface NativeGateSpec {
  id: string
  title: string
  /** argv, never a shell string. */
  command: readonly string[]
  /** Package directory relative to the repository root; `""` for the root. */
  cwd: string
  /** Present when the gate is known not to be runnable (no script/binary). */
  unavailableReason?: string
}

interface GateExecution {
  available: boolean
  exitCode: number | null
  stdout: string
  stderr: string
  reason?: string
}

export type GateRunner = (gate: { command: readonly string[]; cwd: string }) => GateExecution

export const SKIPPED_GATE_REASON =
  "native gates were skipped for this run; regenerate with native gates enabled and run the gate directly"

export const skippedGateRunner: GateRunner = () => ({
  available: false,
  exitCode: null,
  stdout: "",
  stderr: "",
  reason: SKIPPED_GATE_REASON,
})

/** The repository's own gates; every command already exists in package.json. */
export const NOCOWBOY_NATIVE_GATES: readonly NativeGateSpec[] = [
  { id: "typecheck", title: "Workspace typecheck", command: ["bun", "turbo", "typecheck"], cwd: "" },
  { id: "quality-ratchet", title: "Quality ratchet", command: ["bun", "run", "scripts/quality-ratchet.ts"], cwd: "" },
  { id: "audit-ci", title: "Audit CI", command: ["bun", "run", "scripts/audit-ci.ts"], cwd: "" },
  { id: "verify-roadmap", title: "Roadmap verification", command: ["bun", "run", "scripts/verify-roadmap.ts", "--all"], cwd: "" },
  { id: "docs-check", title: "Documentation check", command: ["bun", "run", "docs:check"], cwd: "" },
  { id: "perf-check", title: "Performance check", command: ["bun", "run", "perf:check"], cwd: "" },
]

interface PackageManifest {
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

function readPackageManifest(root: string, dir: string): PackageManifest | undefined {
  const path = join(root, dir, "package.json")
  if (!existsSync(path)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(path, "utf-8")) as unknown
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined
    const record = parsed as Record<string, unknown>
    return {
      ...(isStringRecord(record.scripts) ? { scripts: record.scripts } : {}),
      ...(isStringRecord(record.dependencies) ? { dependencies: record.dependencies } : {}),
      ...(isStringRecord(record.devDependencies) ? { devDependencies: record.devDependencies } : {}),
    }
  } catch {
    return undefined
  }
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  return Object.values(value).every((entry) => typeof entry === "string")
}

function gateAvailability(root: string, spec: NativeGateSpec): string | undefined {
  if (spec.unavailableReason !== undefined) return spec.unavailableReason
  const [first, second, third] = spec.command
  if (first === "bun" && second === "run" && third !== undefined) {
    if (/\.(?:[cm]?[jt]s)$/.test(third)) {
      return existsSync(join(root, spec.cwd, third)) ? undefined : `missing script ${join(spec.cwd, third)}`
    }
    const manifest = readPackageManifest(root, spec.cwd)
    if (manifest === undefined) return `missing ${join(spec.cwd, "package.json")}`
    return manifest.scripts?.[third] === undefined ? `missing package script ${third}` : undefined
  }
  if (first === "bun" && second === "turbo") {
    const manifest = readPackageManifest(root, "")
    const turbo = manifest?.devDependencies?.turbo ?? manifest?.dependencies?.turbo
    if (turbo !== undefined || existsSync(join(root, "node_modules", ".bin", "turbo"))) return undefined
    return "turbo is not installed"
  }
  return undefined
}

/** The per-package `bun run test` gates; a package without one is unchecked. */
export function packageTestGates(root: string, files: readonly SourceFile[]): NativeGateSpec[] {
  const dirs = new Set<string>()
  for (const file of files) {
    if (baseName(file.path) !== "package.json") continue
    const normalized = normalizePath(file.path)
    const dir = normalized.slice(0, normalized.lastIndexOf("/"))
    if (!dir.startsWith("packages/")) continue
    dirs.add(dir)
  }
  const gates: NativeGateSpec[] = []
  for (const dir of [...dirs].sort()) {
    const manifest = readPackageManifest(root, dir)
    if (manifest === undefined) continue
    if (manifest.scripts?.test === undefined) {
      gates.push({
        id: `test:${dir}`,
        title: `Package tests (${dir})`,
        command: ["bun", "run", "test"],
        cwd: dir,
        unavailableReason: `no test script in ${dir}/package.json`,
      })
      continue
    }
    gates.push({ id: `test:${dir}`, title: `Package tests (${dir})`, command: ["bun", "run", "test"], cwd: dir })
  }
  return gates
}

export function discoverNativeGates(root: string, files: readonly SourceFile[]): NativeGateSpec[] {
  return [...NOCOWBOY_NATIVE_GATES, ...packageTestGates(root, files)]
}

function decode(output: Uint8Array | string | null | undefined): string {
  if (output === null || output === undefined) return ""
  return typeof output === "string" ? output : new TextDecoder().decode(output)
}

/** Production runner: the repository's own command, bounded by a timeout. */
const spawnGateRunner: GateRunner = ({ command, cwd }) => {
  try {
    const result = Bun.spawnSync({ killSignal: "SIGKILL",
      cmd: [...command],
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      timeout: GATE_TIMEOUT_MS,
    })
    return {
      available: result.exitCode !== null,
      exitCode: result.exitCode,
      stdout: decode(result.stdout),
      stderr: decode(result.stderr),
      ...(result.exitCode === null ? { reason: "the gate did not exit (timeout or signal)" } : {}),
    }
  } catch (error) {
    return {
      available: false,
      exitCode: null,
      stdout: "",
      stderr: "",
      reason: error instanceof Error ? error.message : String(error),
    }
  }
}

/** Gate output is committed to the report: never copy a credential into it. */
const SECRET_IN_OUTPUT =
  /(sk-[A-Za-z0-9-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abp]-[A-Za-z0-9-]{10,}|Bearer\s+[A-Za-z0-9._-]{10,}|[A-Fa-f0-9]{40,})/g

function redact(line: string): string {
  return line.replace(SECRET_IN_OUTPUT, "<redacted>")
}

function failureEvidence(output: string): string[] {
  const lines = output
    .split("\n")
    .map((line) => redact(line.trim()))
    .filter((line) => line !== "")
  const failures = lines.filter((line) => /error TS\d+|error:|failed|failure|\bFAIL\b|✗|✕|not ok/i.test(line))
  const selected = (failures.length > 0 ? failures : lines).slice(0, MAX_EVIDENCE_LINES)
  return selected.map((line) => line.slice(0, MAX_EVIDENCE_CHARS))
}

function gateFinding(spec: NativeGateSpec, execution: GateExecution): AuditFinding {
  const command = spec.command.join(" ")
  return createFinding({
    language: "any",
    ruleId: NOCOWBOY_RULE_IDS.gateFailed,
    ruleVersion: RULE_VERSION,
    severity: "error",
    confidence: "confirmed",
    detector: "deterministic",
    path: normalizePath(join(spec.cwd, "package.json")),
    line: 1,
    symbol: `gate:${spec.id}`,
    evidence: [
      `${spec.id}: \`${command}\` exited ${execution.exitCode === null ? "without an exit code" : execution.exitCode}`,
      ...failureEvidence(`${execution.stdout}\n${execution.stderr}`),
    ],
    repro: command,
    message: `native gate \`${spec.id}\` failed`,
  })
}

interface NativeGateRun {
  gates: NoCowboyGateOutcome[]
  findings: AuditFinding[]
}

/** Execute the gates and turn a non-zero exit into a confirmed finding. */
export function runNativeGates(
  root: string,
  specs: readonly NativeGateSpec[],
  runner: GateRunner = spawnGateRunner,
  budgetMs: number = GATE_BUDGET_MS,
): NativeGateRun {
  const gates: NoCowboyGateOutcome[] = []
  const findings: AuditFinding[] = []
  const started = Date.now()
  for (const spec of specs) {
    if (Date.now() - started > budgetMs) {
      gates.push({
        id: spec.id,
        title: spec.title,
        command: spec.command,
        cwd: spec.cwd,
        status: "unchecked",
        exitCode: null,
        evidence: [`gate budget exhausted after ${budgetMs}ms`],
      })
      continue
    }
    const unavailable = gateAvailability(root, spec)
    if (unavailable !== undefined) {
      gates.push({
        id: spec.id,
        title: spec.title,
        command: spec.command,
        cwd: spec.cwd,
        status: "unchecked",
        exitCode: null,
        evidence: [unavailable],
      })
      continue
    }
    const execution = runner({ command: spec.command, cwd: join(root, spec.cwd) })
    if (!execution.available) {
      gates.push({
        id: spec.id,
        title: spec.title,
        command: spec.command,
        cwd: spec.cwd,
        status: "unchecked",
        exitCode: null,
        evidence: [execution.reason ?? "the gate is not available"],
      })
      continue
    }
    if (execution.exitCode === 0) {
      gates.push({
        id: spec.id,
        title: spec.title,
        command: spec.command,
        cwd: spec.cwd,
        status: "passed",
        exitCode: 0,
        evidence: ["exit 0"],
      })
      continue
    }
    const failed = gateFinding(spec, execution)
    findings.push(failed)
    gates.push({
      id: spec.id,
      title: spec.title,
      command: spec.command,
      cwd: spec.cwd,
      status: "failed",
      exitCode: execution.exitCode,
      evidence: failed.evidence,
    })
  }
  return { gates, findings }
}

export interface NoCowboyProjectOptions {
  root: string
  /** In-memory files; omitted reads the repository tree. */
  files?: readonly SourceFile[]
  /** Gate specs; omitted discovers the repository's own gates. */
  gates?: readonly NativeGateSpec[]
  /** Gate runner; tests inject a deterministic fake. */
  gateRunner?: GateRunner
  /** Run the contract permission scan; defaults to true only for a tree read. */
  contractScan?: boolean
}

/** Read the tree, compose the profile and run the native gates. */
export async function runNoCowboyProjectProfile(
  options: NoCowboyProjectOptions,
): Promise<NoCowboyProfileResult> {
  const contractRun = options.contractScan ?? options.files === undefined
  // One walk serves both the profile scan and the contract permission check.
  const tree = options.files === undefined
    ? loadContractTree(options.root, { extraExtensions: ["json", "lock", "toml"] })
    : undefined
  const files = options.files ?? tree?.files.map((file) => ({ path: normalizePath(file.path), source: file.source })) ?? []
  const detection = detectNoCowboyProject(files)
  if (!detection.detected) {
    return scanNoCowboyProject(files)
  }
  let contractFindings: AuditFinding[] = []
  if (contractRun && tree !== undefined) {
    const contract = auditContractTree(tree, { taskLinks: false })
    contractFindings = contract.findings.filter((entry) => entry.ruleId === CONTRACT_RULE_IDS.toolPermission)
  }
  const scan = scanNoCowboyProject(files, { contractFindings, contractRan: contractRun })
  const specs = options.gates ?? discoverNativeGates(options.root, files)
  const gateRun = runNativeGates(options.root, specs, options.gateRunner ?? spawnGateRunner)
  return {
    ...scan,
    gates: gateRun.gates,
    findings: dedupeFindings([...scan.findings, ...gateRun.findings]),
  }
}

function gateStatusCounts(gates: readonly NoCowboyGateOutcome[]): string {
  const passed = gates.filter((gate) => gate.status === "passed").length
  const failed = gates.filter((gate) => gate.status === "failed").length
  const unchecked = gates.filter((gate) => gate.status === "unchecked").length
  return `${passed} passed, ${failed} failed, ${unchecked} unchecked`
}

/** One-line summary for the run summary. */
export function renderNoCowboySummary(result: NoCowboyProfileResult): string {
  if (!result.detected) return "nocowboy profile: not detected"
  const checked = result.artifacts.filter((artifact) => artifact.status === "checked").length
  const unchecked = result.artifacts.filter((artifact) => artifact.status === "unchecked").length
  return `nocowboy profile: ${checked} artifact(s) checked, ${unchecked} unchecked, gates ${gateStatusCounts(result.gates)}, ${result.findings.length} finding(s)`
}

/** The `## NoCowboy profile` section. Deterministic; no clock, no durations. */
export function renderNoCowboySection(
  result: NoCowboyProfileResult | undefined,
  maxFindings = 40,
): string[] {
  if (result === undefined) return []
  const lines = ["## NoCowboy profile", ""]
  if (!result.detected) {
    lines.push("Not detected: none of `nocowboy.json`, `packages/opencode`, `packages/nutausik`, `packages/ui`, `bun.lock` or `turbo.json` is present.")
    lines.push("")
    return lines
  }
  lines.push(`- Detected: yes — ${result.evidence.map((entry) => `\`${entry}\``).join(", ")}`)
  lines.push(`- Artifacts: ${result.artifacts.length} (${result.artifacts.filter((a) => a.status === "checked").length} checked, ${result.artifacts.filter((a) => a.status === "empty").length} empty, ${result.artifacts.filter((a) => a.status === "unchecked").length} unchecked)`)
  lines.push(`- Native gates: ${gateStatusCounts(result.gates)}`)
  lines.push(`- Findings: ${result.findings.length}`)
  lines.push("")
  lines.push("| artifact | packages | checks | files | findings | status |")
  lines.push("| --- | --- | ---: | ---: | ---: | --- |")
  for (const artifact of result.artifacts) {
    lines.push(
      `| \`${artifact.id}\` | ${artifact.packages.map((pkg) => `\`${pkg}\``).join(", ")} | ${artifact.checks.length} | ${artifact.files} | ${artifact.findings} | ${artifact.status} |`,
    )
  }
  lines.push("")
  lines.push("| convention | source | checks |")
  lines.push("| --- | --- | --- |")
  for (const convention of NOCOWBOY_CONVENTIONS) {
    const reused = convention.checks.every((check) => check.source === "reused")
    const fresh = convention.checks.every((check) => check.source === "new")
    const source = reused ? "reused" : fresh ? "new" : "reused + new"
    lines.push(
      `| \`${convention.id}\` | ${source} | ${convention.checks.map((check) => `\`${check.ruleId}\``).join(", ")} |`,
    )
  }
  lines.push("")
  lines.push("Native gates:")
  lines.push("")
  lines.push("| gate | command | status | exit |")
  lines.push("| --- | --- | --- | ---: |")
  for (const gate of result.gates) {
    lines.push(
      `| \`${gate.id}\` | \`${gate.command.join(" ")}\` | ${gate.status} | ${gate.exitCode === null ? "—" : gate.exitCode} |`,
    )
  }
  const uncheckedGates = result.gates.filter((gate) => gate.status === "unchecked")
  if (uncheckedGates.length > 0) {
    lines.push("")
    lines.push("Gates not checked:")
    for (const gate of uncheckedGates) lines.push(`- \`${gate.id}\`: ${gate.evidence.join("; ")}`)
  }
  const partial = result.artifacts.filter((artifact) => artifact.uncheckedChecks.length > 0)
  if (partial.length > 0) {
    lines.push("")
    lines.push("Checks not executed:")
    for (const artifact of partial) {
      lines.push(`- \`${artifact.id}\`: ${artifact.uncheckedChecks.map((ruleId) => `\`${ruleId}\``).join(", ")}`)
    }
  }
  lines.push("")
  lines.push("Gate outcomes are the commands' own exit codes for this run; a gate that is missing, unavailable or over budget is printed `unchecked`, never as a pass.")
  lines.push("")
  lines.push(`Findings (${result.findings.length}):`)
  if (result.findings.length === 0) {
    lines.push("none")
  } else {
    const visible = result.findings.slice(0, maxFindings)
    for (const entry of visible) {
      for (const detail of renderFindingDetail(entry)) lines.push(`  ${detail}`)
    }
    if (result.findings.length > visible.length) {
      lines.push(`  … ${result.findings.length - visible.length} more finding(s)`)
    }
  }
  lines.push("")
  return lines
}
