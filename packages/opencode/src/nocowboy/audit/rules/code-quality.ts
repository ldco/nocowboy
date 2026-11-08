/**
 * The code-quality audit domain.
 *
 * "Best practices" is not one linter. This module maps the domain's categories
 * onto concrete checks, fills the gaps the existing detectors do not cover, and
 * exposes one scan that the audit report and the clean corpus can share.
 *
 * Reuse over duplication: file/function size, complexity, duplication, the
 * unsafe-pattern ratchet, graph layering/dead exports, RENAR mutation survival
 * and the per-language packs are referenced by id, not reimplemented. New
 * deterministic rules exist only where the gap is real:
 *
 *   - `quality-ratchet/empty-catch-uncommented` (text, shared with the ratchet);
 *   - `quality-ratchet/as-any` (text, shared with the ratchet);
 *   - `code-quality/stale-todo` (comments only);
 *   - `code-quality/flaky-test` (sleep/random in a test file);
 *   - `code-quality/magic-number` (numeric literal in a comparison, via the
 *     TypeScript syntax tree).
 *
 * Every category names the checks that implement it and the clean/defect corpus
 * cases that prove them, so a category cannot exist without evidence.
 */

import { readFileSync } from "node:fs"
import { join } from "node:path"
import * as ts from "typescript"
import { parseDefinitionsForFile, parseTokensForFile, type AstDefinition, type AstToken } from "@nocowboy/indexing"
import { isStructuredPath, listAuditSourceFiles } from "../capability"
import { createFinding, dedupeFindings, type AuditFinding, type FindingDetector, type FindingSeverity } from "../finding"
import { PACK_LANGUAGES } from "../languages/catalog"
import { fileLanguage } from "../languages/detect"
import { scanStructureFiles } from "./structure-scan"
import { STRUCTURE_RULE_IDS, type StructureThresholds } from "./structure"
import { scanUnsafeSource } from "./unsafe"
import {
  findAsAnyHits,
  findFlakyTestHits,
  findStaleTodoHits,
  findUncommentedEmptyCatches,
  type CodeQualitySource,
  type TextHit,
} from "./code-quality-text"

/** Code-quality rules are language-independent; a finding carries the file's language. */
const CODE_QUALITY_LANGUAGE = "any"
const CODE_QUALITY_RULE_VERSION = "1.0.0"
const CODE_QUALITY_REPRO = "bun scripts/audit-full-report.ts"

export const CODE_QUALITY_RULE_IDS = {
  staleTodo: "code-quality/stale-todo",
  flakyTest: "code-quality/flaky-test",
  magicNumber: "code-quality/magic-number",
} as const

/** Rules implemented elsewhere and referenced by this domain, never duplicated. */
export const REUSED_QUALITY_RULE_IDS = {
  emptyCatch: "quality-ratchet/empty-catch-uncommented",
  asAny: "quality-ratchet/as-any",
  nonNullAssertion: "quality-ratchet/non-null-assertion",
  floatingPromise: "quality-ratchet/floating-promise",
  unawaitedAsyncCall: "quality-ratchet/unawaited-async-call",
  spawnWithoutCleanup: "quality-ratchet/spawn-without-cleanup",
  listenerWithoutRemoval: "quality-ratchet/listener-without-removal",
  timerWithoutClear: "quality-ratchet/timer-without-clear",
} as const

/** Structural twin of the registry rule, kept local so `registry.ts` stays cycle-free. */
interface CodeQualityCatalogRule {
  language: string
  id: string
  version: string
  scope: string
  detector: FindingDetector
  autofixable: boolean
}

/** Registry entries appended to `CORE_RULES`; never rewritten in place. */
export const CODE_QUALITY_RULES: readonly CodeQualityCatalogRule[] = [
  {
    language: CODE_QUALITY_LANGUAGE,
    id: CODE_QUALITY_RULE_IDS.staleTodo,
    version: CODE_QUALITY_RULE_VERSION,
    scope: "source comments carrying TODO/FIXME/HACK/XXX",
    detector: "deterministic",
    autofixable: false,
  },
  {
    language: "typescript",
    id: CODE_QUALITY_RULE_IDS.flakyTest,
    version: CODE_QUALITY_RULE_VERSION,
    scope: "test files that call Bun.sleep or Math.random",
    detector: "deterministic",
    autofixable: false,
  },
  {
    language: "typescript",
    id: CODE_QUALITY_RULE_IDS.magicNumber,
    version: CODE_QUALITY_RULE_VERSION,
    scope: "integer >= 10 used directly in a comparison expression",
    detector: "deterministic",
    autofixable: false,
  },
]

