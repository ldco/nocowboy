/**
 * Security domain scan and coverage.
 *
 * `analyzeSecurityFiles` is the pure seam: it takes in-memory sources, runs
 * every check, attaches ASVS/CWE metadata to each finding, and returns one
 * coverage entry per category. A category is `checked` when the scanned files
 * contain its surface, `empty` when they do not, and `manual` when no automated
 * check can exist. None of those is rendered as a pass.
 */

import { createFinding, dedupeFindings, type AuditFinding } from "../../finding"
import {
  SECURITY_CATEGORIES,
  SECURITY_RULE_IDS,
  SECURITY_UNCHECKED_AREAS,
  SECURITY_MANUAL_CONTROLS,
  type SecurityCategory,
  type SecurityCategoryId,
  type SecurityCoverageEntry,
  type SecurityFile,
  type SecurityHit,
  type SecurityRuleDefinition,
  type SecurityScanResult,
  type SecurityUncheckedEntry,
} from "./types"
import { includes, securityFile } from "./probe"
import { APP_SECURITY_RULES } from "./rules-app"
import { PLATFORM_SECURITY_RULES } from "./rules-platform"
import { REUSED_SECURITY_RULES, SHARED_BLOCKING_SECURITY_CHECKS, reusedCheckCategory } from "./reuse"

const REPRO = "nocowboy audit project-audit --report"

/** Own checks (registered in `CORE_RULES`). Reused checks are already registered. */
export const OWN_SECURITY_RULES: readonly SecurityRuleDefinition[] = [
  ...APP_SECURITY_RULES,
  ...PLATFORM_SECURITY_RULES,
]

/** Every check the domain runs, including the reused detectors. */
export const SECURITY_RULE_DEFINITIONS: readonly SecurityRuleDefinition[] = [
  ...OWN_SECURITY_RULES,
  ...REUSED_SECURITY_RULES,
]

const CATEGORY_BY_RULE: ReadonlyMap<string, SecurityCategoryId> = new Map([
  ...SECURITY_RULE_DEFINITIONS.map((rule) => [rule.id, rule.category] as const),
  [SECURITY_RULE_IDS.defaultCredentials, "config"],
])

/** Category of a security finding, or `undefined` when the rule is not ours. */
export function categoryForSecurityRule(ruleId: string): SecurityCategoryId | undefined {
  return CATEGORY_BY_RULE.get(ruleId) ?? reusedCheckCategory(ruleId)
}

/**
 * Rules that may gate: every one is either proven silent by a clean domain
 * fixture (own rules) or already held at FP=0 by the shared precision policy
 * (reused language-pack rules). The domain test asserts both sides.
 */
export const SECURITY_BLOCKING_CHECKS: readonly string[] = [
  ...OWN_SECURITY_RULES.filter((rule) => rule.blockingEligible === true).map((rule) => rule.id),
  ...SHARED_BLOCKING_SECURITY_CHECKS,
]

