/**
 * Security checks implemented by an existing detector.
 *
 * The language packs own XSS sinks, dynamic evaluation, hardcoded secrets,
 * Python deserialization and `shell=True`; the API domain owns mass assignment,
 * GraphQL depth/introspection, webhook verification, idempotency and CORS; the
 * devops domain owns container root, proxy TLS/headers/rate limits/admin and
 * image/CI pinning; the asset domain retains open IaC ingress; the dependency
 * domain owns lockfile integrity. This module reuses the executable pipelines
 * and cites the pipeline-only checks by id, attaching the ASVS/CWE metadata the
 * security domain requires. It does not re-implement them.
 *
 * Boundary: this is the web-profile Secure pillar. CLI/TUI/MCP/desktop
 * specifics stay in the RISE item and its profiles.
 */

import { scanAssetFile } from "../assets/detectors"
import { assetTypeForPath } from "../assets/paths"
import { analyzeInfraFiles } from "../../infra"
import { detectInfraTools } from "../../infra/detect"
import type { AuditFinding } from "../../finding"
import { PYTHON_RULES } from "../../languages/python/rules"
import { TYPESCRIPT_RULES } from "../../languages/typescript/rules"
import type { RuleMatch } from "../../languages/types"
import {
  REUSED_SECURITY_RULE_IDS,
  type SecurityCategoryId,
  type SecurityFile,
  type SecurityRuleDefinition,
} from "./types"

interface ReuseSpec {
  /** Registered rule id; the finding names this id. */
  id: string
  category: SecurityCategoryId
  /** Pack language and spec id whose matcher is reused. */
  packLanguage: "typescript" | "python"
  packRule: string
  asvs: readonly string[]
  cwe: readonly number[]
  severity: SecurityRuleDefinition["severity"]
  scope: string
  message: string
  /** True when the shared precision policy already proves zero false positives. */
  sharedBlocking: boolean
}

const REUSE_SPECS: readonly ReuseSpec[] = [
  {
    id: REUSED_SECURITY_RULE_IDS.tsUnsafeHtml,
    category: "input",
    packLanguage: "typescript",
    packRule: "ts-unsafe-html-sink",
    asvs: ["1.1.1"],
    cwe: [79],
    severity: "error",
    scope: "untrusted HTML written into the DOM",
    message: "untrusted HTML reaches a DOM sink without sanitizing",
    sharedBlocking: true,
  },
  {
    id: REUSED_SECURITY_RULE_IDS.tsDynamicEval,
    category: "input",
    packLanguage: "typescript",
    packRule: "ts-dynamic-eval",
    asvs: ["1.2.1"],
    cwe: [95],
    severity: "critical",
    scope: "eval/new Function on dynamic input",
    message: "dynamic evaluation executes arbitrary code from string input",
    sharedBlocking: true,
  },
  {
    id: REUSED_SECURITY_RULE_IDS.tsHardcodedSecret,
    category: "crypto",
    packLanguage: "typescript",
    packRule: "ts-hardcoded-secret",
    asvs: ["11.4.1"],
    cwe: [798],
    severity: "critical",
    scope: "credential literal committed to the repository",
    message: "a credential literal is committed to the repository",
    sharedBlocking: true,
  },
  {
    id: REUSED_SECURITY_RULE_IDS.pyPickle,
    category: "input",
    packLanguage: "python",
    packRule: "py-pickle-load",
    asvs: ["1.7.1"],
    cwe: [502],
    severity: "critical",
    scope: "unpickling untrusted data",
    message: "unpickling untrusted data can execute arbitrary code",
    sharedBlocking: true,
  },
  {
    id: REUSED_SECURITY_RULE_IDS.pyYaml,
    category: "input",
    packLanguage: "python",
    packRule: "py-unsafe-yaml-load",
    asvs: ["1.7.1"],
    cwe: [502],
    severity: "error",
    scope: "yaml.load without SafeLoader",
    message: "yaml.load without SafeLoader can construct arbitrary objects",
    sharedBlocking: true,
  },
  {
    id: REUSED_SECURITY_RULE_IDS.pyDynamicEval,
    category: "input",
    packLanguage: "python",
    packRule: "py-dynamic-eval",
    asvs: ["1.2.1"],
    cwe: [95],
    severity: "critical",
    scope: "eval/exec on dynamic input",
    message: "eval/exec runs arbitrary code from string input",
    sharedBlocking: true,
  },
  {
    id: REUSED_SECURITY_RULE_IDS.pyShellTrue,
    category: "input",
    packLanguage: "python",
    packRule: "py-subprocess-shell-true",
    asvs: ["1.2.1"],
    cwe: [78],
    severity: "critical",
    scope: "subprocess with shell=True",
    message: "subprocess with shell=True interprets input as shell syntax",
    sharedBlocking: true,
  },
]