export type CodeQualityCategoryId =
  | "structure"
  | "reliability"
  | "types"
  | "tests"
  | "documentation"
  | "cleanliness"
  | "language"

interface CodeQualityCategory {
  id: CodeQualityCategoryId
  title: string
  /** Rule ids or `prefix/*` patterns that implement the category. */
  checks: readonly string[]
  /** Clean or defect corpus case ids that prove the checks. */
  corpus: readonly string[]
}

/**
 * The seven required categories. A check list without a corpus case is not
 * expressible: the type requires both, and a test verifies every id resolves.
 */
export const CODE_QUALITY_CATEGORIES: readonly CodeQualityCategory[] = [
  {
    id: "structure",
    title: "Structure",
    checks: [
      STRUCTURE_RULE_IDS.fileLength,
      STRUCTURE_RULE_IDS.functionLength,
      STRUCTURE_RULE_IDS.cyclomaticComplexity,
      "duplication/normalized-ast",
      "graph/import-cycles",
      "graph/layer-violations",
    ],
    corpus: ["cq-ts-structure-clean", "cq-ts-structure-defect"],
  },
  {
    id: "reliability",
    title: "Reliability",
    checks: [
      REUSED_QUALITY_RULE_IDS.emptyCatch,
      REUSED_QUALITY_RULE_IDS.floatingPromise,
      REUSED_QUALITY_RULE_IDS.unawaitedAsyncCall,
      REUSED_QUALITY_RULE_IDS.spawnWithoutCleanup,
      REUSED_QUALITY_RULE_IDS.listenerWithoutRemoval,
      REUSED_QUALITY_RULE_IDS.timerWithoutClear,
      "semantic/*",
    ],
    corpus: ["cq-ts-reliability-clean", "cq-ts-reliability-defect", "cq-ts-reliability-resource"],
  },
  {
    id: "types",
    title: "Types and contracts",
    checks: [REUSED_QUALITY_RULE_IDS.asAny, REUSED_QUALITY_RULE_IDS.nonNullAssertion],
    corpus: ["cq-ts-types-clean", "cq-ts-types-defect"],
  },
  {
    id: "tests",
    title: "Tests",
    checks: [CODE_QUALITY_RULE_IDS.flakyTest, "renar/pos-without-neg", "renar/surviving-mutant"],
    corpus: ["cq-ts-tests-clean", "cq-ts-tests-defect"],
  },
  {
    id: "documentation",
    title: "Documentation",
    checks: [
      CODE_QUALITY_RULE_IDS.staleTodo,
      "asset/markdown-broken-link",
      "asset/markdown-stale-reference",
    ],
    corpus: ["cq-ts-docs-clean", "cq-ts-docs-defect"],
  },
  {
    id: "cleanliness",
    title: "Cleanliness",
    checks: [
      "graph/dead-exports",
      "graph/unreachable-symbols",
      CODE_QUALITY_RULE_IDS.magicNumber,
    ],
    corpus: ["cq-ts-cleanliness-clean", "cq-ts-cleanliness-defect"],
  },
  {
    id: "language",
    title: "Per-language best practices",
    checks: ["language/typescript/*", "language/python/*", "language/go/*", "language/rust/*"],
    corpus: ["ts-pack-clean", "py-pack-clean", "go-pack-clean", "rust-pack-clean"],
  },
]

const EXPLICIT_RULE_CATEGORY: Readonly<Record<string, CodeQualityCategoryId>> = {
  [CODE_QUALITY_RULE_IDS.staleTodo]: "documentation",
  [CODE_QUALITY_RULE_IDS.flakyTest]: "tests",
  [CODE_QUALITY_RULE_IDS.magicNumber]: "cleanliness",
  [REUSED_QUALITY_RULE_IDS.emptyCatch]: "reliability",
  [REUSED_QUALITY_RULE_IDS.asAny]: "types",
  [REUSED_QUALITY_RULE_IDS.nonNullAssertion]: "types",
  [REUSED_QUALITY_RULE_IDS.floatingPromise]: "reliability",
  [REUSED_QUALITY_RULE_IDS.unawaitedAsyncCall]: "reliability",
  [REUSED_QUALITY_RULE_IDS.spawnWithoutCleanup]: "reliability",
  [REUSED_QUALITY_RULE_IDS.listenerWithoutRemoval]: "reliability",
  [REUSED_QUALITY_RULE_IDS.timerWithoutClear]: "reliability",
  "duplication/normalized-ast": "structure",
  "graph/import-cycles": "structure",
  "graph/layer-violations": "structure",
  "graph/dead-exports": "cleanliness",
  "graph/unreachable-symbols": "cleanliness",
  "asset/markdown-broken-link": "documentation",
  "asset/markdown-stale-reference": "documentation",
  "renar/pos-without-neg": "tests",
  "renar/surviving-mutant": "tests",
}