/** Surface signals. A signal proves the category exists, not that it is safe. */
const SIGNALS: Readonly<Record<Exclude<SecurityCategoryId, "threat-model">, readonly { id: string; pattern: RegExp }[]>> = {
  authentication: [
    { id: "password", pattern: /\bpassword\b/i },
    { id: "login", pattern: /\b(?:login|signin|sign_in|authenticate)\b/i },
    { id: "password-hashing", pattern: /\b(?:bcrypt|argon2|scrypt|password_hash|hashlib)\b/i },
    { id: "mfa", pattern: /\b(?:mfa|totp|otp|second_factor)\b/i },
  ],
  authorization: [
    { id: "authorization", pattern: /\b(?:authorize|authorization|permission|requireRole|isAdmin)\b/i },
    { id: "role", pattern: /\b(?:role|roles|scope|scopes)\b/i },
    { id: "tenant", pattern: /\b(?:tenantId|tenant_id|organizationId|orgId|ownerId)\b/ },
    { id: "object-lookup", pattern: /\b(?:findUnique|findFirst|findById|findByPk|getOne)\b/ },
  ],
  session: [
    { id: "cookie", pattern: /\b(?:cookie|cookies)\b/i },
    { id: "session", pattern: /\.session\b|\bres\.session\b/ },
    { id: "jwt", pattern: /\b(?:jwt|jose|jsonwebtoken)\b/i },
    { id: "oauth", pattern: /\b(?:oauth|oidc|URLSearchParams|response_type)\b/i },
  ],
  input: [
    { id: "sql", pattern: /\b(?:query|execute|executeRaw|queryRaw)\s*\(/ },
    { id: "html-sink", pattern: /\b(?:innerHTML|dangerouslySetInnerHTML)\b/ },
    { id: "filesystem", pattern: /\b(?:readFile|readFileSync|sendFile|createReadStream)\b/ },
    { id: "command", pattern: /\b(?:exec|execSync|subprocess|os\.system|os\.popen|shell\s*=\s*True)\b/ },
    { id: "deserialization", pattern: /\b(?:pickle|yaml\.load|unserialize|deserialize)\b/ },
    { id: "merge", pattern: /\b(?:merge|mergeDeep|deepMerge|Object\.assign)\s*\(/ },
    { id: "logging", pattern: /\b(?:console\.log|logger\.|log\.(?:info|warn|error))\b/ },
    { id: "xml", pattern: /\b(?:etree|ElementTree|lxml|XMLParser)\b/ },
  ],
  ssrf: [
    { id: "outbound", pattern: /\b(?:fetch|axios|http\.get|https\.get|requests\.(?:get|post)|urlopen)\s*\(/ },
    { id: "redirect", pattern: /\bredirect\s*:/ },
    { id: "metadata", pattern: /\b169\.254\.169\.254\b|\bmetadata\.google\.internal\b/ },
  ],
  crypto: [
    { id: "hashing", pattern: /\b(?:createHash|createHmac|hashlib)\b/ },
    { id: "cipher", pattern: /\b(?:createCipher|createCipheriv|Cipher)\b/ },
    { id: "random", pattern: /\bMath\.random\s*\(|\brandomBytes\b/ },
    { id: "tls", pattern: /\b(?:rejectUnauthorized|NODE_TLS_REJECT_UNAUTHORIZED|verify_ssl)\b/ },
    { id: "secret", pattern: /\b(?:secret|apiKey|api_key|accessToken|access_token)\b/i },
  ],
  "api-abuse": [
    { id: "pagination", pattern: /\b(?:limit|pageSize|per_page|take|pagination)\b/i },
    { id: "graphql", pattern: /\b(?:graphql|introspection|depthLimit)\b/i },
    { id: "webhook", pattern: /\b(?:webhook|signature|idempotency)\b/i },
    { id: "cors", pattern: /\b(?:cors|credentials)\b/i },
  ],
  "business-logic": [
    { id: "money", pattern: /\b(?:price|amount|total|subtotal|unitPrice)\b/i },
    { id: "quantity", pattern: /\b(?:quantity|qty|units)\b/i },
    { id: "ledger", pattern: /\b(?:balance|inventory|coupon|transaction)\b/i },
  ],
  files: [
    { id: "upload", pattern: /\b(?:multer|multipart|upload|originalname|fileFilter)\b/i },
    { id: "archive", pattern: /\b(?:unzip|extractall|tar\.extract|zip)\b/i },
  ],
  "cloud-infra": [
    { id: "docker", pattern: /^\s*(?:FROM|USER)\s+/im },
    { id: "iam", pattern: /\b(?:iam|Action|Resource|Statement|Policy)\b/ },
    { id: "storage", pattern: /\b(?:bucket|s3|acl|AllUsers)\b/i },
    { id: "network", pattern: /\b(?:security_group|cidr_blocks|0\.0\.0\.0\/0|::\/0)\b/ },
    { id: "ci", pattern: /\b(?:workflow|secrets\.|runs-on|steps)\b/ },
    { id: "iac", pattern: /\b(?:terraform|resource\s+["']aws_|actions\s*=\s*\[|acl\s*=)/i },
  ],
  "data-protection": [
    { id: "pii", pattern: /\b(?:email|phone|ssn|cardNumber|passport|dateOfBirth)\b/i },
    { id: "logging", pattern: /\b(?:console\.log|logger\.|log\.(?:info|warn|error))\b/ },
    { id: "retention", pattern: /\b(?:retention|redact|mask|pii)\b/i },
  ],
  observability: [
    { id: "error-handling", pattern: /\b(?:error|exception|traceback)\b/i },
    { id: "route", pattern: /\b(?:app|router|server)\.(?:get|post|use)\s*\(/ },
    { id: "logging", pattern: /\b(?:console\.log|logger\.|log\.(?:info|warn|error))\b/ },
  ],
  config: [
    { id: "credentials", pattern: /\b(?:password|passwd|pwd|admin|changeme)\b/i },
    { id: "debug", pattern: /\b(?:DEBUG|debug|NODE_ENV)\b/ },
    { id: "headers", pattern: /\b(?:helmet|CSP|HSTS|X-Frame-Options|SecurityHeaders)\b/i },
    { id: "cors", pattern: /\b(?:cors|Access-Control-Allow-Origin)\b/i },
  ],
}

export interface SecurityScanOptions {
  /** Restrict the run to these rule ids; the clean-corpus proof uses this. */
  only?: readonly string[]
}

function isSelected(rule: SecurityRuleDefinition, only: ReadonlySet<string> | undefined): boolean {
  return !only || only.has(rule.id)
}

function findingFor(rule: SecurityRuleDefinition, file: SecurityFile, hit: SecurityHit): AuditFinding {
  const asvs = rule.asvs.map((id) => `ASVS ${id}`)
  const cwe = rule.cwe.map((id) => `CWE-${id}`)
  const detail = hit.detail ? `: ${hit.detail}` : ""
  return createFinding({
    language: file.kind === "config" ? "any" : file.language,
    ruleId: rule.id,
    ruleVersion: "1.0.0",
    severity: rule.severity,
    confidence: rule.confidence,
    detector: rule.detector ?? "deterministic",
    path: file.path,
    line: hit.line,
    evidence: [hit.evidence, ...asvs, ...cwe],
    repro: REPRO,
    message: `${rule.message}${detail} [${asvs.join(", ")}; ${cwe.join(", ")}]`,
    symbol: hit.symbol ?? `security:${rule.id}`,
  })
}

function coverageEntries(
  categories: readonly SecurityCategory[],
  files: readonly SecurityFile[],
  findings: readonly AuditFinding[],
): SecurityCoverageEntry[] {
  const findingCounts = new Map<SecurityCategoryId, number>()
  for (const finding of findings) {
    const category = categoryForSecurityRule(finding.ruleId)
    if (!category) continue
    findingCounts.set(category, (findingCounts.get(category) ?? 0) + 1)
  }
  const entries: SecurityCoverageEntry[] = []
  for (const category of categories) {
    if (category.manual) {
      entries.push({
        id: category.id,
        title: category.title,
        status: "manual",
        files: 0,
        findings: 0,
        checks: category.checks,
        signals: [],
        reason: "human attestation required; no automated check can prove it",
      })
      continue
    }
    const signals = SIGNALS[category.id as Exclude<SecurityCategoryId, "threat-model">]
    const matchedSignals = new Set<string>()
    let matchedFiles = 0
    for (const file of files) {
      const matched = signals.filter((signal) => includes(file, signal.pattern))
      if (matched.length === 0) continue
      matchedFiles++
      for (const signal of matched) matchedSignals.add(signal.id)
    }
    entries.push({
      id: category.id,
      title: category.title,
      status: matchedFiles > 0 ? "checked" : "empty",
      files: matchedFiles,
      findings: findingCounts.get(category.id) ?? 0,
      checks: category.checks,
      signals: [...matchedSignals].sort(),
      ...(matchedFiles === 0 ? { reason: "no surface detected in the scanned files" } : {}),
    })
  }
  return entries
}

function uncheckedEntries(): SecurityUncheckedEntry[] {
  return SECURITY_UNCHECKED_AREAS.map((area) => ({ ...area, files: 0 }))
}

/**
 * Analyze in-memory sources. The test and corpus seam.
 *
 * `only` restricts the executed rules but keeps the coverage table complete: a
 * rule-level clean proof must not report the whole domain clean because it ran
 * one rule.
 */
export function analyzeSecurityFiles(
  files: readonly { path: string; source: string }[],
  options: SecurityScanOptions = {},
): SecurityScanResult {
  const inputs = files.map((file) => securityFile(file.path, file.source))
  const only = options.only ? new Set(options.only) : undefined
  const findings: AuditFinding[] = []
  const evaluated: Record<string, number> = {}
  for (const file of inputs) {
    for (const rule of SECURITY_RULE_DEFINITIONS) {
      if (!isSelected(rule, only)) continue
      if (rule.surface && !rule.surface(file)) continue
      evaluated[rule.id] = (evaluated[rule.id] ?? 0) + 1
      for (const hit of rule.match(file)) findings.push(findingFor(rule, file, hit))
    }
  }
  const unique = dedupeFindings(findings).sort(
    (left, right) =>
      left.ruleId.localeCompare(right.ruleId) || left.path.localeCompare(right.path) || left.line - right.line,
  )
  return {
    findings: unique,
    categories: coverageEntries(SECURITY_CATEGORIES, inputs, unique),
    unchecked: uncheckedEntries(),
    manual: SECURITY_MANUAL_CONTROLS,
    blocking: SECURITY_BLOCKING_CHECKS,
    evaluated,
    stats: {
      files: inputs.length,
      findings: unique.length,
      codeFiles: inputs.filter((file) => file.kind === "code").length,
      configFiles: inputs.filter((file) => file.kind === "config").length,
    },
  }
}