interface AssetReuseSpec {
  /** Registered asset rule id; the finding names this id. */
  id: string
  category: SecurityCategoryId
  /** Asset type ids from the catalog whose scanner owns the detector. */
  assetTypes: readonly string[]
  asvs: readonly string[]
  cwe: readonly number[]
  severity: SecurityRuleDefinition["severity"]
  scope: string
  message: string
}

const ASSET_REUSE_SPECS: readonly AssetReuseSpec[] = [
  {
    id: REUSED_SECURITY_RULE_IDS.assetIacOpenIngress,
    category: "cloud-infra",
    assetTypes: ["terraform", "ansible"],
    asvs: ["13.1.3"],
    cwe: [284],
    severity: "warning",
    scope: "IaC ingress open to 0.0.0.0/0 (asset/infra-iac-open-ingress)",
    message: "IaC ingress is open to the whole internet",
  },
]

interface DevopsReuseSpec {
  /** Registered devops rule id; the finding names this id. */
  id: string
  category: SecurityCategoryId
  asvs: readonly string[]
  cwe: readonly number[]
  severity: SecurityRuleDefinition["severity"]
  scope: string
  message: string
}

/**
 * The devops pipeline is now the single owner of container/proxy findings. This
 * spec re-runs that pipeline on one infra file and filters to the rule id; the
 * security domain does not own a second container detector.
 */
const DEVOPS_REUSE_SPECS: readonly DevopsReuseSpec[] = [
  {
    id: REUSED_SECURITY_RULE_IDS.devopsDockerRootUser,
    category: "cloud-infra",
    asvs: ["13.1.4"],
    cwe: [250],
    severity: "warning",
    scope: "Dockerfile with no USER or USER root (devops/docker/root-user)",
    message: "container runs as root (no non-root USER)",
  },
  {
    id: REUSED_SECURITY_RULE_IDS.devopsTerraformPublicResource,
    category: "cloud-infra",
    asvs: ["13.1.2"],
    cwe: [732],
    severity: "warning",
    scope: "Terraform resource flagged public (devops/terraform/public-resource)",
    message: "a Terraform resource is public",
  },
  {
    id: REUSED_SECURITY_RULE_IDS.devopsTerraformWildcardIam,
    category: "cloud-infra",
    asvs: ["13.1.1"],
    cwe: [732],
    severity: "warning",
    scope: "Terraform IAM policy with wildcard actions (devops/terraform/wildcard-iam)",
    message: "a Terraform IAM policy grants wildcard actions",
  },
  {
    id: REUSED_SECURITY_RULE_IDS.devopsS3PublicBucket,
    category: "cloud-infra",
    asvs: ["13.1.2"],
    cwe: [732],
    severity: "warning",
    scope: "S3/MinIO bucket with a public ACL (devops/s3/public-bucket)",
    message: "an object-store bucket is public",
  },
]

const DEVOPS_FINDINGS: WeakMap<SecurityFile, readonly AuditFinding[]> = new WeakMap()
const DEVOPS_FILES: WeakMap<SecurityFile, boolean> = new WeakMap()