const PREFIX_RULE_CATEGORY: ReadonlyArray<readonly [string, CodeQualityCategoryId]> = [
  ["structure/", "structure"],
  ["language/", "language"],
  ["semantic/", "reliability"],
]

/** The category a rule belongs to, or `undefined` for a finding outside this domain. */
export function categoryForRule(ruleId: string): CodeQualityCategoryId | undefined {
  const explicit = EXPLICIT_RULE_CATEGORY[ruleId]
  if (explicit) return explicit
  for (const [prefix, category] of PREFIX_RULE_CATEGORY) {
    if (ruleId.startsWith(prefix)) return category
  }
  return undefined
}

/** Exact match, or prefix match for `prefix/*` checks. */
export function checkMatchesRule(check: string, ruleId: string): boolean {
  if (check.endsWith("/*")) return ruleId.startsWith(check.slice(0, -1))
  return check === ruleId
}

function languageOf(path: string): string {
  return fileLanguage(path)?.language ?? "unknown"
}

function finding(input: {
  language: string
  ruleId: string
  severity: FindingSeverity
  path: string
  line: number
  symbol: string
  evidence: string[]
  message: string
}): AuditFinding {
  return createFinding({
    language: input.language,
    ruleId: input.ruleId,
    ruleVersion: CODE_QUALITY_RULE_VERSION,
    severity: input.severity,
    confidence: "confirmed",
    detector: "deterministic",
    path: input.path,
    line: input.line,
    symbol: input.symbol,
    evidence: input.evidence,
    repro: CODE_QUALITY_REPRO,
    message: input.message,
  })
}

function textFindings(hits: readonly TextHit[], input: {
  ruleId: string
  severity: FindingSeverity
  symbol: string
}): AuditFinding[] {
  return hits.map((hit) =>
    finding({
      language: languageOf(hit.path),
      ruleId: input.ruleId,
      severity: input.severity,
      path: hit.path,
      line: hit.line,
      symbol: `${input.symbol}:${hit.line}`,
      evidence: [`${hit.path}:${hit.line} ${hit.detail}`],
      message: hit.detail,
    }),
  )
}

const COMPARISON_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
])

/** A numeric literal below this value is a loop/boundary constant, not a magic business rule. */
const MAGIC_NUMBER_MIN = 10

interface MagicNumberHit {
  line: number
  value: number
}

function numericValue(node: ts.Node): number | undefined {
  if (!ts.isNumericLiteral(node)) return undefined
  const value = Number(node.text.replace(/_/g, ""))
  return Number.isFinite(value) ? value : undefined
}

