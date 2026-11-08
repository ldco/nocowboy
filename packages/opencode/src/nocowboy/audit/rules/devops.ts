/**
 * Devops audit rule catalog, runner and report section.
 *
 * DevOps is project-dependent: the adapters under `audit/infra/` detect which
 * tools a repository uses and read only those. This module names the rules in
 * the versioned registry, runs the domain and renders its section grouped by
 * tool. A detected tool with no adapter is `unchecked` — the section says so
 * instead of implying the domain passed.
 *
 * None of these rules is a hard merge gate. The domain advertises which rules
 * its adapter clean corpora prove (`eligible`), but promotion to the shared gate
 * requires a clean-corpus case in `precision/policy.ts`; `registryDescriptor`
 * strips the domain-only flag, so the core registry keeps them advisory.
 */

import { renderFindingDetail } from "../report"
import { loadContractTree } from "../contract/files"
import { normalizePath, type SourceFile } from "../contract/domain/source"
import type { CoverageEntry, DomainRuleDescriptor } from "../contract/domain/types"
import { analyzeInfraFiles, type InfraAnalysis } from "../infra"
import { probeValidators, renderValidatorLine, type ValidatorOutcome } from "../infra/validators"
import { INFRA_TEXT_BASENAMES } from "../infra/detect"
import { INFRA_RULE_IDS, INFRA_LANGUAGE, INFRA_RULE_VERSION } from "../infra/rules"

const EXTRA_EXTENSIONS: readonly string[] = [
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
  "yaml",
  "yml",
  "json",
  "toml",
  "txt",
]

const EXTRA_BASENAMES: readonly string[] = [
  ...INFRA_TEXT_BASENAMES,
  ".env.example",
  ".env.sample",
  ".env.template",
]

function rule(id: string, scope: string, blockingEligible = false): DomainRuleDescriptor {
  return {
    language: INFRA_LANGUAGE,
    id,
    version: INFRA_RULE_VERSION,
    scope,
    detector: "deterministic",
    autofixable: false,
    ...(blockingEligible ? { blockingEligible: true } : {}),
  }
}