/** Config/infra extensions worth asking the devops detector about. */
const DEVOPS_EXTENSIONS: ReadonlySet<string> = new Set([
  "yml",
  "yaml",
  "json",
  "toml",
  "env",
  "conf",
  "cfg",
  "cnf",
  "ini",
  "tf",
  "tfvars",
  "hcl",
  "service",
  "timer",
  "socket",
  "cron",
  "txt",
  "properties",
])

function isDevopsFile(file: SecurityFile): boolean {
  const cached = DEVOPS_FILES.get(file)
  if (cached !== undefined) return cached
  const base = file.basename.toLowerCase()
  const candidate =
    base.startsWith("dockerfile") ||
    base.endsWith(".dockerfile") ||
    base === "caddyfile" ||
    base === "haproxy.cfg" ||
    DEVOPS_EXTENSIONS.has(file.extension)
  const detected = candidate && detectInfraTools([{ path: file.path, source: file.source }]).length > 0
  DEVOPS_FILES.set(file, detected)
  return detected
}

function devopsFindings(file: SecurityFile): readonly AuditFinding[] {
  const cached = DEVOPS_FINDINGS.get(file)
  if (cached) return cached
  const findings = isDevopsFile(file) ? analyzeInfraFiles([{ path: file.path, source: file.source }]).findings : []
  DEVOPS_FINDINGS.set(file, findings)
  return findings
}

function devopsDefinition(spec: DevopsReuseSpec): SecurityRuleDefinition {
  return {
    id: spec.id,
    category: spec.category,
    asvs: spec.asvs,
    cwe: spec.cwe,
    severity: spec.severity,
    // Devops findings are hypotheses by contract; the adapter proves the
    // config pattern, not that the deployment is reachable.
    confidence: "hypothesis",
    detector: "deterministic",
    scope: spec.scope,
    message: spec.message,
    surface: (file) => isDevopsFile(file),
    match: (file) =>
      devopsFindings(file)
        .filter((finding) => finding.ruleId === spec.id)
        .map((finding) => ({ line: finding.line, evidence: finding.evidence.join(" | ") })),
  }
}

/**
 * Checks owned by another pipeline that already produces its own findings and
 * coverage. The security category cites them by id: the report counts them in
 * the category coverage and maps their findings when the caller passes them,
 * but the security scan does not re-run the pipeline.
 */