/** Integer literals >= `MAGIC_NUMBER_MIN` used directly in a comparison. */
export function findMagicNumbers(path: string, source: string): MagicNumberHit[] {
  const kind = path.endsWith(".tsx") || path.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind)
  const hits: MagicNumberHit[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node) && COMPARISON_OPERATORS.has(node.operatorToken.kind)) {
      for (const operand of [node.left, node.right]) {
        const value = numericValue(operand)
        if (value === undefined || value < MAGIC_NUMBER_MIN || !Number.isInteger(value)) continue
        hits.push({ line: file.getLineAndCharacterOfPosition(operand.getStart(file)).line + 1, value })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return hits.sort((left, right) => left.line - right.line || left.value - right.value)
}

/** Deterministic findings for one source file. Pure apart from the parser. */
export function scanCodeQualitySource(path: string, source: string): AuditFinding[] {
  const files: CodeQualitySource[] = [{ path, source }]
  const findings: AuditFinding[] = []
  findings.push(
    ...textFindings(findUncommentedEmptyCatches(files).hits, {
      ruleId: REUSED_QUALITY_RULE_IDS.emptyCatch,
      severity: "error",
      symbol: "empty-catch",
    }),
  )
  if (isStructuredPath(path)) {
    findings.push(...scanUnsafeSource(path, source))
    findings.push(
      ...textFindings(findAsAnyHits(files), {
        ruleId: REUSED_QUALITY_RULE_IDS.asAny,
        severity: "warning",
        symbol: "as-any",
      }),
    )
    findings.push(
      ...textFindings(findFlakyTestHits({ path, source }), {
        ruleId: CODE_QUALITY_RULE_IDS.flakyTest,
        severity: "warning",
        symbol: "flaky-test",
      }),
    )
    findings.push(
      ...findMagicNumbers(path, source).map((hit) =>
        finding({
          language: languageOf(path),
          ruleId: CODE_QUALITY_RULE_IDS.magicNumber,
          severity: "info",
          path,
          line: hit.line,
          symbol: `magic-number:${hit.line}:${hit.value}`,
          evidence: [`${path}:${hit.line} numeric literal ${hit.value} in a comparison`],
          message: `magic number ${hit.value} is used directly in a comparison; name the constant`,
        }),
      ),
    )
  }
  findings.push(
    ...textFindings(findStaleTodoHits({ path, source }), {
      ruleId: CODE_QUALITY_RULE_IDS.staleTodo,
      severity: "info",
      symbol: "stale-todo",
    }),
  )
  return findings
}

export interface CodeQualityUnchecked {
  /** Language id without a language pack. */
  language: string
  /** Files that proved the language. */
  files: number
  /** Stable reason literal: `unsupported-language` or `unreadable`. */
  reason: string
}

interface CodeQualityScanStats {
  files: number
  structuredFiles: number
  findings: number
}

interface CodeQualityScanResult {
  findings: AuditFinding[]
  unchecked: CodeQualityUnchecked[]
  stats: CodeQualityScanStats
}

interface CodeQualityScanOptions {
  /** Languages with a language pack; defaults to the shipped catalog. */
  knownLanguages?: readonly string[]
  /** Structure thresholds, forwarded to the existing structure scanner. */
  thresholds?: Partial<StructureThresholds>
}

function sortUnchecked(entries: readonly CodeQualityUnchecked[]): CodeQualityUnchecked[] {
  return [...entries].sort(
    (left, right) => left.language.localeCompare(right.language) || left.reason.localeCompare(right.reason),
  )
}

/**
 * Scan in-memory sources. The structure scanner is the shipped one; the new
 * text rules run on every language, the AST rules only where a structured AST
 * exists. A language without a pack is reported unchecked for its per-language
 * best practices, never silently treated as covered.
 */
export function scanCodeQualitySources(
  files: readonly CodeQualitySource[],
  options: CodeQualityScanOptions = {},
): CodeQualityScanResult {
  const known = new Set((options.knownLanguages ?? PACK_LANGUAGES).map((language) => language.toLowerCase()))
  const structure = scanStructureFiles(files, options.thresholds ? { thresholds: options.thresholds } : {})
  const findings: AuditFinding[] = [...structure.findings]
  const unchecked = new Map<string, number>()
  let structuredFiles = 0
  for (const file of files) {
    if (isStructuredPath(file.path)) structuredFiles++
    findings.push(...scanCodeQualitySource(file.path, file.source))
    const language = fileLanguage(file.path)?.language
    if (!language || known.has(language)) continue
    unchecked.set(language, (unchecked.get(language) ?? 0) + 1)
  }
  const unique = dedupeFindings(findings).sort(
    (left, right) =>
      left.ruleId.localeCompare(right.ruleId) || left.path.localeCompare(right.path) || left.line - right.line,
  )
  return {
    findings: unique,
    unchecked: sortUnchecked(
      [...unchecked.entries()].map(([language, count]) => ({ language, files: count, reason: "unsupported-language" })),
    ),
    stats: { files: files.length, structuredFiles, findings: unique.length },
  }
}

interface CodeQualityProjectOptions extends CodeQualityScanOptions {
  /** Repository-relative files; defaults to the audit scope walk. */
  files?: readonly string[]
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Read the audit scope, parse structured files, and scan. Never mutates the tree. */
export async function scanCodeQualityProject(
  root: string,
  options: CodeQualityProjectOptions = {},
): Promise<CodeQualityScanResult> {
  const paths = options.files ?? listAuditSourceFiles(root)
  const files: Array<CodeQualitySource & { tokens?: readonly AstToken[]; definitions?: readonly AstDefinition[] }> = []
  const unreadable: CodeQualityUnchecked[] = []
  for (const path of paths) {
    let source: string
    try {
      source = readFileSync(join(root, path), "utf-8")
    } catch (error) {
      // An unreadable file is a coverage hole, never a silent skip.
      unreadable.push({ language: languageOf(path), files: 1, reason: `unreadable: ${messageOf(error)}` })
      continue
    }
    if (!isStructuredPath(path)) {
      files.push({ path, source })
      continue
    }
    const full = join(root, path)
    const tokens = await parseTokensForFile(full)
    const definitions = await parseDefinitionsForFile(full)
    files.push({ path, source, tokens, definitions })
  }
  const result = scanCodeQualitySources(files, options)
  return { ...result, unchecked: sortUnchecked([...result.unchecked, ...unreadable]) }
}