/** Registry catalog for the devops domain; appended to `CORE_RULES`. */
export const DEVOPS_RULES: readonly DomainRuleDescriptor[] = [
  // containers
  rule(INFRA_RULE_IDS.docker.latestTag, "Dockerfile base image without a version tag or digest", true),
  rule(INFRA_RULE_IDS.docker.rootUser, "Dockerfile with no USER or USER root", true),
  rule(INFRA_RULE_IDS.docker.missingHealthcheck, "Dockerfile without a HEALTHCHECK"),
  rule(INFRA_RULE_IDS.docker.secretInBuild, "secret literal in a build ARG/ENV, a copied .env, or Compose environment", true),
  rule(INFRA_RULE_IDS.docker.missingDockerignore, "Dockerfile with no sibling .dockerignore"),
  rule(INFRA_RULE_IDS.docker.dockerignoreIncomplete, ".dockerignore that does not exclude .git and .env"),
  rule(INFRA_RULE_IDS.docker.privilegedContainer, "Compose service with privileged: true", true),
  rule(INFRA_RULE_IDS.docker.hostNetwork, "Compose service on the host network", true),
  rule(INFRA_RULE_IDS.docker.exposedServicePort, "data-store or admin port published on every interface", true),
  rule(INFRA_RULE_IDS.docker.dockerSocketMount, "Compose service that mounts the Docker socket", true),
  // kubernetes
  rule(INFRA_RULE_IDS.kubernetes.latestTag, "workload image without a version tag or digest", true),
  rule(INFRA_RULE_IDS.kubernetes.privilegedContainer, "workload with privileged: true", true),
  rule(INFRA_RULE_IDS.kubernetes.runAsRoot, "workload that does not set runAsNonRoot: true", true),
  rule(INFRA_RULE_IDS.kubernetes.missingResources, "workload without resource requests/limits", true),
  rule(INFRA_RULE_IDS.kubernetes.missingProbes, "workload without readiness/liveness probes"),
  rule(INFRA_RULE_IDS.kubernetes.secretInEnv, "secret stored as a literal env value", true),
  rule(INFRA_RULE_IDS.kubernetes.hostPath, "hostPath volume", true),
  rule(INFRA_RULE_IDS.kubernetes.clusterAdminBinding, "binding to the cluster-admin role", true),
  rule(INFRA_RULE_IDS.kubernetes.wildcardRbac, "ClusterRole with wildcard resources and verbs", true),
  rule(INFRA_RULE_IDS.kubernetes.missingNetworkPolicy, "workloads deployed with no NetworkPolicy"),
  // nginx
  rule(INFRA_RULE_IDS.nginx.missingTls, "TLS listener without ssl_certificate", true),
  rule(INFRA_RULE_IDS.nginx.missingTlsRedirect, "plain-HTTP server without a redirect to HTTPS", true),
  rule(INFRA_RULE_IDS.nginx.exposedAdmin, "admin/status location without allow/deny or auth", true),
  rule(INFRA_RULE_IDS.nginx.missingSecurityHeaders, "TLS server without the baseline security headers"),
  rule(INFRA_RULE_IDS.nginx.deprecatedTls, "ssl_protocols enabling TLSv1/1.1/SSLv3", true),
  rule(INFRA_RULE_IDS.nginx.upstreamSingle, "upstream with a single backend (SPOF)"),
  rule(INFRA_RULE_IDS.nginx.proxyPassInsecure, "external upstream reached over plain HTTP"),
  rule(INFRA_RULE_IDS.nginx.missingClientMaxBody, "client_max_body_size not set"),
  rule(INFRA_RULE_IDS.nginx.noRateLimit, "nginx without a request rate limit"),
  rule(INFRA_RULE_IDS.nginx.noTimeout, "nginx without upstream/connection timeouts"),
  // traefik
  rule(INFRA_RULE_IDS.traefik.insecureDashboard, "Traefik API/dashboard served insecurely", true),
  rule(INFRA_RULE_IDS.traefik.dashboardExposed, "dashboard router on the plain entrypoint without auth", true),
  rule(INFRA_RULE_IDS.traefik.missingTlsRedirect, "web entrypoint without a redirect to websecure", true),
  rule(INFRA_RULE_IDS.traefik.noCertResolver, "router TLS with no certificate resolver"),
  rule(INFRA_RULE_IDS.traefik.weakTls, "minimum TLS version below 1.2", true),
  rule(INFRA_RULE_IDS.traefik.singleReplica, "service with a single backend (SPOF)"),
  rule(INFRA_RULE_IDS.traefik.insecureSkipVerify, "upstream certificate verification disabled", true),
  rule(INFRA_RULE_IDS.traefik.missingSecurityHeaders, "Traefik without security response headers"),
  rule(INFRA_RULE_IDS.traefik.noRateLimit, "Traefik without a rate-limit middleware"),
  rule(INFRA_RULE_IDS.traefik.noTimeout, "Traefik without responding/forwarding timeouts"),
  // CI/CD
  rule(INFRA_RULE_IDS.ci.unpinnedAction, "CI action not pinned to a commit SHA", true),
  rule(INFRA_RULE_IDS.ci.broadPermissions, "workflow with default or write-all permissions", true),
  rule(INFRA_RULE_IDS.ci.pullRequestTarget, "pull_request_target that checks out the untrusted head", true),
  rule(INFRA_RULE_IDS.ci.scriptInjection, "user input interpolated into a shell command", true),
  rule(INFRA_RULE_IDS.ci.plaintextSecret, "CI secret stored as a literal", true),
  rule(INFRA_RULE_IDS.ci.missingTimeout, "CI job without a timeout"),
  rule(INFRA_RULE_IDS.ci.latestImage, "CI job image with a mutable tag"),
  // edge/proxy: Caddy, Envoy, HAProxy
  rule(INFRA_RULE_IDS.caddy.plainHttp, "Caddy site served only over plain HTTP", true),
  rule(INFRA_RULE_IDS.caddy.exposedAdmin, "Caddy admin endpoint bound to every interface", true),
  rule(INFRA_RULE_IDS.caddy.missingSecurityHeaders, "Caddy site without HSTS"),
  rule(INFRA_RULE_IDS.caddy.proxyInsecure, "Caddy external upstream over plain HTTP"),
  rule(INFRA_RULE_IDS.caddy.noRateLimit, "Caddy without a request rate limit"),
  rule(INFRA_RULE_IDS.caddy.noTimeout, "Caddy without read/write/dial timeouts"),
  rule(INFRA_RULE_IDS.envoy.adminExposed, "Envoy admin interface bound to every interface", true),
  rule(INFRA_RULE_IDS.envoy.missingTls, "Envoy listener/cluster without a TLS transport socket"),
  rule(INFRA_RULE_IDS.envoy.missingSecurityHeaders, "Envoy without response security headers"),
  rule(INFRA_RULE_IDS.envoy.missingTimeout, "Envoy without an upstream timeout"),
  rule(INFRA_RULE_IDS.envoy.noRateLimit, "Envoy without a route rate limit"),
  rule(INFRA_RULE_IDS.haproxy.missingTls, "HAProxy :443 bind without TLS", true),
  rule(INFRA_RULE_IDS.haproxy.exposedStats, "HAProxy stats enabled without auth", true),
  rule(INFRA_RULE_IDS.haproxy.missingTimeout, "HAProxy without connect/client/server timeouts"),
  rule(INFRA_RULE_IDS.haproxy.plaintextSecret, "HAProxy config with a literal secret", true),
  rule(INFRA_RULE_IDS.haproxy.missingSecurityHeaders, "HAProxy without security response headers"),
  rule(INFRA_RULE_IDS.haproxy.noRateLimit, "HAProxy without a request rate limit"),
  // IaC: Terraform, Ansible
  rule(INFRA_RULE_IDS.terraform.publicResource, "Terraform resource flagged public", true),
  rule(INFRA_RULE_IDS.terraform.wildcardIam, "Terraform IAM policy with wildcard actions", true),
  rule(INFRA_RULE_IDS.terraform.unencryptedState, "Terraform S3 state backend without encryption"),
  rule(INFRA_RULE_IDS.terraform.unencryptedStorage, "Terraform storage resource without encryption"),
  rule(INFRA_RULE_IDS.terraform.plaintextSecret, "Terraform with a literal secret", true),
  rule(INFRA_RULE_IDS.ansible.plaintextSecret, "Ansible task with a literal secret", true),
  rule(INFRA_RULE_IDS.ansible.tlsVerifyDisabled, "Ansible task with certificate verification disabled", true),
  // runtime: systemd
  rule(INFRA_RULE_IDS.systemd.rootUser, "systemd service runs as root"),
  rule(INFRA_RULE_IDS.systemd.missingRestart, "systemd service without a restart policy"),
  rule(INFRA_RULE_IDS.systemd.noHardening, "systemd service without sandboxing"),
  rule(INFRA_RULE_IDS.systemd.unboundedMemory, "systemd service without a memory bound"),
  // datastores: PostgreSQL, MySQL, Redis
  rule(INFRA_RULE_IDS.postgres.trustAuth, "pg_hba.conf trust authentication", true),
  rule(INFRA_RULE_IDS.postgres.sslDisabled, "PostgreSQL TLS disabled", true),
  rule(INFRA_RULE_IDS.postgres.publicBind, "PostgreSQL listening on every interface"),
  rule(INFRA_RULE_IDS.postgres.weakPasswordEncryption, "PostgreSQL MD5 password hashing"),
  rule(INFRA_RULE_IDS.postgres.missingSsl, "postgresql.conf without TLS"),
  rule(INFRA_RULE_IDS.mysql.noTls, "MySQL without require_secure_transport"),
  rule(INFRA_RULE_IDS.mysql.publicBind, "MySQL listening on every interface"),
  rule(INFRA_RULE_IDS.mysql.allowEmptyPassword, "MySQL container with an empty root password", true),
  rule(INFRA_RULE_IDS.redis.noAuth, "Redis without authentication", true),
  rule(INFRA_RULE_IDS.redis.protectedModeOff, "Redis protected mode disabled", true),
  rule(INFRA_RULE_IDS.redis.publicBind, "Redis listening on every interface"),
  rule(INFRA_RULE_IDS.redis.noPersistence, "Redis without persistence"),
  // observability: Prometheus, OTel
  rule(INFRA_RULE_IDS.prometheus.plainHttpScrape, "Prometheus scraping over plain HTTP"),
  rule(INFRA_RULE_IDS.prometheus.literalSecret, "Prometheus config with a literal credential", true),
  rule(INFRA_RULE_IDS.prometheus.noAlerting, "Prometheus without alerting rules"),
  rule(INFRA_RULE_IDS.otel.insecureExporter, "OTLP exporter with TLS verification disabled", true),
  rule(INFRA_RULE_IDS.otel.missingReceiverTls, "OTel receiver without TLS"),
  rule(INFRA_RULE_IDS.otel.literalSecret, "OTel Collector with a literal credential", true),
  rule(INFRA_RULE_IDS.otel.noPiiRedaction, "OTel pipeline without PII redaction"),
  // secrets: Vault, SOPS
  rule(INFRA_RULE_IDS.vault.tlsDisabled, "Vault listener with TLS disabled", true),
  rule(INFRA_RULE_IDS.vault.publicListener, "Vault listener bound to every interface without TLS", true),
  rule(INFRA_RULE_IDS.sops.noRecipient, "SOPS creation rule without a recipient"),
  rule(INFRA_RULE_IDS.sops.plaintextSecret, "secrets file without SOPS metadata", true),
  // cloud/edge: Cloudflare, S3/MinIO
  rule(INFRA_RULE_IDS.cloudflare.plaintextSecret, "Cloudflare config with a literal token", true),
  rule(INFRA_RULE_IDS.cloudflare.plainHttpRoute, "Cloudflare route served over plain HTTP"),
  rule(INFRA_RULE_IDS.s3.publicBucket, "object-store bucket with a public ACL", true),
  rule(INFRA_RULE_IDS.s3.publicPolicy, "S3 bucket policy granting every principal", true),
  rule(INFRA_RULE_IDS.s3.noEncryption, "object store without at-rest encryption"),
  rule(INFRA_RULE_IDS.s3.plaintextSecret, "object-store config with a literal credential", true),
  // topology
  rule(INFRA_RULE_IDS.topology.missingBackup, "data store deployed with no backup definition"),
  rule(INFRA_RULE_IDS.topology.insecureConnectionString, "data store or broker reached over a plain protocol"),
]