export const REUSED_CITED_SECURITY_CHECKS: readonly {
  id: string
  category: SecurityCategoryId
  asvs: readonly string[]
  cwe: readonly number[]
}[] = [
  { id: REUSED_SECURITY_RULE_IDS.apiMassAssignment, category: "api-abuse", asvs: ["4.1.1"], cwe: [915] },
  { id: REUSED_SECURITY_RULE_IDS.apiGraphqlIntrospection, category: "api-abuse", asvs: ["4.2.2"], cwe: [200] },
  { id: REUSED_SECURITY_RULE_IDS.apiGraphqlDepth, category: "api-abuse", asvs: ["4.2.3"], cwe: [400] },
  { id: REUSED_SECURITY_RULE_IDS.apiWebhookUnverified, category: "api-abuse", asvs: ["4.3.1"], cwe: [345] },
  { id: REUSED_SECURITY_RULE_IDS.apiMissingIdempotency, category: "api-abuse", asvs: ["4.3.2"], cwe: [662] },
  { id: REUSED_SECURITY_RULE_IDS.apiCorsCredentials, category: "api-abuse", asvs: ["13.4.1"], cwe: [942] },
  { id: REUSED_SECURITY_RULE_IDS.devopsNginxNoRateLimit, category: "api-abuse", asvs: ["4.2.1"], cwe: [770] },
  { id: REUSED_SECURITY_RULE_IDS.devopsTraefikNoRateLimit, category: "api-abuse", asvs: ["4.2.1"], cwe: [770] },
  { id: REUSED_SECURITY_RULE_IDS.devopsCaddyNoRateLimit, category: "api-abuse", asvs: ["4.2.1"], cwe: [770] },
  { id: REUSED_SECURITY_RULE_IDS.devopsEnvoyNoRateLimit, category: "api-abuse", asvs: ["4.2.1"], cwe: [770] },
  { id: REUSED_SECURITY_RULE_IDS.devopsHaproxyNoRateLimit, category: "api-abuse", asvs: ["4.2.1"], cwe: [770] },
  { id: REUSED_SECURITY_RULE_IDS.devopsNginxMissingSecurityHeaders, category: "config", asvs: ["13.4.1"], cwe: [693] },
  { id: REUSED_SECURITY_RULE_IDS.devopsTraefikMissingSecurityHeaders, category: "config", asvs: ["13.4.1"], cwe: [693] },
  { id: REUSED_SECURITY_RULE_IDS.devopsCaddyMissingSecurityHeaders, category: "config", asvs: ["13.4.1"], cwe: [693] },
  { id: REUSED_SECURITY_RULE_IDS.devopsEnvoyMissingSecurityHeaders, category: "config", asvs: ["13.4.1"], cwe: [693] },
  { id: REUSED_SECURITY_RULE_IDS.devopsHaproxyMissingSecurityHeaders, category: "config", asvs: ["13.4.1"], cwe: [693] },
  { id: REUSED_SECURITY_RULE_IDS.devopsNginxMissingTls, category: "config", asvs: ["13.4.1"], cwe: [319] },
  { id: REUSED_SECURITY_RULE_IDS.devopsNginxMissingTlsRedirect, category: "config", asvs: ["13.4.1"], cwe: [319] },
  { id: REUSED_SECURITY_RULE_IDS.devopsTraefikMissingTlsRedirect, category: "config", asvs: ["13.4.1"], cwe: [319] },
  { id: REUSED_SECURITY_RULE_IDS.devopsCaddyPlainHttp, category: "config", asvs: ["13.4.1"], cwe: [319] },
  { id: REUSED_SECURITY_RULE_IDS.devopsEnvoyMissingTls, category: "config", asvs: ["13.4.1"], cwe: [319] },
  { id: REUSED_SECURITY_RULE_IDS.devopsHaproxyMissingTls, category: "config", asvs: ["13.4.1"], cwe: [319] },
  { id: REUSED_SECURITY_RULE_IDS.devopsNginxExposedAdmin, category: "config", asvs: ["13.3.1"], cwe: [489] },
  { id: REUSED_SECURITY_RULE_IDS.devopsTraefikDashboardExposed, category: "config", asvs: ["13.3.1"], cwe: [489] },
  { id: REUSED_SECURITY_RULE_IDS.devopsTraefikInsecureDashboard, category: "config", asvs: ["13.3.1"], cwe: [489] },
  { id: REUSED_SECURITY_RULE_IDS.devopsCaddyExposedAdmin, category: "config", asvs: ["13.3.1"], cwe: [489] },
  { id: REUSED_SECURITY_RULE_IDS.devopsEnvoyAdminExposed, category: "config", asvs: ["13.3.1"], cwe: [489] },
  { id: REUSED_SECURITY_RULE_IDS.devopsHaproxyExposedStats, category: "config", asvs: ["13.3.1"], cwe: [489] },
  { id: REUSED_SECURITY_RULE_IDS.devopsDockerLatestTag, category: "cloud-infra", asvs: ["13.2.2"], cwe: [1104] },
  { id: REUSED_SECURITY_RULE_IDS.devopsS3NoEncryption, category: "crypto", asvs: ["11.2.1"], cwe: [311] },
  { id: REUSED_SECURITY_RULE_IDS.devopsPrometheusNoAlerting, category: "observability", asvs: ["16.3.1"], cwe: [778] },
  { id: REUSED_SECURITY_RULE_IDS.devopsCiUnpinnedAction, category: "cloud-infra", asvs: ["13.2.2"], cwe: [829] },
  { id: REUSED_SECURITY_RULE_IDS.depsLockfileIntegrity, category: "cloud-infra", asvs: ["13.2.2"], cwe: [1104] },
]