export interface DevopsAuditResult extends InfraAnalysis {
  /** Rules whose adapter clean corpus is silent; not promoted to the merge gate. */
  blocking: readonly string[]
  /** Native validator probes; absent for an in-memory analysis. */
  validators?: readonly ValidatorOutcome[]
}

interface DevopsAuditOptions {
  /** In-memory corpus (tests, conformance); when present `root` is not walked. */
  sources?: readonly SourceFile[]
  /** Restrict the filesystem walk to these repository-relative paths. */
  files?: readonly string[]
}

/** Manual controls the audit cannot execute; rendered as attestations, not passes. */
export const DEVOPS_MANUAL_CONTROLS: ReadonlyArray<{ id: string; title: string }> = [
  { id: "backup-restore", title: "backup and restore drill, verified restore point (attestation)" },
  { id: "secret-rotation", title: "secret rotation and access review (attestation)" },
  { id: "dr-failover", title: "disaster-recovery failover exercised (attestation)" },
]

/** Read and analyze the devops domain under `root`. */
export function runDevopsAudit(root: string, options: DevopsAuditOptions = {}): DevopsAuditResult {
  let files: readonly SourceFile[]
  if (options.sources) {
    files = options.sources.map((file) => ({ path: normalizePath(file.path), source: file.source }))
  } else {
    const tree = loadContractTree(root, { extraExtensions: EXTRA_EXTENSIONS, extraBasenames: EXTRA_BASENAMES })
    const filter = options.files ? new Set(options.files.map(normalizePath)) : undefined
    files = tree.files
      .filter((file) => !filter || filter.has(file.path))
      .map((file) => ({ path: file.path, source: file.source }))
  }
  const analysis = analyzeInfraFiles(files)
  return {
    ...analysis,
    blocking: DEVOPS_RULES.filter((entry) => entry.blockingEligible === true).map((entry) => entry.id),
    ...(options.sources ? {} : { validators: probeValidators(root, analysis.detected) }),
  }
}

function coverageLine(entry: CoverageEntry): string {
  const detail = entry.status === "unchecked" ? ` (${entry.reason ?? "unchecked"})` : ""
  return `  ${entry.id} [${entry.status}] ${entry.files} file(s), ${entry.findings} finding(s)${detail}`
}

function groupFindings(analysis: InfraAnalysis): Array<{ tool: string; findings: InfraAnalysis["findings"] }> {
  const byTool = new Map<string, InfraAnalysis["findings"]>()
  for (const finding of analysis.findings) {
    const tool = finding.ruleId.split("/")[1] ?? "other"
    const list = byTool.get(tool) ?? []
    list.push(finding)
    byTool.set(tool, list)
  }
  return [...byTool.entries()]
    .sort((left, right) => left[0].localeCompare(right[0]))
    .map(([tool, findings]) => ({ tool, findings }))
}

/**
 * Render the `## DevOps` section grouped by tool. A missing run is stated,
 * never omitted; every unchecked tool and every attestation is named.
 */
export function renderDevopsSection(result: DevopsAuditResult | undefined): string[] {
  const lines = ["## DevOps", ""]
  if (!result) {
    lines.push("Not run: the audit did not execute the devops pass.")
    return lines
  }
  const checked = result.tools.filter((entry) => entry.status === "checked").length
  lines.push(
    `devops: ${result.tools.length} tool(s) detected, ${checked} checked, ${result.unsupported.length} unchecked, ${result.coverage.files} file(s), ${result.findings.length} finding(s)`,
  )
  lines.push("")
  lines.push("tools:")
  for (const entry of result.coverage.entries) lines.push(coverageLine(entry))
  if (result.unsupported.length > 0) {
    lines.push("")
    lines.push("unchecked (detected, no adapter):")
    for (const entry of result.unsupported) {
      lines.push(`  ${entry.id} (${entry.files} file(s)): ${entry.reason}`)
      if (entry.examples.length > 0) lines.push(`    e.g. ${entry.examples.join(", ")}`)
    }
  }
  if (result.validators && result.validators.length > 0) {
    lines.push("")
    lines.push("validators:")
    for (const outcome of result.validators) lines.push(`  ${renderValidatorLine(outcome)}`)
  } else {
    lines.push("")
    lines.push("validators: not probed (in-memory analysis); every finding carries a documented config check")
  }
  lines.push("")
  lines.push(`findings (${result.findings.length}):`)
  if (result.findings.length === 0) {
    lines.push("  none")
  } else {
    for (const group of groupFindings(result)) {
      lines.push(`  [${group.tool}]`)
      for (const finding of group.findings) {
        for (const line of renderFindingDetail(finding)) lines.push(`    ${line}`)
      }
    }
  }
  lines.push("")
  lines.push("attestation required (manual, not auto-checked):")
  for (const control of DEVOPS_MANUAL_CONTROLS) lines.push(`  ${control.id}: ${control.title}`)
  lines.push("")
  if (result.blocking.length > 0) {
    lines.push(
      `eligible (clean-fixture FP=0 in the adapter corpora, not promoted to the merge gate): ${[...new Set(result.blocking)].join(", ")}`,
    )
  } else {
    lines.push("eligible: none")
  }
  return lines
}