function packMatches(spec: ReuseSpec, source: string): RuleMatch[] {
  const pack = spec.packLanguage === "typescript" ? TYPESCRIPT_RULES : PYTHON_RULES
  const entry = pack.find((candidate) => candidate.id === spec.packRule)
  if (!entry) throw new Error(`security domain reuses unknown pack rule ${spec.packLanguage}/${spec.packRule}`)
  return entry.match(source)
}

function assetDefinition(spec: AssetReuseSpec): SecurityRuleDefinition {
  return {
    id: spec.id,
    category: spec.category,
    asvs: spec.asvs,
    cwe: spec.cwe,
    severity: spec.severity,
    // Asset findings are hypotheses by contract: the detector proves the
    // pattern, not that the deployment is exposed.
    confidence: "hypothesis",
    detector: "deterministic",
    scope: spec.scope,
    message: spec.message,
    surface: (file) => {
      const type = assetTypeForPath(file.path)
      return type !== undefined && spec.assetTypes.includes(type.id)
    },
    match: (file) => {
      // The catalog is the single owner of path classification; a new
      // Terraform/Ansible matcher cannot diverge from this reuse.
      const type = assetTypeForPath(file.path)
      if (!type || !spec.assetTypes.includes(type.id)) return []
      return scanAssetFile(type, file.path, file.source, "")
        .filter((finding) => finding.ruleId === spec.id)
        .map((finding) => ({
          line: finding.line,
          evidence: finding.evidence.join(" | "),
        }))
    },
  }
}

function toDefinition(spec: ReuseSpec): SecurityRuleDefinition {
  return {
    id: spec.id,
    category: spec.category,
    asvs: spec.asvs,
    cwe: spec.cwe,
    severity: spec.severity,
    confidence: "confirmed",
    detector: "deterministic",
    scope: spec.scope,
    message: spec.message,
    ...(spec.sharedBlocking ? { blockingEligible: true } : {}),
    match: (file) => {
      if (file.language !== spec.packLanguage) return []
      return packMatches(spec, file.source).map((match) => {
        const hit: { line: number; evidence: string; symbol?: string; detail?: string } = {
          line: match.line,
          evidence: match.evidence,
        }
        if (match.symbol) hit.symbol = match.symbol
        if (match.message) hit.detail = match.message
        return hit
      })
    },
  }
}

/** Reused detectors that the security scan runs: language packs and asset scans. */
export const REUSED_SECURITY_RULES: readonly SecurityRuleDefinition[] = [
  ...REUSE_SPECS.map(toDefinition),
  ...ASSET_REUSE_SPECS.map(assetDefinition),
  ...DEVOPS_REUSE_SPECS.map(devopsDefinition),
]

/** Rule ids that the shared precision policy already holds at FP=0. */
export const SHARED_BLOCKING_SECURITY_CHECKS: readonly string[] = REUSE_SPECS.filter((spec) => spec.sharedBlocking).map(
  (spec) => spec.id,
)

/** Category of every reused check, including the cited API/asset/deps ones. */
export function reusedCheckCategory(ruleId: string): SecurityCategoryId | undefined {
  return (
    REUSE_SPECS.find((spec) => spec.id === ruleId)?.category ??
    ASSET_REUSE_SPECS.find((spec) => spec.id === ruleId)?.category ??
    DEVOPS_REUSE_SPECS.find((spec) => spec.id === ruleId)?.category ??
    REUSED_CITED_SECURITY_CHECKS.find((entry) => entry.id === ruleId)?.category
  )
}
